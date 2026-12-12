// Owner rule: the Smarter.Poker palette is blues, silvers, white, black and
// red. Orange, amber, yellow, gold, green, purple and pink are not approved.
// The Drawing promotion type and the leaderboard medals used orange and
// amber-brown until 2026-12-11.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const OFF_PALETTE = /#(F97316|FB923C|EA580C|9A3412|92400E|B45309|D97706|F59E0B|FBBF24|EAB308|FACC15|22C55E|16A34A|10B981|A855F7|8B5CF6|EC4899|DB2777)\b/i;
const FILES = [
  'src/components/commander/promotions/PromotionCard.jsx',
  'src/components/commander/promotions/PromotionBuilder.jsx',
  'src/components/commander/leaderboards/LeaderboardDisplay.jsx',
];

for (const file of FILES) {
  test(`${file} uses only approved palette colours`, () => {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const hit = src.match(OFF_PALETTE);
    assert.equal(hit, null, `${file} contains off-palette colour ${hit && hit[0]}`);
  });
}
