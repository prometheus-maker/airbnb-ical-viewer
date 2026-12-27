# Airbnb iCal viewer and checker

Free, static, in-browser checker for vacation-rental iCal exports. Drop `.ics` files from Airbnb,
Booking.com or Vrbo (or paste the text, or try a CORS-friendly link) to see booked and free nights on a
month calendar, catch nights booked on two channels (double bookings), and download the stays as CSV for Excel.

- **No upload, no sign-up:** files are read in the browser with `File.text()`. The only network requests are the
  page's own fonts/scripts, GoatCounter pageview and click counts, and a calendar link the visitor explicitly
  chooses to try.
- **One page:** `index.html` (inline CSS + UI script), `ical.js` (pure parser/overlap/CSV core), `fonts/`
  (self-hosted Bricolage Grotesque + Figtree, SIL OFL — see `fonts/SOURCE.txt`), `mark.svg`.
- **CTA:** one quiet link in the top bar (`lmi-availcal-cta-top`) and one quiet card at the bottom
  (`lmi-availcal-cta-bottom`) to the Availability Calendar: iCal listing on the Wix App Market; CSV downloads
  send `lmi-availcal-csv`.

## Parser rules (ported from the Availability Calendar Wix app)

Unfold CRLF + space/tab lines; one range per `VEVENT` (nested `VALARM` ignored); all-day `VALUE=DATE` with
exclusive `DTEND`; timed stays: check-in from 12:00 and check-out before 13:00 take the nights in between;
`DURATION`; `STATUS:CANCELLED` and `TRANSP:TRANSPARENT` skipped; UTC timestamps converted to the visitor's
browser time zone (TZID/local times keep their own date); `RRULE` counted once at its first date; events
capped at 400 nights; non-`BEGIN:VCALENDAR` text rejected with an error. Summaries/guest names are never read.

## Tests

```sh
node --test tests/                                  # 30 parser / overlap / CSV unit tests
~/.local/venv-pw/bin/python tests/e2e.py --shots /tmp/ical-shots   # 70 Playwright checks + screenshots
```

`tests/fixtures/` holds invented Airbnb, Booking.com and Vrbo exports (CRLF, folded lines, TZID/UTC times,
cancelled/free events). `tests/e2e.py` serves the folder on localhost, stubs GoatCounter and the Wix listing,
uploads the fixtures, checks the calendar/overlap/stays/CSV, the GoatCounter click events, the privacy request
log and the mobile 390 px layout.

## Status

Built locally on 2026-12-27. Not published and not pushed (no git remote). See `SPEC.md`.
