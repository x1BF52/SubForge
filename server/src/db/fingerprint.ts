import crypto from 'node:crypto';
import type { ProxyNode } from '../types.js';

const MAX_FINGERPRINT_HISTORY = 500;

/**
 * Compute a rename-resilient short fingerprint for an airport node using
 * immutable connection identity fields (excluding display name).
 */
export function computeNodeFingerprint(subId: string, proxy: ProxyNode): string {
  const wsOpts = (proxy['ws-opts'] as Record<string, unknown> | undefined) || {};
  const grpcOpts = (proxy['grpc-opts'] as Record<string, unknown> | undefined) || {};
  const realityOpts = (proxy['reality-opts'] as Record<string, unknown> | undefined) || {};

  const parts = [
    subId,
    String(proxy.type || '').toLowerCase(),
    String(proxy.server || '').toLowerCase(),
    String(proxy.port || ''),
    String(proxy.uuid || proxy.password || proxy['private-key'] || ''),
    String(proxy.servername || proxy.sni || '').toLowerCase(),
    String(proxy.network || '').toLowerCase(),
    String(wsOpts.path || ''),
    String(grpcOpts['grpc-service-name'] || ''),
    String(realityOpts['public-key'] || ''),
  ];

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

  const keys = Object.keys(merged);
  if (keys.length <= MAX_FINGERPRINT_HISTORY) {
    return merged;
  }

  // Trim oldest historical entries while always keeping current nodes
  const trimmed: Record<string, string> = {};
  const excess = keys.length - MAX_FINGERPRINT_HISTORY;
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
