# Cold start time: fresh browser profile per run (no shader cache), prints the
# boot timeline from the QA API. Server must be running (node tools/serve.mjs).
import json, time, tempfile
from playwright.sync_api import sync_playwright
url = "http://127.0.0.1:4173/first-light-rally/?qa"
with sync_playwright() as p:
    for run in range(3):
        d = tempfile.mkdtemp()
        ctx = p.chromium.launch_persistent_context(d, channel="chrome", headless=True, viewport={"width": 1920, "height": 1080},
            args=["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"])
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        t0 = time.time()
        page.goto(url)
        page.wait_for_function("window.__firstLight?.snapshot().phase === 'gate'", timeout=60000)
        t1 = time.time()
        info = page.evaluate("window.__firstLight.terrain().boot")
        print(json.dumps({"cold_ready_s": round(t1 - t0, 2), "terrain": {k: round(v) for k, v in info.items()}, "errors": errors}))
        ctx.close()
