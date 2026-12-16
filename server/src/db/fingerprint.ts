import crypto from 'node:crypto';
import type { ProxyNode } from '../types.js';

const MAX_FINGERPRINT_HISTORY = 500;

function extractProtocolIdentityParts(proxy: ProxyNode): string[] {
  const wsOpts = (proxy['ws-opts'] as Record<string, unknown> | undefined) || {};
  const wsHeaders = (wsOpts.headers as Record<string, unknown> | undefined) || {};
  const grpcOpts = (proxy['grpc-opts'] as Record<string, unknown> | undefined) || {};
  const realityOpts = (proxy['reality-opts'] as Record<string, unknown> | undefined) || {};
  const h2Opts = (proxy['h2-opts'] as Record<string, unknown> | undefined) || {};
  const httpOpts = (proxy['http-opts'] as Record<string, unknown> | undefined) || {};
  const pluginOpts = proxy['plugin-opts'];

  const wsHost = String(wsHeaders.Host || wsHeaders.host || '').toLowerCase();
  const h2Host = Array.isArray(h2Opts.host)
    ? h2Opts.host.map(String).join(',').toLowerCase()
    : String(h2Opts.host || '').toLowerCase();
  const alpn = Array.isArray(proxy.alpn)
    ? proxy.alpn.map(String).join(',').toLowerCase()
    : String(proxy.alpn || '').toLowerCase();

  return [
    String(proxy.type || '').toLowerCase(),
    String(proxy.server || '').toLowerCase(),
    String(proxy.port || ''),
    String(proxy.cipher || '').toLowerCase(),
    String(proxy.username || ''),
    String(proxy.uuid || ''),
    String(proxy.password || ''),
    String(proxy['private-key'] || ''),
    String(proxy['pre-shared-key'] || proxy.psk || ''),
    String(proxy['obfs-password'] || ''),
    String(proxy.alterId ?? ''),
    String(proxy.flow || ''),
    String(proxy.servername || proxy.sni || '').toLowerCase(),
    String(proxy.network || '').toLowerCase(),
    String(wsOpts.path || h2Opts.path || httpOpts.path || ''),
    wsHost || h2Host,
    String(grpcOpts['grpc-service-name'] || ''),
    String(realityOpts['public-key'] || ''),
    String(realityOpts['short-id'] || ''),
    String(proxy.plugin || ''),
    pluginOpts && typeof pluginOpts === 'object' ? JSON.stringify(pluginOpts) : '',
    alpn,
  ];
}

/**
 * Compute a strict credential- & protocol-aware endpoint deduplication key.
 */
export function computeNodeEndpointKey(proxy: ProxyNode): string {
  return [String(proxy['dialer-proxy'] || ''), ...extractProtocolIdentityParts(proxy)].join('|');
}

/**
 * Compute a rename-resilient short fingerprint for an airport node using
 * immutable connection identity fields (excluding display name).
 */
export function computeNodeFingerprint(subId: string, proxy: ProxyNode): string {
  const parts = [subId, ...extractProtocolIdentityParts(proxy)];
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 12);
}

/**
 * Incrementally merge current node name -> fingerprint mappings into historical map.
 * Old names are retained so renamed airport nodes can still be resolved via fingerprint fallback.
 */
export function mergeNodeFingerprints(
  existing: Record<string, string> | undefined,
  subId: string,
  nodes: ProxyNode[],
): Record<string, string> {
  const merged: Record<string, string> = {};
  const currentNames = new Set<string>();

  for (const n of nodes) {
    if (n && typeof n.name === 'string' && n.name) {
      currentNames.add(n.name);
    }
  }

  // Keep historical entries first (excluding names about to be refreshed)
  if (existing && typeof existing === 'object') {
    for (const [name, fp] of Object.entries(existing)) {
      if (!currentNames.has(name) && typeof fp === 'string' && fp) {
        merged[name] = fp;
      }
    }
  }

  // Append/refresh current nodes at the tail so they are most recent
  for (const n of nodes) {
    if (!n || typeof n.name !== 'string' || !n.name) continue;
    merged[n.name] = computeNodeFingerprint(subId, n);
  }

  // Always reserve room for all current nodes plus at least 200 historical rename entries
  const cap = Math.max(MAX_FINGERPRINT_HISTORY, currentNames.size + 200);
  const keys = Object.keys(merged);
  if (keys.length <= cap) {
    return merged;
  }

  // Trim oldest historical entries while always keeping current nodes
  const trimmed: Record<string, string> = {};
  const excess = keys.length - cap;
  let dropped = 0;
  for (const k of keys) {
    if (dropped < excess && !currentNames.has(k)) {
      dropped++;
      continue;
    }
    trimmed[k] = merged[k];
  }
  return trimmed;
}
