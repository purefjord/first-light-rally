#!/usr/bin/env python3
"""Drive a real-time run of the production build and photograph it along the stage.

    uv run --with playwright python tools/shots.py OUT_DIR [--stop 900] [--debug-views] [--skip-intro] [--gpu]

Captures: gate + inspection (unless --skip-intro), chase/cockpit frames at fixed
stage distances during a QA-driven run, the finish and replay shots. Uses the
installed Chrome on the real GPU (ANGLE D3D11). Same driver as qa-browser.py.
--gpu reports WebGL command time per frame via EXT_disjoint_timer_query.
"""
import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
# Start straight, first bends, crest, gallery approach / inside / meltwater,
# mid-stage, forest, mist, fence, final hairpin, finish.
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


def safe(text):
    return "".join(c if c.isalnum() else "_" for c in str(text))[:24]


def intro(page, out):
    page.screenshot(path=str(out / "00-gate.png"))
    page.keyboard.press("i")
    page.wait_for_timeout(2500)
    page.screenshot(path=str(out / "01-inspect-exterior.png"))
    for _ in range(25):
        page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(800)
    page.screenshot(path=str(out / "02-inspect-orbit.png"))
    for n, mode in enumerate(["wheel", "cockpit"], start=3):
        page.locator("#inspect-" + mode).click(timeout=3000)
        page.wait_for_timeout(1500)
        page.screenshot(path=str(out / f"{n:02d}-inspect-{mode}.png"))
    page.locator("#inspect-back").click(timeout=3000)
    wait_phase(page, "gate")


def capture(page, out, name, debug):
    page.screenshot(path=str(out / f"{name}.png"))
    if debug:
        for view, label in ((1, "motion"), (2, "ao")):
            page.evaluate("v => window.__firstLight.post({debugView: v})", view)
            page.wait_for_timeout(60)
            page.screenshot(path=str(out / f"{name}-{label}.png"))
        page.evaluate("window.__firstLight.post({debugView: 0})")


def run(page, out, args):
    page.evaluate("l => window.__qaDriver.line(l)", args.line)
    page.locator("#start").click()
    wait_phase(page, "running", 20000)
    if args.gpu:
        page.evaluate("window.__firstLightGpuTiming.start()")
    cockpit = False
    for i, s in enumerate(STATIONS):
        if s > args.stop:
            break
        page.wait_for_function("s => { const d = window.__firstLight.snapshot(); return d.car.s >= s || d.phase === 'finish'; }",
                               arg=s, timeout=200000)
        want = i % 3 == 2
        if want != cockpit:
            page.keyboard.press("c")
            cockpit = want
            page.wait_for_timeout(120)
        d = snap(page)
        capture(page, out, f"{20 + i:02d}-run-s{s}-{'cockpit' if cockpit else 'chase'}", args.debug_views)
        print(json.dumps({"s": round(d["car"]["s"], 1), "kmh": round(d["car"]["speed"] * 3.6), "t": round(d["time"], 2)}), flush=True)
    if cockpit:
        page.keyboard.press("c")
    if args.gpu:
        page.evaluate("window.__firstLightGpuTiming.stop()")
        page.wait_for_timeout(500)
        report = page.evaluate("window.__firstLightGpuTiming.report()")
        samples = sorted(report.pop("samples"))
        if samples:
            report.update(count=len(samples), medianMs=samples[len(samples) // 2], p95Ms=samples[int(len(samples) * .95)],
                          maxMs=samples[-1])
        print(json.dumps({"gpu": report}), flush=True)
    times = sorted(page.evaluate("window.__firstLight.frameTimes()"))
    if times:
        print(json.dumps({"frames": len(times), "medianMs": times[len(times) // 2], "p95Ms": times[int(len(times) * .95)]}), flush=True)
    if args.stop < 1e9:
        return
    wait_phase(page, "finish", 200000)
    page.wait_for_timeout(1200)
    print(json.dumps({"marks": page.evaluate("window.__firstLight.marks?.() ?? null")}), flush=True)
    page.screenshot(path=str(out / "40-finish.png"))
    page.locator("#watch").click()
    wait_phase(page, "replay")
    dur = snap(page)["replay"]["duration"]
    for k, frac in enumerate([.05, .2, .24, .27, .45, .7, .95]):
        page.wait_for_function("t => window.__firstLight.snapshot().replay.time >= t", arg=dur * frac, timeout=200000)
        page.screenshot(path=str(out / f"{50 + k:02d}-replay-{safe(snap(page)['replay']['shot'])}.png"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", type=Path)
    ap.add_argument("--url", default="http://127.0.0.1:4173/first-light-rally/?qa")
    ap.add_argument("--line", default="dry")
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--channel", default="chrome", help="installed browser channel (chrome/msedge)")
    ap.add_argument("--quick", action="store_true", help="gate + inspection only")
    ap.add_argument("--skip-intro", action="store_true")
    ap.add_argument("--stop", type=float, default=1e9, help="end the run after this stage distance")
    ap.add_argument("--debug-views", action="store_true", help="also capture motion-vector and AO views")
    ap.add_argument("--gpu", action="store_true", help="measure WebGL command time per frame")
    args = ap.parse_args()
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, channel=args.channel,
                                     args=["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"])
        page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and "404" not in m.text and errors.append(m.text))
        install_driver(page)
        if args.gpu:
            page.add_init_script(path=str(ROOT / "tools" / "qa-gpu.js"))
        page.goto(args.url)
        wait_phase(page, "gate", 30000)
        print(json.dumps(page.evaluate("window.__firstLight.renderer()")), flush=True)
        page.wait_for_timeout(1500)
        if not args.skip_intro:
            intro(page, out)
        if not args.quick:
            run(page, out, args)
        print(json.dumps({"errors": errors}))
        browser.close()


if __name__ == "__main__":
    main()
