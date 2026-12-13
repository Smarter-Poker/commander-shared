import test from 'node:test';
import assert from 'node:assert/strict';

import {
    M280_USB_VENDOR_ID,
    M280_BULK_IN_ENDPOINT,
    M280_RAW_WIDTH,
    M280_RAW_HEIGHT,
    M280_COMMANDS,
    isWebUsbSupported,
    describeFlatbedDevice,
    classifyFlatbedError,
    parseM280Status,
    parseM280ImageInfo,
    decodeM280PixelsToRgba,
    renderM280FrameToCanvases,
    buildEnhancedFlatbedCanvas,
    mergeFlatbedFaceResults,
    decodeM280FlatbedFrame,
    createM280FlatbedScanner,
    createSharedFlatbedSession,
} from '../src/lib/idscan/m280Flatbed.mjs';
import { encodeIdPortraitPhoto } from '../src/lib/idscan/ephemeralIdImage.mjs';

test('isWebUsbSupported detects Chrome WebUSB cleanly', () => {
    assert.equal(isWebUsbSupported(null), false);
    assert.equal(isWebUsbSupported({}), false);
    assert.equal(
        isWebUsbSupported({ usb: { requestDevice: () => {}, getDevices: () => {} } }),
        true,
    );
});

test('describeFlatbedDevice recognizes E-Seek M280v2 (0x0282) and M280 (0x0280)', () => {
    const v2 = describeFlatbedDevice({ vendorId: M280_USB_VENDOR_ID, productId: 0x0282 });
    assert.equal(v2.label, 'E-Seek M280v2 Flatbed');
    assert.equal(v2.known, true);

    const v1 = describeFlatbedDevice({ vendorId: M280_USB_VENDOR_ID, productId: 0x0280 });
    assert.equal(v1.label, 'E-Seek M280 Flatbed');
    assert.equal(v1.known, true);
});

test('parseM280Status decodes real M280v2 16-bit status words', () => {
    // Live M280v2 initial state 0x0001 (Ready LED on, not initialized)
    const s1 = parseM280Status(new Uint8Array([0x01, 0x00]));
    assert.equal(s1.readyLed, true);
    assert.equal(s1.cameraInitialized, false);
    assert.equal(s1.captureButtonPressed, false);
    assert.equal(s1.hasError, false);

    // Camera initialized + physical Capture Button pressed (0x0019 = bits 0, 3, 4)
    const s2 = parseM280Status(new Uint8Array([0x19, 0x00]));
    assert.equal(s2.cameraInitialized, true);
    assert.equal(s2.captureButtonPressed, true);
    assert.equal(s2.systemBusy, false);

    // FPGA error (bit 9 = 0x0200)
    const s3 = parseM280Status(new Uint8Array([0x00, 0x02]));
    assert.equal(s3.hasError, true);
});

test('parseM280ImageInfo decodes real M280v2 20-byte calibration packet', () => {
    // Exact calibration bytes observed from real E-Seek M280v2 (SN 2802068155):
    // 0031 0069 037c 0234 018e 0000 01 7c 0110 00000000
    const raw = Uint8Array.from(
        Buffer.from('00310069037c0234018e0000017c011000000000', 'hex'),
    );
    const info = parseM280ImageInfo(raw);
    assert.equal(info.datumX, 49);
    assert.equal(info.datumY, 105);
    assert.equal(info.cropWidth, 892);
    assert.equal(info.cropHeight, 564);
    assert.equal(info.rgbFormat, 1);
    assert.equal(info.angleByte, 124);
    assert.equal(info.angleDeg, -0.3);
    assert.equal(info.dpi, 272);
});

test('decodeM280PixelsToRgba converts big-endian RGB565 and RGB888 cleanly', () => {
    // Pure red (0xF800), pure green (0x07E0), pure blue (0x001F), pure white (0xFFFF)
    const rgb565 = new Uint8Array([0xF8, 0x00, 0x07, 0xE0, 0x00, 0x1F, 0xFF, 0xFF]);
    const rgba = decodeM280PixelsToRgba(rgb565, 2, 2, 1);
    assert.deepEqual(Array.from(rgba.slice(0, 4)), [255, 0, 0, 255]);
    assert.deepEqual(Array.from(rgba.slice(4, 8)), [0, 255, 0, 255]);
    assert.deepEqual(Array.from(rgba.slice(8, 12)), [0, 0, 255, 255]);
    assert.deepEqual(Array.from(rgba.slice(12, 16)), [255, 255, 255, 255]);

    const rgb888 = new Uint8Array([10, 20, 30, 40, 50, 60]);
    const rgba24 = decodeM280PixelsToRgba(rgb888, 2, 1, 0);
    assert.deepEqual(Array.from(rgba24), [10, 20, 30, 255, 40, 50, 60, 255]);
});

test('classifyFlatbedError handles cancel, Permissions-Policy, and busy port', () => {
    assert.equal(classifyFlatbedError({ name: 'NotFoundError' }).cancelled, true);
    assert.match(classifyFlatbedError({ name: 'SecurityError' }).message, /HTTPS/i);
    assert.match(classifyFlatbedError({ name: 'InvalidStateError' }).message, /Busy/i);
});

test('createM280FlatbedScanner initializes camera, captures 1024x768 RGB565 bulk frame, and fires physical button', async () => {
    let statusWord = 0x0011; // Ready + CamInit
    let startCapCount = 0;
    let initCamCount = 0;
    const totalBytes = M280_RAW_WIDTH * M280_RAW_HEIGHT * 2;
    let sentOffset = 0;

    const mockDevice = {
        vendorId: M280_USB_VENDOR_ID,
        productId: 0x0282,
        opened: false,
        configuration: null,
        open: async () => { mockDevice.opened = true; },
        close: async () => { mockDevice.opened = false; },
        selectConfiguration: async () => { mockDevice.configuration = { configurationValue: 1 }; },
        claimInterface: async () => {},
        releaseInterface: async () => {},
        controlTransferIn: async (setup, len) => {
            if (setup.request === M280_COMMANDS.GET_IMGINFO) {
                const buf = Uint8Array.from(Buffer.from('00310069037c0234018e0000017c011000000000', 'hex'));
                return { status: 'ok', data: new DataView(buf.buffer) };
            }
            if (setup.request === M280_COMMANDS.GET_STATE) {
                const buf = new Uint8Array([statusWord & 0xFF, (statusWord >> 8) & 0xFF]);
                return { status: 'ok', data: new DataView(buf.buffer) };
            }
            return { status: 'ok', data: new DataView(new ArrayBuffer(len)) };
        },
        controlTransferOut: async (setup) => {
            if (setup.request === M280_COMMANDS.INIT_CAMERA) initCamCount += 1;
            if (setup.request === M280_COMMANDS.START_CAPTURE) {
                startCapCount += 1;
                sentOffset = 0;
            }
            return { status: 'ok' };
        },
        transferIn: async (ep, want) => {
            assert.equal(ep, M280_BULK_IN_ENDPOINT);
            const len = Math.min(want, totalBytes - sentOffset);
            const buf = new Uint8Array(len).fill(0xFF);
            sentOffset += len;
            return { status: 'ok', data: new DataView(buf.buffer) };
        },
    };

    const mockUsb = {
        requestDevice: async () => mockDevice,
        getDevices: async () => [mockDevice],
        addEventListener: () => {},
        removeEventListener: () => {},
    };

    let buttonPresses = 0;
    const scanner = createM280FlatbedScanner({
        usb: mockUsb,
        pollMs: 25,
        onCaptureButton: () => { buttonPresses += 1; },
    });

    const conn = await scanner.connect();
    assert.equal(conn.ok, true);
    assert.equal(initCamCount, 1);
    assert.equal(conn.state.deviceLabel, 'E-Seek M280v2 Flatbed');
    assert.equal(conn.state.cameraReady, true);

    const frame = await scanner.captureRawFrame();
    assert.equal(frame.ok, true);
    assert.equal(startCapCount, 1);
    assert.equal(frame.width, 1024);
    assert.equal(frame.height, 768);
    assert.equal(frame.rgba.length, 1024 * 768 * 4);
    assert.equal(frame.rgba[0], 255);

    // Simulate physical capture button press (edge 0 -> 1)
    statusWord = 0x0019;
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(buttonPresses, 1);
    statusWord = 0x0011;

    await scanner.dispose();
});

test('createSharedFlatbedSession routes physical button presses to highest-priority subscriber and reuses connection', async () => {
    let statusWord = 0x0011;
    let openCalls = 0;
    const mockDevice = {
        vendorId: M280_USB_VENDOR_ID,
        productId: 0x0282,
        opened: false,
        configuration: { configurationValue: 1 },
        open: async () => { openCalls += 1; mockDevice.opened = true; },
        close: async () => { mockDevice.opened = false; },
        claimInterface: async () => {},
        releaseInterface: async () => {},
        controlTransferIn: async (setup) => {
            if (setup.request === M280_COMMANDS.GET_STATE) {
                const buf = new Uint8Array([statusWord & 0xFF, (statusWord >> 8) & 0xFF]);
                return { status: 'ok', data: new DataView(buf.buffer) };
            }
            const buf = Uint8Array.from(Buffer.from('00310069037c0234018e0000017c011000000000', 'hex'));
            return { status: 'ok', data: new DataView(buf.buffer) };
        },
        controlTransferOut: async () => ({ status: 'ok' }),
    };
    const mockUsb = {
        requestDevice: async () => mockDevice,
        getDevices: async () => [mockDevice],
        addEventListener: () => {},
        removeEventListener: () => {},
    };

    const shared = createSharedFlatbedSession({ usb: mockUsb, pollMs: 20 });
    let pagePresses = 0;
    let modalPresses = 0;

    const unsubPage = shared.subscribe({ priority: 1, onCaptureButton: () => { pagePresses += 1; } });
    const c1 = await shared.connect();
    assert.equal(c1.ok, true);
    assert.equal(openCalls, 1);

    const unsubModal = shared.subscribe({ priority: 10, onCaptureButton: () => { modalPresses += 1; } });
    const reused = await shared.reconnectAuthorized();
    assert.equal(reused.ok, true);
    assert.equal(reused.reused, true);
    assert.equal(openCalls, 1);

    statusWord = 0x0019;
    await new Promise((r) => setTimeout(r, 55));
    assert.equal(modalPresses, 1);
    assert.equal(pagePresses, 0);

    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 40));
    unsubModal();

    statusWord = 0x0019;
    await new Promise((r) => setTimeout(r, 55));
    assert.equal(pagePresses, 1);

    unsubPage();
    await shared.dispose();
});

test('mergeFlatbedFaceResults combines complementary right-zone PSM6 and full-card PSM3 OCR passes', () => {
    const passRight = {
        ok: true,
        confidence: 70,
        meta: { source: 'face', state: 'IL' },
        fields: {
            first_name: 'Daniel',
            last_name: 'Smith',
            date_of_birth: '1985-08-15',
            address_street: '742 Evergreen Ter',
            address_city: 'Springfield',
            address_state: 'IL',
            address_zip: '62701',
        },
    };
    const passFull = {
        ok: true,
        confidence: 52,
        meta: { source: 'face', issueDate: '2021-08-15' },
        fields: {
            date_of_birth: '1985-08-15',
            id_number: 'S530-1658-5227',
            id_expiry: '2029-08-15',
            id_state: 'IL',
        },
    };
    const merged = mergeFlatbedFaceResults(passRight, passFull);
    assert.equal(merged.ok, true);
    assert.equal(merged.fields.first_name, 'Daniel');
    assert.equal(merged.fields.last_name, 'Smith');
    assert.equal(merged.fields.date_of_birth, '1985-08-15');
    assert.equal(merged.fields.id_number, 'S530-1658-5227');
    assert.equal(merged.fields.id_expiry, '2029-08-15');
    assert.equal(merged.fields.address_street, '742 Evergreen Ter');
    assert.equal(merged.fields.address_city, 'Springfield');
    assert.equal(merged.fields.address_zip, '62701');
    assert.equal(merged.meta.issueDate, '2021-08-15');
    assert.equal(merged.confidence, 100);

    // Accepts strong 3-field flatbed identity (first + last + ID number) even if glare hides DOB
    const glareOnDob = mergeFlatbedFaceResults({
        ok: false,
        fields: { first_name: 'Daniel', last_name: 'Smith', id_number: 'S530-1658-5227' },
        confidence: 62,
    });
    assert.equal(glareOnDob.ok, true);

    // Rejects insufficient identity when only one name field is present
    const noIdentity = mergeFlatbedFaceResults({ ok: false, fields: { first_name: 'Daniel' }, confidence: 22 });
    assert.equal(noIdentity.ok, false);
});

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
            lastPutImageData: null,
            drawCalls: [],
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
                        const copied = new Uint8ClampedArray(imgData.data);
                        canvas.lastPutImageData = new MockImageData(copied, imgData.width, imgData.height);
                        canvas._pixels = copied;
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
                        } else {
                            out.fill(240);
                        }
                        return new MockImageData(out, cw, ch);
                    },
                    drawImage: (...args) => {
                        canvas.drawCalls.push(args);
                        const src = args[0];
                        if (src && src.lastPutImageData) {
                            canvas.lastPutImageData = src.lastPutImageData;
                            canvas._pixels = src.lastPutImageData.data;
                        }
                    },
                };
            },
            toDataURL: (type, quality) => {
                canvas.lastToDataUrlArgs = { type, quality };
                return 'data:image/jpeg;base64,/9j/PORTRAITDATA==';
            },
        };
        createdCanvases.push(canvas);
        return canvas;
    };

    globalThis.ImageData = MockImageData;
    globalThis.document = {
        createElement: (tag) => {
            assert.equal(tag, 'canvas');
            return createMockCanvas();
        },
    };

    return Promise.resolve()
        .then(() => fn({ createdCanvases, MockImageData }))
        .finally(() => {
            if (prevDocument === undefined) delete globalThis.document;
            else globalThis.document = prevDocument;
            if (prevImageData === undefined) delete globalThis.ImageData;
            else globalThis.ImageData = prevImageData;
        });
}

test('buildEnhancedFlatbedCanvas channel="green" isolates red-ink pixels sharply vs luma', async () => {
    await withMockCanvasEnv(({ createdCanvases }) => {
        const w = 20;
        const h = 20;
        const pixels = new Uint8ClampedArray(w * h * 4);
        // Light cream card background (245, 240, 235)
        for (let i = 0; i < w * h; i += 1) {
            pixels[i * 4] = 245;
            pixels[i * 4 + 1] = 240;
            pixels[i * 4 + 2] = 235;
            pixels[i * 4 + 3] = 255;
        }
        // Pixel 0: pure black reference (0, 0, 0) so both luma & green share [0..240] span
        pixels[0] = 0; pixels[1] = 0; pixels[2] = 0;
        // Pixel 1: Illinois red-ink DL stroke (225, 20, 30)
        pixels[4] = 225; pixels[5] = 20; pixels[6] = 30;

        const srcCanvas = globalThis.document.createElement('canvas');
        srcCanvas.width = w;
        srcCanvas.height = h;
        srcCanvas.getContext('2d').putImageData(new globalThis.ImageData(pixels, w, h), 0, 0);

        const lumaCanvas = buildEnhancedFlatbedCanvas(srcCanvas, { scale: 1, channel: 'luma' });
        const greenCanvas = buildEnhancedFlatbedCanvas(srcCanvas, { scale: 1, channel: 'green' });

        const redUnderLuma = lumaCanvas.lastPutImageData.data[4];
        const redUnderGreen = greenCanvas.lastPutImageData.data[4];
        assert.ok(
            redUnderGreen < redUnderLuma - 40,
            `red ink must be much darker in green channel (${redUnderGreen}) than luma (${redUnderLuma})`,
        );
        assert.ok(redUnderGreen <= 25, `red ink in green channel should be near black, got ${redUnderGreen}`);
        assert.equal(greenCanvas.lastPutImageData.data[8], 255, 'light background remains white');

        lumaCanvas.width = 0; lumaCanvas.height = 0;
        greenCanvas.width = 0; greenCanvas.height = 0;
        assert.ok(createdCanvases.length >= 3);
    });
});

test('decodeM280FlatbedFrame runs targeted green-channel red-ink pass when id_number is missing and disposes all temp canvases', async () => {
    await withMockCanvasEnv(async ({ createdCanvases }) => {
        const rawFrame = {
            rgba: new Uint8ClampedArray(64 * 48 * 4).fill(230),
            width: 64,
            height: 48,
            info: { datumX: 0, datumY: 0, cropWidth: 64, cropHeight: 48, rgbFormat: 1, angleDeg: 0, dpi: 272 },
        };

        // Case 1: Upright luma passes succeed WITHOUT id_number -> triggers 3rd green-channel header pass
        const calls = [];
        const decoded = await decodeM280FlatbedFrame(rawFrame, {
            readLicenceFace: async (canvas, opts) => {
                calls.push({ width: canvas.width, height: canvas.height, opts });
                if (calls.length === 1) {
                    return {
                        ok: true,
                        confidence: 70,
                        meta: { source: 'face', state: 'IL' },
                        fields: { first_name: 'Daniel', last_name: 'Smith', date_of_birth: '1985-08-15', id_state: 'IL' },
                    };
                }
                if (calls.length === 2) {
                    return {
                        ok: true,
                        confidence: 74,
                        meta: { source: 'face' },
                        fields: { date_of_birth: '1985-08-15', id_expiry: '2029-08-15' },
                    };
                }
                return {
                    ok: false,
                    confidence: 18,
                    meta: { source: 'face' },
                    fields: { id_number: 'B212-1234-5678' },
                };
            },
            hasFaceReader: () => true,
        });

        assert.equal(decoded.ok, true);
        assert.equal(decoded.mode, 'face');
        assert.equal(decoded.fields.id_number, 'B212-1234-5678');
        assert.equal(decoded.fields.first_name, 'Daniel');
        assert.equal(decoded.fields.last_name, 'Smith');
        assert.equal(decoded.fields.date_of_birth, '1985-08-15');
        assert.equal(decoded.fields.id_expiry, '2029-08-15');
        assert.equal(calls.length, 3, 'should run passRight, passFull, and targeted green-channel header pass');
        assert.deepEqual(calls[2].opts, { psm: '6' });
        assert.equal(calls[2].width, Math.round(64 * 0.76) * 2);
        assert.equal(calls[2].height, Math.round(48 * 0.48) * 2);
        for (const c of createdCanvases) {
            assert.equal(c.width, 0, 'every temporary canvas must be disposed in finally');
            assert.equal(c.height, 0, 'every temporary canvas must be disposed in finally');
        }

        // Case 2: Upright passes have partial identity (ok: false, missing DOB and id_number) -> green pass recovers id_number and promotes ok: true
        createdCanvases.length = 0;
        let partialCalls = 0;
        const promoted = await decodeM280FlatbedFrame(
            { ...rawFrame, rgba: new Uint8ClampedArray(64 * 48 * 4).fill(230) },
            {
                readLicenceFace: async () => {
                    partialCalls += 1;
                    if (partialCalls === 1) {
                        return { ok: false, confidence: 44, reason: 'not-enough-identity', fields: { first_name: 'Daniel', last_name: 'Smith' } };
                    }
                    if (partialCalls === 2) {
                        return { ok: false, confidence: 4, reason: 'not-enough-identity', fields: { id_state: 'IL' } };
                    }
                    return { ok: false, confidence: 18, reason: 'not-enough-identity', fields: { id_number: 'B212-1234-5678' } };
                },
                hasFaceReader: () => true,
            },
        );
        assert.equal(promoted.ok, true);
        assert.equal(promoted.fields.id_number, 'B212-1234-5678');
        assert.equal(partialCalls, 3);
        for (const c of createdCanvases) {
            assert.equal(c.width, 0);
            assert.equal(c.height, 0);
        }

        // Case 3: Upright pass ALREADY got id_number -> skips green-channel pass
        let completeCalls = 0;
        const fast = await decodeM280FlatbedFrame(
            { ...rawFrame, rgba: new Uint8ClampedArray(64 * 48 * 4).fill(230) },
            {
                readLicenceFace: async () => {
                    completeCalls += 1;
                    return {
                        ok: true,
                        confidence: 88,
                        fields: { first_name: 'Daniel', last_name: 'Smith', date_of_birth: '1985-08-15', id_number: 'S530-1658-5227' },
                    };
                },
                hasFaceReader: () => true,
            },
        );
        assert.equal(fast.ok, true);
        assert.equal(fast.fields.id_number, 'S530-1658-5227');
        assert.equal(completeCalls, 2, 'must not run extra green pass when id_number is already populated');
    });
});

test('encodeIdPortraitPhoto crops standard US DL headshot region, fits within 320x320 JPEG @0.84, and disposes temp canvases', async () => {
    // No document -> null safely
    assert.equal(encodeIdPortraitPhoto({ width: 892, height: 564 }), null);

    await withMockCanvasEnv(({ createdCanvases }) => {
        // 1. Flatbed / rectified canvas input (892x564 M280v2 standard crop)
        const flatbedCanvas = { width: 892, height: 564 };
        const dataUrl = encodeIdPortraitPhoto(flatbedCanvas);
        assert.equal(dataUrl, 'data:image/jpeg;base64,/9j/PORTRAITDATA==');
        assert.equal(flatbedCanvas.width, 892, 'caller canvas remains untouched');
        assert.equal(createdCanvases.length, 1);

        const outCanvas = createdCanvases[0];
        assert.equal(outCanvas.width, 0, 'temp portrait canvas must be collapsed to 0 in finally');
        assert.equal(outCanvas.height, 0, 'temp portrait canvas must be collapsed to 0 in finally');
        assert.deepEqual(outCanvas.lastToDataUrlArgs, { type: 'image/jpeg', quality: 0.84 });

        // Verify exact crop rect (0.03, 0.16, 0.30, 0.66) and proportional fit <= 320x320
        assert.equal(outCanvas.drawCalls.length, 1);
        const [src, sx, sy, cw, ch, dx, dy, dw, dh] = outCanvas.drawCalls[0];
        assert.equal(src, flatbedCanvas);
        assert.equal(sx, Math.round(892 * 0.03));
        assert.equal(sy, Math.round(564 * 0.16));
        assert.equal(cw, Math.round(892 * 0.30));
        assert.equal(ch, Math.round(564 * 0.66));
        assert.equal(dx, 0);
        assert.equal(dy, 0);
        assert.ok(dw <= 320 && dh <= 320 && Math.max(dw, dh) === 320, `expected fit into 320x320, got ${dw}x${dh}`);

        // 2. RGBA crop input (IdCaptureModal frontCropRef.current shape)
        createdCanvases.length = 0;
        const rgbaCrop = { data: new Uint8ClampedArray(100 * 64 * 4).fill(128), width: 100, height: 64 };
        const cropUrl = encodeIdPortraitPhoto(rgbaCrop);
        assert.equal(cropUrl, 'data:image/jpeg;base64,/9j/PORTRAITDATA==');
        assert.equal(createdCanvases.length, 2);
        for (const c of createdCanvases) {
            assert.equal(c.width, 0);
            assert.equal(c.height, 0);
        }

        // 3. Invalid / tiny inputs return null safely
        assert.equal(encodeIdPortraitPhoto(null), null);
        assert.equal(encodeIdPortraitPhoto({ width: 8, height: 8 }), null);
        assert.equal(encodeIdPortraitPhoto({ data: new Uint8ClampedArray(16), width: 100, height: 64 }), null);
    });
});

test('createM280FlatbedScanner.connect handles user picker cancellation and USB errors without throwing ReferenceError', async () => {
    const errors = [];
    const cancelledScanner = createM280FlatbedScanner({
        usb: {
            requestDevice: async () => {
                const err = new Error('No device selected.');
                err.name = 'NotFoundError';
                throw err;
            },
            getDevices: async () => [],
        },
        onError: (msg) => errors.push(msg),
    });
    const cancelRes = await cancelledScanner.connect();
    assert.equal(cancelRes.ok, false);
    assert.equal(cancelRes.cancelled, true);
    assert.equal(errors.length, 0, 'cancelled picker must not surface an error banner');

    const failedScanner = createM280FlatbedScanner({
        usb: {
            requestDevice: async () => {
                const err = new Error('Access denied.');
                err.name = 'SecurityError';
                throw err;
            },
            getDevices: async () => [],
        },
        onError: (msg) => errors.push(msg),
    });
    const failRes = await failedScanner.connect();
    assert.equal(failRes.ok, false);
    assert.equal(failRes.cancelled, false);
    assert.equal(errors.length, 1, 'non-cancelled USB error must notify onError');
});

test('decodeM280FlatbedFrame skips wasted green-channel pass on 0-field upside-down garbage, runs bottom-band MRZ pass, and flips cleanly to 180 deg', async () => {
    await withMockCanvasEnv(async ({ createdCanvases }) => {
        const rawFrame = {
            rgba: new Uint8ClampedArray(64 * 48 * 4).fill(210),
            width: 64,
            height: 48,
            info: { datumX: 0, datumY: 0, cropWidth: 64, cropHeight: 48, rgbFormat: 1, angleDeg: 0, dpi: 272 },
        };

        const seenCalls = [];
        const decoded = await decodeM280FlatbedFrame(rawFrame, {
            readLicenceFace: async (canvas, opts) => {
                seenCalls.push({ width: canvas.width, height: canvas.height, opts });
                // Orientation 1 (upside-down): passRight (0 fields), passFull (only default id_type), passMrz (mrz: true -> no MRZ)
                if (seenCalls.length === 1) {
                    return { ok: false, confidence: 0, reason: 'not-enough-identity', fields: {} };
                }
                if (seenCalls.length === 2) {
                    return { ok: false, confidence: 0, reason: 'not-enough-identity', fields: { id_type: 'drivers_license' } };
                }
                if (seenCalls.length === 3) {
                    assert.deepEqual(opts, { psm: '6', mrz: true }, '3rd upright call must be bottom-band MRZ pass, never green header pass');
                    assert.equal(canvas.width, 64 * 2);
                    assert.equal(canvas.height, Math.round(48 * 0.44) * 2);
                    return { ok: false, confidence: 0, reason: 'not-enough-identity', fields: {} };
                }
                // Orientation 2 (180 deg): passRight + passFull read the real card with id_number
                return {
                    ok: true,
                    confidence: 92,
                    meta: { source: 'face', state: 'IL', issueDate: '2021-08-15' },
                    fields: {
                        first_name: 'Daniel',
                        last_name: 'Smith',
                        date_of_birth: '1985-08-15',
                        id_number: 'B212-1234-5678',
                        id_state: 'IL',
                    },
                };
            },
            hasFaceReader: () => true,
        });

        assert.equal(decoded.ok, true);
        assert.equal(decoded.orientation, 'rotated180');
        assert.equal(decoded.fields.id_number, 'B212-1234-5678');
        assert.equal(seenCalls.length, 5, 'must run 2 luma + 1 MRZ upright (no green header pass) + 2 passes rotated180');
        assert.equal(
            seenCalls.some((c) => c.width === Math.round(64 * 0.76) * 2 && c.height === Math.round(48 * 0.48) * 2),
            false,
            'must skip wasted green-channel header pass on 0-field upside-down garbage',
        );
        for (const c of createdCanvases) {
            assert.equal(c.width, 0);
            assert.equal(c.height, 0);
        }
    });
});

test('mergeFlatbedFaceResults never lets null/undefined meta from pass 1 clobber real issueDate or state from later passes', () => {
    const pass1 = {
        ok: true,
        confidence: 70,
        meta: { source: 'face', issueDate: null, state: undefined, engineConfidence: 81 },
        fields: { first_name: 'Daniel', last_name: 'Smith', date_of_birth: '1985-08-15' },
    };
    const pass2 = {
        ok: true,
        confidence: 74,
        meta: { source: 'face', issueDate: '2021-08-15', state: null, engineConfidence: 76 },
        fields: { id_expiry: '2029-08-15' },
    };
    const passGreen = {
        ok: false,
        confidence: 22,
        meta: { source: 'face', issueDate: null, state: 'IL' },
        fields: { id_number: 'B212-1234-5678', id_state: 'IL' },
    };
    const merged = mergeFlatbedFaceResults(pass1, pass2, passGreen);
    assert.equal(merged.ok, true);
    assert.equal(merged.meta.issueDate, '2021-08-15');
    assert.equal(merged.meta.state, 'IL');
    assert.equal(merged.meta.engineConfidence, 81);
    assert.equal(merged.fields.id_number, 'B212-1234-5678');
});

test('captureRawFrame zeroes rawBuffer in finally even when USB transfer stalls mid-frame', async () => {
    const totalBytes = M280_RAW_WIDTH * M280_RAW_HEIGHT * 2;
    let xferCount = 0;
    const mockDevice = {
        vendorId: M280_USB_VENDOR_ID,
        productId: 0x0282,
        opened: false,
        configuration: { configurationValue: 1 },
        open: async () => { mockDevice.opened = true; },
        close: async () => { mockDevice.opened = false; },
        claimInterface: async () => {},
        releaseInterface: async () => {},
        clearHalt: async () => {},
        controlTransferIn: async (setup) => {
            if (setup.request === M280_COMMANDS.GET_STATE) {
                return { status: 'ok', data: new DataView(new Uint8Array([0x11, 0x00]).buffer) };
            }
            const buf = Uint8Array.from(Buffer.from('00310069037c0234018e0000017c011000000000', 'hex'));
            return { status: 'ok', data: new DataView(buf.buffer) };
        },
        controlTransferOut: async () => ({ status: 'ok' }),
        transferIn: async (_ep, want) => {
            xferCount += 1;
            if (xferCount === 1) {
                const chunk = new Uint8Array(want).fill(0xAA);
                return { status: 'ok', data: new DataView(chunk.buffer) };
            }
            return { status: 'stall', data: null };
        },
    };
    const mockUsb = {
        requestDevice: async () => mockDevice,
        getDevices: async () => [mockDevice],
        addEventListener: () => {},
        removeEventListener: () => {},
    };

    const scanner = createM280FlatbedScanner({ usb: mockUsb, pollMs: 0 });
    assert.equal((await scanner.connect()).ok, true);

    const origFill = Uint8Array.prototype.fill;
    let rawBufferZeroed = false;
    Uint8Array.prototype.fill = function patchedFill(val, ...rest) {
        if (this.byteLength === totalBytes && val === 0) {
            rawBufferZeroed = true;
        }
        return origFill.call(this, val, ...rest);
    };
    try {
        const res = await scanner.captureRawFrame();
        assert.equal(res.ok, false);
        assert.equal(rawBufferZeroed, true, 'rawBuffer must be zeroed in finally even after USB stall');
        assert.equal(scanner.getState().status, 'connected');
    } finally {
        Uint8Array.prototype.fill = origFill;
        await scanner.dispose();
    }
});

test('renderM280FrameToCanvases zeroes intermediate rgba buffer after putImageData while keeping rendered canvases intact until dispose', async () => {
    await withMockCanvasEnv(() => {
        const rgba = new Uint8ClampedArray(32 * 24 * 4).fill(180);
        const rendered = renderM280FrameToCanvases(rgba, 32, 24, {
            datumX: 0, datumY: 0, cropWidth: 32, cropHeight: 24, angleDeg: 0,
        });
        assert.ok(rendered);
        assert.equal(rgba.every((b) => b === 0), true, 'intermediate rgba buffer must be zeroed after putImageData');
        assert.equal(rendered.fullCanvas.width, 32);
        assert.equal(rendered.croppedCanvas.width, 32);
        assert.equal(rendered.rotated180Canvas.width, 32);
        assert.equal(rendered.fullCanvas.lastPutImageData.data[0], 180, 'painted canvas pixels stay intact until dispose');
        rendered.dispose();
        assert.equal(rendered.fullCanvas.width, 0);
        assert.equal(rendered.croppedCanvas.width, 0);
        assert.equal(rendered.rotated180Canvas.width, 0);
    });
});

test('buildEnhancedFlatbedCanvas zero-fills intermediate buffers and collapses temp canvases even when drawImage throws', async () => {
    const prevDocument = globalThis.document;
    const prevImageData = globalThis.ImageData;
    const createdCanvases = [];
    const srcImgPixels = new Uint8ClampedArray(20 * 20 * 4).fill(190);
    let capturedGrayRgba = null;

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
                getContext: () => ({
                    imageSmoothingEnabled: true,
                    imageSmoothingQuality: 'high',
                    putImageData: (imgData) => { capturedGrayRgba = imgData.data; },
                    drawImage: () => { throw new Error('gpu-draw-boom'); },
                }),
            };
            createdCanvases.push(c);
            return c;
        },
    };

    try {
        const srcCanvas = {
            width: 20,
            height: 20,
            getContext: () => ({
                getImageData: () => new MockImageData(srcImgPixels, 20, 20),
            }),
        };
        assert.throws(() => buildEnhancedFlatbedCanvas(srcCanvas, { scale: 2 }), /gpu-draw-boom/);
        assert.equal(srcImgPixels.every((b) => b === 0), true, 'srcImg.data must be zeroed in finally');
        assert.ok(capturedGrayRgba && capturedGrayRgba.every((b) => b === 0), 'grayRgba must be zeroed in finally');
        assert.equal(createdCanvases.length, 2);
        for (const c of createdCanvases) {
            assert.equal(c.width, 0, 'temp canvas width must be collapsed to 0 on error');
            assert.equal(c.height, 0, 'temp canvas height must be collapsed to 0 on error');
        }
    } finally {
        if (prevDocument === undefined) delete globalThis.document;
        else globalThis.document = prevDocument;
        if (prevImageData === undefined) delete globalThis.ImageData;
        else globalThis.ImageData = prevImageData;
    }
});

test('createM280FlatbedScanner startPolling enforces pollInFlight re-entrancy guard against slow USB transfers', async () => {
    let inFlight = 0;
    let maxConcurrent = 0;
    let statePolls = 0;
    let initDone = false;

    const mockDevice = {
        vendorId: M280_USB_VENDOR_ID,
        productId: 0x0282,
        opened: false,
        configuration: { configurationValue: 1 },
        open: async () => { mockDevice.opened = true; },
        close: async () => { mockDevice.opened = false; },
        claimInterface: async () => {},
        releaseInterface: async () => {},
        controlTransferIn: async (setup) => {
            if (setup.request === M280_COMMANDS.GET_STATE) {
                if (initDone) {
                    statePolls += 1;
                    inFlight += 1;
                    if (inFlight > maxConcurrent) maxConcurrent = inFlight;
                    await new Promise((r) => setTimeout(r, 45));
                    inFlight -= 1;
                }
                return { status: 'ok', data: new DataView(new Uint8Array([0x11, 0x00]).buffer) };
            }
            const buf = Uint8Array.from(Buffer.from('00310069037c0234018e0000017c011000000000', 'hex'));
            return { status: 'ok', data: new DataView(buf.buffer) };
        },
        controlTransferOut: async () => ({ status: 'ok' }),
    };

    const scanner = createM280FlatbedScanner({
        usb: {
            requestDevice: async () => mockDevice,
            getDevices: async () => [mockDevice],
            addEventListener: () => {},
            removeEventListener: () => {},
        },
        pollMs: 10,
    });
    const conn = await scanner.connect();
    assert.equal(conn.ok, true);
    initDone = true;
    await new Promise((r) => setTimeout(r, 110));
    await scanner.dispose();

    assert.ok(statePolls >= 1, 'polling must execute GET_STATE');
    assert.equal(maxConcurrent, 1, 'pollInFlight guard must prevent overlapping USB GET_STATE transfers');
});

test('createM280FlatbedScanner exposes cardDetected/hasError/lastStatusRaw and enforces settle + lift-to-rearm auto-trigger state machine', async () => {
    // Start with a card ALREADY resting on the glass at connect time:
    // 0x0015 = READY_LED (0x01) | CARD_DET (0x04) | CAM_INIT (0x10)
    let statusWord = 0x0015;
    const totalBytes = M280_RAW_WIDTH * M280_RAW_HEIGHT * 2;
    let sentOffset = 0;

    const mockDevice = {
        vendorId: M280_USB_VENDOR_ID,
        productId: 0x0282,
        opened: false,
        configuration: { configurationValue: 1 },
        open: async () => { mockDevice.opened = true; },
        close: async () => { mockDevice.opened = false; },
        claimInterface: async () => {},
        releaseInterface: async () => {},
        controlTransferIn: async (setup) => {
            if (setup.request === M280_COMMANDS.GET_STATE) {
                const buf = new Uint8Array([statusWord & 0xFF, (statusWord >> 8) & 0xFF]);
                return { status: 'ok', data: new DataView(buf.buffer) };
            }
            const buf = Uint8Array.from(Buffer.from('00310069037c0234018e0000017c011000000000', 'hex'));
            return { status: 'ok', data: new DataView(buf.buffer) };
        },
        controlTransferOut: async (setup) => {
            if (setup.request === M280_COMMANDS.START_CAPTURE) sentOffset = 0;
            return { status: 'ok' };
        },
        transferIn: async (_ep, want) => {
            const len = Math.min(want, totalBytes - sentOffset);
            const buf = new Uint8Array(len).fill(0x88);
            sentOffset += len;
            return { status: 'ok', data: new DataView(buf.buffer) };
        },
    };
    const mockUsb = {
        requestDevice: async () => mockDevice,
        getDevices: async () => [mockDevice],
        addEventListener: () => {},
        removeEventListener: () => {},
    };

    const statusSnapshots = [];
    let autoTriggers = 0;
    let buttonPresses = 0;
    const scanner = createM280FlatbedScanner({
        usb: mockUsb,
        pollMs: 15,
        autoTrigger: true,
        autoTriggerSettleMs: 60,
        onStatusChange: (s) => statusSnapshots.push(s),
        onCardDetected: () => { autoTriggers += 1; },
        onCaptureButton: () => { buttonPresses += 1; },
    });

    // Initial state carries cardDetected, hasError, lastStatusRaw
    const init = scanner.getState();
    assert.equal(init.cardDetected, false);
    assert.equal(init.hasError, false);
    assert.equal(init.lastStatusRaw, 0);

    // 1. Connect with card already on glass: MUST NOT surprise-fire even after > settleMs
    const conn = await scanner.connect();
    assert.equal(conn.ok, true);
    assert.equal(conn.state.cardDetected, true);
    assert.equal(conn.state.hasError, false);
    assert.equal(conn.state.lastStatusRaw, 0x0015);
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(autoTriggers, 0, 'card already present on connect must not trigger until lifted');

    // 2. Lift card (0x0011) -> re-arms; brief touch shorter than settleMs -> must not fire
    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 35));
    assert.equal(scanner.getState().cardDetected, false);
    assert.equal(scanner.getState().lastStatusRaw, 0x0011);

    statusWord = 0x0015;
    await new Promise((r) => setTimeout(r, 25)); // < 60ms settle
    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(autoTriggers, 0, 'card lifted before autoTriggerSettleMs must not fire');

    // 3. Place card and leave steady >= 60ms -> fires EXACTLY ONCE (no double-fire while resting)
    statusWord = 0x0015;
    await new Promise((r) => setTimeout(r, 140));
    assert.equal(autoTriggers, 1, 'settled card must trigger once');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(autoTriggers, 1, 'resting card must never double-fire until lifted');

    // 4. Lift and place again while hasError (bit 9 = 0x0200) -> blocked until error clears
    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 35));
    statusWord = 0x0215; // CamInit + CardDet + FPGA_ERR
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(scanner.getState().hasError, true);
    assert.equal(autoTriggers, 1, 'hasError must block auto-trigger');

    // Clear error while card still present -> settles cleanly and triggers second time
    statusWord = 0x0015;
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(scanner.getState().hasError, false);
    assert.equal(autoTriggers, 2);

    // 5. Lift, re-place, then run manual captureRawFrame() mid-settle -> disarms resting card
    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 35));
    statusWord = 0x0015;
    await new Promise((r) => setTimeout(r, 20));
    const capRes = await scanner.captureRawFrame();
    assert.equal(capRes.ok, true);
    capRes.rgba.fill(0);
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(autoTriggers, 2, 'manual captureRawFrame must disarm resting card until lifted');

    // 6. Lift, re-place with captureButtonPressed (0x001D) -> button fires, auto-trigger disarmed
    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 35));
    statusWord = 0x001D; // READY | CARD_DET | CAPTURE_BUTTON | CAM_INIT
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(buttonPresses, 1);
    statusWord = 0x0015; // button released, card still resting
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(autoTriggers, 2, 'physical capture button must disarm resting card until lifted');

    // 7. setAutoTrigger(false) -> setAutoTrigger(true) while card resting -> stays disarmed until lifted
    scanner.setAutoTrigger(false);
    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 35));
    statusWord = 0x0015;
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(autoTriggers, 2, 'auto-trigger disabled must not fire');
    scanner.setAutoTrigger(true); // card already sitting on glass!
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(autoTriggers, 2, 'enabling setAutoTrigger while card sits on glass must require lift');

    // Lift and place -> now triggers #3!
    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 35));
    statusWord = 0x0015;
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(autoTriggers, 3);

    // 8. Disconnect clears status fields cleanly
    await scanner.disconnect();
    const afterDisc = scanner.getState();
    assert.equal(afterDisc.cardDetected, false);
    assert.equal(afterDisc.hasError, false);
    assert.equal(afterDisc.lastStatusRaw, 0);
    assert.ok(statusSnapshots.length >= 4);
    await scanner.dispose();
});

test('createSharedFlatbedSession routes onCardDetected to highest-priority subscriber and exposes setAutoTrigger', async () => {
    let statusWord = 0x0011; // empty glass on connect
    const mockDevice = {
        vendorId: M280_USB_VENDOR_ID,
        productId: 0x0282,
        opened: false,
        configuration: { configurationValue: 1 },
        open: async () => { mockDevice.opened = true; },
        close: async () => { mockDevice.opened = false; },
        claimInterface: async () => {},
        releaseInterface: async () => {},
        controlTransferIn: async (setup) => {
            if (setup.request === M280_COMMANDS.GET_STATE) {
                const buf = new Uint8Array([statusWord & 0xFF, (statusWord >> 8) & 0xFF]);
                return { status: 'ok', data: new DataView(buf.buffer) };
            }
            const buf = Uint8Array.from(Buffer.from('00310069037c0234018e0000017c011000000000', 'hex'));
            return { status: 'ok', data: new DataView(buf.buffer) };
        },
        controlTransferOut: async () => ({ status: 'ok' }),
    };
    const mockUsb = {
        requestDevice: async () => mockDevice,
        getDevices: async () => [mockDevice],
        addEventListener: () => {},
        removeEventListener: () => {},
    };

    const shared = createSharedFlatbedSession({ usb: mockUsb, pollMs: 15, autoTrigger: false, autoTriggerSettleMs: 45 });
    let pageTriggers = 0;
    let modalTriggers = 0;

    const unsubPage = shared.subscribe({ priority: 1, onCardDetected: () => { pageTriggers += 1; } });
    assert.equal((await shared.connect()).ok, true);

    // Enable auto-trigger via session API
    shared.setAutoTrigger(true);
    const unsubModal = shared.subscribe({ priority: 10, onCardDetected: () => { modalTriggers += 1; } });

    // Drop card -> routes ONLY to modal (priority 10)
    statusWord = 0x0015;
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(modalTriggers, 1);
    assert.equal(pageTriggers, 0);

    // Lift card, close modal, drop next card -> routes to page (priority 1)
    statusWord = 0x0011;
    await new Promise((r) => setTimeout(r, 35));
    unsubModal();

    statusWord = 0x0015;
    await new Promise((r) => setTimeout(r, 110));
    assert.equal(modalTriggers, 1);
    assert.equal(pageTriggers, 1);

    unsubPage();
    await shared.dispose();
});
