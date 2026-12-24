import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBustToCashConversionOffer, buildTaxComplianceFormsSummary } from '../src/lib/commander/tournamentOperationsWave4.js';

const pass = (payoutAmount) => buildBustToCashConversionOffer({
  tournament: { id: 't1', buyin_amount: 900, buyin_fee: 100 },
  bustedEntry: { id: 'e1', player_name: 'A' }, finishPosition: 2, payoutAmount,
}).express_payout_pass;

test('a net of exactly $5,000 needs a W-2G, a dollar less does not', () => {
  assert.equal(pass(6000).w2g_required, true);
  assert.equal(pass(5999).w2g_required, false);
});

test('backup withholding is on the full winnings', () => {
  const at = buildTaxComplianceFormsSummary({ grossPayout: 6000, buyinCost: 1000, tinProvided: false });
  const text = JSON.stringify(at);
  assert.match(text, /"form_type":"W-2G"/);
  assert.match(text, /:1440[,}]/);
  assert.doesNotMatch(JSON.stringify(buildTaxComplianceFormsSummary({ grossPayout: 5999, buyinCost: 1000, tinProvided: false })), /"form_type":"W-2G"/);
});
