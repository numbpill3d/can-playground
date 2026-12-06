# Changelog

## v0.2.2 (2026-12-06)

### Added
- **Menu bar** (File, Edit, View, Capture, Tools, Help) replacing the row of header buttons; keyboard-operable.
- **File → Open Demo Data**: the synthetic bench drive and its DBC are bundled in the app and load in one step, offline.
- **Bit Map drag-to-define**: drag across bit rows to get the DBC start bit and length (Motorola, and Intel when valid) and fill in the signal form.
- **Separate panels** for decoded signals: each signal gets its own y-axis on a shared time axis.
- **Live capture indicator**: REC dot with interface, frames per second, elapsed time and frame count.
- **Sidebar**: message rate (Hz) and activity bar per ID; sort by ID, most changing bytes, or rate.
- **Compact hex rows** (`c`), and `←`/`→` to show a byte's details from the keyboard.
- Toast notifications; errors stay until dismissed.
- The log input folds into a rail after parsing (`Ctrl+L` toggles); files can be dropped anywhere on the window.
- Shortcuts `Ctrl+O`, `Ctrl+S`, `Ctrl+L`, `c`, `?`; Help → Keyboard Shortcuts, Supported Formats, About.

### Changed
- Black-and-red theme (true-black dark theme by default; the light theme keeps a red accent).
- "Delta Graph" is now "Graph". Tabs carry ARIA tab roles.
- Switching theme redraws the graph and bit map in the new colors (the graph kept the old ones).

### Fixed
- Hex Dump rows were ~46 px tall while the virtual scroller assumed 38 px, so on long logs scrolling and arrow-key navigation drifted from the frame shown. Rows are now exactly 38 px (22 px compact).
- Tooltip text was unreadable in the light theme.

## v0.2.1 (2026-12-05)

Second audit pass; details in [`docs/AUDIT-2026-12.md`](docs/AUDIT-2026-12.md#second-pass-after-v020) (#48–63).

### Fixed
- **PCAN .trc v2.x files did not parse** (nor v1.0, v1.2, v1.3): only v1.1 worked. Every layout from v1.0 to v2.1 is now read, including CAN FD; RTR, status and error lines are skipped. Cross-checked against python-can (v1.2, which python-can doesn't read, follows PEAK's spec).
- Vector .asc `CANFD` lines are parsed; remote frames and `ErrorFrame` lines are skipped instead of counted as errors; the payload length follows the DLC.
- Importing the same DBC or signals file twice no longer duplicates signals.
- A DBC imported before or during live capture attaches to IDs as they appear.
- Parsing, opening a file or loading a session during capture stops the capture first.
- Closing the app mid-capture stops candump.
- The capture reader keeps going after a non-UTF-8 line.
- Stats timing and the sidebar duration are computed in time order; bare `ID#data` logs no longer show made-up rates.
- The frame filter shows conditions it can't read; arrow-key navigation highlights the current row.
- Clipboard failures are reported; the theme button label, file picker and input placeholder are corrected.
- Release builds use the committed `Cargo.lock` (`--locked`).

### Performance
- Signal decoding ~42% faster (bit positions cached per signal).

### Added
- `npm run crosscheck` also compares the .trc/.asc parsers with python-can, on format fixtures in `tests/fixtures/` and the demo log.

## v0.2.0 (2026-12-05)

The first release after a full code audit. The audit report, with how each
finding was reproduced and measured, is in
[`docs/AUDIT-2026-12.md`](docs/AUDIT-2026-12.md).

### Fixed
- **Live capture could not start in any built version, including v0.1.0.** The Tauri permissions file was in a folder the build never reads, so the app refused to listen for capture events. It now lives in `capabilities/`, and CI checks that the build registers it.
- **Live capture showed no frames.** candump now runs with `-L`. The default output format it used before is not one the parser reads.
- **Motorola (big-endian) DBC signals decoded incorrectly.** Decoding now uses DBC start-bit semantics and is cross-checked against cantools.
- **Script injection from imported files.** Signal names, units and ID labels from DBC, session and signal files were inserted as HTML. They are now escaped, and imported annotations are validated.
- **The app made network requests.** Chart.js, Hammer.js and chartjs-plugin-zoom loaded from a CDN, so the graph tab failed offline. They are now bundled in `src/vendor/`.
- The capture interface name is validated against the detected interfaces, so it can no longer be read as a candump option.
- Signals of 32 bits or more wrapped around. Values are now exact up to 53 bits.
- Multiplexed DBC signals (`M` / `mN`) were dropped. They are now parsed and decoded only when their multiplexor value matches.
- Vector ASC extended IDs (`…x`) were dropped. CAN FD (`##`) lines are now parsed and remote frames (`#R`) skipped. IDs are normalised across formats.
- Compare IDs and Message Rate plotted by sample index, so IDs at different rates didn't line up. The x-axis is now real time.
- Odd-length and oversized payloads are rejected. DBC signals with invalid lengths are ignored and counted.
- Sessions saved after a live capture now contain the captured frames (they previously saved an empty or stale log that couldn't be reopened).
- Reloading the window mid-capture no longer blocks every later capture with "capture already running".
- Signal-annotation exports now carry a version, and importing a pre-v0.2.0 file with Motorola signals shows a warning.
- CSV export quotes fields that contain commas or quotes.
- candump errors (for example a missing interface) are now shown, and a capture that ended on its own no longer blocks restarting.
- The sidebar keeps the selected ID and the filter during live capture.
- Capture events carry a generation number, so a quick stop→start, or a candump that fails instantly, can't leave the UI in the wrong state.
- Manual annotations are validated: start bit 0–511, length 1–64.

### Performance
- Hex-dump filtering on a 100k-frame ID: 861 ms → 9 ms per keystroke (removed an O(n²) lookup).
- Byte analysis per live refresh tick at 1M captured frames: 3.4 s → 0.1 ms (incremental). The selected ID's hex dump, stats and graph still re-render from its frames.
- Live frames reach the UI in batches (every ~50 ms) instead of one IPC event per frame.
- No more `Math.max(...array)` calls, which overflow the WebKit call stack at about 1M elements.
- Graphs downsample long series (per-bucket min/max, so spikes survive) and sample every series of an ID at the same frames, so tooltips stay complete. The bit map computes its statistics in one pass.

### Added
- `examples/demo/`: a seeded, synthetic 90-second bench-drive dataset in candump, ASC and TRC formats, with a DBC, ground truth, a session builder and a vcan replay script.
- Test suites: 20 JavaScript tests (parsers, DBC decoding, escaping, import sanitising, live-capture events, and a ground-truth check of the whole demo dataset) and 5 Rust tests (capture pump, interface validation, event format).
- CI on GitHub Actions runs both suites and a locked release build.
- `Cargo.lock` and `package-lock.json` are now committed.

### Changed
- Start bits in manual annotations follow the DBC convention: Intel = LSB, Motorola = MSB in sawtooth order. Motorola signals entered by hand in v0.1.0 may decode differently.

## v0.1.0 (2026-03-22)
Initial release.
