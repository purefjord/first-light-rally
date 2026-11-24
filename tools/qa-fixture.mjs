// Prepare an isolated browser QA deployment from an existing production build.
// The production build itself is copied verbatim and remains unchanged.
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const [build, output] = process.argv.slice(2);
if (!build || !output || resolve(build) === resolve(output)) {
  throw new Error('Usage: node tools/qa-fixture.mjs <production-directory> <separate-qa-directory>');
}
await mkdir(output, { recursive: true });
await cp(build, output, { recursive: true });
await mkdir(resolve(output, 'qa'), { recursive: true });
const files = {
  './qa-fixture.js': 'runner.js',
  './qa-client.js': 'client.js',
  './qa-driver.mjs': 'driver.mjs',
  '../src/course.js': 'course.js',
};
for (const [source, name] of Object.entries(files)) {
  await cp(new URL(source, import.meta.url), resolve(output, 'qa', name));
}
const index = await readFile(resolve(build, 'index.html'), 'utf8');
const qa = index
  .replace(/<title>.*?<\/title>/, '<title>First Light Rally QA</title>')
  .replace('</body>', `<aside id="qa-controls" aria-label="Browser verification">
  <button type="button" data-line="dry">Drive dry line</button>
  <button type="button" data-line="wet">Drive wet line</button>
  <button type="button" data-line="wide">Drive wide and record</button>
  <button type="button" id="qa-hide" aria-label="Minimize test controls">−</button>
  <output id="qa-report" aria-live="polite"></output>
  <div id="qa-files"></div>
</aside>
<style>
#qa-controls { position: fixed; z-index: 99; bottom: 0; left: 0; padding: 5px; background: #111c; color: white; font: 12px monospace; }
#qa-controls > output { display: block; max-width: 58vw; white-space: pre-wrap; }
#qa-controls > output:empty { display: none; }
#qa-controls button, #qa-controls a { margin-right: 5px; }
#qa-controls a { color: white; }
#qa-controls.min > :not(#qa-hide) { display: none; }
</style>
<script type="module" src="./qa/runner.js"></script>
</body>`);
await writeFile(resolve(output, 'qa.html'), qa);
