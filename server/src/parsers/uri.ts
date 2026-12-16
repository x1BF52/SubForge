import type { ProxyNode } from '../types.js';

function decodeBase64Flexible(input: string): string {
  const cleaned = input.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (cleaned.length % 4)) % 4;
  return Buffer.from(cleaned + '='.repeat(padLen), 'base64').toString('utf8');
}

function safeDecodeURIComponent(input: string): string {
  try {
    return decodeURIComponent(input);
  } catch {
    return input;
  }
}

function parseBoolParam(val: string | null): boolean {
  if (!val) return false;
  return ['1', 'true', 'yes'].includes(val.toLowerCase());
}

function splitCsv(val: string | null): string[] | undefined {
  if (!val) return undefined;
  const items = val
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseVless(uri: string): ProxyNode | null {
  const url = new URL(uri);
  const uuid = safeDecodeURIComponent(url.username);
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || 443);
  if (!uuid || !server || !port) return null;

  const p = url.searchParams;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${server}:${port}`;
  const network = (p.get('type') || 'tcp').toLowerCase();
  const security = (p.get('security') || 'none').toLowerCase();

  const node: ProxyNode = {
    name,
    type: 'vless',
    server,
    port,
    uuid,
    udp: true,
    tls: security === 'tls' || security === 'reality',
  };

  const flow = p.get('flow');
  if (flow) node.flow = flow;

  const sni = p.get('sni') || p.get('servername') || p.get('peer');
  if (sni) node.servername = sni;

  const fp = p.get('fp') || p.get('client-fingerprint');
  if (fp) node['client-fingerprint'] = fp;

  const alpn = splitCsv(p.get('alpn'));
  if (alpn) node.alpn = alpn;

  if (parseBoolParam(p.get('allowInsecure') || p.get('insecure'))) {
    node['skip-cert-verify'] = true;
  }

  if (security === 'reality') {
    const pbk = p.get('pbk') || p.get('public-key');
    if (!pbk) return null;
    const realityOpts: Record<string, string> = { 'public-key': pbk };
    const sid = p.get('sid') || p.get('short-id');
    if (sid) realityOpts['short-id'] = sid;
    node['reality-opts'] = realityOpts;
  }

  if (network && network !== 'tcp') {
    node.network = network;
  }

  if (network === 'ws') {
    const wsOpts: Record<string, unknown> = {};
    const wsPath = p.get('path');
    const host = p.get('host');
    if (wsPath) wsOpts.path = wsPath;
    if (host) wsOpts.headers = { Host: host };
    node['ws-opts'] = wsOpts;
  } else if (network === 'grpc') {
    const grpcOpts: Record<string, unknown> = {};
    const serviceName = p.get('serviceName') || p.get('path');
    if (serviceName) grpcOpts['grpc-service-name'] = serviceName;
    node['grpc-opts'] = grpcOpts;
  } else if (network === 'h2') {
    const h2Opts: Record<string, unknown> = {};
    const host = p.get('host');
    const h2Path = p.get('path');
    if (host) h2Opts.host = host.split(',').map((s) => s.trim()).filter(Boolean);
    if (h2Path) h2Opts.path = h2Path;
    node['h2-opts'] = h2Opts;
  } else if (network === 'http') {
    const httpOpts: Record<string, unknown> = {};
    const host = p.get('host');
    const httpPath = p.get('path');
    if (host) httpOpts.headers = { Host: host.split(',').map((s) => s.trim()).filter(Boolean) };
    if (httpPath) httpOpts.path = [httpPath];
    node['http-opts'] = httpOpts;
  } else if (network === 'httpupgrade') {
    const opts: Record<string, unknown> = {};
    if (p.get('path')) opts.path = p.get('path');
    if (p.get('host')) opts.headers = { Host: p.get('host') };
    node['ws-opts'] = { ...opts, 'v2ray-http-upgrade': true };
    node.network = 'ws';
  } else if (network === 'xhttp' || network === 'splithttp') {
    const xhttpOpts: Record<string, unknown> = {};
    if (p.get('path')) xhttpOpts.path = p.get('path');
    if (p.get('host')) xhttpOpts.host = p.get('host');
    if (p.get('mode')) xhttpOpts.mode = p.get('mode');
    node.network = 'xhttp';
    node['xhttp-opts'] = xhttpOpts;
  }

  return node;
}

function parseVmess(uri: string): ProxyNode | null {
  const body = uri.slice('vmess://'.length).trim();
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(decodeBase64Flexible(body)) as Record<string, unknown>;
  } catch {
    return null;
  }

  const server = String(json.add || '').trim();
  const port = Number(json.port || 0);
  const uuid = String(json.id || '').trim();
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535 || !uuid) return null;

  const name = String(json.ps || `${server}:${port}`).trim();
  const net = String(json.net || 'tcp').toLowerCase();
  const tls = String(json.tls || '').toLowerCase() === 'tls';

  const rawAid = Number(json.aid ?? 0);
  const alterId = Number.isInteger(rawAid) && rawAid >= 0 ? rawAid : 0;

  const node: ProxyNode = {
    name,
    type: 'vmess',
    server,
    port,
    uuid,
    alterId,
    cipher: String(json.scy || 'auto'),
    udp: true,
    tls,
  };

  const sni = String(json.sni || '');
  if (sni) node.servername = sni;
  if (json.fp) node['client-fingerprint'] = String(json.fp);
  if (json.alpn) {
    const alpn = splitCsv(String(json.alpn));
    if (alpn) node.alpn = alpn;
  }

  if (net && net !== 'tcp') {
    node.network = net;
  }

  if (net === 'ws') {
    const wsOpts: Record<string, unknown> = {};
    if (json.path) wsOpts.path = String(json.path);
    if (json.host) wsOpts.headers = { Host: String(json.host) };
    node['ws-opts'] = wsOpts;
  } else if (net === 'grpc') {
    const grpcOpts: Record<string, unknown> = {};
    if (json.path) grpcOpts['grpc-service-name'] = String(json.path);
    node['grpc-opts'] = grpcOpts;
  } else if (net === 'h2') {
    const h2Opts: Record<string, unknown> = {};
    if (json.host) h2Opts.host = String(json.host).split(',').map((s) => s.trim()).filter(Boolean);
    if (json.path) h2Opts.path = String(json.path);
    node['h2-opts'] = h2Opts;
  }

  return node;
}

function parseShadowsocks(uri: string): ProxyNode | null {
  let raw = uri.slice('ss://'.length).trim();
  let name = '';
  const hashIdx = raw.indexOf('#');
  if (hashIdx >= 0) {
    name = safeDecodeURIComponent(raw.slice(hashIdx + 1));
    raw = raw.slice(0, hashIdx);
  }

  let queryStr = '';
  const queryIdx = raw.indexOf('?');
  if (queryIdx >= 0) {
    queryStr = raw.slice(queryIdx + 1);
    raw = raw.slice(0, queryIdx);
  }

  let cipher = '';
  let password = '';
  let server = '';
  let port = 0;

  const atIdx = raw.lastIndexOf('@');
  if (atIdx >= 0) {
    // SIP002: base64(method:password)@host:port or plain method:password@host:port
    const userinfoRaw = safeDecodeURIComponent(raw.slice(0, atIdx));
    const hostPort = raw.slice(atIdx + 1);
    const userinfo = userinfoRaw.includes(':') ? userinfoRaw : decodeBase64Flexible(userinfoRaw);
    const colonIdx = userinfo.indexOf(':');
    if (colonIdx < 0) return null;
    cipher = userinfo.slice(0, colonIdx);
    password = userinfo.slice(colonIdx + 1);

    const parsedHost = parseHostPort(hostPort);
    if (!parsedHost) return null;
    server = parsedHost.host;
    port = parsedHost.port;
  } else {
    // Legacy: ss://base64(method:password@host:port)
    const decoded = decodeBase64Flexible(raw);
    const lastAt = decoded.lastIndexOf('@');
    if (lastAt < 0) return null;
    const userinfo = decoded.slice(0, lastAt);
    const hostPort = decoded.slice(lastAt + 1);
    const colonIdx = userinfo.indexOf(':');
    if (colonIdx < 0) return null;
    cipher = userinfo.slice(0, colonIdx);
    password = userinfo.slice(colonIdx + 1);

    const parsedHost = parseHostPort(hostPort);
    if (!parsedHost) return null;
    server = parsedHost.host;
    port = parsedHost.port;
  }

  if (!cipher || !server || !port) return null;

  const node: ProxyNode = {
    name: name || `${server}:${port}`,
    type: 'ss',
    server,
    port,
    cipher,
    password,
    udp: true,
  };

  if (queryStr) {
    const params = new URLSearchParams(queryStr);
    const pluginRaw = params.get('plugin');
    if (pluginRaw) {
      const parts = pluginRaw.split(';');
      const pluginName = parts[0];
      const opts: Record<string, unknown> = {};
      for (let i = 1; i < parts.length; i++) {
        const kv = parts[i];
        const eq = kv.indexOf('=');
        if (eq > 0) {
          const k = kv.slice(0, eq);
          const v = kv.slice(eq + 1);
          opts[k] = v;
        } else if (kv) {
          opts[kv] = true;
        }
      }
      if (pluginName === 'obfs-local' || pluginName === 'simple-obfs') {
        node.plugin = 'obfs';
        node['plugin-opts'] = {
          mode: opts.obfs || 'http',
          host: opts['obfs-host'] || '',
        };
      } else if (pluginName === 'v2ray-plugin') {
        node.plugin = 'v2ray-plugin';
        node['plugin-opts'] = {
          mode: opts.mode || 'websocket',
          tls: Boolean(opts.tls),
          host: opts.host || '',
          path: opts.path || '/',
        };
      }
    }
  }

  return node;
}

function parseTrojan(uri: string): ProxyNode | null {
  const url = new URL(uri);
  const password = safeDecodeURIComponent(url.username);
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || 443);
  if (!password || !server || !port) return null;

  const p = url.searchParams;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${server}:${port}`;
  const network = (p.get('type') || 'tcp').toLowerCase();

  const node: ProxyNode = {
    name,
    type: 'trojan',
    server,
    port,
    password,
    udp: true,
  };

  const sni = p.get('sni') || p.get('peer');
  if (sni) node.sni = sni;

  const fp = p.get('fp') || p.get('client-fingerprint');
  if (fp) node['client-fingerprint'] = fp;

  const alpn = splitCsv(p.get('alpn'));
  if (alpn) node.alpn = alpn;

  if (parseBoolParam(p.get('allowInsecure') || p.get('insecure'))) {
    node['skip-cert-verify'] = true;
  }

  if (network && network !== 'tcp') {
    node.network = network;
  }
  if (network === 'ws') {
    const wsOpts: Record<string, unknown> = {};
    if (p.get('path')) wsOpts.path = p.get('path');
    if (p.get('host')) wsOpts.headers = { Host: p.get('host') };
    node['ws-opts'] = wsOpts;
  } else if (network === 'grpc') {
    const grpcOpts: Record<string, unknown> = {};
    const serviceName = p.get('serviceName') || p.get('path');
    if (serviceName) grpcOpts['grpc-service-name'] = serviceName;
    node['grpc-opts'] = grpcOpts;
  }

  return node;
}

function parseHysteria2(uri: string): ProxyNode | null {
  const normalized = uri.startsWith('hy2://') ? 'hysteria2://' + uri.slice(6) : uri;
  const url = new URL(normalized);
  const password = safeDecodeURIComponent(
    url.password ? `${url.username}:${url.password}` : url.username,
  );
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || 443);
  if (!password || !server || !port) return null;

  const p = url.searchParams;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${server}:${port}`;

  const node: ProxyNode = {
    name,
    type: 'hysteria2',
    server,
    port,
    password,
  };

  const sni = p.get('sni');
  if (sni) node.sni = sni;

  const obfs = p.get('obfs');
  if (obfs && obfs !== 'none') {
    node.obfs = obfs;
    const obfsPassword = p.get('obfs-password');
    if (obfsPassword) node['obfs-password'] = obfsPassword;
  }

  const mport = p.get('mport') || p.get('ports');
  if (mport) node.ports = mport;

  const up = p.get('upmbps') || p.get('up');
  const down = p.get('downmbps') || p.get('down');
  if (up) node.up = up;
  if (down) node.down = down;

  const alpn = splitCsv(p.get('alpn'));
  if (alpn) node.alpn = alpn;

  if (parseBoolParam(p.get('insecure') || p.get('allowInsecure'))) {
    node['skip-cert-verify'] = true;
  }

  return node;
}

function parseTuic(uri: string): ProxyNode | null {
  const url = new URL(uri);
  const uuid = safeDecodeURIComponent(url.username);
  const password = safeDecodeURIComponent(url.password);
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || 443);
  if (!uuid || !password || !server || !port) return null;

  const p = url.searchParams;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${server}:${port}`;

  const node: ProxyNode = {
    name,
    type: 'tuic',
    server,
    port,
    uuid,
    password,
  };

  if (p.get('sni')) node.sni = p.get('sni');
  if (p.get('congestion_control')) node['congestion-controller'] = p.get('congestion_control');
  if (p.get('udp_relay_mode')) node['udp-relay-mode'] = p.get('udp_relay_mode');
  if (parseBoolParam(p.get('reduce_rtt'))) node['reduce-rtt'] = true;
  if (parseBoolParam(p.get('allow_insecure') || p.get('insecure'))) {
    node['skip-cert-verify'] = true;
  }
  const alpn = splitCsv(p.get('alpn'));
  if (alpn) node.alpn = alpn;

  return node;
}

function parseAnytls(uri: string): ProxyNode | null {
  const url = new URL(uri);
  const password = safeDecodeURIComponent(url.username);
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || 443);
  if (!password || !server || !port) return null;

  const p = url.searchParams;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${server}:${port}`;

  const node: ProxyNode = {
    name,
    type: 'anytls',
    server,
    port,
    password,
    udp: true,
  };

  if (p.get('sni')) node.sni = p.get('sni');
  const fp = p.get('fp') || p.get('client-fingerprint');
  if (fp) node['client-fingerprint'] = fp;
  const alpn = splitCsv(p.get('alpn'));
  if (alpn) node.alpn = alpn;
  if (parseBoolParam(p.get('insecure') || p.get('allowInsecure'))) {
    node['skip-cert-verify'] = true;
  }
  return node;
}

function parseWireguard(uri: string): ProxyNode | null {
  // Base64 WireGuard private keys may contain raw '/' or '+' before '@' which breaks WHATWG URL
  let normalizedUri = uri;
  const schemeEnd = uri.indexOf('://');
  if (schemeEnd >= 0) {
    const rest = uri.slice(schemeEnd + 3);
    const queryIdx = rest.search(/[?#]/);
    const authority = queryIdx >= 0 ? rest.slice(0, queryIdx) : rest;
    const atIdx = authority.lastIndexOf('@');
    if (atIdx > 0) {
      const rawKey = authority.slice(0, atIdx);
      const afterAt = rest.slice(atIdx + 1);
      normalizedUri = `${uri.slice(0, schemeEnd + 3)}${encodeURIComponent(safeDecodeURIComponent(rawKey))}@${afterAt}`;
    }
  }

  const url = new URL(normalizedUri);
  const privateKey = safeDecodeURIComponent(url.username);
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || 51820);
  if (!privateKey || !server || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  const p = url.searchParams;
  const publicKey = (p.get('publickey') || p.get('public-key') || '').trim();
  if (!publicKey) return null;
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${server}:${port}`;
  const address = (p.get('address') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const ipv4 = address.find((a) => !a.includes(':'))?.split('/')[0];
  const ipv6 = address.find((a) => a.includes(':'))?.split('/')[0];
  if (!ipv4 && !ipv6) return null;

  const node: ProxyNode = {
    name,
    type: 'wireguard',
    server,
    port,
    'private-key': privateKey,
    'public-key': publicKey,
    udp: true,
  };
  if (ipv4) node.ip = ipv4;
  if (ipv6) node.ipv6 = ipv6;
  if (p.get('presharedkey') || p.get('preshared-key')) {
    node['pre-shared-key'] = p.get('presharedkey') || p.get('preshared-key');
  }
  if (p.get('mtu')) {
    const mtu = Number(p.get('mtu'));
    if (Number.isInteger(mtu) && mtu >= 1280 && mtu <= 9000) {
      node.mtu = mtu;
    }
  }
  const reserved = p.get('reserved');
  if (reserved) {
    const nums = reserved.split(',').map((n) => Number(n.trim())).filter((n) => !Number.isNaN(n));
    if (nums.length > 0) node.reserved = nums;
  }
  return node;
}

function parseSocksOrHttp(uri: string): ProxyNode | null {
  const url = new URL(uri);
  const protocol = url.protocol.replace(':', '').toLowerCase();
  const server = url.hostname.replace(/^\[|\]$/g, '');
  const defaultPort = protocol === 'https' ? 443 : protocol.startsWith('socks') ? 1080 : 80;
  const port = Number(url.port || defaultPort);
  if (!server || !Number.isInteger(port) || port < 1 || port > 65535) return null;

  const isSocks = protocol.startsWith('socks');
  const name = safeDecodeURIComponent(url.hash.slice(1)) || `${server}:${port}`;
  const node: ProxyNode = {
    name,
    type: isSocks ? 'socks5' : 'http',
    server,
    port,
    ...(isSocks ? { udp: true } : {}),
  };

  if (url.username) node.username = safeDecodeURIComponent(url.username);
  if (url.password) node.password = safeDecodeURIComponent(url.password);
  if (protocol === 'https') node.tls = true;
  return node;
}

function parseHostPort(input: string): { host: string; port: number } | null {
  const trimmed = input.trim().replace(/\/$/, '');
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    if (end < 0 || trimmed[end + 1] !== ':') return null;
    const host = trimmed.slice(1, end);
    const port = Number(trimmed.slice(end + 2));
    return host && Number.isInteger(port) && port >= 1 && port <= 65535 ? { host, port } : null;
  }
  const colon = trimmed.lastIndexOf(':');
  if (colon <= 0) return null;
  const host = trimmed.slice(0, colon);
  if (host.includes(':')) return null; // Bare unbracketed IPv6 is invalid in host:port
  const port = Number(trimmed.slice(colon + 1));
  return host && Number.isInteger(port) && port >= 1 && port <= 65535 ? { host, port } : null;
}

export function parseProxyUri(line: string): ProxyNode | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  try {
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('vless://')) return parseVless(trimmed);
    if (lower.startsWith('vmess://')) return parseVmess(trimmed);
    if (lower.startsWith('ss://')) return parseShadowsocks(trimmed);
    if (lower.startsWith('trojan://')) return parseTrojan(trimmed);
    if (lower.startsWith('hysteria2://') || lower.startsWith('hy2://')) {
      return parseHysteria2(trimmed);
    }
    if (lower.startsWith('tuic://')) return parseTuic(trimmed);
    if (lower.startsWith('anytls://')) return parseAnytls(trimmed);
    if (lower.startsWith('wireguard://') || lower.startsWith('wg://')) {
      return parseWireguard(trimmed.replace(/^wg:\/\//i, 'wireguard://'));
    }
    if (
      lower.startsWith('socks5://') ||
      lower.startsWith('socks://') ||
      lower.startsWith('http://') ||
      lower.startsWith('https://')
    ) {
      return parseSocksOrHttp(trimmed);
    }
  } catch {
    return null;
  }
  return null;
}

export function proxyToUri(proxy: ProxyNode): string | null {
  const host = proxy.server.includes(':') ? `[${proxy.server}]` : proxy.server;
  const tag = encodeURIComponent(proxy.name);

  try {
    switch (proxy.type) {
      case 'ss': {
        const userinfo = Buffer.from(`${proxy.cipher}:${proxy.password}`).toString('base64');
        const params = new URLSearchParams();
        if (proxy.plugin === 'obfs' && proxy['plugin-opts'] && typeof proxy['plugin-opts'] === 'object') {
          const po = proxy['plugin-opts'] as Record<string, unknown>;
          const parts = ['obfs-local', `obfs=${po.mode || 'http'}`];
          if (po.host) parts.push(`obfs-host=${po.host}`);
          params.set('plugin', parts.join(';'));
        } else if (
          proxy.plugin === 'v2ray-plugin' &&
          proxy['plugin-opts'] &&
          typeof proxy['plugin-opts'] === 'object'
        ) {
          const po = proxy['plugin-opts'] as Record<string, unknown>;
          const parts = ['v2ray-plugin', `mode=${po.mode || 'websocket'}`];
          if (po.tls) parts.push('tls');
          if (po.host) parts.push(`host=${po.host}`);
          if (po.path) parts.push(`path=${po.path}`);
          params.set('plugin', parts.join(';'));
        }
        const qs = params.toString();
        return `ss://${userinfo}@${host}:${proxy.port}${qs ? `?${qs}` : ''}#${tag}`;
      }
      case 'vmess': {
        const wsOpts = (proxy['ws-opts'] as Record<string, unknown> | undefined) || {};
        const grpcOpts = (proxy['grpc-opts'] as Record<string, unknown> | undefined) || {};
        const headers = (wsOpts.headers as Record<string, string> | undefined) || {};
        const netType = String(proxy.network || 'tcp');
        const payload: Record<string, string> = {
          v: '2',
          ps: proxy.name,
          add: proxy.server,
          port: String(proxy.port),
          id: String(proxy.uuid || ''),
          aid: String(proxy.alterId ?? 0),
          scy: String(proxy.cipher || 'auto'),
          net: netType,
          type: 'none',
          host: headers.Host || '',
          path:
            netType === 'grpc'
              ? String(grpcOpts['grpc-service-name'] || '')
              : String(wsOpts.path || ''),
          tls: proxy.tls ? 'tls' : '',
          sni: String(proxy.servername || ''),
        };
        if (Array.isArray(proxy.alpn) && proxy.alpn.length > 0) {
          payload.alpn = proxy.alpn.join(',');
        }
        if (proxy['client-fingerprint']) {
          payload.fp = String(proxy['client-fingerprint']);
        }
        return `vmess://${Buffer.from(JSON.stringify(payload)).toString('base64')}`;
      }
      case 'vless': {
        const params = new URLSearchParams();
        params.set('encryption', 'none');
        if (proxy.flow) params.set('flow', String(proxy.flow));
        const wsOpts = proxy['ws-opts'] as Record<string, unknown> | undefined;
        const effectiveNet =
          wsOpts && wsOpts['v2ray-http-upgrade'] ? 'httpupgrade' : String(proxy.network || 'tcp');
        params.set('type', effectiveNet);
        const realityOpts = proxy['reality-opts'] as Record<string, string> | undefined;
        if (realityOpts) {
          params.set('security', 'reality');
          if (realityOpts['public-key']) params.set('pbk', realityOpts['public-key']);
          if (realityOpts['short-id']) params.set('sid', realityOpts['short-id']);
        } else if (proxy.tls) {
          params.set('security', 'tls');
        }
        if (proxy.servername) params.set('sni', String(proxy.servername));
        if (proxy['client-fingerprint']) params.set('fp', String(proxy['client-fingerprint']));
        if (Array.isArray(proxy.alpn)) params.set('alpn', proxy.alpn.join(','));
        if (proxy['skip-cert-verify']) params.set('allowInsecure', '1');
        if (wsOpts) {
          if (wsOpts.path) params.set('path', String(wsOpts.path));
          const headers = wsOpts.headers as Record<string, string> | undefined;
          if (headers?.Host) params.set('host', headers.Host);
        }
        const grpcOpts = proxy['grpc-opts'] as Record<string, string> | undefined;
        if (grpcOpts?.['grpc-service-name']) {
          params.set('serviceName', grpcOpts['grpc-service-name']);
        }
        const h2Opts = proxy['h2-opts'] as Record<string, unknown> | undefined;
        if (h2Opts) {
          if (h2Opts.path) params.set('path', String(h2Opts.path));
          if (Array.isArray(h2Opts.host) && h2Opts.host.length > 0) {
            params.set('host', String(h2Opts.host[0]));
          } else if (typeof h2Opts.host === 'string' && h2Opts.host) {
            params.set('host', h2Opts.host);
          }
        }
        const httpOpts = proxy['http-opts'] as Record<string, unknown> | undefined;
        if (httpOpts) {
          if (Array.isArray(httpOpts.path) && httpOpts.path.length > 0) {
            params.set('path', String(httpOpts.path[0]));
          } else if (typeof httpOpts.path === 'string' && httpOpts.path) {
            params.set('path', httpOpts.path);
          }
          const hHeaders = httpOpts.headers as Record<string, unknown> | undefined;
          const hHost = hHeaders?.Host;
          if (Array.isArray(hHost) && hHost.length > 0) params.set('host', String(hHost[0]));
          else if (typeof hHost === 'string' && hHost) params.set('host', hHost);
        }
        const xhttpOpts = proxy['xhttp-opts'] as Record<string, unknown> | undefined;
        if (xhttpOpts) {
          if (xhttpOpts.path) params.set('path', String(xhttpOpts.path));
          if (xhttpOpts.host) params.set('host', String(xhttpOpts.host));
          if (xhttpOpts.mode) params.set('mode', String(xhttpOpts.mode));
        }
        return `vless://${encodeURIComponent(String(proxy.uuid || ''))}@${host}:${proxy.port}?${params.toString()}#${tag}`;
      }
      case 'trojan': {
        const params = new URLSearchParams();
        if (proxy.sni) params.set('sni', String(proxy.sni));
        if (proxy.network) params.set('type', String(proxy.network));
        if (proxy['client-fingerprint']) params.set('fp', String(proxy['client-fingerprint']));
        if (Array.isArray(proxy.alpn)) params.set('alpn', proxy.alpn.join(','));
        if (proxy['skip-cert-verify']) params.set('allowInsecure', '1');
        const wsOpts = proxy['ws-opts'] as Record<string, unknown> | undefined;
        if (wsOpts) {
          if (wsOpts.path) params.set('path', String(wsOpts.path));
          const headers = wsOpts.headers as Record<string, string> | undefined;
          if (headers?.Host) params.set('host', headers.Host);
        }
        const grpcOpts = proxy['grpc-opts'] as Record<string, string> | undefined;
        if (grpcOpts?.['grpc-service-name']) {
          params.set('serviceName', grpcOpts['grpc-service-name']);
        }
        const qs = params.toString();
        return `trojan://${encodeURIComponent(String(proxy.password || ''))}@${host}:${proxy.port}${qs ? `?${qs}` : ''}#${tag}`;
      }
      case 'hysteria2': {
        const params = new URLSearchParams();
        if (proxy.sni) params.set('sni', String(proxy.sni));
        if (proxy.obfs) params.set('obfs', String(proxy.obfs));
        if (proxy['obfs-password']) params.set('obfs-password', String(proxy['obfs-password']));
        if (proxy.up) params.set('upmbps', String(proxy.up));
        if (proxy.down) params.set('downmbps', String(proxy.down));
        if (Array.isArray(proxy.alpn) && proxy.alpn.length > 0) {
          params.set('alpn', proxy.alpn.join(','));
        }
        if (proxy['skip-cert-verify']) params.set('insecure', '1');
        if (proxy.ports) params.set('mport', String(proxy.ports));
        const qs = params.toString();
        return `hysteria2://${encodeURIComponent(String(proxy.password || ''))}@${host}:${proxy.port}${qs ? `?${qs}` : ''}#${tag}`;
      }
      case 'tuic': {
        const params = new URLSearchParams();
        if (proxy.sni) params.set('sni', String(proxy.sni));
        if (proxy['congestion-controller']) {
          params.set('congestion_control', String(proxy['congestion-controller']));
        }
        if (proxy['udp-relay-mode']) {
          params.set('udp_relay_mode', String(proxy['udp-relay-mode']));
        }
        if (proxy['reduce-rtt']) params.set('reduce_rtt', '1');
        if (Array.isArray(proxy.alpn) && proxy.alpn.length > 0) {
          params.set('alpn', proxy.alpn.join(','));
        }
        if (proxy['skip-cert-verify']) params.set('allow_insecure', '1');
        const qs = params.toString();
        return `tuic://${encodeURIComponent(String(proxy.uuid || ''))}:${encodeURIComponent(String(proxy.password || ''))}@${host}:${proxy.port}${qs ? `?${qs}` : ''}#${tag}`;
      }
      case 'anytls': {
        const params = new URLSearchParams();
        if (proxy.sni) params.set('sni', String(proxy.sni));
        if (proxy['client-fingerprint']) params.set('fp', String(proxy['client-fingerprint']));
        if (Array.isArray(proxy.alpn) && proxy.alpn.length > 0) {
          params.set('alpn', proxy.alpn.join(','));
        }
        if (proxy['skip-cert-verify']) params.set('insecure', '1');
        const qs = params.toString();
        return `anytls://${encodeURIComponent(String(proxy.password || ''))}@${host}:${proxy.port}${qs ? `?${qs}` : ''}#${tag}`;
      }
      case 'wireguard': {
        const params = new URLSearchParams();
        if (proxy['public-key']) params.set('publickey', String(proxy['public-key']));
        if (proxy['pre-shared-key']) params.set('presharedkey', String(proxy['pre-shared-key']));
        const addrs = [proxy.ip, proxy.ipv6].filter(Boolean).map(String);
        if (addrs.length > 0) params.set('address', addrs.join(','));
        if (proxy.mtu) params.set('mtu', String(proxy.mtu));
        if (Array.isArray(proxy.reserved)) params.set('reserved', proxy.reserved.join(','));
        const qs = params.toString();
        return `wireguard://${encodeURIComponent(String(proxy['private-key'] || ''))}@${host}:${proxy.port}${qs ? `?${qs}` : ''}#${tag}`;
      }
      case 'socks5':
      case 'http': {
        const auth =
          proxy.username || proxy.password
            ? `${encodeURIComponent(String(proxy.username || ''))}:${encodeURIComponent(String(proxy.password || ''))}@`
            : '';
        const scheme = proxy.type === 'http' && proxy.tls ? 'https' : proxy.type;
        return `${scheme}://${auth}${host}:${proxy.port}#${tag}`;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}
