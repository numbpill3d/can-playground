use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// Frames are forwarded to the UI in batches instead of one IPC event per
/// frame: a busy 500 kbit/s bus can carry several thousand frames per second.
const BATCH_INTERVAL: Duration = Duration::from_millis(50);
const BATCH_MAX: usize = 2000;

struct CaptureState {
    child: Option<Child>,
}

/// Each capture gets a generation number that is attached to its events, so a
/// late event from a stopped capture can never be mistaken for the new one.
static GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, serde::Serialize)]
struct FramesEvent {
    generation: u64,
    lines: Vec<String>,
}

#[derive(Clone, serde::Serialize)]
struct StoppedEvent {
    generation: u64,
    error: Option<String>,
}

/// Interface names come from the UI, so only accept names that
/// `get_can_interfaces` would report. This also guarantees the value can never
/// be interpreted by candump as an option (e.g. `-f <file>`).
fn validate_iface(iface: &str) -> Result<(), String> {
    // Never pass something candump's option parser would take as an option,
    // even if such an interface name were to exist.
    if iface.starts_with('-') {
        return Err(format!("invalid CAN interface name: {iface:?}"));
    }
    if iface == "any" || list_can_interfaces().iter().any(|i| i == iface) {
        Ok(())
    } else {
        Err(format!("unknown CAN interface: {iface:?}"))
    }
}

#[tauri::command]
fn start_capture(
    iface: String,
    app: AppHandle,
    state: State<'_, Mutex<CaptureState>>,
) -> Result<u64, String> {
    validate_iface(&iface)?;

    let mut s = state.lock().map_err(|e| e.to_string())?;
    // The UI only asks to start when it believes nothing is running. A child
    // that is still here is therefore orphaned (e.g. the page was reloaded
    // mid-capture) or already exited; either way, replace it. Its late events
    // carry an old generation number, so the UI ignores them.
    kill_child(&mut s);

    // -L: log-file format "(ts) iface ID#DATA", which the frontend parser reads.
    // The default candump output ("vcan0  123   [4]  DE AD BE EF") is not
    // parseable by the log importer.
    let mut child = Command::new("candump")
        .arg("-L")
        .arg(&iface)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to start candump (is can-utils installed?): {e}"))?;

    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    s.child = Some(child);
    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    drop(s); // release lock before spawning threads

    let frames_app = app.clone();
    pump(
        stdout,
        stderr,
        move |lines| {
            let _ = frames_app.emit("can_frames", FramesEvent { generation, lines });
        },
        move |error| {
            let _ = app.emit("capture_stopped", StoppedEvent { generation, error });
        },
    );

    Ok(generation)
}

/// Reads a capture process's stdout line by line and hands lines to `on_batch`
/// in batches (every BATCH_INTERVAL, or BATCH_MAX lines). When stdout closes,
/// flushes the remainder and calls `on_stopped` with the process's stderr, if
/// it wrote any. Runs on background threads; returns the batching thread.
fn pump<O, E, B, S>(stdout: O, mut stderr: E, mut on_batch: B, on_stopped: S) -> std::thread::JoinHandle<()>
where
    O: Read + Send + 'static,
    E: Read + Send + 'static,
    B: FnMut(Vec<String>) + Send + 'static,
    S: FnOnce(Option<String>) + Send + 'static,
{
    let err_buf = Arc::new(Mutex::new(String::new()));
    let err_reader = {
        let err_buf = Arc::clone(&err_buf);
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = stderr.read_to_string(&mut text);
            if let Ok(mut b) = err_buf.lock() {
                *b = text;
            }
        })
    };

    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        // read_until + lossy decoding rather than lines(): lines() ends the
        // loop on the first non-UTF-8 byte, which would stop draining stdout
        // while candump keeps running and blocks on a full pipe.
        let mut reader = BufReader::new(stdout);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf);
                    let l = line.trim();
                    if !l.is_empty() && tx.send(l.to_string()).is_err() {
                        break;
                    }
                }
            }
        }
    });

    std::thread::spawn(move || {
        let mut batch: Vec<String> = Vec::new();
        let mut last_flush = Instant::now();
        loop {
            match rx.recv_timeout(BATCH_INTERVAL) {
                Ok(line) => batch.push(line),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            if !batch.is_empty()
                && (batch.len() >= BATCH_MAX || last_flush.elapsed() >= BATCH_INTERVAL)
            {
                on_batch(std::mem::take(&mut batch));
                last_flush = Instant::now();
            }
        }
        if !batch.is_empty() {
            on_batch(batch);
        }
        let _ = err_reader.join();
        let err = err_buf.lock().map(|b| b.trim().to_string()).unwrap_or_default();
        on_stopped(if err.is_empty() { None } else { Some(err) });
    })
}

#[tauri::command]
fn stop_capture(state: State<'_, Mutex<CaptureState>>) -> Result<(), String> {
    let mut s = state.lock().map_err(|e| e.to_string())?;
    kill_child(&mut s);
    Ok(())
}

fn kill_child(s: &mut CaptureState) {
    if let Some(mut child) = s.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Detect CAN interfaces by reading /sys/class/net and checking ARPHRD_CAN = 280.
fn list_can_interfaces() -> Vec<String> {
    let Ok(entries) = std::fs::read_dir("/sys/class/net") else {
        return vec![];
    };
    let mut ifaces: Vec<String> = entries
        .filter_map(|e| {
            let name = e.ok()?.file_name().to_string_lossy().to_string();
            let type_val = std::fs::read_to_string(format!("/sys/class/net/{name}/type")).ok()?;
            (type_val.trim() == "280").then_some(name)
        })
        .collect();
    ifaces.sort();
    ifaces
}

#[tauri::command]
fn get_can_interfaces() -> Vec<String> {
    let mut ifaces = list_can_interfaces();
    // "any" captures from all CAN interfaces
    ifaces.insert(0, "any".to_string());
    ifaces
}

fn main() {
    tauri::Builder::default()
        .manage(Mutex::new(CaptureState { child: None }))
        .invoke_handler(tauri::generate_handler![
            start_capture,
            stop_capture,
            get_can_interfaces
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // std's Child is not killed on drop: without this, closing the
            // window mid-capture left candump running, on a quiet bus until
            // its next write hit the closed pipe.
            if let tauri::RunEvent::Exit = event {
                if let Ok(mut s) = app.state::<Mutex<CaptureState>>().lock() {
                    kill_child(&mut s);
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    fn run(script: &str) -> (Vec<Vec<String>>, Option<String>) {
        let mut child = Command::new("sh")
            .args(["-c", script])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let (btx, brx) = channel();
        let (stx, srx) = channel();
        pump(
            child.stdout.take().unwrap(),
            child.stderr.take().unwrap(),
            move |b| btx.send(b).unwrap(),
            move |e| stx.send(e).unwrap(),
        )
        .join()
        .unwrap();
        let _ = child.wait();
        (brx.try_iter().collect(), srx.recv().unwrap())
    }

    #[test]
    fn forwards_all_lines_in_order_and_skips_blanks() {
        let (batches, err) = run("printf '(1.0) vcan0 123#AA\\n\\n  (2.0) vcan0 124#BB  \\n'");
        let lines: Vec<String> = batches.concat();
        assert_eq!(lines, vec!["(1.0) vcan0 123#AA", "(2.0) vcan0 124#BB"]);
        assert_eq!(err, None);
    }

    #[test]
    fn reports_stderr_when_process_fails() {
        let (batches, err) = run("echo 'SIOCGIFINDEX: No such device' >&2; exit 1");
        assert!(batches.is_empty());
        assert_eq!(err.as_deref(), Some("SIOCGIFINDEX: No such device"));
    }

    #[test]
    fn caps_batch_size_under_load() {
        let (batches, _) = run("i=0; while [ $i -lt 5000 ]; do echo \"(1.0) vcan0 123#AA\"; i=$((i+1)); done");
        assert_eq!(batches.iter().map(Vec::len).sum::<usize>(), 5000);
        assert!(batches.iter().all(|b| b.len() <= BATCH_MAX));
    }

    #[test]
    fn keeps_reading_after_invalid_utf8() {
        let (batches, _) = run("printf '(1.0) vcan0 123#AA\\n\\377\\376 junk\\n(2.0) vcan0 124#BB\\n'");
        let lines: Vec<String> = batches.concat();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], "(1.0) vcan0 123#AA");
        assert_eq!(lines[2], "(2.0) vcan0 124#BB");
    }

    #[test]
    fn kill_child_reaps_the_process() {
        let child = Command::new("sleep").arg("30").spawn().unwrap();
        let pid = child.id();
        let mut s = CaptureState { child: Some(child) };
        kill_child(&mut s);
        assert!(s.child.is_none());
        assert!(!std::path::Path::new(&format!("/proc/{pid}")).exists());
    }

    #[test]
    fn rejects_unknown_and_option_like_interfaces() {
        assert!(validate_iface("any").is_ok());
        assert!(validate_iface("-f/tmp/x").is_err());
        assert!(validate_iface("-").is_err());
        assert!(validate_iface("definitely-not-a-can-iface").is_err());
    }

    #[test]
    fn events_serialize_with_expected_field_names() {
        let v = serde_json::to_value(FramesEvent { generation: 3, lines: vec!["x".into()] }).unwrap();
        assert_eq!(v, serde_json::json!({ "generation": 3, "lines": ["x"] }));
        let v = serde_json::to_value(StoppedEvent { generation: 3, error: None }).unwrap();
        assert_eq!(v, serde_json::json!({ "generation": 3, "error": null }));
    }
}
