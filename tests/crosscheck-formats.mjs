// Cross-checks the app's .trc and .asc parsers against python-can's readers,
// an independent implementation, on every fixture in tests/fixtures/ and on
// the .trc and .asc versions of the demo dataset (regenerated into a temp dir).
//   pip install python-can
//   npm run crosscheck
// Remote and error frames are skipped by the app (they carry no payload), so
// only data frames are compared: ID, payload and timestamp relative to the
// file's first frame.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const python = process.env.PYTHON || 'python3';
const root = fileURLToPath(new URL('..', import.meta.url));
const demo = mkdtempSync(join(tmpdir(), 'canpg-fmt-'));
execFileSync(python, [join(root, 'examples/demo/generate_demo.py'), '-o', demo]);
const paths = [
    ...readdirSync(join(root, 'tests/fixtures')).filter(n => /\.(trc|asc)$/.test(n)).sort().map(n => join(root, 'tests/fixtures', n)),
    join(demo, 'bench_drive.trc'), join(demo, 'bench_drive.asc')
];

const stub = () => new Proxy({}, {
    get: (t, k) => k in t ? t[k]
        : (k === 'style' || k === 'classList' || k === 'dataset') ? new Proxy({}, { get: () => () => {} })
        : k === 'value' ? '' : () => [],
    set: (t, k, v) => { t[k] = v; return true; }
});
const ctx = { document: { getElementById: stub, addEventListener() {}, querySelectorAll: () => [] },
    window: {}, setTimeout: () => 1, clearTimeout() {}, console };
vm.createContext(ctx);
vm.runInContext(readFileSync(join(root, 'src/script.js'), 'utf8') +
    ';Object.assign(globalThis, { parseLine, isHeaderLine, normalizeId });', ctx);

const key = (id, ts, bytes) => `${id} ${ts.toFixed(4)} ${bytes.map(b => b.toString(16).padStart(2, '0')).join('')}`;
let files = 0, compared = 0, mismatches = 0;
try {
for (const path of paths) {
    const name = path.slice(path.lastIndexOf('/') + 1);
    const ref = JSON.parse(execFileSync(python, ['-c', `
import can, json, sys
out = []
for m in can.LogReader(sys.argv[1]):
    if not (m.is_remote_frame or m.is_error_frame):
        out.append([m.arbitration_id, m.is_extended_id, m.timestamp, list(m.data)])
json.dump(out, sys.stdout)
`, path], { maxBuffer: 1 << 28 }).toString());
    const t0r = ref.length ? ref[0][2] : 0;
    const want = ref.map(([id, ext, ts, data]) => key(ctx.normalizeId(id.toString(16), ext), ts - t0r, data));

    const got = [];
    for (const raw of readFileSync(path, 'utf8').split('\n')) {
        const line = raw.trim();
        if (!line || ctx.isHeaderLine(line)) continue;
        let f;
        try { f = ctx.parseLine(line); } catch (e) { got.push(`PARSE ERROR: ${line}`); continue; }
        if (f) got.push(f);
    }
    const t0g = got.length && typeof got[0] === 'object' ? got[0].timestamp : 0;
    const have = got.map(f => typeof f === 'string' ? f : key(f.id, f.timestamp - t0g, Array.from(f.payload)));

    files++;
    compared += want.length;
    const bad = want.length !== have.length || want.some((w, i) => w !== have[i]);
    if (bad) {
        mismatches++;
        const i = want.findIndex((w, k) => w !== have[k]);
        console.error(`MISMATCH ${name}: python-can ${want.length} frames, app ${have.length}; first difference at ${i}:\n  python-can: ${want[i]}\n  app:        ${have[i]}`);
    }
}
} finally {
    rmSync(demo, { recursive: true, force: true });
}
console.log(`format files=${files} data frames compared=${compared} mismatching files=${mismatches}`);
process.exitCode = mismatches || !files ? 1 : 0;
