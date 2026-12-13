import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
    assessPortraitImageQuality,
    encodeWaiverSignatureCanvas,
} from '../src/lib/idscan/ephemeralIdImage.mjs';
import { decodeM280FlatbedFrame } from '../src/lib/idscan/m280Flatbed.mjs';
import { parseAamva } from '../src/lib/idscan/aamva.mjs';
import {
    readLicenceFace,
    registerFaceReader,
    hasFaceReader,
    resetFaceReaderForTests,
} from '../src/lib/idscan/licenceFace.mjs';

const CAPTURE_PATH = new URL('../src/components/commander/members/IdCaptureModal.jsx', import.meta.url);
const PANEL_PATH = new URL('../src/components/commander/members/MemberDetailPanel.jsx', import.meta.url);
const captureSrc = fs.readFileSync(CAPTURE_PATH, 'utf8');
const panelSrc = fs.readFileSync(PANEL_PATH, 'utf8');

function makeRgba(width, height, pixelFn) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const [r, g, b, a = 255] = pixelFn(x, y);
            const off = (y * width + x) * 4;
            data[off] = r;
            data[off + 1] = g;
            data[off + 2] = b;
            data[off + 3] = a;
        }
    }
    return { data, width, height };
}

function makeCanvasFromRgba(img, pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==') {
    let cleared = false;
    const canvas = {
        width: img.width,
        height: img.height,
        get cleared() { return cleared; },
        getContext(kind) {
            assert.equal(kind, '2d');
            return {
                getImageData: (sx, sy, cw, ch) => {
                    const out = new Uint8ClampedArray(cw * ch * 4);
                    for (let y = 0; y < ch; y += 1) {
                        for (let x = 0; x < cw; x += 1) {
                            const srcOff = ((sy + y) * img.width + (sx + x)) * 4;
                            const dstOff = (y * cw + x) * 4;
                            out[dstOff] = img.data[srcOff] || 0;
                            out[dstOff + 1] = img.data[srcOff + 1] || 0;
                            out[dstOff + 2] = img.data[srcOff + 2] || 0;
                            out[dstOff + 3] = img.data[srcOff + 3] || 0;
                        }
                    }
                    return { data: out, width: cw, height: ch };
                },
                clearRect: () => { cleared = true; },
            };
        },
        toDataURL: (type) => (type === 'image/png' ? pngDataUrl : ''),
    };
    return canvas;
}

function loadMemberDetailHelpers() {
    const startIdx = panelSrc.indexOf('function isPlainObject(');
    const endIdx = panelSrc.indexOf('function Field(');
    assert.ok(startIdx > -1 && endIdx > startIdx);
    const helperBlock = panelSrc.slice(startIdx, endIdx);
    const factory = new Function(`
        ${helperBlock}
        return {
            ID_VIEW_AUTO_HIDE_SECONDS,
            formatShortDate,
            formatMemberIdSummary,
            classifyIdViewAuthorizeResponse,
            drawIdImageWatermark,
        };
    `);
    return factory();
}

// ---------------------------------------------------------------------------
// PORTRAIT QUALITY CHECK & WAIVER SIGNATURE ENCODER
// ---------------------------------------------------------------------------

test('assessPortraitImageQuality detects glare, dark, blurry, crisp portraits, and handles missing canvas cleanly', () => {
    // Missing / SSR / non-canvas inputs fail open cleanly
    for (const input of [null, undefined, {}, { width: 0, height: 0 }, { width: 100, height: 100 }]) {
        assert.deepEqual(assessPortraitImageQuality(input), { ok: true, reason: null, message: '' });
    }

    // 1. Heavy glare (overexposed white washout)
    const glareImg = makeRgba(32, 32, () => [252, 250, 248]);
    const glareRes = assessPortraitImageQuality(glareImg);
    assert.equal(glareRes.ok, false);
    assert.equal(glareRes.reason, 'glare');
    assert.match(glareRes.message, /Heavy Glare/);

    // Also glare when >45% pixels >= 245 even if meanLuma <= 235
    const halfGlare = makeRgba(32, 32, (_x, y) => (y < 18 ? [250, 250, 250] : [90, 90, 90]));
    assert.equal(assessPortraitImageQuality(halfGlare).reason, 'glare');

    // 2. Too dark / blank black
    const darkImg = makeRgba(32, 32, () => [8, 10, 12]);
    const darkRes = assessPortraitImageQuality(darkImg);
    assert.equal(darkRes.ok, false);
    assert.equal(darkRes.reason, 'dark');
    assert.match(darkRes.message, /Too Dark Or Blank/);

    // 3. Blurry / low contrast (uniform mid-gray -> stdDev=0)
    const flatGray = makeRgba(32, 32, () => [128, 128, 128]);
    const flatRes = assessPortraitImageQuality(flatGray);
    assert.equal(flatRes.ok, false);
    assert.equal(flatRes.reason, 'blurry');
    assert.match(flatRes.message, /Blurry Or Low Contrast/);

    // Smooth low-gradient ramp (stdDev > 12 but neighbor gradient < 3.5 -> blurry!)
    const softBlur = makeRgba(64, 32, (x) => {
        const v = 90 + Math.round((x / 63) * 80); // ~1.27 luma/px gradient
        return [v, v, v];
    });
    assert.equal(assessPortraitImageQuality(softBlur).reason, 'blurry');

    // 4. Crisp high-contrast portrait (both ImageData and canvas input)
    const crisp = makeRgba(32, 32, (x, y) => {
        // Distinct hair/face/background edges with realistic midtone luma (~115)
        if ((x + y) % 4 < 2) return [170, 145, 130];
        return [60, 55, 70];
    });
    assert.deepEqual(assessPortraitImageQuality(crisp), { ok: true, reason: null, message: '' });
    assert.deepEqual(assessPortraitImageQuality(makeCanvasFromRgba(crisp)), { ok: true, reason: null, message: '' });
    // Caller pixel buffer must remain untouched (not wiped)
    assert.equal(crisp.data[0], 170);
});

test('encodeWaiverSignatureCanvas rejects blank canvases, encodes drawn signatures as PNG data URL, and supports clear/collapse', () => {
    assert.equal(encodeWaiverSignatureCanvas(null), null);
    assert.equal(encodeWaiverSignatureCanvas({ width: 0, height: 0 }), null);

    // Blank transparent canvas -> null
    const blankTransparent = makeCanvasFromRgba(makeRgba(16, 16, () => [0, 0, 0, 0]));
    assert.equal(encodeWaiverSignatureCanvas(blankTransparent), null);

    // Blank opaque white canvas -> null
    const blankWhite = makeCanvasFromRgba(makeRgba(16, 16, () => [255, 255, 255, 255]));
    assert.equal(encodeWaiverSignatureCanvas(blankWhite), null);

    // Signed transparent canvas -> PNG data URL, optionally clears
    const signedTransparent = makeCanvasFromRgba(makeRgba(16, 16, (x, y) => (
        x === y ? [20, 20, 20, 255] : [0, 0, 0, 0]
    )));
    const encoded1 = encodeWaiverSignatureCanvas(signedTransparent, { clear: true });
    assert.ok(encoded1);
    assert.equal(encoded1.contentType, 'image/png');
    assert.match(encoded1.data, /^data:image\/png;base64,/);
    assert.equal(signedTransparent.cleared, true);
    assert.equal(signedTransparent.width, 16, 'clear should not collapse dimensions');

    // Signed opaque canvas with collapse: true -> encodes and collapses to 0x0
    const signedOpaque = makeCanvasFromRgba(makeRgba(16, 16, (x, y) => (
        y === 8 && x >= 3 && x <= 12 ? [15, 23, 42, 255] : [255, 255, 255, 255]
    )));
    const encoded2 = encodeWaiverSignatureCanvas(signedOpaque, { collapse: true });
    assert.ok(encoded2);
    assert.equal(encoded2.contentType, 'image/png');
    assert.equal(signedOpaque.width, 0);
    assert.equal(signedOpaque.height, 0);
});

// ---------------------------------------------------------------------------
// M280v2 FLATBED detectedSide & portraitQuality
// ---------------------------------------------------------------------------

function withMockCanvasEnv(fn) {
    const prevDocument = globalThis.document;
    const prevImageData = globalThis.ImageData;
    const createdCanvases = [];

    class MockImageData {
        constructor(data, width, height) {
            this.data = data;
            this.width = width;
            this.height = height;
        }
    }

    const createMockCanvas = () => {
        const canvas = {
            width: 0,
            height: 0,
            _pixels: null,
            getContext() {
                return {
                    fillStyle: '',
                    imageSmoothingEnabled: true,
                    imageSmoothingQuality: 'high',
                    fillRect: () => {},
                    save: () => {},
                    restore: () => {},
                    translate: () => {},
                    rotate: () => {},
                    createImageData: (w, h) => new MockImageData(new Uint8ClampedArray(w * h * 4), w, h),
                    putImageData: (imgData) => {
                        canvas._pixels = new Uint8ClampedArray(imgData.data);
                    },
                    getImageData: (sx, sy, cw, ch) => {
                        const out = new Uint8ClampedArray(cw * ch * 4);
                        if (canvas._pixels && canvas.width > 0) {
                            for (let y = 0; y < ch; y += 1) {
                                for (let x = 0; x < cw; x += 1) {
                                    const srcOff = ((sy + y) * canvas.width + (sx + x)) * 4;
                                    const dstOff = (y * cw + x) * 4;
                                    out[dstOff] = canvas._pixels[srcOff] || 0;
                                    out[dstOff + 1] = canvas._pixels[srcOff + 1] || 0;
                                    out[dstOff + 2] = canvas._pixels[srcOff + 2] || 0;
                                    out[dstOff + 3] = 255;
                                }
                            }
                        }
                        return new MockImageData(out, cw, ch);
                    },
                    drawImage: (src) => {
                        if (src && src._pixels) {
                            canvas._pixels = new Uint8ClampedArray(src._pixels);
                        }
                    },
                };
            },
        };
        createdCanvases.push(canvas);
        return canvas;
    };

    globalThis.ImageData = MockImageData;
    globalThis.document = { createElement: () => createMockCanvas() };

    return Promise.resolve()
        .then(() => fn({ createdCanvases }))
        .finally(() => {
            if (prevDocument === undefined) delete globalThis.document;
            else globalThis.document = prevDocument;
            if (prevImageData === undefined) delete globalThis.ImageData;
            else globalThis.ImageData = prevImageData;
        });
}

test('decodeM280FlatbedFrame reports detectedSide (back, passport, front, unknown) and computes portraitQuality before disposing canvases', async () => {
    // No document -> unknown
    const noCanvas = await decodeM280FlatbedFrame({ rgba: new Uint8ClampedArray(16), width: 2, height: 2 });
    assert.equal(noCanvas.ok, false);
    assert.equal(noCanvas.detectedSide, 'unknown');

    await withMockCanvasEnv(async ({ createdCanvases }) => {
        const makeCrispFrame = () => {
            const img = makeRgba(64, 48, (x, y) => ((x + y) % 4 < 2 ? [175, 150, 130] : [55, 50, 65]));
            return {
                rgba: img.data,
                width: 64,
                height: 48,
                info: { datumX: 0, datumY: 0, cropWidth: 64, cropHeight: 48, rgbFormat: 1, angleDeg: 0, dpi: 272 },
            };
        };

        // 1. PDF417 back barcode -> detectedSide: 'back'
        const aamvaSample = '@\n\x1e\rANSI 636014040002DL00410288ZC03290015DLDAQ1234567890\nDCSSMITH\nDACDANIEL\nDBB08151985\nDBA08152029\nDAJNV\n';
        const backRes = await decodeM280FlatbedFrame(makeCrispFrame(), {
            decodePdf417FromCandidates: async () => ({ ok: true, value: aamvaSample }),
            parseAamva,
        });
        assert.equal(backRes.ok, true);
        assert.equal(backRes.mode, 'barcode');
        assert.equal(backRes.detectedSide, 'back');
        assert.equal(backRes.fields.last_name, 'Smith');

        // 2. Passport MRZ through real readLicenceFace -> detectedSide: 'passport' + portraitQuality
        resetFaceReaderForTests();
        const mrzText = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10';
        try {
            registerFaceReader(async () => ({ text: mrzText, confidence: 95 }));
            const passportRes = await decodeM280FlatbedFrame(makeCrispFrame(), {
                readLicenceFace,
                hasFaceReader,
            });
            assert.equal(passportRes.ok, true);
            assert.equal(passportRes.detectedSide, 'passport');
            assert.equal(passportRes.fields.id_type, 'passport');
            assert.equal(passportRes.fields.id_number, 'L898902C3');
            assert.equal(passportRes.meta.source, 'mrz');
            assert.equal(passportRes.meta.format, 'TD3');
            assert.equal(passportRes.meta.checkDigitsValid, true);
            assert.deepEqual(passportRes.portraitQuality, { ok: true, reason: null, message: '' });
        } finally {
            resetFaceReaderForTests();
        }

        // 3. US Card-Face OCR with dark portrait -> detectedSide: 'front' + portraitQuality.reason === 'dark'
        const darkFrame = {
            rgba: new Uint8ClampedArray(64 * 48 * 4).fill(8),
            width: 64,
            height: 48,
            info: { datumX: 0, datumY: 0, cropWidth: 64, cropHeight: 48, rgbFormat: 1, angleDeg: 0, dpi: 272 },
        };
        const frontRes = await decodeM280FlatbedFrame(darkFrame, {
            readLicenceFace: async () => ({
                ok: true,
                confidence: 88,
                meta: { source: 'face', state: 'NV' },
                fields: { first_name: 'Daniel', last_name: 'Smith', date_of_birth: '1985-08-15', id_number: '1234567890' },
            }),
            hasFaceReader: () => true,
        });
        assert.equal(frontRes.ok, true);
        assert.equal(frontRes.detectedSide, 'front');
        assert.equal(frontRes.portraitQuality.ok, false);
        assert.equal(frontRes.portraitQuality.reason, 'dark');

        // 4. Unrecognized scan -> detectedSide: 'unknown'
        const unknownRes = await decodeM280FlatbedFrame(makeCrispFrame(), {
            readLicenceFace: async () => ({ ok: false, fields: {}, meta: { source: 'face' }, confidence: 0 }),
            hasFaceReader: () => true,
        });
        assert.equal(unknownRes.ok, false);
        assert.equal(unknownRes.detectedSide, 'unknown');

        // Every created canvas disposed to 0x0 in finally
        for (const c of createdCanvases) {
            assert.equal(c.width, 0);
            assert.equal(c.height, 0);
        }
    });
});

// ---------------------------------------------------------------------------
// IdCaptureModal PASSPORT MRZ, PORTRAIT QUALITY, AND FRONT FIELDS
// ---------------------------------------------------------------------------

test('IdCaptureModal supports idType="passport", immediate MRZ completion, portraitQuality, and frontFields with RAM wipe invariants', () => {
    assert.match(captureSrc, /idType = 'drivers_license',/);
    assert.match(captureSrc, /import \{ parseMrz \} from '\.\.\/\.\.\/\.\.\/lib\/idscan\/mrz\.mjs';/);
    assert.match(captureSrc, /assessPortraitImageQuality/);
    assert.match(captureSrc, /const isPassportMode = idType === 'passport';/);
    assert.match(captureSrc, /if \(isPassportMode \|\| mrzMatched\)/);
    assert.match(captureSrc, /frontFields:\s*fields/);
    assert.match(captureSrc, /portraitQuality/);

    const frontOnlyIdx = captureSrc.indexOf('const completeFrontOnly = useCallback');
    assert.ok(frontOnlyIdx > -1);
    const frontOnlyBody = captureSrc.slice(frontOnlyIdx, frontOnlyIdx + 900);
    assert.ok(
        frontOnlyBody.indexOf('destroyImages()') > -1 && frontOnlyBody.indexOf('destroyImages()') < frontOnlyBody.indexOf('onComplete(payload)'),
        'completeFrontOnly must wipe pixel buffers before calling onComplete(payload)',
    );
});

// ---------------------------------------------------------------------------
// MemberDetailPanel PIN-GATED WATERMARKED VIEWER, FAIL-CLOSED RBAC, RE-SCAN CONFIRM & WAIVER
// ---------------------------------------------------------------------------

test('MemberDetailPanel fails closed on canViewIdImages, masks non-supervisor IDs, validates PIN authorize responses, and draws diagonal watermark', () => {
    const {
        ID_VIEW_AUTO_HIDE_SECONDS,
        formatMemberIdSummary,
        classifyIdViewAuthorizeResponse,
        drawIdImageWatermark,
    } = loadMemberDetailHelpers();

    assert.equal(ID_VIEW_AUTO_HIDE_SECONDS, 60);

    // Non-supervisor (canViewIdImages = false) NEVER exposes raw id_number
    assert.equal(
        formatMemberIdSummary({ id_type: 'drivers_license', id_number: 'S530-1658-5227', id_number_masked: '****5227', id_state: 'IL' }, false),
        'drivers license - ****5227 (IL)',
    );
    assert.equal(
        formatMemberIdSummary({ id_type: 'drivers_license', id_number: 'S530-1658-5227', has_id_on_file: true, id_state: 'IL' }, false),
        'drivers license (IL) - ID On File',
    );
    assert.equal(
        formatMemberIdSummary({ id_type: 'passport', has_id_on_file: true }, false),
        'passport - ID On File',
    );
    assert.equal(formatMemberIdSummary({}, false), 'No ID On File');

    // Supervisor/Owner (canViewIdImages = true) sees raw id_number when present
    assert.equal(
        formatMemberIdSummary({ id_type: 'drivers_license', id_number: 'S530-1658-5227', id_state: 'IL' }, true),
        'drivers license - S530-1658-5227 (IL)',
    );

    // authorize_view response classification
    const okAuth = classifyIdViewAuthorizeResponse(200, {
        success: true,
        data: { view_token: 'tok_abc123', verifier_name: 'Dan Owner', expires_in_seconds: 120 },
    }, 'Fallback Staff');
    assert.equal(okAuth.ok, true);
    assert.equal(okAuth.viewToken, 'tok_abc123');
    assert.equal(okAuth.verifierName, 'Dan Owner');
    assert.equal(okAuth.ttlSeconds, 60, 'auto-hide countdown must cap at 60 seconds');

    const fallbackAuth = classifyIdViewAuthorizeResponse(200, {
        success: true,
        data: { view_token: 'tok_xyz' },
    }, 'Jane Supervisor');
    assert.equal(fallbackAuth.ok, true);
    assert.equal(fallbackAuth.verifierName, 'Jane Supervisor');
    assert.equal(fallbackAuth.ttlSeconds, 60);

    const badPin = classifyIdViewAuthorizeResponse(403, { success: false, error: 'Invalid Supervisor PIN' });
    assert.equal(badPin.ok, false);
    assert.equal(badPin.preservePin, false);
    assert.equal(badPin.error, 'Invalid Supervisor PIN');

    const missingToken = classifyIdViewAuthorizeResponse(200, { success: true, data: {} });
    assert.equal(missingToken.ok, false);

    const serverErr = classifyIdViewAuthorizeResponse(503, null);
    assert.equal(serverErr.ok, false);
    assert.equal(serverErr.preservePin, true);

    const rateLim = classifyIdViewAuthorizeResponse(429, { success: false, error: 'Too Many Attempts' });
    assert.equal(rateLim.ok, false);
    assert.equal(rateLim.preservePin, true);

    // Diagonal semi-transparent canvas watermark drawing
    const calls = [];
    const mockCtx = {
        fillStyle: '',
        font: '',
        textAlign: '',
        textBaseline: '',
        save: () => calls.push('save'),
        restore: () => calls.push('restore'),
        translate: (x, y) => calls.push(['translate', x, y]),
        rotate: (rad) => calls.push(['rotate', rad]),
        fillText: (text, x, y) => calls.push(['fillText', text, x, y]),
    };
    const wmText = drawIdImageWatermark(mockCtx, 800, 500, 'Dan Owner', new Date('2026-12-13T18:30:00Z'));
    assert.match(wmText, /^Viewed By Dan Owner \u2022 /);
    assert.equal(calls[0], 'save');
    assert.equal(calls[calls.length - 1], 'restore');
    assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'rotate' && c[1] < 0), 'watermark must rotate diagonally');
    assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'fillText' && c[1] === wmText));
});

test('MemberDetailPanel enforces fail-closed View ID gating, PIN authorize_view, X-Id-View-Token, 60s timer, visibilitychange/blur wipe, re-scan confirm, and waiver badge', () => {
    // 1. Fail-closed props
    assert.match(panelSrc, /canViewIdImages = false,/);
    assert.match(panelSrc, /canCaptureIdImages = true,/);
    assert.match(panelSrc, /viewerName = '',/);

    // 2. Non-supervisor hides View ID button & shows Owner & Supervisor Access Only notice
    assert.match(panelSrc, /\{hasClubIdImages && canViewIdImages && \(/);
    assert.match(panelSrc, /Stored Privately \(Owner &amp; Supervisor Access Only\)/);

    // 3. Inline Owner/Supervisor PIN prompt -> POST authorize_view -> volatile ref only (never storage)
    assert.match(panelSrc, /Enter Owner \/ Supervisor PIN To View ID/);
    assert.match(panelSrc, /body:\s*JSON\.stringify\(\{\s*action:\s*'authorize_view',\s*pin:\s*idViewPin\s*\}\)/);
    assert.match(panelSrc, /const idViewTokenRef = useRef\(null\);/);
    assert.doesNotMatch(panelSrc, /(?:localStorage|sessionStorage)[^\n]*(?:view_token|idViewToken|idViewPin)/);

    // 4. Streaming GET passes X-Id-View-Token header and draws watermark immediately after drawImage(bitmap)
    assert.match(panelSrc, /'X-Id-View-Token':\s*viewToken/);
    assert.match(panelSrc, /ctx\.drawImage\(bitmap, 0, 0\);\s*drawIdImageWatermark\(ctx, canvas\.width, canvas\.height, activeVerifier\);/);

    // 5. 60-second auto-hide countdown + visibilitychange (document.hidden) + window.blur instant wipe
    assert.match(panelSrc, /Auto-Hiding In \{idViewSecondsLeft\}s/);
    assert.match(panelSrc, /document\.addEventListener\('visibilitychange', handleVisibilityChange\)/);
    assert.match(panelSrc, /if \(typeof document !== 'undefined' && document\.hidden\)\s*\{\s*clearIdImageViewer\(\);/);
    assert.match(panelSrc, /window\.addEventListener\('blur', handleWindowBlur\)/);
    assert.match(panelSrc, /const handleWindowBlur = \(\) => \{\s*clearIdImageViewer\(\);/);

    // 6. Safe Re-Scan confirmation before launching IdCaptureModal when stored ID images exist (including cashier boolean flags)
    assert.match(panelSrc, /Replace Existing Stored ID Images\?/);
    assert.match(panelSrc, /Confirm Replace/);
    assert.match(panelSrc, /if \(activeHasFront \|\| activeHasBack \|\| activeCapturedAt\)\s*\{\s*setShowRescanConfirm\(true\);/);
    assert.match(panelSrc, /!sanitizeOptionalText\(current\.id_number\)\s*&&\s*!sanitizeOptionalText\(current\.id_number_masked\)\s*&&\s*!current\.has_id_on_file/);
    assert.match(panelSrc, /merged\.has_id_front = Boolean\(metaSource\.has_front\);/);
    assert.match(panelSrc, /const deadlineMs = Date\.now\(\) \+ initialSeconds \* 1000;/);
    assert.match(panelSrc, /<option value="id_card">Passport Card \/ Travel ID<\/option>/);

    // 7. Waiver status badge when waiver_signed_at is present
    assert.match(panelSrc, /activeMember\.waiver_signed_at && \(/);
    assert.match(panelSrc, /Club Rules &amp; Waiver Signed/);

    // 8. Repo hygiene invariants
    assert.doesNotMatch(panelSrc, /[\u2014\u2013]/, 'MemberDetailPanel must have zero em/en dashes');
    assert.doesNotMatch(panelSrc, /\p{Extended_Pictographic}/u, 'MemberDetailPanel must have zero emoji');
    assert.doesNotMatch(panelSrc, /\b\w+\.data\?\.\w+|\b\w+\.data\.[a-zA-Z_]/, 'MemberDetailPanel must never read raw .data.<field>');
});
