import yaml from 'js-yaml';
import type { ProxyNode, SubscriptionUserinfo } from '../types.js';
import { parseProxyUri } from './uri.js';

export function parseUserinfoHeader(headerVal: string | null | undefined): SubscriptionUserinfo {
  if (!headerVal) return {};
  const result: SubscriptionUserinfo = {};
  const parts = headerVal.split(/[;,\s]+/);
  for (const part of parts) {
    const [k, v] = part.split('=');
    if (!k || v === undefined) continue;
    const num = Number(v.trim());
    if (!Number.isFinite(num)) continue;
    const key = k.trim().toLowerCase();
    if (key === 'upload') result.upload = num;
    else if (key === 'download') result.download = num;
    else if (key === 'total') result.total = num;
    else if (key === 'expire') result.expire = num;
  }
  return result;
}

export function formatUserinfoHeader(info: SubscriptionUserinfo): string {
  const parts: string[] = [];
  if (info.upload !== undefined) parts.push(`upload=${Math.round(info.upload)}`);
  if (info.download !== undefined) parts.push(`download=${Math.round(info.download)}`);
  if (info.total !== undefined) parts.push(`total=${Math.round(info.total)}`);
  if (info.expire !== undefined && info.expire > 0) parts.push(`expire=${Math.round(info.expire)}`);
  return parts.join('; ');
}

function isValidProxyNode(item: unknown): item is ProxyNode {
  if (!item || typeof item !== 'object') return false;
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.name === 'string' &&
    obj.name.trim().length > 0 &&
    typeof obj.type === 'string' &&
    obj.type.trim().length > 0 &&
    typeof obj.server === 'string' &&
    obj.server.trim().length > 0 &&
    (() => {
      const p = Number(obj.port);
      return Number.isInteger(p) && p >= 1 && p <= 65535;
    })()
  );
}

function normalizeProxyNode(item: ProxyNode): ProxyNode {
  return {
    ...item,
    name: String(item.name).trim(),
    type: String(item.type).trim().toLowerCase(),
    server: String(item.server).trim(),
    port: Number(item.port),
  };
}

export function hasSuspiciousYamlAliases(text: string): boolean {
  // Guard against billion-laughs / YAML alias expansion bombs
  const anchors = text.match(/(?:^|[\s:[-])&[A-Za-z0-9_-]+/g)?.length || 0;
  const aliases = text.match(/(?:^|[\s:[-])\*[A-Za-z0-9_-]+/g)?.length || 0;
  return anchors > 30 || aliases > 100;
}

function tryParseClashYaml(text: string): ProxyNode[] | null {
  if (hasSuspiciousYamlAliases(text)) return null;
  try {
    const parsed = yaml.load(text);
    if (!parsed || typeof parsed !== 'object') return null;
    // Support full Clash config ({ proxies: [...] }), bare array of proxies, or single proxy object
    if (Array.isArray(parsed)) {
      const valid = parsed.filter(isValidProxyNode).map(normalizeProxyNode);
      return valid.length > 0 ? valid : null;
    }
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.proxies)) {
      return obj.proxies.filter(isValidProxyNode).map(normalizeProxyNode);
    }
    if (isValidProxyNode(obj)) {
      return [normalizeProxyNode(obj)];
    }
    return null;
  } catch {
    return null;
  }
}

function parseUriLines(text: string): ProxyNode[] {
  const nodes: ProxyNode[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const node = parseProxyUri(line);
    if (node) nodes.push(node);
  }
  return nodes;
}

function tryBase64Decode(text: string): string | null {
  const compact = text.trim().replace(/\s+/g, '');
  if (compact.length < 8) return null;
  if (!/^[A-Za-z0-9+/=_-]+$/.test(compact)) return null;
  try {
    const normalized = compact.replace(/-/g, '+').replace(/_/g, '/');
    const pad = (4 - (normalized.length % 4)) % 4;
    const decoded = Buffer.from(normalized + '='.repeat(pad), 'base64').toString('utf8');
    if (
      decoded.includes('://') ||
      decoded.includes('proxies:') ||
      decoded.includes('server:')
    ) {
      return decoded;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseSubscriptionContent(rawText: string): {
  nodes: ProxyNode[];
  detectedFormat: 'clash-yaml' | 'base64' | 'uri-list' | 'unknown';
} {
  const text = rawText.replace(/^\uFEFF/, '').trim();
  if (!text) return { nodes: [], detectedFormat: 'unknown' };

  // 1. Check direct URI lines first if it clearly starts with a known proxy scheme
  if (/^(vless|vmess|ss|trojan|hysteria2|hy2|tuic|anytls|wireguard|wg|socks5|socks|http|https):\/\//i.test(text)) {
    const uriNodes = parseUriLines(text);
    if (uriNodes.length > 0) {
      return { nodes: uriNodes, detectedFormat: 'uri-list' };
    }
  }

  // 2. Try Clash YAML
  if (text.includes('proxies:') || text.includes('server:') || text.startsWith('-')) {
    const yamlNodes = tryParseClashYaml(text);
    if (yamlNodes !== null) {
      return { nodes: yamlNodes, detectedFormat: 'clash-yaml' };
    }
  }

  // 3. Try Base64 encoded URI list or Base64 encoded Clash YAML
  const decoded = tryBase64Decode(text);
  if (decoded) {
    const b64Nodes = parseUriLines(decoded);
    if (b64Nodes.length > 0) {
      return { nodes: b64Nodes, detectedFormat: 'base64' };
    }
    const b64YamlNodes = tryParseClashYaml(decoded);
    if (b64YamlNodes && b64YamlNodes.length > 0) {
      return { nodes: b64YamlNodes, detectedFormat: 'clash-yaml' };
    }
  }

  // 4. Fallback: try parsing lines anyway (mixed comments + URIs) or YAML
  const fallbackUri = parseUriLines(text);
  if (fallbackUri.length > 0) {
    return { nodes: fallbackUri, detectedFormat: 'uri-list' };
  }

  const fallbackYaml = tryParseClashYaml(text);
  if (fallbackYaml && fallbackYaml.length > 0) {
    return { nodes: fallbackYaml, detectedFormat: 'clash-yaml' };
  }

  return { nodes: [], detectedFormat: 'unknown' };
}
