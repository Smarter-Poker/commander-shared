import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSmsNumberSuppressed,
  sendSMS,
  smsStatusCallbackUrl,
} from '../src/lib/commander/twilio.js';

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
