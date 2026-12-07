import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createD1Database } from './server/d1.ts';
import { seedIfEmpty } from './server/seed.ts';
// @ts-expect-error worker.mjs is plain JS adapted from CloudflareWorker/src/index.js
import worker from './server/worker.mjs';

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.CASHIER_GOLD_DB_PATH || '/tmp/cashier-gold-web.sqlite';
const JWT_SECRET =
  process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 40
    ? process.env.JWT_SECRET
    : crypto.createHash('sha256').update('cashier-gold-local-jwt-secret-key').digest('hex');
const OWNER_KEY = process.env.OWNER_KEY || 'cashier-gold-owner-master-key';

async function startServer() {
  const db = createD1Database(path.resolve('server/schema.sql'), DB_PATH);
  await seedIfEmpty(db);

  const workerEnv = {
    DB: db,
    JWT_SECRET,
    OWNER_KEY,
  };

  const app = express();

  // Allow Capacitor Android WebView & external origins to call /health and /api/*
  app.use(['/health', '/api'], (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CashierGold-Key, X-CashierGold-Company, X-CashierGold-Device');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Server-side relay for external Cashier Gold servers (e.g. Cloudflare Workers without CORS headers)
  app.post('/api/remote-proxy', express.json({ limit: '5mb' }), async (req, res) => {
    try {
      const { targetUrl, method = 'GET', headers = {}, body } = req.body || {};
      if (typeof targetUrl !== 'string' || !targetUrl.trim()) {
        res.status(400).json({ error: 'رابط السيرفر غير صالح' });
        return;
      }

      let parsed: URL;
      try {
        parsed = new URL(targetUrl.trim());
      } catch {
        res.status(400).json({ error: 'رابط السيرفر غير صالح' });
        return;
      }

      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        res.status(400).json({ error: 'بروتوكول غير مدعوم' });
        return;
      }

      const host = parsed.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host === '0.0.0.0' ||
        host === '::1' ||
        host === '[::1]' ||
        host.startsWith('127.') ||
        host.startsWith('169.254.') ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
      ) {
        res.status(403).json({ error: 'العنوان غير مسموح عبر البروكسي' });
        return;
      }

      if (parsed.pathname !== '/health' && !parsed.pathname.startsWith('/api/')) {
        res.status(403).json({ error: 'المسار غير مسموح' });
        return;
      }

      const safeMethod = String(method || 'GET').toUpperCase();
      if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(safeMethod)) {
        res.status(405).json({ error: 'الطريقة غير مدعومة' });
        return;
      }

      const forwardHeaders = new Headers();
      if (headers && typeof headers === 'object') {
        for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
          const lower = k.toLowerCase();
          if (['content-type', 'authorization', 'x-cashiergold-key', 'x-cashiergold-company', 'x-cashiergold-device'].includes(lower) && typeof v === 'string') {
            forwardHeaders.set(lower, v);
          }
        }
      }

      const hasBody = safeMethod !== 'GET' && safeMethod !== 'HEAD' && typeof body === 'string';
      const upstream = await fetch(parsed.toString(), {
        method: safeMethod,
        headers: forwardHeaders,
        body: hasBody ? body : undefined,
      });

      res.status(upstream.status);
      const ct = upstream.headers.get('content-type');
      if (ct) res.setHeader('Content-Type', ct);
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.send(buf);
    } catch (err) {
      console.error('[RemoteProxy Error]', err);
      res.status(502).json({ error: 'تعذّر الاتصال بالخادم الخارجي.' });
    }
  });

  // Forward /health and /api/* requests directly to the Cashier Gold Worker handler
  app.use(['/health', '/api'], express.raw({ type: '*/*', limit: '5mb' }), async (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host') || `localhost:${PORT}`}`;
      const targetUrl = new URL(req.originalUrl, origin);

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          v.forEach((item) => headers.append(k, item));
        } else {
          headers.set(k, v);
        }
      }

      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const body =
        hasBody && Buffer.isBuffer(req.body) && req.body.length > 0 ? new Uint8Array(req.body) : undefined;

      const webReq = new Request(targetUrl.toString(), {
        method: req.method,
        headers,
        body,
      });

      const webRes = await worker.fetch(webReq, workerEnv);
      res.status(webRes.status);
      webRes.headers.forEach((value: string, key: string) => {
        if (key.toLowerCase() !== 'content-length') {
          res.setHeader(key, value);
        }
      });
      const buf = Buffer.from(await webRes.arrayBuffer());
      res.send(buf);
    } catch (err) {
      console.error('[CashierGold API Error]', err);
      res.status(500).json({ error: 'خطأ في الخدمة' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use('/@vite/client', (_req, res, next) => {
      const chunks: Buffer[] = [];
      const origWrite = res.write.bind(res);
      const origEnd = res.end.bind(res);
      res.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
        if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), (encoding as BufferEncoding) || 'utf8'));
        if (typeof encoding === 'function') encoding();
        else if (typeof cb === 'function') cb();
        return true;
      }) as typeof res.write;
      res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
        if (chunk && typeof chunk !== 'function') {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), (encoding as BufferEncoding) || 'utf8'));
        }
        const callback = typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : cb;
        const body = Buffer.concat(chunks)
          .toString('utf8')
          .replace('await wsTransport.connect(handlers);', 'return; /* HMR WebSocket disabled */')
          .replace('wsTransport.send(data);', '/* HMR send no-op */');
        res.removeHeader('Content-Length');
        res.setHeader('Content-Length', Buffer.byteLength(body));
        res.write = origWrite;
        res.end = origEnd;
        return origEnd(body, 'utf8', callback as (() => void) | undefined);
      }) as typeof res.end;
      next();
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve('dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found. Run npm run build.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Cashier Gold server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
