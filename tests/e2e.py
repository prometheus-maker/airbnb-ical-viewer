#!/usr/bin/env python3
"""End-to-end test for the Airbnb iCal viewer page (real Chromium, local HTTP server, no network).
Run: ~/.local/venv-pw/bin/python tests/e2e.py [--shots DIR]
Covers: parse + render two .ics files, overlap warning, CSV download, GoatCounter click events,
privacy request log, error/paste/link paths, month navigation, mobile overflow, local screenshots."""
import argparse, datetime, functools, http.server, os, pathlib, re, socket, sys, threading

os.environ.setdefault("LD_LIBRARY_PATH", os.path.expanduser("~/.local/chromelibs/usr/lib/aarch64-linux-gnu"))
from playwright.sync_api import sync_playwright, expect  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIX = ROOT / "tests" / "fixtures"
LISTING = "https://www.wix.com/app-market/prometheus-availability-calendar-ical"
PASSED = []
FAILED = []


def check(name, cond, detail=""):
    if cond:
        PASSED.append(name)
        print("PASS", name)
    else:
        FAILED.append(name)
        print("FAIL", name, detail)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


GC_STUB = r"""
(function () {
  window.__gc = [];
  function send(opts) {
    window.__gc.push(opts);
    var img = new Image();
    img.src = 'https://prometheus-maker.goatcounter.com/count?p=' + encodeURIComponent(opts.path) + '&e=' + (opts.event ? '1' : '0');
  }
  window.goatcounter = window.goatcounter || {};
  window.goatcounter.count = send;
  window.goatcounter.no_onload = true;
  document.addEventListener('click', function (e) {
    var el = e.target && e.target.closest ? e.target.closest('[data-goatcounter-click]') : null;
    if (el) send({ path: el.getAttribute('data-goatcounter-click'), event: true });
  }, true);
  send({ path: location.pathname, event: false });
})();
"""


class Harness:
    """Routes: local server passes through; GoatCounter and Wix are stubbed; any other external call is a violation."""

    def __init__(self, ctx, base):
        self.ctx = ctx
        self.base = base
        self.gc_beacons = []
        self.external = []
        self.violations = []
        pat = re.compile(r"^https?://(?!127\.0\.0\.1[:/])")
        ctx.route(pat, self._route)

    def _route(self, route):
        url = route.request.url
        self.external.append(url)
        u = re.match(r"https?://([^/:]+)", url)
        host = u.group(1) if u else ""
        if host == "gc.zgo.at" and url.endswith("/count.js"):
            route.fulfill(status=200, content_type="application/javascript", body=GC_STUB)
        elif host == "prometheus-maker.goatcounter.com":
            self.gc_beacons.append(url)
            route.fulfill(status=204, body="")
        elif host == "www.wix.com":
            route.fulfill(status=200, content_type="text/html", body="<title>Wix listing stub</title>ok")
        elif host == "cal.example.test":
            route.fulfill(status=200, content_type="text/calendar", body=(FIX / "vrbo.ics").read_text())
        elif host == "bad.example.test":
            route.fulfill(status=500, content_type="text/plain", body="server error")
        else:
            self.violations.append(url)
            route.abort()


def new_page(browser, base, harness_box, *, width=1280, height=800, scheme="dark"):
    ctx = browser.new_context(viewport={"width": width, "height": height}, color_scheme=scheme,
                              timezone_id="UTC", locale="en-GB", accept_downloads=True)
    h = Harness(ctx, base)
    harness_box.append(h)
    page = ctx.new_page()
    errors = []
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(base + "/index.html")
    page.wait_for_load_state("load")
    return ctx, page, h, errors


def expected_next30():
    today = datetime.datetime.now(datetime.timezone.utc).date()
    booked = set()
    for a, b in [(datetime.date(2027, 1, 9), datetime.date(2027, 1, 13)),
                 (datetime.date(2027, 1, 11), datetime.date(2027, 1, 15)),
                 (datetime.date(2027, 1, 22), datetime.date(2027, 1, 26)),
                 (datetime.date(2027, 1, 27), datetime.date(2027, 1, 30))]:
        d = a
        while d < b:
            booked.add(d)
            d += datetime.timedelta(days=1)
    n = sum(1 for i in range(30) if today + datetime.timedelta(days=i) in booked)
    return n, 30 - n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", default="")
    args = ap.parse_args()
    if args.shots:
        pathlib.Path(args.shots).mkdir(parents=True, exist_ok=True)

    port = free_port()
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    class Quiet(http.server.ThreadingHTTPServer):
        daemon_threads = True
    srv = Quiet(("127.0.0.1", port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}"

    with sync_playwright() as p:
        browser = p.chromium.launch()
        boxes = []
        try:
            # ---------------- main desktop flow ----------------
            ctx, page, h, errors = new_page(browser, base, boxes)
            check("page title names Airbnb iCal and CSV/Excel", "Airbnb iCal" in page.title() and "CSV" in page.title(), page.title())
            check("h1 is the viewer name", page.locator("h1").inner_text().strip() == "Airbnb iCal viewer and checker")
            fonts_ok = page.evaluate("async () => { await document.fonts.ready; return [document.fonts.check('16px \"Figtree\"'), document.fonts.check('16px \"Bricolage Grotesque\"'), document.fonts.size]; }")
            check("self-hosted fonts loaded (Figtree + Bricolage Grotesque)", fonts_ok[0] and fonts_ok[1] and fonts_ok[2] >= 2, str(fonts_ok))
            check("empty state: 7 weekday headers", page.locator("#cal .wk").count() == 7)
            check("empty state: CSV disabled", page.locator("#csv").is_disabled())
            check("empty state: no overlap callout", page.locator("#overlap .callout").count() == 0)
            check("three listing/CTA links carry distinct GoatCounter events",
                  sorted(page.eval_on_selector_all("[data-goatcounter-click]", "els => els.map(e => e.getAttribute('data-goatcounter-click'))")) ==
                  ["lmi-availcal-csv", "lmi-availcal-cta-bottom", "lmi-availcal-cta-top"])
            check("every Wix listing link points at the app listing",
                  page.eval_on_selector_all("a[href*='wix.com/app-market']", "els => els.every(e => e.href === %r)" % LISTING))

            # ---- upload two .ics fixtures ----
            ext_before = len(h.external)
            page.set_input_files("#file", [str(FIX / "airbnb.ics"), str(FIX / "booking.ics")])
            expect(page.locator("#tStays")).to_have_text("4")
            check("two file chips listed", page.locator("#files .file").count() == 2 and
                  "airbnb.ics" in page.locator("#files").inner_text() and "booking.ics" in page.locator("#files").inner_text())
            check("calendar jumps to January 2027", page.locator("#monthTitle").inner_text() == "January 2027", page.locator("#monthTitle").inner_text())
            check("stays table has 4 rows", page.locator("#staysBody tr").count() == 4)
            tbody = page.locator("#staysBody").inner_text()
            check("stays table shows nights and dates", all(x in tbody for x in ["airbnb.ics", "booking.ics", "9 Jan 2027", "13 Jan 2027", "11 Jan 2027", "15 Jan 2027", "22 Jan 2027", "30 Jan 2027"]), tbody)
            nights_col = page.eval_on_selector_all("#staysBody td.num", "els => els.map(e => e.textContent.trim())")
            check("nights column is 4,4,4,3 in check-in order", nights_col == ["4", "4", "4", "3"], str(nights_col))
            check("overlap callout: 2 nights booked twice", page.locator("#overlap .callout-t").inner_text() == "2 nights booked twice")
            ov = page.locator("#overlap").inner_text()
            check("overlap lists dates and both sources", "11 Jan 2027 – 12 Jan 2027" in ov and "airbnb.ics × booking.ics" in ov, ov)
            check("overlap tile shows 2 and is flagged", page.locator("#tOverlap").inner_text() == "2" and "warn" in page.locator("#tileOverlap").get_attribute("class"))
            exp_b, exp_f = expected_next30()
            check("next-30-night tiles match calendar (booked/free)", page.locator("#tBooked").inner_text() == str(exp_b) and page.locator("#tFree").inner_text() == str(exp_f),
                  f"{page.locator('#tBooked').inner_text()}/{page.locator('#tFree').inner_text()} expected {exp_b}/{exp_f}")
            check("month line counts booked and free nights", "13 booked, 18 free" in page.locator("#monthLine").inner_text(), page.locator("#monthLine").inner_text())
            jan11 = page.locator("#cal [aria-label^='11 January 2027']")
            check("Jan 11 cell marked overlap with both sources in aria-label", "overlap" in (jan11.get_attribute("class") or "") and "booked twice on airbnb.ics and booking.ics" in (jan11.get_attribute("aria-label") or ""))
            check("Jan 11 cell has two source bars", jan11.locator(".bars i").count() == 2)
            check("Jan 9 cell is booked by airbnb only", page.locator("#cal [aria-label^='9 January 2027']").get_attribute("aria-label").endswith("booked on airbnb.ics, check-in day"))
            check("Jan 13 cell is a check-out day", "checkout" in (page.locator("#cal [aria-label^='13 January 2027']").get_attribute("class") or ""))
            check("free gaps listed (7 and 1 nights)", page.locator("#gaps li").count() >= 2 and "7 nights free" in page.locator("#gaps").inner_text() and "1 night free" in page.locator("#gaps").inner_text(), page.locator("#gaps").inner_text())
            check("CSV button enabled after load", not page.locator("#csv").is_disabled())
            check("no external request made while parsing files", len(h.external) == ext_before, str(h.external[ext_before:]))

            # ---- screenshots (desktop dark, loaded state) ----
            if args.shots:
                page.screenshot(path=str(pathlib.Path(args.shots) / "desktop-dark.png"))

            # ---- month navigation ----
            page.click("#next")
            check("next month -> February 2027", page.locator("#monthTitle").inner_text() == "February 2027")
            check("February has no overlaps marked in calendar", page.locator("#cal .day.overlap").count() == 0)
            page.click("#prev"); page.click("#prev")
            check("previous month -> December 2026", page.locator("#monthTitle").inner_text() == "December 2026")
            page.click("#todayBtn")
            now = datetime.datetime.now(datetime.timezone.utc)
            check("Today returns to the current month", page.locator("#monthTitle").inner_text() == ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][now.month - 1] + f" {now.year}")

            # ---- CSV download ----
            with page.expect_download() as dl:
                page.click("#csv")
            d = dl.value
            check("CSV filename is ical-stays.csv", d.suggested_filename == "ical-stays.csv", d.suggested_filename)
            raw = pathlib.Path(d.path()).read_bytes()
            check("CSV has UTF-8 BOM", raw.startswith(b"\xef\xbb\xbf"))
            text = raw.decode("utf-8-sig")
            lines = text.split("\r\n")
            check("CSV header and 4 rows sorted by check-in, comma separated", lines[0] == "source,start,end,nights" and lines[1:5] == [
                "airbnb.ics,2027-01-09,2027-01-13,4",
                "booking.ics,2027-01-11,2027-01-15,4",
                "airbnb.ics,2027-01-22,2027-01-26,4",
                "booking.ics,2027-01-27,2027-01-30,3",
            ], repr(lines[:6]))
            check("CSV ends with CRLF", text.endswith("\r\n"))
            page.check("#semi")
            with page.expect_download() as dl2:
                page.click("#csv")
            text2 = pathlib.Path(dl2.value.path()).read_bytes().decode("utf-8-sig")
            check("semicolon CSV option", text2.split("\r\n")[0] == "source;start;end;nights" and text2.split("\r\n")[1] == "airbnb.ics;2027-01-09;2027-01-13;4", text2[:120])
            page.uncheck("#semi")
            gc_paths = page.evaluate("window.__gc.map(e => (e.event ? 'ev:' : 'pv:') + e.path)")
            check("CSV click sent GoatCounter event lmi-availcal-csv", "ev:lmi-availcal-csv" in gc_paths, str(gc_paths))
            check("CSV click beacon reached GoatCounter endpoint", any("p=lmi-availcal-csv" in u and "e=1" in u for u in h.gc_beacons), str(h.gc_beacons))

            # ---- removing a file clears the overlap ----
            page.click("button[data-remove='booking.ics']")
            expect(page.locator("#tStays")).to_have_text("2")
            check("removing booking.ics leaves no overlap callout", page.locator("#overlap .callout").count() == 0)
            check("one calendar left shows the add-a-second hint", "Add a second channel" in page.locator("#overlap").inner_text(), page.locator("#overlap").inner_text())
            page.set_input_files("#file", [str(FIX / "booking.ics")])
            expect(page.locator("#tOverlap")).to_have_text("2")

            # ---- CTA click events ----
            ext_n = len(h.external)
            with page.expect_popup() as pop1:
                page.click("[data-goatcounter-click='lmi-availcal-cta-top']")
            pop = pop1.value
            pop.wait_for_load_state("load")
            check("top CTA opens the Wix listing", pop.url.startswith(LISTING), pop.url)
            pop.close()
            with page.expect_popup() as pop2:
                page.locator("[data-goatcounter-click='lmi-availcal-cta-bottom']").click()
            pop_b = pop2.value
            pop_b.wait_for_load_state("load")
            check("bottom CTA opens the Wix listing", pop_b.url.startswith(LISTING), pop_b.url)
            pop_b.close()
            gc_events = page.evaluate("window.__gc.filter(e => e.event).map(e => e.path)")
            check("top + bottom CTA click events sent with event:true",
                  "lmi-availcal-cta-top" in gc_events and "lmi-availcal-cta-bottom" in gc_events, str(gc_events))
            check("CTA beacons reached GoatCounter endpoint",
                  any("p=lmi-availcal-cta-top" in u for u in h.gc_beacons) and any("p=lmi-availcal-cta-bottom" in u for u in h.gc_beacons))
            wix_reqs = [u for u in h.external[ext_n:] if u.startswith("https://www.wix.com/")]
            check("both CTA clicks requested the listing URL", len(wix_reqs) >= 2 and all(u.startswith(LISTING) for u in wix_reqs), str(wix_reqs))

            # ---- error path: non-iCal file ----
            bad = pathlib.Path(args.shots) / "_not_calendar.txt" if args.shots else pathlib.Path("/tmp/_not_calendar.txt")
            bad.write_text("just some notes, not a calendar")
            try:
                page.set_input_files("#file", [str(bad)])
                expect(page.locator("#msgs .err")).to_contain_text("BEGIN:VCALENDAR")
                check("non-iCal text shows a clear error naming BEGIN:VCALENDAR", "BEGIN:VCALENDAR" in page.locator("#msgs .err").inner_text())
                check("a rejected file does not erase loaded calendars", page.locator("#tStays").inner_text() == "4")
            finally:
                try:
                    bad.unlink()
                except OSError:
                    pass

            # ---- paste iCal text ----
            page.click("#pasteBox summary")
            page.fill("#pasteName", "pasted-direct.ics")
            page.fill("#pasteText", "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270401\r\nDTEND;VALUE=DATE:20270404\r\nSUMMARY:Reserved\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
            page.click("#pasteAdd")
            expect(page.locator("#tStays")).to_have_text("5")
            check("pasted iCal text becomes a calendar with 1 stay", "pasted-direct.ics" in page.locator("#files").inner_text())
            page.click("button[data-remove='pasted-direct.ics']")
            expect(page.locator("#tStays")).to_have_text("4")

            # ---- try a link: success (stubbed host) and failure ----
            page.click("#linkBox summary")
            page.fill("#linkUrl", "https://cal.example.test/vrbo.ics")
            page.click("#linkTry")
            expect(page.locator("#tStays")).to_have_text("8")
            check("try-link loads a CORS-friendly iCal link (Vrbo sample: 4 more stays)", "cal.example.test" in page.locator("#files").inner_text())
            check("Vrbo skipped events reported", "2 skipped" in page.locator("#files").inner_text(), page.locator("#files").inner_text())
            check("Vrbo sample adds no overlap", page.locator("#tOverlap").inner_text() == "2")
            page.fill("#linkUrl", "https://bad.example.test/x.ics")
            page.click("#linkTry")
            expect(page.locator("#msgs .err")).to_contain_text("HTTP 500")
            check("failed link explains the server answer", "HTTP 500" in page.locator("#msgs .err").inner_text())

            # ---- privacy + cleanliness ----
            check("no unexpected external hosts were contacted", h.violations == [], str(h.violations))
            host_ok = all(u.startswith(("https://gc.zgo.at/", "https://prometheus-maker.goatcounter.com/", "https://www.wix.com/", "https://cal.example.test/", "https://bad.example.test/")) for u in h.external)
            check("external requests limited to GoatCounter, Wix (CTA) and the link URLs the test typed", host_ok, str(h.external))
            unexpected = [e for e in errors if "status of 500" not in e]  # the deliberate bad-link test logs a 500
            check("no console errors or page errors (apart from the deliberate 500 link)", unexpected == [], str(errors))
            # FAQ JSON-LD mirrors visible FAQ questions
            ld = page.eval_on_selector_all("script[type='application/ld+json']", "els => els.map(e => JSON.parse(e.textContent))")
            faq_ld = [x for x in ld if x.get("@type") == "FAQPage"]
            app_ld = [x for x in ld if x.get("@type") == "SoftwareApplication"]
            vis_q = page.eval_on_selector_all(".faq summary", "els => els.map(e => e.textContent.trim())")
            check("SoftwareApplication JSON-LD present", len(app_ld) == 1 and app_ld[0]["offers"]["price"] == "0")
            check("FAQPage JSON-LD questions match visible FAQ", len(faq_ld) == 1 and [q["name"] for q in faq_ld[0]["mainEntity"]] == vis_q, str(vis_q))
            check("page has no badge or banner elements", page.locator("[class*='badge'], [class*='banner']").count() == 0)
            ctx.close()

            # ---------------- sample calendars button (fresh page) ----------------
            ctx, page, h, errors = new_page(browser, base, boxes)
            page.click("#sample")
            expect(page.locator("#tStays")).to_have_text("4")
            check("sample button loads 2 files / 4 stays", page.locator("#files .file").count() == 2)
            check("sample shows a 2-night double booking", page.locator("#tOverlap").inner_text() == "2" and page.locator("#overlap .callout-t").inner_text() == "2 nights booked twice")
            check("sample marks booked nights in the calendar (current month kept when it has bookings)", page.locator("#cal .day.booked").count() >= 3)
            b2 = int(page.locator("#tBooked").inner_text()); f2 = int(page.locator("#tFree").inner_text())
            check("sample next-30 tiles sum to 30", b2 + f2 == 30, f"{b2}+{f2}")
            check("sample CSV enabled", not page.locator("#csv").is_disabled())
            check("sample page has no console errors", errors == [], str(errors))
            ctx.close()

            # ---------------- light desktop screenshot ----------------
            if args.shots:
                ctx, page, h, errors = new_page(browser, base, boxes, scheme="light")
                page.set_input_files("#file", [str(FIX / "airbnb.ics"), str(FIX / "booking.ics")])
                expect(page.locator("#tStays")).to_have_text("4")
                page.screenshot(path=str(pathlib.Path(args.shots) / "desktop-light.png"))
                check("light theme renders without console errors", errors == [], str(errors))
                ctx.close()

            # ---------------- mobile 390x844 ----------------
            ctx, page, h, errors = new_page(browser, base, boxes, width=390, height=844, scheme="dark")
            page.set_input_files("#file", [str(FIX / "airbnb.ics"), str(FIX / "booking.ics")])
            expect(page.locator("#tStays")).to_have_text("4")
            overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
            check("mobile 390px: no horizontal page overflow", overflow <= 1, f"overflow={overflow}px")
            tap_small = page.eval_on_selector_all("button, a.btn, a.quiet, label.chk, details summary", "els => els.filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 44; }).map(e => (e.id || e.className || e.tagName) + ':' + Math.round(e.getBoundingClientRect().height))")
            check("mobile: visible controls are at least 44px tall", tap_small == [], str(tap_small))
            check("mobile: calendar cells rendered", page.locator("#cal .day:not(.blank)").count() == 31)
            if args.shots:
                page.screenshot(path=str(pathlib.Path(args.shots) / "mobile-dark.png"))
                page.screenshot(path=str(pathlib.Path(args.shots) / "mobile-full.png"), full_page=True)
            check("mobile page has no console errors", errors == [], str(errors))
            ctx.close()

            # ---------------- 3-file overlap across three sources ----------------
            ctx, page, h, errors = new_page(browser, base, boxes)
            multi = [pathlib.Path(f"/tmp/_ical_x{i}.ics") for i in (1, 2, 3)]
            try:
                for i, (a, b) in enumerate([("20270504", "20270507"), ("20270505", "20270508"), ("20270506", "20270509")], 1):
                    multi[i - 1].write_text(f"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:{a}\r\nDTEND;VALUE=DATE:{b}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
                page.set_input_files("#file", [str(f) for f in multi])
                expect(page.locator("#tStays")).to_have_text("3")
                ov3 = page.locator("#overlap").inner_text()
                check("3 files: overlap callout lists three sources on May 6", "6 May 2027" in ov3 and "_ical_x1.ics × _ical_x2.ics × _ical_x3.ics" in ov3, ov3)
                check("3 files: overlap nights = 3 (May 5, 6, 7)", page.locator("#tOverlap").inner_text() == "3", page.locator("#tOverlap").inner_text())
                check("3-file page has no console errors", errors == [], str(errors))
            finally:
                for f in multi:
                    try: f.unlink()
                    except OSError: pass
            ctx.close()

        finally:
            browser.close()
            srv.shutdown()

    print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
    if FAILED:
        print("FAILED:", FAILED)
        sys.exit(1)


if __name__ == "__main__":
    main()
