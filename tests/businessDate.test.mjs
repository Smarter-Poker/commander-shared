// The venue business date (2026-11-28). Commander stamped close_date,
// shift_date, rotation_date and every "today" with the UTC calendar date,
// which is already tomorrow from 6 PM Central. These pin the replacement.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToKey, businessDateKey, businessDayRange, businessDayStartISO, diffDaysKeys, endOfMonthKey,
  endOfYearKey, formatDateKey, isDateKey, normalizeRolloverHour, parseDateKey, startOfWeekKey,
  toDateTimeLocalValue, venueTimeZone, yearOfKey, zonedTimeToDate,
} from '../src/lib/commander/businessDate.js';

test('an evening in Central is still today in Central, tomorrow in UTC', () => {
  const at = new Date('2026-11-28T03:30:00Z'); // 9:30 PM CST Nov 27
  assert.equal(businessDateKey(at, 'America/Chicago'), '2026-11-27');
  assert.equal(businessDateKey(at, 'America/New_York'), '2026-11-27'); // 10:30 PM EST
  assert.equal(businessDateKey(at, 'UTC'), '2026-11-28');
  const later = new Date('2026-11-28T05:30:00Z'); // 12:30 AM EST, 11:30 PM CST
  assert.equal(businessDateKey(later, 'America/New_York'), '2026-11-28');
  assert.equal(businessDateKey(later, 'America/Chicago'), '2026-11-27');
});

test('day ranges are local midnight to local midnight, across DST', () => {
  assert.deepEqual(businessDayRange('2026-11-27', 'America/Chicago'),
    { start: '2026-11-27T06:00:00.000Z', end: '2026-11-28T06:00:00.000Z' });
  assert.deepEqual(businessDayRange('2026-03-08', 'America/Chicago'),
    { start: '2026-03-08T06:00:00.000Z', end: '2026-03-09T05:00:00.000Z' });
  assert.deepEqual(businessDayRange('2026-11-01', 'America/Chicago'),
    { start: '2026-11-01T05:00:00.000Z', end: '2026-11-02T06:00:00.000Z' });
  assert.deepEqual(businessDayRange('2026-07-04', 'America/Phoenix'),
    { start: '2026-07-04T07:00:00.000Z', end: '2026-07-05T07:00:00.000Z' });
  assert.equal(zonedTimeToDate('2026-03-08', 'America/Chicago', 2, 30).toISOString(), '2026-03-08T08:30:00.000Z');
  assert.equal(zonedTimeToDate('2026-11-01', 'America/Chicago', 1, 30).toISOString(), '2026-11-01T06:30:00.000Z');
});

test('venue zone: timezone, else state, else Central', () => {
  assert.equal(venueTimeZone({ timezone: 'America/Denver', state: 'TX' }), 'America/Denver');
  assert.equal(venueTimeZone({ timezone: null, state: 'fl' }), 'America/New_York');
  assert.equal(venueTimeZone({ timezone: 'Not/AZone', state: 'AZ' }), 'America/Phoenix');
  assert.equal(venueTimeZone({ timezone: null, state: 'Tour' }), 'America/Chicago');
  assert.equal(venueTimeZone(null), 'America/Chicago');
});

test('date keys step, compare and print without zone drift', () => {
  assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysToKey('2026-03-01', -1), '2026-02-28');
  assert.equal(diffDaysKeys('2026-03-07', '2026-03-09'), 2);
  assert.equal(startOfWeekKey('2026-11-28', 0), '2026-11-22');
  assert.equal(endOfMonthKey('2028-02-10'), '2028-02-29');
  assert.equal(endOfYearKey('2026-05-05'), '2026-12-31');
  assert.equal(yearOfKey('2026-01-01'), 2026);
  assert.equal(isDateKey('2026-02-30'), false);
  assert.equal(formatDateKey('2026-01-01', { month: 'long', day: 'numeric', year: 'numeric' }), 'January 1, 2026');
  const noon = parseDateKey('2026-01-01');
  assert.equal(noon.getFullYear(), 2026);
  assert.equal(noon.getDate(), 1);
  assert.equal(toDateTimeLocalValue(new Date(2026, 10, 28, 19, 5)), '2026-11-28T19:05');
});

test('rolloverHour shifts early-morning instants to the prior business day', () => {
  assert.equal(normalizeRolloverHour(4), 4);
  assert.equal(normalizeRolloverHour(-1), 0);
  assert.equal(normalizeRolloverHour(24), 0);
  assert.equal(normalizeRolloverHour(null), 0);
  // 2:30 AM CST on Nov 28 = 08:30Z -> still Nov 27 when rolloverHour is 4, Nov 28 at 0
  const twoThirtyAm = new Date('2026-11-28T08:30:00Z');
  assert.equal(businessDateKey(twoThirtyAm, 'America/Chicago', 0), '2026-11-28');
  assert.equal(businessDateKey(twoThirtyAm, 'America/Chicago', 4), '2026-11-27');
  // 4:00 AM CST on Nov 28 = 10:00Z -> rolls over to Nov 28
  const fourAm = new Date('2026-11-28T10:00:00Z');
  assert.equal(businessDateKey(fourAm, 'America/Chicago', 4), '2026-11-28');
  assert.deepEqual(businessDayRange('2026-11-27', 'America/Chicago', 4),
    { start: '2026-11-27T10:00:00.000Z', end: '2026-11-28T10:00:00.000Z' });
  assert.equal(businessDayStartISO(twoThirtyAm, 'America/Chicago', 4), '2026-11-27T10:00:00.000Z');
});

// Preset report windows start on a business-day boundary (2026-12-11).
import { reportRangeStartISO, REPORT_RANGE_DAYS } from '../src/lib/commander/businessDate.js';

test('preset report windows begin at the start of a venue business day', () => {
  const now = new Date('2026-12-11T21:00:00Z'); // 3 PM CST Friday Dec 11
  assert.equal(reportRangeStartISO('today', 'America/Chicago', now), '2026-12-11T06:00:00.000Z');
  assert.equal(reportRangeStartISO('week', 'America/Chicago', now), '2026-12-05T06:00:00.000Z');
  assert.equal(reportRangeStartISO('month', 'America/Chicago', now), '2026-11-12T06:00:00.000Z');
  assert.equal(reportRangeStartISO('quarter', 'America/Chicago', now), '2026-09-13T05:00:00.000Z'); // CDT then
  assert.deepEqual(REPORT_RANGE_DAYS, { today: 1, week: 7, month: 30, quarter: 90 });
});

test('a preset window honours the venue rollover hour and an unknown range is today', () => {
  const lateNight = new Date('2026-12-12T08:30:00Z'); // 2:30 AM CST Sat, before a 4 AM rollover
  assert.equal(reportRangeStartISO('week', 'America/Chicago', lateNight, 4), '2026-12-05T10:00:00.000Z');
  assert.equal(reportRangeStartISO('nonsense', 'America/Chicago', lateNight, 4), '2026-12-11T10:00:00.000Z');
});

test('a 7-day window is the same at 9 AM and 11 PM on one business day', () => {
  const morning = reportRangeStartISO('week', 'America/New_York', new Date('2026-07-01T13:00:00Z'));
  const night = reportRangeStartISO('week', 'America/New_York', new Date('2026-07-02T03:00:00Z'));
  assert.equal(morning, night);
  assert.equal(morning, '2026-06-25T04:00:00.000Z');
});
