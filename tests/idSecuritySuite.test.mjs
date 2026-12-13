import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
    assessPortraitImageQuality,
    encodeWaiverSignatureCanvas,
    locatePortraitFaceBox,
    autoLevelPortraitRgba,
    encodeIdPortraitPhoto,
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
            shouldUpdateMemberIdExpiry,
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
    assert.doesNotMatch(glareRes.message, /[\u2014\u2013]/, 'quality warnings must use ASCII hyphen, not em-dash');

    // Also glare when flash washes out center-50% box even if meanLuma <= 235
    const halfGlare = makeRgba(32, 32, (_x, y) => (y < 18 ? [250, 250, 250] : [90, 90, 90]));
    assert.equal(assessPortraitImageQuality(halfGlare).reason, 'glare');

    // Standard white studio background (~53% outer white border > old 45% threshold,
    // <= 65% new threshold, midtone/dark face+shoulders in center 50%) MUST PASS
    const studioWhitePortrait = makeRgba(64, 80, (x, y) => {
        const inSubject = x >= 12 && x < 52 && y >= 14 && y < 74;
        if (!inSubject) return [252, 252, 252];
        // Facial features with natural contrast inside center 50%
        if ((x + y) % 4 < 2) return [170, 140, 120];
        return [70, 58, 52];
    });
    assert.deepEqual(
        assessPortraitImageQuality(studioWhitePortrait),
        { ok: true, reason: null, message: '' },
        'white studio background portrait must not false-fail glare',
    );

    // >65% total white washout STILL fails glare even if center box has some midtones
    const washoutImg = makeRgba(64, 80, (x, y) => (
        x >= 20 && x < 44 && y >= 24 && y < 60 ? [120, 100, 90] : [252, 252, 252]
    ));
    assert.equal(assessPortraitImageQuality(washoutImg).reason, 'glare');

    // 2. Too dark / blank black
    const darkImg = makeRgba(32, 32, () => [8, 10, 12]);
    const darkRes = assessPortraitImageQuality(darkImg);
    assert.equal(darkRes.ok, false);
    assert.equal(darkRes.reason, 'dark');
    assert.match(darkRes.message, /Too Dark Or Blank/);
    assert.doesNotMatch(darkRes.message, /[\u2014\u2013]/);

    // 3. Blurry / low contrast (uniform mid-gray -> stdDev=0)
    const flatGray = makeRgba(32, 32, () => [128, 128, 128]);
    const flatRes = assessPortraitImageQuality(flatGray);
    assert.equal(flatRes.ok, false);
    assert.equal(flatRes.reason, 'blurry');
    assert.match(flatRes.message, /Blurry Or Low Contrast/);
    assert.doesNotMatch(flatRes.message, /[\u2014\u2013]/);

    // Smooth low-gradient ramp (stdDev > 12 but neighbor gradient < 3.5 -> blurry!)
    const softBlur = makeRgba(64, 32, (x) => {
        const v = 90 + Math.round((x / 63) * 80); // ~1.27 luma/px gradient
        return [v, v, v];
    });
    assert.equal(assessPortraitImageQuality(softBlur).reason, 'blurry');

    // Scale-invariance: sharp 540x750 high-res camera portrait passes identically to 64x80,
    // while blurry 540x750 ramp still fails 'blurry'.
    const sharpHighRes = makeRgba(540, 750, (x, y) => {
        const cellX = Math.floor((x * 16) / 540);
        const cellY = Math.floor((y * 20) / 750);
        return (cellX + cellY) % 2 === 0 ? [170, 145, 130] : [60, 55, 70];
    });
    assert.deepEqual(
        assessPortraitImageQuality(sharpHighRes),
        { ok: true, reason: null, message: '' },
        'sharp 540x750 camera portrait must pass scale-invariant quality check',
    );
    const blurryHighRes = makeRgba(540, 750, (x) => {
        const v = 90 + Math.round((x / 539) * 80);
        return [v, v, v];
    });
    assert.equal(assessPortraitImageQuality(blurryHighRes).reason, 'blurry');

    // Non-finite ratio options safely default to (0, 0, 1, 1)
    assert.deepEqual(
        assessPortraitImageQuality(studioWhitePortrait, { xRatio: NaN, yRatio: Infinity, wRatio: -Infinity, hRatio: 'bad' }),
        { ok: true, reason: null, message: '' },
    );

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

    // Accidental 1px tap dot and tiny 39px smudge MUST be rejected (< 40 inked pixels)
    const singleTap = makeCanvasFromRgba(makeRgba(64, 32, (x, y) => (
        x === 10 && y === 10 ? [20, 20, 20, 255] : [0, 0, 0, 0]
    )));
    assert.equal(encodeWaiverSignatureCanvas(singleTap), null);

    const tinySmudge = makeCanvasFromRgba(makeRgba(64, 32, (x, y) => (
        y === 10 && x < 39 ? [20, 20, 20, 255] : [0, 0, 0, 0]
    )));
    assert.equal(encodeWaiverSignatureCanvas(tinySmudge), null);

    // Signed transparent canvas (>= 40 inked pixels) -> PNG data URL, optionally clears
    const signedTransparent = makeCanvasFromRgba(makeRgba(64, 32, (x, y) => (
        y === 12 && x >= 5 && x < 50 ? [20, 20, 20, 255] : [0, 0, 0, 0]
    )));
    const encoded1 = encodeWaiverSignatureCanvas(signedTransparent, { clear: true });
    assert.ok(encoded1);
    assert.equal(encoded1.contentType, 'image/png');
    assert.match(encoded1.data, /^data:image\/png;base64,/);
    assert.equal(signedTransparent.cleared, true);
    assert.equal(signedTransparent.width, 64, 'clear should not collapse dimensions');

    // Signed opaque canvas (>= 40 inked pixels) with collapse: true -> encodes and collapses to 0x0
    const signedOpaque = makeCanvasFromRgba(makeRgba(64, 32, (x, y) => (
        y === 16 && x >= 4 && x < 52 ? [15, 23, 42, 255] : [255, 255, 255, 255]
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

test('decodeM280FlatbedFrame reports detectedSide (back, passport, front, unknown), handles TD1 back MRZ without portrait check, and zeroes rawFrame on early exit', async () => {
    // No document -> unknown AND rawFrame.rgba is zero-filled before returning
    const earlyRgba = new Uint8ClampedArray(16).fill(211);
    const noCanvas = await decodeM280FlatbedFrame({ rgba: earlyRgba, width: 2, height: 2 });
    assert.equal(noCanvas.ok, false);
    assert.equal(noCanvas.detectedSide, 'unknown');
    assert.equal(earlyRgba.every((b) => b === 0), true, 'rawFrame.rgba must be zeroed when no canvas is available');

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

        // 2b. TD1 Travel ID back MRZ -> mode: 'mrz', detectedSide: 'back', NO portraitQuality on back!
        const td1MrzText = 'I<UTOD231458907<<<<<<<<<<<<<<<\n7408122F1204159UTO<<<<<<<<<<<6\nERIKSSON<<ANNA<MARIA<<<<<<<<<<';
        resetFaceReaderForTests();
        try {
            registerFaceReader(async (_canvas, opts) => (opts?.mrz ? { text: td1MrzText, confidence: 92 } : { text: '', confidence: 0 }));
            const td1Res = await decodeM280FlatbedFrame(makeCrispFrame(), {
                readLicenceFace,
                hasFaceReader,
            });
            assert.equal(td1Res.ok, true);
            assert.equal(td1Res.mode, 'mrz');
            assert.equal(td1Res.detectedSide, 'back');
            assert.equal(td1Res.fields.id_type, 'id_card');
            assert.equal(td1Res.meta.format, 'TD1');
            assert.equal('portraitQuality' in td1Res, false, 'TD1 back MRZ must not run portrait quality on card back');
        } finally {
            resetFaceReaderForTests();
        }

        // 2c. pdfResult MRZ branch derives orientation from flatbed-180 and separates TD1 vs TD3
        const td1Pdf180 = await decodeM280FlatbedFrame(makeCrispFrame(), {
            decodePdf417FromCandidates: async () => ({ ok: true, label: 'flatbed-180', value: td1MrzText }),
            parseAamva,
        });
        assert.equal(td1Pdf180.ok, true);
        assert.equal(td1Pdf180.mode, 'mrz');
        assert.equal(td1Pdf180.detectedSide, 'back');
        assert.equal(td1Pdf180.orientation, 'rotated180');
        assert.equal('portraitQuality' in td1Pdf180, false);

        const td3Pdf180 = await decodeM280FlatbedFrame(makeCrispFrame(), {
            decodePdf417FromCandidates: async () => ({ ok: true, label: 'flatbed-180', value: mrzText }),
            parseAamva,
        });
        assert.equal(td3Pdf180.ok, true);
        assert.equal(td3Pdf180.mode, 'face');
        assert.equal(td3Pdf180.detectedSide, 'passport');
        assert.equal(td3Pdf180.orientation, 'rotated180');
        assert.deepEqual(td3Pdf180.portraitQuality, { ok: true, reason: null, message: '' });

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

test('IdCaptureModal enforces passport confirm/retake, TD1 back-on-front guard, back MRZ OCR, full close reset, pixel wipes, iOS recovery, timeout guard, and passport aspect', () => {
    assert.match(captureSrc, /idType = 'drivers_license',/);
    assert.match(captureSrc, /import \{ parseMrz \} from '\.\.\/\.\.\/\.\.\/lib\/idscan\/mrz\.mjs';/);
    assert.match(captureSrc, /assessPortraitImageQuality/);
    assert.match(captureSrc, /const isPassportMode = idType === 'passport';/);
    assert.match(captureSrc, /const PASSPORT_ASPECT = 1\.42;/);
    assert.match(captureSrc, /const maxGuideH = h \* 0\.86;/);

    // Front-only passport flow excludes TD1 and transitions to confirm (never silent auto-close)
    assert.match(captureSrc, /frontRead\.fields\?\.id_type === 'passport' && frontRead\.meta\?\.format !== 'TD1'/);
    assert.match(captureSrc, /frontRead\.meta\?\.format === 'TD1' \|\| frontRead\.fields\?\.id_type === 'id_card'/);
    assert.match(captureSrc, /Passport MRZ Not Read/);
    assert.match(captureSrc, /Back Of Travel ID Scanned First/);
    assert.doesNotMatch(captureSrc, /completeFrontOnlyRef\.current\?\.\(/, 'passport flow must show confirm/retake instead of silently auto-closing');

    // Back-side TD1 MRZ OCR runs before front-face fallback & id_card copy mentions back MRZ
    assert.match(captureSrc, /readLicenceFace\(canvas, \{ mrz: true \}\)/);
    assert.match(captureSrc, /Position The Back MRZ Or Barcode Inside The Frame/);

    // Full state reset on !isOpen, iOS visibility track recovery, timedOut + frontReadAttemptedRef guards, rotated preview
    assert.match(captureSrc, /if \(!isOpen\) \{[\s\S]*frontReadAttemptedRef\.current = false;[\s\S]*setPhase\('camera'\);[\s\S]*setSide\('front'\);[\s\S]*setParsed\(null\);[\s\S]*setDecodeState\(null\);[\s\S]*setBusy\(false\);[\s\S]*setCameraError\(null\);/);
    assert.match(captureSrc, /tracks\.every\(\(t\) => t\.readyState === 'live'\)/);
    assert.match(captureSrc, /let timedOut = false;/);
    assert.match(captureSrc, /const frontReadAttemptedRef = useRef\(false\);/);
    assert.match(captureSrc, /side === 'front' && frontOrientationRef\.current === 'rotated180'/);
    assert.doesNotMatch(captureSrc, /new ImageData\(\s*new Uint8ClampedArray\(/, 'every temporary Uint8ClampedArray copy must be held and wiped in finally');

    // finish handles front-only passport and wipes buffers before onComplete(payload)
    const finishIdx = captureSrc.indexOf('const finish = useCallback');
    assert.ok(finishIdx > -1);
    const finishBody = captureSrc.slice(finishIdx, finishIdx + 900);
    assert.ok(
        finishBody.indexOf('destroyImages()') > -1 && finishBody.indexOf('destroyImages()') < finishBody.indexOf('onComplete(payload)'),
        'finish must wipe pixel buffers before calling onComplete(payload)',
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

    // Diagonal high-contrast tiled canvas watermark drawing (uncapped proportional fontSize, stroke + fill, X & Y tiling)
    const calls = [];
    const mockCtx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 0,
        lineJoin: '',
        font: '',
        textAlign: '',
        textBaseline: '',
        save: () => calls.push('save'),
        restore: () => calls.push('restore'),
        translate: (x, y) => calls.push(['translate', x, y]),
        rotate: (rad) => calls.push(['rotate', rad]),
        measureText: (text) => ({ width: text.length * 18 }),
        strokeText: (text, x, y) => calls.push(['strokeText', text, x, y]),
        fillText: (text, x, y) => calls.push(['fillText', text, x, y]),
    };
    const wmText = drawIdImageWatermark(mockCtx, 1400, 900, 'Dan Owner', new Date('2026-12-13T18:30:00Z'));
    assert.match(wmText, /^Viewed By Dan Owner \u2022 /);
    assert.equal(calls[0], 'save');
    assert.equal(calls[calls.length - 1], 'restore');
    assert.equal(mockCtx.font, `600 ${Math.round(900 * 0.045)}px sans-serif`, 'fontSize must scale proportionally without 28px cap');
    assert.equal(mockCtx.strokeStyle, 'rgba(0, 0, 0, 0.45)');
    assert.equal(mockCtx.fillStyle, 'rgba(255, 255, 255, 0.52)');
    assert.ok(calls.some((c) => Array.isArray(c) && c[0] === 'rotate' && c[1] < 0), 'watermark must rotate diagonally');
    const strokeCalls = calls.filter((c) => Array.isArray(c) && c[0] === 'strokeText' && c[1] === wmText);
    const fillCalls = calls.filter((c) => Array.isArray(c) && c[0] === 'fillText' && c[1] === wmText);
    assert.ok(strokeCalls.length >= 4, 'watermark must tile strokeText across both X and Y');
    assert.ok(fillCalls.length >= 4, 'watermark must tile fillText across both X and Y');
    assert.ok(new Set(fillCalls.map((c) => c[2])).size >= 2, 'watermark must tile across multiple X positions');
    assert.ok(new Set(fillCalls.map((c) => c[3])).size >= 2, 'watermark must tile across multiple Y positions');

    // Frontend H1 + Review M1: shouldUpdateMemberIdExpiry uses local calendar date, fills missing expiry,
    // and upgrades expired or pre-expiry renewed IDs to later valid expiry dates (never downgrades).
    const { shouldUpdateMemberIdExpiry } = loadMemberDetailHelpers();
    const refNow = new Date(2026, 11, 13, 23, 30, 0); // local 2026-12-13 23:30 (prevents UTC evening off-by-one)
    assert.equal(shouldUpdateMemberIdExpiry(null, '2030-05-01', refNow), '2030-05-01');
    assert.equal(shouldUpdateMemberIdExpiry('', '2026-12-13', refNow), '2026-12-13', 'ID expiring today in local time stays valid');
    assert.equal(shouldUpdateMemberIdExpiry(null, '2025-01-01', refNow), null, 'expired scanned ID must not overwrite missing expiry');
    assert.equal(shouldUpdateMemberIdExpiry('2025-01-01', '2031-08-15', refNow), '2031-08-15', 'renewed future expiry replaces expired expiry');
    assert.equal(shouldUpdateMemberIdExpiry('2029-01-01', '2031-08-15', refNow), '2031-08-15', 'pre-expiry renewal upgrades to later expiry');
    assert.equal(shouldUpdateMemberIdExpiry('2029-01-01', '2028-01-01', refNow), null, 'earlier expiry must not downgrade existing valid expiry');
    assert.equal(shouldUpdateMemberIdExpiry('2029-01-01', '2029-01-01', refNow), null, 'identical expiry requires no update');
    assert.equal(shouldUpdateMemberIdExpiry('2025-01-01', '2026-01-01', refNow), null, 'expired scan must not replace expired expiry');
    assert.match(panelSrc, /activeMember\.id_number_masked === undefined && Boolean\(activeMember\.has_id_on_file\)/, 'Review M2: cashier edit only locks ID Number when masked value exists or legacy unhydrated');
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

    // 4. Streaming GET passes X-Id-View-Token header, scales small bitmaps by DPR, fills solid white on waiver, and draws watermark
    assert.match(panelSrc, /'X-Id-View-Token':\s*viewToken/);
    assert.match(panelSrc, /if \(side === 'waiver'\) \{\s*ctx\.fillStyle = '#FFFFFF';\s*ctx\.fillRect\(0, 0, canvas\.width, canvas\.height\);/);
    assert.match(panelSrc, /ctx\.drawImage\(bitmap, 0, 0\);[\s\S]{0,160}drawIdImageWatermark\(ctx, canvas\.width, canvas\.height, activeVerifier\);/);
    assert.match(panelSrc, /const scaleFactor = Math\.min\(bitmap\.width, bitmap\.height\) < 600 \? dpr : 1;/);

    // 5. 60-second auto-hide countdown + visibilitychange (document.hidden) + window.blur instant wipe
    assert.match(panelSrc, /Auto-Hiding In \{idViewSecondsLeft\}s/);
    assert.match(panelSrc, /document\.addEventListener\('visibilitychange', handleVisibilityChange\)/);
    assert.match(panelSrc, /if \(typeof document !== 'undefined' && document\.hidden\)\s*\{\s*clearIdImageViewer\(\);/);
    assert.match(panelSrc, /window\.addEventListener\('blur', handleWindowBlur\)/);
    assert.match(panelSrc, /const handleWindowBlur = \(\) => \{\s*clearIdImageViewer\(\);/);

    // 6. Safe Re-Scan confirmation, C2 cashier id_number protection, C4 waiver canvas, C5 monotonic guards, H4 layout/no-double-fetch, M4/H1 backfill, M5 ICAO country option
    assert.match(panelSrc, /Replace Existing Stored ID Images\?/);
    assert.match(panelSrc, /Confirm Replace/);
    assert.match(panelSrc, /if \(activeHasFront \|\| activeHasBack \|\| activeCapturedAt\)\s*\{\s*setShowRescanConfirm\(true\);/);
    assert.match(panelSrc, /if \(idNumberValue !== null \|\| \(canViewIdImages && activeMember\.id_number !== undefined\)\)/);
    assert.match(panelSrc, /data-testid="member-detail-id-number-masked-readonly"/);
    assert.match(panelSrc, /\{activeMember\.id_number_masked \|\| 'On File'\} \(Supervisor Only\)/);
    assert.match(panelSrc, /const waiverIdCanvasRef = useRef\(null\);/);
    assert.match(panelSrc, /if \(avail\.hasWaiver\) sidesToFetch\.push\('waiver'\);/);
    assert.match(panelSrc, /data-testid="member-detail-waiver-canvas"/);
    assert.match(panelSrc, /collapseCanvas\(waiverIdCanvasRef\.current\)/);
    assert.match(panelSrc, /const idUploadReqIdRef = useRef\(0\);/);
    assert.match(panelSrc, /const idViewReqIdRef = useRef\(0\);/);
    assert.match(panelSrc, /const pinSaveReqIdRef = useRef\(0\);/);
    assert.match(panelSrc, /const idCapturePrepReqIdRef = useRef\(0\);/);
    assert.match(panelSrc, /max-h-\[42vh\] w-auto max-w-full mx-auto block rounded/);
    assert.match(panelSrc, /const idImageAvailabilityRef = useRef\(/);
    assert.match(panelSrc, /const handleOpenIdCapture = useCallback\(\(\) => \{\s*clearIdImageViewer\(\);/);
    assert.match(panelSrc, /const hasMaskedField = current\.id_number_masked !== undefined;/);
    assert.match(panelSrc, /editForm\.id_state && !US_STATES\.includes\(editForm\.id_state\)/);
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

// ---------------------------------------------------------------------------
// SMART FACE-CENTERING PORTRAIT CROP & BOUNDED LIGHTING AUTO-LEVEL (ITEM #8)
// ---------------------------------------------------------------------------

test('locatePortraitFaceBox centers on off-center skin faces, monochrome portraits, precomputed faceBox, and falls back cleanly', () => {
    const BASELINE = { xRatio: 0.03, yRatio: 0.16, wRatio: 0.30, hRatio: 0.66 };

    // 1. Invalid / empty / uniform inputs fall back cleanly to exact baseline
    assert.deepEqual(locatePortraitFaceBox(null), BASELINE);
    assert.deepEqual(locatePortraitFaceBox({ width: 8, height: 8 }), BASELINE);
    assert.deepEqual(locatePortraitFaceBox({ width: 892, height: 564 }), BASELINE);
    const blankCard = makeRgba(200, 128, () => [235, 238, 242]);
    assert.deepEqual(locatePortraitFaceBox({ rgba: blankCard.data, width: 200, height: 128 }), BASELINE);

    // 2. Off-center skin-tone face in an 892x564 US DL (face centered at x=250, y=300, 70x90)
    //    Static baseline crop (x: 27..294) would put x=250 near the far right edge!
    const cardW = 400;
    const cardH = 252;
    const faceCx = 112; // xRatio = 0.28 (shifted right inside 0.01..0.43 ROI)
    const faceCy = 136; // yRatio = 0.54 (shifted down inside 0.10..0.90 ROI)
    const skinCard = makeRgba(cardW, cardH, (x, y) => {
        const dx = (x - faceCx) / 18;
        const dy = (y - faceCy) / 24;
        if (dx * dx + dy * dy <= 1) return [208, 152, 122]; // YCbCr skin tone (Cb~104, Cr~157)
        return [215, 224, 238]; // light blue-gray ID background
    });
    const skinBox = locatePortraitFaceBox({ rgba: skinCard.data, width: cardW, height: cardH }, { idType: 'drivers_license' });
    const cropCenterX = (skinBox.xRatio + skinBox.wRatio / 2) * cardW;
    const cropPixelW = skinBox.wRatio * cardW;
    const cropPixelH = skinBox.hRatio * cardH;
    const aspect = cropPixelW / cropPixelH;
    assert.ok(Math.abs(cropCenterX - faceCx) <= 8, `crop must center horizontally on face (expected ~${faceCx}, got ${cropCenterX.toFixed(1)})`);
    assert.ok(skinBox.yRatio * cardH < faceCy - 24, 'crop must leave headroom above forehead');
    assert.ok((skinBox.yRatio + skinBox.hRatio) * cardH > faceCy + 24, 'crop must include shoulders below chin');
    assert.ok(aspect >= 0.65 && aspect <= 0.85, `expected ~3:4 portrait aspect, got ${aspect.toFixed(2)}`);
    assert.ok(skinBox.xRatio >= 0 && skinBox.yRatio >= 0 && skinBox.xRatio + skinBox.wRatio <= 1 && skinBox.yRatio + skinBox.hRatio <= 1);
    // Caller buffer must stay untouched
    assert.equal(skinCard.data[0], 215);

    // 3. Grayscale / monochrome laser-engraved ID portrait (Cb=128, Cr=128 -> contrast fallback)
    const monoCx = 96;
    const monoCy = 120;
    const monoCard = makeRgba(cardW, cardH, (x, y) => {
        const inSubject = x >= monoCx - 22 && x <= monoCx + 22 && y >= monoCy - 36 && y <= monoCy + 42;
        return inSubject ? [80, 80, 80] : [235, 235, 235];
    });
    const monoBox = locatePortraitFaceBox({ rgba: monoCard.data, width: cardW, height: cardH }, { idType: 'military_id' });
    const monoCenterX = (monoBox.xRatio + monoBox.wRatio / 2) * cardW;
    assert.ok(Math.abs(monoCenterX - monoCx) <= 8, `monochrome portrait must center on subject (expected ~${monoCx}, got ${monoCenterX.toFixed(1)})`);
    assert.notDeepEqual(monoBox, BASELINE);

    // 4. Precomputed FaceDetector faceBox (both pixel rect and normalized ratio rect) clamped to card bounds
    const pixelFb = locatePortraitFaceBox(
        { width: 892, height: 564 },
        { faceBox: { x: 140, y: 150, width: 90, height: 110 } },
    );
    const fbCenterX = (pixelFb.xRatio + pixelFb.wRatio / 2) * 892;
    assert.ok(Math.abs(fbCenterX - 185) <= 2, `pixel faceBox must center at x=185, got ${fbCenterX.toFixed(1)}`);
    assert.ok(pixelFb.yRatio * 564 < 150 && (pixelFb.yRatio + pixelFb.hRatio) * 564 > 260);

    // Near top-left corner edge -> clamped cleanly inside [0, 1]
    const edgeFb = locatePortraitFaceBox(
        { width: 892, height: 564 },
        { faceBox: { x: 2, y: 2, width: 80, height: 100 } },
    );
    assert.ok(edgeFb.xRatio >= 0 && edgeFb.yRatio >= 0);
    assert.ok(edgeFb.xRatio + edgeFb.wRatio <= 1 && edgeFb.yRatio + edgeFb.hRatio <= 1);

    // Normalized faceBox + passport preset
    const normFb = locatePortraitFaceBox(
        { width: 800, height: 560 },
        { idType: 'passport', faceBox: { xRatio: 0.12, yRatio: 0.25, wRatio: 0.14, hRatio: 0.24 } },
    );
    assert.ok(normFb.xRatio >= 0 && normFb.xRatio + normFb.wRatio <= 1);

    // 5. Canvas input reads via getImageData and wipes owned ImageData.data in finally
    let leakedImgData = null;
    const canvasInput = {
        width: cardW,
        height: cardH,
        getContext: () => ({
            getImageData: (sx, sy, cw, ch) => {
                const buf = new Uint8ClampedArray(cw * ch * 4);
                for (let y = 0; y < ch; y += 1) {
                    for (let x = 0; x < cw; x += 1) {
                        const s = ((sy + y) * cardW + (sx + x)) * 4;
                        const d = (y * cw + x) * 4;
                        buf[d] = skinCard.data[s];
                        buf[d + 1] = skinCard.data[s + 1];
                        buf[d + 2] = skinCard.data[s + 2];
                        buf[d + 3] = 255;
                    }
                }
                leakedImgData = buf;
                return { data: buf, width: cw, height: ch };
            },
        }),
    };
    const canvasBox = locatePortraitFaceBox(canvasInput);
    assert.ok(Math.abs((canvasBox.xRatio + canvasBox.wRatio / 2) * cardW - faceCx) <= 8);
    assert.ok(leakedImgData && leakedImgData.every((b) => b === 0), 'owned canvas pixel buffer must be zeroed in finally');
});

test('autoLevelPortraitRgba skips well-exposed/uniform portraits, lifts dim/low-contrast images with bounded gain/gamma, and preserves highlight rolloff', () => {
    const meanLumaOf = (rgba, w, h) => {
        let sum = 0;
        for (let i = 0; i < w * h; i += 1) {
            const off = i * 4;
            sum += 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
        }
        return sum / (w * h);
    };

    // Invalid inputs -> null
    assert.equal(autoLevelPortraitRgba(null, 32, 32), null);
    assert.equal(autoLevelPortraitRgba(new Uint8ClampedArray(16), 32, 32), null);

    // 1. Uniform / blank frame -> untouched copy
    const flat = makeRgba(32, 32, () => [90, 90, 90]);
    const flatOut = autoLevelPortraitRgba(flat.data, 32, 32);
    assert.deepEqual(Array.from(flatOut), Array.from(flat.data));

    // 2. Well-exposed portrait (span >= 210, meanLuma ~135) -> exact no-op
    const wellExposed = makeRgba(40, 40, (x, y) => {
        // Even horizontal ramp 8..247: p2=8, p98=247 -> span 239, mean ~128.
        // (A diagonal x+y ramp is triangular, so its 2-98% span is only ~190.)
        const v = Math.round(8 + (x / 39) * 239);
        return [v, v, v];
    });
    const wellOut = autoLevelPortraitRgba(wellExposed.data, 40, 40);
    assert.deepEqual(Array.from(wellOut), Array.from(wellExposed.data), 'well-exposed portrait must remain unchanged');

    // 3. Dim / underexposed portrait (meanLuma ~60, span ~70) -> lifted cleanly & input untouched
    const dim = makeRgba(40, 40, (x, y) => {
        const base = 30 + Math.round(((x + y) / 78) * 60);
        return [base + 14, base + 2, Math.max(0, base - 8)];
    });
    const dimBefore = meanLumaOf(dim.data, 40, 40);
    const dimCopy = new Uint8ClampedArray(dim.data);
    const dimOut = autoLevelPortraitRgba(dim.data, 40, 40);
    const dimAfter = meanLumaOf(dimOut, 40, 40);
    assert.deepEqual(Array.from(dim.data), Array.from(dimCopy), 'autoLevelPortraitRgba must not mutate caller rgba');
    assert.ok(dimAfter > dimBefore + 25, `dim portrait must lift meaningfully (before=${dimBefore.toFixed(1)}, after=${dimAfter.toFixed(1)})`);
    assert.ok(dimAfter < 175, `bounded gain/gamma must prevent over-brightening (after=${dimAfter.toFixed(1)})`);

    // 4. Overexposed / bright portrait (meanLuma ~205) -> tamed modestly with soft highlight rolloff <= 254
    const bright = makeRgba(40, 40, (x, y) => {
        const v = 165 + Math.round(((x + y) / 78) * 85); // 165..250, mean ~207
        return [v, v, v];
    });
    const brightBefore = meanLumaOf(bright.data, 40, 40);
    const brightOut = autoLevelPortraitRgba(bright.data, 40, 40);
    const brightAfter = meanLumaOf(brightOut, 40, 40);
    assert.ok(brightAfter < brightBefore - 15, `overexposed portrait must tame down (before=${brightBefore.toFixed(1)}, after=${brightAfter.toFixed(1)})`);
    assert.ok(brightOut.every((v, idx) => (idx % 4 === 3 ? v === 255 : v <= 250)), 'highlight rolloff above 235 must prevent hard 255 clipping');

    // 5. Low-contrast neutral grayscale haze -> stretched with zero color cast (R === G === B)
    const hazy = makeRgba(40, 40, (x, y) => {
        const v = 90 + Math.round(((x + y) / 78) * 70); // span 70, mean 125
        return [v, v, v];
    });
    const hazyOut = autoLevelPortraitRgba(hazy.data, 40, 40);
    let minV = 255;
    let maxV = 0;
    for (let i = 0; i < 40 * 40; i += 1) {
        const off = i * 4;
        assert.equal(hazyOut[off], hazyOut[off + 1], 'grayscale leveling must not introduce R-G color cast');
        assert.equal(hazyOut[off], hazyOut[off + 2], 'grayscale leveling must not introduce R-B color cast');
        if (hazyOut[off] < minV) minV = hazyOut[off];
        if (hazyOut[off] > maxV) maxV = hazyOut[off];
    }
    const stretchedSpan = maxV - minV;
    assert.ok(stretchedSpan > 90 && stretchedSpan <= Math.ceil(70 * 1.65) + 4, `gain must be bounded <= 1.65 (span=${stretchedSpan})`);
});

test('encodeIdPortraitPhoto defaults to smartCenter + autoLevel, supports opt-out, and wipes all buffers on success or error', async () => {
    const prevDocument = globalThis.document;
    const prevImageData = globalThis.ImageData;
    const createdCanvases = [];
    const paintedBuffers = [];
    let failEncode = false;

    class MockImageData {
        constructor(data, width, height) {
            this.data = data;
            this.width = width;
            this.height = height;
        }
    }

    globalThis.ImageData = MockImageData;
    globalThis.document = {
        createElement: () => {
            const c = {
                width: 0,
                height: 0,
                drawCalls: [],
                _pixels: null,
                getContext: () => ({
                    imageSmoothingEnabled: true,
                    imageSmoothingQuality: 'high',
                    createImageData: (w, h) => new MockImageData(new Uint8ClampedArray(w * h * 4), w, h),
                    putImageData: (imgData) => {
                        paintedBuffers.push(imgData.data);
                        c._pixels = new Uint8ClampedArray(imgData.data);
                    },
                    getImageData: (_sx, _sy, cw, ch) => {
                        const out = new Uint8ClampedArray(cw * ch * 4);
                        for (let i = 0; i < cw * ch; i += 1) {
                            const v = 35 + (i % 50);
                            out[i * 4] = v;
                            out[i * 4 + 1] = v;
                            out[i * 4 + 2] = v;
                            out[i * 4 + 3] = 255;
                        }
                        paintedBuffers.push(out);
                        return new MockImageData(out, cw, ch);
                    },
                    drawImage: (...args) => { c.drawCalls.push(args); },
                }),
                toDataURL: () => {
                    if (failEncode) throw new Error('jpeg-encode-failed');
                    return 'data:image/jpeg;base64,/9j/SMARTPORTRAIT==';
                },
            };
            createdCanvases.push(c);
            return c;
        },
    };

    try {
        // Off-center face card (400x252, face centered at x=112)
        const card = makeRgba(400, 252, (x, y) => {
            const dx = (x - 112) / 18;
            const dy = (y - 136) / 24;
            return dx * dx + dy * dy <= 1 ? [208, 152, 122] : [220, 226, 238];
        });

        // Default: smartCenter=true, autoLevel=true -> crop shifts right of baseline 0.03*400=12
        const url1 = encodeIdPortraitPhoto(card, { idType: 'drivers_license' });
        assert.equal(url1, 'data:image/jpeg;base64,/9j/SMARTPORTRAIT==');
        const smartOutCanvas = createdCanvases[createdCanvases.length - 1];
        const [, smartSx] = smartOutCanvas.drawCalls[0];
        assert.ok(smartSx > 30, `smartCenter should shift sx right toward face (got ${smartSx})`);

        // Opt-out: smartCenter=false, autoLevel=false -> uses baseline sx=round(400*0.03)=12
        createdCanvases.length = 0;
        const url2 = encodeIdPortraitPhoto(card, { smartCenter: false, autoLevel: false });
        assert.equal(url2, 'data:image/jpeg;base64,/9j/SMARTPORTRAIT==');
        const staticOutCanvas = createdCanvases[createdCanvases.length - 1];
        const [, staticSx] = staticOutCanvas.drawCalls[0];
        assert.equal(staticSx, Math.round(400 * 0.03));

        // Failure path: toDataURL throws -> returns null and still wipes every buffer & canvas
        failEncode = true;
        assert.equal(encodeIdPortraitPhoto(card, { idType: 'passport' }), null);

        for (const c of createdCanvases) {
            assert.equal(c.width, 0, 'temp canvas width must collapse to 0');
            assert.equal(c.height, 0, 'temp canvas height must collapse to 0');
        }
        for (const buf of paintedBuffers) {
            assert.equal(buf.every((b) => b === 0), true, 'every intermediate Uint8ClampedArray must be wiped to 0 in finally');
        }
    } finally {
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
        if (prevImageData === undefined) delete globalThis.ImageData;
        else globalThis.ImageData = prevImageData;
    }
});

test('IdCaptureModal forwards { idType } to encodeIdPortraitPhoto while assessing portrait quality on pre-leveled input', () => {
    assert.match(captureSrc, /encodeIdPortraitPhoto\(front,\s*\{\s*idType:\s*effectiveIdType\s*\}\)/);
    assert.match(captureSrc, /encodeIdPortraitPhoto\(rotatedCanvas,\s*\{\s*idType:\s*effectiveIdType\s*\}\)/);
    assert.match(captureSrc, /assessPortraitImageQuality\(front,\s*PORTRAIT_REGION\)/);
    assert.match(captureSrc, /assessPortraitImageQuality\(rotatedCanvas,\s*PORTRAIT_REGION\)/);
});

test('MemberDetailPanel supports Temporary Paper ID (30-Day) and optional onReplaceLostCard action while preserving strict 4-digit PIN rules', () => {
    assert.match(panelSrc, /<option value="temporary_paper_id">Temporary Paper ID \(30-Day\)<\/option>/);
    assert.match(panelSrc, /onReplaceLostCard = null,/);
    assert.match(panelSrc, /typeof onReplaceLostCard === 'function'/);
    assert.match(panelSrc, /data-testid="member-detail-replace-lost-card-button"/);
    assert.match(panelSrc, /onClick=\{\(\) => onReplaceLostCard\(activeMember\)\}/);
    assert.match(panelSrc, /Lost \/ Stolen Card/);

    // PR #190 strict 4-digit PIN preservation guard
    assert.match(panelSrc, /const PIN_LENGTH = 4;/);
    assert.match(panelSrc, /const PIN_DIGITS_REGEX = \/\^\\d\{4\}\$\/;/);
    assert.match(panelSrc, /maxLength=\{4\}/);
    assert.doesNotMatch(panelSrc, /maxLength=\{6\}/);
});
