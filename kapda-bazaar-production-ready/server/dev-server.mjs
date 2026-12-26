import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiRouter } from './router.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function loadEnvFile() {
  const envPath = path.join(rootDir, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnvFile();
const handleApi = createApiRouter();
const port = Number(process.env.PORT || 3000);

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url || '/', `http://localhost:${port}`);
    if (reqUrl.pathname.startsWith('/api/')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bodyBuffer = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
      }
      const webReq = new Request(reqUrl.toString(), {
        method: req.method,
        headers,
        body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : bodyBuffer,
      });
      const webRes = await handleApi(webReq);
      res.statusCode = webRes.status;
      webRes.headers.forEach((val, key) => {
        if (key.toLowerCase() === 'set-cookie') {
          const prev = res.getHeader('Set-Cookie');
          const list = Array.isArray(prev) ? prev : prev ? [String(prev)] : [];
          res.setHeader('Set-Cookie', [...list, val]);
        } else {
          res.setHeader(key, val);
        }
      });
      const out = Buffer.from(await webRes.arrayBuffer());
      res.end(out);
      return;
    }

    const htmlPath = path.join(rootDir, 'frontend', 'index.html');
    const html = fs.readFileSync(htmlPath);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(html);
  } catch (err) {
    console.error('Dev server error:', err);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Dev server error' }));
  }
});

server.listen(port, () => {
  console.log(`Kapda Bazaar local server running at http://localhost:${port}`);
});
