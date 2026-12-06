# CAN Frame Playground

A desktop CAN bus analysis tool built with Tauri. Parse, visualize, and reverse-engineer CAN logs, or capture live from a SocketCAN interface. All processing is local and the app makes no network requests (chart libraries are bundled since v0.2.0; v0.1.0 loaded them from a CDN).

It is deliberately **passive**: it reads logs and listens on an interface, and it has no code path that transmits frames.

> Want to try it without a car or CAN hardware? `examples/demo/` has a synthetic 90-second bench drive with a matching DBC. See [Try it in 2 minutes](#try-it-in-2-minutes).

<img width="1204" height="800" alt="CAN Frame Playground: CAN ID sidebar, hex dump with change highlighting, and the analysis tabs" src="https://github.com/user-attachments/assets/a91d967a-691b-4b14-bd5d-86bc34e4749c" />


---

## Install (Linux)

Pre-built x86_64 binaries are on the [releases page](https://github.com/numbpill3d/can-playground/releases). Each release lists SHA-256 checksums in `SHA256SUMS.txt`.

**.deb**: Debian / Ubuntu / Mint / Kali
```bash
sudo apt install ./CAN.Frame.Playground_0.2.1_amd64.deb
```

**.rpm**: Fedora / RHEL / openSUSE
```bash
sudo rpm -i CAN.Frame.Playground-0.2.1-1.x86_64.rpm
```

**.AppImage**: any Linux distro, no install needed
```bash
chmod +x CAN.Frame.Playground_0.2.1_amd64.AppImage
./CAN.Frame.Playground_0.2.1_amd64.AppImage
```

> **Live capture** needs `candump` from can-utils: `sudo apt install can-utils` (Debian/Ubuntu), `sudo dnf install can-utils` (Fedora), or the AUR package `can-utils-git` (Arch).
>
> **Platforms:** only Linux is built and tested. Windows and macOS builds have not been tested, and live capture is Linux-only (SocketCAN).

## Try it in 2 minutes

1. Open the app and choose **File → Open Demo Data** (bundled in the app, works offline). It loads the log and its DBC together
2. Select ID `2A0` → **Bit Map** tab: two bits toggle (a door and a turn signal)
3. Select `1F5` → **Graph** → *Decoded Signals*: vehicle speed 0 → 60 → 0 km/h, each signal in its own panel
4. On the **Bit Map**, drag down across B0–B1 of `1F5`: the app offers *Motorola signal (start 7, 16 bits)*, the same definition as the DBC's `Speed`

The same files are in `examples/demo/` (open them with **File → Open Log…** and **File → Import DBC…**). The demo data is synthetic: a made-up bench network, not a real vehicle. See [`examples/demo/README.md`](examples/demo/README.md).

![Decoded signals of the demo log, one panel per signal, dark theme](docs/screenshot-dark-graph.jpg)

<details><summary>More screenshots</summary>

![Bit Map with a dragged selection offering Motorola and Intel signal definitions](docs/screenshot-dark-bitmap.jpg)
![Hex Dump in the light theme with the keyboard byte cursor showing a byte's details](docs/screenshot-light-hex.jpg)

</details>

---

## Features

### Analysis Views
- **Hex Dump** — frame-by-frame byte table with delta/baseline change highlighting, signal overlay coloring, per-cell tooltips (hex, dec, bin, delta), virtual scroll for smooth handling of 100k+ frame logs, a compact mode (hex only, shorter rows: `C`), and keyboard navigation: `↑`/`↓` step frames, `←`/`→` open a byte's details without a mouse
- **Graph** — Chart.js line plot on a real time axis with scroll-wheel zoom and drag-pan; modes: byte values, decoded signals, message rate (inter-frame interval); decoded signals get **separate panels**, each with its own y-axis on a shared time axis, so rpm and km/h don't flatten each other; toggle delta mode, hide static bytes; **Compare IDs** overlays multiple CAN IDs on the same graph; long captures are downsampled for drawing (per-bucket min/max, so spikes are kept)
- **Bit Map** — canvas-rendered bit-level timeline across all frames; static bits are muted, toggling bits are colored per byte; styled hover tooltip shows frame, byte, bit, value, and toggle status; auto-subsamples large logs. **Drag down across bit rows to define a signal**: the app works out the DBC start bit and length (Motorola always; Intel when the bits are contiguous in Intel order) and fills in the Annotations form
- **Stats** — per-byte table: min, max, mean, stdev, unique value count, change rate, inline range bar; timing section: avg rate (Hz), min/max/avg interval, total span (computed in time order; not shown for bare `ID#data` input, which has no timestamps)
- **Annotations** — define signals with start bit, length, byte order (Intel LE / Motorola BE), type, scale, offset, unit; decoded value from latest frame shown live; delete per signal. Start bits follow the DBC convention: Intel = LSB position, Motorola = MSB position (sawtooth numbering)

### Input & Import
- **candump `-L` format**: `(1720000000.123456) can0 123#AABBCCDDEEFF0011`, including 29-bit IDs and CAN FD (`##`) lines; remote frames (`#R`) are skipped
- **Simple format**: `123#AABBCCDDEEFF0011`. It has no timestamps, so 1 ms per line is assigned for ordering and the Stats tab doesn't show rates for it
- **Vector .asc**: `0.000000  1  123  Rx  d 8 AA BB CC DD EE FF 00 11`, including extended IDs (`x` suffix) and `CANFD` lines; remote and error frames are skipped
- **PCAN .trc**: every layout version, v1.0 to v2.1 (v1.2 per PEAK's spec; the others cross-checked against python-can), e.g. `1)  0.0000 Rx  0123  8  AA BB …` (v1.1) or `1  0.000 DT 1 0123 Rx -  8  AA BB …` (v2.1), including CAN FD; remote, status and error lines are skipped
- The `.trc` and `.asc` parsers are cross-checked against [python-can](https://github.com/hardbyte/python-can)'s readers in CI (`npm run crosscheck`): fixtures for each layout plus the demo log in both formats, 67,698 frames, no differences
- **Open Log** — **File → Open Log…** (`Ctrl+O`), or drop a file anywhere on the window. After parsing, the log input folds into a slim rail to give the views the room (`Ctrl+L` or click the rail to bring it back)
- **DBC import** — import `.dbc` files to auto-annotate all matching IDs (IDs that aren't in the log yet get their signals when they first appear, e.g. during live capture; importing again replaces same-named signals instead of duplicating them): Intel and Motorola byte order, signed/unsigned, factor/offset, 29-bit IDs, and simple multiplexing (`M` / `mN`). Not yet supported: value tables (`VAL_`), float signals (`SIG_VALTYPE_`), extended multiplexing, signals wider than 53 bits. The decoder agrees with [cantools](https://github.com/cantools/cantools) on every signal value in the demo dataset; CI runs that cross-check (`npm run crosscheck`)
- **Import Signals** — import a previously exported signals JSON to restore annotations without a full session (same-named signals are replaced)

### Live Capture
- Pick a detected SocketCAN interface (`can0`, `vcan0`, …) or `any`
- While capturing, a **REC** indicator in the header shows the interface, frames per second, elapsed time and frame count
- Frames reach the UI in batches every ~50 ms. The sidebar, hex dump and stats refresh about 10× per second and the graph about once per second; Bit Map and Annotations update when you switch to them or select an ID
- The interface list is re-read each time you open the dropdown, so a `vcan0` created after launch shows up
- Runs `candump -L <iface>` (from `can-utils`); candump errors such as a missing interface are shown in the status bar. candump is stopped when you stop capture, start a new one, parse or load another log, or close the app
- Listen-only: nothing is transmitted

### Hex Dump Tools
- **Frame filter** — filter displayed rows by byte conditions: `B0>0x80`, `B2==0xFF`, `B1!=0x00`, space-separated or `&&`; a condition it can't read is shown next to the filter instead of being ignored
- **Right-click copy** — copy any frame row as: candump line, hex string, Python bytes literal, C array, or CSV
- **Signal overlay** — colored badges in column headers and bottom borders on cells where an annotation covers that byte
- **Highlight modes** — delta from previous frame, relative to baseline (frame 0), or none
- **Keyboard navigation** — see [Keyboard shortcuts](#keyboard-shortcuts), or press `?` in the app

### Session & Export
- **Save / Load Session** — serialize the full log + annotations + ID labels to a `.json` file and restore later
- **Export Signals** — export all signal annotations as JSON
- **Export CSV** — export decoded signal values for all frames across all IDs

### General
- **Menu bar** — File, Edit, View, Capture, Tools and Help menus, fully keyboard-operable (`↑ ↓ ← →`, `Enter`, `Esc`)
- **Sidebar** — each ID shows its message rate (Hz), time span, changing-byte count and an activity bar; sort by ID, by most changing bytes, or by rate (the dropdown, or **Tools**)
- **Notifications** — results appear as toasts; errors stay until dismissed
- **ID Labels** — assign human-readable names to CAN IDs in the sidebar (persist in sessions)
- Black-and-red dark theme (default) and a light theme; the graph and bit map redraw in the new colors when you switch
- No network requests, no telemetry (since v0.2.0, see above)

---

## Prerequisites (building from source)

- **Rust** — install via [rustup](https://rustup.rs/)
- **Node.js** (18+; also runs the test suite)
- **Python 3** — `npm run tauri dev` serves the frontend with `python3 -m http.server`, and the demo data generator is a Python script
- **Linux**: `sudo apt install libwebkit2gtk-4.1-dev` (or distro equivalent)
- **Windows**: WebView2 runtime (auto-installed on Win11, download for Win10)
- **macOS**: no additional dependencies
- **Live capture** (Linux only): `sudo apt install can-utils`

---

## Getting Started

```bash
# install js deps (tauri cli)
npm install

# run in dev mode (Rust changes rebuild automatically; reload the window
# to pick up frontend changes)
npm run tauri dev

# production build
npm run tauri build

# tests (parsers, DBC decoding, escaping, live-capture events, demo ground truth)
npm test
cargo test

# optional: compare the DBC decoder with cantools and the .trc/.asc parsers
# with python-can (pip install cantools python-can)
npm run crosscheck
```

Binaries land in `target/release/bundle/`.

> **Note:** the first `npm run tauri dev` will take several minutes to compile ~473 rust crates. subsequent runs are fast (cached).

---

## Project Structure

```
can-playground/
├── src/                    # frontend (HTML/CSS/JS)
│   ├── index.html
│   ├── script.js
│   ├── styles.css
│   └── vendor/             # bundled Chart.js, Hammer.js, zoom plugin (see vendor/README.md)
├── examples/demo/          # synthetic dataset, generator, DBC, vcan replay script
├── tests/                  # node --test suites, cross-checks, format fixtures
├── docs/                   # audit reports
├── capabilities/
│   └── default.json        # Tauri permissions (must sit next to Cargo.toml to be loaded)
├── src-tauri/              # rust backend
│   ├── src/main.rs         # live capture commands (+ unit tests)
│   └── icons/
├── tauri.conf.json
├── Cargo.toml
├── build.rs
└── package.json
```

---

## Usage

### Parsing logs
1. paste candump, .asc, .trc, or bare `ID#payload` lines into the text area — or drag-drop / open a file
2. click **Parse Log** (or press `Ctrl+Enter`)
3. click any ID in the sidebar to inspect it

### ID labels
double-click any ID label in the sidebar to give it a human-readable name (e.g. `Engine ECU`). labels persist in saved sessions.

### Defining signals manually
1. switch to the **Annotations** tab
2. fill in signal name, start bit, length, byte order, type, scale, offset, unit
3. click **Add Signal** — the signal appears as a colored overlay in the hex dump and shows its decoded value live

### Using a DBC file
1. choose **File → Import DBC…**
2. pick your `.dbc` file — all signals for matching IDs are imported automatically
3. switch to **Annotations** to review, or see the overlays immediately in **Hex Dump**

### Live capture
1. pick an interface from the dropdown in the header. Only interfaces that exist (plus `any`) are listed; bring yours up first (**Capture → Refresh Interfaces** re-reads them)
2. click **Start Capture** (or **Capture → Start Capture**) — frames stream in, the UI updates live and the REC indicator shows the rate
3. click **Stop Capture** when done

To try it without hardware, replay the demo log onto a virtual interface:
```bash
sudo modprobe vcan && sudo ip link add dev vcan0 type vcan && sudo ip link set up vcan0
examples/demo/replay.sh        # loops the synthetic log onto vcan0 in real time
```
Clear the loaded log before capturing, or the captured frames are added to it. You can import the DBC before or during capture: signals attach to each ID as it appears.

### Filtering frames
in the **Hex Dump** tab, type conditions in the filter bar:
```
B0 > 0x80
B2 == 0xFF  B1 != 0x00
B0 >= 0x10 && B0 <= 0x7F
```

### Keyboard shortcuts
| Key | Action |
|-----|--------|
| `Ctrl+O` | Open a log file |
| `Ctrl+S` | Save session |
| `Ctrl+Enter` | Parse log |
| `Ctrl+L` | Show / hide the log input |
| `1` – `5` | Switch tabs |
| `↑` / `↓` | Step through frames (Hex Dump tab) |
| `←` / `→` | Show a byte's details for the current frame (Hex Dump tab) |
| `c` | Compact hex rows |
| `f` | Focus frame filter |
| `?` | Show the shortcut list |
| `Esc` | Close menus, dialogs, byte details and the context menu |

### Copying a frame
right-click any row in the hex dump for copy options.

---

## Troubleshooting

**blank window from a binary built with plain `cargo build`**
- `cargo build` alone produces a binary that loads the dev server (`localhost:1420`). Build with `npm run tauri build` (or `npx tauri build --no-bundle` for just the binary), which embeds the frontend.

**blank window with `npm run tauri dev`**
- dev mode serves `src/` with `python3 -m http.server 1420`; make sure `python3` is installed and port 1420 is free. Release builds don't need it.

**build fails on linux**
- install webkit2gtk: `sudo apt install libwebkit2gtk-4.1-dev`
- run `cargo tauri info` for a full dependency report

**live capture fails**
- ensure `candump` is installed (see Install above); the status bar shows candump's own error message if it fails
- ensure the interface is up: `sudo ip link set can0 up type can bitrate 500000`
- for virtual testing: `sudo modprobe vcan && sudo ip link add dev vcan0 type vcan && sudo ip link set vcan0 up`

**DBC signals decode incorrectly**
- v0.1.0 decoded Motorola (big-endian) signals incorrectly; upgrade to v0.2.0
- for manual annotations, use DBC start-bit numbering (Intel: LSB, Motorola: MSB in sawtooth order)

---

## Tech Stack

- [Tauri v2](https://tauri.app/) — desktop shell
- [Rust](https://www.rust-lang.org/) — native backend / live capture
- [Chart.js](https://www.chartjs.org/) + [chartjs-plugin-zoom](https://www.chartjs.org/chartjs-plugin-zoom/) — graphing
- HTML / CSS / vanilla JS — UI

---

## License

MIT — see LICENSE file.

---

*acknowledgments: tauri team, the CAN bus community, and Zenotrek for getting me into car hacking / reverse engineering in the first place*
