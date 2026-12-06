// CAN Frame Playground

// Shown in Help → About. A test keeps it equal to package.json's version.
const APP_VERSION = '0.2.2';

// ── Globals ───────────────────────────────────────────────────────────────────
let canFrames = [];
let canGroups = new Map();
let fieldAnalysisMap = new Map();
let selectedId = null;
let darkMode = true;
let chart = null;
let annotations = new Map();
let graphOverlayIds = new Set();
let contextMenuFrame = null;
let idLabels = new Map();         // id -> human label string
let hexFrameIdx = 0;              // keyboard nav: current frame index
let captureRunning = false;
let captureUnlisten = null;
let captureStoppedUnlisten = null;
let liveUpdateTimer = null;
let captureGeneration = null;     // set from start_capture; events from older captures are ignored
let framesFromText = true;        // false once live frames were added: textarea no longer matches
// Signals (DBC or imported) for IDs not seen yet. They attach when the ID
// first appears, e.g. during live capture. Cleared by Parse and Clear.
let pendingSignals = new Map();

// virtual scroll state
let vs = null;       // { frames, allFrames, origIdxs, t0, maxLen, hlType, baseFrame, coverage }
let vsPending = false;
// Row height of the virtual-scrolled hex table. Must equal the CSS .hex-row
// height for the current mode, or scroll positions drift.
const VS_ROW_H_NORMAL = 38, VS_ROW_H_COMPACT = 22;
let VS_ROW_H = VS_ROW_H_NORMAL;
let hexByteIdx = -1;              // keyboard nav: selected byte in the current row
let idSortMode = 'id';
const VS_BUFFER = 8;
let vsScrollKey = '';

const COLOR_PALETTE = [
    [255, 99, 132], [54, 162, 235], [255, 205, 86], [75, 192, 192],
    [153, 102, 255], [255, 159, 64], [99, 255, 132], [235, 54, 162]
];
function getColor(i, a = 1) {
    const [r, g, b] = COLOR_PALETTE[i % COLOR_PALETTE.length];
    return `rgba(${r},${g},${b},${a})`;
}
function getColorTuple(i) { return COLOR_PALETTE[i % COLOR_PALETTE.length]; }

// Everything that comes from a file (DBC, session, signal import) or the user
// must be escaped before it reaches innerHTML. With withGlobalTauri enabled an
// injected script could otherwise call backend commands.
function escapeHtml(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}

// Loops instead of Math.max(...arr): spreading very large arrays overflows the
// call stack in WebKitGTK's JavaScriptCore (measured: fails at 1M elements).
function maxPayloadLen(frames) {
    let m = 0;
    for (const f of frames) if (f.payload.length > m) m = f.payload.length;
    return m;
}
// Blob URLs instead of data: URLs: no URL-encoding pass over multi-MB
// sessions. Verified in the Linux webview (WebKitGTK) with a 34k-frame
// session. The URL is revoked later so the download has time to start.
function downloadText(name, mime, text) {
    const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function minTimestamp(frames) {
    let m = Infinity;
    for (const f of frames) if (f.timestamp < m) m = f.timestamp;
    return m;
}
function candumpLine(f) {
    const hex = f.payload.map(b => b.toString(16).toUpperCase().padStart(2, '0')).join('');
    return `(${f.timestamp.toFixed(6)}) can0 ${f.id}#${hex}`;
}
function minMax(arr) {
    let min = Infinity, max = -Infinity;
    for (const v of arr) { if (v < min) min = v; if (v > max) max = v; }
    return [min, max];
}

// IDs stored in older session/annotation files may be un-normalised ("0123", "C9").
function normalizeKey(k) {
    return /^[0-9A-Fa-f]{1,8}$/.test(k) ? normalizeId(k) : k;
}

// Canonical ID form so the same message matches across formats:
// standard IDs -> 3 hex digits, extended (29-bit) IDs -> 8 hex digits.
// One rule for every format: an ID is extended if the format flags it (ASC
// "x", DBC bit 31), if its value exceeds 11 bits, or if it is written with more
// than 4 digits (candump/TRC write 29-bit IDs as 8 digits, even small ones).
function normalizeId(hex, extended = false) {
    const n = parseInt(hex, 16);
    if (!extended && n <= 0x7FF && hex.length <= 4) return n.toString(16).toUpperCase().padStart(3, '0');
    return n.toString(16).toUpperCase().padStart(8, '0');
}

// ── DOM refs ──────────────────────────────────────────────────────────────────
const logInput       = document.getElementById('logInput');
const parseBtn       = document.getElementById('parseBtn');
const clearBtn       = document.getElementById('clearBtn');
const exportBtn      = document.getElementById('exportBtn');
const darkModeToggle = document.getElementById('darkModeToggle');
const dbcImportBtn   = document.getElementById('dbcImportBtn');
const dbcFileInput   = document.getElementById('dbcFileInput');
const idList         = document.getElementById('idList');
const idFilter       = document.getElementById('idFilter');
const hexDumpContainer = document.getElementById('hexDumpContainer');
const selectedIdTitle  = document.getElementById('selectedIdTitle');
const highlightMode    = document.getElementById('highlightMode');
const frameFilterInput = document.getElementById('frameFilter');
const filterCount      = document.getElementById('filterCount');
const clearFilterBtn   = document.getElementById('clearFilterBtn');
const statusMessage  = document.getElementById('statusMessage');
const parseStats     = document.getElementById('parseStats');
const frameCount     = document.getElementById('frameCount');
const annotationList = document.getElementById('annotationList');
const annotationForm = document.getElementById('annotationForm');
const graphDeltaMode = document.getElementById('graphDeltaMode');
const graphHideStatic= document.getElementById('graphHideStatic');
const graphChartType = document.getElementById('graphChartType');
const graphInfo      = document.getElementById('graphInfo');
const compareIdsBtn  = document.getElementById('compareIdsBtn');
const idOverlayPanel = document.getElementById('idOverlayPanel');
const contextMenu    = document.getElementById('contextMenu');
const statsContainer = document.getElementById('statsContainer');
const bitmapInfo     = document.getElementById('bitmapInfo');
const openFileBtn    = document.getElementById('openFileBtn');
const logFileInput   = document.getElementById('logFileInput');
const saveSessionBtn = document.getElementById('saveSessionBtn');
const loadSessionBtn = document.getElementById('loadSessionBtn');
const sessionFileInput = document.getElementById('sessionFileInput');
const exportCsvBtn         = document.getElementById('exportCsvBtn');
const resetZoomBtn         = document.getElementById('resetZoomBtn');
const deltaModeLbl         = document.getElementById('deltaModeLbl');
const hideStaticLbl        = document.getElementById('hideStaticLbl');
const bitmapTooltipEl      = document.getElementById('bitmapTooltip');
const importSignalsBtn     = document.getElementById('importSignalsBtn');
const importSignalsInput   = document.getElementById('importSignalsInput');
const captureBtn           = document.getElementById('captureBtn');
const captureIfaceSelect   = document.getElementById('captureIfaceSelect');
const captureGroup         = document.getElementById('captureGroup');
const bitMapCanvas         = document.getElementById('bitMapCanvas');
const deltaChartEl         = document.getElementById('deltaChart');
const graphStackSignals    = document.getElementById('graphStackSignals');
const stackSignalsLbl      = document.getElementById('stackSignalsLbl');
const inputSection         = document.getElementById('inputSection');
const toggleLogPanelBtn    = document.getElementById('toggleLogPanelBtn');
const compactHexBtn        = document.getElementById('compactHexBtn');
const compactHexToggle     = document.getElementById('compactHexToggle');
const toastStack           = document.getElementById('toastStack');
const dropOverlay          = document.getElementById('dropOverlay');
const dialogBackdrop       = document.getElementById('dialogBackdrop');
const dialogTitle          = document.getElementById('dialogTitle');
const dialogBody           = document.getElementById('dialogBody');
const captureIndicator     = document.getElementById('captureIndicator');
const captureStatsEl       = document.getElementById('captureStats');
const captureMenuStartBtn  = document.getElementById('captureMenuStartBtn');
const idSortSelect         = document.getElementById('idSort');
const bitmapSelectionEl    = document.getElementById('bitmapSelection');
const bitmapSelectionText  = document.getElementById('bitmapSelectionText');
const bitmapMakeMotorola   = document.getElementById('bitmapMakeMotorola');
const bitmapMakeIntel      = document.getElementById('bitmapMakeIntel');

// ── Init ──────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    setupEventListeners();
    updateFrameCount();
});

function setupEventListeners() {
    parseBtn.addEventListener('click', parseLog);
    document.getElementById('parseBtnInline').addEventListener('click', parseLog);
    clearBtn.addEventListener('click', clearAll);
    exportBtn.addEventListener('click', exportAnnotations);
    darkModeToggle.addEventListener('click', toggleDarkMode);
    document.getElementById('themeQuickBtn').addEventListener('click', toggleDarkMode);
    idFilter.addEventListener('input', filterIds);
    idSortSelect.addEventListener('change', () => setIdSort(idSortSelect.value));
    document.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => setIdSort(b.dataset.sort)));
    highlightMode.addEventListener('change', renderHexDump);
    frameFilterInput.addEventListener('input', renderHexDump);
    clearFilterBtn.addEventListener('click', () => { frameFilterInput.value = ''; renderHexDump(); });
    graphDeltaMode.addEventListener('change', renderGraph);
    graphHideStatic.addEventListener('change', renderGraph);
    graphStackSignals.addEventListener('change', renderGraph);
    graphChartType.addEventListener('change', () => { updateGraphToolbarState(); renderGraph(); });
    compareIdsBtn.addEventListener('click', toggleIdOverlayPanel);
    resetZoomBtn.addEventListener('click', () => { if (chart) chart.resetZoom(); });
    document.getElementById('compareIdsMenuBtn').addEventListener('click', () => {
        switchToTab('graph');
        if (idOverlayPanel.style.display === 'none') toggleIdOverlayPanel();
    });
    document.getElementById('resetZoomMenuBtn').addEventListener('click', () => { if (chart) chart.resetZoom(); });
    dbcImportBtn.addEventListener('click', () => dbcFileInput.click());
    dbcFileInput.addEventListener('change', handleDBCImport);
    annotationForm.addEventListener('submit', addAnnotation);

    // Ctrl+Enter to parse
    logInput.addEventListener('keydown', e => { if (e.ctrlKey && e.key === 'Enter') parseLog(); });

    // Clear form validation state on input
    annotationForm.querySelectorAll('input').forEach(inp =>
        inp.addEventListener('input', () => inp.classList.remove('input-error'))
    );

    updateGraphToolbarState();
    document.querySelectorAll('.tab-btn').forEach(btn => btn.addEventListener('click', switchTab));
    document.querySelectorAll('[data-goto-tab]').forEach(b => b.addEventListener('click', () => switchToTab(b.dataset.gotoTab)));

    // File open, demo
    openFileBtn.addEventListener('click', () => logFileInput.click());
    logFileInput.addEventListener('change', e => { if (e.target.files[0]) openLogFile(e.target.files[0]); e.target.value = ''; });
    document.getElementById('openDemoBtn').addEventListener('click', openDemoData);
    document.getElementById('findFramesBtn').addEventListener('click', () => { switchToTab('hex'); frameFilterInput.focus(); });

    // Drop a file anywhere on the window (the log panel may be collapsed)
    let dragDepth = 0;
    const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
    document.addEventListener('dragenter', e => { if (hasFiles(e)) { dragDepth++; dropOverlay.hidden = false; } });
    document.addEventListener('dragover',  e => { if (hasFiles(e)) e.preventDefault(); });
    document.addEventListener('dragleave', e => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; dropOverlay.hidden = true; } });
    document.addEventListener('drop', e => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth = 0; dropOverlay.hidden = true;
        const file = e.dataTransfer.files[0];
        if (file) openLogFile(file);
    });

    // Log panel and compact rows
    toggleLogPanelBtn.addEventListener('click', () => setLogPanel(inputSection.classList.contains('collapsed')));
    document.getElementById('collapseInputBtn').addEventListener('click', () => setLogPanel(false));
    document.getElementById('inputRailBtn').addEventListener('click', () => setLogPanel(true));
    compactHexBtn.addEventListener('click', () => setCompactHex(!document.body.classList.contains('hex-compact')));
    compactHexToggle.addEventListener('change', () => setCompactHex(compactHexToggle.checked));

    // Session save/load
    saveSessionBtn.addEventListener('click', saveSession);
    loadSessionBtn.addEventListener('click', () => sessionFileInput.click());
    sessionFileInput.addEventListener('change', e => { if (e.target.files[0]) loadSession(e.target.files[0]); e.target.value = ''; });

    // Export CSV
    exportCsvBtn.addEventListener('click', exportDecodedCSV);

    // Import signals
    importSignalsBtn.addEventListener('click', () => importSignalsInput.click());
    importSignalsInput.addEventListener('change', e => { if (e.target.files[0]) importSignals(e.target.files[0]); e.target.value = ''; });

    // Live capture
    captureBtn.addEventListener('click', () => captureRunning ? stopCapture() : startCapture());
    captureMenuStartBtn.addEventListener('click', () => captureRunning ? stopCapture() : startCapture());
    document.getElementById('refreshIfacesBtn').addEventListener('click', async () => {
        await populateCaptureInterfaces();
        showMessage(`Interfaces: ${[...captureIfaceSelect.options].map(o => o.value).join(', ')}`, 'info');
    });
    populateCaptureInterfaces();
    captureIfaceSelect.addEventListener('mousedown', populateCaptureInterfaces);
    captureIfaceSelect.addEventListener('focus', populateCaptureInterfaces);
    if (!window.__TAURI__) {
        // plain browser: no backend to capture with
        captureMenuStartBtn.disabled = true;
        document.getElementById('refreshIfacesBtn').disabled = true;
        captureMenuStartBtn.title = 'Live capture requires the desktop app';
    }

    // Bit map selection → signal
    setupBitmapSelection();

    // Help
    document.getElementById('shortcutsBtn').addEventListener('click', showShortcutsDialog);
    document.getElementById('formatsBtn').addEventListener('click', showFormatsDialog);
    document.getElementById('aboutBtn').addEventListener('click', showAboutDialog);
    document.getElementById('dialogClose').addEventListener('click', closeDialog);
    dialogBackdrop.addEventListener('click', e => { if (e.target === dialogBackdrop) closeDialog(); });

    setupMenus();

    // Keyboard navigation
    document.addEventListener('keydown', handleKeyNav);

    // Context menu
    hexDumpContainer.addEventListener('contextmenu', onHexContextMenu);
    document.addEventListener('click', () => { contextMenu.style.display = 'none'; });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') contextMenu.style.display = 'none'; });
    contextMenu.querySelectorAll('.context-item').forEach(item => {
        item.addEventListener('click', e => {
            e.stopPropagation();
            if (contextMenuFrame) copyFrameAs(contextMenuFrame, item.dataset.format);
            contextMenu.style.display = 'none';
        });
    });
}

// ── Menu bar ──────────────────────────────────────────────────────────────────
// Click a title to open; while one is open, hovering another switches to it.
// Keys: ↓/↑ move between items, ←/→ between menus, Esc closes and returns
// focus to the title. A click outside or on an item closes it.
let openMenuEl = null;
function setupMenus() {
    const menus = [...document.querySelectorAll('.menubar .menu')];
    const items = m => [...m.querySelectorAll('.menu-item')].filter(i => !i.disabled);
    const open = (m, focusFirst = false) => {
        if (openMenuEl && openMenuEl !== m) close();
        openMenuEl = m;
        m.classList.add('open');
        m.querySelector('.menu-btn').setAttribute('aria-expanded', 'true');
        if (focusFirst) items(m)[0]?.focus();
    };
    const close = (refocus = false) => {
        if (!openMenuEl) return;
        const m = openMenuEl;
        m.classList.remove('open');
        m.querySelector('.menu-btn').setAttribute('aria-expanded', 'false');
        openMenuEl = null;
        if (refocus) m.querySelector('.menu-btn').focus();
    };
    menus.forEach((m, mi) => {
        const btn = m.querySelector('.menu-btn');
        btn.addEventListener('click', e => { e.stopPropagation(); openMenuEl === m ? close() : open(m); });
        btn.addEventListener('mouseenter', () => { if (openMenuEl && openMenuEl !== m) open(m); });
        btn.addEventListener('keydown', e => {
            if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(m, true); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); menus[(mi + 1) % menus.length].querySelector('.menu-btn').focus(); }
            else if (e.key === 'ArrowLeft')  { e.preventDefault(); menus[(mi - 1 + menus.length) % menus.length].querySelector('.menu-btn').focus(); }
        });
        m.querySelector('.menu-list').addEventListener('keydown', e => {
            const list = items(m), i = list.indexOf(document.activeElement);
            if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
            else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                e.preventDefault();
                const next = menus[(mi + (e.key === 'ArrowRight' ? 1 : -1) + menus.length) % menus.length];
                open(next, true);
            }
            else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
            else if (e.key === 'Tab') close();
            e.stopPropagation();   // menu keys are not app shortcuts
        });
        m.querySelectorAll('.menu-item').forEach(it => it.addEventListener('click', () => close()));
    });
    document.addEventListener('click', e => { if (openMenuEl && !openMenuEl.contains(e.target)) close(); });
}

// ── Log panel, compact rows, sorting ─────────────────────────────────────────
function setLogPanel(show) {
    inputSection.classList.toggle('collapsed', !show);
    toggleLogPanelBtn.setAttribute('aria-checked', String(show));
    if (show) logInput.focus();
    // the hex dump and charts get the freed width
    if (chart) chart.resize();
    if (document.querySelector('.tab-btn.active')?.dataset.tab === 'bitmap') renderBitMap();
}

function setCompactHex(on) {
    document.body.classList.toggle('hex-compact', on);
    compactHexBtn.setAttribute('aria-checked', String(on));
    compactHexToggle.checked = on;
    // keep the same frame at the top when the row height changes
    const topFrame = Math.floor(hexDumpContainer.scrollTop / VS_ROW_H);
    VS_ROW_H = on ? VS_ROW_H_COMPACT : VS_ROW_H_NORMAL;
    vsScrollKey = '';   // force a rebuild without resetting the keyboard cursor
    const idx = hexFrameIdx, bidx = hexByteIdx;
    renderHexDump();
    hexFrameIdx = idx; hexByteIdx = bidx;
    hexDumpContainer.scrollTop = topFrame * VS_ROW_H;
    vsUpdate();
}

function setIdSort(mode) {
    idSortMode = ['id', 'changing', 'rate'].includes(mode) ? mode : 'id';
    idSortSelect.value = idSortMode;
    document.querySelectorAll('[data-sort]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.sort === idSortMode)));
    updateIdList();
}

// ── Demo data ─────────────────────────────────────────────────────────────────
// The synthetic bench-drive log and DBC ship inside the app (src/demo/), so
// File → Open Demo Data works offline in an installed build. They're loaded
// on demand with a <script> tag, the same way the bundled chart library is
// loaded, so nothing is fetched at startup.
let demoLoading = null;
function loadDemoScript() {
    if (window.CANPG_DEMO) return Promise.resolve(window.CANPG_DEMO);
    if (!demoLoading) demoLoading = new Promise((resolve, reject) => {
        const el = document.createElement('script');
        el.src = 'demo/demo-data.js';
        el.onload = () => window.CANPG_DEMO ? resolve(window.CANPG_DEMO) : reject(new Error('demo data missing'));
        el.onerror = () => { demoLoading = null; reject(new Error('could not load demo data')); };
        document.head.appendChild(el);
    });
    return demoLoading;
}

async function openDemoData() {
    try {
        showMessage('Loading demo data…', 'info');
        const demo = await loadDemoScript();
        logInput.value = demo.log;
        parseLog({ quiet: true });                      // parse first: it clears annotations
        const r = applyDBC(parseDBC(demo.dbc));
        updateIdList();
        renderAnnotations();
        renderHexDump();
        showMessage(`Demo loaded: synthetic 90 s bench drive, ${canFrames.length.toLocaleString()} frames, ${r.applied} DBC signals. Try ID 1F5 → Graph → Decoded Signals.`, 'success', 8000);
    } catch (err) {
        showMessage(`Demo data: ${err.message}`, 'error');
    }
}

// ── Help dialogs ─────────────────────────────────────────────────────────────
let dialogReturnFocus = null;
function openDialog(title, html) {
    dialogReturnFocus = document.activeElement;
    dialogTitle.textContent = title;
    dialogBody.innerHTML = html;          // static, app-authored content only
    dialogBackdrop.hidden = false;
    document.getElementById('dialogClose').focus();
}
function closeDialog() {
    if (dialogBackdrop.hidden) return;
    dialogBackdrop.hidden = true;
    dialogReturnFocus?.focus?.();
}
function showShortcutsDialog() {
    const rows = [
        ['Ctrl+O', 'Open a log file'], ['Ctrl+S', 'Save session'], ['Ctrl+Enter', 'Parse the log text'],
        ['Ctrl+L', 'Show / hide the log input'], ['1 – 5', 'Switch tabs'], ['F', 'Focus the frame filter'],
        ['C', 'Compact hex rows'], ['↑ / ↓', 'Step through frames (Hex Dump)'],
        ['← / →', 'Inspect bytes of the current frame (Hex Dump)'], ['Esc', 'Close menus, dialogs, byte details'],
        ['?', 'This list'], ['Alt+F … ', 'Menus: open with a click, then ↑ ↓ ← → and Enter']
    ];
    openDialog('Keyboard shortcuts', `<table>${rows.map(([k, d]) => `<tr><td>${k}</td><td>${d}</td></tr>`).join('')}</table>`);
}
function showFormatsDialog() {
    openDialog('Supported formats', `
        <table>
        <tr><td>candump -L</td><td><code>(1720000000.123456) can0 123#AABB…</code>, 29-bit IDs, CAN FD (<code>##</code>); remote frames skipped</td></tr>
        <tr><td>Vector .asc</td><td><code>0.010000 1  123  Rx  d 8 AA BB …</code>, extended IDs (<code>x</code>), <code>CANFD</code> lines; remote and error frames skipped</td></tr>
        <tr><td>PCAN .trc</td><td>v1.0 to v2.1, including CAN FD; RTR, status and error lines skipped</td></tr>
        <tr><td>bare</td><td><code>123#AABB…</code>; no timestamps, so rates are not shown</td></tr>
        <tr><td>DBC</td><td>Intel and Motorola, signed, factor/offset, 29-bit IDs, simple multiplexing</td></tr>
        </table>
        <p style="margin-top:0.7rem">The .trc/.asc parsers are cross-checked against python-can and the DBC decoder against cantools.</p>`);
}
function showAboutDialog() {
    openDialog('About', `
        <p><strong>CAN Frame Playground</strong> v${APP_VERSION}</p>
        <p>A passive CAN bus log analyzer: it reads logs and listens on an interface, and has no code path that transmits frames.</p>
        <p>All processing is local. The app makes no network requests and has no telemetry.</p>
        <p>MIT licensed. Source and audit reports: github.com/numbpill3d/can-playground</p>`);
}

// ── Graph Toolbar State ────────────────────────────────────────────────────────
function updateGraphToolbarState() {
    const t = graphChartType.value;
    const valuesOnly = t === 'values';
    graphDeltaMode.disabled  = !valuesOnly;
    graphHideStatic.disabled = !valuesOnly;
    deltaModeLbl.classList.toggle('toolbar-option-disabled', !valuesOnly);
    hideStaticLbl.classList.toggle('toolbar-option-disabled', !valuesOnly);
    graphStackSignals.disabled = t !== 'signals';
    stackSignalsLbl.classList.toggle('toolbar-option-disabled', t !== 'signals');
    resetZoomBtn.style.display = chart ? '' : 'none';
}

// ── Parse ─────────────────────────────────────────────────────────────────────
function parseLog(opts = {}) {
    const input = logInput.value.trim();
    if (!input) { showMessage('Paste some CAN log data first', 'error'); return; }
    // a running capture would keep appending its frames to the new log
    if (captureRunning) stopCapture();
    if (liveUpdateTimer) { clearTimeout(liveUpdateTimer); liveUpdateTimer = null; }
    liveDirtyIds.clear();
    pendingSignals.clear();
    framesFromText = true;

    canFrames = [];
    canGroups.clear();
    annotations.clear();
    fieldAnalysisMap.clear();
    graphOverlayIds.clear();

    analysisState.clear();
    const lines = input.split('\n');
    let parsed = 0, errors = 0;

    for (let li = 0; li < lines.length; li++) {
        const line = lines[li].trim();
        if (!line || isHeaderLine(line)) continue;
        try {
            const frame = parseLine(line, li);
            if (frame) { addFrame(frame); parsed++; }
        } catch { errors++; }
    }

    canGroups.forEach((_, id) => refreshAnalysis(id));

    updateIdList();
    updateFrameCount();
    parseStats.textContent = `${parsed.toLocaleString()} frames · ${canGroups.size} IDs${errors ? ` · ${errors} lines skipped` : ''}`;
    if (!opts.quiet) showMessage(`Parsed ${parsed.toLocaleString()} frames${errors ? ` (${errors} skipped)` : ''}`, errors && !parsed ? 'error' : 'success');
    if (canGroups.size > 0) {
        selectCanId(Array.from(canGroups.keys())[0]);
        setLogPanel(false);      // give the views the room once there's data
    }
}

// Header/comment lines of .asc and .trc files: skipped, not counted as errors.
function isHeaderLine(line) {
    return line.startsWith(';') || line.startsWith('//') ||
        /^(?:[\d.]+\s+)?(date|base|internal events|no internal events|begin triggerblock|end triggerblock|start of measurement)/i.test(line);
}

function addFrame(frame) {
    canFrames.push(frame);
    let g = canGroups.get(frame.id);
    if (!g) {
        g = []; canGroups.set(frame.id, g);
        const pend = pendingSignals.get(frame.id);
        if (pend) { mergeAnnotations(frame.id, pend); pendingSignals.delete(frame.id); }
    }
    frame.gi = g.length;              // index within its ID group (O(1) lookup later)
    g.push(frame);
    let a = analysisState.get(frame.id);
    if (!a) { a = { n: 0, prev: null, bytes: [], tmin: Infinity, tmax: -Infinity }; analysisState.set(frame.id, a); }
    analysisAdd(a, frame.payload);
    if (frame.timestamp < a.tmin) a.tmin = frame.timestamp;
    if (frame.timestamp > a.tmax) a.tmax = frame.timestamp;
}

function parseLine(line, idx = 0) {
    line = line.trim();
    // candump -L: (ts) iface ID#payload   (classic CAN)
    const m1 = line.match(/^\((\d+\.\d+)\)\s+\S+\s+([0-9A-Fa-f]+)#([0-9A-Fa-f]*)$/);
    if (m1) return buildFrame(normalizeId(m1[2]), parseFloat(m1[1]), m1[3]);

    // candump -L CAN FD: (ts) iface ID##<flags nibble><payload>
    const mfd = line.match(/^\((\d+\.\d+)\)\s+\S+\s+([0-9A-Fa-f]+)##[0-9A-Fa-f]([0-9A-Fa-f]*)$/);
    if (mfd) return buildFrame(normalizeId(mfd[2]), parseFloat(mfd[1]), mfd[3]);

    // candump -L remote frame: (ts) iface ID#R[len] -> no payload, skip quietly
    if (/^\((\d+\.\d+)\)\s+\S+\s+[0-9A-Fa-f]+#R\d*$/i.test(line)) return null;

    // .asc and .trc are column formats: tokenise once, try each layout
    const tokens = line.split(/\s+/);
    const asc = parseAscLine(tokens);
    if (asc !== undefined) return asc;
    const trc = parseTrcLine(tokens);
    if (trc !== undefined) return trc;

    // simple: ID#payload. No timestamps in this format: 1 ms per line is
    // assigned and the frame is flagged, so views can say the timing is synthetic.
    const m2 = line.match(/^([0-9A-Fa-f]+)#([0-9A-Fa-f]*)$/);
    if (m2) {
        const f = buildFrame(normalizeId(m2[1]), idx * 0.001, m2[2]);
        f.syntheticTime = true;
        return f;
    }

    throw new Error('no match');
}

// "AA"/"aa"/"aA" -> 170 for every two-digit hex token: one lookup per data
// byte instead of a regex test plus parseInt.
const HEX_BYTE_VALUE = new Map();
for (let v = 0; v < 256; v++) {
    const h = v.toString(16).padStart(2, '0');
    for (const a of new Set([h[0], h[0].toUpperCase()]))
        for (const b of new Set([h[1], h[1].toUpperCase()])) HEX_BYTE_VALUE.set(a + b, v);
}
// CAN FD DLC codes 9–15 stand for 12, 16, 20, 24, 32, 48 and 64 bytes.
const FD_DLC_LEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];
const isDir = s => s === 'Rx' || s === 'Tx';
const isHexId = s => /^[0-9A-Fa-f]{1,8}$/.test(s);

// Exactly `len` data bytes from tokens t[from…]. Tokens after them (Vector's
// "Length = …", PEAK's "BUSHEAVY") are ignored.
function takeBytes(t, from, len) {
    if (!Number.isInteger(len) || len < 0 || len > 64 || t.length - from < len) throw new Error('short payload');
    const payload = new Array(len);
    for (let k = 0; k < len; k++) {
        const v = HEX_BYTE_VALUE.get(t[from + k]);
        if (v === undefined) throw new Error('bad payload byte');
        payload[k] = v;
    }
    return payload;
}
function countHexBytes(t, from) {
    let k = from;
    while (k < t.length && HEX_BYTE_VALUE.has(t[k])) k++;
    return k - from;
}
function frameFromBytes(id, timestamp, payload) {
    if (!Number.isFinite(timestamp)) throw new Error('bad timestamp');
    return { id, timestamp, payload, dlc: payload.length };
}

// Vector .asc, from whitespace tokens t. Returns a frame, null for a line to
// skip quietly (remote or error frame), or undefined if the line is not ASC.
//   classic: "0.000123 1  18FEF100x  Rx   d 8  AA BB …"   (x = 29-bit ID)
//   remote:  "0.019500 1  123        Rx   r 4"
//   error:   "0.039500 1  ErrorFrame"
//   CAN FD:  "0.029500 CANFD 1 Rx 456 [name] <brs> <esi> <dlc> <len> <data…> …"
function parseAscLine(t) {
    if (t.length < 3 || !/^\d+\.\d+$/.test(t[0])) return undefined;
    const ts = parseFloat(t[0]);
    if (/^canfd$/i.test(t[1])) {
        // <ch> <dir> <id> [symbolic name] <brs> <esi> <dlc> <data length> <data…>
        if (t.length < 9 || !isDir(t[3])) return undefined;
        const idm = t[4].match(/^([0-9A-Fa-f]{1,8})(x?)$/i);
        if (!idm) return undefined;
        let i = 5;
        if (t[i] !== '0' && t[i] !== '1') i++;               // optional symbolic name
        const len = parseInt(t[i + 3], 10);
        if (len === 0 && t[i + 2] !== '0') return null;      // remote request
        return frameFromBytes(normalizeId(idm[1], !!idm[2]), ts, takeBytes(t, i + 4, len));
    }
    if (!/^\d+$/.test(t[1])) return undefined;
    if (/^errorframe$/i.test(t[2])) return null;
    const idm = t[2].match(/^([0-9A-Fa-f]{1,8})(x?)$/i);
    if (!idm || t.length < 5 || !isDir(t[3])) return undefined;
    if (t[4] === 'r' || t[4] === 'R') return null;           // remote frame: no data
    if (t[4] !== 'd' && t[4] !== 'D') return undefined;
    return frameFromBytes(normalizeId(idm[1], !!idm[2]), ts, takeBytes(t, 6, FD_DLC_LEN[parseInt(t[5], 16)] ?? -1));
}

// PCAN .trc, every layout in PEAK's spec (timestamps in ms), from whitespace
// tokens t. Returns a frame, null for a line to skip quietly (RTR, status,
// error), or undefined if the line is not TRC.
//   v1.0  "1)  1059  0300  8  data"                  no direction column
//   v1.1  "1)  1059.9  Rx  0300  8  data"
//   v1.2  "1)  1059.9  1  Rx  0300  8  data"         + bus
//   v1.3  "1)  1059.9  1  Rx  0300  -  8  data"      + reserved "-"
//   v2.x  "1  1059.900  DT  [bus]  0300  Rx  [-]  8  data"   no ")" after N;
//         v2.0's length column is a byte count, v2.1's is the DLC code
function parseTrcLine(t) {
    if (t.length < 4 || !/^\d+\)?$/.test(t[0]) || !/^[\d.]+$/.test(t[1])) return undefined;
    const ts = parseFloat(t[1]) / 1000;
    let i;                                                    // index of the ID token
    if (t[0].endsWith(')')) {
        if (t[2] === 'Warng' || t[2] === 'Error' || t[3] === 'Warng' || t[3] === 'Error') return null;
        i = isDir(t[2]) ? 3                                   // v1.1
            : isDir(t[3]) && /^\d+$/.test(t[2]) ? 4          // v1.2/1.3 (bus, dir)
            : 2;                                              // v1.0
    } else {
        const type = t[2];
        if (!/^[A-Z]{2}$/.test(type)) return undefined;
        if (!['DT', 'FD', 'FB', 'FE', 'BI', 'RR'].includes(type)) return null;  // status/error/event
        const d = isDir(t[4]) ? 4 : isDir(t[5]) ? 5 : -1;    // [bus] ID dir
        if (d < 0) return undefined;
        if (type === 'RR') return null;
        i = d - 1;
    }
    if (!isHexId(t[i])) return undefined;
    let j = i + 1;
    if (!t[0].endsWith(')')) j++;                             // v2: skip direction
    if (t[j] === '-') j++;                                    // v1.3/v2.1 reserved column
    const lenField = parseInt(t[j], 10);
    if (t[j + 1] === 'RTR') return null;
    // v2.0 gives a byte count, v2.1 a DLC code (9-15 = 12-64 bytes for CAN FD):
    // whichever matches the number of data bytes present is the one in use.
    const n = countHexBytes(t, j + 1);
    const len = n !== lenField && FD_DLC_LEN[lenField] === n ? n : lenField;
    return frameFromBytes(normalizeId(t[i]), ts, takeBytes(t, j + 1, len));
}

function buildFrame(id, timestamp, hex) {
    if (hex.length % 2 !== 0) throw new Error('payload must contain complete bytes');
    if (hex.length > 128) throw new Error('payload longer than 64 bytes');
    if (!Number.isFinite(timestamp)) throw new Error('bad timestamp');
    const payload = [];
    for (let i = 0; i < hex.length; i += 2) payload.push(parseInt(hex.substr(i, 2), 16));
    return { id, timestamp, payload, dlc: payload.length };
}

// ── Field Analysis ────────────────────────────────────────────────────────────
// Incremental per-ID byte analysis: O(1) per frame, so live capture does not
// re-scan the whole history on every UI refresh.
let analysisState = new Map();   // id -> { n, prev, bytes: [{ changes, seen:Uint8Array, unique }] }

function analysisAdd(a, payload) {
    for (let j = 0; j < payload.length; j++) {
        let b = a.bytes[j];
        if (!b) { b = { changes: 0, seen: new Uint8Array(256), unique: 0 }; a.bytes[j] = b; }
        const v = payload[j];
        if (!b.seen[v]) { b.seen[v] = 1; b.unique++; }
        if (a.prev && j < a.prev.length && a.prev[j] !== v) b.changes++;
    }
    a.prev = payload;
    a.n++;
}

function refreshAnalysis(id) {
    const a = analysisState.get(id);
    if (!a || a.n < 2) { fieldAnalysisMap.set(id, []); return; }
    fieldAnalysisMap.set(id, a.bytes.map((b, j) => ({
        bytePosition: j,
        changes: b.changes,
        changeFrequency: b.changes / (a.n - 1),
        uniqueValues: b.unique,
        isStable: b.unique <= 1,
        isVariable: b.unique > 1
    })));
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
function updateIdList() {
    if (!canGroups.size) {
        idList.innerHTML = '<p class="empty-message">No data loaded.</p>';
        return;
    }
    idList.innerHTML = '';
    // Sorted only here (structural rebuilds), never on a live tick, so entries
    // don't jump around under the cursor while frames stream in.
    for (const id of sortedIds()) {
        const frames = canGroups.get(id);
        const div = document.createElement('div');
        div.className = id === selectedId ? 'id-item selected' : 'id-item';
        div.dataset.id = id;
        const label = idLabels.get(id) || '';
        div.innerHTML = `
            <div class="id-info">
                <span class="id-hex">${escapeHtml(id)}</span>
                <span class="id-count">${frames.length} frames</span>
            </div>
            <div class="id-stats">${idStatsHtml(id)}</div>
            <div class="id-activity" title="Message rate relative to the busiest ID"><div style="width:${activityPct(id)}%"></div></div>
            <div class="id-label-area" data-id="${id}">
                <span class="id-label-text ${label ? '' : 'id-label-placeholder'}">${escapeHtml(label || 'double-click to label')}</span>
            </div>`;
        div.addEventListener('click', () => selectCanId(id));
        div.querySelector('.id-label-area').addEventListener('dblclick', e => {
            e.stopPropagation();
            startLabelEdit(div.querySelector('.id-label-area'), id);
        });
        idList.appendChild(div);
    }
    if (idFilter.value) filterIds();   // keep the sidebar filter across rebuilds
}

function idStatsHtml(id) {
    const changing = changingBytes(id);
    const hz = idRateHz(id);
    // earliest to latest (tracked per frame), not last minus first: logs can be out of order
    const a = analysisState.get(id);
    const dur = (a && a.n ? a.tmax - a.tmin : 0).toFixed(3);
    return `<span class="id-hz" title="Average rate over ${dur}s">${hz === null ? '— Hz' : formatHz(hz)}</span>` +
        `<span class="id-dur">${dur}s</span>` + (changing
        ? `<span class="id-changing">${changing} changing</span>`
        : `<span class="id-static">static</span>`);
}

function changingBytes(id) {
    return (fieldAnalysisMap.get(id) || []).filter(f => f.isVariable).length;
}

// Average message rate from the tracked time range: O(1) per ID. null when it
// can't be known (one frame, zero span, or a format without timestamps).
function idRateHz(id) {
    const a = analysisState.get(id), g = canGroups.get(id);
    if (!a || a.n < 2 || g?.[0]?.syntheticTime) return null;
    const span = a.tmax - a.tmin;
    return span > 0 ? (a.n - 1) / span : null;
}
function formatHz(hz) {
    return hz >= 100 ? `${Math.round(hz)} Hz` : hz >= 10 ? `${hz.toFixed(1)} Hz` : `${hz.toFixed(2)} Hz`;
}
function activityPct(id) {
    let max = 0;
    for (const k of canGroups.keys()) { const r = idRateHz(k) ?? 0; if (r > max) max = r; }
    const r = idRateHz(id);
    if (r === null || max === 0) {   // no timing: fall back to frame-count share
        let n = 0; for (const g of canGroups.values()) if (g.length > n) n = g.length;
        return n ? Math.max(2, Math.round(canGroups.get(id).length / n * 100)) : 0;
    }
    return Math.max(2, Math.round(r / max * 100));
}

function sortedIds() {
    const ids = Array.from(canGroups.keys());
    const byId = (a, b) => parseInt(a, 16) - parseInt(b, 16);
    if (idSortMode === 'changing') return ids.sort((a, b) => changingBytes(b) - changingBytes(a) || byId(a, b));
    if (idSortMode === 'rate') return ids.sort((a, b) => (idRateHz(b) ?? canGroups.get(b).length) - (idRateHz(a) ?? canGroups.get(a).length) || byId(a, b));
    return ids.sort(byId);
}

function filterIds() {
    const s = idFilter.value.toLowerCase();
    document.querySelectorAll('.id-item').forEach(el =>
        el.style.display = el.dataset.id.toLowerCase().includes(s) ? '' : 'none');
}

function setSelectedIdTitle(id) {
    const frames = canGroups.get(id);
    const lbl    = idLabels.get(id);
    selectedIdTitle.textContent = `CAN ID: ${id}${lbl ? '  (' + lbl + ')' : ''}  ·  ${frames.length} frames  ·  DLC ${frames[0].dlc}`;
}

function selectCanId(id) {
    if (id !== selectedId) clearBitmapSelection();
    selectedId = id;
    document.querySelectorAll('.id-item').forEach(el => el.classList.remove('selected'));
    document.querySelector(`.id-item[data-id="${id}"]`)?.classList.add('selected');

    setSelectedIdTitle(id);

    renderHexDump();
    renderAnnotations();
    const activeTab = document.querySelector('.tab-btn.active')?.dataset.tab;
    if (activeTab === 'graph')  setTimeout(renderGraph, 20);
    if (activeTab === 'bitmap') setTimeout(renderBitMap, 20);
    if (activeTab === 'stats')  renderStats();
}

// ── Hex Dump ──────────────────────────────────────────────────────────────────
// Returns null for an empty filter, else the parsed conditions; parts that
// don't parse are listed in .invalid so the UI can say so.
function parseFrameFilter(str) {
    if (!str.trim()) return null;
    const conditions = [];
    conditions.invalid = [];
    const parts = str.trim().split(/\s*&&\s*|\s+(?=B\d)/i);
    for (const part of parts) {
        const m = part.trim().match(/^B(\d+)\s*(==|!=|>=|<=|>|<)\s*(0x[0-9a-fA-F]+|\d+)$/i);
        if (m) conditions.push({
            byte: parseInt(m[1]),
            op: m[2],
            val: /^0x/i.test(m[3]) ? parseInt(m[3], 16) : parseInt(m[3])
        });
        else if (part.trim()) conditions.invalid.push(part.trim());
    }
    return conditions;
}

function applyFilter(frames, conds) {
    if (!conds || !conds.length) return frames;
    return frames.filter(f => conds.every(c => {
        if (c.byte >= f.payload.length) return false;
        const v = f.payload[c.byte];
        switch (c.op) {
            case '==': return v === c.val;
            case '!=': return v !== c.val;
            case '>':  return v > c.val;
            case '<':  return v < c.val;
            case '>=': return v >= c.val;
            case '<=': return v <= c.val;
        }
    }));
}

function buildByteCoverage(id) {
    const coverage = {};
    (annotations.get(id) || []).forEach((ann, idx) => {
        const bytes = new Set(signalBitPositions(ann).map(p => p >> 3));
        for (const b of bytes) {
            if (!coverage[b]) coverage[b] = [];
            coverage[b].push({ name: ann.name, idx });
        }
    });
    return coverage;
}

function renderHexDump() {
    if (!selectedId || !canGroups.has(selectedId)) {
        hexDumpContainer.innerHTML = '<p class="empty-message">Select a CAN ID to view hex dump</p>';
        hexDumpContainer.onscroll = null;
        vs = null;
        return;
    }

    const allFrames = canGroups.get(selectedId);
    const conds = parseFrameFilter(frameFilterInput.value);
    const frames = applyFilter(allFrames, conds);

    if (conds?.invalid.length) {
        filterCount.textContent = `not understood: ${conds.invalid.join(', ')}`;
        filterCount.style.color = 'var(--danger)';
    } else if (conds) {
        filterCount.textContent = `${frames.length} / ${allFrames.length}`;
        filterCount.style.color = frames.length < allFrames.length ? 'var(--warning)' : 'var(--success)';
    } else {
        filterCount.textContent = '';
    }

    if (!frames.length) {
        hexDumpContainer.innerHTML = '<p class="empty-message">No frames match the filter</p>';
        hexDumpContainer.onscroll = null;
        vs = null;
        return;
    }

    const maxLen    = maxPayloadLen(frames);
    const hlType    = highlightMode.value;
    const baseFrame = allFrames[0];
    const coverage  = buildByteCoverage(selectedId);
    const origIdxs  = frames.map(f => f.gi);   // was indexOf(): O(n²) per filter keystroke
    const colCount  = maxLen + 2;

    // Preserve scroll position when only highlight/annotation changes, not ID/filter
    const renderKey = `${selectedId}::${frameFilterInput.value}`;
    const savedScrollTop = (vsScrollKey === renderKey) ? hexDumpContainer.scrollTop : 0;
    if (vsScrollKey !== renderKey) { hexFrameIdx = -1; hexByteIdx = -1; }   // keyboard cursor starts over on a new view
    vsScrollKey = renderKey;

    vs = { frames, allFrames, origIdxs, t0: minTimestamp(allFrames), maxLen, hlType, baseFrame, coverage };

    // Build thead
    let thead = '<tr><th class="col-idx">#</th><th class="col-time">t (s)</th>';
    for (let j = 0; j < maxLen; j++) {
        const cov    = coverage[j];
        const badges = cov
            ? cov.map(c => `<span class="sig-badge" style="background:${getColor(c.idx,0.75)}">${escapeHtml(c.name)}</span>`).join('')
            : '';
        thead += `<th class="col-byte">${badges}<span>B${j}</span></th>`;
    }
    thead += '</tr>';

    hexDumpContainer.innerHTML = `<table class="hex-table">
        <thead>${thead}</thead>
        <tbody>
            <tr id="vsTop" class="vs-spacer"><td colspan="${colCount}"></td></tr>
            <tr id="vsBot" class="vs-spacer"><td colspan="${colCount}"></td></tr>
        </tbody>
    </table>`;

    hexDumpContainer.scrollTop = savedScrollTop;
    hexDumpContainer.onscroll = vsOnScroll;
    requestAnimationFrame(vsUpdate);
}

function vsOnScroll() {
    if (!vsPending) {
        vsPending = true;
        requestAnimationFrame(() => { vsPending = false; vsUpdate(); });
    }
}

function vsUpdate() {
    if (!vs) return;
    const { frames, allFrames, origIdxs, t0, maxLen, hlType, baseFrame, coverage } = vs;

    const scrollTop = hexDumpContainer.scrollTop;
    const viewH     = hexDumpContainer.clientHeight;
    const firstVis  = Math.max(0, Math.floor(scrollTop / VS_ROW_H) - VS_BUFFER);
    const lastVis   = Math.min(frames.length - 1, Math.ceil((scrollTop + viewH) / VS_ROW_H) + VS_BUFFER);

    const topEl = document.getElementById('vsTop');
    const botEl = document.getElementById('vsBot');
    if (!topEl || !botEl) return;

    topEl.firstElementChild.style.height = (firstVis * VS_ROW_H) + 'px';
    botEl.firstElementChild.style.height = (Math.max(0, frames.length - 1 - lastVis) * VS_ROW_H) + 'px';

    // Remove current data rows
    topEl.parentElement.querySelectorAll('.hex-row').forEach(r => r.remove());

    // Insert new rows before vsBot
    let rowsHtml = '';
    for (let i = firstVis; i <= lastVis; i++) {
        rowsHtml += buildRowHtml(frames[i], origIdxs[i], i, t0, maxLen, hlType, baseFrame, coverage, frames);
    }
    botEl.insertAdjacentHTML('beforebegin', rowsHtml);
    // (right-click is handled by one delegated listener on the container)
}

function onHexContextMenu(e) {
    const row = e.target.closest?.('.hex-row');
    if (!row || !vs) return;
    e.preventDefault();
    contextMenuFrame = vs.allFrames[parseInt(row.dataset.frameIdx)];
    showContextMenu(e.pageX, e.pageY);
}

function buildRowHtml(frame, origIdx, frameIdx, t0, maxLen, hlType, baseFrame, coverage, displayedFrames) {
    const rel = (frame.timestamp - t0).toFixed(3);
    let html = `<tr class="hex-row${frameIdx === hexFrameIdx ? ' kbd-current' : ''}" data-frame-idx="${origIdx}">`;
    html += `<td class="col-idx">${origIdx}</td>`;
    html += `<td class="col-time">${rel}</td>`;

    for (let j = 0; j < maxLen; j++) {
        const v = j < frame.payload.length ? frame.payload[j] : null;
        if (v === null) { html += `<td class="byte-cell byte-missing">--</td>`; continue; }

        const hex = v.toString(16).toUpperCase().padStart(2, '0');
        const bin = v.toString(2).padStart(8, '0');
        let cellClass = 'byte-cell';
        let deltaInd = '';
        let tooltipDelta = '';

        const cov = coverage[j];
        const sigBorder = cov ? `style="border-bottom: 3px solid ${getColor(cov[0].idx, 0.9)}"` : '';

        if (hlType !== 'none') {
            const refFrame = hlType === 'baseline' ? baseFrame : (frameIdx > 0 ? displayedFrames[frameIdx - 1] : null);
            if (refFrame && j < refFrame.payload.length) {
                const rv = refFrame.payload[j];
                if (rv !== v) {
                    const diff = v - rv;
                    deltaInd = diff > 0 ? ' <span class="delta-up">▲</span>' : ' <span class="delta-down">▼</span>';
                    const ref = `0x${rv.toString(16).toUpperCase().padStart(2,'0')}`;
                    tooltipDelta = `Δ ${diff > 0 ? '+' : ''}${diff} from ${hlType === 'baseline' ? 'baseline' : 'prev'} (${ref})`;
                    const abs = Math.abs(diff);
                    if (abs > 200) cellClass += ' changed-heavy';
                    else if (abs > 50) cellClass += ' changed-medium';
                    else cellClass += ' changed-light';
                }
            }
        }

        if (frameIdx === hexFrameIdx && j === hexByteIdx) {
            cellClass += ' kbd-cell';
            // open the details below the cell when the row is in the upper half
            if (frameIdx * VS_ROW_H - hexDumpContainer.scrollTop < hexDumpContainer.clientHeight / 2) cellClass += ' tt-below';
        }

        const sigLabel = cov ? `<div class="tt-signal">Signal: ${escapeHtml(cov.map(c => c.name).join(', '))}</div>` : '';
        const tooltip = `
            <div class="tt-title">B${j} · frame ${origIdx}</div>
            <div class="tt-row"><span>Hex</span><span>0x${hex}</span></div>
            <div class="tt-row"><span>Dec</span><span>${v}</span></div>
            <div class="tt-row"><span>Bin</span><span>${bin.slice(0,4)} ${bin.slice(4)}</span></div>
            ${tooltipDelta ? `<div class="tt-delta">${tooltipDelta}</div>` : ''}
            ${sigLabel}`;

        html += `<td class="${cellClass}" ${sigBorder}>
            <div class="cell-inner">
                <span class="cell-hex">0x${hex}${deltaInd}</span>
                <span class="cell-dec">${v}</span>
            </div>
            <div class="cell-tooltip">${tooltip}</div>
        </td>`;
    }
    html += '</tr>';
    return html;
}

// ── Graph ─────────────────────────────────────────────────────────────────────
function toggleIdOverlayPanel() {
    const visible = idOverlayPanel.style.display !== 'none';
    if (visible) {
        idOverlayPanel.style.display = 'none';
        compareIdsBtn.textContent = 'Compare IDs ▾';
    } else {
        buildIdOverlayPanel();
        idOverlayPanel.style.display = 'flex';
        compareIdsBtn.textContent = 'Compare IDs ▴';
    }
}

function buildIdOverlayPanel() {
    const ids = Array.from(canGroups.keys()).sort((a, b) => parseInt(a, 16) - parseInt(b, 16));
    idOverlayPanel.innerHTML = ids
        .filter(id => id !== selectedId)
        .map(id => `
            <label class="overlay-id-option">
                <input type="checkbox" ${graphOverlayIds.has(id) ? 'checked' : ''} data-id="${escapeHtml(id)}">
                <span>${escapeHtml(id)}</span>
            </label>`)
        .join('');
    idOverlayPanel.querySelectorAll('input').forEach(cb => {
        cb.addEventListener('change', () => {
            cb.checked ? graphOverlayIds.add(cb.dataset.id) : graphOverlayIds.delete(cb.dataset.id);
            renderGraph();
        });
    });
}

function renderGraph() {
    if (!selectedId || !canGroups.has(selectedId)) return;

    const chartType = graphChartType.value;
    const isDelta   = graphDeltaMode.checked;
    const hideStatic = graphHideStatic.checked;
    const activeIds  = [selectedId, ...graphOverlayIds].filter(id => canGroups.has(id));
    const multiId    = activeIds.length > 1;

    const primaryFrames = canGroups.get(selectedId);
    const t0 = minTimestamp(primaryFrames);   // earliest, even if the log is out of order

    const datasets = [];
    let hiddenCount = 0;
    let sampled = false;
    let noSignalsMsg = '';

    for (const id of activeIds) {
        const frames   = timeOrdered(canGroups.get(id));
        const analysis = fieldAnalysisMap.get(id) || [];
        const idColorBase = activeIds.indexOf(id) * 8;
        const n = frames.length;
        const xs = frames.map(f => f.timestamp - t0);

        // Every series of one ID is computed first, then all are sampled at the
        // same frame indices, so a tooltip shows every series for that frame.
        const series = [];   // { label, color, ys, small }
        if (chartType === 'rate') {
            const ys = frames.map((f, i) => i === 0 ? null : (f.timestamp - frames[i-1].timestamp) * 1000);
            series.push({ label: multiId ? `${id} interval` : 'Interval (ms)', color: activeIds.indexOf(id), ys });
        } else if (chartType === 'signals') {
            const anns = annotations.get(id) || [];
            if (!anns.length && !multiId) {
                noSignalsMsg = 'No signals defined — add annotations first';
            }
            anns.forEach((ann, ai) => series.push({
                label: (multiId ? `${id} ${ann.name}` : ann.name) + (ann.unit ? ` (${ann.unit})` : ''),
                color: idColorBase + ai,
                ys: frames.map(f => decodeSignalMux(ann, f.payload, anns))
            }));
        } else {
            const maxBytes = maxPayloadLen(frames);
            for (let j = 0; j < maxBytes; j++) {
                if (hideStatic && analysis[j]?.isStable) { if (!multiId) hiddenCount++; continue; }
                const ys = frames.map((f, i) => {
                    if (j >= f.payload.length) return null;
                    if (!isDelta) return f.payload[j];
                    if (i === 0) return 0;
                    const prev = frames[i-1];
                    return j < prev.payload.length ? f.payload[j] - prev.payload[j] : null;
                });
                series.push({ label: multiId ? `${id} B${j}` : `B${j}`, color: idColorBase + j, ys });
            }
        }

        const idx = alignedSampleIndices(n, series.map(s => s.ys));
        for (const sr of series) {
            const data = idx
                ? idx.map(i => ({ x: xs[i], y: sr.ys[i] }))
                : xs.map((x, i) => ({ x, y: sr.ys[i] }));
            if (chartType === 'rate' && data.length) data.shift();   // first frame has no interval
            datasets.push({
                label: sr.label,
                data,
                borderColor: getColor(sr.color),
                backgroundColor: getColor(sr.color, chartType === 'rate' ? 0.1 : 0.07),
                borderWidth: 1.5,
                pointRadius: chartType === 'rate' || n > 200 ? 0 : 2,
                pointHoverRadius: 4,
                fill: false, tension: 0, spanGaps: true
            });
        }
        if (idx) sampled = true;
    }

    graphInfo.textContent = [
        hiddenCount > 0 ? `${hiddenCount} static byte${hiddenCount !== 1 ? 's' : ''} hidden` : '',
        multiId ? `${activeIds.length} IDs overlaid` : '',
        sampled ? 'downsampled for display (min/max kept)' : '',
        noSignalsMsg
    ].filter(Boolean).join(' · ');

    // x = real time offset per frame, so IDs with different rates line up when overlaid

    // Decoded signals with very different ranges (rpm vs km/h) flatten each
    // other on one axis: give each its own stacked panel and y-axis, sharing
    // the x-axis (so zoom, pan and tooltips stay in sync).
    const stacked = chartType === 'signals' && graphStackSignals.checked && datasets.length > 1;
    const text = themeColor('--text-secondary') || '#a3a3a3';
    const grid = themeColor('--border') || '#2b2b2e';
    Chart.defaults.color = text;
    Chart.defaults.borderColor = grid;
    let yScales;
    if (stacked) {
        yScales = {};
        // Chart.js lays a stack out bottom-up; reverse so the legend order reads top-down
        datasets.forEach((d, i) => { d.yAxisID = `y${i}`; });
        [...datasets].reverse().forEach(d => {
            yScales[d.yAxisID] = {
                type: 'linear', position: 'left', stack: 'signals', stackWeight: 1, offset: true,
                grid: { color: grid }, ticks: { maxTicksLimit: 4, color: text },
                title: { display: true, text: d.label, color: d.borderColor, font: { size: 10 } }
            };
        });
    }

    if (chart) chart.destroy();
    const ctx = deltaChartEl.getContext('2d');
    chart = new Chart(ctx, {
        type: 'line',
        data: { datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            parsing: false,
            normalized: true,
            plugins: {
                legend: {
                    display: true, position: 'top',
                    labels: { boxWidth: 12, padding: 8, font: { size: 11 } }
                },
                tooltip: {
                    // single ID: all series share frame indices, so 'index' lists every series
                    mode: multiId ? 'nearest' : 'index', axis: 'x', intersect: false,
                    callbacks: {
                        title: items => `t+${items[0].parsed.x.toFixed(3)}s`,
                        label: ctx => {
                            const v = ctx.parsed.y;
                            if (v === null) return null;
                            if (chartType === 'rate') return ` ${ctx.dataset.label}: ${v.toFixed(3)} ms`;
                            if (chartType === 'signals') return ` ${ctx.dataset.label}: ${Number.isInteger(v) ? v : v.toFixed(4)}`;
                            if (isDelta) return ` ${ctx.dataset.label}: ${v >= 0 ? '+' : ''}${v}`;
                            return ` ${ctx.dataset.label}: 0x${v.toString(16).toUpperCase().padStart(2,'0')} (${v})`;
                        }
                    }
                },
                zoom: {
                    zoom: {
                        wheel: { enabled: true },
                        pinch: { enabled: true },
                        mode: 'x'
                    },
                    pan: {
                        enabled: true,
                        mode: 'x'
                    }
                }
            },
            scales: stacked ? {
                x: {
                    type: 'linear',
                    bounds: 'data',
                    title: { display: true, text: 'Time offset (s)' },
                    grid: { color: grid },
                    ticks: { maxTicksLimit: 12, maxRotation: 0, callback: (v, i, ticks) => formatTimeTick(v, ticks) }
                },
                ...yScales
            } : {
                x: {
                    type: 'linear',
                    bounds: 'data',
                    title: { display: true, text: 'Time offset (s)' },
                    grid: { color: grid },
                    ticks: { maxTicksLimit: 12, maxRotation: 0, callback: (v, i, ticks) => formatTimeTick(v, ticks) }
                },
                y: {
                    grid: { color: grid },
                    min: (chartType === 'rate' || isDelta || chartType === 'signals') ? undefined : 0,
                    max: (chartType === 'rate' || isDelta || chartType === 'signals') ? undefined : 255,
                    title: {
                        display: true,
                        text: chartType === 'rate' ? 'Interval (ms)' : chartType === 'signals' ? 'Signal value' : isDelta ? 'Delta' : 'Byte value'
                    },
                    ticks: {
                        callback: v => (chartType !== 'rate' && chartType !== 'signals' && !isDelta)
                            ? `0x${Math.round(v).toString(16).toUpperCase().padStart(2,'0')}` : v
                    }
                }
            },
            interaction: { mode: multiId ? 'nearest' : 'index', axis: 'x', intersect: false }
        }
    });
    updateGraphToolbarState();
}

// Frames sorted by time (only copies when the log is out of order, e.g. two
// concatenated captures). Chart.js with parsing:false requires sorted x.
function timeOrdered(frames) {
    for (let i = 1; i < frames.length; i++) {
        if (frames[i].timestamp < frames[i-1].timestamp)
            return frames.slice().sort((a, b) => a.timestamp - b.timestamp);
    }
    return frames;
}

// Shared downsampling for all series of one ID: per bucket keep the first
// frame plus each series' min and max frame, so spikes survive and every
// series is sampled at the same frame indices. Returns null if not needed.
// Each bucket keeps up to 1 + 2·S frames (S = series), so the bucket count is
// derived from the series count to keep every dataset near GRAPH_MAX_POINTS.
const GRAPH_MAX_POINTS = 4000;
function alignedSampleIndices(n, seriesYs) {
    if (n <= GRAPH_MAX_POINTS) return null;
    const buckets = Math.max(20, Math.floor(GRAPH_MAX_POINTS / (1 + 2 * seriesYs.length)));
    const out = [];
    for (let b = 0; b < buckets; b++) {
        const a = Math.floor(b * n / buckets), e = Math.floor((b + 1) * n / buckets);
        if (a >= e) continue;
        const pick = new Set([a]);
        for (const ys of seriesYs) {
            let mi = -1, ma = -1, mv = Infinity, Mv = -Infinity;
            for (let i = a; i < e; i++) {
                const y = ys[i];
                if (y === null || y === undefined) continue;
                if (y < mv) { mv = y; mi = i; }
                if (y > Mv) { Mv = y; ma = i; }
            }
            if (mi >= 0) pick.add(mi);
            if (ma >= 0) pick.add(ma);
        }
        for (const i of [...pick].sort((x, y) => x - y)) out.push(i);
    }
    if (out[out.length - 1] !== n - 1) out.push(n - 1);
    return out;
}

// Enough decimals that adjacent tick labels differ (zoomed-in or ms-spaced data)
function formatTimeTick(v, ticks) {
    const step = ticks.length > 1 ? Math.abs(ticks[1].value - ticks[0].value) : 1;
    const decimals = step > 0 ? Math.min(6, Math.max(0, Math.ceil(-Math.log10(step)))) : 3;
    return Number(v).toFixed(decimals);
}

// ── Bit Map ───────────────────────────────────────────────────────────────────
// Layout of the last bit-map render, used for hit-testing and selection.
let bitmapLayout = null;
// Rows selected by dragging. A row is one bit: row = byte*8 + (7 - bit), the
// display order B0 bit 7 → 0, B1 bit 7 → 0, … (Motorola sawtooth order).
let bitmapSel = null;            // { id, r0, r1 } (r0 = where the drag started)
let bitmapDragging = false;

function renderBitMap() {
    if (!selectedId || !canGroups.has(selectedId)) return;

    const frames = canGroups.get(selectedId);
    if (!frames.length) return;

    const canvas  = bitMapCanvas;
    const ctx     = canvas.getContext('2d');
    const maxBytes = maxPayloadLen(frames);

    // Subsampling for large datasets
    const subsample    = frames.length > 1000 ? Math.ceil(frames.length / 1000) : 1;
    const displayFrames = frames.filter((_, i) => i % subsample === 0);

    const BIT_H    = 7;   // px per bit row (tall enough to drag-select)
    const BYTE_GAP = 6;   // px gap between byte groups
    const LEFT     = 52;  // left margin for labels
    const TOP      = 22;
    const FW       = displayFrames.length > 600 ? 1 : displayFrames.length > 200 ? 2 : 3;
    const BYTE_H   = 8 * BIT_H + BYTE_GAP;

    canvas.width  = LEFT + displayFrames.length * FW + 16;
    canvas.height = TOP  + maxBytes * BYTE_H + 16;
    bitmapLayout = { BIT_H, BYTE_GAP, LEFT, TOP, FW, BYTE_H, maxBytes, subsample, displayFrames };

    const C = {
        bg: themeColor('--bg-primary') || '#050505',
        s0: themeColor('--bit-static0') || '#0d0d0e',
        s1: themeColor('--bit-static1') || '#3a2326',
        off: themeColor('--bit-off') || '#08080a',
        miss: themeColor('--bit-missing') || '#1a1a1c',
        sep: themeColor('--bit-sep') || '#2a2a2d',
        label: themeColor('--bit-label') || '#9a9a9a',
        num: themeColor('--bit-num') || '#55555a',
        accent: themeColor('--accent') || '#e0141e'
    };

    // Background
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Header
    ctx.fillStyle = C.label;
    ctx.font = '10px monospace';
    ctx.fillText(`${frames.length} frames${subsample > 1 ? ` · 1:${subsample} subsampled` : ''}`, LEFT, 14);

    // Pre-compute bit stability for all bits
    // One pass: OR/AND masks per byte (was 64 filter+map passes over all frames)
    const orMask = new Uint8Array(maxBytes), andMask = new Uint8Array(maxBytes).fill(0xFF);
    for (const f of frames) {
        for (let j = 0; j < f.payload.length; j++) { orMask[j] |= f.payload[j]; andMask[j] &= f.payload[j]; }
    }
    const bitStats = [];
    for (let b = 0; b < maxBytes; b++) {
        for (let bi = 7; bi >= 0; bi--) {
            const has1 = (orMask[b] >> bi) & 1, has0 = !((andMask[b] >> bi) & 1);
            bitStats.push({ toggle: !!(has0 && has1), staticVal: has1 ? 1 : 0 });
        }
    }
    bitmapLayout.bitStats = bitStats;

    const toggleCount = bitStats.filter(b => b.toggle).length;
    bitmapInfo.textContent = `${toggleCount} / ${bitStats.length} bits toggling`;

    for (let b = 0; b < maxBytes; b++) {
        const baseY = TOP + b * BYTE_H;
        const [r, g, bc] = getColorTuple(b);

        // Byte label
        ctx.fillStyle = C.label;
        ctx.font = 'bold 10px monospace';
        ctx.fillText(`B${b}`, 2, baseY + 4 * BIT_H + 3);

        for (let bi = 0; bi < 8; bi++) {
            const bit   = 7 - bi;
            const bitY  = baseY + bi * BIT_H;
            const stat  = bitStats[b * 8 + bi];

            // Bit number label
            ctx.fillStyle = C.num;
            ctx.font = '8px monospace';
            ctx.fillText(`${bit}`, LEFT - 14, bitY + BIT_H - 1);

            for (let fi = 0; fi < displayFrames.length; fi++) {
                const frame = displayFrames[fi];
                const x = LEFT + fi * FW;

                if (b >= frame.payload.length) {
                    ctx.fillStyle = C.miss;
                } else {
                    const bitVal = (frame.payload[b] >> bit) & 1;
                    if (!stat.toggle) ctx.fillStyle = bitVal ? C.s1 : C.s0;
                    else ctx.fillStyle = bitVal ? `rgba(${r},${g},${bc},0.95)` : C.off;
                }
                ctx.fillRect(x, bitY, FW, BIT_H - 1);
            }
        }

        // Separator between bytes
        if (b < maxBytes - 1) {
            ctx.fillStyle = C.sep;
            ctx.fillRect(LEFT, baseY + 8 * BIT_H + 2, displayFrames.length * FW, 2);
        }
    }

    // Selected rows
    if (bitmapSel && bitmapSel.id === selectedId) {
        const [a, z] = [Math.min(bitmapSel.r0, bitmapSel.r1), Math.max(bitmapSel.r0, bitmapSel.r1)];
        const rowY = row => TOP + (row >> 3) * BYTE_H + (row & 7) * BIT_H;
        const y0 = rowY(a), y1 = rowY(z) + BIT_H - 1, w = displayFrames.length * FW;
        ctx.fillStyle = 'rgba(224,20,30,0.22)';
        ctx.fillRect(LEFT - 16, y0 - 1, w + 18, y1 - y0 + 2);
        ctx.strokeStyle = C.accent;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(LEFT - 16.5, y0 - 1.5, w + 19, y1 - y0 + 3);
    }

    // Hover tooltip: styled overlay, not canvas.title
    canvas.onmousemove = e => {
        if (bitmapDragging) { bitmapTooltipEl.style.display = 'none'; return; }
        const hit = bitmapHit(e);
        if (!hit || hit.fi < 0 || hit.fi >= displayFrames.length) { bitmapTooltipEl.style.display = 'none'; return; }
        const { b, bi, fi } = hit, bit = 7 - bi;
        const frame   = displayFrames[fi];
        const realIdx = fi * subsample;
        const bitVal  = b < frame.payload.length ? (frame.payload[b] >> bit) & 1 : '?';
        const stat    = bitStats[b * 8 + bi];
        const byteHex = b < frame.payload.length
            ? '0x' + frame.payload[b].toString(16).toUpperCase().padStart(2,'0')
            : '--';

        bitmapTooltipEl.innerHTML =
            `<div class="btt-row"><span class="btt-lbl">Frame</span><span>${realIdx}</span></div>` +
            `<div class="btt-row"><span class="btt-lbl">Byte</span><span>B${b} (${byteHex})</span></div>` +
            `<div class="btt-row"><span class="btt-lbl">Bit</span><span>${bit} (pos ${b * 8 + bit})</span></div>` +
            `<div class="btt-row"><span class="btt-lbl">Value</span><span>${bitVal}</span></div>` +
            `<div class="btt-status ${stat.toggle ? 'btt-toggle' : 'btt-static'}">${stat.toggle ? 'toggling' : ('static ' + stat.staticVal)}</div>`;

        // Position near cursor, clamp to viewport
        let tx = e.clientX + 14, ty = e.clientY + 14;
        bitmapTooltipEl.style.display = 'block';
        const tw = bitmapTooltipEl.offsetWidth, th = bitmapTooltipEl.offsetHeight;
        if (tx + tw > window.innerWidth  - 4) tx = e.clientX - tw - 8;
        if (ty + th > window.innerHeight - 4) ty = e.clientY - th - 8;
        bitmapTooltipEl.style.left = tx + 'px';
        bitmapTooltipEl.style.top  = ty + 'px';
    };
    canvas.onmouseleave = () => { bitmapTooltipEl.style.display = 'none'; };
}

// Canvas coordinates → { b, bi, fi, row } (row clamped into the bit area), or
// null left of the bit area. Rows in the gap between bytes snap to the nearest bit.
function bitmapHit(e) {
    if (!bitmapLayout) return null;
    const { BIT_H, LEFT, TOP, FW, BYTE_H, maxBytes } = bitmapLayout;
    const rect = bitMapCanvas.getBoundingClientRect();
    const cx = (e.clientX - rect.left) * (bitMapCanvas.width / rect.width);
    const cy = (e.clientY - rect.top) * (bitMapCanvas.height / rect.height);
    if (cx < LEFT - 16) return null;
    let b = Math.floor((cy - TOP) / BYTE_H);
    b = Math.max(0, Math.min(maxBytes - 1, b));
    let bi = Math.floor((cy - TOP - b * BYTE_H) / BIT_H);
    bi = Math.max(0, Math.min(7, bi));
    return { b, bi, row: b * 8 + bi, fi: Math.floor((cx - LEFT) / FW) };
}

// Selected display rows → signal definitions using DBC start-bit semantics.
// Motorola: the display order *is* Motorola order, so any contiguous run of
// rows is a valid signal (start = MSB = top row). Intel: only valid if the
// same bits are contiguous in Intel order (LSB = lowest bit position).
function bitSelectionSignals(r0, r1) {
    const a = Math.min(r0, r1), z = Math.max(r0, r1);
    const positions = [];
    for (let row = a; row <= z; row++) positions.push((row >> 3) * 8 + (7 - (row & 7)));
    const length = positions.length;
    const motorola = { startBit: positions[0], length, byteOrder: 'motorola' };
    let lo = Infinity; for (const p of positions) if (p < lo) lo = p;
    const intelCand = { startBit: lo, length, byteOrder: 'intel' };
    const want = new Set(positions);
    const intel = signalBitPositions(intelCand).every(p => want.has(p)) ? intelCand : null;
    return { positions, motorola, intel };
}

function setupBitmapSelection() {
    const onMove = e => {
        if (!bitmapDragging || !bitmapSel) return;
        const hit = bitmapHit(e);
        if (hit && hit.row !== bitmapSel.r1) { bitmapSel.r1 = hit.row; requestAnimationFrame(renderBitMap); }
    };
    const onUp = () => {
        if (!bitmapDragging) return;
        bitmapDragging = false;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        showBitmapSelection();
    };
    bitMapCanvas.addEventListener('mousedown', e => {
        if (e.button !== 0 || !selectedId) return;
        const hit = bitmapHit(e);
        if (!hit) return;
        e.preventDefault();
        bitmapDragging = true;
        bitmapSel = { id: selectedId, r0: hit.row, r1: hit.row };
        renderBitMap();
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    });
    bitmapMakeMotorola.addEventListener('click', () => createSignalFromSelection('motorola'));
    bitmapMakeIntel.addEventListener('click', () => createSignalFromSelection('intel'));
    document.getElementById('bitmapSelectionClear').addEventListener('click', () => { clearBitmapSelection(); renderBitMap(); });
}

function showBitmapSelection() {
    if (!bitmapSel) return;
    const { motorola, intel, positions } = bitSelectionSignals(bitmapSel.r0, bitmapSel.r1);
    const top = positions[0], bottom = positions[positions.length - 1];
    bitmapSelectionText.textContent =
        `${positions.length} bit${positions.length > 1 ? 's' : ''}: B${top >> 3} bit ${top & 7} → B${bottom >> 3} bit ${bottom & 7}`;
    bitmapMakeMotorola.textContent = `Motorola signal (start ${motorola.startBit}, ${motorola.length} bits)`;
    bitmapMakeIntel.disabled = !intel;
    bitmapMakeIntel.textContent = intel ? `Intel signal (start ${intel.startBit}, ${intel.length} bits)` : 'Intel: not contiguous';
    bitmapMakeIntel.title = intel ? '' : 'These bits are contiguous in Motorola order but not in Intel order. Select whole bytes, or bits within one byte, for an Intel signal.';
    bitmapSelectionEl.hidden = false;
}

function clearBitmapSelection() {
    bitmapSel = null;
    if (bitmapSelectionEl) bitmapSelectionEl.hidden = true;
}

function createSignalFromSelection(order) {
    if (!bitmapSel) return;
    const sig = bitSelectionSignals(bitmapSel.r0, bitmapSel.r1)[order];
    if (!sig) return;
    document.getElementById('signalStart').value = sig.startBit;
    document.getElementById('signalLength').value = sig.length;
    document.getElementById('signalByteOrder').value = sig.byteOrder;
    switchToTab('annotations');
    const name = document.getElementById('signalName');
    name.focus();
    showMessage(`Signal form filled: ${order === 'intel' ? 'Intel' : 'Motorola'}, start bit ${sig.startBit}, ${sig.length} bits. Name it and click Add Signal.`, 'info', 6000);
}

// ── Stats ─────────────────────────────────────────────────────────────────────
function renderStats() {
    if (!selectedId || !canGroups.has(selectedId)) {
        statsContainer.innerHTML = '<p class="empty-message">Select a CAN ID to view statistics</p>';
        return;
    }

    const frames   = canGroups.get(selectedId);
    const analysis = fieldAnalysisMap.get(selectedId) || [];
    const maxBytes = maxPayloadLen(frames);

    let html = `<div class="stats-header">
        <strong>ID ${selectedId}</strong> — ${frames.length} frames, DLC ${frames[0].dlc}
    </div>`;

    html += `<table class="stats-table">
        <thead><tr>
            <th>Byte</th><th>Min</th><th>Max</th><th>Mean</th>
            <th>Stdev</th><th>Unique</th><th>Change %</th><th>Range (0–255)</th>
        </tr></thead><tbody>`;

    for (let j = 0; j < maxBytes; j++) {
        const vals = frames.filter(f => j < f.payload.length).map(f => f.payload[j]);
        if (!vals.length) continue;

        const [min, max] = minMax(vals);
        const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
        const stdev = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / vals.length);
        const unique = new Set(vals).size;
        const changeRate = (analysis[j]?.changeFrequency ?? 0) * 100;

        const [r, g, b] = getColorTuple(j);
        const minPct   = (min / 255 * 100).toFixed(1);
        const widthPct = ((max - min) / 255 * 100).toFixed(1);

        html += `<tr>
            <td class="stats-byte-lbl" style="border-left:3px solid rgba(${r},${g},${b},0.8)">B${j}</td>
            <td>0x${min.toString(16).toUpperCase().padStart(2,'0')} <span class="sdec">${min}</span></td>
            <td>0x${max.toString(16).toUpperCase().padStart(2,'0')} <span class="sdec">${max}</span></td>
            <td>${mean.toFixed(1)}</td>
            <td>${stdev.toFixed(2)}</td>
            <td>${unique}</td>
            <td class="${changeRate > 0 ? 'sc' : 'ss'}">${changeRate.toFixed(1)}%</td>
            <td class="stats-range-cell">
                <div class="stats-range-track">
                    <div class="stats-range-fill"
                        style="left:${minPct}%;width:${Math.max(parseFloat(widthPct),1)}%;background:rgba(${r},${g},${b},0.55)"></div>
                </div>
            </td>
        </tr>`;
    }
    html += '</tbody></table>';

    // Timing stats, in time order (concatenated logs can go backwards).
    // Simple "ID#data" input has no timestamps, so its timing would be made up.
    const synthetic = frames[0].syntheticTime;
    if (synthetic) {
        html += `<div class="stats-timing"><div class="stats-timing-title">Timing</div>
            <p class="empty-message">This log format has no timestamps (1 ms per line was assigned), so rates and intervals are not shown.</p></div>`;
    } else if (frames.length > 1) {
        const ordered = timeOrdered(frames);
        const intervals = [];
        for (let i = 1; i < ordered.length; i++)
            intervals.push(ordered[i].timestamp - ordered[i-1].timestamp);

        const [minS, maxS] = minMax(intervals);
        const minI  = minS * 1000;
        const maxI  = maxS * 1000;
        const meanI = intervals.reduce((a, b) => a + b, 0) / intervals.length * 1000;
        const dur   = ordered[ordered.length-1].timestamp - ordered[0].timestamp;

        html += `<div class="stats-timing">
            <div class="stats-timing-title">Timing</div>
            <div class="stats-timing-grid">
                <div><span>Min interval</span><strong>${minI.toFixed(3)} ms</strong></div>
                <div><span>Max interval</span><strong>${maxI.toFixed(3)} ms</strong></div>
                <div><span>Avg interval</span><strong>${meanI.toFixed(3)} ms</strong></div>
                <div><span>Avg rate</span><strong>${meanI > 0 ? (1000/meanI).toFixed(1) + ' Hz' : '—'}</strong></div>
                <div><span>Total span</span><strong>${dur.toFixed(3)} s</strong></div>
                <div><span>Frame count</span><strong>${frames.length}</strong></div>
            </div>
        </div>`;
    }

    statsContainer.innerHTML = html;
}

// ── DBC Import ────────────────────────────────────────────────────────────────
function handleDBCImport(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
        const result = applyDBC(parseDBC(ev.target.result));
        showMessage(
            `DBC: ${result.applied} signals applied to ${result.matched} IDs` +
            (result.replaced ? ` (${result.replaced} replaced same-named signals)` : '') +
            (result.pending ? ` · ${result.pending} IDs not seen yet, attached if they appear` : '') +
            (result.invalid ? ` · ${result.invalid} invalid signals ignored` : ''),
            'success', 6000
        );
        renderAnnotations();
        renderHexDump();
    };
    reader.readAsText(file);
    e.target.value = '';
}

function parseDBC(text) {
    const messages = {};
    let currentId = null;
    for (const line of text.split('\n')) {
        const msgM = line.match(/^BO_\s+(\d+)\s+\w+\s*:/);
        if (msgM) {
            const rawId = parseInt(msgM[1]);
            const isExt = rawId > 0x7FFFFFFF;   // DBC flags 29-bit IDs with bit 31
            currentId = normalizeId((rawId & 0x1FFFFFFF).toString(16), isExt);
            if (!messages[currentId]) messages[currentId] = [];
            continue;
        }
        if (currentId) {
            // SG_ name : startBit|length@byteOrder signedness (factor,offset) [min|max] "unit"
            // optional multiplex indicator: "M" (multiplexor) or "m<N>" (multiplexed)
            const sg = line.match(/^\s+SG_\s+(\w+)(?:\s+(M|m\d+)M?)?\s*:\s*(\d+)\|(\d+)@([01])([+-])\s*\(([^,]+),([^)]+)\)\s*\[[^\]]*\]\s*"([^"]*)"/);
            if (sg) messages[currentId].push({
                name:      sg[1],
                startBit:  parseInt(sg[3]),
                length:    parseInt(sg[4]),
                byteOrder: sg[5] === '1' ? 'intel' : 'motorola',
                type:      sg[6] === '+' ? 'unsigned' : 'signed',
                factor:    parseFloat(sg[7]),
                offset:    parseFloat(sg[8]),
                unit:      sg[9],
                ...(sg[2] === 'M' ? { isMultiplexor: true } : {}),
                ...(sg[2] && sg[2] !== 'M' ? { muxValue: parseInt(sg[2].slice(1)) } : {})
            });
        }
    }
    return messages;
}

// Signals for IDs already loaded are attached now; the rest wait in
// pendingSignals and attach when the ID first appears (live capture).
function applyDBC(dbcMessages) {
    let applied = 0, matched = 0, pending = 0, invalid = 0, replaced = 0;
    for (const [dbcId, signals] of Object.entries(dbcMessages)) {
        const clean = [];
        for (const s of signals) {
            const c = sanitizeAnnotation(s);
            if (c) clean.push(c); else invalid++;
        }
        if (!clean.length) continue;
        if (canGroups.has(dbcId)) {
            matched++;
            const r = mergeAnnotations(dbcId, clean);
            applied += clean.length; replaced += r;
        } else {
            pending++;
            pendingSignals.set(dbcId, mergeInto(pendingSignals.get(dbcId) || [], clean).list);
        }
    }
    return { applied, matched, pending, invalid, replaced };
}

// A signal with the same name as an existing one on that ID replaces it, so
// importing the same DBC or signals file twice doesn't duplicate signals.
function mergeInto(list, incoming) {
    let replaced = 0;
    for (const ann of incoming) {
        const i = list.findIndex(a => a.name === ann.name);
        if (i >= 0) { list[i] = ann; replaced++; } else list.push(ann);
    }
    return { list, replaced };
}
function mergeAnnotations(id, incoming) {
    const { list, replaced } = mergeInto(annotations.get(id) || [], incoming);
    annotations.set(id, list);
    return replaced;
}

// ── Annotations ───────────────────────────────────────────────────────────────
// Bit positions (byte, bitInByte) of a signal, MSB-first for Motorola and
// LSB-first for Intel, using DBC start-bit semantics:
//  - Intel (@1): startBit is the LSB; bits count upward.
//  - Motorola (@0): startBit is the MSB in "sawtooth" numbering; within a byte
//    bits count down 7..0, then continue at bit 7 of the next byte.
function signalBitPositions(ann) {
    const out = [];
    const len = Math.max(0, Math.min(64, ann.length | 0));
    let pos = ann.startBit | 0;
    for (let i = 0; i < len; i++) {
        out.push(pos);
        if (ann.byteOrder === 'intel') pos += 1;
        else pos = (pos % 8 === 0) ? pos + 15 : pos - 1;
    }
    return out;
}

// Arithmetic instead of 32-bit bitwise ops, so signals up to 53 bits decode
// exactly (bitwise <<, | wrapped at 32 bits and broke signed handling).
// Bit positions depend only on the annotation, which is never mutated after
// sanitizeAnnotation, so they are computed once per annotation, not per frame.
const bitPositionCache = new WeakMap();
function cachedBitPositions(ann) {
    let p = bitPositionCache.get(ann);
    if (!p) { p = signalBitPositions(ann); bitPositionCache.set(ann, p); }
    return p;
}

function decodeRaw(ann, payload) {
    const positions = cachedBitPositions(ann);
    const len = positions.length;
    let value = 0;
    for (let i = 0; i < len; i++) {
        const pos = positions[i];
        const byte = pos >> 3;
        const bit = byte < payload.length ? (payload[byte] >> (pos & 7)) & 1 : 0;
        if (ann.byteOrder === 'intel') value += bit * 2 ** i;          // LSB first
        else value = value * 2 + bit;                                   // MSB first
    }
    if (ann.type === 'signed' && len > 0 && value >= 2 ** (len - 1)) value -= 2 ** len;
    return value;
}

function decodeSignal(ann, payload) {
    return decodeRaw(ann, payload) * (ann.factor ?? 1) + (ann.offset ?? 0);
}

// Multiplexed signals (DBC "m<N>") are only valid when the multiplexor ("M")
// of the same message carries value N. Returns null otherwise.
function decodeSignalMux(ann, payload, anns) {
    if (ann.muxValue != null) {
        const muxer = anns.find(a => a.isMultiplexor);
        if (muxer && decodeRaw(muxer, payload) !== ann.muxValue) return null;
    }
    return decodeSignal(ann, payload);
}

// Validate/normalise annotations coming from JSON files (session, import).
function sanitizeAnnotation(a) {
    if (!a || typeof a !== 'object') return null;
    const startBit = parseInt(a.startBit), length = parseInt(a.length);
    if (!Number.isFinite(startBit) || !Number.isFinite(length) || startBit < 0 || startBit > 511 || length < 1 || length > 64) return null;
    const factor = parseFloat(a.factor), offset = parseFloat(a.offset);
    return {
        name: String(a.name ?? 'signal').slice(0, 128),
        startBit, length,
        byteOrder: a.byteOrder === 'intel' ? 'intel' : 'motorola',
        type: a.type === 'signed' ? 'signed' : 'unsigned',
        factor: Number.isFinite(factor) ? factor : 1,
        offset: Number.isFinite(offset) ? offset : 0,
        unit: String(a.unit ?? '').slice(0, 32),
        ...(a.isMultiplexor ? { isMultiplexor: true } : {}),
        ...(Number.isInteger(a.muxValue) ? { muxValue: a.muxValue } : {})
    };
}

function renderAnnotations() {
    if (!selectedId) {
        annotationList.innerHTML = '<p class="empty-message">Select a CAN ID</p>';
        return;
    }
    const anns   = annotations.get(selectedId) || [];
    const frames = canGroups.get(selectedId);
    const latest = frames?.[frames.length - 1];

    if (!anns.length) {
        annotationList.innerHTML = '<p class="empty-message">No annotations. Add one below or import a DBC file.</p>';
        return;
    }

    annotationList.innerHTML = anns.map((ann, idx) => {
        const [r, g, b] = getColorTuple(idx);
        const bytes = signalBitPositions(ann).map(p => p >> 3);
        const sB = Math.min(...bytes), eB = Math.max(...bytes);   // ≤64 elements
        let decoded = '';
        if (latest) {
            const v = decodeSignalMux(ann, latest.payload, anns);
            const fmt = v === null ? '— (mux inactive)' : Number.isInteger(v) ? v : v.toFixed(4);
            decoded = `<div class="annotation-value">Latest: <strong>${escapeHtml(fmt)}${ann.unit ? ' '+escapeHtml(ann.unit) : ''}</strong></div>`;
        }
        return `<div class="annotation-item" style="border-left-color:rgba(${r},${g},${b},0.85)">
            <div class="annotation-header">
                <h4>${escapeHtml(ann.name)}${ann.isMultiplexor ? ' <small>(mux)</small>' : ann.muxValue != null ? ` <small>(m${ann.muxValue})</small>` : ''}</h4>
                <button class="btn-icon btn-delete" data-idx="${idx}" title="Delete annotation">✕</button>
            </div>
            <p>${bitRangeText(ann)} · ${ann.length} bits · B${sB}${sB!==eB?`–B${eB}`:''}</p>
            <p>${ann.byteOrder==='intel'?'Intel LE':'Motorola BE'} · ${escapeHtml(ann.type)} · ×${escapeHtml(ann.factor)} +${escapeHtml(ann.offset)}${ann.unit?' · '+escapeHtml(ann.unit):''}</p>
            ${decoded}
        </div>`;
    }).join('');
    annotationList.querySelectorAll('.btn-delete').forEach(btn =>
        btn.addEventListener('click', () => deleteAnnotation(selectedId, parseInt(btn.dataset.idx))));
}

// Intel: bits run upward from the LSB. Motorola: start bit is the MSB and the
// bits run downward through the sawtooth, so show MSB → LSB explicitly.
function bitRangeText(ann) {
    const pos = signalBitPositions(ann);
    if (ann.byteOrder === 'intel') return `Bits ${pos[0]}–${pos[pos.length - 1]}`;
    return `MSB bit ${pos[0]} → LSB bit ${pos[pos.length - 1]}`;
}

function deleteAnnotation(id, index) {
    annotations.get(id)?.splice(index, 1);
    renderAnnotations();
    renderHexDump();
    showMessage('Annotation removed', 'success');
}

function addAnnotation(e) {
    e.preventDefault();
    if (!selectedId) { showMessage('Select a CAN ID first', 'error'); return; }

    // Custom validation — mark invalid fields
    const nameEl   = document.getElementById('signalName');
    const startEl  = document.getElementById('signalStart');
    const lengthEl = document.getElementById('signalLength');
    let valid = true;
    [nameEl, startEl, lengthEl].forEach(el => {
        if (!el.value.trim() || (el.type === 'number' && isNaN(parseFloat(el.value)))) {
            el.classList.add('input-error');
            valid = false;
        }
    });
    if (!valid) { showMessage('Fill in required fields (Name, Start Bit, Length)', 'error'); return; }

    const ann = sanitizeAnnotation({
        name:      nameEl.value.trim(),
        startBit:  startEl.value,
        length:    lengthEl.value,
        type:      document.getElementById('signalType').value,
        byteOrder: document.getElementById('signalByteOrder').value,
        factor:    parseFloat(document.getElementById('signalFactor').value) || 1,
        offset:    parseFloat(document.getElementById('signalOffset').value) || 0,
        unit:      document.getElementById('signalUnit').value
    });
    if (!ann) {
        startEl.classList.add('input-error'); lengthEl.classList.add('input-error');
        showMessage('Start bit must be 0–511 and length 1–64', 'error');
        return;
    }
    if (!annotations.has(selectedId)) annotations.set(selectedId, []);
    annotations.get(selectedId).push(ann);
    renderAnnotations();
    renderHexDump();
    showMessage('Annotation added', 'success');
    annotationForm.reset();
    document.getElementById('signalFactor').value = '1';
    document.getElementById('signalOffset').value = '0';
}

// ── Context Menu ──────────────────────────────────────────────────────────────
function showContextMenu(x, y) {
    contextMenu.style.display = 'block';
    // Clamp to viewport
    const mw = contextMenu.offsetWidth  || 180;
    const mh = contextMenu.offsetHeight || 120;
    if (x + mw > window.innerWidth  - 4) x = window.innerWidth  - mw - 4;
    if (y + mh > window.innerHeight - 4) y = window.innerHeight - mh - 4;
    contextMenu.style.left = x + 'px';
    contextMenu.style.top  = y + 'px';
}

// ── Copy Row As ───────────────────────────────────────────────────────────────
function copyFrameAs(frame, format) {
    const hexPay = frame.payload.map(b => b.toString(16).toUpperCase().padStart(2,'0')).join('');
    let text = '';
    switch (format) {
        case 'candump': text = candumpLine(frame); break;
        case 'hex':     text = hexPay; break;
        case 'python':  text = `b'${frame.payload.map(b=>`\\x${b.toString(16).padStart(2,'0')}`).join('')}'`; break;
        case 'c':       text = `{${frame.payload.map(b=>`0x${b.toString(16).toUpperCase().padStart(2,'0')}`).join(', ')}}`; break;
        case 'csv':     text = frame.payload.join(','); break;
    }
    navigator.clipboard.writeText(text).then(
        () => showMessage(`Copied as ${format}`, 'success'),
        err => showMessage(`Copy failed: ${err?.message || err}`, 'error'));
}

// ── Clear / Export ────────────────────────────────────────────────────────────
function clearAll() {
    if (captureRunning) stopCapture();
    canFrames = []; canGroups.clear(); fieldAnalysisMap.clear(); analysisState.clear(); liveDirtyIds.clear();
    pendingSignals.clear();
    annotations.clear(); graphOverlayIds.clear(); idLabels.clear();
    selectedId = null; hexFrameIdx = 0; vs = null;
    logInput.value = '';
    framesFromText = true;
    idList.innerHTML = '<p class="empty-message">No data loaded. Paste CAN log and click Parse.</p>';
    hexDumpContainer.innerHTML = '<p class="empty-message">Select a CAN ID to view hex dump</p>';
    hexDumpContainer.onscroll = null;
    selectedIdTitle.textContent = 'Select a CAN ID';
    annotationList.innerHTML = '<p class="empty-message">No annotations for selected ID</p>';
    statsContainer.innerHTML = '<p class="empty-message">Select a CAN ID to view statistics</p>';
    graphInfo.textContent = ''; filterCount.textContent = ''; frameFilterInput.value = '';
    parseStats.textContent = 'Paste, drop or open a log';
    hexByteIdx = -1; clearBitmapSelection();
    setLogPanel(true);
    if (chart) { chart.destroy(); chart = null; }
    const bCtx = bitMapCanvas.getContext('2d');
    bCtx.clearRect(0, 0, bitMapCanvas.width, bitMapCanvas.height);
    updateFrameCount();
    showMessage('Data cleared', 'success');
}

function exportAnnotations() {
    if (!canGroups.size) { showMessage('No data to export', 'error'); return; }
    downloadText('can-annotations.json', 'application/json',
        JSON.stringify({ version: 3, annotations: Object.fromEntries(annotations), timestamp: new Date().toISOString() }, null, 2));
    showMessage('Annotations exported', 'success');
}

// ── UI Helpers ────────────────────────────────────────────────────────────────
function toggleDarkMode() {
    darkMode = !darkMode;
    document.body.setAttribute('data-theme', darkMode ? 'dark' : 'light');
    darkModeToggle.firstChild.textContent = darkMode ? 'Light Theme' : 'Dark Theme';
    // canvases don't follow CSS: redraw the graph and bit map in the new colours
    const tab = document.querySelector('.tab-btn.active')?.dataset.tab;
    if (tab === 'bitmap') renderBitMap();
    if (tab === 'graph' && chart) renderGraph();
    else if (chart) { chart.destroy(); chart = null; }   // rebuilt with new colours on next visit
}

// Theme colours for canvas drawing, read from the CSS variables.
function themeColor(name) {
    return getComputedStyle(document.body).getPropertyValue(name).trim();
}

function switchToTab(tabId) {
    document.querySelector(`.tab-btn[data-tab="${tabId}"]`)?.click();
}

function switchTab(e) {
    const tabId = e.currentTarget?.dataset?.tab ?? e.target.dataset.tab;

    // Close compare panel when leaving graph tab
    if (tabId !== 'graph' && idOverlayPanel.style.display !== 'none') {
        idOverlayPanel.style.display = 'none';
        compareIdsBtn.textContent = 'Compare IDs ▾';
    }

    document.querySelectorAll('.tab-btn').forEach(b => {
        const on = b.dataset.tab === tabId;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    document.getElementById(`${tabId}Tab`).classList.add('active');

    switch (tabId) {
        case 'hex':         renderHexDump(); break;
        case 'graph':
            if (!selectedId) {
                graphInfo.textContent = '';
                if (chart) { chart.destroy(); chart = null; }
            } else { setTimeout(renderGraph, 20); }
            break;
        case 'bitmap':
            if (!selectedId) {
                bitmapInfo.textContent = '';
                const bCtx = bitMapCanvas.getContext('2d');
                bCtx.clearRect(0, 0, bitMapCanvas.width, bitMapCanvas.height);
            } else { setTimeout(renderBitMap, 20); }
            break;
        case 'stats':       renderStats(); break;
        case 'annotations': renderAnnotations(); break;
    }
}

function updateFrameCount() {
    frameCount.textContent = `Frames: ${canFrames.length} | IDs: ${canGroups.size}`;
}

// Footer status line plus a toast. Success/info toasts fade after `ms`;
// errors stay until dismissed so they can't be missed. At most 4 toasts.
const TOAST_MAX = 4;
function showMessage(msg, type = 'info', ms = 3000) {
    statusMessage.textContent = msg;
    statusMessage.className = `status-${type}`;
    setTimeout(() => {
        if (statusMessage.textContent === msg) { statusMessage.textContent = 'Ready'; statusMessage.className = ''; }
    }, Math.max(ms, 3000));
    if (!toastStack || typeof document.createElement !== 'function') return;
    // a progress message ("Loading…") is replaced by whatever follows it
    toastStack.querySelectorAll?.('.toast[data-transient]').forEach(t => t.remove());
    const t = document.createElement('div');
    t.className = `toast toast-${type}`;
    t.setAttribute('role', type === 'error' ? 'alert' : 'status');
    if (/…$/.test(msg)) t.dataset.transient = '1';
    const icon = { success: '✔', error: '✖', info: 'ℹ' }[type] || 'ℹ';
    t.innerHTML = `<span class="toast-icon" aria-hidden="true">${icon}</span><span class="toast-msg"></span>` +
        `<button class="toast-close" aria-label="Dismiss">✕</button>`;
    t.querySelector('.toast-msg').textContent = msg;
    t.querySelector('.toast-close').addEventListener('click', () => t.remove());
    toastStack.appendChild(t);
    while (toastStack.children.length > TOAST_MAX) toastStack.firstElementChild.remove();
    if (type !== 'error') setTimeout(() => t.remove(), ms);
}

// ── File Open ─────────────────────────────────────────────────────────────────
function openLogFile(file) {
    const reader = new FileReader();
    reader.onload = e => {
        logInput.value = e.target.result;
        parseLog();
        showMessage(`Loaded: ${file.name}`, 'success');
    };
    reader.readAsText(file);
}

// ── Session Save / Load ───────────────────────────────────────────────────────
function saveSession() {
    if (!canGroups.size) { showMessage('No data to save', 'error'); return; }
    const session = {
        version: 3,   // v3: manual Motorola start bits use DBC (MSB, sawtooth) numbering
        savedAt: new Date().toISOString(),
        // after a live capture the textarea doesn't hold the frames: serialise them
        log: framesFromText ? logInput.value : canFrames.map(candumpLine).join('\n'),
        annotations: Object.fromEntries(annotations),
        idLabels: Object.fromEntries(idLabels)
    };
    downloadText(`can-session-${Date.now()}.json`, 'application/json', JSON.stringify(session));
    showMessage('Session saved', 'success');
}

function loadSession(file) {
    const reader = new FileReader();
    reader.onload = e => {
        try {
            const session = JSON.parse(e.target.result);
            if (!session.log) throw new Error('missing log field');

            logInput.value = session.log;
            parseLog();

            // Restore annotations + labels after parseLog re-populates canGroups
            if (session.annotations) {
                for (const [rawId, anns] of Object.entries(session.annotations)) {
                    const id = normalizeKey(rawId);
                    if (canGroups.has(id) && Array.isArray(anns))
                        annotations.set(id, anns.map(sanitizeAnnotation).filter(Boolean));
                }
            }
            if (session.idLabels) {
                for (const [rawId, label] of Object.entries(session.idLabels)) {
                    const id = normalizeKey(rawId);
                    if (canGroups.has(id)) idLabels.set(id, String(label).slice(0, 64));
                }
            }

            updateIdList();
            renderAnnotations();
            renderHexDump();
            // Sessions before v3 (app v0.1.0) interpreted hand-entered Motorola
            // start bits differently; flag them so the user can re-check.
            const oldMotorola = (session.version ?? 1) < 3 &&
                [...annotations.values()].some(list => list.some(a => a.byteOrder === 'motorola'));
            if (oldMotorola) showMessage('Session from v0.1.0: check hand-entered Motorola signals, start-bit numbering changed (now DBC MSB convention)', 'error', 12000);
            else showMessage(`Session loaded: ${file.name}`, 'success');
        } catch (err) {
            showMessage(`Failed to load session: ${err.message}`, 'error');
        }
    };
    reader.readAsText(file);
}

// ── Export Decoded CSV ────────────────────────────────────────────────────────
function exportDecodedCSV() {
    if (!canGroups.size) { showMessage('No data to export', 'error'); return; }

    const rows = [];
    const header = ['id', 'frame', 'timestamp'];
    const sigHeaders = [];

    // Build header from all annotations
    for (const [id, anns] of annotations) {
        for (const ann of anns) sigHeaders.push(`${id}:${ann.name}${ann.unit ? ' ('+ann.unit+')' : ''}`);
    }
    // RFC 4180 quoting: signal names/units may contain commas or quotes
    const csvCell = v => /[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
    rows.push([...header, ...sigHeaders].map(csvCell).join(','));

    for (const [id, frames] of canGroups) {
        const anns = annotations.get(id) || [];
        for (let i = 0; i < frames.length; i++) {
            const f = frames[i];
            const row = [id, i, f.timestamp.toFixed(6)];
            // For each global signal column, emit value only if it belongs to this id
            for (const [sid, sanns] of annotations) {
                for (const ann of sanns) {
                    if (sid === id) {
                        const v = decodeSignalMux(ann, f.payload, sanns);
                        row.push(v === null ? '' : v.toFixed(6));
                    } else row.push('');
                }
            }
            rows.push(row.join(','));
        }
    }

    downloadText('can-decoded.csv', 'text/csv', rows.join('\n'));
    showMessage('CSV exported', 'success');
}

// ── Import Signals ────────────────────────────────────────────────────────────
function importSignals(file) {
    const reader = new FileReader();
    reader.onload = e => {
        try {
            const data = JSON.parse(e.target.result);
            const src = data.annotations || data; // handle both session files and bare annotation exports
            if (!src || typeof src !== 'object') throw new Error('no annotations object');
            let applied = 0, pending = 0;
            for (const [rawId, anns] of Object.entries(src)) {
                // keys must be CAN IDs ("version", "timestamp" etc. are not)
                if (!Array.isArray(anns) || !/^[0-9A-Fa-f]{1,8}$/.test(rawId)) continue;
                const id = normalizeKey(rawId);
                const clean = anns.map(sanitizeAnnotation).filter(Boolean);
                if (!clean.length) continue;
                if (canGroups.has(id)) { mergeAnnotations(id, clean); applied += clean.length; }
                else { pendingSignals.set(id, mergeInto(pendingSignals.get(id) || [], clean).list); pending += clean.length; }
            }
            renderAnnotations();
            renderHexDump();
            const n = `${applied} signal${applied !== 1 ? 's' : ''}` +
                (pending ? ` (${pending} more for IDs not seen yet, attached if they appear)` : '');
            const oldMotorola = (data.version ?? 1) < 3 && Object.values(src).some(list =>
                Array.isArray(list) && list.some(a => a?.byteOrder === 'motorola'));
            if (oldMotorola) showMessage(`Imported ${n}. File is from v0.1.0: check hand-entered Motorola signals, start-bit numbering changed (now DBC MSB convention)`, 'error', 12000);
            else showMessage(`Imported ${n}`, 'success');
        } catch (err) {
            showMessage(`Import failed: ${err.message}`, 'error');
        }
    };
    reader.readAsText(file);
}

// ── ID Label Editing ──────────────────────────────────────────────────────────
function startLabelEdit(area, id) {
    const currentLabel = idLabels.get(id) || '';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = currentLabel;
    input.className = 'id-label-input';
    input.maxLength = 64;            // same limit sessions enforce on load
    input.placeholder = 'label…';
    area.innerHTML = '';
    area.appendChild(input);
    input.focus();
    input.select();

    const commit = () => {
        const val = input.value.trim();
        if (val) idLabels.set(id, val); else idLabels.delete(id);
        // Refresh just this id-item's label area
        const span = document.createElement('span');
        span.className = `id-label-text ${val ? '' : 'id-label-placeholder'}`;
        span.textContent = val || 'double-click to label';
        area.innerHTML = '';
        area.appendChild(span);
        if (id === selectedId) setSelectedIdTitle(id);
    };

    input.addEventListener('blur', commit);
    input.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
        if (e.key === 'Escape') { input.value = currentLabel; input.blur(); }
        e.stopPropagation(); // don't trigger keyboard nav
    });
}

// ── Keyboard Navigation ───────────────────────────────────────────────────────
function handleKeyNav(e) {
    const tag = document.activeElement?.tagName;
    const focused = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    const mod = e.ctrlKey || e.metaKey;

    // Global shortcuts (work from any field)
    if (mod && !e.altKey && !e.shiftKey) {
        const k = e.key.toLowerCase();
        if (k === 'o') { e.preventDefault(); logFileInput.click(); return; }
        if (k === 's') { e.preventDefault(); saveSession(); return; }
        if (k === 'l') { e.preventDefault(); setLogPanel(inputSection.classList.contains('collapsed')); return; }
    }
    if (e.key === 'Escape') {
        if (!dialogBackdrop.hidden) { closeDialog(); return; }
        if (hexByteIdx >= 0) { hexByteIdx = -1; vsUpdate(); return; }
    }
    if (!dialogBackdrop.hidden || focused || mod || e.altKey) return;

    // Tab switching: 1–5
    if (e.key >= '1' && e.key <= '5') {
        const tabs = document.querySelectorAll('.tab-btn');
        const t = tabs[parseInt(e.key) - 1];
        if (t) { t.click(); e.preventDefault(); }
        return;
    }
    if (e.key === 'f') { e.preventDefault(); switchToTab('hex'); frameFilterInput.focus(); return; }
    if (e.key === 'c') { e.preventDefault(); setCompactHex(!document.body.classList.contains('hex-compact')); return; }
    if (e.key === '?') { e.preventDefault(); showShortcutsDialog(); return; }

    const activeTab = document.querySelector('.tab-btn.active')?.dataset.tab;
    if (activeTab !== 'hex' || !vs || !vs.frames.length) return;

    // ↑/↓: step frames
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const total = vs.frames.length;
        // after mouse scrolling, continue from the top visible row
        const firstVisible = Math.floor(hexDumpContainer.scrollTop / VS_ROW_H);
        const visibleRows = Math.max(1, Math.floor(hexDumpContainer.clientHeight / VS_ROW_H) - 1);
        if (hexFrameIdx < firstVisible || hexFrameIdx >= firstVisible + visibleRows) hexFrameIdx = firstVisible - (e.key === 'ArrowDown' ? 1 : -1);
        hexFrameIdx = e.key === 'ArrowDown'
            ? Math.min(hexFrameIdx + 1, total - 1)
            : Math.max(hexFrameIdx - 1, 0);
        // scroll only as far as needed to keep the current row in view
        if (hexFrameIdx < firstVisible) hexDumpContainer.scrollTop = hexFrameIdx * VS_ROW_H;
        else if (hexFrameIdx >= firstVisible + visibleRows) hexDumpContainer.scrollTop = (hexFrameIdx - visibleRows + 1) * VS_ROW_H;
        vsUpdate();
        return;
    }
    // ←/→: pick a byte of the current frame; its details stay open (the
    // keyboard equivalent of hovering a cell)
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        if (hexFrameIdx < 0 || hexFrameIdx >= vs.frames.length)
            hexFrameIdx = Math.min(Math.floor(hexDumpContainer.scrollTop / VS_ROW_H), vs.frames.length - 1);
        const n = vs.frames[hexFrameIdx].payload.length;
        if (!n) return;
        hexByteIdx = e.key === 'ArrowRight'
            ? (hexByteIdx < 0 ? 0 : Math.min(hexByteIdx + 1, n - 1))
            : (hexByteIdx < 0 ? n - 1 : Math.max(hexByteIdx - 1, 0));
        vsUpdate();
        hexDumpContainer.querySelector('.kbd-cell')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
}

// ── Live Capture ──────────────────────────────────────────────────────────────
// Re-queried whenever the dropdown is opened, so an interface created after
// launch (e.g. vcan0) shows up without restarting the app.
async function populateCaptureInterfaces() {
    if (!window.__TAURI__) { captureGroup.style.display = 'none'; return; }
    if (captureRunning) return;
    try {
        const { invoke } = window.__TAURI__.core;
        const ifaces = await invoke('get_can_interfaces');
        const current = captureIfaceSelect.value;
        const list = ifaces.length ? ifaces : ['any'];
        if (list.join() === [...captureIfaceSelect.options].map(o => o.value).join()) return;
        captureIfaceSelect.innerHTML = '';
        list.forEach(iface => {
            const opt = document.createElement('option');
            opt.value = iface;
            opt.textContent = iface;
            captureIfaceSelect.appendChild(opt);
        });
        if (list.includes(current)) captureIfaceSelect.value = current;
    } catch {
        // non-Tauri env — leave as is
    }
}

function onCaptureFrames(p) {
    for (const line of p.lines || []) {
        try {
            const frame = parseLine(String(line).trim(), canFrames.length);
            if (frame) appendLiveFrame(frame);
        } catch { /* skip unparseable lines */ }
    }
}

function onCaptureStopped(p) {
    clearCaptureListeners();
    captureRunning = false;
    captureGeneration = null;
    updateCaptureUI();
    flushLiveUpdate(true);   // final redraw, including the graph
    // carries candump's stderr when it failed (missing interface, permissions…)
    if (p.error) showMessage(`Capture ended: ${p.error}`, 'error');
    else showMessage('Capture ended', 'info');
}

let captureStarting = false;

async function startCapture() {
    if (!window.__TAURI__) { showMessage('Live capture requires the desktop app', 'error'); return; }
    if (captureStarting || captureRunning) return;      // ignore double clicks
    captureStarting = true;
    captureBtn.disabled = true;
    const iface = captureIfaceSelect.value || 'any';
    try {
        const { invoke } = window.__TAURI__.core;
        const { listen }  = window.__TAURI__.event;

        // Events can arrive before start_capture resolves with this capture's
        // generation (e.g. candump failing instantly), so they are queued until
        // the generation is known; events from any other generation are dropped.
        captureGeneration = null;
        const early = [];
        const route = (kind, p) => {
            if (captureGeneration === null) { early.push([kind, p]); return; }
            if (p.generation !== captureGeneration) return;
            if (kind === 'frames') onCaptureFrames(p); else onCaptureStopped(p);
        };
        // Backend sends batches of candump -L lines (~every 50 ms)
        captureUnlisten        = await listen('can_frames',      ev => route('frames',  ev?.payload || {}));
        captureStoppedUnlisten = await listen('capture_stopped', ev => route('stopped', ev?.payload || {}));

        const generation = await invoke('start_capture', { iface });
        captureRunning = true;
        updateCaptureUI();
        showMessage(`Capturing on ${iface}`, 'success');
        captureGeneration = generation;
        // replay a snapshot: route() may stop the capture (and re-queue nothing)
        for (const [kind, p] of early.splice(0)) {
            if (captureGeneration === null) break;
            route(kind, p);
        }
    } catch (err) {
        clearCaptureListeners();
        captureGeneration = null;
        showMessage(`Capture failed: ${err}`, 'error');
    } finally {
        captureStarting = false;
        captureBtn.disabled = false;
    }
}

function clearCaptureListeners() {
    if (captureUnlisten)        { captureUnlisten();        captureUnlisten = null; }
    if (captureStoppedUnlisten) { captureStoppedUnlisten(); captureStoppedUnlisten = null; }
}

async function stopCapture() {
    if (!window.__TAURI__) return;
    // Detach first: the backend flushes a final batch when candump is killed,
    // and it must not land after the user has stopped (or cleared).
    clearCaptureListeners();
    captureRunning = false;
    captureGeneration = null;
    updateCaptureUI();
    try {
        const { invoke } = window.__TAURI__.core;
        await invoke('stop_capture');
    } catch { /* ignore */ }
    flushLiveUpdate(true);
}

function updateCaptureUI() {
    captureBtn.textContent = captureRunning ? '■ Stop Capture' : '● Start Capture';
    captureBtn.classList.toggle('btn-capture-running', captureRunning);
    captureIfaceSelect.disabled = captureRunning;
    if (captureMenuStartBtn?.firstChild) captureMenuStartBtn.firstChild.textContent = captureRunning ? 'Stop Capture' : 'Start Capture';
    if (captureRunning) startCaptureTicker(); else stopCaptureTicker();
}

// REC indicator: interface, frames per second (from frames received over the
// last tick), elapsed time and the number of frames captured. Started and
// stopped from updateCaptureUI, which every start/stop/clear path calls.
let captureTicker = null, captureT0 = 0, captureFrames = 0, captureLastFrames = 0, captureLastTick = 0, captureIface = '';
function startCaptureTicker() {
    if (captureTicker !== null) return;
    captureT0 = captureLastTick = Date.now();
    captureFrames = captureLastFrames = 0;
    captureIface = captureIfaceSelect.value || 'any';
    if (captureIndicator) captureIndicator.hidden = false;
    const tick = () => {
        const now = Date.now();
        const fps = (captureFrames - captureLastFrames) / Math.max(0.001, (now - captureLastTick) / 1000);
        captureLastFrames = captureFrames; captureLastTick = now;
        const el = Math.floor((now - captureT0) / 1000);
        const mmss = `${String(Math.floor(el / 60)).padStart(2, '0')}:${String(el % 60).padStart(2, '0')}`;
        if (captureStatsEl) captureStatsEl.textContent = `${captureIface} · ${Math.round(fps).toLocaleString()} fps · ${mmss} · ${captureFrames.toLocaleString()} frames`;
        captureTicker = setTimeout(tick, 500);
    };
    tick();
}
function stopCaptureTicker() {
    if (captureTicker !== null) { clearTimeout(captureTicker); captureTicker = null; }
    if (captureIndicator) captureIndicator.hidden = true;
}

let liveDirtyIds = new Set();
let liveLastGraph = 0;

function appendLiveFrame(frame) {
    framesFromText = false;
    captureFrames++;
    const isNewId = !canGroups.has(frame.id);
    addFrame(frame);
    liveDirtyIds.add(frame.id);
    if (isNewId) liveDirtyIds.add('__new__');

    // Debounced UI refresh at ~10 Hz
    if (!liveUpdateTimer) liveUpdateTimer = setTimeout(flushLiveUpdate, 100);
}

// Incremental refresh: only IDs that received frames get re-analysed, the
// sidebar is patched in place, and the chart is redrawn at most once a second.
function flushLiveUpdate(force = false) {
    if (liveUpdateTimer) { clearTimeout(liveUpdateTimer); liveUpdateTimer = null; }
    if (!liveDirtyIds.size && !force) return;
    const structural = liveDirtyIds.has('__new__');
    const editingLabel = document.activeElement?.classList?.contains('id-label-input');
    for (const id of liveDirtyIds) if (id !== '__new__') refreshAnalysis(id);
    if (structural && !editingLabel) updateIdList();
    else patchIdListCounts([...liveDirtyIds].filter(id => id !== '__new__'));
    liveDirtyIds.clear();
    // a new ID arrived while a label was being edited: rebuild the sidebar once
    // the edit finishes (after the label's own blur handler has committed it)
    if (structural && editingLabel) {
        document.activeElement.addEventListener('blur', () => setTimeout(updateIdList, 0), { once: true });
    }
    updateFrameCount();
    if (!selectedId && canGroups.size) selectCanId(canGroups.keys().next().value);
    if (selectedId && canGroups.has(selectedId)) {
        const activeTab = document.querySelector('.tab-btn.active')?.dataset.tab;
        if (activeTab === 'hex')   renderHexDump();
        if (activeTab === 'stats') renderStats();
        if (activeTab === 'graph' && (force || Date.now() - liveLastGraph > 1000)) { liveLastGraph = Date.now(); renderGraph(); }
        setSelectedIdTitle(selectedId);
    }
}

function patchIdListCounts(ids) {
    for (const id of ids) {
        const item = idList.querySelector(`.id-item[data-id="${id}"]`);
        if (!item) continue;
        item.querySelector('.id-count').textContent = `${canGroups.get(id).length} frames`;
        item.querySelector('.id-stats').innerHTML = idStatsHtml(id);
    }
    // rates are relative to the busiest ID, so every bar can move
    idList.querySelectorAll('.id-item').forEach(item => {
        const bar = item.querySelector('.id-activity > div');
        if (bar && canGroups.has(item.dataset.id)) bar.style.width = activityPct(item.dataset.id) + '%';
    });
}
