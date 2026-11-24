#!/usr/bin/env python3
"""Photograph the production build at fixed stage positions for visual review.

    uv run --with playwright python tools/shots.py OUT_DIR [--url URL] [--line dry]

Captures: gate, inspection (exterior/cockpit/wheel), chase + cockpit along the
stage at fixed distances, and replay shots. Uses the real GPU (ANGLE D3D11) via
Playwright's bundled Chromium. Same driver as qa-browser.py.
"""
import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
# Stage distances (metres) worth looking at: start straight, first bends,
# crest, gallery approach / inside / exit meltwater, mid-stage, fence, finish.
STATIONS = [40, 180, 330, 480, 690, 740, 800, 870, 1150, 1500, 1900, 2300, 2700, 2950]


def install_driver(page):
    course = (ROOT / "src/course.js").read_text(encoding="utf-8").replace("export ", "")
    driver = (ROOT / "tools/qa-driver.mjs").read_text(encoding="utf-8").replace("export ", "")
    client = (ROOT / "tools/qa-client.js").read_text(encoding="utf-8").replace("export ", "")
    page.add_init_script("(() => {\n" + course + "\n{\n" + driver + client + "\nattachDriver(sample, drive);\n}\n})();")


def snap(page):
    return page.evaluate("window.__firstLight.snapshot()")


def wait_phase(page, phase, timeout=15000):
    page.wait_for_function("p => window.__firstLight?.snapshot().phase === p", arg=phase, timeout=timeout)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", type=Path)
    ap.add_argument("--url", default="http://127.0.0.1:4173/first-light-rally/?qa")
    ap.add_argument("--line", default="dry")
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--channel", default="chrome", help="installed browser channel (chrome/msedge)")
    ap.add_argument("--quick", action="store_true", help="gate + inspection only")
    args = ap.parse_args()
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, channel=args.channel, args=[
            "--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"])
        page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and errors.append(m.text))
        install_driver(page)
        page.goto(args.url)
        wait_phase(page, "gate")
        info = page.evaluate("window.__firstLight.renderer()")
        print(json.dumps(info), flush=True)
        page.wait_for_timeout(1500)
        page.screenshot(path=str(out / "00-gate.png"))

        # Inspection: exterior, then cycle modes with the on-screen controls if present.
        page.keyboard.press("i")
        page.wait_for_timeout(2500)
        page.screenshot(path=str(out / "01-inspect-a.png"))
        for k, key in enumerate(["ArrowLeft"] * 25):
            page.keyboard.press(key)
        page.wait_for_timeout(800)
        page.screenshot(path=str(out / "02-inspect-orbit.png"))
        buttons = page.evaluate("""() => [...document.querySelectorAll('#inspection button, [data-inspect], .inspection button')]
            .filter(b => b.offsetParent).map(b => b.id || b.textContent.trim())""")
        print("inspection buttons:", buttons, flush=True)
        n = 3
        for label in buttons:
            if not label or any(w in label.lower() for w in ("back", "close", "start", "exit", "drive")):
                continue
            try:
                page.get_by_role("button", name=label).first.click(timeout=1500)
            except Exception:
                try:
                    page.locator("#" + label).click(timeout=1500)
                except Exception:
                    continue
            page.wait_for_timeout(1500)
            safe = "".join(c if c.isalnum() else "_" for c in label)[:24]
            page.screenshot(path=str(out / f"{n:02d}-inspect-{safe}.png"))
            n += 1
        if args.quick:
            print(json.dumps({"errors": errors}))
            browser.close()
            return

        page.goto(args.url)
        wait_phase(page, "gate")
        page.evaluate("l => window.__qaDriver.line(l)", args.line)
        page.locator("#start").click()
        wait_phase(page, "running", 20000)
        cockpit = False
        for i, s in enumerate(STATIONS):
            page.wait_for_function("s => { const d = window.__firstLight.snapshot(); return d.car.s >= s || d.phase === 'finish'; }",
                                   arg=s, timeout=200000)
            # Alternate chase / cockpit every other station.
            want = i % 3 == 2
            if want != cockpit:
                page.keyboard.press("c")
                cockpit = want
                page.wait_for_timeout(120)
            d = snap(page)
            page.screenshot(path=str(out / f"{20 + i:02d}-run-s{s}-{'cockpit' if cockpit else 'chase'}.png"))
            print(json.dumps({"s": round(d["car"]["s"], 1), "kmh": round(d["car"]["speed"] * 3.6), "t": d["time"]}), flush=True)
        if cockpit:
            page.keyboard.press("c")
        wait_phase(page, "finish", 200000)
        page.wait_for_timeout(1200)
        page.screenshot(path=str(out / "40-finish.png"))
        page.locator("#watch").click()
        wait_phase(page, "replay")
        dur = snap(page)["replay"]["duration"]
        for k, frac in enumerate([.05, .2, .24, .27, .45, .7, .95]):
            page.wait_for_function("t => window.__firstLight.snapshot().replay.time >= t", arg=dur * frac, timeout=200000)
            shot = snap(page)["replay"]["shot"]
            safe = "".join(c if c.isalnum() else "_" for c in str(shot))[:20]
            page.screenshot(path=str(out / f"{50 + k:02d}-replay-{safe}.png"))
        times = page.evaluate("window.__firstLight.frameTimes()")
        if times:
            t = sorted(times)
            print(json.dumps({"frames": len(t), "medianMs": t[len(t) // 2], "p95Ms": t[int(len(t) * .95)]}))
        print(json.dumps({"errors": errors}))
        browser.close()


if __name__ == "__main__":
    main()
