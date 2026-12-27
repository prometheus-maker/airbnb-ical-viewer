# airbnb-ical-viewer

**What it is:** Free Airbnb iCal viewer & checker: drop .ics exports from Airbnb, Booking.com or Vrbo to see booked and free nights, catch double bookings across channels, and export the stays to CSV for Excel.
**Who it is for:** Vacation-rental hosts (Airbnb / Booking.com / Vrbo / Wix); lead magnet for availcal (Availability Calendar: iCal on the Wix App Market).
**Store:** GitHub Pages - https://prometheus-maker.github.io/airbnb-ical-viewer/ (planned; NOT published)
**Status:** built and tested locally 2026-12-27; local git repo only, no remote, nothing pushed or published.
**Ids:** repo `airbnb-ical-viewer` (the public Pages repo is NOT created yet; publish with `~/prometheus/tools/new_pages_repo.sh` in the next chunk)
**More:** [README.md](README.md)

## Source

Built from `~/prometheus/research/2026-12-27-leadmagnet.md` §4, §6, §7, §8 (lead magnet for availcal). Parser
rules ported from `~/projects/wix/vacation-rental-calendar/src/lib/availcal.ts` (`unfold`, `parseLine`, `icalDay`,
`eventRange`, `parseIcal`); CSV formula-injection guard modelled on `bookingsCsv` in `bookings.ts`.

## What is in the page

- File drop / file picker (multi-file), paste iCal text, best-effort "try a link" (fetch on click only, clear CORS
  message), "Load sample calendars" (two relative-date samples with a 2-night double booking).
- Month calendar (Mon-first, default current month, prev/Today/next; auto-jumps to the first upcoming stay month
  when the current month has no bookings): free cells, booked cells tinted per file with source-coloured bars,
  double-booked cells striped in ember, check-out corner mark, today marker, ARIA labels per cell.
- Summary tiles: stays, booked/free next 30 nights, nights booked twice. Month line: booked/free nights in view.
- Overlap callout listing each conflicting range with its source files, or a quiet "no double bookings" line.
- Stays table (source, check-in, check-out, nights) + free gaps between stays + skipped-event note.
- CSV download `ical-stays.csv`: UTF-8 BOM, columns `source,start,end,nights`, comma or semicolon, cells guarded
  against formula injection.
- How-to: verified export paths (Airbnb: Calendar › Availability › Connect calendars › Export; Vrbo:
  Calendar › Import/Export › Export; Booking.com: Rates & Availability › Sync calendars › Export) + "link not
  working" and "not syncing with Vrbo / Google Calendar" notes; visible FAQ mirrored by FAQPage JSON-LD;
  SoftwareApplication JSON-LD; canonical + OG.
- Quiet Wix CTA: top-bar link (`data-goatcounter-click="lmi-availcal-cta-top"`), bottom card
  (`lmi-availcal-cta-bottom`), CSV button (`lmi-availcal-csv`); all point to
  `https://www.wix.com/app-market/prometheus-availability-calendar-ical`.
- Privacy: no upload; only GoatCounter (`gc.zgo.at/count.js` + `prometheus-maker.goatcounter.com/count`) and the
  user-initiated link fetch. Footer: "Prometheus apps are published by RiverHub d.o.o.".

## Tests

- `node --test tests/` — 30 unit tests: unfold/parseLine; Airbnb, Booking.com, Vrbo fixtures; all-day exclusive
  DTEND; timed stays; time zones (UTC → zone, TZID); DURATION; CANCELLED/TRANSPARENT; 400-day cap; RRULE first
  date; non-VCALENDAR rejection; multi-file overlaps (2 and 3 sources); same-file overlaps are not double
  bookings; gaps; 30-night summary; pickView; CSV BOM/quoting/semicolon/formula guard.
- `~/.local/venv-pw/bin/python tests/e2e.py --shots DIR` — 70 Playwright checks (Chromium): uploads two fixtures,
  overlap warning, calendar cells, stays table, CSV downloads (comma + semicolon), GoatCounter click events for
  CSV and both CTAs (stubbed count.js + observed beacon), privacy request log, error/paste/link paths, sample
  button, 3-source overlap, light theme, mobile 390 px overflow + 44 px tap targets, no console errors.
- `~/.local/venv-browser/bin/python -I ~/prometheus/tools/visual_check.py index.html <screenshots>` clean;
  `slop_check.py index.html` score 0.00. `design_check.py` prints only 6 non-strong "0 0 NNpx" matches that are
  CSS margins (regex false positive), exit 0.

## Publish steps left (next chunk; NOT done here)

1. Review the page, then `~/prometheus/tools/new_pages_repo.sh airbnb-ical-viewer "<description>" ~/projects/web/airbnb-ical-viewer`
   (creates the public Pages repo, workflow, LICENSE exists, commits index.html; NOTE: the script's first commit
   only includes index.html — add `ical.js`, `fonts/`, `mark.svg` and the tests to the repo too, and keep
   `ical.js?v=<hash>` in sync when ical.js changes).
2. Verify live URL 200, fonts loaded, GoatCounter pageview + click events, CTA lands on the Wix listing.
3. Chunk B: link from site tools list + sitemap + `/wix/availcal/` page + notes; IndexNow; visits.py events.
