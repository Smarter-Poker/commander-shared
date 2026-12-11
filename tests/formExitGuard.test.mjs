import assert from 'node:assert/strict';
import test from 'node:test';
import { installFormExitGuard } from '../src/hooks/formExitGuard.mjs';

test('dirty form blocks a route, restores a cancelled back traversal, and cleans up listeners', () => {
    const location = { href: 'https://example.test/members' };
    const navigation = { currentEntry: { index: 2 } };
    const listeners = new Map();
    const steps = [];
    const win = {
        location, navigation, history: { state: {}, go: distance => steps.push(distance) },
        addEventListener: (name, fn) => listeners.set(name, fn),
        removeEventListener: name => listeners.delete(name),
    };
    const events = {
        on: (name, fn) => listeners.set(name, fn), off: name => listeners.delete(name),
        emit: (name, err) => assert.ok(name === 'routeChangeError' && err.cancelled),
    };
    let allowed = false;
    const remove = installFormExitGuard(win, events, () => allowed);
    const route = listeners.get('beforeHistoryChange');
    assert.throws(() => route('https://example.test/other', {}), { cancelled: true });
    assert.deepEqual(steps, []);
    location.href = 'https://example.test/other';
    navigation.currentEntry.index = 1;
    assert.throws(() => route('https://example.test/other', {}), { cancelled: true });
    assert.deepEqual(steps, [1]);
    location.href = 'https://example.test/members';
    navigation.currentEntry.index = 2;
    route('https://example.test/members', {});
    allowed = true;
    route('https://example.test/other', {});
    remove();
    assert.equal(listeners.size, 0);
});
