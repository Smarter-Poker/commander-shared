/**
 * WEB SERIAL ID SCANNER CONTROLLER TESTS
 *
 * Pins device identification (including E-Seek M280v2 FTDI 0x0403:0x6001 at
 * 9600 baud), chunked stream framing, buffer clearing, error classification,
 * baud-rate switching, auto-reconnect, and clean disconnect/dispose without
 * needing a browser or live hardware.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DEFAULT_BAUD_RATE,
    SUPPORTED_BAUD_RATES,
    isWebSerialSupported,
    normalizeBaudRate,
    describeSerialPort,
    selectPreferredPort,
    classifySerialError,
    diagnoseRawScanPayload,
    createScanStreamAccumulator,
    createSerialScanner,
    createSharedSerialSession,
} from '../src/lib/idscan/serialScanner.mjs';
import { parseAamva } from '../src/lib/idscan/aamva.mjs';

function makeFakePort({ usbVendorId = 0x0403, usbProductId = 0x6001, chunks = [], openError = null } = {}) {
    let isOpen = false;
    let openOptions = null;
    let signals = null;
    let closedCount = 0;
    let chunkIndex = 0;
    let cancelResolve = null;
    const encoder = new TextEncoder();

    const readable = {
        getReader() {
            return {
                async read() {
                    if (chunkIndex < chunks.length) {
                        const next = chunks[chunkIndex++];
                        if (typeof next === 'function') {
                            const val = await next();
                            return val === null ? { value: undefined, done: true } : { value: encoder.encode(val), done: false };
                        }
                        return { value: encoder.encode(next), done: false };
                    }
                    // Block until cancel() simulates an open idle serial port.
                    return new Promise((resolve) => {
                        cancelResolve = () => resolve({ value: undefined, done: true });
                    });
                },
                async cancel() {
                    if (cancelResolve) cancelResolve();
                },
                releaseLock() {},
            };
        },
    };

    return {
        getInfo: () => ({ usbVendorId, usbProductId }),
        get readable() { return isOpen ? readable : null; },
        get openOptions() { return openOptions; },
        get signals() { return signals; },
        get closedCount() { return closedCount; },
        async open(opts) {
            if (openError) throw openError;
            openOptions = opts;
            isOpen = true;
        },
        async setSignals(s) {
            signals = s;
        },
        async close() {
            isOpen = false;
            closedCount += 1;
        },
    };
}

function makeFakeSerial(ports = [], requestResult = null) {
    const listeners = new Map();
    return {
        async getPorts() { return ports; },
        async requestPort() {
            if (requestResult instanceof Error) throw requestResult;
            return requestResult || ports[0];
        },
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            if (listeners.has(type)) listeners.get(type).delete(fn);
        },
        emit(type, event) {
            if (!listeners.has(type)) return;
            for (const fn of listeners.get(type)) fn(event);
        },
    };
}

test('detects Web Serial availability cleanly', () => {
    assert.equal(isWebSerialSupported(null), false);
    assert.equal(isWebSerialSupported({}), false);
    assert.equal(isWebSerialSupported({ serial: { requestPort() {}, getPorts() {} } }), true);
});

test('identifies E-Seek M280v2 FTDI port and defaults to 9600 baud', () => {
    const port = makeFakePort({ usbVendorId: 0x0403, usbProductId: 0x6001 });
    const info = describeSerialPort(port);
    assert.equal(info.known, true);
    assert.equal(info.defaultBaudRate, 9600);
    assert.match(info.label, /E-Seek|FTDI/i);

    const unknown = describeSerialPort(makeFakePort({ usbVendorId: 0x1234, usbProductId: 0x00ab }));
    assert.equal(unknown.known, false);
    assert.equal(unknown.label, 'USB Serial Scanner (1234:00AB)');
    assert.equal(unknown.defaultBaudRate, DEFAULT_BAUD_RATE);
});

test('selectPreferredPort picks a known ID scanner over unrelated ports', () => {
    const other = makeFakePort({ usbVendorId: 0x9999, usbProductId: 0x0001 });
    const eseek = makeFakePort({ usbVendorId: 0x0403, usbProductId: 0x6001 });
    assert.equal(selectPreferredPort([other, eseek]), eseek);
    assert.equal(selectPreferredPort([other]), other);
    assert.equal(selectPreferredPort([]), null);
});

test('normalizeBaudRate accepts only supported rates', () => {
    for (const r of SUPPORTED_BAUD_RATES) assert.equal(normalizeBaudRate(r), r);
    assert.equal(normalizeBaudRate('115200'), 115200);
    assert.equal(normalizeBaudRate('bogus', 9600), 9600);
    assert.equal(normalizeBaudRate(12345, 9600), 9600);
});

test('classifySerialError distinguishes cancel, permissions-policy block, and busy port', () => {
    const cancelled = classifySerialError(Object.assign(new Error('No port selected'), { name: 'NotFoundError' }));
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.message, '');

    const blocked = classifySerialError(Object.assign(new Error('Access to feature "serial" disallowed by permissions policy'), { name: 'SecurityError' }));
    assert.equal(blocked.cancelled, false);
    assert.match(blocked.message, /Blocked On This Page/i);

    const busy = classifySerialError(Object.assign(new Error('Failed to open serial port'), { name: 'NetworkError' }));
    assert.equal(busy.cancelled, false);
    assert.match(busy.message, /Busy Or Disconnected/i);
});

test('stream accumulator reassembles chunked PDF417 payloads and flushes on ETX or idle pause', async () => {
    const frames = [];
    const acc = createScanStreamAccumulator({
        idleMs: 30,
        onFrame: (f) => frames.push(f),
    });

    // Noise ACK/NAK bytes must be ignored.
    acc.push('\x15');
    acc.push('\x06\r\n');

    // ETX-framed payload flushes immediately without waiting for idle timer.
    acc.push('\x02@\n\x1e\rANSI 636014080001DL00410099');
    acc.push('DLDAQD12345\nDCSDOE\nDACJANE\nDBB01011990\r\x03');
    assert.equal(frames.length, 1);
    const parsed1 = parseAamva(frames[0]);
    assert.equal(parsed1.ok, true);
    assert.equal(parsed1.fields.first_name, 'Jane');
    assert.equal(parsed1.fields.last_name, 'Doe');

    // Unframed multi-chunk stream flushes cleanly after idleMs.
    acc.push('%TXAUSTIN^SMITH$BOB^100 MAIN ST?');
    acc.push(';63601599887766=300519880520?');
    assert.equal(frames.length, 1);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(frames.length, 2);
    const parsed2 = parseAamva(frames[1]);
    assert.equal(parsed2.ok, true);
    assert.equal(parsed2.fields.first_name, 'Bob');
    assert.equal(parsed2.fields.id_state, 'TX');

    acc.dispose();
});

test('createSerialScanner connects, sets 9600 8N1 + DTR/RTS, delivers scans, and disconnects cleanly', async () => {
    const sample = '@\n\x1e\rANSI 636014080001DL00410099DLDAQM280TEST\nDCSSMITH\nDACALEX\nDBB04201991\nDAJNV\r\x03';
    const port = makeFakePort({
        usbVendorId: 0x0403,
        usbProductId: 0x6001,
        chunks: [sample.slice(0, 35), sample.slice(35, 70), sample.slice(70)],
    });
    const serial = makeFakeSerial([port], port);
    const received = [];
    const statuses = [];
    const errors = [];

    const scanner = createSerialScanner({
        serial,
        idleMs: 20,
        onPayload: (p) => received.push(p),
        onStatusChange: (s) => statuses.push(s.status),
        onError: (e) => errors.push(e),
    });

    const res = await scanner.connect();
    assert.equal(res.ok, true);
    assert.deepEqual(port.openOptions, {
        baudRate: 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        flowControl: 'none',
    });
    assert.deepEqual(port.signals, { dataTerminalReady: true, requestToSend: true });

    await new Promise((r) => setTimeout(r, 40));
    assert.equal(received.length, 1);
    const parsed = parseAamva(received[0]);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.fields.first_name, 'Alex');
    assert.equal(parsed.fields.id_number, 'M280TEST');
    assert.equal(errors.length, 0);

    // Hardware unplug event transitions cleanly to disconnected.
    serial.emit('disconnect', { target: port });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(scanner.getState().status, 'disconnected');
    assert.ok(port.closedCount >= 1);

    await scanner.dispose();
});

test('reconnectAuthorized reconnects previously paired scanner without prompting', async () => {
    const port = makeFakePort({ usbVendorId: 0x0403, usbProductId: 0x6001 });
    const serial = makeFakeSerial([port]);
    const scanner = createSerialScanner({ serial, idleMs: 20 });

    const res = await scanner.reconnectAuthorized({ baudRate: 115200 });
    assert.equal(res.ok, true);
    assert.equal(port.openOptions.baudRate, 115200);
    assert.equal(scanner.getState().status, 'connected');

    await scanner.changeBaudRate(9600);
    assert.equal(port.openOptions.baudRate, 9600);
    assert.equal(scanner.getState().baudRate, 9600);

    await scanner.dispose();
});

test('diagnoseRawScanPayload flags wrong-baud garbled bytes without leaking raw text', () => {
    const garbled = '\u00f8\u0080\u00fe\u00fc\u00e0\u00ff\u0081\u0099\u00aa\u00bb\u00cc\u00dd';
    const d1 = diagnoseRawScanPayload(garbled);
    assert.equal(d1.likelyBaudMismatch, true);
    assert.equal(d1.byteLength, garbled.length);
    assert.match(d1.suggestion, /Baud Rate/i);
    assert.ok(!d1.suggestion.includes(garbled));

    const cleanJunk = 'CMD-1996-MEMBER-CARD-CODE';
    const d2 = diagnoseRawScanPayload(cleanJunk);
    assert.equal(d2.likelyBaudMismatch, false);
    assert.match(d2.suggestion, /Not Recognized As An ID/i);
    assert.ok(!d2.suggestion.includes(cleanJunk));
});

test('createSharedSerialSession shares one port across surfaces and routes scans by priority', async () => {
    let resolveSecond = null;
    const secondChunk = new Promise((r) => { resolveSecond = r; });
    const scan1 = '@\n\x1e\rANSI 636014080001DL00410099DLDAQFIRST1\nDCSDOE\nDACJANE\nDBB01011990\r\x03';
    const scan2 = '@\n\x1e\rANSI 636014080001DL00410099DLDAQSECOND2\nDCSSMITH\nDACBOB\nDBB02021988\r\x03';

    const port = makeFakePort({
        usbVendorId: 0x0403,
        usbProductId: 0x6001,
        chunks: [scan1, () => secondChunk],
    });
    const serial = makeFakeSerial([port], port);
    const session = createSharedSerialSession({ serial, idleMs: 20 });

    const pagePayloads = [];
    const modalPayloads = [];
    const pageStatuses = [];
    const modalStatuses = [];

    // Page subscribes at priority 1, modal subscribes at priority 10.
    const unsubPage = session.subscribe({
        priority: 1,
        onPayload: (p) => pagePayloads.push(p),
        onStatusChange: (s) => pageStatuses.push(s.status),
    });
    const unsubModal = session.subscribe({
        priority: 10,
        onPayload: (p) => modalPayloads.push(p),
        onStatusChange: (s) => modalStatuses.push(s.status),
    });

    await session.connect();
    await new Promise((r) => setTimeout(r, 30));

    // Scan 1 must go ONLY to the high-priority modal subscriber, not the page behind it.
    assert.equal(modalPayloads.length, 1);
    assert.equal(pagePayloads.length, 0);
    assert.equal(parseAamva(modalPayloads[0]).fields.id_number, 'FIRST1');
    assert.equal(session.getLastActivity().likelyBaudMismatch, false);

    // Reconnecting while already connected reuses the open port cleanly (no Port Is Busy).
    const reused = await session.reconnectAuthorized();
    assert.equal(reused.ok, true);
    assert.equal(reused.reused, true);

    // Closing the modal unsubscribes it WITHOUT disconnecting the hardware port.
    unsubModal();
    assert.equal(session.getState().status, 'connected');
    assert.equal(port.closedCount, 0);

    // Scan 2 now routes to the Members page subscriber at priority 1.
    resolveSecond(scan2);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(pagePayloads.length, 1);
    assert.equal(parseAamva(pagePayloads[0]).fields.id_number, 'SECOND2');
    assert.equal(modalPayloads.length, 1);

    unsubPage();
    await session.dispose();
});

test('E-Seek NR0/NR1/ND no-read codes and TXPING ACK handshake work end-to-end', async () => {
    const frames = [];
    const acc = createScanStreamAccumulator({ onFrame: (f) => frames.push(f), idleMs: 20 });
    acc.push('NR0\r');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(frames.length, 1);
    const diag = diagnoseRawScanPayload(frames[0]);
    assert.equal(diag.isNoRead, true);
    assert.match(diag.suggestion, /Barcode Slot Could Not Read/i);

    const magDiag = diagnoseRawScanPayload('ND');
    assert.equal(magDiag.isNoRead, true);
    assert.match(magDiag.suggestion, /MagStripe/i);
    acc.dispose();

    // Ping handshake: host writes \x01<TXPING:>\x04 -> E-Seek replies ACK (0x06)
    let readCtrl = null;
    const written = [];
    const pingPort = {
        getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
        readable: null,
        writable: {
            getWriter: () => ({
                write: async (bytes) => {
                    written.push(new TextDecoder().decode(bytes));
                    if (readCtrl) readCtrl.enqueue(new Uint8Array([0x06]));
                },
                releaseLock: () => {},
            }),
        },
        open: async () => {
            pingPort.readable = new ReadableStream({ start(c) { readCtrl = c; } });
        },
        close: async () => { pingPort.readable = null; },
    };
    const pingSerial = makeFakeSerial([pingPort], pingPort);
    const scanner = createSerialScanner({ serial: pingSerial, idleMs: 20 });
    await scanner.connect();
    const res = await scanner.pingESeek(300);
    assert.equal(res.ok, true);
    assert.equal(res.ack, true);
    assert.equal(written[0], '\x01<TXPING:>\x04');
    await scanner.dispose();
});

test('reconnectAuthorized stays silent when a previously authorized port is busy/disconnected and skips reopening an active port', async () => {
    const busyPort = {
        getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
        readable: null,
        open: async () => {
            const err = new Error('Failed to open serial port.');
            err.name = 'NetworkError';
            throw err;
        },
        close: async () => {},
    };
    const errors = [];
    const serial = makeFakeSerial([busyPort], busyPort);
    const scanner = createSerialScanner({
        serial,
        onError: (msg) => errors.push(msg),
    });

    // Silent background auto-reconnect must NOT surface a red error toast
    const autoRes = await scanner.reconnectAuthorized();
    assert.equal(autoRes.ok, false);
    assert.deepEqual(errors, []);

    // Explicit user connect() STILL reports the actionable error message
    const manualRes = await scanner.connect();
    assert.equal(manualRes.ok, false);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Scanner Port Is Busy Or Disconnected/);
    await scanner.dispose();
});
