import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSmsNumberSuppressed,
  isTwilioConfigured,
  sendSMS,
  smsStatusCallbackUrl,
} from '../src/lib/commander/twilio.js';

const TEST_ACCOUNT = { TWILIO_ACCOUNT_SID: 'AC_FIXTURE', TWILIO_AUTH_TOKEN: 'fixture-token' };

async function withTwilioEnv(values, run) {
  const names = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'TWILIO_MESSAGING_SERVICE_SID'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  try {
    for (const name of names) {
      if (values[name] === undefined) delete process.env[name];
      else process.env[name] = values[name];
    }
    return await run();
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
}

function fakeSmsClient() {
  const sent = [];
  return {
    sent,
    client: { messages: { create: async payload => {
      sent.push(payload);
      return { sid: 'SM_FIXTURE', status: 'queued' };
    } } },
  };
}

test('Messaging Service-only configuration is ready and sends through that service with a delivery callback', async () => {
  await withTwilioEnv({ ...TEST_ACCOUNT, TWILIO_MESSAGING_SERVICE_SID: ' MG_FIXTURE ' }, async () => {
    const { client, sent } = fakeSmsClient();
    assert.equal(isTwilioConfigured(), true);
    const result = await sendSMS('2025550108', 'Seat ready', { client, isSuppressed: async () => false });
    assert.deepEqual(result, { success: true, messageId: 'SM_FIXTURE', status: 'queued' });
    assert.deepEqual(sent, [{
      to: '+12025550108', body: 'Seat ready', messagingServiceSid: 'MG_FIXTURE',
      statusCallback: smsStatusCallbackUrl(),
    }]);
  });
});

test('phone-only configuration retains the sender-number fallback', async () => {
  await withTwilioEnv({ ...TEST_ACCOUNT, TWILIO_PHONE_NUMBER: ' +12025550109 ' }, async () => {
    const { client, sent } = fakeSmsClient();
    assert.equal(isTwilioConfigured(), true);
    assert.equal((await sendSMS('2025550108', 'Seat ready', { client, isSuppressed: async () => false })).success, true);
    assert.deepEqual(sent, [{
      to: '+12025550108', body: 'Seat ready', from: '+12025550109',
      statusCallback: smsStatusCallbackUrl(),
    }]);
  });
});

test('the configured service takes precedence over its phone fallback, while explicit senders remain supported', async () => {
  await withTwilioEnv({ ...TEST_ACCOUNT, TWILIO_MESSAGING_SERVICE_SID: 'MG_DEFAULT', TWILIO_PHONE_NUMBER: '+12025550109' }, async () => {
    const { client, sent } = fakeSmsClient();
    const allowed = { client, isSuppressed: async () => false };
    await sendSMS('2025550108', 'Default', allowed);
    await sendSMS('2025550108', 'Explicit phone', { ...allowed, from: '+12025550110' });
    await sendSMS('2025550108', 'Explicit service', { ...allowed, messagingServiceSid: 'MG_EXPLICIT' });
    assert.equal(sent[0].messagingServiceSid, 'MG_DEFAULT');
    assert.equal(Object.hasOwn(sent[0], 'from'), false);
    assert.equal(sent[1].from, '+12025550110');
    assert.equal(Object.hasOwn(sent[1], 'messagingServiceSid'), false);
    assert.equal(sent[2].messagingServiceSid, 'MG_EXPLICIT');
    assert.equal(Object.hasOwn(sent[2], 'from'), false);
  });
});

test('missing credentials or sender are not ready, and a missing sender never calls the provider', async () => {
  const cases = [
    {},
    { ...TEST_ACCOUNT },
    { ...TEST_ACCOUNT, TWILIO_PHONE_NUMBER: ' ', TWILIO_MESSAGING_SERVICE_SID: ' ' },
    { TWILIO_ACCOUNT_SID: 'AC_FIXTURE', TWILIO_MESSAGING_SERVICE_SID: 'MG_FIXTURE' },
    { TWILIO_AUTH_TOKEN: 'fixture-token', TWILIO_PHONE_NUMBER: '+12025550109' },
  ];
  for (const env of cases) {
    await withTwilioEnv(env, async () => { assert.equal(isTwilioConfigured(), false); });
  }
  await withTwilioEnv(TEST_ACCOUNT, async () => {
    const { client, sent } = fakeSmsClient();
    const result = await sendSMS('2025550108', 'Do not send', { client, isSuppressed: async () => false });
    assert.equal(result.success, false);
    assert.match(result.reason, /not configured/i);
    assert.equal(sent.length, 0);
  });
});

test('service-only sends still honor suppression and preserve provider failures', async () => {
  await withTwilioEnv({ ...TEST_ACCOUNT, TWILIO_MESSAGING_SERVICE_SID: 'MG_FIXTURE' }, async () => {
    let attempts = 0;
    const client = { messages: { create: async () => {
      attempts += 1;
      throw new Error('Fixture provider rejected this request');
    } } };
    const blocked = await sendSMS('2025550108', 'Suppressed', { client, isSuppressed: async () => true });
    assert.equal(blocked.suppressed, true);
    assert.equal(attempts, 0);
    const rejected = await sendSMS('2025550108', 'Rejected', { client, isSuppressed: async () => false });
    assert.equal(rejected.success, false);
    assert.equal(rejected.reason, 'Fixture provider rejected this request');
    assert.equal(attempts, 1);
  });
});

test('smsStatusCallbackUrl defaults to canonical smarter.poker Twilio status webhook', () => {
  const prevCb = process.env.TWILIO_STATUS_CALLBACK_URL;
  const prevSite = process.env.NEXT_PUBLIC_SITE_URL;
  try {
    delete process.env.TWILIO_STATUS_CALLBACK_URL;
    delete process.env.NEXT_PUBLIC_SITE_URL;
    assert.equal(smsStatusCallbackUrl(), 'https://smarter.poker/api/webhooks/twilio/sms-status');

    process.env.NEXT_PUBLIC_SITE_URL = 'https://staging.smarter.poker/';
    assert.equal(smsStatusCallbackUrl(), 'https://staging.smarter.poker/api/webhooks/twilio/sms-status');

    process.env.TWILIO_STATUS_CALLBACK_URL = 'https://custom.example/hook';
    assert.equal(smsStatusCallbackUrl(), 'https://custom.example/hook');
  } finally {
    if (prevCb === undefined) delete process.env.TWILIO_STATUS_CALLBACK_URL;
    else process.env.TWILIO_STATUS_CALLBACK_URL = prevCb;
    if (prevSite === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = prevSite;
  }
});

test('isSmsNumberSuppressed queries public.fn_sms_number_is_suppressed via sb or REST', async () => {
  const calls = [];
  const sb = {
    async rpc(name, params) {
      calls.push({ name, params });
      return { data: true, error: null };
    },
  };
  assert.equal(await isSmsNumberSuppressed('(555) 123-4567', { sb }), true);
  assert.deepEqual(calls, [{ name: 'fn_sms_number_is_suppressed', params: { p_phone: '+15551234567' } }]);

  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
    let fetchedUrl = null;
    let fetchedBody = null;
    const fetchImpl = async (url, init) => {
      fetchedUrl = url;
      fetchedBody = JSON.parse(init.body);
      return { ok: true, json: async () => true };
    };
    assert.equal(await isSmsNumberSuppressed('5551234567', { fetchImpl }), true);
    assert.equal(fetchedUrl, 'https://example.supabase.co/rest/v1/rpc/fn_sms_number_is_suppressed');
    assert.deepEqual(fetchedBody, { p_phone: '+15551234567' });
  } finally {
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey;
  }
});

test('sendSMS refuses permanently carrier-suppressed numbers before dialing Twilio and attaches statusCallback on allowed sends', async () => {
  const sent = [];
  const fakeClient = {
    messages: {
      async create(payload) {
        sent.push(payload);
        return { sid: 'SM_TEST_1', status: 'queued' };
      },
    },
  };

  const blocked = await sendSMS('5551234567', 'Seat open', {
    client: fakeClient,
    from: '+15550000000',
    isSuppressed: async () => true,
  });
  assert.equal(blocked.success, false);
  assert.equal(blocked.suppressed, true);
  assert.equal(sent.length, 0);

  const allowed = await sendSMS('5551234567', 'Seat open', {
    client: fakeClient,
    from: '+15550000000',
    isSuppressed: async () => false,
  });
  assert.equal(allowed.success, true);
  assert.equal(allowed.messageId, 'SM_TEST_1');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '+15551234567');
  assert.equal(sent[0].statusCallback, smsStatusCallbackUrl());
});
