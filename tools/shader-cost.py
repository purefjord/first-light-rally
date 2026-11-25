#!/usr/bin/env python3
"""Shader compile-cost profiler (cold ANGLE/D3D11 link time per program).

    uv run --with playwright python tools/shader-cost.py capture OUT_DIR
        Loads the game (server running), records every linked program's sources
        as OUT_DIR/NN.vert + NN.frag, then times each one cold.
    uv run --with playwright python tools/shader-cost.py time VERT FRAG [FRAG ...]
        Times fragment variants against one vertex shader (for ablations: copy a
        .frag, stub a branch, compare).

Each measurement links in a fresh page with a random comment so neither ANGLE's
program cache nor Chrome's disk cache can answer. Reported in milliseconds, two runs.
The first-frame critical path is serial: what matters is the sum over programs the
first frame uses. (M9c found the general mesh variant at 2.0 s; see docs/STATUS.md.)
"""
import random
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ARGS = ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"]
HOOK = """(() => {
  const P = WebGL2RenderingContext.prototype, source = new Map(); window.__programs = [];
  const shaderSource = P.shaderSource;
  P.shaderSource = function (s, t) { source.set(s, t); return shaderSource.call(this, s, t); };
  const attach = P.attachShader;
  P.attachShader = function (p, s) { (p.__sources ??= []).push(source.get(s)); return attach.call(this, p, s); };
  const link = P.linkProgram;
  P.linkProgram = function (p) { window.__programs.push(p.__sources); return link.call(this, p); };
})();"""
TIME = """([vertex, fragment]) => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const compile = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; };
  const started = performance.now();
  const program = gl.createProgram();
  const f = compile(gl.FRAGMENT_SHADER, fragment);
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, f);
  gl.linkProgram(program);
  const ok = gl.getProgramParameter(program, gl.LINK_STATUS);
  return { ms: Math.round(performance.now() - started), ok,
    log: ok ? '' : (gl.getShaderInfoLog(f) || gl.getProgramInfoLog(program)).slice(0, 300) };
}"""


def salted(text):
    nonce = f"\n// nonce {random.random()}\n"
    lines = text.split("\n", 1)
    return lines[0] + nonce + (lines[1] if len(lines) > 1 else "")


def time_pairs(browser_context, pairs):
    page = browser_context.new_page()
    page.goto("about:blank")
    results = []
    for name, vertex, fragment in pairs:
        runs = []
        for _ in range(2):
            r = page.evaluate(TIME, [salted(vertex), salted(fragment)])
            if not r["ok"]:
                runs = ["FAILED: " + r["log"]]
                break
            runs.append(r["ms"])
        results.append((name, runs))
        print(name, runs, flush=True)
    return results


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    with sync_playwright() as p:
        context = p.chromium.launch_persistent_context(tempfile.mkdtemp(), channel="chrome", headless=True,
                                                       viewport={"width": 1920, "height": 1080}, args=ARGS)
        if mode == "capture":
            out = Path(sys.argv[2])
            out.mkdir(parents=True, exist_ok=True)
            page = context.new_page()
            page.add_init_script(HOOK)
            page.goto("http://127.0.0.1:4173/first-light-rally/?qa")
            page.wait_for_function("window.__firstLight?.snapshot().phase === 'gate'", timeout=60000)
            programs = page.evaluate("window.__programs")
            pairs = []
            for index, (vertex, fragment) in enumerate(programs):
                (out / f"{index:02d}.vert").write_text(vertex)
                (out / f"{index:02d}.frag").write_text(fragment)
                defines = " ".join(line[8:] for line in fragment.splitlines()[:4] if line.startswith("#define"))
                pairs.append((f"{index:02d} {len(fragment):6d} chars {defines}", vertex, fragment))
            results = time_pairs(context, pairs)
            costs = [(runs[0], name) for name, runs in results if runs and isinstance(runs[0], int)]
            print("\nslowest:", *[f"  {ms:5d} ms  {name}" for ms, name in sorted(costs, reverse=True)[:6]], sep="\n")
            print("total", sum(ms for ms, _ in costs), "ms over", len(costs), "programs")
        elif mode == "time":
            vertex = Path(sys.argv[2]).read_text()
            time_pairs(context, [(Path(f).name, vertex, Path(f).read_text()) for f in sys.argv[3:]])
        else:
            print(__doc__)
        context.close()


if __name__ == "__main__":
    main()
