/**
 * AN IPAD CAN READ THE BARCODE
 *
 * Safari on iOS and iPadOS implements no Barcode Detection API, so a tablet
 * could capture a licence cleanly and never read it: capture worked, the crop
 * was square, and the operator was told plainly that the barcode could not be
 * read. The gap is closed by a decoder REGISTERED by the consumer, so this
 * package stays dependency-free and the multi megabyte download is paid only
 * by a browser that needs it, at the moment it tries.
 *
 * These tests run where `window.BarcodeDetector` does not exist, which is
 * exactly the iPad case, so `unsupported` is the honest starting point.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    decodePdf417, decodePdf417FromCandidates, registerPdf417Fallback,
    hasPdf417Fallback, resetPdf417ForTests, createZxingPdf417Decoder,
} from '../src/lib/idscan/pdf417.mjs';

/** A real AAMVA payload: the header, then the elements a licence carries. */
const PAYLOAD = '@\n\rANSI 636014040002DL00410288ZC03290015DLDAQY1234567\nDCSSAMPLE\nDACJANE\nDBB01011990\nDAJNY\n\r';

test.beforeEach(() => resetPdf417ForTests());
test.after(() => resetPdf417ForTests());

test('with no native decoder and nothing registered, it says unsupported', async () => {
    assert.equal(hasPdf417Fallback(), false);
    assert.deepEqual(await decodePdf417({}), { ok: false, reason: 'unsupported' });
    assert.deepEqual(await decodePdf417FromCandidates([{ label: 'crop', source: {} }]), { ok: false, reason: 'unsupported' });
});

test('a registered decoder reads the licence, and says which decoder did', async () => {
    registerPdf417Fallback(async () => ({ ok: true, value: PAYLOAD }));
    assert.equal(hasPdf417Fallback(), true);
    const r = await decodePdf417({});
    assert.equal(r.ok, true);
    assert.equal(r.value, PAYLOAD);
    assert.equal(r.via, 'wasm');
});

test('candidates are tried in order and the first hit wins', async () => {
    const seen = [];
    registerPdf417Fallback(async (source) => {
        seen.push(source.label);
        return source.label === 'crop' ? { ok: true, value: PAYLOAD } : { ok: false, reason: 'not-found' };
    });
    const r = await decodePdf417FromCandidates([
        { label: 'raw', source: { label: 'raw' } },
        { label: 'crop', source: { label: 'crop' } },
        { label: 'never', source: { label: 'never' } },
    ]);
    assert.equal(r.ok, true);
    assert.equal(r.via, 'crop', 'the candidate label, not the decoder');
    assert.deepEqual(seen, ['raw', 'crop'], 'and it stops at the first hit');
});

test('a lazy loader is called ONCE however many candidates are tried', async () => {
    let loads = 0;
    registerPdf417Fallback(async () => { loads++; return async () => ({ ok: false, reason: 'not-found' }); }, { lazy: true });
    assert.equal(hasPdf417Fallback(), true, 'registered before it is loaded');
    const r = await decodePdf417FromCandidates([
        { label: 'a', source: {} }, { label: 'b', source: {} }, { label: 'c', source: {} },
    ]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'not-found');
    assert.equal(loads, 1, 'one download, not one per candidate');
});

test('a loader that fails leaves the browser where it was, and never throws', async () => {
    registerPdf417Fallback(async () => { throw new Error('network'); }, { lazy: true });
    assert.deepEqual(await decodePdf417({}), { ok: false, reason: 'unsupported' });
    resetPdf417ForTests();
    registerPdf417Fallback(async () => { throw new Error('boom'); });
    const r = await decodePdf417({});
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'decode-failed');
});

test('a decoder that answers nonsense is not trusted', async () => {
    registerPdf417Fallback(async () => null);
    assert.equal((await decodePdf417({})).reason, 'decode-failed');
    resetPdf417ForTests();
    registerPdf417Fallback(async () => ({ ok: true }));
    assert.equal((await decodePdf417({})).ok, false, 'ok with no value is not a read');
});

test('registering nothing unregisters, so a caller can turn it off', async () => {
    registerPdf417Fallback(async () => ({ ok: true, value: PAYLOAD }));
    assert.equal(hasPdf417Fallback(), true);
    registerPdf417Fallback(null);
    assert.equal(hasPdf417Fallback(), false);
    assert.deepEqual(await decodePdf417({}), { ok: false, reason: 'unsupported' });
});

test('the zxing adapter takes the longest barcode, uses textMode Plain, normalizes canvas to ImageData, and loads its module once', async () => {
    let loads = 0;
    let receivedInput = null;
    const fakeImageData = { data: new Uint8ClampedArray(16), width: 2, height: 2 };
    const fakeCanvas = {
        width: 2,
        height: 2,
        getContext(kind) {
            assert.equal(kind, '2d');
            return {
                getImageData(x, y, w, h) {
                    assert.deepEqual([x, y, w, h], [0, 0, 2, 2]);
                    return fakeImageData;
                },
            };
        },
    };
    const decode = createZxingPdf417Decoder(async () => {
        loads++;
        return {
            readBarcodes: async (source, options) => {
                receivedInput = source;
                assert.deepEqual(options.formats, ['PDF417']);
                assert.equal(options.tryHarder, true);
                assert.equal(options.textMode, 'Plain');
                return [{ text: 'SHORT' }, { text: PAYLOAD }];
            },
        };
    });
    assert.deepEqual(await decode(fakeCanvas), { ok: true, value: PAYLOAD });
    assert.equal(receivedInput, fakeImageData, 'canvas input must be normalized to ImageData for zxing-wasm');
    await decode({});
    assert.equal(loads, 1);
});

test('a transient loader failure in registerPdf417Fallback or createZxingPdf417Decoder recovers on retry', async () => {
    // 1. Lazy fallback loader throwing once recovers on next call
    let fallbackAttempts = 0;
    registerPdf417Fallback(async () => {
        fallbackAttempts += 1;
        if (fallbackAttempts === 1) throw new Error('transient network error');
        return async () => ({ ok: true, value: PAYLOAD });
    }, { lazy: true });
    assert.deepEqual(await decodePdf417({}), { ok: false, reason: 'unsupported' });
    const recovered = await decodePdf417({});
    assert.equal(recovered.ok, true);
    assert.equal(recovered.value, PAYLOAD);
    assert.equal(fallbackAttempts, 2);

    // 2. Lazy fallback loader returning non-function resets so next call retries
    resetPdf417ForTests();
    let nonFnAttempts = 0;
    registerPdf417Fallback(async () => {
        nonFnAttempts += 1;
        if (nonFnAttempts === 1) return null;
        return async () => ({ ok: true, value: PAYLOAD });
    }, { lazy: true });
    assert.deepEqual(await decodePdf417({}), { ok: false, reason: 'unsupported' });
    assert.equal((await decodePdf417({})).ok, true);
    assert.equal(nonFnAttempts, 2);

    // 3. createZxingPdf417Decoder resets readerPromise on rejection so next decode retries
    let readerAttempts = 0;
    const flakyZxing = createZxingPdf417Decoder(async () => {
        readerAttempts += 1;
        if (readerAttempts === 1) throw new Error('wasm chunk failed');
        return {
            readBarcodes: async () => [{ text: PAYLOAD }],
        };
    });
    await assert.rejects(() => flakyZxing({}), /wasm chunk failed/);
    assert.deepEqual(await flakyZxing({}), { ok: true, value: PAYLOAD });
    assert.equal(readerAttempts, 2);
});

test('the zxing adapter reports an empty read and a module that is not a reader', async () => {
    const empty = createZxingPdf417Decoder(async () => ({ readBarcodes: async () => [] }));
    assert.deepEqual(await empty({}), { ok: false, reason: 'not-found' });
    const wrong = createZxingPdf417Decoder(async () => ({}));
    assert.deepEqual(await wrong({}), { ok: false, reason: 'unsupported' });
    const viaDefault = createZxingPdf417Decoder(async () => ({ default: { readBarcodes: async () => [{ text: PAYLOAD }] } }));
    assert.deepEqual(await viaDefault({}), { ok: true, value: PAYLOAD });
});

test('what the decoder returns is what AAMVA parses, whichever decoder it was', async () => {
    const { parseAamva } = await import('../src/lib/idscan/aamva.mjs');
    registerPdf417Fallback(async () => ({ ok: true, value: PAYLOAD }));
    const decoded = await decodePdf417({});
    const parsed = parseAamva(decoded.value);
    assert.equal(parsed.ok, true, 'what the fallback returns is what aamva.mjs understands');
    assert.equal(parsed.fields.id_number, 'Y1234567');
    assert.equal(parsed.fields.last_name, 'Sample');
    assert.equal(parsed.fields.first_name, 'Jane');
    assert.equal(parsed.fields.date_of_birth, '1990-01-01');
    assert.equal(parsed.fields.id_state, 'NY');
});

function withNativeBarcodeDetector(detectImpl, fn) {
    const prevWindow = globalThis.window;
    class MockBarcodeDetector {
        static async getSupportedFormats() {
            return ['pdf417'];
        }
        async detect(source) {
            return detectImpl(source);
        }
    }
    globalThis.window = { BarcodeDetector: MockBarcodeDetector };
    resetPdf417ForTests();
    return Promise.resolve()
        .then(fn)
        .finally(() => {
            resetPdf417ForTests();
            if (prevWindow === undefined) delete globalThis.window;
            else globalThis.window = prevWindow;
        });
}

test('native BarcodeDetector empty/null/throw falls back to registered ZXing fallback before returning not-found', async () => {
    // 1. Native returns [] -> falls back to ZXing WASM and succeeds
    await withNativeBarcodeDetector(async () => [], async () => {
        let fallbackCalls = 0;
        registerPdf417Fallback(async () => {
            fallbackCalls += 1;
            return { ok: true, value: PAYLOAD };
        });
        const res = await decodePdf417({ label: 'flatbed-crop' });
        assert.equal(res.ok, true);
        assert.equal(res.value, PAYLOAD);
        assert.equal(res.via, 'wasm');
        assert.equal(fallbackCalls, 1);
    });

    // 2. Native returns null/whitespace rawValue -> falls back to ZXing WASM and succeeds
    await withNativeBarcodeDetector(async () => [null, { rawValue: '   ' }], async () => {
        registerPdf417Fallback(async () => ({ ok: true, value: PAYLOAD }));
        const res = await decodePdf417({});
        assert.equal(res.ok, true);
        assert.equal(res.value, PAYLOAD);
        assert.equal(res.via, 'wasm');
    });

    // 3. Native throws -> falls back to ZXing WASM and succeeds
    await withNativeBarcodeDetector(async () => { throw new Error('vision error'); }, async () => {
        registerPdf417Fallback(async () => ({ ok: true, value: PAYLOAD }));
        const res = await decodePdf417({});
        assert.equal(res.ok, true);
        assert.equal(res.value, PAYLOAD);
        assert.equal(res.via, 'wasm');
    });

    // 4. Native returns real payload -> returns native hit without touching fallback
    await withNativeBarcodeDetector(async () => [{ rawValue: PAYLOAD }], async () => {
        let fallbackCalls = 0;
        registerPdf417Fallback(async () => {
            fallbackCalls += 1;
            return { ok: true, value: 'SHOULD-NOT-USE' };
        });
        const res = await decodePdf417({});
        assert.equal(res.ok, true);
        assert.equal(res.value, PAYLOAD);
        assert.equal(fallbackCalls, 0);
    });

    // 5. Native returns [] AND fallback returns not-found (or fails to load) -> returns not-found (not unsupported)
    await withNativeBarcodeDetector(async () => [], async () => {
        registerPdf417Fallback(async () => ({ ok: false, reason: 'not-found' }));
        assert.deepEqual(await decodePdf417({}), { ok: false, reason: 'not-found' });

        registerPdf417Fallback(async () => { throw new Error('offline'); }, { lazy: true });
        assert.deepEqual(await decodePdf417({}), { ok: false, reason: 'not-found' });
    });

    // 6. decodePdf417FromCandidates tries native -> fallback per candidate and reports winning candidate label
    await withNativeBarcodeDetector(async () => [], async () => {
        registerPdf417Fallback(async (src) => (
            src.label === 'flatbed-crop-2x'
                ? { ok: true, value: PAYLOAD }
                : { ok: false, reason: 'not-found' }
        ));
        const res = await decodePdf417FromCandidates([
            { label: 'flatbed-crop', source: { label: 'flatbed-crop' } },
            { label: 'flatbed-crop-2x', source: { label: 'flatbed-crop-2x' } },
        ]);
        assert.equal(res.ok, true);
        assert.equal(res.value, PAYLOAD);
        assert.equal(res.via, 'flatbed-crop-2x');
    });
});

test('advertised native PDF417 whose constructor rejects still reads via the fallback', async () => {
    const previous = globalThis.window;
    let attempts = 0;
    try {
        globalThis.window = { BarcodeDetector: class {
            static async getSupportedFormats() { return ['pdf417']; }
            constructor() { attempts++; throw new Error('NotSupportedError'); }
        } };
        registerPdf417Fallback(async () => ({ ok: true, value: PAYLOAD }));
        assert.deepEqual(await decodePdf417({}), { ok: true, value: PAYLOAD, via: 'wasm' });
        const candidates = await decodePdf417FromCandidates([{ label: 'corrected', source: {} }]);
        assert.equal(candidates.value, PAYLOAD);
        assert.equal(candidates.via, 'corrected');
        assert.equal(attempts, 1);
    } finally {
        if (previous === undefined) delete globalThis.window;
        else globalThis.window = previous;
        resetPdf417ForTests();
    }
});


test('a partial native ID barcode does not prevent a more complete software or full-frame read', async () => {
    const partial = 'DAQTEST123\nDBB01011990\nDAJIL';
    const complete = 'DAQTEST123\nDBB01011990\nDAJIL\nDACJANE\nDCSSAMPLE\nDBA01012030';
    const score = (v) => ['DAQ', 'DBB', 'DAC', 'DCS', 'DBA'].filter((k) => v.split('\n').some((line) => line.startsWith(k))).length;
    await withNativeBarcodeDetector(async () => [{ rawValue: partial }], async () => {
        registerPdf417Fallback(async (source) => ({ ok: true, value: source.full ? complete : partial }));
        const result = await decodePdf417FromCandidates([
            { label: 'corrected', source: {} },
            { label: 'full-frame', source: { full: true } },
        ], { score, completeScore: 5 });
        assert.equal(result.value, complete);
        assert.equal(result.via, 'full-frame');
    });
});
