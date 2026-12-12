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
    createScanStreamAccumulator,
    createSerialScanner,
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
