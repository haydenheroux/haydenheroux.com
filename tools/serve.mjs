#!/usr/bin/env node
/**
 * Zero-dependency static file server for the built site.
 *
 * Usage: node tools/serve.mjs [dir] [--port N]   (defaults: public, 8080)
 *
 * Serves exactly what is on disk, so the tree-sitter-highlighted HTML from
 * `npm run build` is what you see. Hugo's dev server (`npm run serve`) cannot
 * show it, because the highlighting pass runs after the build.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { createServer } from 'node:http';

const args = process.argv.slice(2);
const portFlag = args.indexOf('--port');
const port = Number(portFlag >= 0 ? args.splice(portFlag, 2)[1] : process.env.PORT ?? 8080);
const root = resolve(args[0] ?? 'public');

const TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

function target(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  const file = resolve(join(root, normalize(decoded)));
  if (file !== root && !file.startsWith(root + sep)) return null; // path traversal
  if (existsSync(file) && statSync(file).isDirectory()) return join(file, 'index.html');
  if (!existsSync(file) && existsSync(`${file}.html`)) return `${file}.html`;
  return file;
}

createServer((request, response) => {
  let file = target(request.url ?? '/');
  if (file === null || !existsSync(file) || !statSync(file).isFile()) {
    file = join(root, '404.html');
    if (!existsSync(file)) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Not found\n');
      return;
    }
    response.writeHead(404, { 'content-type': TYPES['.html'] });
  } else {
    response.writeHead(200, {
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    });
  }
  createReadStream(file).pipe(response);
}).listen(port, '127.0.0.1', () => {
  console.log(`serving ${root} at http://localhost:${port}/`);
});
