// Builds bench_drive.session.json: the demo log with every DBC signal and ID
// label already applied, using the app's own DBC parser. Load it with
// "Load Session" to jump straight to the fully annotated state.
//   node examples/demo/make_session.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const stub = () => new Proxy({}, {
    get: (t, k) => k in t ? t[k]
        : (k === 'style' || k === 'classList' || k === 'dataset') ? new Proxy({}, { get: () => () => {} })
        : k === 'value' ? '' : () => [],
    set: (t, k, v) => { t[k] = v; return true; }
});
const ctx = {
    document: { getElementById: stub, addEventListener() {}, querySelectorAll: () => [] },
    window: {}, setTimeout: () => 1, clearTimeout() {}, console
};
vm.createContext(ctx);
vm.runInContext(readFileSync(join(here, '../../src/script.js'), 'utf8') + ';globalThis.parseDBC = parseDBC;', ctx);

const session = {
    version: 3,
    savedAt: '2026-12-05T00:00:00.000Z',
    log: readFileSync(join(here, 'bench_drive.log'), 'utf8'),
    annotations: ctx.parseDBC(readFileSync(join(here, 'bench_drive.dbc'), 'utf8')),
    idLabels: {
        '0C9': 'Engine: RPM, temp, throttle, counter, checksum',
        '1F5': 'Vehicle speed / brake / gear',
        '2A0': 'Body: doors + blinkers',
        '3E8': 'Heartbeat (static)',
        '4F0': 'IMU 200 Hz (noisy, signed)',
        '18FEF100': 'J1939-style wheel speed (29-bit)',
        '6A0': 'Battery diag (multiplexed)'
    }
};
const out = join(here, 'bench_drive.session.json');
writeFileSync(out, JSON.stringify(session));
console.log(`wrote ${out}`);
