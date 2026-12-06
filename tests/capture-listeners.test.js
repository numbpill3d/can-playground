import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/script.js', import.meta.url), 'utf8');

function loadApp(invoke) {
    const elements = new Map();
    const callbacks = new Map();
    let activeListeners = 0;

    const element = () => ({
        addEventListener() {},
        classList: { add() {}, remove() {}, toggle() {} },
        className: '',
        innerHTML: '',
        querySelectorAll: () => [],
        style: {},
        textContent: '',
        value: 'any'
    });

    const document = {
        addEventListener() {},
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, element());
            return elements.get(id);
        },
        querySelectorAll: () => []
    };

    async function listen(event, callback) {
        activeListeners++;
        callbacks.set(event, callback);
        let active = true;
        return () => {
            if (active) activeListeners--;
            active = false;
        };
    }

    const sandbox = {
        Blob,
        console,
        document,
        FileReader: class {},
        setTimeout: () => 1,
        clearTimeout() {},
        URL,
        window: {
            __TAURI__: {
                core: { invoke },
                event: { listen }
            }
        }
    };
    vm.createContext(sandbox);
    vm.runInContext(source, sandbox);

    return {
        callbacks,
        activeListeners: () => activeListeners,
        evaluate: code => vm.runInContext(code, sandbox),
        startCapture: sandbox.startCapture
    };
}

test('failed capture start removes both registered listeners', async () => {
    const app = loadApp(async () => { throw new Error('candump missing'); });

    await app.startCapture();

    assert.equal(app.activeListeners(), 0);
});

test('natural capture end removes both registered listeners', async () => {
    const app = loadApp(async () => 7);
    await app.startCapture();
    assert.equal(app.activeListeners(), 2);

    app.callbacks.get('capture_stopped')({ payload: { generation: 7, error: null } });

    assert.equal(app.activeListeners(), 0);
});

test('batched can_frames events (candump -L lines) are parsed into frames', async () => {
    const app = loadApp(async () => 1);
    await app.startCapture();

    app.callbacks.get('can_frames')({ payload: { generation: 1, lines: [
        '(1000.000100) vcan0 0C9#8E0C550000000AEF',
        '(1000.000300) vcan0 18FEF100#FF0000FFFFFFFFFF',
        'vcan0  123   [2]  AB CD',          // default candump format: ignored
        '(1000.000500) vcan0 0C9#8E0C550000000BF0'
    ] } });

    assert.equal(app.evaluate('canFrames.length'), 3);
    assert.equal(app.evaluate('canGroups.get("0C9").length'), 2);
    assert.equal(app.evaluate('canGroups.has("18FEF100")'), true);
});

test('events from an earlier capture generation are ignored', async () => {
    const app = loadApp(async () => 5);
    await app.startCapture();

    app.callbacks.get('can_frames')({ payload: { generation: 4, lines: ['(1.0) vcan0 123#AA'] } });
    app.callbacks.get('capture_stopped')({ payload: { generation: 4, error: null } });

    assert.equal(app.evaluate('canFrames.length'), 0);
    assert.equal(app.activeListeners(), 2);           // still capturing
    assert.equal(app.evaluate('captureRunning'), true);
});

test('a stop event that arrives before start_capture resolves is not lost', async () => {
    let app;
    app = loadApp(async () => {
        // candump fails instantly: backend emits before the invoke resolves
        app.callbacks.get('capture_stopped')({ payload: { generation: 9, error: 'SIOCGIFINDEX: No such device' } });
        return 9;
    });
    await app.startCapture();

    assert.equal(app.activeListeners(), 0);
    assert.equal(app.evaluate('captureRunning'), false);
});

test('replaying queued events terminates when a queued stop ends the capture', async () => {
    let app;
    app = loadApp(async () => {
        app.callbacks.get('capture_stopped')({ payload: { generation: 9, error: null } });
        app.callbacks.get('can_frames')({ payload: { generation: 8, lines: ['(1.0) vcan0 123#AA'] } });
        return 9;
    });
    await app.startCapture();                    // must return (was an infinite loop)
    assert.equal(app.evaluate('captureRunning'), false);
    assert.equal(app.evaluate('canFrames.length'), 0);
});

test('a second Start while the first is pending is ignored', async () => {
    let release;
    const app = loadApp(() => new Promise(r => { release = () => r(1); }));
    const first = app.startCapture();
    await new Promise(r => setImmediate(r));
    await app.startCapture();                    // double click
    release();
    await first;
    assert.equal(app.activeListeners(), 2);
    assert.equal(app.evaluate('captureGeneration'), 1);
    app.callbacks.get('can_frames')({ payload: { generation: 1, lines: ['(1.0) vcan0 123#AA'] } });
    assert.equal(app.evaluate('canFrames.length'), 1);
});

test('stopping detaches listeners before the backend flushes its last batch', async () => {
    let app;
    app = loadApp(async cmd => {
        if (cmd === 'stop_capture') return;
        return 3;
    });
    await app.startCapture();
    const framesCb = app.callbacks.get('can_frames');
    const stop = app.evaluate('stopCapture()');
    assert.equal(app.activeListeners(), 0);       // detached synchronously
    await stop;
    framesCb({ payload: { generation: 3, lines: ['(1.0) vcan0 123#AA'] } });   // late batch
    assert.equal(app.evaluate('canFrames.length'), 0);
});
