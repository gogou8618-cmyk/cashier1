import express from 'express';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createD1Database } from './server/d1.ts';
import { seedIfEmpty } from './server/seed.ts';
// @ts-expect-error worker.mjs is plain JS adapted from CloudflareWorker/src/index.js
import worker from './server/worker.mjs';

if (process.argv.includes('--prod')) {
  process.env.NODE_ENV = 'production';
}

const PORT = Number(process.env.PORT || 3000);
const DEFAULT_DB_DIR = path.resolve('.data');
const DEFAULT_DB_PATH = path.join(DEFAULT_DB_DIR, 'cashier-gold-web.sqlite');
const LEGACY_TMP_DB_PATH = '/tmp/cashier-gold-web.sqlite';

function resolveDbPath(): string {
  if (process.env.CASHIER_GOLD_DB_PATH?.trim()) {
    return path.resolve(process.env.CASHIER_GOLD_DB_PATH.trim());
  }
  if (!fs.existsSync(DEFAULT_DB_PATH) && fs.existsSync(LEGACY_TMP_DB_PATH)) {
    fs.mkdirSync(DEFAULT_DB_DIR, { recursive: true });
    fs.copyFileSync(LEGACY_TMP_DB_PATH, DEFAULT_DB_PATH);
  }
  return DEFAULT_DB_PATH;
}

const DB_PATH = resolveDbPath();
const JWT_SECRET =
  process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 40
    ? process.env.JWT_SECRET
    : crypto.randomBytes(32).toString('hex');
const OWNER_KEY = (process.env.OWNER_KEY || '').trim();

if (process.env.NODE_ENV === 'production') {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 40) {
    console.warn('[Security] JWT_SECRET is unset or shorter than 40 chars; sessions will invalidate on restart.');
  }
  if (!OWNER_KEY) {
    console.warn('[Security] OWNER_KEY is unset; master sync-key routes are disabled.');
  }
}

const EXTRA_ALLOWED_ORIGINS = new Set(
  (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

const ALLOWED_PROXY_HOSTS = new Set(
  (process.env.ALLOWED_PROXY_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);

function isAllowedCorsOrigin(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true;
  if (EXTRA_ALLOWED_ORIGINS.has(origin)) return true;
  if (
    origin === 'capacitor://localhost' ||
    origin === 'ionic://localhost' ||
    origin === 'http://localhost' ||
    origin === 'https://localhost' ||
    origin === `http://localhost:${PORT}` ||
    origin === `http://127.0.0.1:${PORT}`
  ) {
    return true;
  }
  if (hostHeader) {
    try {
      const parsed = new URL(origin);
      if (parsed.host.toLowerCase() === hostHeader.toLowerCase()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

function isPrivateIpAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (family === 6) {
    const norm = ip.toLowerCase().split('%')[0];
    if (norm === '::' || norm === '::1') return true;
    if (norm.startsWith('::ffff:')) {
      return isPrivateIpAddress(norm.slice(7));
    }
    if (/^(fc|fd)[0-9a-f]{2}:/.test(norm) || /^fe[89ab][0-9a-f]:/.test(norm) || /^ff[0-9a-f]{2}:/.test(norm)) {
      return true;
    }
    return false;
  }
  return true;
}

async function assertSafeRemoteUrl(target: URL): Promise<string | null> {
  if (target.protocol !== 'https:') {
    return 'يُسمح بالاتصال الآمن HTTPS فقط عبر البروكسي';
  }
  if (target.username || target.password) {
    return 'بيانات الاعتماد داخل الرابط غير مسموحة';
  }
  const host = target.hostname.toLowerCase().replace(/\\.$/, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return 'العنوان غير مسموح عبر البروكسي';
  }
  if (ALLOWED_PROXY_HOSTS.size === 0 || !ALLOWED_PROXY_HOSTS.has(host)) {
    return 'النطاق غير مدرج ضمن قائمة ALLOWED_PROXY_HOSTS المسموح بها';
  }
  if (net.isIP(host) || (target.port && target.port !== '443')) {
    return 'يُسمح فقط بأسماء النطاقات على منفذ HTTPS الافتراضي';
  }
  if (target.hash) {
    return 'الرابط لا يجوز أن يحتوي على fragment';
  }
  if (target.pathname !== '/health' && !target.pathname.startsWith('/api/')) {
    return 'المسار غير مسموح';
  }
  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) return 'العنوان الداخلي غير مسموح عبر البروكسي';
    return null;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (!records.length || records.some((r) => isPrivateIpAddress(r.address))) {
      return 'العنوان يشير إلى شبكة داخلية غير مسموحة';
    }
  } catch {
    return 'تعذّر التحقق من عنوان الخادم الخارجي';
  }
  return null;
}

async function startServer() {
  const db = createD1Database(path.resolve('server/schema.sql'), DB_PATH);
  await seedIfEmpty(db);

  const workerEnv = {
    DB: db,
    JWT_SECRET,
    OWNER_KEY,
    BACKUP_KEY: (process.env.BACKUP_KEY || '').trim(),
  };

  const app = express();

  // Strict origin handling for Web/Capacitor/Desktop callers
  app.use(['/health', '/api'], (req, res, next) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    if (origin && isAllowedCorsOrigin(origin, hostHeader)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (!origin) {
      res.setHeader('Access-Control-Allow-Origin', 'capacitor://localhost');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CashierGold-Key, X-CashierGold-Company, X-CashierGold-Device');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') {
      if (origin && !isAllowedCorsOrigin(origin, hostHeader)) {
        res.status(403).end();
        return;
      }
      res.status(204).end();
      return;
    }
    next();
  });

  // Hardened server-side relay for external Cashier Gold servers (SSRF + redirect + auth protection)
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

      const safetyError = await assertSafeRemoteUrl(parsed);
      if (safetyError) {
        res.status(403).json({ error: safetyError });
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

      const publicProxyPaths = new Set(['/health', '/api/auth/login', '/api/auth/refresh', '/api/auth/logout']);
      const hasProxyCreds =
        (forwardHeaders.get('authorization') || '').trim().length > 7 ||
        (forwardHeaders.get('x-cashiergold-key') || '').trim().length > 0;
      if (!publicProxyPaths.has(parsed.pathname) && !hasProxyCreds) {
        res.status(401).json({ error: 'المصادقة مطلوبة لاستخدام هذا المسار عبر البروكسي' });
        return;
      }

      const hasBody = safeMethod !== 'GET' && safeMethod !== 'HEAD' && typeof body === 'string';
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      let upstream: globalThis.Response;
      try {
        upstream = await fetch(parsed.toString(), {
          method: safeMethod,
          headers: forwardHeaders,
          body: hasBody ? body : undefined,
          redirect: 'manual',
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeoutId);
      }

      if (upstream.status >= 300 && upstream.status < 400) {
        res.status(502).json({ error: 'التحويل التلقائي (Redirect) غير مسموح عبر البروكسي' });
        return;
      }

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
