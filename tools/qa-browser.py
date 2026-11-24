#!/usr/bin/env python3
"""Drive the production URL via the page's Gamepad API and real Chromium key events.

Requires Python Playwright and a Chromium executable. Keep the source checkout
available to the harness so its external route planner can read the course.
"""
import argparse
import base64
import json
import math
import os
from pathlib import Path
import shutil
import statistics

from playwright.sync_api import TimeoutError as PlaywrightTimeout, sync_playwright

ROOT = Path(__file__).resolve().parent.parent



def parser():
    settings = argparse.ArgumentParser(description=__doc__)
    settings.add_argument("url", help="Full production URL, including ?qa")
    settings.add_argument("--chromium", default=os.environ.get("CHROMIUM") or shutil.which("chromium"))
    settings.add_argument("--output", type=Path, default=ROOT / ".work" / "qa")
    settings.add_argument("--headed", action="store_true")
    settings.add_argument("--software", action="store_true", help="Use ANGLE SwiftShader explicitly")
    settings.add_argument("--gpu-timing", action="store_true", help="Measure WebGL command time if the timer-query extension is available")
    settings.add_argument("--line", action="append", choices=("dry", "wet", "wide"))
    settings.add_argument("--capture", action="store_true", help="Record the full wide run and corresponding replay")
    settings.add_argument("--smoke-only", action="store_true")
    settings.add_argument("--width", type=int, default=1920)
    settings.add_argument("--height", type=int, default=1080)
    return settings.parse_args()


def install_driver(page):
    course = (ROOT / "src/course.js").read_text().replace("export ", "")
    driver = (ROOT / "tools/qa-driver.mjs").read_text().replace("export ", "")
    client = (ROOT / "tools/qa-client.js").read_text().replace("export ", "")
    page.add_init_script("(() => {\n" + course + "\n{\n" + driver + client + "\nattachDriver(sample, drive);\n}\n})();")


def state(page):
    return page.evaluate("window.__firstLight.snapshot()")


def wait_phase(page, phase, timeout=10000):
    page.wait_for_function(
        "phase => window.__firstLight?.snapshot().phase === phase",
        arg=phase,
        timeout=timeout,
    )
    return state(page)


def start(page):
    page.locator("#start").click()
    wait_phase(page, "countdown")
    wait_phase(page, "running")


def smoke(page):
    start(page)
    page.keyboard.down("ArrowUp")
    page.wait_for_function("window.__firstLight.snapshot().car.speed > 5")
    page.keyboard.up("ArrowUp")
    page.keyboard.press("Escape")
    paused = wait_phase(page, "paused")
    page.wait_for_timeout(450)
    assert paused["time"] == state(page)["time"], "Pause advanced the run clock"
    page.keyboard.press("Escape")
    wait_phase(page, "running")
    page.keyboard.press("Backspace")
    recovery = page.wait_for_function("window.__firstLight.snapshot().attempt.recoveries === 1")
    recovery.dispose()
    assert state(page)["attempt"]["eligible"] is False, "Recovered attempt remains eligible"
    page.keyboard.press("r")
    reboot = wait_phase(page, "countdown")
    assert reboot["attempt"]["eligible"], "Restart did not restore eligibility"
    assert reboot["attempt"]["recoveries"] == 0, "Restart kept prior recovery count"
    return {"keyboardAcceleration": True, "pauseFreezesClock": True, "recoveryDisqualifies": True, "quickRestartResets": True}


def begin_recording(page):
    page.evaluate("window.__firstLight.startCapture()")


def save_capture(page, name):
    page.evaluate("""async () => {
      const blob = await window.__firstLight.stopCapture();
      window.__qaVideo = blob;
    }""")
    size = page.evaluate("window.__qaVideo.size")
    assert size > 0, "MediaRecorder produced an empty file"
    with name.open("wb") as stream:
        chunk = 393216
        for start_byte in range(0, size, chunk):
            encoded = page.evaluate("""async ([start, end]) => new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result.split(',')[1]);
              reader.onerror = reject;
              reader.readAsDataURL(window.__qaVideo.slice(start, end));
            })""", [start_byte, min(start_byte + chunk, size)])
            stream.write(base64.b64decode(encoded))
    page.evaluate("delete window.__qaVideo")


def frame_stats(frames):
    assert frames, "No production frame timings recorded"
    ranked = sorted(frames)
    return {"count": len(ranked), "medianMs": statistics.median(ranked),
            "p95Ms": ranked[max(0, math.ceil(len(ranked) * .95) - 1)]}


def gpu_stats(page):
    page.evaluate("window.__firstLightGpuTiming.stop()")
    try:
        page.wait_for_function("window.__firstLightGpuTiming.report().pending === 0", timeout=1500)
    except PlaywrightTimeout:
        pass
    report = page.evaluate("window.__firstLightGpuTiming.report()")
    samples = report.pop("samples")
    if samples:
        report.update(frame_stats(samples))
    return report


def run_line(page, line, output, capture, gpu_timing):
    page.evaluate("line => window.__qaDriver.line(line)", line)
    if state(page)["phase"] == "gate":
        page.locator("#start").click()
        wait_phase(page, "countdown")
    if capture:
        begin_recording(page)
    if gpu_timing:
        page.evaluate("window.__firstLightGpuTiming.start()")
    frames_before = len(page.evaluate("window.__firstLight.frameTimes()"))
    result = wait_phase(page, "finish", timeout=330000)
    gpu_report = gpu_stats(page) if gpu_timing else None
    metrics = page.evaluate("window.__qaDriver.report()")
    frames = page.evaluate("window.__firstLight.frameTimes()")
    if capture:
        save_capture(page, output / "wide-gameplay.webm")
    assert result["attempt"]["eligible"], f"{line} result was ineligible"
    assert len(result["attempt"]["splits"]) == 3 and all(result["attempt"]["splits"]), f"{line} did not traverse all timing gates"
    assert result["best"], "Valid finish did not produce a personal best"
    report = {"time": result["time"], "splits": result["attempt"]["splits"],
              "best": result["best"], "metrics": metrics,
              "frameTimes": frame_stats(frames[frames_before:])}
    if gpu_report is not None:
        report["webglCommandTimes"] = gpu_report
    if line == "dry":
        assert all(wheel is None for wheel in metrics["galleryWet"]), "Outside line crossed water"
    if line == "wet":
        assert all(wheel is not None for wheel in metrics["galleryWet"]), "Inside line missed at least one wet contact"
        assert len({wheel["s"] for wheel in metrics["galleryWet"]}) == 4, "Wet onsets were not distinct"
    if line == "wide":
        if capture:
            begin_recording(page)
        page.locator("#watch").click()
        initial = wait_phase(page, "replay")
        duration = initial["replay"]["duration"]
        page.wait_for_function("""duration => {
          const s = window.__firstLight.snapshot();
          return s.phase !== 'replay' || s.replay.time >= duration - .12;
        }""", arg=duration, timeout=330000)
        if capture:
            save_capture(page, output / "wide-replay.webm")
        traces = page.evaluate("window.__qaDriver.traces")
        assert traces["run"] and traces["replay"], "Run or replay omitted the gallery"
        (output / "gallery-traces.json").write_text(json.dumps(traces))
        run_min = min(traces["run"], key=lambda frame: frame["offset"])
        replay_min = min(traces["replay"], key=lambda frame: frame["offset"])
        assert run_min["offset"] < -2.65, "Wide run did not run wide"
        assert abs(run_min["offset"] - replay_min["offset"]) < .35, "Replay diverged from recorded line"
        report["replay"] = {"duration": duration, "runMin": run_min, "replayMin": replay_min}
    return report


def main():
    args = parser()
    args.output.mkdir(parents=True, exist_ok=True)
    launch_args = ["--no-sandbox"]
    if args.software:
        launch_args += ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.chromium, headless=not args.headed,
                                             args=launch_args, ignore_default_args=["--mute-audio"])
        page = browser.new_page(viewport={"width": args.width, "height": args.height}, device_scale_factor=1)
        faults = []
        page.on("pageerror", lambda error: faults.append(str(error)))
        install_driver(page)
        if args.gpu_timing:
            page.add_init_script(path=ROOT / "tools" / "qa-gpu.js")
        page.goto(args.url)
        wait_phase(page, "gate")
        renderer = page.evaluate("window.__firstLight.renderer()")
        renderer_name = renderer["renderer"].lower()
        software = args.software or any(name in renderer_name for name in ("swiftshader", "llvmpipe", "software"))
        report = {"browser": browser.version, "renderer": renderer,
                  "viewport": [args.width, args.height], "software": software,
                  "smoke": smoke(page), "runs": {}}
        print(json.dumps(report), flush=True)
        if not args.smoke_only:
            lines = args.line or ["dry", "wet", "wide"]
            for index, line in enumerate(lines):
                if index:
                    page.goto(args.url)
                    wait_phase(page, "gate")
                result = run_line(page, line, args.output, args.capture and line == "wide", args.gpu_timing)
                report["runs"][line] = result
                print(json.dumps({line: result}), flush=True)
            expected = state(page)["best"]
            assert expected
            page.reload()
            wait_phase(page, "gate")
            assert state(page)["best"] == expected, "Personal best failed to survive reload"
            report["personalBestSurvivesReload"] = True
        report["pageErrors"] = faults
        (args.output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
        assert not faults, faults
        browser.close()


if __name__ == "__main__":
    main()
