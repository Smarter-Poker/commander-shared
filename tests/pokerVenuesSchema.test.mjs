import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  POKER_VENUES_COLUMNS,
  POKER_VENUES_COLUMN_SET,
  KNOWN_PHANTOM_POKER_VENUES_COLUMNS,
  VENUE_PROFILE_SELECT,
  ALLOWED_VENUE_PROFILE_FIELDS,
  VENUE_HOURS_LIMITS,
  validateVenueProfileHours,
  normalizeVenueProfilePatch,
  formatVenueProfile,
} from '../src/lib/commander/pokerVenuesSchema.js';

describe('pokerVenuesSchema shared contract', () => {
  it('excludes known phantom columns and validates all select/write fields against installed columns', () => {
    assert.ok(POKER_VENUES_COLUMNS.length >= 80);
    for (const phantom of KNOWN_PHANTOM_POKER_VENUES_COLUMNS) {
      assert.equal(POKER_VENUES_COLUMN_SET.has(phantom), false, `${phantom} must not be in POKER_VENUES_COLUMN_SET`);
    }
    for (const col of VENUE_PROFILE_SELECT.split(',').map((s) => s.trim())) {
      assert.equal(POKER_VENUES_COLUMN_SET.has(col), true, `VENUE_PROFILE_SELECT has unknown column ${col}`);
    }
    for (const field of ALLOWED_VENUE_PROFILE_FIELDS) {
      assert.equal(POKER_VENUES_COLUMN_SET.has(field), true, `ALLOWED_VENUE_PROFILE_FIELDS has unknown field ${field}`);
    }
  });

  it('validates operating hours length bounds matching DB VARCHAR(50) and display 80-char caps', () => {
    assert.equal(validateVenueProfileHours({ hours: 'Daily 10:00 AM - 4:00 AM' }), null);
    assert.equal(validateVenueProfileHours({ hours_weekday: '24/7', hours_weekend: '24/7' }), null);
    assert.match(
      validateVenueProfileHours({ hours: 'x'.repeat(VENUE_HOURS_LIMITS.hours + 1) }),
      /80 Characters Or Fewer/
    );
    assert.match(
      validateVenueProfileHours({ hours_of_operation: 'x'.repeat(VENUE_HOURS_LIMITS.hours + 1) }),
      /80 Characters Or Fewer/
    );
    assert.match(
      validateVenueProfileHours({ hours_weekday: 'x'.repeat(VENUE_HOURS_LIMITS.hours_weekday + 1) }),
      /50 Characters Or Fewer/
    );
    assert.match(
      validateVenueProfileHours({ hours_weekend: 'x'.repeat(VENUE_HOURS_LIMITS.hours_weekend + 1) }),
      /50 Characters Or Fewer/
    );
    assert.match(validateVenueProfileHours({ hours: 12345 }), /Must Be Text/);
  });

  it('normalizes venue profile patch, strips unknown keys, and maps legacy hours_of_operation -> hours', () => {
    const patch = normalizeVenueProfilePatch({
      name: '  Club JAQK  ',
      hours_of_operation: '  10am - 2am  ',
      created_at: '2026-01-01',
      injected: 'bad',
    });
    assert.deepEqual(patch, { name: 'Club JAQK', hours: '10am - 2am' });
    assert.equal('hours_of_operation' in patch, false);
    assert.equal('created_at' in patch, false);
  });

  it('formats venue profile falling back to hours_weekday when general hours is null', () => {
    const formatted = formatVenueProfile({ id: 1, name: 'Test', hours: null, hours_weekday: '10am - 2am' }, 1);
    assert.equal(formatted.hours, '10am - 2am');
    assert.equal(formatted.hours_of_operation, '10am - 2am');
  });
});
