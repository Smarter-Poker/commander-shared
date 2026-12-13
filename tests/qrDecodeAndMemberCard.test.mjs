import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
    decodeQrFromSource,
    registerQrFallback,
    hasQrFallback,
    isQrDecodingSupported,
    resetQrDecoderForTests,
    createZxingQrDecoder,
} from '../src/lib/commander/qrDecode.js';

test.beforeEach(() => resetQrDecoderForTests());
test.after(() => resetQrDecoderForTests());

test('qrDecode reports unsupported when neither native BarcodeDetector nor fallback exists', async () => {
    assert.equal(hasQrFallback(), false);
    assert.equal(await isQrDecodingSupported(), false);
    assert.deepEqual(await decodeQrFromSource({}), { ok: false, reason: 'unsupported' });
});

test('qrDecode invokes a lazily registered WASM decoder once and decodes QR payloads cleanly', async () => {
    let loads = 0;
    const zxing = createZxingQrDecoder(async () => {
        loads += 1;
        return {
            readBarcodes: async (_input, options) => {
                assert.deepEqual(options.formats, ['QRCode']);
                assert.equal(options.tryHarder, true);
                return [{ text: '  CMD-1996-a1b2c3d4  ' }];
            },
        };
    });
    registerQrFallback(async () => zxing, { lazy: true });
    assert.equal(hasQrFallback(), true);
    assert.equal(await isQrDecodingSupported(), true);

    const img = { data: new Uint8ClampedArray(16), width: 2, height: 2 };
    const r1 = await decodeQrFromSource(img);
    const r2 = await decodeQrFromSource(img);
    assert.deepEqual(r1, { ok: true, value: 'CMD-1996-a1b2c3d4', via: 'wasm' });
    assert.deepEqual(r2, { ok: true, value: 'CMD-1996-a1b2c3d4', via: 'wasm' });
    assert.equal(loads, 1);
});

test('MemberCard uses hidden iframe printing (zero tiny popup) and supports WYSIWYG light/dark/by_tier 62x48mm stickers with density & copies', () => {
    const src = readFileSync(new URL('../src/components/commander/members/MemberCard.jsx', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /window\.open\(/, 'MemberCard must never open a tiny popup window');
    assert.match(src, /data-commander-card-print-frame/);
    assert.match(src, /62mm 48mm/);
    assert.match(src, /width:\s*100vw;\s*height:\s*100vh/);
    assert.match(src, /grid-template-columns:\s*1fr auto 1fr/);
    assert.match(src, /width:\s*52vh;\s*height:\s*52vh/);
    assert.match(src, /print-color-adjust:\s*exact/);
    assert.match(src, /resolveEffectiveCardTheme/);
    assert.match(src, /aspect-\[62\/48\]/);
    assert.match(src, /data-card-theme=/);
    assert.match(src, /quietZone:/);
    assert.doesNotMatch(src, /Valid At /);
    assert.doesNotMatch(src, /Scan At Desk/);
    assert.match(src, /await image\.decode\(\)/);
});

test('ScanMemberModal uses cross-browser qrDecode, auto-focuses input, attaches video in effect, and accepts hardware wedge events', () => {
    const src = readFileSync(new URL('../src/components/commander/members/ScanMemberModal.jsx', import.meta.url), 'utf8');
    assert.match(src, /decodeQrFromSource/);
    assert.match(src, /isQrDecodingSupported/);
    assert.match(src, /commander-hardware-scan/);
    assert.match(src, /manualInputRef/);
    assert.match(src, /Flip Camera/);
    assert.match(src, /e\.currentTarget\?\.value/);
    assert.match(src, /defaultPrevented/);
    assert.doesNotMatch(src, /isRecognizedCard\s*=\s*\/\^CMD-\//, 'must not silently drop STAFF- or club member number QR codes');
});
