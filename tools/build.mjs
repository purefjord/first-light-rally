import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(root, 'dist');
const pending = resolve(root, 'dist.new');
const diskCapacity = 1_400_000;
const modules = new Map();
const definitions = [];

async function bundle(filename) {
  if (modules.has(filename)) return modules.get(filename);
  const id = 'module' + modules.size;
  modules.set(filename, id);
  let source = await readFile(filename, 'utf8');
  const imports = /^import\s*\{([^}]+)\}\s*from\s*(['"])(\.\/[^'"]+)\2;[ \t]*$/gm;
  for (const statement of source.matchAll(imports)) {
    const imported = fileURLToPath(new URL(statement[3], pathToFileURL(filename)));
    const from = await bundle(imported);
    const destructuring = statement[1].replace(/\s+as\s+/g, ': ');
    source = source.replace(statement[0], `const {${destructuring}} = ${from};`);
  }
  const names = [];
  source = source.replace(/^export (const|let|class|function) (\w+)/gm, (_, kind, name) => {
    names.push(name);
    return kind + ' ' + name;
  });
  if (/^(import|export)\s/m.test(source)) throw new Error('Unsupported module syntax in ' + relative(root, filename));
  definitions.push(`// ${relative(root, filename)}\nconst ${id} = (() => {\n${source}\nreturn { ${names.join(', ')} };\n})();`);
  return id;
}

const [template, css, credits] = await Promise.all([
  readFile(resolve(root, 'index.html'), 'utf8'),
  readFile(resolve(root, 'style.css'), 'utf8'),
  readFile(resolve(root, 'CREDITS.txt'), 'utf8')
]);
await bundle(resolve(root, 'src/main.js'));
const runtime = definitions.join('\n\n');
const assetMarkup = /<(?:img|picture|source|audio|video|iframe|object|embed)\b|data\s*:\s*(?:image|audio|video|font)\//i;
const embeddedBytes = /(?:['"`][A-Za-z0-9+\/_-]{256,}={0,2}['"`])|(?:['"`]data:[^'"`]+;base64,)/i;
const remoteLoader = /\b(?:fetch|importScripts)\s*\(|\bnew\s+(?:XMLHttpRequest|WebSocket|Image|Audio|FontFace)\s*\(/;
if (assetMarkup.test(template) || /\burl\s*\(/i.test(css) || embeddedBytes.test(runtime) || remoteLoader.test(runtime)) {
  throw new Error('First Light Rally runtime must generate its content locally from source code.');
}
const html = template
  .replace('<link rel="stylesheet" href="./style.css">', () => '<style>\n' + css + '\n</style>')
  .replace('<script type="module" src="./src/main.js"></script>',
    () => '<script>\n"use strict";\n' + runtime.replace(/<\/script/gi, '<\\/script') + '\n</script>');
const documentMarkup = html.replace(/<script>[^]*?<\/script>/gi, '');
if (/<(?:script|link|style)\b[^>]*\b(?:src|href)\s*=/i.test(documentMarkup) ||
    /\w+\s*=\s*['"](?:https?:)?\/\//i.test(documentMarkup)) {
  throw new Error('Production HTML contains external resources.');
}
const size = Buffer.byteLength(html) + Buffer.byteLength(credits);
if (size > diskCapacity) throw new Error(`Production payload exceeds 1.4 MB by ${size - diskCapacity} bytes.`);
await rm(pending, { recursive: true, force: true });
await mkdir(pending, { recursive: true });
await Promise.all([
  writeFile(resolve(pending, 'index.html'), html),
  writeFile(resolve(pending, 'CREDITS.txt'), credits)
]);
await rm(output, { recursive: true, force: true });
await rename(pending, output);
console.log(`First Light Rally – ${size.toLocaleString('en-US')} / ${diskCapacity.toLocaleString('en-US')} bytes`);
