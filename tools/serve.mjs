import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.env.FIRST_LIGHT_DIRECTORY || resolve(dirname(fileURLToPath(import.meta.url)), '../dist'));
const port = Number(process.env.FIRST_LIGHT_PORT || 4173);
const mount = '/first-light-rally/';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.mjs': 'text/javascript' };
const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, 'http://127.0.0.1');
    if (pathname === '/' || pathname === mount.slice(0, -1)) {
      response.writeHead(302, { Location: mount });
      response.end();
      return;
    }
    if (!pathname.startsWith(mount)) throw new Error('Unknown route');
    const relative = decodeURIComponent(pathname.slice(mount.length)) || 'index.html';
    const filename = resolve(root, relative);
    if (!filename.startsWith(root + sep)) throw new Error('Unknown route');
    const data = await readFile(filename);
    response.writeHead(200, {
      'Content-Type': (types[extname(filename)] || 'application/octet-stream') + '; charset=utf-8',
      'Content-Length': data.length,
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Stage build missing. Run npm run build first.');
  }
});

server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}${mount}`));
