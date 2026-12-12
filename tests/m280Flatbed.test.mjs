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
    mergeFlatbedFaceResults,
    createM280FlatbedScanner,
    createSharedFlatbedSession,
} from '../src/lib/idscan/m280Flatbed.mjs';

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
