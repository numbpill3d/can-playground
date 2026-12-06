import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/script.js', import.meta.url), 'utf8');

// Minimal DOM stub: every element accepts any property/method access.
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
    vm.runInContext(source + `;Object.assign(globalThis, { parseLine, parseDBC, decodeSignal,
        decodeSignalMux, signalBitPositions, escapeHtml, sanitizeAnnotation, normalizeId, normalizeKey,
        isHeaderLine, bitRangeText, timeOrdered, alignedSampleIndices, formatTimeTick,
        addFrame, applyDBC, idStatsHtml, parseFrameFilter, applyFilter,
        state: () => ({ annotations, pendingSignals, canGroups }) });`, sandbox);
    return sandbox;
}

const app = loadApp();
const arr = x => Array.from(x);

test('candump -L classic, extended, FD; remote frames skipped', () => {
    const f = app.parseLine('(1000.500000) vcan0 0C9#DEADBEEF');
    assert.equal(f.id, '0C9'); assert.equal(f.timestamp, 1000.5);
    assert.deepEqual(arr(f.payload), [0xDE, 0xAD, 0xBE, 0xEF]);
    assert.equal(app.parseLine('(1.0) can0 18FEF100#FF').id, '18FEF100');
    const fd = app.parseLine('(1.0) can0 123##1' + '11'.repeat(12));
    assert.equal(fd.dlc, 12);
    assert.equal(app.parseLine('(1.0) can0 123#R'), null);
});

test('Vector .asc standard and extended (x suffix) IDs', () => {
    assert.equal(app.parseLine('   0.010000 1  C9   Rx   d 8 AA BB CC DD EE FF 00 11').id, '0C9');
    const e = app.parseLine('   0.010000 1  18FEF100x    Rx   d 8 FF 00 00 FF FF FF FF FF');
    assert.equal(e.id, '18FEF100');
});

test('PCAN .trc v1.1 normalises IDs and converts ms to s', () => {
    const f = app.parseLine('      1)          2.5  Rx      00C9  8  8E 0C 55 00 00 00 00 EF');
    assert.equal(f.id, '0C9'); assert.equal(f.timestamp, 0.0025);
});

// Fixtures: python-can's TRC/ASC writers (v1.0, v2.1, ASC) and lines written
// to PEAK's layouts that python-can's reader accepts (v1.1, v1.3, v2.0).
// `npm run crosscheck` compares every fixture with python-can's reader.
const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
    .split('\n').map(l => l.trim()).filter(l => l && !app.isHeaderLine(l)).map(l => app.parseLine(l));
const frames = name => fixture(name).filter(Boolean)
    .map(f => `${f.id}@${Math.round(f.timestamp * 1e4)}:${arr(f.payload).map(b => b.toString(16).padStart(2, '0')).join('')}`);
const COMMON = ['0C9@0:8e0c5500000000ef', '18FEF100@100:ff0000ff'];
const FD12 = '456@300:000102030405060708090a0b';
const TX = '7E8@405:0201';

test('PCAN .trc: every layout version, RTR/status/error lines skipped', () => {
    assert.deepEqual(frames('pcan_v1_0.trc'), COMMON);
    assert.deepEqual(frames('pcan_v1_1.trc'), [...COMMON, TX]);
    assert.deepEqual(frames('pcan_v1_3.trc'), [...COMMON, TX]);
    assert.deepEqual(frames('pcan_v2_0.trc'), [...COMMON, FD12, TX]);   // length column = bytes
    assert.deepEqual(frames('pcan_v2_1.trc'), [...COMMON, FD12]);       // length column = DLC 9
    // v1.2 (bus column, no reserved column): written to PEAK's spec only;
    // python-can's reader has no v1.2 mode, so it isn't cross-checked.
    const v12 = app.parseLine('     1)        10.0 1  Rx    18FEF100  4  FF 00 00 FF');
    assert.equal(v12.id, '18FEF100'); assert.deepEqual(arr(v12.payload), [0xFF, 0, 0, 0xFF]);
    for (const name of ['pcan_v1_1.trc', 'pcan_v1_3.trc', 'pcan_v2_0.trc', 'pcan_v2_1.trc'])
        assert.ok(fixture(name).includes(null), `${name} has skipped lines`);
});

test('Vector .asc: classic, extended, CAN FD; remote and error frames skipped', () => {
    assert.deepEqual(frames('vector.asc').map(s => s.replace(/@\d+/, '')),
        ['0C9:8e0c5500000000ef', '18FEF100:ff0000ff', '456:000102030405060708090a0b']);
    assert.equal(fixture('vector.asc').filter(f => f === null).length, 2);
    // trailing Vector fields after the data bytes are not payload
    assert.equal(app.parseLine('0.1 1  C9  Rx  d 2 AA BB  Length = 228000 BitCount = 118 ID = 201').dlc, 2);
    assert.throws(() => app.parseLine('0.1 1  C9  Rx  d 4 AA BB'), /short payload/);
});

test('rejects incomplete or oversized payloads', () => {
    assert.throws(() => app.parseLine('123#ABC'), /complete bytes/);
    assert.throws(() => app.parseLine('123#' + 'AA'.repeat(65)), /64 bytes/);
});

const DBC = `BO_ 291 M: 8 X
 SG_ Le : 0|16@1+ (1,0) [0|0] "" X
 SG_ Be : 7|16@0+ (1,0) [0|0] "" X
 SG_ Sgn : 0|8@1- (1,0) [0|0] "" X
 SG_ Wide : 0|32@1+ (1,0) [0|0] "" X
 SG_ BeOdd : 3|6@0+ (1,0) [0|0] "" X
BO_ 2566844672 J: 8 X
 SG_ Mux M : 0|8@1+ (1,0) [0|0] "" X
 SG_ A m1 : 8|8@1+ (1,0) [0|0] "" X
 SG_ B m2 : 8|8@1+ (0.5,-40) [0|0] "degC" X
`;

test('DBC parsing: extended IDs, multiplexing, units', () => {
    const db = app.parseDBC(DBC);
    assert.deepEqual(Object.keys(db), ['123', '18FEF100']);
    assert.equal(db['123'].length, 5);
    const [mux, a, b] = db['18FEF100'];
    assert.equal(mux.isMultiplexor, true);
    assert.equal(a.muxValue, 1); assert.equal(b.muxValue, 2); assert.equal(b.unit, 'degC');
});

test('decoding: Intel, Motorola (sawtooth), signed, 32-bit, multiplexed', () => {
    const db = app.parseDBC(DBC);
    const [le, be, sgn, wide, beOdd] = db['123'];
    assert.equal(app.decodeSignal(le, [0x01, 0x02]), 0x0201);
    assert.equal(app.decodeSignal(be, [0x01, 0x02]), 0x0102);
    assert.equal(app.decodeSignal(sgn, [0xFF]), -1);
    assert.equal(app.decodeSignal(wide, [0xFF, 0xFF, 0xFF, 0xFF]), 4294967295);
    // Motorola 6 bits starting at bit 3: bits 3..0 of B0 then bits 7..6 of B1
    assert.equal(app.decodeSignal(beOdd, [0b0000_1010, 0b1100_0000]), 0b101011);
    assert.deepEqual(arr(app.signalBitPositions(beOdd)), [3, 2, 1, 0, 15, 14]);
    const anns = db['18FEF100'];
    assert.equal(app.decodeSignalMux(anns[1], [1, 42], anns), 42);
    assert.equal(app.decodeSignalMux(anns[2], [1, 42], anns), null);
    assert.equal(app.decodeSignalMux(anns[2], [2, 100], anns), 10);
});

test('HTML escaping and annotation sanitising for imported files', () => {
    assert.equal(app.escapeHtml('<img src=x onerror="a()">'), '&lt;img src=x onerror=&quot;a()&quot;&gt;');
    const db = app.parseDBC('BO_ 1 M: 8 X\n SG_ S : 0|8@1+ (1,0) [0|0] "<b>x</b>" X\n');
    assert.equal(db['001'][0].unit, '<b>x</b>'); // stored raw, escaped at render time
    assert.equal(app.sanitizeAnnotation({ name: 'x', startBit: 'evil', length: 8 }), null);
    const s = app.sanitizeAnnotation({ name: 'x', startBit: 0, length: 8, factor: 'abc', byteOrder: 'weird' });
    assert.equal(s.factor, 1); assert.equal(s.byteOrder, 'motorola');
});

test('demo dataset: every decoded value matches generator ground truth', t => {
    const out = mkdtempSync(join(tmpdir(), 'canpg-'));
    t.after(() => rmSync(out, { recursive: true, force: true }));
    execFileSync('python3', [fileURLToPath(new URL('../examples/demo/generate_demo.py', import.meta.url)), '-o', out]);
    const db = app.parseDBC(readFileSync(join(out, 'bench_drive.dbc'), 'utf8'));
    const lines = readFileSync(join(out, 'bench_drive.log'), 'utf8').trim().split('\n');
    const truthRows = readFileSync(join(out, 'ground_truth.csv'), 'utf8').trim().split('\n').slice(1);
    // ground truth is grouped by frame in emission order
    let ti = 0, checked = 0;
    for (let i = 0; i < lines.length; i++) {
        const f = app.parseLine(lines[i], i);
        const anns = db[f.id];
        const ts = lines[i].slice(1, lines[i].indexOf(')'));
        while (ti < truthRows.length && truthRows[ti].startsWith(ts + ',')) {
            const [, , name, value] = truthRows[ti++].split(',');
            const ann = anns.find(a => a.name === name);
            const got = app.decodeSignalMux(ann, f.payload, anns);
            // generator quantises to the signal's factor; allow half a step
            assert.ok(Math.abs(got - Number(value)) <= Math.abs(ann.factor) / 2 + 1e-9,
                `${f.id} ${name} @${ts}: got ${got}, expected ${value}`);
            checked++;
        }
    }
    assert.equal(ti, truthRows.length);
    assert.ok(checked > 100000, `checked ${checked}`);
});

test('one ID rule across formats: 4-digit standard IDs match DBC and sessions', () => {
    assert.equal(app.parseLine('07E8#0102').id, '7E8');
    assert.equal(app.parseLine('(1.0) can0 07E8#0102').id, '7E8');
    assert.equal(app.normalizeKey('07E8'), '7E8');
    assert.deepEqual(Object.keys(app.parseDBC('BO_ 2024 M: 8 X\n SG_ S : 0|8@1+ (1,0) [0|0] "" X\n')), ['7E8']);
    assert.equal(app.parseLine('(1.0) can0 00000123#01').id, '00000123');   // 8 digits = extended
    assert.equal(app.normalizeKey('00000123'), '00000123');
});

test('ASC "Start of measurement" with a leading timestamp is a header line', () => {
    assert.equal(app.isHeaderLine('0.000000 Start of measurement'), true);
    assert.equal(app.isHeaderLine('   0.010000 1  C9   Rx   d 1 AA'), false);
});

test('annotation bit range text follows byte order', () => {
    assert.equal(app.bitRangeText({ startBit: 7, length: 16, byteOrder: 'motorola' }), 'MSB bit 7 → LSB bit 8');
    assert.equal(app.bitRangeText({ startBit: 8, length: 16, byteOrder: 'intel' }), 'Bits 8–23');
});

test('graph helpers: time ordering, aligned min/max sampling, tick precision', () => {
    const fr = [{ timestamp: 5 }, { timestamp: 1 }, { timestamp: 3 }];
    assert.deepEqual(app.timeOrdered(fr).map(f => f.timestamp), [1, 3, 5]);
    const sorted = [{ timestamp: 1 }, { timestamp: 2 }];
    assert.equal(app.timeOrdered(sorted), sorted);            // no copy when already sorted

    assert.equal(app.alignedSampleIndices(100, [[]]), null);   // small: no sampling
    const n = 20000, a = new Array(n).fill(0), b = new Array(n).fill(0);
    a[12345] = 99; b[777] = -5;                                // single-sample spikes
    const idx = arr(app.alignedSampleIndices(n, [a, b]));
    assert.ok(idx.length < n / 2);
    assert.ok(idx.includes(12345) && idx.includes(777) && idx.includes(n - 1));
    assert.deepEqual(idx, [...idx].sort((x, y) => x - y));

    const ticks = [{ value: 47.10 }, { value: 47.12 }];
    assert.equal(app.formatTimeTick(47.12, ticks), '47.12');
    assert.equal(app.formatTimeTick(10, [{ value: 0 }, { value: 10 }]), '10');
});

test('DBC: re-import replaces same-named signals; unseen IDs attach when they appear', () => {
    const a = loadApp();
    const dbc = a.parseDBC('BO_ 201 A: 8 X\n SG_ S1 : 0|8@1+ (1,0) [0|0] "" X\nBO_ 1264 B: 8 X\n SG_ S2 : 0|8@1+ (1,0) [0|0] "" X\n');
    a.addFrame(a.parseLine('(1.0) can0 0C9#01'));
    let r = a.applyDBC(dbc);
    assert.equal(r.matched, 1); assert.equal(r.pending, 1);
    r = a.applyDBC(dbc);                                    // same DBC again
    assert.equal(r.replaced, 1);
    assert.deepEqual(arr(a.state().annotations.get('0C9').map(x => x.name)), ['S1']);
    assert.equal(a.state().annotations.has('4F0'), false);
    a.addFrame(a.parseLine('(2.0) can0 4F0#02'));           // ID first seen (e.g. live capture)
    assert.deepEqual(arr(a.state().annotations.get('4F0').map(x => x.name)), ['S2']);
    assert.equal(a.state().pendingSignals.size, 0);
});

test('sidebar duration is earliest to latest, even when the log goes backwards', () => {
    const a = loadApp();
    for (const l of ['(10.0) can0 123#00', '(2.0) can0 123#00', '(5.0) can0 123#00']) a.addFrame(a.parseLine(l));
    assert.match(a.idStatsHtml('123'), /<span class="id-dur">8\.000s<\/span>/);
    // 3 frames over 8 s → 2 intervals → 0.25 Hz
    assert.match(a.idStatsHtml('123'), /0\.25 Hz/);
});

test('bare ID#data lines are flagged as having synthetic timestamps', () => {
    assert.equal(app.parseLine('123#AA', 7).syntheticTime, true);
    assert.equal(app.parseLine('(1.0) can0 123#AA').syntheticTime, undefined);
});

test('frame filter reports conditions it does not understand', () => {
    const c = app.parseFrameFilter('B0>0x80 B1=5');
    assert.equal(c.length, 1);
    assert.deepEqual(arr(c.invalid), ['B1=5']);
    assert.equal(app.parseFrameFilter('  '), null);
    const fr = [{ payload: [0x90] }, { payload: [0x10] }];
    assert.equal(app.applyFilter(fr, c).length, 1);
    assert.equal(app.applyFilter(fr, app.parseFrameFilter('nonsense')).length, 2);   // nothing valid: no filtering
});
