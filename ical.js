// Airbnb iCal viewer & checker: pure iCal parsing, overlap checking and CSV logic.
// No DOM, no network. Works in the browser (window.IcalCore) and in Node tests (module.exports).
// Parser rules are ported from the Availability Calendar Wix app (vacation-rental-calendar/src/lib/availcal.ts).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.IcalCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ---------- dates (plain 'YYYY-MM-DD' strings, UTC arithmetic) ----------
  var DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

  function isDay(s) {
    if (typeof s !== 'string') return false;
    var m = DAY_RE.exec(s);
    if (!m) return false;
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  }
  function toUTC(d) { return Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)); }
  function fromUTC(t) { return new Date(t).toISOString().slice(0, 10); }
  function addDays(d, n) { return fromUTC(toUTC(d) + n * 86400000); }
  function daysBetween(a, b) { return Math.round((toUTC(b) - toUTC(a)) / 86400000); }

  /** Today in a time zone (the visitor's own when tz is empty). */
  function today(now, tz) {
    now = now || new Date();
    try {
      var p = new Intl.DateTimeFormat('en-CA', { timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
      var g = function (t) { var x = p.find(function (e) { return e.type === t; }); return x ? x.value : ''; };
      var d = g('year') + '-' + g('month') + '-' + g('day');
      if (isDay(d)) return d;
    } catch (e) { /* unknown zone: UTC below */ }
    return now.toISOString().slice(0, 10);
  }
  /** First day of the month n months after the month of d. */
  function monthStart(d, n) {
    n = n || 0;
    var y = +d.slice(0, 4);
    var m = +d.slice(5, 7) - 1 + n;
    return fromUTC(Date.UTC(y + Math.floor(m / 12), ((m % 12) + 12) % 12, 1));
  }
  function monthDays(first) { return daysBetween(first, monthStart(first, 1)); }
  /** 0 = Monday .. 6 = Sunday */
  function weekdayMon(d) { return (new Date(toUTC(d)).getUTCDay() + 6) % 7; }
  function ymd(d) { return { y: +d.slice(0, 4), m: +d.slice(5, 7) - 1 }; }

  // ---------- ranges ----------
  /** Valid, sorted, merged ranges (overlapping or touching become one). */
  function normRanges(input, max) {
    max = max || 100000;
    if (!Array.isArray(input)) return [];
    var rs = [];
    for (var i = 0; i < input.length; i++) {
      var r = input[i];
      if (!Array.isArray(r) || !isDay(r[0]) || !isDay(r[1])) continue;
      var s = r[0];
      var e = r[1] > r[0] ? r[1] : addDays(r[0], 1);
      rs.push([s, e]);
    }
    rs.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0); });
    var out = [];
    for (var j = 0; j < rs.length; j++) {
      var last = out[out.length - 1];
      if (last && rs[j][0] <= last[1]) {
        if (rs[j][1] > last[1]) last[1] = rs[j][1];
      } else out.push([rs[j][0], rs[j][1]]);
      if (out.length > max) break;
    }
    return out.slice(0, max);
  }

  // ---------- iCal import (RFC 5545 subset) ----------
  /** Unfold lines: CRLF/LF followed by a space or tab continues the previous line. */
  function unfold(text) {
    return String(text == null ? '' : text).replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '');
  }

  /** name *(;param=value) : value. A param value may be quoted and contain ':' or ';'. */
  function parseLine(line) {
    var i = 0, n = line.length;
    while (i < n && line[i] !== ';' && line[i] !== ':') i++;
    var name = line.slice(0, i).trim().toUpperCase();
    if (!name || i >= n) return null;
    var params = {};
    while (line[i] === ';') {
      i++;
      var k0 = i;
      while (i < n && line[i] !== '=' && line[i] !== ':' && line[i] !== ';') i++;
      var key = line.slice(k0, i).toUpperCase();
      var val = '';
      if (line[i] === '=') {
        i++;
        if (line[i] === '"') {
          var q = line.indexOf('"', i + 1);
          val = line.slice(i + 1, q < 0 ? n : q);
          i = q < 0 ? n : q + 1;
        } else {
          var v0 = i;
          while (i < n && line[i] !== ':' && line[i] !== ';') i++;
          val = line.slice(v0, i);
        }
      }
      if (key) params[key] = val;
    }
    if (line[i] !== ':') return null;
    return { name: name, params: params, value: line.slice(i + 1).trim() };
  }

  /** The calendar day of an iCal timestamp: DATE (20260705), local/TZID (20260705T150000), or UTC (...Z). */
  function icalDay(p, tz) {
    var m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(p.value);
    if (!m) return null;
    var d = m[1] + '-' + m[2] + '-' + m[3];
    if (!isDay(d)) return null;
    if (!m[4] || !m[7]) return d; // a date, or a local/TZID time: its own date is the day
    // UTC time: the day it is in the calendar's own time zone.
    var t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)));
    return today(t, tz || 'UTC');
  }
  function isMidnight(p) { return /T000000Z?$/.test(p.value); }
  function hasTime(p) { return /T\d{4}/.test(p.value); }

  /** Days in an iCal DURATION (P3D, P1W, PT4H...): whole days, rounded up for timed durations. */
  function durationDays(v) {
    var m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(v).trim().replace(/^\+/, ''));
    if (!m) return 0;
    var days = (+(m[1] || 0)) * 7 + +(m[2] || 0);
    var secs = (+(m[3] || 0)) * 3600 + (+(m[4] || 0)) * 60 + +(m[5] || 0);
    return days + (secs > 0 ? Math.ceil(secs / 86400) : 0);
  }

  /** A timed stay that ends in the morning (check-out before 13:00, check-in from 12:00) frees that day. */
  function isCheckout(sp, ep) {
    var m = /T(\d{2})/.exec(ep.value);
    var ms = /T(\d{2})/.exec(sp.value);
    return !!m && !!ms && +m[1] < 13 && +ms[1] >= 12;
  }

  var MAX_EVENT_DAYS = 400;

  function eventRange(ev, tz) {
    if (ev.STATUS && /^CANCEL/i.test(ev.STATUS.value)) return null;
    if (ev.TRANSP && /^TRANSPARENT$/i.test(ev.TRANSP.value)) return null;
    var sp = ev.DTSTART;
    if (!sp) return null;
    var s = icalDay(sp, tz);
    if (!s) return null;
    var e = null;
    var ep = ev.DTEND;
    if (ep) {
      var d = icalDay(ep, tz);
      if (d && !hasTime(sp)) e = hasTime(ep) && !isMidnight(ep) ? addDays(d, 1) : d; // all-day: DTEND is exclusive
      else if (d) {
        // Timed: a same-day event takes that day; a stay (afternoon in, morning out) takes the nights between;
        // anything else takes every day it touches.
        if (d <= s) e = addDays(s, 1);
        else if (isMidnight(ep) || isCheckout(sp, ep)) e = d;
        else e = addDays(d, 1);
      }
    } else if (ev.DURATION) {
      var n = durationDays(ev.DURATION.value);
      e = addDays(s, Math.max(1, n));
    }
    if (!e || e <= s) e = addDays(s, 1);
    // Guard against absurd events (a 10-year block): cap at 400 days.
    if (daysBetween(s, e) > MAX_EVENT_DAYS) e = addDays(s, MAX_EVENT_DAYS);
    return [s, e];
  }

  /**
   * Parse one iCal text. Each VEVENT becomes [start, end) (DTEND exclusive). CANCELLED and TRANSPARENT events are
   * skipped. Recurring events (RRULE) count once, at their first date: booking exports don't use them.
   * Summaries and descriptions (guest names) are never read or returned.
   * Returns { ok, error, events, skipped, stays, ranges }: stays are per-event ranges in file order; ranges are merged.
   */
  function parseIcal(text, opts) {
    opts = opts || {};
    var tz = opts.tz || 'UTC';
    var src = String(text == null ? '' : text);
    var unfolded = unfold(src);
    var lines = unfolded.split('\n');
    var hasCalendar = false;
    for (var c = 0; c < lines.length; c++) {
      if (lines[c].trim().toUpperCase() === 'BEGIN:VCALENDAR') { hasCalendar = true; break; }
    }
    if (!hasCalendar) {
      return { ok: false, error: 'Not an iCal calendar: no BEGIN:VCALENDAR line found.', events: 0, skipped: 0, stays: [], ranges: [] };
    }
    var raw = [];
    var events = 0, skipped = 0;
    var inEvent = false, depth = 0, ev = {};
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (!line) continue;
      var u = line.trim().toUpperCase();
      if (u.indexOf('BEGIN:') === 0) {
        if (u === 'BEGIN:VEVENT' && !inEvent) { inEvent = true; ev = {}; depth = 0; }
        else if (inEvent) depth++;
        continue;
      }
      if (u.indexOf('END:') === 0) {
        if (inEvent && depth > 0) { depth--; continue; }
        if (u === 'END:VEVENT' && inEvent) {
          inEvent = false;
          events++;
          var r = eventRange(ev, tz);
          if (r) raw.push(r); else skipped++;
        }
        continue;
      }
      if (!inEvent || depth > 0) continue;
      var p = parseLine(line);
      if (p && !(p.name in ev)) ev[p.name] = p;
    }
    var stays = raw.map(function (r) { return { start: r[0], end: r[1], nights: daysBetween(r[0], r[1]) }; });
    return { ok: true, error: '', events: events, skipped: skipped, stays: stays, ranges: normRanges(raw) };
  }

  // ---------- multi-file analysis ----------
  var SERIES_COLORS = 5; // number of palette slots; the UI maps index -> colour

  /**
   * files: [{ name, text }] (in load order). Nights booked by 2+ different files are overlaps (double bookings).
   * Returns files (with per-file ok/error/events/skipped), stays (sorted), overlaps, gaps, byDay, checkin/checkout maps
   * and summary tiles. opts: { tz, today }.
   */
  function analyze(files, opts) {
    opts = opts || {};
    var tz = opts.tz || 'UTC';
    var todayStr = opts.today || today(new Date(), tz);
    var outFiles = [];
    var okIdx = 0;
    var stays = [];
    var byDay = {};
    var checkin = {};
    var checkout = {};
    var rawRanges = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i] || {};
      var name = String(f.name || ('calendar-' + (i + 1) + '.ics'));
      var r = parseIcal(f.text, { tz: tz });
      if (!r.ok) {
        outFiles.push({ name: name, ok: false, error: r.error, events: 0, skipped: 0, stays: [], nights: 0, color: -1 });
        continue;
      }
      var si = okIdx++;
      var color = si % SERIES_COLORS;
      var fStays = [];
      for (var k = 0; k < r.stays.length; k++) {
        var st = r.stays[k];
        fStays.push({ start: st.start, end: st.end, nights: st.nights });
        stays.push({ si: si, source: name, start: st.start, end: st.end, nights: st.nights });
        rawRanges.push([st.start, st.end]);
        for (var d = st.start; d < st.end; d = addDays(d, 1)) {
          if (!byDay[d]) byDay[d] = [];
          if (byDay[d].indexOf(si) === -1) byDay[d].push(si);
        }
        checkin[st.start] = true;
        checkout[st.end] = true;
      }
      outFiles.push({
        name: name, ok: true, error: '', events: r.events, skipped: r.skipped,
        stays: fStays, nights: countUnionNights(fStays), color: color
      });
    }
    var okFiles = outFiles.filter(function (f) { return f.ok; });
    stays.sort(function (a, b) {
      if (a.start !== b.start) return a.start < b.start ? -1 : 1;
      if (a.end !== b.end) return a.end < b.end ? -1 : 1;
      return a.source < b.source ? -1 : a.source > b.source ? 1 : 0;
    });

    // Overlaps: contiguous nights booked by the same set of 2+ sources.
    var overlapDays = Object.keys(byDay).filter(function (d) { return byDay[d].length >= 2; }).sort();
    var overlaps = [];
    var cur = null;
    for (var oi = 0; oi < overlapDays.length; oi++) {
      var day = overlapDays[oi];
      var srcs = byDay[day].slice().sort(function (a, b) { return a - b; });
      var key = srcs.join(',');
      if (cur && cur.key === key && cur.end === day) {
        cur.end = addDays(day, 1);
        cur.nights++;
      } else {
        cur = { key: key, start: day, end: addDays(day, 1), nights: 1, sis: srcs };
        overlaps.push(cur);
      }
    }
    overlaps = overlaps.map(function (o) {
      return {
        start: o.start, end: o.end, nights: o.nights,
        sources: o.sis.map(function (si) { return okFiles[si].name; }),
        sourceIdx: o.sis
      };
    });
    var overlapNights = overlapDays.length;

    // Free gaps between booked blocks (union of all stays).
    var merged = normRanges(rawRanges);
    var gaps = [];
    for (var g = 0; g + 1 < merged.length; g++) {
      if (merged[g + 1][0] > merged[g][1]) {
        gaps.push({ start: merged[g][1], end: merged[g + 1][0], nights: daysBetween(merged[g][1], merged[g + 1][0]) });
      }
    }

    // Next 30 nights from today: booked vs free.
    var bookedNext30 = 0;
    for (var t = 0; t < 30; t++) {
      if (byDay[addDays(todayStr, t)]) bookedNext30++;
    }
    var unionNights = 0;
    for (var m = 0; m < merged.length; m++) unionNights += daysBetween(merged[m][0], merged[m][1]);

    return {
      files: outFiles,
      sources: okFiles,
      stays: stays,
      overlaps: overlaps,
      overlapNights: overlapNights,
      gaps: gaps,
      byDay: byDay,
      checkin: checkin,
      checkout: checkout,
      summary: {
        stays: stays.length,
        files: okFiles.length,
        bookedNext30: bookedNext30,
        freeNext30: 30 - bookedNext30,
        overlapNights: overlapNights,
        bookedNights: unionNights,
        from30: todayStr,
        to30: addDays(todayStr, 30)
      }
    };
  }

  function countUnionNights(stays) {
    var n = 0;
    var m = normRanges(stays.map(function (s) { return [s.start, s.end]; }));
    for (var i = 0; i < m.length; i++) n += daysBetween(m[i][0], m[i][1]);
    return n;
  }

  /** Booked and free nights of one calendar month (y, m 0-based). */
  function monthSummary(data, y, m) {
    var first = fromUTC(Date.UTC(y, m, 1));
    var total = monthDays(first);
    var booked = 0;
    for (var i = 0; i < total; i++) {
      if (data && data.byDay[addDays(first, i)]) booked++;
    }
    return { first: first, days: total, booked: booked, free: total - booked };
  }

  /** Which month to show after loading: keep cur if it has booked nights, else the first upcoming stay's month. */
  function pickView(data, todayStr, cur) {
    if (!data || !data.stays.length) return cur;
    var ms = monthSummary(data, cur.y, cur.m);
    if (ms.booked > 0) return cur;
    var pick = null;
    if (todayStr) {
      for (var k = 0; k < data.stays.length; k++) {
        if (data.stays[k].end > todayStr) { pick = data.stays[k]; break; }
      }
    }
    if (!pick) pick = data.stays[data.stays.length - 1];
    return ymd(pick.start);
  }

  // ---------- CSV export ----------
  /** Spreadsheet-safe cell: quotes commas/quotes/newlines and neutralises a leading = + - @ so Excel never runs it. */
  function csvCell(v, sep) {
    sep = sep || ',';
    var s = String(v == null ? '' : v);
    var risky = /^[=+\-@\t\r]/.test(s);
    var needsQuote = risky || s.indexOf('"') !== -1 || s.indexOf('\n') !== -1 || s.indexOf('\r') !== -1 || s.indexOf(sep) !== -1;
    if (!needsQuote) return s;
    return '"' + (risky ? "'" : '') + s.replace(/"/g, '""') + '"';
  }

  /** Stays as CSV with a UTF-8 BOM (Excel opens it directly): columns source,start,end,nights. */
  function staysCsv(stays, opts) {
    opts = opts || {};
    var sep = opts.sep === ';' ? ';' : ',';
    var lines = [['source', 'start', 'end', 'nights'].join(sep)];
    for (var i = 0; i < stays.length; i++) {
      var st = stays[i];
      lines.push([st.source, st.start, st.end, String(st.nights)].map(function (v) { return csvCell(v, sep); }).join(sep));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  return {
    isDay: isDay, addDays: addDays, daysBetween: daysBetween, today: today, monthStart: monthStart,
    monthDays: monthDays, weekdayMon: weekdayMon, ymd: ymd,
    normRanges: normRanges, unfold: unfold, parseLine: parseLine, icalDay: icalDay, durationDays: durationDays,
    parseIcal: parseIcal, analyze: analyze, monthSummary: monthSummary, pickView: pickView,
    csvCell: csvCell, staysCsv: staysCsv, SERIES_COLORS: SERIES_COLORS, MAX_EVENT_DAYS: MAX_EVENT_DAYS
  };
});
