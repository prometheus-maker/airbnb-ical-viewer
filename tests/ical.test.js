// Unit tests for ical.js (parser, overlap checker, CSV export). Run: node --test tests/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const core = require('../ical.js');

const FIX = path.join(__dirname, 'fixtures');
const fixture = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const crlf = (s) => s.trim().split('\n').map((l) => (l.startsWith('  ') ? ' ' + l.slice(2) : l)).join('\r\n') + '\r\n';
const cal = (...events) => 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' + events.join('') + 'END:VCALENDAR\r\n';
const vev = (...lines) => 'BEGIN:VEVENT\r\n' + lines.join('\r\n') + '\r\nEND:VEVENT\r\n';
const nightsOf = (r) => r.stays.map((s) => [s.start, s.end, s.nights]);

// ---------- basics ----------
test('unfold joins continuation lines (CRLF/LF + space/tab) and strips BOM', () => {
  assert.equal(core.unfold('A:one\r\n two\r\nB:x'), 'A:onetwo\nB:x');
  assert.equal(core.unfold('A:one\n\ttwo'), 'A:onetwo');
  assert.equal(core.unfold('\uFEFFA:one\rB:x'), 'A:one\nB:x');
});

test('parseLine handles params, quoted values and colons in values', () => {
  assert.deepEqual(core.parseLine('DTSTART;VALUE=DATE:20270705'), { name: 'DTSTART', params: { VALUE: 'DATE' }, value: '20270705' });
  assert.deepEqual(core.parseLine('DTSTART;TZID="America/New_York":20270705T150000').params, { TZID: 'America/New_York' });
  assert.equal(core.parseLine('DESCRIPTION:Reservation URL: https://x.y/z').value, 'Reservation URL: https://x.y/z');
  assert.equal(core.parseLine('garbage'), null);
  assert.equal(core.parseLine('dtstart;value=date:20270705').name, 'DTSTART');
});

// ---------- platform samples ----------
test('Airbnb sample: all-day stays, DTEND exclusive, folded DESCRIPTION, nested VALARM ignored', () => {
  const r = core.parseIcal(fixture('airbnb.ics'), { tz: 'Europe/London' });
  assert.equal(r.ok, true);
  assert.equal(r.events, 2);
  assert.equal(r.skipped, 0);
  assert.deepEqual(nightsOf(r), [['2027-01-09', '2027-01-13', 4], ['2027-01-22', '2027-01-26', 4]]);
  assert.deepEqual(r.ranges, [['2027-01-09', '2027-01-13'], ['2027-01-22', '2027-01-26']]);
  // stays only carry dates and nights: no guest names or summaries leak into the result
  assert.deepEqual(Object.keys(r.stays[0]).sort(), ['end', 'nights', 'start']);
});

test('Booking.com sample: UTC timed stay (check-in 15:00, check-out 10:00) and CLOSED all-day block', () => {
  for (const tz of ['Europe/London', 'America/New_York', 'UTC']) {
    const r = core.parseIcal(fixture('booking.ics'), { tz });
    assert.equal(r.ok, true);
    assert.equal(r.events, 2);
    assert.deepEqual(nightsOf(r), [['2027-01-11', '2027-01-15', 4], ['2027-01-27', '2027-01-30', 3]], tz);
  }
});

test('Vrbo sample: TZID timed stay, all-day block, cancelled/free skipped, DURATION, RRULE first date only', () => {
  const r = core.parseIcal(fixture('vrbo.ics'), { tz: 'Europe/London' });
  assert.equal(r.ok, true);
  assert.equal(r.events, 6);
  assert.equal(r.skipped, 2);
  assert.deepEqual(nightsOf(r), [
    ['2027-02-05', '2027-02-09', 4], // TZID=America/New_York 15:00 in, 10:00 out
    ['2027-02-12', '2027-02-15', 3], // Blocked all-day
    ['2027-03-01', '2027-03-04', 3], // DURATION:P3D
    ['2027-03-10', '2027-03-12', 2], // RRULE counted once at its first date
  ]);
});

// ---------- all-day rules ----------
test('all-day DTEND is exclusive and gives nights = DTEND - DTSTART', () => {
  const r = core.parseIcal(cal(vev('DTSTART;VALUE=DATE:20270705', 'DTEND;VALUE=DATE:20270712')), { tz: 'UTC' });
  assert.deepEqual(nightsOf(r), [['2027-07-05', '2027-07-12', 7]]);
});

test('all-day event with a non-midnight timed DTEND takes that extra day; midnight does not', () => {
  const a = core.parseIcal(cal(vev('DTSTART;VALUE=DATE:20270705', 'DTEND:20270706T180000')), { tz: 'UTC' });
  assert.deepEqual(nightsOf(a), [['2027-07-05', '2027-07-07', 2]]);
  const b = core.parseIcal(cal(vev('DTSTART;VALUE=DATE:20270705', 'DTEND:20270706T000000')), { tz: 'UTC' });
  assert.deepEqual(nightsOf(b), [['2027-07-05', '2027-07-06', 1]]);
});

test('missing DTEND, equal dates or DTEND before DTSTART give one night', () => {
  const r = core.parseIcal(cal(
    vev('DTSTART;VALUE=DATE:20270705'),
    vev('DTSTART;VALUE=DATE:20270706', 'DTEND;VALUE=DATE:20270706'),
    vev('DTSTART;VALUE=DATE:20270707', 'DTEND;VALUE=DATE:20270701'),
  ), { tz: 'UTC' });
  assert.deepEqual(nightsOf(r), [
    ['2027-07-05', '2027-07-06', 1],
    ['2027-07-06', '2027-07-07', 1],
    ['2027-07-07', '2027-07-08', 1],
  ]);
  assert.equal(r.skipped, 0);
});

// ---------- timed rules ----------
test('timed stay: afternoon check-in to morning check-out takes the nights in between', () => {
  const r = core.parseIcal(cal(vev('DTSTART;TZID="Europe/London":20271020T150000', 'DTEND;TZID="Europe/London":20271023T100000')), { tz: 'UTC' });
  assert.deepEqual(nightsOf(r), [['2027-10-20', '2027-10-23', 3]]);
});

test('timed same-day event takes that day; early-morning to late-night spans take every day touched', () => {
  const r = core.parseIcal(cal(
    vev('DTSTART:20270918T120000', 'DTEND:20270918T235900'), // same-day wedding
    vev('DTSTART:20270920T090000', 'DTEND:20270921T110000'), // starts before noon: not a stay checkout
    vev('DTSTART:20270925T150000', 'DTEND:20270926T000000'), // ends at midnight: check-out day is free
  ), { tz: 'UTC' });
  assert.deepEqual(nightsOf(r), [
    ['2027-09-18', '2027-09-19', 1],
    ['2027-09-20', '2027-09-22', 2],
    ['2027-09-25', '2027-09-26', 1],
  ]);
});

test('UTC times are converted to the calendar zone (same file, two zones)', () => {
  const ics = cal(vev('DTSTART:20271001T230000Z', 'DTEND:20271002T040000Z'));
  assert.deepEqual(nightsOf(core.parseIcal(ics, { tz: 'Europe/London' })), [['2027-10-02', '2027-10-03', 1]]);
  assert.deepEqual(nightsOf(core.parseIcal(ics, { tz: 'America/New_York' })), [['2027-10-01', '2027-10-02', 1]]);
  assert.deepEqual(nightsOf(core.parseIcal(ics, { tz: 'Asia/Tokyo' })), [['2027-10-02', '2027-10-03', 1]]);
});

test('TZID local times keep their own date', () => {
  const r = core.parseIcal(cal(
    vev('DTSTART;TZID=America/Los_Angeles:20271110T150000', 'DTEND;TZID=America/Los_Angeles:20271113T100000'),
  ), { tz: 'Europe/London' });
  assert.deepEqual(nightsOf(r), [['2027-11-10', '2027-11-13', 3]]);
});

// ---------- DURATION, skipping, limits ----------
test('DURATION: P3D, P1W, PT48H, PT5H and an invalid value (falls back to one night)', () => {
  const r = core.parseIcal(cal(
    vev('DTSTART;VALUE=DATE:20271101', 'DURATION:P3D'),
    vev('DTSTART;VALUE=DATE:20271110', 'DURATION:P1W'),
    vev('DTSTART;VALUE=DATE:20271120', 'DURATION:PT48H'),
    vev('DTSTART;VALUE=DATE:20271125', 'DURATION:PT5H'),
    vev('DTSTART;VALUE=DATE:20271128', 'DURATION:nonsense'),
  ), { tz: 'UTC' });
  assert.deepEqual(nightsOf(r), [
    ['2027-11-01', '2027-11-04', 3],
    ['2027-11-10', '2027-11-17', 7],
    ['2027-11-20', '2027-11-22', 2],
    ['2027-11-25', '2027-11-26', 1],
    ['2027-11-28', '2027-11-29', 1],
  ]);
});

test('CANCELLED, TRANSPARENT and undated events are skipped and counted', () => {
  const r = core.parseIcal(cal(
    vev('DTSTART;VALUE=DATE:20271010', 'DTEND;VALUE=DATE:20271011', 'STATUS:CANCELLED'),
    vev('DTSTART;VALUE=DATE:20271012', 'DTEND;VALUE=DATE:20271013', 'TRANSP:TRANSPARENT'),
    vev('STATUS:CONFIRMED'),
    vev('DTSTART:nonsense'),
    vev('DTSTART;VALUE=DATE:20271015', 'DTEND;VALUE=DATE:20271016', 'STATUS:CONFIRMED', 'TRANSP:OPAQUE'),
  ), { tz: 'UTC' });
  assert.equal(r.events, 5);
  assert.equal(r.skipped, 4);
  assert.deepEqual(nightsOf(r), [['2027-10-15', '2027-10-16', 1]]);
});

test('absurd 10-year events are capped at 400 days', () => {
  const r = core.parseIcal(cal(vev('DTSTART;VALUE=DATE:20270101', 'DTEND;VALUE=DATE:20370101')), { tz: 'UTC' });
  assert.deepEqual(nightsOf(r), [['2027-01-01', '2028-02-05', 400]]);
});

test('RRULE counts once at its first date', () => {
  const r = core.parseIcal(cal(vev('DTSTART;VALUE=DATE:20270310', 'DTEND;VALUE=DATE:20270312', 'RRULE:FREQ=WEEKLY;COUNT=4')), { tz: 'UTC' });
  assert.deepEqual(nightsOf(r), [['2027-03-10', '2027-03-12', 2]]);
});

test('LF-only files, lowercase keys, BOM and stray junk outside events', () => {
  const t = '\uFEFFBEGIN:VCALENDAR\njunk line without colon\nbegin:vevent\ndtstart;value=date:20270101\nend:vevent\nEND:VCALENDAR\n';
  const r = core.parseIcal(t, { tz: 'UTC' });
  assert.equal(r.ok, true);
  assert.deepEqual(nightsOf(r), [['2027-01-01', '2027-01-02', 1]]);
});

test('nested VALARM DTSTART does not replace the event DTSTART', () => {
  const r = core.parseIcal(cal(vev(
    'DTSTART;VALUE=DATE:20270105', 'DTEND;VALUE=DATE:20270108',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P1D', 'DTSTART;VALUE=DATE:20270101', 'END:VALARM',
  )), { tz: 'UTC' });
  assert.deepEqual(nightsOf(r), [['2027-01-05', '2027-01-08', 3]]);
});

test('non-VCALENDAR text is rejected with a clear error', () => {
  for (const bad of ['<html>not a calendar</html>', '', 'hello world', 'DTSTART:20270101T000000Z']) {
    const r = core.parseIcal(bad, { tz: 'UTC' });
    assert.equal(r.ok, false);
    assert.match(r.error, /BEGIN:VCALENDAR/);
    assert.deepEqual(r.stays, []);
  }
});

// ---------- multi-file analysis ----------
test('analyze: Airbnb + Booking.com overlap on Jan 11 and 12; gaps and month counts', () => {
  const files = [
    { name: 'airbnb.ics', text: fixture('airbnb.ics') },
    { name: 'booking.ics', text: fixture('booking.ics') },
  ];
  const d = core.analyze(files, { tz: 'Europe/London', today: '2027-01-09' });
  assert.equal(d.summary.stays, 4);
  assert.equal(d.summary.files, 2);
  assert.equal(d.summary.overlapNights, 2);
  assert.deepEqual(d.overlaps.map((o) => ({ s: o.start, e: o.end, n: o.nights, src: o.sources })), [
    { s: '2027-01-11', e: '2027-01-13', n: 2, src: ['airbnb.ics', 'booking.ics'] },
  ]);
  assert.deepEqual(d.gaps, [
    { start: '2027-01-15', end: '2027-01-22', nights: 7 },
    { start: '2027-01-26', end: '2027-01-27', nights: 1 },
  ]);
  // next 30 nights from Jan 9: union booked Jan 9-15 (6) + Jan 22-26 (4) + Jan 27-30 (3) = 13
  assert.equal(d.summary.bookedNext30, 13);
  assert.equal(d.summary.freeNext30, 17);
  const ms = core.monthSummary(d, 2027, 0);
  assert.equal(ms.days, 31);
  assert.equal(ms.booked, 13);
  assert.equal(ms.free, 18);
  assert.deepEqual(d.byDay['2027-01-11'], [0, 1]);
  assert.equal(d.byDay['2027-01-13'].length, 1);
  assert.equal(d.checkin['2027-01-09'], true);
  assert.equal(d.checkout['2027-01-13'], true);
  assert.equal(d.checkout['2027-01-15'], true);
});

test('analyze: a night booked by three sources lists all three; different source sets stay separate', () => {
  const mk = (name, from, to) => ({
    name, text: cal(vev(`DTSTART;VALUE=DATE:${from}`, `DTEND;VALUE=DATE:${to}`)),
  });
  const d = core.analyze([
    mk('a.ics', '20270201', '20270205'),
    mk('b.ics', '20270203', '20270207'),
    mk('c.ics', '20270204', '20270206'),
  ], { tz: 'UTC', today: '2027-02-01' });
  assert.deepEqual(d.overlaps.map((o) => [o.start, o.end, o.nights, o.sources]), [
    ['2027-02-03', '2027-02-04', 1, ['a.ics', 'b.ics']],
    ['2027-02-04', '2027-02-05', 1, ['a.ics', 'b.ics', 'c.ics']],
    ['2027-02-05', '2027-02-06', 1, ['b.ics', 'c.ics']],
  ]);
  assert.equal(d.overlapNights, 3);
});

test('analyze: overlapping or back-to-back events inside one file are not a double booking', () => {
  const r = core.parseIcal(cal(
    vev('DTSTART;VALUE=DATE:20270201', 'DTEND;VALUE=DATE:20270204'),
    vev('DTSTART;VALUE=DATE:20270203', 'DTEND;VALUE=DATE:20270206'),
    vev('DTSTART;VALUE=DATE:20270206', 'DTEND;VALUE=DATE:20270208'),
  ), { tz: 'UTC' });
  assert.equal(r.stays.length, 3);
  const d = core.analyze([{ name: 'one.ics', text: cal(
    vev('DTSTART;VALUE=DATE:20270201', 'DTEND;VALUE=DATE:20270204'),
    vev('DTSTART;VALUE=DATE:20270203', 'DTEND;VALUE=DATE:20270206'),
    vev('DTSTART;VALUE=DATE:20270206', 'DTEND;VALUE=DATE:20270208'),
  ) }], { tz: 'UTC', today: '2027-02-01' });
  assert.equal(d.overlapNights, 0);
  assert.deepEqual(d.overlaps, []);
  assert.equal(d.stays.length, 3);
  assert.deepEqual(d.gaps, []); // back-to-back stays leave no free night between them
  assert.equal(d.summary.bookedNights, 7);
});

test('analyze: one broken file is reported but the other files still work', () => {
  const d = core.analyze([
    { name: 'notes.txt', text: 'just some notes' },
    { name: 'airbnb.ics', text: fixture('airbnb.ics') },
  ], { tz: 'UTC', today: '2027-01-09' });
  assert.equal(d.files[0].ok, false);
  assert.match(d.files[0].error, /BEGIN:VCALENDAR/);
  assert.equal(d.files[1].ok, true);
  assert.equal(d.sources.length, 1);
  assert.equal(d.summary.stays, 2);
  assert.equal(d.overlaps.length, 0);
});

test('pickView keeps a month with bookings, otherwise jumps to the next upcoming stay', () => {
  const d = core.analyze([{ name: 'airbnb.ics', text: fixture('airbnb.ics') }], { tz: 'Europe/London', today: '2026-12-27' });
  assert.deepEqual(core.pickView(d, '2026-12-27', { y: 2026, m: 11 }), { y: 2027, m: 0 });
  assert.deepEqual(core.pickView(d, '2026-12-27', { y: 2027, m: 0 }), { y: 2027, m: 0 });
  assert.deepEqual(core.pickView(d, '2027-06-01', { y: 2027, m: 5 }), { y: 2027, m: 0 });
});

test('monthSummary and calendar helpers', () => {
  assert.equal(core.monthDays('2028-02-01'), 29); // leap year
  assert.equal(core.monthStart('2026-12-15', 1), '2027-01-01');
  assert.equal(core.weekdayMon('2026-12-27'), 6); // Sunday
  assert.equal(core.weekdayMon('2026-12-28'), 0); // Monday
  assert.equal(core.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(core.daysBetween('2027-01-01', '2027-01-08'), 7);
});

// ---------- CSV export ----------
test('staysCsv: BOM, header, rows, CRLF and a quiet name that needs no quoting', () => {
  const csv = core.staysCsv([
    { source: 'airbnb.ics', start: '2027-01-09', end: '2027-01-13', nights: 4 },
    { source: 'booking.ics', start: '2027-01-11', end: '2027-01-15', nights: 4 },
  ]);
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  assert.equal(csv.slice(1), 'source,start,end,nights\r\nairbnb.ics,2027-01-09,2027-01-13,4\r\nbooking.ics,2027-01-11,2027-01-15,4\r\n');
});

test('staysCsv: comma, quote and newline in a source name are escaped', () => {
  const csv = core.staysCsv([{ source: 'my "best", file.ics', start: '2027-01-09', end: '2027-01-13', nights: 4 }]);
  assert.match(csv, /"my ""best"", file\.ics",2027-01-09/);
});

test('staysCsv: a cell starting with = + - @ gets quoted and prefixed so spreadsheets do not run it', () => {
  for (const bad of ['=HYPERLINK("http://evil.test","x")', '+1+1', '-2+3', '@SUM(A1)']) {
    const csv = core.staysCsv([{ source: bad, start: '2027-01-09', end: '2027-01-13', nights: 4 }]);
    const row = csv.slice(1).split('\r\n')[1];
    assert.ok(row.startsWith('"\''), row);
    assert.ok(row.includes(bad.replace(/"/g, '""')), row);
  }
});

test('staysCsv: semicolon option quotes cells that contain a semicolon', () => {
  const csv = core.staysCsv([{ source: 'house; west.ics', start: '2027-01-09', end: '2027-01-13', nights: 4 }], { sep: ';' });
  assert.ok(csv.slice(1).startsWith('source;start;end;nights\r\n'));
  assert.ok(csv.includes('"house; west.ics";2027-01-09;2027-01-13;4'));
});

test('csvCell edge cases', () => {
  assert.equal(core.csvCell('plain', ','), 'plain');
  assert.equal(core.csvCell('a,b', ','), '"a,b"');
  assert.equal(core.csvCell('a,b', ';'), 'a,b');
  assert.equal(core.csvCell('line1\nline2', ','), '"line1\nline2"');
  assert.equal(core.csvCell('=1', ','), '"\'=1"');
});
