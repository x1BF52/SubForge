import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ensureSetupToken, isPasswordConfigured, requireAuth, verifyCsrfOrigin } from './auth/auth.js';
import { config } from './config.js';
import { closeDatabase, getDb, initDatabase } from './db/index.js';
import { authRoutes } from './routes/auth.js';
import { chainRoutes } from './routes/chains.js';
import { groupRoutes } from './routes/groups.js';
import { nodeRoutes } from './routes/nodes.js';
import { profileRoutes } from './routes/profiles.js';
import { rulesetRoutes } from './routes/rulesets.js';
import { subRoutes } from './routes/sub.js';
import { subscriptionRoutes } from './routes/subscriptions.js';
import { systemRoutes } from './routes/system.js';
import { tokenRoutes } from './routes/tokens.js';
import { bumpConfigVersion } from './services/cache.js';
import { startBackgroundScheduler, stopBackgroundScheduler } from './services/sync.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.css', '.svg', '.json']);

interface StaticCacheEntry {
  mtimeMs: number;
  size: number;
  etag: string;
  contentType: string;
  raw: Uint8Array;
  gzip: Uint8Array | null;
}

const staticAssetCache = new Map<string, StaticCacheEntry>();
const MAX_STATIC_CACHE_ENTRIES = 64;

function loadStaticAsset(filePath: string, ext: string): StaticCacheEntry | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  const existing = staticAssetCache.get(filePath);
  if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
    return existing;
  }

  const buf = fs.readFileSync(filePath);
  const entry: StaticCacheEntry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    etag: `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`,
    contentType: MIME_TYPES[ext] || 'application/octet-stream',
    raw: new Uint8Array(buf),
    gzip:
      COMPRESSIBLE_EXTS.has(ext) && buf.length > 512
        ? new Uint8Array(zlib.gzipSync(buf, { level: 6 }))
        : null,
  };

  if (staticAssetCache.size >= MAX_STATIC_CACHE_ENTRIES) {
    const oldest = staticAssetCache.keys().next().value;
    if (oldest) staticAssetCache.delete(oldest);
  }
  staticAssetCache.set(filePath, entry);
  return entry;
}

export function createApp(): Hono {
  const app = new Hono();

  // Security headers
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'same-origin');
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'",
    );
  });

  // Healthcheck with DB verification
  app.get('/healthz', (c) => {
    try {
      getDb().prepare('SELECT 1').get();
      return c.json({ ok: true, time: new Date().toISOString() });
    } catch {
      return c.json({ ok: false }, 503);
    }
  });

  // Public subscription delivery endpoints (token authenticated)
  app.route('/sub', subRoutes);

  // Body size limit (20MB for backup restore, 4MB for regular API endpoints) & CSRF Origin check
  app.use('/api/*', async (c, next) => {
    const limit = c.req.path === '/api/system/restore' ? 20 * 1024 * 1024 : 4 * 1024 * 1024;
    const label = c.req.path === '/api/system/restore' ? '20MB' : '4MB';
    return bodyLimit({
      maxSize: limit,
      onError: (ctx) => ctx.json({ error: `请求体过大（上限 ${label}）` }, 413),
    })(c, next);
  });
  app.use('/api/*', verifyCsrfOrigin);

  // Auth endpoints
  app.route('/api/auth', authRoutes);

  // Protected admin API routes + auto-invalidate subscription cache on content-affecting mutations
  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/auth/')) return next();
    const res = await requireAuth(c, next);
    const method = c.req.method.toUpperCase();
    const nonContentMutation =
      c.req.path.endsWith('/simulate-rule') ||
      c.req.path === '/api/system/logs' ||
      c.req.path.startsWith('/api/system/alerts') ||
      c.req.path.startsWith('/api/tokens') ||
      c.req.path.endsWith('/sync') ||
      c.req.path.endsWith('/sync-all');
    if (
      (method === 'POST' || method === 'PUT' || method === 'DELETE') &&
      !nonContentMutation &&
      c.res.status < 400 &&
      c.res.headers.get('x-subforge-no-bump') !== '1'
    ) {
      bumpConfigVersion();
    }
    return res;
  });

  app.route('/api/subscriptions', subscriptionRoutes);
  app.route('/api/nodes', nodeRoutes);
  app.route('/api/chains', chainRoutes);
  app.route('/api', rulesetRoutes);
  app.route('/api', groupRoutes);
  app.route('/api/profiles', profileRoutes);
  app.route('/api/tokens', tokenRoutes);
  app.route('/api/system', systemRoutes);

  // Static SPA serving (web/dist)
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/sub/')) {
      return c.json({ error: 'Not Found' }, 404);
    }
    const distDir = config.webDistDir;
    if (!fs.existsSync(distDir)) {
      return c.text('Frontend not built yet. Run "npm run build" or use Vite dev server.', 503);
    }

    const realDistDir = fs.realpathSync(distDir);
    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const resolved = path.resolve(realDistDir, '.' + reqPath);
    const rel = path.relative(realDistDir, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return c.text('Forbidden', 403);
    }

    let filePath = resolved;
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      filePath = path.join(realDistDir, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      return c.text('Not Found', 404);
    }
    const realFilePath = fs.realpathSync(filePath);
    const realRel = path.relative(realDistDir, realFilePath);
    if (realRel.startsWith('..') || path.isAbsolute(realRel) || !fs.statSync(realFilePath).isFile()) {
      return c.text('Forbidden', 403);
    }

    const ext = path.extname(realFilePath).toLowerCase();
    const asset = loadStaticAsset(realFilePath, ext);
    if (!asset) {
      return c.text('Not Found', 404);
    }

    const isHashedAsset =
      realRel.startsWith(`assets${path.sep}`) &&
      /-[A-Za-z0-9_-]{6,}\.[a-z0-9]+$/i.test(path.basename(realRel));
    const cacheControl =
      ext === '.html'
        ? 'no-cache'
        : isHashedAsset
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=3600';

    const ifNoneMatch = (c.req.header('if-none-match') || '').trim();
    if (ifNoneMatch && ifNoneMatch === asset.etag) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: asset.etag,
          'Cache-Control': cacheControl,
        },
      });
    }

    const headers: Record<string, string> = {
      'Content-Type': asset.contentType,
      'Cache-Control': cacheControl,
      ETag: asset.etag,
    };
    const acceptEncoding = c.req.header('accept-encoding') || '';
    const body = acceptEncoding.includes('gzip') && asset.gzip ? asset.gzip : asset.raw;
    if (body === asset.gzip) {
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
    }

    return new Response(body, { status: 200, headers });
  });

  app.onError((err, c) => {
    console.error('[server error]', err);
    const message =
      process.env.NODE_ENV === 'production' ? '服务器内部错误' : err.message || 'Internal Server Error';
    return c.json({ error: message }, 500);
  });

  return app;
}

const currentFilePath = fileURLToPath(import.meta.url);
const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === currentFilePath);

if (isMain) {
  initDatabase();
  startBackgroundScheduler();
  const app = createApp();

  const useTls = Boolean(config.tlsCertFile && config.tlsKeyFile);
  if ((config.tlsCertFile && !config.tlsKeyFile) || (!config.tlsCertFile && config.tlsKeyFile)) {
    console.error('[TLS] TLS_CERT_FILE and TLS_KEY_FILE must both be set to enable native HTTPS.');
    process.exit(1);
  }

  let tlsCertMtime = 0;
  let tlsKeyMtime = 0;
  let tlsWatcher: NodeJS.Timeout | null = null;

  const loadTlsPair = () => {
    const cert = fs.readFileSync(config.tlsCertFile);
    const key = fs.readFileSync(config.tlsKeyFile);
    tlsCertMtime = fs.statSync(config.tlsCertFile).mtimeMs;
    tlsKeyMtime = fs.statSync(config.tlsKeyFile).mtimeMs;
    return { cert, key };
  };

  const onListening = (info: { address: string; port: number }) => {
    const scheme = useTls ? 'https' : 'http';
    console.log(
      `SubForge listening on ${scheme}://${info.address}:${info.port}${useTls ? ' (native TLS)' : ''}`,
    );
    if (config.disableAuth) {
      console.log('Auth mode: DISABLED (DISABLE_AUTH=true)');
    } else if (!isPasswordConfigured()) {
      const token = ensureSetupToken();
      console.log('============================================================');
      console.log(`First-time setup token: ${token}`);
      console.log('Enter this token in the web UI to set your admin password.');
      console.log('============================================================');
    }
  };

  const server = useTls
    ? serve(
        {
          fetch: app.fetch,
          port: config.port,
          hostname: config.host,
          createServer: https.createServer,
          serverOptions: loadTlsPair(),
        },
        onListening,
      )
    : serve(
        {
          fetch: app.fetch,
          port: config.port,
          hostname: config.host,
        },
        onListening,
      );

  // Hot-reload TLS certificates on SIGHUP or periodic mtime change (e.g. acme.sh renewal)
  const reloadTlsContext = () => {
    if (!useTls || !('setSecureContext' in server)) return;
    try {
      const nextCertMtime = fs.statSync(config.tlsCertFile).mtimeMs;
      const nextKeyMtime = fs.statSync(config.tlsKeyFile).mtimeMs;
      if (nextCertMtime !== tlsCertMtime || nextKeyMtime !== tlsKeyMtime) {
        const pair = loadTlsPair();
        (server as unknown as https.Server).setSecureContext(pair);
        console.log('[TLS] Reloaded updated TLS certificate and key.');
      }
    } catch (err) {
      console.error('[TLS] Failed to reload TLS certificate:', err);
    }
  };

  if (useTls) {
    tlsWatcher = setInterval(reloadTlsContext, 6 * 60 * 60 * 1000);
    tlsWatcher.unref();
    process.on('SIGHUP', () => {
      tlsCertMtime = 0;
      reloadTlsContext();
    });
  }

  const shutdown = () => {
    stopBackgroundScheduler();
    if (tlsWatcher) clearInterval(tlsWatcher);
    const forceTimer = setTimeout(() => {
      closeDatabase();
      process.exit(1);
    }, 8_000);
    forceTimer.unref();

    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
