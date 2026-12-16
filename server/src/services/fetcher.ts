import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici';
import { config } from '../config.js';

export interface FetchOptions {
  userAgent?: string;
  proxyUrl?: string;
  githubMirror?: string;
  useMirror?: boolean;
  timeoutMs?: number;
}

export interface FetchResult {
  status: number;
  text: string;
  headers: Record<string, string>;
  finalUrl: string;
}

const MAX_REDIRECTS = 5;

export function applyGithubMirror(rawUrl: string, mirrorPrefix: string): string {
  const mirror = mirrorPrefix.trim().replace(/\/+$/, '');
  if (!mirror) return rawUrl;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'raw.githubusercontent.com') {
    return rawUrl;
  }

  if (mirror.endsWith('/gh')) {
    if (host === 'raw.githubusercontent.com') {
      const segs = parsed.pathname.replace(/^\/+/, '').split('/');
      if (segs.length >= 4) {
        const [owner, repo, branch, ...rest] = segs;
        return `${mirror}/${owner}/${repo}/raw/${branch}/${rest.join('/')}${parsed.search}`;
      }
    }
    return `${mirror}${parsed.pathname}${parsed.search}`;
  }

  return `${mirror}/${rawUrl}`;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark / fake-ip
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6(ip: string): number[] | null {
  const cleaned = ip.toLowerCase().split('%')[0];
  const lastColon = cleaned.lastIndexOf(':');
  let normalized = cleaned;
  if (lastColon >= 0 && cleaned.slice(lastColon + 1).includes('.')) {
    const v4 = cleaned.slice(lastColon + 1);
    if (net.isIPv4(v4)) {
      const octets = v4.split('.').map(Number);
      const hi = ((octets[0] << 8) | octets[1]).toString(16);
      const lo = ((octets[2] << 8) | octets[3]).toString(16);
      normalized = `${cleaned.slice(0, lastColon)}:${hi}:${lo}`;
    } else {
      return null;
    }
  }

  const sides = normalized.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':').filter(Boolean) : [];
  const right = sides[1] ? sides[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (sides.length === 1 && missing !== 0)) return null;

  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;
  const nums = full.map((h) => Number.parseInt(h, 16));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

export function isPrivateOrReservedIp(ip: string): boolean {
  const trimmed = ip.trim().replace(/^\[|\]$/g, '');
  if (net.isIPv4(trimmed)) {
    return isPrivateIpv4(trimmed);
  }
  if (net.isIPv6(trimmed)) {
    const parts = expandIpv6(trimmed);
    if (!parts) return true;
    const isZero = parts.every((p) => p === 0);
    if (isZero) return true; // ::
    const isLoopback = parts.slice(0, 7).every((p) => p === 0) && parts[7] === 1;
    if (isLoopback) return true; // ::1
    // IPv4-mapped ::ffff:a.b.c.d
    if (parts.slice(0, 5).every((p) => p === 0) && parts[5] === 0xffff) {
      const v4 = `${parts[6] >> 8}.${parts[6] & 0xff}.${parts[7] >> 8}.${parts[7] & 0xff}`;
      return isPrivateIpv4(v4);
    }
    // IPv4-compatible ::a.b.c.d (excluding :: and ::1 already handled above)
    if (parts.slice(0, 6).every((p) => p === 0)) {
      const v4 = `${parts[6] >> 8}.${parts[6] & 0xff}.${parts[7] >> 8}.${parts[7] & 0xff}`;
      return isPrivateIpv4(v4);
    }
    // IPv4-translated ::ffff:0:a.b.c.d
    if (parts.slice(0, 4).every((p) => p === 0) && parts[4] === 0xffff && parts[5] === 0) {
      const v4 = `${parts[6] >> 8}.${parts[6] & 0xff}.${parts[7] >> 8}.${parts[7] & 0xff}`;
      return isPrivateIpv4(v4);
    }
    // Teredo 2001:0000::/32 & discard-only 100::/64
    if (parts[0] === 0x2001 && parts[1] === 0) return true;
    if (parts[0] === 0x0100 && parts[1] === 0 && parts[2] === 0 && parts[3] === 0) return true;
    // NAT64 64:ff9b::/96 & 64:ff9b:1::/48
    if (parts[0] === 0x0064 && parts[1] === 0xff9b) return true;
    // 6to4 2002::/16 (embeds IPv4)
    if (parts[0] === 0x2002) return true;
    if ((parts[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((parts[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((parts[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((parts[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (parts[0] === 0x2001 && parts[1] === 0x0db8) return true; // documentation
    return false;
  }
  return true;
}

export function validateHttpUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  if (!parsed.hostname) {
    throw new Error('URL 缺少主机名');
  }
  return parsed;
}

export async function assertSafeFetchTarget(rawUrl: string, viaProxy: boolean): Promise<URL> {
  const parsed = validateHttpUrl(rawUrl);
  if (config.allowPrivateFetch) return parsed;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('出于安全限制，禁止抓取本机或内网域名');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('出于安全限制，禁止抓取内网/回环/保留 IP 地址');
    }
    return parsed;
  }

  // Note: For direct connections, the actual DNS lookup + IP pinning happens inside
  // the undici custom lookup callback to prevent DNS Rebinding TOCTOU; we still verify
  // here for standalone callers & early fail-fast.
  if (!viaProxy) {
    let records: { address: string }[];
    try {
      records = await dns.promises.lookup(host, { all: true, verbatim: true });
    } catch {
      throw new Error(`无法解析目标域名: ${host}`);
    }
    if (!records || records.length === 0) {
      throw new Error(`目标域名无有效 DNS 记录: ${host}`);
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new Error('目标域名解析到内网或保留 IP，已拦截 (SSRF 防护)');
      }
    }
  }

  return parsed;
}

/**
 * Custom DNS lookup pinned into undici's TCP connect step so the validated IP is the exact
 * address connected to (eliminating DNS Rebinding TOCTOU while preserving TLS SNI & Host header).
 */
export function createSsrfSafeAgent(attempt = 0): Agent {
  return new Agent({
    connect: {
      timeout: 8_000,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 1_000,
      lookup(hostname, options, callback) {
        if (config.allowPrivateFetch) {
          dns.lookup(hostname, options, callback);
          return;
        }
        dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
          if (err) {
            callback(err, '', 4);
            return;
          }
          if (!addresses || addresses.length === 0) {
            callback(new Error(`目标域名无有效 DNS 记录: ${hostname}`), '', 4);
            return;
          }
          for (const rec of addresses) {
            if (isPrivateOrReservedIp(rec.address)) {
              callback(new Error('目标域名解析到内网或保留 IP，已拦截 (SSRF 防护)'), '', 4);
              return;
            }
          }
          // Prefer IPv4 before IPv6 and rotate across retry attempts so a single blackholed
          // CDN Anycast IP does not fail the fetch.
          const v4 = addresses
            .filter((a) => a.family === 4)
            .sort((a, b) => a.address.localeCompare(b.address));
          const v6 = addresses
            .filter((a) => a.family === 6)
            .sort((a, b) => a.address.localeCompare(b.address));
          const rotatedV4 =
            v4.length > 1
              ? [...v4.slice(attempt % v4.length), ...v4.slice(0, attempt % v4.length)]
              : v4;
          const ordered = [...rotatedV4, ...v6];
          if (options && typeof options === 'object' && options.all) {
            (callback as (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void)(
              null,
              ordered,
            );
          } else {
            const first = ordered[0];
            callback(null, first.address, first.family);
          }
        });
      },
    },
  });
}

async function fetchViaSocks(
  targetUrl: string,
  proxyUrl: string,
  userAgent: string,
  deadlineMs: number,
  redirectDepth = 0,
): Promise<FetchResult> {
  if (redirectDepth > MAX_REDIRECTS) {
    throw new Error('Too many redirects');
  }

  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    throw new Error('Request timed out');
  }

  const parsed = await assertSafeFetchTarget(targetUrl, true);
  const agent = new SocksProxyAgent(proxyUrl);
  const mod = parsed.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const req = mod.request(
      parsed,
      {
        method: 'GET',
        agent,
        timeout: remainingMs,
        headers: {
          'User-Agent': userAgent,
          Accept: '*/*',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          settled = true;
          fetchViaSocks(nextUrl, proxyUrl, userAgent, deadlineMs, redirectDepth + 1).then(
            resolve,
            reject,
          );
          return;
        }

        const contentLength = Number(res.headers['content-length'] || 0);
        if (contentLength > config.maxFetchBytes) {
          const err = new Error(`Response exceeded max size (${config.maxFetchBytes} bytes)`);
          res.destroy(err);
          req.destroy(err);
          fail(err);
          return;
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          if (settled) return;
          totalBytes += chunk.length;
          if (totalBytes > config.maxFetchBytes) {
            const err = new Error(`Response exceeded max size (${config.maxFetchBytes} bytes)`);
            res.destroy(err);
            req.destroy(err);
            fail(err);
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          settled = true;
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') headers[k.toLowerCase()] = v;
            else if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(', ');
          }
          resolve({
            status,
            text: Buffer.concat(chunks).toString('utf8'),
            headers,
            finalUrl: targetUrl,
          });
        });
        res.on('error', (err) => fail(err));
      },
    );

    req.on('timeout', () => {
      const err = new Error('Request timed out');
      req.destroy(err);
      fail(err);
    });
    req.on('error', (err) => fail(err));
    req.end();
  });
}

async function readStreamWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  controller: AbortController,
): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => {});
        throw new Error(`Response exceeded max size (${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(
    chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)),
  ).toString('utf8');
}

export async function fetchText(rawUrl: string, options: FetchOptions = {}): Promise<FetchResult> {
  const effectiveUrl =
    options.useMirror && options.githubMirror
      ? applyGithubMirror(rawUrl, options.githubMirror)
      : rawUrl;

  const userAgent = options.userAgent || 'clash-verge/v2.2.3';
  const timeoutMs = options.timeoutMs || config.fetchTimeoutMs;
  const proxyUrl = (options.proxyUrl || '').trim();

  if (proxyUrl && /^socks/i.test(proxyUrl)) {
    return fetchViaSocks(effectiveUrl, proxyUrl, userAgent, Date.now() + timeoutMs);
  }

  const viaHttpProxy = Boolean(proxyUrl && /^https?:\/\//i.test(proxyUrl));
  if (proxyUrl && !viaHttpProxy) {
    throw new Error('代理地址协议不受支持，请使用 http://、https:// 或 socks5:// 开头');
  }
  const maxAttempts = viaHttpProxy ? 2 : 3;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const dispatcher = viaHttpProxy ? new ProxyAgent(proxyUrl) : createSsrfSafeAgent(attempt);

    try {
      let currentUrl = effectiveUrl;
      let response: Awaited<ReturnType<typeof undiciFetch>> | null = null;

      // Manually follow redirects so EVERY hop is validated against SSRF rules
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        // Pre-validate URL syntax, hostnames, and literal IPs; for direct fetch,
        // createSsrfSafeAgent() also pins the verified IP during TCP connect (no DNS Rebinding TOCTOU).
        await assertSafeFetchTarget(currentUrl, viaHttpProxy);

        response = await undiciFetch(currentUrl, {
          method: 'GET',
          headers: {
            'User-Agent': userAgent,
            Accept: '*/*',
          },
          dispatcher,
          signal: controller.signal,
          redirect: 'manual',
        });

        if ([301, 302, 303, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          await response.body?.cancel().catch(() => {});
          if (!location) break;
          if (hop === MAX_REDIRECTS) {
            throw new Error('Too many redirects');
          }
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        break;
      }

      if (!response) {
        throw new Error('No response received');
      }

      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > config.maxFetchBytes) {
        controller.abort();
        await response.body?.cancel().catch(() => {});
        throw new Error(`Response exceeded max size (${config.maxFetchBytes} bytes)`);
      }

      const text = await readStreamWithLimit(
        response.body as ReadableStream<Uint8Array> | null,
        config.maxFetchBytes,
        controller,
      );

      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });

      return {
        status: response.status,
        text,
        headers,
        finalUrl: currentUrl,
      };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      // Do not retry SSRF / size / invalid URL errors
      if (
        msg.includes('安全限制') ||
        msg.includes('SSRF') ||
        msg.includes('Unsupported URL') ||
        msg.includes('exceeded max size') ||
        msg.includes('Too many redirects')
      ) {
        throw err;
      }
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
      await dispatcher.close().catch(() => {});
    }
  }

  throw lastError instanceof Error ? lastError : new Error('fetch failed');
}
