#!/usr/bin/env python3
"""Deterministic look-dev stations: the same frames every build, for before/after.

    uv run --with playwright --with pillow python tools/lookdev.py OUT_DIR [--only name,name] [--frames 48]

Needs the server running (node tools/serve.mjs). Uses the page's QA photo mode:
the car is placed and settled at a stage distance and framed by a real camera
rig (or an explicit trackside camera). Writes full-size PNGs, 960px JPEGs and
a contact sheet (sheet.jpg). Prints per-station timing and any page errors.
"""
import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright

STATIONS = [
    ("gate",        dict(s=-5, view="hero")),
    ("ridge",       dict(s=40, view="chase")),
    ("sweeper",     dict(s=228, view="trackside", at=242, side=-6.5, height=1.15, fov=.66)),
    ("crest",       dict(s=470, view="chase")),
    ("gallery",     dict(s=606, view="chase")),
    ("gallery-cab", dict(s=640, view="cockpit")),
    ("meltwater",   dict(s=748, offset=1.6, view="trackside", at=756, side=-5.2, height=.9, fov=.81)),
    ("three-qtr",   dict(s=200, view="finish")),
    ("forest",      dict(s=1500, view="chase")),
    ("cab-open",    dict(s=1150, view="cockpit")),
    ("mist",        dict(s=2050, view="chase")),
    ("fence",       dict(s=2508, view="trackside", at=2520, side=6.3, height=1.22, fov=.72)),
    ("hairpin",     dict(s=2700, view="chase")),
    ("finish",      dict(s=2985, view="trackside", at=3012, side=-6.3, height=1.35, fov=.75)),
    # Sky studies from the ridge: toward the low sun, and away from it.
    ("sky-sun",     dict(s=228, view="chase", eye=[74, 238, 205], target=[74 + 590, 238 + 330, 205 + 740], fov=1.1)),
    ("sky-away",    dict(s=228, view="chase", eye=[74, 238, 205], target=[74 - 620, 238 + 300, 205 + 480], fov=1.1)),
    # Terrain studies (M3): piers of the cloud-line viaduct seen from the lower
    # switchback, and the massifs to the north from high above the stage.
    ("viaduct",     dict(s=2100, view="chase", eye=[472, 101.5, 425], target=[405, 152, 360], fov=1.0)),
    ("vista",       dict(s=1260, view="chase", eye=[300, 380, 200], target=[900, 430, 2300], fov=0.9)),
]

# M10 rally-kit close-ups (--kit): every part at the distance where an enthusiast would look.
KIT_STATIONS = [
    ("kit-cockpit",  dict(s=1150, view="cockpit")),
    ("kit-front",    dict(s=200, view="trackside", **{"from": [0, 0.9, 3.9], "aim": [0, 0.35, 0.5], "fov": 0.6})),
    ("kit-left",     dict(s=200, view="trackside", **{"from": [-1.4, 1.05, 0.1], "aim": [0.1, -0.1, 0.0], "fov": 0.95})),
    ("kit-right",    dict(s=200, view="trackside", **{"from": [1.4, 1.05, 0.0], "aim": [-0.1, -0.1, 0.0], "fov": 0.95})),
    ("kit-rear",     dict(s=200, view="trackside", **{"from": [0, 1.2, -4.2], "aim": [0, 0.25, -1.6], "fov": 0.6})),
    ("kit-roof",     dict(s=200, view="trackside", **{"from": [-1.2, 1.9, 1.6], "aim": [0, 0.8, 0.1], "fov": 0.6})),
    ("kit-inside",   dict(s=200, view="trackside", **{"from": [0.0, 0.45, 0.55], "aim": [0.0, 0.35, -0.5], "fov": 1.2})),
    ("kit-names",    dict(s=200, view="trackside", **{"from": [2.4, 0.8, -1.0], "aim": [0.7, 0.5, -0.95], "fov": 0.35})),
    ("kit-marks",    dict(s=200, view="trackside", **{"from": [-1.3, 1.1, 1.6], "aim": [-0.55, 0.3, 0.9], "fov": 0.35})),
    ("kit-wheel",    dict(s=200, view="trackside", at=201.6, side=-2.3, height=0.45, fov=0.32)),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out", type=Path)
    ap.add_argument("--url", default="http://127.0.0.1:4173/first-light-rally/?qa")
    ap.add_argument("--only", default="")
    ap.add_argument("--frames", type=int, default=48, help="frames to render before capture (TAA convergence)")
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--channel", default="chrome")
    ap.add_argument("--post", default="", help='JSON post settings override, e.g. {"power":1.2}')
    ap.add_argument("--clouds", default="", help='JSON cloud settings, e.g. {"coverage":0.8}')
    ap.add_argument("--debug", type=lambda s: [int(v) for v in s.split(",")], default=[],
                    help="also capture debug views: 1 motion, 2 AO, 3 probe panorama, 4 probe mip 3")
    ap.add_argument("--marks", default="", help="lay a fixed-step QA run's tyre marks first (dry/wet/wide)")
    ap.add_argument("--kit", action="store_true", help="run the M10 rally-kit close-up set instead of the stations")
    ap.add_argument("--view", action="append", default=[],
                    help='ad-hoc station NAME=JSON photo params (repeatable); with only --view, '
                         'no built-in stations run, e.g. --view tree=\'{"s":1500,"eye":[0,1,0],"target":[1,1,0]}\'')
    args = ap.parse_args()
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    wanted = set(filter(None, args.only.split(",")))
    extra = [(v.split("=", 1)[0], json.loads(v.split("=", 1)[1])) for v in args.view]
    pool = KIT_STATIONS if args.kit else STATIONS
    stations = [] if extra and not wanted else [s for s in pool if not wanted or s[0] in wanted]
    stations += extra
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, channel=args.channel,
                                     args=["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"])
        page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: m.type == "error" and "favicon" not in m.text and "404" not in m.text and errors.append(m.text))
        if args.marks:
            root = Path(__file__).resolve().parent.parent
            course = (root / "src/course.js").read_text(encoding="utf-8").replace("export ", "")
            driver = (root / "tools/qa-driver.mjs").read_text(encoding="utf-8").replace("export ", "")
            # The driver redeclares helpers that course.js also defines: own block.
            page.add_init_script("(() => {\n" + course + "\n{\n" + driver +
                                 "\nwindow.__qaDrive = (car, line) => drive(car, line, sample);\n}\n})();")
        page.goto(args.url)
        page.wait_for_function("window.__firstLight?.snapshot().phase === 'gate'", timeout=30000)
        print(json.dumps(page.evaluate("window.__firstLight.renderer()")), flush=True)
        if args.marks:
            print("marks:", json.dumps(page.evaluate("l => window.__firstLight.simulateMarks(car => window.__qaDrive(car, l))", args.marks)), flush=True)
        if args.post:
            print("post:", json.dumps(page.evaluate("s => window.__firstLight.post(s)", json.loads(args.post))), flush=True)
        if args.clouds:
            print("clouds:", json.dumps(page.evaluate("s => window.__firstLight.clouds(s)", json.loads(args.clouds))), flush=True)
        shots = []
        for name, params in stations:
            page.evaluate("p => window.__firstLight.photo(p)", params)
            page.wait_for_function("n => window.__firstLight.photoFrames() >= n", arg=args.frames, timeout=60000)
            path = out / f"{name}.png"
            page.screenshot(path=str(path))
            for view in args.debug:
                page.evaluate("v => window.__firstLight.post({debugView: v})", view)
                page.wait_for_timeout(80)
                page.screenshot(path=str(out / f"{name}-debug{view}.png"))
                page.evaluate("window.__firstLight.post({debugView: 0})")
            shots.append((name, path))
            print(name, flush=True)
        browser.close()
    try:
        from PIL import Image, ImageDraw
        thumbs = []
        for name, path in shots:
            im = Image.open(path).convert("RGB")
            im.resize((960, 540), Image.LANCZOS).save(out / f"{name}.jpg", quality=86)
            t = im.resize((640, 360), Image.LANCZOS)
            ImageDraw.Draw(t).text((8, 6), name, fill=(255, 120, 70))
            thumbs.append(t)
        cols = 3
        rows = (len(thumbs) + cols - 1) // cols
        sheet = Image.new("RGB", (cols * 640, rows * 360), (12, 12, 12))
        for i, t in enumerate(thumbs):
            sheet.paste(t, ((i % cols) * 640, (i // cols) * 360))
        sheet.save(out / "sheet.jpg", quality=84)
    except ImportError:
        pass
    print(json.dumps({"errors": errors}))
    if errors:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
