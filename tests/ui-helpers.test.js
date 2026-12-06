// Pure helpers behind the UI: bit-map selection → signal, sidebar rates and
// sorting, and checks that bundled copies don't drift from their sources.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const source = read('../src/script.js');

function stubElement() {
    const noop = () => {};
    return new Proxy({}, {
        get(t, k) {
            if (k in t) return t[k];
            if (k === 'style' || k === 'classList' || k === 'dataset') return new Proxy({}, { get: () => noop });
            if (k === 'value') return '';
            return () => [];
        },
        set(t, k, v) { t[k] = v; return true; }
    });
}

function loadApp() {
    const sandbox = {
        console, setTimeout: () => 1, clearTimeout() {},
        document: { getElementById: stubElement, addEventListener() {}, querySelectorAll: () => [] },
        window: {}
    };
    vm.createContext(sandbox);
    vm.runInContext(source + `;Object.assign(globalThis, { parseLine, addFrame, refreshAnalysis,
        bitSelectionSignals, signalBitPositions, idRateHz, formatHz, sortedIds, activityPct,
        setSort: m => { idSortMode = m; }, APP_VERSION });`, sandbox);
    return sandbox;
}
const arr = x => Array.from(x).sort((a, b) => a - b);

test('bit map selection: Motorola covers exactly the dragged bits', () => {
    const a = loadApp();
    // every contiguous run of display rows, across all 8 bytes
    for (let r0 = 0; r0 < 64; r0++) for (let r1 = r0; r1 < Math.min(64, r0 + 24); r1++) {
        const { positions, motorola } = a.bitSelectionSignals(r1, r0);   // drag upwards too
        assert.equal(motorola.length, r1 - r0 + 1);
        assert.deepEqual(arr(a.signalBitPositions(motorola)), arr(positions), `rows ${r0}..${r1}`);
    }
});

test('bit map selection: Intel offered only when the same bits are Intel-contiguous', () => {
    const a = loadApp();
    // B0 bits 3..0 (rows 4..7): within one byte, valid as Intel start 0, len 4
    let s = a.bitSelectionSignals(4, 7);
    assert.deepEqual({ ...s.intel }, { startBit: 0, length: 4, byteOrder: 'intel' });
    // whole B1 + B2 (rows 8..23): Intel start 8, 16 bits — same set
    s = a.bitSelectionSignals(8, 23);
    assert.equal(s.intel.startBit, 8);
    assert.deepEqual(arr(a.signalBitPositions(s.intel)), arr(s.positions));
    // B0 bit 0 + B1 bit 7 (rows 7..8): Motorola-contiguous, not Intel
    s = a.bitSelectionSignals(7, 8);
    assert.equal(s.intel, null);
    assert.equal(s.motorola.startBit, 0);
    // whenever Intel is offered, it covers exactly the dragged bits
    for (let r0 = 0; r0 < 64; r0++) for (let r1 = r0; r1 < 64; r1++) {
        const t = a.bitSelectionSignals(r0, r1);
        if (t.intel) assert.deepEqual(arr(a.signalBitPositions(t.intel)), arr(t.positions));
    }
});

test('sidebar rate: Hz from the time range; unknown without timestamps', () => {
    const a = loadApp();
    for (let i = 0; i < 11; i++) a.addFrame(a.parseLine(`(${(i * 0.01).toFixed(2)}) can0 100#0${i % 2}`));
    a.addFrame(a.parseLine('(0.0) can0 200#00')); a.addFrame(a.parseLine('(1.0) can0 200#00'));
    a.addFrame(a.parseLine('300#00', 0)); a.addFrame(a.parseLine('300#01', 1));
    assert.ok(Math.abs(a.idRateHz('100') - 100) < 1e-9);
    assert.equal(a.idRateHz('200'), 1);
    assert.equal(a.idRateHz('300'), null);            // bare format: no real time
    assert.equal(a.formatHz(100), '100 Hz');
    assert.equal(a.formatHz(12.345), '12.3 Hz');
    assert.equal(a.formatHz(0.5), '0.50 Hz');
    assert.equal(a.activityPct('100'), 100);
});

test('sidebar sorting: by ID, by rate, by most changing bytes', () => {
    const a = loadApp();
    // 0x7FF: 1 Hz, two bytes change. 0x010: 10 Hz, static. 0x200: 5 Hz, one byte changes.
    for (let i = 0; i < 3; i++) a.addFrame(a.parseLine(`(${i}.0) can0 7FF#${i}${i}${i}${i}`));
    for (let i = 0; i < 21; i++) a.addFrame(a.parseLine(`(${(i * 0.1).toFixed(1)}) can0 010#AA`));
    for (let i = 0; i < 11; i++) a.addFrame(a.parseLine(`(${(i * 0.2).toFixed(1)}) can0 200#0${i % 2}FF`));
    for (const id of ['7FF', '010', '200']) a.refreshAnalysis(id);
    a.setSort('id');       assert.deepEqual(Array.from(a.sortedIds()), ['010', '200', '7FF']);
    a.setSort('rate');     assert.deepEqual(Array.from(a.sortedIds()), ['010', '200', '7FF']);
    a.setSort('changing'); assert.deepEqual(Array.from(a.sortedIds()), ['7FF', '200', '010']);
});

test('About version matches package.json', () => {
    assert.equal(loadApp().APP_VERSION, JSON.parse(read('../package.json')).version);
});

test('bundled demo data matches examples/demo', () => {
    const sandbox = { window: {} };
    vm.createContext(sandbox);
    vm.runInContext(read('../src/demo/demo-data.js'), sandbox);
    assert.equal(sandbox.window.CANPG_DEMO.log, read('../examples/demo/bench_drive.log'),
        'run: npm run demo-data');
    assert.equal(sandbox.window.CANPG_DEMO.dbc, read('../examples/demo/bench_drive.dbc'),
        'run: npm run demo-data');
});

test('index.html keeps every element ID the script looks up', () => {
    const html = read('../src/index.html');
    // IDs in the page, plus ones the script creates in its own markup (vsTop, vsBot)
    const ids = new Set([...(html + source).matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
    const wanted = new Set([...source.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]));
    const missing = [...wanted].filter(id => !ids.has(id));
    assert.deepEqual(missing, []);
});
