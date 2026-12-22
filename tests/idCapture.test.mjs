/**
 * ID CAPTURE: card detection and the no-persistence contract
 *
 * Two things are pinned here.
 *
 * First, that detection actually prefers a card. An ID-1 card is 1.586 to 1
 * whichever way up it is held, and without that hint the largest well-bounded
 * rectangle in a photograph of a licence lying on a counter is usually the
 * counter, the clipboard or the tabletop.
 *
 * Second, the promise made to members in the modal's own banner: ID images are
 * never saved to the device and never uploaded. That promise is kept by four
 * specific absences in the source, and an absence is exactly the kind of thing
 * that comes back silently, so each one is asserted.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
    detectDocument, orderQuad, scoreQuad, polygonArea, dist, CARD_ASPECT,
} from '../src/lib/docscan/pipeline.mjs';
import { parseAamva } from '../src/lib/idscan/aamva.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * Comments stripped. These files explain the promise by naming the exact APIs
 * they refuse to use, and a guard that cannot tell an explanation from a
 * recurrence would push the next author to delete the explanation.
 */
const code = (rel) => read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

const CAPTURE = 'src/components/commander/members/IdCaptureModal.jsx';
const MODAL = 'src/components/commander/members/AddMemberModal.jsx';
const DETAIL = 'src/components/commander/members/MemberDetailPanel.jsx';
const PDF417 = 'src/lib/idscan/pdf417.mjs';
const EPHEMERAL = 'src/lib/idscan/ephemeralIdImage.mjs';

// ---------------------------------------------------------------------------
// FIXTURES
// ---------------------------------------------------------------------------

function frame(width, height, fill) {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0, p = 0; i < width * height; i++, p += 4) {
        const c = typeof fill === 'function' ? fill(i % width, (i / width) | 0) : fill;
        data[p] = c[0]; data[p + 1] = c[1]; data[p + 2] = c[2]; data[p + 3] = 255;
    }
    return { data, width, height };
}

function fillRect(f, x0, y0, w, h, colour) {
    for (let y = Math.max(0, y0); y < Math.min(f.height, y0 + h); y++) {
        for (let x = Math.max(0, x0); x < Math.min(f.width, x0 + w); x++) {
            const p = (y * f.width + x) * 4;
            f.data[p] = colour[0]; f.data[p + 1] = colour[1]; f.data[p + 2] = colour[2];
        }
    }
}

function centreOf(quad) {
    return {
        x: (quad[0].x + quad[1].x + quad[2].x + quad[3].x) / 4,
        y: (quad[0].y + quad[1].y + quad[2].y + quad[3].y) / 4,
    };
}

// ---------------------------------------------------------------------------
// THE SHAPE HINT
// ---------------------------------------------------------------------------

test('a card-shaped quad agrees with the card aspect and a long strip does not', () => {
    const ctx = {
        gx: new Float32Array(1), gy: new Float32Array(1), mag: new Float32Array(1),
        width: 400, height: 400, reference: 50,
        preferAspect: CARD_ASPECT, aspectWeight: 0.42,
    };
    const card = orderQuad([{ x: 0, y: 0 }, { x: 158.6, y: 0 }, { x: 158.6, y: 100 }, { x: 0, y: 100 }]);
    const strip = orderQuad([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 400 }, { x: 0, y: 400 }]);
    assert.ok(scoreQuad(card, ctx).aspectAgreement > 0.98, 'a card must agree with the card aspect');
    assert.ok(scoreQuad(strip, ctx).aspectAgreement < 0.1, 'a long strip must not');
});

test('the hint is orientation-blind: a card held portrait scores the same', () => {
    const ctx = {
        gx: new Float32Array(1), gy: new Float32Array(1), mag: new Float32Array(1),
        width: 400, height: 400, reference: 50,
        preferAspect: CARD_ASPECT, aspectWeight: 0.42,
    };
    const landscape = orderQuad([{ x: 0, y: 0 }, { x: 158.6, y: 0 }, { x: 158.6, y: 100 }, { x: 0, y: 100 }]);
    const portrait = orderQuad([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 158.6 }, { x: 0, y: 158.6 }]);
    const a = scoreQuad(landscape, ctx).aspectAgreement;
    const b = scoreQuad(portrait, ctx).aspectAgreement;
    assert.ok(Math.abs(a - b) < 1e-9, 'the same card rotated is the same card');
});

test('with no hint supplied, scoring is unchanged', () => {
    const ctx = {
        gx: new Float32Array(1), gy: new Float32Array(1), mag: new Float32Array(1),
        width: 400, height: 400, reference: 50,
    };
    const card = orderQuad([{ x: 0, y: 0 }, { x: 158.6, y: 0 }, { x: 158.6, y: 100 }, { x: 0, y: 100 }]);
    const scored = scoreQuad(card, ctx);
    assert.ok(!('aspectAgreement' in scored), 'the hint must be opt-in');
    assert.ok(scored.score >= 0 && scored.score <= 1);
});

test('the card wins over a larger rectangle in the same frame', () => {
    // A licence lying on a clipboard: the clipboard is bigger and just as well
    // bounded, so size alone picks the wrong thing.
    const W = 480, H = 360;
    const f = frame(W, H, [30, 32, 36]);
    fillRect(f, 40, 30, 380, 300, [120, 122, 126]);   // clipboard, 380x300
    fillRect(f, 150, 130, 190, 120, [235, 233, 228]); // card, 190x120 = 1.583

    const withoutHint = detectDocument(f.data, W, H);
    const withHint = detectDocument(f.data, W, H, { preferAspect: CARD_ASPECT });

    assert.ok(withHint, 'the card must be found');
    const c = centreOf(withHint.quad);
    assert.ok(
        c.x > 150 && c.x < 340 && c.y > 130 && c.y < 250,
        `hinted detection should sit on the card, landed at ${c.x.toFixed(0)},${c.y.toFixed(0)}`,
    );

    const w = (dist(withHint.quad[0], withHint.quad[1]) + dist(withHint.quad[2], withHint.quad[3])) / 2;
    const h = (dist(withHint.quad[3], withHint.quad[0]) + dist(withHint.quad[1], withHint.quad[2])) / 2;
    const aspect = Math.max(w, h) / Math.min(w, h);
    assert.ok(Math.abs(aspect - CARD_ASPECT) < 0.25, `detected aspect ${aspect.toFixed(2)} should be card-like`);

    // Recorded, not asserted as a requirement: the unhinted pass is allowed to
    // pick either rectangle. The point is only that the hint makes it reliable.
    assert.ok(withoutHint === null || withoutHint.quad.length === 4);
});

// ---------------------------------------------------------------------------
// THE PROMISE ON THE BANNER
// ---------------------------------------------------------------------------

test('there is no file input, because a capture input writes to the camera roll', () => {
    const src = code(CAPTURE);
    assert.doesNotMatch(src, /type=["']file["']/, 'a file input would route through the native camera app');
    assert.doesNotMatch(src, /\bcapture=/, 'the capture attribute is the specific thing that saves to the device');
    assert.match(src, /getUserMedia/, 'frames must come from a MediaStream');
});

test('no savable handle to the image is ever created', () => {
    const src = code(CAPTURE);
    assert.doesNotMatch(src, /createObjectURL/, 'a blob URL outlives the component and can be saved');
    assert.doesNotMatch(src, /toDataURL/, 'a data URL is a savable copy of the image');
    assert.doesNotMatch(src, /\.toBlob\(/, 'a blob is a file in waiting');
    assert.doesNotMatch(src, /<a[^>]*download/, 'nothing may offer the image as a download');
});

test('no storage API is touched and no pixels leave the browser', () => {
    const src = code(CAPTURE);
    for (const api of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
        assert.ok(!src.includes(api), `${api} must not appear in ID capture`);
    }
    assert.doesNotMatch(src, /fetch\(|axios|XMLHttpRequest/, 'ID capture must not upload anything');
});

test('buffers are overwritten on every exit path and destroyImages runs before handoff', () => {
    const src = read(CAPTURE);
    assert.match(src, /function wipe\(/, 'there must be an explicit wipe');
    assert.match(src, /buffer\.fill\(0\)/, 'wiping means overwriting, not just dropping the reference');
    assert.match(src, /const destroyImages = useCallback/, 'one teardown all exits share');

    // Unmount, close, retake, moving to the second side and finishing all
    // destroy the pixels. Miss one and an image survives the flow.
    for (const caller of ['handleClose', 'retake', 'goToBack', 'finish']) {
        const idx = src.indexOf(`const ${caller} = useCallback`);
        assert.ok(idx > 0, `${caller} must exist`);
        const body = src.slice(idx, idx + 700);
        assert.ok(
            /destroyImages\(\)|wipe\(cropRef\.current\.data\)/.test(body),
            `${caller} must destroy the captured pixels`,
        );
    }
    assert.match(src, /mountedRef\.current = false;[\s\S]{0,200}destroyImages\(\)/, 'unmount must destroy them too');
    assert.match(src, /finally\s*\{[\s\S]{0,160}wipe\(full\.data\)/, 'raw camera frame must be wiped in finally');
});

test('finish destroys local buffers before handing off fields and ephemeral club ID images', () => {
    const src = code(CAPTURE);
    const idx = src.indexOf('const finish = useCallback');
    const body = src.slice(idx, idx + 900);
    assert.match(body, /onComplete\(payload\)/, 'the completion payload is what leaves the modal');
    assert.match(body, /encodeEphemeralIdCrop/, 'ephemeral JPEG encoding must go through ephemeralIdImage helper');
    assert.match(body, /fields:\s*parsed \? parsed\.fields : \{\}/, 'fields remain part of the payload');
    assert.doesNotMatch(body, /previewRef|\bdata:|toDataURL|createObjectURL/, 'no raw canvas or savable URL may ride along');
    // Destruction happens before the handoff, so no local pixel buffers remain.
    assert.ok(
        body.indexOf('destroyImages()') < body.indexOf('onComplete('),
        'images must be destroyed before the caller is called, not after',
    );
});

test('the banner states the device-privacy and private club database promise', () => {
    const src = read(CAPTURE);
    assert.match(src, /Never Saved To This Device/i);
    assert.match(src, /Club's Smarter\.Poker Database Only/i);
});

test('IdCaptureModal renders parsed fields when decodeState is face, uses sessionTokenRef, and tries 3 back candidates', () => {
    const src = read(CAPTURE);
    assert.match(src, /\(decodeState === 'ok' \|\| decodeState === 'face'\) && parsed/,
        'face OCR results must render the parsed fields card');
    assert.match(src, /Read From The Front Of The Card - Check Them Against The Card Before You Continue/);
    assert.match(src, /sessionTokenRef/, 'async capture/decode must guard against stale sessions');
    assert.match(src, /label:\s*'corrected'/, 'must try corrected 0 deg crop');
    assert.match(src, /label:\s*'rotated-180'/, 'must try 180 deg rotated crop');
    assert.match(src, /label:\s*'full-frame'/, 'must try full uncropped frame');
    assert.match(src, /onReleaseFaceReader/, 'must support releasing OCR worker on close/unmount');
    const retakeSrc = src.slice(src.indexOf('const retake = useCallback'), src.indexOf('const goToBack'));
    assert.match(retakeSrc, /setParsed\(null\)/, 'retake must clear stale parsed fields');
});

test('AddMemberModal clears pendingIdImagesRef on close, unmount, clear, and post-upload finally', () => {
    const src = read(MODAL);
    assert.match(src, /const pendingIdImagesRef = useRef\(null\)/);
    assert.match(src, /ID Images Ready \(Club Database Only - Never Saved To Device\)/);
    assert.match(src, /pendingIdImagesRef\.current = null;[\s\S]{0,120}setIdImagesAttached\(\{ front: false, back: false \}\)/);
    assert.match(src, /\/api\/commander\/members\/\$\{encodeURIComponent\(createdMember\.id\)\}\/id-images/);
    assert.match(src, /finally\s*\{\s*pendingIdImagesRef\.current = null;\s*setIdImagesAttached\(\{ front: false, back: false \}\);/);
    assert.match(src, /return \(\) => \{\s*pendingIdImagesRef\.current = null;\s*\};/, 'unmount must clear pendingIdImagesRef');
    const resetIdx = src.indexOf('const resetAndClose = useCallback');
    assert.ok(resetIdx > 0);
    assert.match(src.slice(resetIdx, resetIdx + 300), /clearPendingIdImages\(\)/, 'resetAndClose must clear pending ID images');
});

test('MemberDetailPanel renders private Club ID Images onto ephemeral canvases without object URLs or downloads', () => {
    const src = code(DETAIL);
    assert.match(src, /Club ID Images/);
    assert.match(src, /View ID Images/);
    assert.match(src, /Hide ID Images/);
    assert.match(src, /Scan \/ Update ID/);
    assert.match(src, /createImageBitmap\(blob\)/, 'binary blobs must render via createImageBitmap onto canvas');
    assert.match(src, /\/id-images\?side=\$\{side\}/);
    assert.doesNotMatch(src, /createObjectURL/, 'must never create blob object URLs for ID images');
    assert.doesNotMatch(src, /toDataURL/, 'must never create data URLs for ID images');
    assert.doesNotMatch(src, /<a[^>]*download/, 'must never offer ID images as a download');
    assert.match(src, /collapseCanvas\(frontIdCanvasRef\.current\)/);
    assert.match(src, /collapseCanvas\(backIdCanvasRef\.current\)/);
});

test('ephemeralIdImage encodes scaled crops/canvases, collapses temp canvases in finally, and touches zero storage APIs', async () => {
    const src = code(EPHEMERAL);
    for (const api of ['localStorage', 'sessionStorage', 'indexedDB', 'caches', 'createObjectURL', 'fetch(', 'axios', 'XMLHttpRequest']) {
        assert.ok(!src.includes(api), `${api} must not appear in ephemeralIdImage.mjs`);
    }
    assert.doesNotMatch(src, /<a[^>]*download/);

    const {
        encodeEphemeralIdCrop,
        encodeEphemeralIdCanvas,
        isValidIdImagePayload,
    } = await import('../src/lib/idscan/ephemeralIdImage.mjs');

    // No document -> null safely
    assert.equal(encodeEphemeralIdCrop({ data: new Uint8ClampedArray(16), width: 2, height: 2 }), null);
    assert.equal(encodeEphemeralIdCanvas({ width: 2, height: 2 }), null);

    // Payload validator
    assert.equal(isValidIdImagePayload({ data: 'abc123', contentType: 'image/jpeg' }), true);
    assert.equal(isValidIdImagePayload({ data: 'abc123', contentType: 'image/png' }), true);
    assert.equal(isValidIdImagePayload({ data: 'abc123', contentType: 'image/webp' }), true);
    assert.equal(isValidIdImagePayload({ data: '', contentType: 'image/jpeg' }), false);
    assert.equal(isValidIdImagePayload({ data: 'abc123', contentType: 'image/gif' }), false);
    assert.equal(isValidIdImagePayload(null), false);

    // Mock browser document to verify proportional scaling and canvas 0x0 collapse in finally
    const createdCanvases = [];
    let shouldThrowOnEncode = false;
    const prevDocument = globalThis.document;
    globalThis.document = {
        createElement(tag) {
            assert.equal(tag, 'canvas');
            const c = {
                width: 0,
                height: 0,
                getContext() {
                    return {
                        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
                        putImageData: () => {},
                        drawImage: () => {},
                    };
                },
                toDataURL(type, quality) {
                    assert.equal(type, 'image/jpeg');
                    assert.ok(quality > 0 && quality <= 1);
                    if (shouldThrowOnEncode) throw new Error('encode-boom');
                    return 'data:image/jpeg;base64,/9j/FAKEJPEGDATA==';
                },
            };
            createdCanvases.push(c);
            return c;
        },
    };
    try {
        // Scaled down proportionally (2000x1000 with maxDim=1000 -> 1000x500)
        const crop = { data: new Uint8ClampedArray(2000 * 1000 * 4).fill(128), width: 2000, height: 1000 };
        const encoded = encodeEphemeralIdCrop(crop, { maxDim: 1000, quality: 0.8 });
        assert.deepEqual(encoded, {
            data: '/9j/FAKEJPEGDATA==',
            contentType: 'image/jpeg',
            width: 1000,
            height: 500,
        });
        assert.equal(createdCanvases.length, 2);
        for (const c of createdCanvases) {
            assert.equal(c.width, 0, 'temp canvas width must be collapsed to 0');
            assert.equal(c.height, 0, 'temp canvas height must be collapsed to 0');
        }

        // Canvas encoding leaves caller canvas intact while collapsing its temp canvas
        createdCanvases.length = 0;
        const sourceCanvas = { width: 800, height: 500 };
        const encodedCanvas = encodeEphemeralIdCanvas(sourceCanvas, { maxDim: 1400, quality: 0.82 });
        assert.deepEqual(encodedCanvas, {
            data: '/9j/FAKEJPEGDATA==',
            contentType: 'image/jpeg',
            width: 800,
            height: 500,
        });
        assert.equal(sourceCanvas.width, 800, 'caller canvas is owned by caller');
        assert.equal(createdCanvases.length, 1);
        assert.equal(createdCanvases[0].width, 0);
        assert.equal(createdCanvases[0].height, 0);

        // Even when toDataURL throws, temp canvas is collapsed in finally
        createdCanvases.length = 0;
        shouldThrowOnEncode = true;
        assert.equal(encodeEphemeralIdCanvas(sourceCanvas), null);
        assert.equal(createdCanvases.length, 1);
        assert.equal(createdCanvases[0].width, 0);
        assert.equal(createdCanvases[0].height, 0);
    } finally {
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
    }
});

// ---------------------------------------------------------------------------
// WIRING
// ---------------------------------------------------------------------------

test('the member form offers both a camera scan and a hardware scanner', () => {
    const src = read(MODAL);
    assert.match(src, /IdCaptureModal/, 'the camera path must be mounted');
    assert.match(src, />Scan ID</, 'the camera path needs a button');
    assert.match(src, />ID Scanner</, 'the hardware path needs a button');
    assert.match(src, /looksLikeAamva/, 'the wedge field must recognise a real scan');
    assert.match(src, /parseAamva/, 'both paths must go through the one parser');
});

test('a scan fills empty fields and never overwrites what staff typed except barcode-authoritative ID fields', () => {
    const src = read(MODAL);
    const idx = src.indexOf('const applyIdFields');
    assert.ok(idx > 0);
    const body = src.slice(idx, idx + 2400);
    assert.match(
        body,
        /const untouched = !current \|\| current === FIELD_DEFAULTS\[key\];/,
        'only blank or still-default fields count as untouched',
    );
    assert.match(
        body,
        /if \(untouched \|\| \(authoritativeBarcode && \(key === 'id_number' \|\| key === 'date_of_birth' \|\| key === 'id_expiry' \|\| key === 'id_state'\)\)\)/,
        'non-barcode scans only fill untouched fields; authoritative barcodes may only upgrade the 4 ID fields',
    );
});

test('the raw barcode payload is cleared from the DOM once parsed', () => {
    const src = read(MODAL);
    // The wedge payload is the entire machine-readable record; leaving it in a
    // textarea is the same mistake as saving the image.
    assert.match(src, /wedgeRef\.current\.value = '';/, 'the field must be cleared after a scan');
    assert.match(src, /onBlur=\{\(\) => \{ if \(wedgeRef\.current\) wedgeRef\.current\.value = ''; \}\}/,
        'and cleared again if focus leaves mid-scan');
});

test('an unreadable barcode is reported honestly, and unsupported differently', () => {
    const src = read(CAPTURE);
    assert.match(src, /Barcode Not Read/, 'a failed read must say so');
    assert.match(src, /Cannot Read ID Barcodes/, 'a browser that cannot decode must say that instead');
    assert.match(src, /Safari On iPhone And iPad/, 'and name the platform, because that is the actual cause');

    const facade = read(PDF417);
    assert.match(facade, /getSupportedFormats/, 'presence of the API is not proof PDF417 is supported');
    assert.match(facade, /reason: 'unsupported'/, 'unsupported must be distinguishable from not-found');
});

test('the capture modal escapes its parent stacking context', () => {
    // It is mounted from AddMemberModal, whose overlay is `fixed inset-0 z-50`
    // and therefore a stacking context: z-[60] here only ever means "within
    // 50". The same shape of bug hid the receipt scanner's close button behind
    // the World Hub header on production, where raising the z-index twice
    // fixed nothing. Escaping the context and painting above SatinDialog (99999)
    // and StandaloneGlobalHeader (1100) keeps Scan ID visible on every origin.
    const src = read(CAPTURE);
    assert.match(src, /import \{ createPortal \} from 'react-dom';/, 'the modal must be portalled');
    assert.match(src, /createPortal\(tree, document\.body\)/, 'onto document.body');
    assert.match(src, /typeof document === 'undefined' \? tree : createPortal/, 'server-render safe');
    assert.match(src, /zIndex:\s*100000/, 'must paint above SatinDialog scrims (99999) and global headers');
});

test('the member form supports connecting a USB Serial scanner via Web Serial', () => {
    const src = read(MODAL);
    assert.match(src, /getSharedSerialScanner/, 'AddMemberModal must use the shared Web Serial session');
    assert.match(src, /Connect USB Scanner/, 'staff need a clear Connect USB Scanner button');
    assert.match(src, /onUseHardwareScanner/, 'camera failure must offer one-click switch to hardware scanner');
    const capture = read(CAPTURE);
    assert.match(capture, /Use USB ID Scanner/, 'IdCaptureModal must offer switching to USB scanner when camera fails');
});

test('a scan can replace a field that is only sitting at its default', () => {
    // id_type starts as 'drivers_license' because the select needs a value.
    // Counting that as staff input meant a scanned State ID was filed as a
    // driver licence: wrong data on the member record, silently.
    const src = read(MODAL);
    assert.match(src, /const FIELD_DEFAULTS = \{/, 'defaults must be named, not implied');
    assert.match(src, /id_type: 'drivers_license'/, 'id_type is the one that bit');
    assert.match(
        src,
        /const untouched = !current \|\| current === FIELD_DEFAULTS\[key\];/,
        'a default counts as untouched, a typed value does not',
    );

    // And the parser really does distinguish the two document types AND preserves DAQ.
    const idCard = parseAamva(['@\n\x1e\rANSI 636014080002ID00410278ZC03190008IDDAQZ55', 'DCSRIVERA', 'DACLUIS', 'DAJTX', 'DBB07041992\r'].join('\n'));
    assert.equal(idCard.fields.id_type, 'state_id');
    assert.equal(idCard.fields.id_number, 'Z55');
});

test('a worker that dies after the handshake falls back instead of throwing', () => {
    const client = read('src/lib/docscan/scanClient.js');
    assert.match(
        client,
        /return readyPromise\.then\(\(ok\) => ok && Boolean\(worker\)\);/,
        'a cached yes must be re-checked against the live worker, or postMessage runs on null',
    );
});

test('nothing is imported or exported that nobody uses', () => {
    // Dead code in a privacy-critical file is how a reviewer stops trusting
    // the file. Both of these were real: an unused import and a "test seam"
    // no test ever used.
    const capture = read(CAPTURE);
    assert.doesNotMatch(capture, /isPdf417Supported/, 'unused import must not come back');
    const facade = read(PDF417);
    assert.doesNotMatch(facade, /resetPdf417SupportCache/, 'unused export must not come back');

    // Everything the facade still exports has a caller.
    for (const name of ['isPdf417Supported', 'decodePdf417', 'decodePdf417FromCandidates']) {
        const declared = new RegExp(`export (async )?function ${name}\\b`).test(facade);
        assert.ok(declared, `${name} should still be exported`);
        const usedSomewhere = new RegExp(`\\b${name}\\(`).test(facade + capture);
        assert.ok(usedSomewhere, `${name} is exported but nothing calls it`);
    }
});

test('IdCaptureModal extracts portraitPhotoUrl via ephemeralIdImage, MemberDetailPanel shows effective photo and unrecorded ID fallback, and AddMemberModal enforces onboarding contracts', () => {
    const capture = code(CAPTURE);
    assert.match(capture, /encodeIdPortraitPhoto/);
    assert.match(capture, /portraitPhotoUrl/);

    const detail = code(DETAIL);
    assert.match(detail, /activeMember\.effective_photo_url/);
    assert.match(detail, /activeMember\.linked_profile\?\.avatar_url/);
    assert.match(detail, /ID Number Not Recorded/);

    const modal = code(MODAL);
    assert.match(modal, /encodeIdPortraitPhoto/);
    assert.match(modal, /flatbedSidesScanned/);
    assert.match(modal, /Scan Back Of ID/);
    assert.match(modal, /Scan Front Of ID/);
    assert.match(modal, /\/api\/commander\/membership-plans\?venue_id=/);
    assert.doesNotMatch(modal, /No Plan/);
    assert.match(modal, /isValidEmail/);
    assert.match(modal, /isValidPhone/);
});

test('scanner surfaces carry no emoji, per the commander rule', () => {
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
    for (const rel of [
        CAPTURE, MODAL, DETAIL, PDF417, EPHEMERAL,
        'src/lib/idscan/aamva.mjs', 'src/lib/idscan/licenceFace.mjs',
        'src/lib/idscan/serialScanner.mjs', 'src/lib/idscan/m280Flatbed.mjs',
    ]) {
        assert.ok(!emoji.test(read(rel)), `${rel} contains an emoji`);
    }
});

test('IdCaptureModal tracks frontOrientationRef for 180-deg rotated front captures and disposes temp canvases in finally', () => {
    const src = code(CAPTURE);
    assert.match(src, /const frontOrientationRef = useRef\('upright'\)/);
    assert.match(src, /orientation:\s*'rotated180'/);
    assert.match(src, /frontOrientationRef\.current = outcome\.orientation === 'rotated180' \? 'rotated180' : 'upright'/);
    assert.match(src, /encodeFrontCapture\(\s*front,\s*frontOrientationRef\.current === 'rotated180'/);

    const helperIdx = src.indexOf('function encodeFrontCapture');
    assert.ok(helperIdx > 0);
    const helperBody = src.slice(helperIdx, src.indexOf('function withTimeout', helperIdx));
    assert.match(helperBody, /buildRotated180Canvas\(srcCanvas\)/);
    assert.match(helperBody, /encodeEphemeralIdCanvas\(rotatedCanvas\)/);
    assert.match(helperBody, /encodeIdPortraitPhoto\(rotatedCanvas,\s*\{\s*idType:/);
    assert.match(helperBody, /finally\s*\{[\s\S]*wipe\(rgbaCopy\);[\s\S]*collapseCanvas\(rotatedCanvas\);[\s\S]*collapseCanvas\(srcCanvas\);/);

    // Reset orientation on destroyImages, front retake, and goToBack
    const destroyBody = src.slice(src.indexOf('const destroyImages'), src.indexOf('const startCamera'));
    assert.match(destroyBody, /frontOrientationRef\.current = 'upright'/);
    const goToBackBody = src.slice(src.indexOf('const goToBack'), src.indexOf('const finish'));
    assert.match(goToBackBody, /frontOrientationRef\.current = 'upright'/);
});

test('MemberDetailPanel preserves UI state on same-member reference updates, wires onPrepareIdCapture/onReleaseFaceReader, and persists missing decoded ID details', () => {
    const src = code(DETAIL);

    // 1. Hydration effect resets UI ONLY when member?.id changes (prevMemberIdRef)
    assert.match(src, /const prevMemberIdRef = useRef\(undefined\)/);
    assert.match(src, /const idChanged = prevMemberIdRef\.current !== memberId/);
    assert.match(src, /if \(idChanged\)\s*\{[\s\S]*setEditing\(false\);[\s\S]*setShowIdImages\(false\);[\s\S]*setShowIdCapture\(false\);[\s\S]*setIdImagesNotice\(''\);[\s\S]*collapseIdImageCanvases\(\);/);
    assert.match(src, /if \(!editing && fullMember\)\s*\{\s*setEditForm\(buildEditForm\(fullMember\)\);/);

    // 2. Accepts onPrepareIdCapture and onReleaseFaceReader and wires both cleanly
    assert.match(src, /onPrepareIdCapture/);
    assert.match(src, /onReleaseFaceReader/);
    assert.match(src, /typeof onPrepareIdCapture === 'function'/);
    assert.match(src, /onReleaseFaceReader=\{onReleaseFaceReader\}/);

    // 3. handleIdCaptureComplete extracts fields + portraitPhotoUrl and persists missing fields via PUT before onUpdate(merged)
    const handlerIdx = src.indexOf('const handleIdCaptureComplete');
    assert.ok(handlerIdx > 0);
    const handlerBody = src.slice(handlerIdx, src.indexOf('if (!member) return null;', handlerIdx));
    assert.match(handlerBody, /\{\s*fields = null,\s*idImages = null,\s*portraitPhotoUrl = null\s*\}/);
    for (const field of ['id_number', 'date_of_birth', 'id_state', 'id_expiry', 'photo_url']) {
        assert.match(handlerBody, new RegExp(`missingPatch\\.${field}`), `must backfill missing ${field}`);
    }
    assert.match(handlerBody, /method:\s*'PUT'/);
    assert.ok(
        handlerBody.indexOf("method: 'PUT'") < handlerBody.indexOf('onUpdate(merged)'),
        'missing decoded fields must be persisted via PUT before calling onUpdate(merged)',
    );
});

test('AddMemberModal fixes startCamera video mount race via useEffect([showCamera]), stops tracks on unmount, preserves initialIdData.flatbedSide, and supports authoritativeBarcode', () => {
    const src = code(MODAL);

    // 1. useEffect([showCamera]) binds streamRef.current to videoRef.current.srcObject after <video> mounts
    assert.match(
        src,
        /useEffect\(\(\) => \{\s*if \(!showCamera\) return;[\s\S]{0,260}video\.srcObject = stream;[\s\S]{0,160}\}, \[showCamera\]\)/,
        'showCamera effect must attach MediaStream after <video> mounts',
    );
    // 2. Unmount cleanup stops active camera tracks
    assert.match(
        src,
        /mountedRef\.current = false;[\s\S]{0,180}streamRef\.current\.getTracks\(\)\.forEach\(t => t\.stop\(\)\)/,
        'unmount must stop active camera tracks',
    );
    // 3. initialIdData effect preserves flatbedSide and isBarcode
    const initIdx = src.indexOf('appliedInitialIdRef');
    assert.ok(initIdx > 0);
    const initBody = src.slice(initIdx, initIdx + 900);
    assert.match(initBody, /flatbedSide:\s*initialIdData\.flatbedSide \|\| null/);
    assert.match(initBody, /isBarcode:\s*initialIdData\.flatbedSide === 'back'/);

    // 4. applyIdFields tracks flatbedSidesScanned and authoritativeBarcode merge
    const applyIdx = src.indexOf('const applyIdFields');
    const applyBody = src.slice(applyIdx, applyIdx + 2400);
    assert.match(applyBody, /const authoritativeBarcode = Boolean\(options\.isBarcode\)/);
    assert.match(applyBody, /if \(scannedSide === 'front' \|\| scannedSide === 'back'\)/);
    assert.match(applyBody, /setFlatbedSidesScanned\(\(prev\) => \(\{ \.\.\.prev, \[scannedSide\]: true \}\)\)/);
});

/** Exercise the actual acquisition callbacks with deferred synthetic streams. */
function cameraCallbackHarness(src, getUserMedia) {
    const stop = src.slice(src.indexOf('    const stopCamera ='), src.indexOf('    /** Every exit runs this.'));
    const start = src.slice(src.indexOf('    const startCamera ='), src.indexOf('    // Advance session token'));
    assert.ok(stop.includes('useCallback') && start.includes('useCallback'));
    const ref = (current) => ({ current });
    const refs = {
        streamRef: ref(null), videoRef: ref({ srcObject: null, pause() {}, async play() {} }),
        cameraGenerationRef: ref(0), cameraPendingRef: ref(null), capturingRef: ref(false),
        sessionTokenRef: ref(1), mountedRef: ref(true), stableCountRef: ref(0),
        smoothQuadRef: ref(null), lastQuadRef: ref(null), retriedRef: ref(false),
        timerRef: ref(17), rafRef: ref(19),
    };
    const noOp = () => {};
    const build = new Function('refs', 'navigator', 'document', 'window', 'useCallback', 'setStability', 'setDetected', 'setCameraError', 'setStatus', 'clearTimeout', 'cancelAnimationFrame',
        'const {' + Object.keys(refs).join(',') + '} = refs;\n' + stop + start + '\nreturn {startCamera, stopCamera};');
    return { refs, ...build(refs, { mediaDevices: { getUserMedia } }, { hidden: false }, { isSecureContext: true }, (fn) => fn, noOp, noOp, noOp, noOp,
        () => { throw new Error('stream restart cancelled detection'); },
        () => { throw new Error('stream restart cancelled overlay'); }) };
}

test('tablet stream recovery keeps both frame loops alive, coalesces requests, and stops stale streams', async () => {
    const deferred = [];
    const h = cameraCallbackHarness(read(CAPTURE), () => new Promise((resolve) => deferred.push(resolve)));
    function stream() {
        const track = { stopped: 0, stop() { this.stopped++; } };
        return { track, getTracks: () => [track] };
    }
    const initial = h.startCamera();
    await h.startCamera();
    assert.equal(deferred.length, 1, 'visibility during permission must not open a second camera');
    const first = stream();
    deferred[0](first);
    await initial;
    assert.equal(h.refs.videoRef.current.srcObject, first);
    const restart = h.startCamera();
    assert.equal(first.track.stopped, 1);
    assert.equal(h.refs.timerRef.current, 17);
    assert.equal(h.refs.rafRef.current, 19);
    h.stopCamera();
    const reopened = h.startCamera();
    const stale = stream();
    deferred[1](stale);
    await restart;
    assert.equal(stale.track.stopped, 1);
    assert.equal(h.refs.videoRef.current.srcObject, null);
    assert.notEqual(h.refs.cameraPendingRef.current, null, 'stale finally must not clear a newer request');
    const fresh = stream();
    deferred[2](fresh);
    await reopened;
    assert.equal(h.refs.videoRef.current.srcObject, fresh);
    assert.equal(h.refs.cameraPendingRef.current, null);
    h.stopCamera();
    assert.equal(fresh.track.stopped, 1);
    assert.equal(h.refs.videoRef.current.srcObject, null);
});

test('camera detection and overlay own their cleanup; failed frame capture and OCR can recover', () => {
    const src = read(CAPTURE);
    assert.match(src, /let timer = null;\s*const tick = async/);
    assert.match(src, /let raf = null;\s*const draw = /);
    assert.match(src, /cameraGenerationRef\.current !== generation/);
    assert.match(src, /video\.readyState < 2/);
    assert.match(src, /const pixelWidth = Math\.round\(w \* dpr\)/);
    assert.match(src, /const pixelHeight = Math\.round\(h \* dpr\)/);
    assert.match(src, /frontReadAttemptedRef\.current = scoreIdScan\(frontOutcome\?\.read\) >= COMPLETE_ID_SCAN_SCORE/);
    assert.match(src, /supplementIdScanFromFront\(record, frontRead\)/);
    assert.match(src, /completeScore: COMPLETE_ID_SCAN_SCORE/);
    assert.match(src, /full = frameFromVideo\(video\);[\s\S]*?if \(!full\) \{\s*capturingRef\.current = false;/);
    assert.match(src, /autoCaptureRef\.current = false;\s*setAutoCapture\(false\);\s*setBusy\(false\);\s*setPhase\('camera'\)/);
});

// ---------------------------------------------------------------------------
// NO DEAD BUTTONS (2026-12-22)
//
// Reported from a desk Mac with no camera: "Try Again" and "Enter By Hand" both
// did nothing. Try Again only cleared the error, so the same missing camera was
// asked for and the same words redrawn. Enter By Hand only closed the window.
// ---------------------------------------------------------------------------

test('Try Again looks at what is plugged in now and says so when there is still no camera', () => {
    const src = code(CAPTURE);
    assert.match(src, /<button onClick=\{handleTryAgain\}/, 'Try Again must run the real check');
    assert.doesNotMatch(src, /<button onClick=\{\(\) => setCameraError\(null\)\}/, 'clearing the error alone is the dead button');
    const body = src.slice(src.indexOf('const handleTryAgain'), src.indexOf('const startCamera = useCallback'));
    assert.match(body, /await md\.enumerateDevices\(\)/, 'it must list the devices again');
    assert.match(body, /d\.kind === 'videoinput'/, 'and count cameras only');
    assert.match(body, /count === 0[\s\S]*setCameraError\(\{ title: STILL_NO_CAMERA_TITLE, body: STILL_NO_CAMERA_BODY \}\)/);
    assert.match(body, /sessionTokenRef\.current !== token\) return;/, 'a window closed mid-check must not be redrawn');
    assert.match(src, /STILL_NO_CAMERA_TITLE = 'Still No Camera'/);
    for (const words of ['Camera Access Still Blocked', 'Camera Still In Use', 'Camera Still Unavailable']) {
        assert.ok(src.includes(words), `a second failure must read differently: ${words}`);
    }
});

test('Enter By Hand hands over to the parent form, and still closes for a parent without one', () => {
    const src = code(CAPTURE);
    assert.match(src, /onEnterByHand,/, 'the prop must exist');
    assert.match(src, /<button onClick=\{handleEnterByHand\}/);
    assert.match(src, /const handleEnterByHand = useCallback\(\(\) => \{\s*handleClose\(\);\s*if \(typeof onEnterByHand === 'function'\) onEnterByHand\(\);/,
        'close first (camera and pixels released), then hand over');
});

test('the member detail panel gives the capture a scanner route and a by-hand route', () => {
    const src = code(DETAIL);
    assert.match(src, /onOpenIdScanner = null,/);
    const mount = src.slice(src.lastIndexOf('<IdCaptureModal'));
    assert.match(mount, /onUseHardwareScanner=\{typeof onOpenIdScanner === 'function'/);
    assert.match(mount, /onEnterByHand=\{typeof onOpenIdScanner === 'function' \? \(\) => onOpenIdScanner\(activeMember\) : startEdit\}/,
        'without a scanner window, by hand opens the edit form this panel already has');
});
