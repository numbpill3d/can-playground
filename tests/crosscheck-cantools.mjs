// Cross-checks the app's DBC decoder against cantools, an independent
// implementation, on every signal of every frame of the demo dataset.
//   pip install cantools   (or: uv run --with cantools ...)
//   npm run crosscheck
// Exits non-zero on any mismatch. Not part of `npm test` because it needs
// the cantools Python package.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const python = process.env.PYTHON || 'python3';
const root = fileURLToPath(new URL('..', import.meta.url));
const out = mkdtempSync(join(tmpdir(), 'canpg-xc-'));
try {
    execFileSync(python, [join(root, 'examples/demo/generate_demo.py'), '-o', out]);
    const dbcPath = join(out, 'bench_drive.dbc'), logPath = join(out, 'bench_drive.log');

    const ref = JSON.parse(execFileSync(python, ['-c', `
import cantools, json, re, sys
db = cantools.database.load_file(sys.argv[1])
res = []
for line in open(sys.argv[2]):
    m = re.match(r'\\((\\S+)\\) \\S+ ([0-9A-F]+)#([0-9A-F]*)', line)
    msg = db.get_message_by_frame_id(int(m.group(2), 16))
    res.append(msg.decode(bytes.fromhex(m.group(3)), decode_choices=False, scaling=True))
json.dump(res, sys.stdout)
`, dbcPath, logPath], { maxBuffer: 1 << 28 }).toString());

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
        ';Object.assign(globalThis, { parseLine, parseDBC, decodeSignalMux });', ctx);

    const dbc = ctx.parseDBC(readFileSync(dbcPath, 'utf8'));
    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    let checked = 0, mismatches = 0;
    lines.forEach((line, i) => {
        const f = ctx.parseLine(line, i);
        const anns = dbc[f.id];
        for (const a of anns) {
            const v = ctx.decodeSignalMux(a, f.payload, anns);
            const r = ref[i][a.name];
            if (r === undefined) {                       // multiplexed signal not active in this frame
                if (v !== null) mismatches++;
                continue;
            }
            checked++;
            if (v === null || Math.abs(v - r) > 1e-9 * Math.max(1, Math.abs(r))) {
                if (++mismatches <= 10) console.error(`MISMATCH frame ${i} ${f.id} ${a.name}: app=${v} cantools=${r}`);
            }
        }
    });
    console.log(`frames=${lines.length} signal values checked=${checked} mismatches=${mismatches}`);
    process.exitCode = mismatches ? 1 : 0;
} finally {
    rmSync(out, { recursive: true, force: true });
}
