/**
 * 2026-12-19: Club Commander holds no Twilio credentials by design, so every
 * text it sends through sendSMS must reach the World Hub's signed
 * `commander-sms` relay. Before this, sendSMS answered "Twilio not
 * configured" on Commander and texted nobody.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  isTwilioConfigured,
  mintSmsRelayTicket,
  sendSMS,
  smsRelayUrl,
  smsTransport,
} from '../src/lib/commander/twilio.js';

const RELAY_ENV = { SUPABASE_JWT_SECRET: 'test-secret' };
const notSuppressed = async () => false;

test('the relay ticket is the vector pinned in Commander and the World Hub', async () => {
  const body = '{"to":"+15551234567"}';
  const digest = crypto.createHash('sha256').update(body).digest('hex');
  const expected = crypto.createHmac('sha256', 'test-secret').update(`commander-sms|1800000000000|${digest}`).digest('hex');
  assert.equal(await mintSmsRelayTicket('test-secret', body, 1800000000000), `r1.1800000000000.${expected}`);
});

test('transport: direct with an account and sender, relay with only the shared secret, otherwise none', () => {
  assert.equal(smsTransport({ TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_PHONE_NUMBER: '+12025550100', SUPABASE_JWT_SECRET: 's' }), 'direct');
  assert.equal(smsTransport({ TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', SUPABASE_JWT_SECRET: 's' }), 'relay');
  assert.equal(smsTransport(RELAY_ENV), 'relay');
  assert.equal(smsTransport({}), null);
  assert.equal(isTwilioConfigured(RELAY_ENV), true);
  assert.equal(isTwilioConfigured({}), false);
});

test('relay url defaults to the World Hub and honours an explicit override', () => {
  assert.equal(smsRelayUrl({}), 'https://smarter.poker/api/internal/commander-sms');
  assert.equal(smsRelayUrl({ NEXT_PUBLIC_HUB_URL: 'https://hub.example/' }), 'https://hub.example/api/internal/commander-sms');
  assert.equal(smsRelayUrl({ COMMANDER_SMS_RELAY_URL: 'https://relay.example/x' }), 'https://relay.example/x');
});

test('without Twilio credentials sendSMS signs the text to the relay and reports its sid', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ ok: true, sid: 'SM_RELAY', status: 'queued' }) };
  };
  const result = await sendSMS('2025550108', 'Your Seat Is Open', { env: RELAY_ENV, fetchImpl, isSuppressed: notSuppressed });
  assert.deepEqual(result, { success: true, messageId: 'SM_RELAY', status: 'queued', transport: 'relay' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://smarter.poker/api/internal/commander-sms');
  const { payload } = JSON.parse(calls[0].init.body);
  assert.deepEqual(JSON.parse(payload), { to: '+12025550108', body: 'Your Seat Is Open' });
  const ticket = calls[0].init.headers['X-Relay-Ticket'];
  const [, ts] = ticket.split('.');
  assert.equal(ticket, await mintSmsRelayTicket('test-secret', payload, Number(ts)));
});

test('a relay refusal is a failure, a suppressed number says so, and an unreachable relay never throws', async () => {
  const suppressed = await sendSMS('2025550108', 'x', {
    env: RELAY_ENV, isSuppressed: notSuppressed,
    fetchImpl: async () => ({ ok: false, status: 422, json: async () => ({ ok: false, suppressed: true, error: 'Recipient Opted Out Of SMS' }) }),
  });
  assert.equal(suppressed.success, false);
  assert.equal(suppressed.suppressed, true);

  const refused = await sendSMS('2025550108', 'x', {
    env: RELAY_ENV, isSuppressed: notSuppressed,
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ ok: false, reason: 'twilio_account_unavailable', code: 20003 }) }),
  });
  assert.equal(refused.success, false);
  assert.equal(refused.relayReason, 'twilio_account_unavailable');

  const down = await sendSMS('2025550108', 'x', {
    env: RELAY_ENV, isSuppressed: notSuppressed,
    fetchImpl: async () => { throw new Error('ECONNRESET'); },
  });
  assert.deepEqual(down, { success: false, reason: 'SMS relay unreachable', transport: 'relay' });
});

test('with neither credentials nor the shared secret nothing is sent', async () => {
  let called = false;
  const result = await sendSMS('2025550108', 'x', { env: {}, isSuppressed: notSuppressed, fetchImpl: async () => { called = true; } });
  assert.equal(result.success, false);
  assert.equal(called, false);
});
