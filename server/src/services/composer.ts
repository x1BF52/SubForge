import yaml from 'js-yaml';
import { DEFAULT_BASE_TEMPLATE_YAML } from '../db/defaults.js';
import { computeNodeEndpointKey, computeNodeFingerprint } from '../db/fingerprint.js';
import {
  getSetting,
  listChainProxies,
  listCustomNodes,
  listCustomRules,
  listEnabledRulesets,
  listProxyGroups,
  listSubscriptions,
} from '../db/index.js';
import { isIpRuleType } from '../parsers/ruleset.js';
import { proxyToUri } from '../parsers/uri.js';
import type {
  AutoSortMode,
  ChainProxyRecord,
  ComposedResult,
  CustomNodeRecord,
  CustomRuleRecord,
  ProfileRecord,
  ProxyGroupRecord,
  ProxyNode,
  ResolvedNode,
  RulesetRecord,
  SubscriptionRecord,
  SubscriptionUserinfo,
  ValidationIssue,
} from '../types.js';

export const NONE_SENTINEL = '__none__';

export function matchesSelection(selectedIds: string[], id: string): boolean {
  if (!selectedIds || selectedIds.length === 0) return true;
  if (selectedIds.includes(NONE_SENTINEL)) return false;
  return selectedIds.includes(id);
}

export const BUILTIN_TARGETS = new Set([
  'DIRECT',
  'REJECT',
  'REJECT-DROP',
  'PASS',
  'COMPATIBLE',
]);

const naturalCollator = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base',
});

const REGION_RULES: { rank: number; regex: RegExp }[] = [
  { rank: 10, regex: /香港|港|\bHK\b|Hong\s?Kong|🇭🇰/i },
  { rank: 20, regex: /台湾|台北|\bTW\b|Taiwan|🇹🇼/i },
  { rank: 30, regex: /日本|东京|大阪|\bJP\b|Japan|Tokyo|Osaka|🇯🇵/i },
  { rank: 40, regex: /新加坡|狮城|\bSG\b|Singapore|🇸🇬/i },
  { rank: 50, regex: /美国|洛杉矶|硅谷|西雅图|圣何塞|\bUS\b|\bUSA\b|United\s?States|America|🇺🇸/i },
  { rank: 60, regex: /韩国|首尔|\bKR\b|Korea|🇰🇷/i },
  { rank: 70, regex: /英国|伦敦|\bUK\b|\bGB\b|London|🇬🇧/i },
  { rank: 80, regex: /德国|法兰克福|\bDE\b|Germany|Frankfurt|🇩🇪/i },
  { rank: 85, regex: /法国|荷兰|欧洲|\bFR\b|\bNL\b|\bEU\b|France|Netherlands|🇫🇷|🇳🇱/i },
  { rank: 90, regex: /加拿大|澳大利亚|澳洲|\bCA\b|\bAU\b|Canada|Australia|🇨🇦|🇦🇺/i },
];

export function stripEmoji(input: string): string {
  const cleaned = input
    .replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0E\uFE0F\u200D\u20E3]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || input.trim();
}

function getRegionRank(name: string): number {
  for (const r of REGION_RULES) {
    if (r.regex.test(name)) return r.rank;
  }
  return 999;
}

function safeRegex(pattern: string, flags = 'i'): RegExp | null {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > 256) return null;
  if (/(\([^)]*[+*][^)]*\))[+*]/.test(trimmed)) return null;
  try {
    return new RegExp(trimmed, flags);
  } catch {
    return null;
  }
}

export function processSubscriptionNodes(sub: SubscriptionRecord): {
  nodes: { originalName: string; proxy: ProxyNode }[];
  issues: ValidationIssue[];
} {
  const issues: ValidationIssue[] = [];
  const includeRe = safeRegex(sub.include_regex);
  if (sub.include_regex.trim() && !includeRe) {
    issues.push({ level: 'warning', message: `机场「${sub.name}」的包含正则无效或过长，已忽略` });
  }
  const excludeRe = safeRegex(sub.exclude_regex);
  if (sub.exclude_regex.trim() && !excludeRe) {
    issues.push({ level: 'warning', message: `机场「${sub.name}」的排除正则无效或过长，已忽略` });
  }

  const renameMatchers: { regex: RegExp; replacement: string }[] = [];
  if (Array.isArray(sub.rename_rules)) {
    for (const r of sub.rename_rules) {
      if (!r || typeof r !== 'object' || typeof r.pattern !== 'string' || !r.pattern) continue;
      const re = safeRegex(r.pattern, 'g');
      if (re) renameMatchers.push({ regex: re, replacement: String(r.replacement || '') });
      else {
        issues.push({
          level: 'warning',
          message: `机场「${sub.name}」的重命名正则 "${r.pattern}" 无效`,
        });
      }
    }
  }

  const out: { originalName: string; proxy: ProxyNode }[] = [];
  for (const rawNode of sub.cached_nodes) {
    if (!rawNode || typeof rawNode !== 'object' || typeof rawNode.name !== 'string') continue;
    const originalName = rawNode.name;
    if (includeRe && !includeRe.test(originalName)) continue;
    if (excludeRe && excludeRe.test(originalName)) continue;

    let displayName = originalName;
    for (const rm of renameMatchers) {
      displayName = displayName.replace(rm.regex, rm.replacement);
    }
    displayName = displayName.trim() || originalName;
    if (sub.prefix && !displayName.startsWith(sub.prefix.trim())) {
      displayName = `${sub.prefix}${displayName}`;
    }

    const cloned: ProxyNode = { ...rawNode, name: displayName };
    if (sub.udp_override === 'true') cloned.udp = true;
    else if (sub.udp_override === 'false') cloned.udp = false;

    if (sub.skip_cert_override === 'true') cloned['skip-cert-verify'] = true;
    else if (sub.skip_cert_override === 'false') cloned['skip-cert-verify'] = false;

    out.push({ originalName, proxy: cloned });
  }

  return { nodes: out, issues };
}

export interface ComposeContextData {
  subscriptions: SubscriptionRecord[];
  customNodes: CustomNodeRecord[];
  chains: ChainProxyRecord[];
  rulesets: RulesetRecord[];
  customRules: CustomRuleRecord[];
  proxyGroups: ProxyGroupRecord[];
  defaultBaseYaml: string;
}

export interface LoadContextOptions {
  rulesetIds?: string[];
  skipRulesets?: boolean;
}

export function loadComposeContextData(options: LoadContextOptions = {}): ComposeContextData {
  const skipRs =
    options.skipRulesets ||
    Boolean(options.rulesetIds && options.rulesetIds.includes(NONE_SENTINEL));
  return {
    subscriptions: listSubscriptions(),
    customNodes: listCustomNodes(),
    chains: listChainProxies(),
    rulesets: skipRs ? [] : listEnabledRulesets(options.rulesetIds),
    customRules: listCustomRules(),
    proxyGroups: listProxyGroups(),
    defaultBaseYaml: getSetting('base_template_yaml', DEFAULT_BASE_TEMPLATE_YAML),
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function deepMergeYaml(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (v === null) {
      delete out[k];
    } else if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMergeYaml(out[k] as Record<string, unknown>, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function compareNodesTier12(
  a: ResolvedNode,
  b: ResolvedNode,
  sourceRank: Map<string, number>,
  autoSortMode: AutoSortMode,
): number {
  const rankA = sourceRank.get(a.sourceId) ?? 9999;
  const rankB = sourceRank.get(b.sourceId) ?? 9999;
  if (rankA !== rankB) return rankA - rankB;

  if (autoSortMode === 'region_natural') {
    const regA = getRegionRank(a.proxy.name);
    const regB = getRegionRank(b.proxy.name);
    if (regA !== regB) return regA - regB;
    return naturalCollator.compare(a.proxy.name, b.proxy.name);
  }
  if (autoSortMode === 'name_natural') {
    return naturalCollator.compare(a.proxy.name, b.proxy.name);
  }
  return 0;
}

function breakAllReferenceCycles(
  groups: { name: string; proxies: string[] }[],
  proxies: ProxyNode[],
  clonedChainNames: Set<string>,
  issues: ValidationIssue[],
): Set<string> {
  const groupMap = new Map<string, { name: string; proxies: string[] }>();
  for (const g of groups) groupMap.set(g.name, g);

  const proxyMap = new Map<string, ProxyNode>();
  for (const p of proxies) proxyMap.set(p.name, p);

  const droppedChains = new Set<string>();
  const state = new Map<string, 0 | 1 | 2>();

  function dfs(nodeName: string, stack: string[]) {
    state.set(nodeName, 1);

    const grp = groupMap.get(nodeName);
    if (grp) {
      const filtered: string[] = [];
      for (const target of grp.proxies) {
        if (!groupMap.has(target) && !proxyMap.has(target)) {
          filtered.push(target);
          continue;
        }
        const st = state.get(target) || 0;
        if (st === 1) {
          issues.push({
            level: 'warning',
            message: `检测到策略组/链式循环引用：${[...stack, target].join(' -> ')}，已自动断开边 (${nodeName} -> ${target})`,
          });
          continue;
        }
        filtered.push(target);
        if (st === 0) {
          dfs(target, [...stack, target]);
        }
      }
      grp.proxies = filtered.length > 0 ? filtered : ['DIRECT'];
      state.set(nodeName, 2);
      return;
    }

    const proxy = proxyMap.get(nodeName);
    if (proxy) {
      const dp = proxy['dialer-proxy'];
      if (typeof dp === 'string' && dp.trim() && (groupMap.has(dp) || proxyMap.has(dp))) {
        const st = state.get(dp) || 0;
        if (st === 1) {
          if (clonedChainNames.has(nodeName)) {
            issues.push({
              level: 'warning',
              message: `检测到链式代理循环引用：${[...stack, dp].join(' -> ')}，已安全剔除链式节点「${nodeName}」以避免静默裸连落地机`,
            });
            droppedChains.add(nodeName);
          } else {
            issues.push({
              level: 'warning',
              message: `检测到链式代理循环引用：${[...stack, dp].join(' -> ')}，已自动移除节点「${nodeName}」的 dialer-proxy`,
            });
            delete proxy['dialer-proxy'];
          }
        } else if (st === 0) {
          dfs(dp, [...stack, dp]);
        }
      }
    }

    state.set(nodeName, 2);
  }

  for (const g of groups) {
    if ((state.get(g.name) || 0) === 0) {
      dfs(g.name, [g.name]);
    }
  }
  for (const p of proxies) {
    if ((state.get(p.name) || 0) === 0) {
      dfs(p.name, [p.name]);
    }
  }

  return droppedChains;
}

function normalizeExpireMs(expire: number): number {
  return expire > 1e12 ? expire : expire * 1000;
}

export function getSubscriptionUnavailableReason(
  sub: SubscriptionRecord,
  nowMs = Date.now(),
): 'expired' | 'exhausted' | null {
  if (sub.auto_exclude_expired === false) return null;
  const ui = sub.userinfo;
  if (!ui) return null;
  if (ui.expire && ui.expire > 0 && normalizeExpireMs(ui.expire) <= nowMs) {
    return 'expired';
  }
  if (ui.total && ui.total > 0 && (ui.upload || 0) + (ui.download || 0) >= ui.total) {
    return 'exhausted';
  }
  return null;
}

export interface ComposeProfileOptions {
  skipSerialize?: boolean;
}

export function composeProfile(
  profile: ProfileRecord,
  data: ComposeContextData = loadComposeContextData({ rulesetIds: profile.ruleset_ids }),
  options: ComposeProfileOptions = {},
): ComposedResult {
  const issues: ValidationIssue[] = [];
  const nowMs = Date.now();

  // 1. Select enabled & non-expired subscriptions for this profile
  const candidateSubs = data.subscriptions.filter(
    (s) => s.enabled && matchesSelection(profile.source_ids, s.id),
  );
  const activeSubs: SubscriptionRecord[] = [];
  let nextExpireAt: number | null = null;

  for (const sub of candidateSubs) {
    const reason = getSubscriptionUnavailableReason(sub, nowMs);
    if (reason === 'expired') {
      issues.push({
        level: 'warning',
        message: `机场「${sub.name}」已到期，已自动剔除其节点与流量统计（续费同步后自动恢复）`,
      });
      continue;
    }
    if (reason === 'exhausted') {
      issues.push({
        level: 'warning',
        message: `机场「${sub.name}」流量已耗尽，已自动剔除其节点与流量统计（重置/续费同步后自动恢复）`,
      });
      continue;
    }
    activeSubs.push(sub);
    if (sub.auto_exclude_expired !== false && sub.userinfo?.expire && sub.userinfo.expire > 0) {
      const expMs = normalizeExpireMs(sub.userinfo.expire);
      if (expMs > nowMs && (nextExpireAt === null || expMs < nextExpireAt)) {
        nextExpireAt = expMs;
      }
    }
  }

  const landingLookup = new Map<string, ProxyNode>();
  const collected: ResolvedNode[] = [];

  // 2. Collect custom nodes
  for (const cn of data.customNodes) {
    if (!cn.enabled) continue;
    const stableKey = `custom:${cn.id}`;
    const proxy: ProxyNode = {
      ...cn.proxy,
      name: cn.name || cn.proxy.name,
    };
    if (cn.dialer_proxy) {
      proxy['dialer-proxy'] = cn.dialer_proxy;
    }
    landingLookup.set(stableKey, proxy);

    if (profile.include_custom_nodes) {
      collected.push({
        stableKey,
        sourceId: 'custom',
        sourceName: '自建节点',
        originalName: cn.name,
        proxy,
        pinned: false,
        excluded: false,
        isChain: Boolean(cn.dialer_proxy),
      });
    }
  }

  // 3. Collect airport subscription nodes + build fingerprint index for rename fallback
  const fpToCurrentKeys = new Map<string, string[]>();
  const subHistoryMap = new Map<string, Record<string, string>>();

  for (const sub of activeSubs) {
    subHistoryMap.set(sub.id, sub.node_fingerprints || {});
    const processed = processSubscriptionNodes(sub);
    issues.push(...processed.issues);
    const seenSubKeys = new Map<string, number>();

    for (const item of processed.nodes) {
      const baseKey = `sub:${sub.id}:${item.originalName}`;
      const dupIdx = seenSubKeys.get(baseKey) || 0;
      seenSubKeys.set(baseKey, dupIdx + 1);
      const stableKey = dupIdx === 0 ? baseKey : `${baseKey}#${dupIdx + 1}`;

      const fpKey = `${sub.id}:${computeNodeFingerprint(sub.id, item.proxy)}`;
      const bucket = fpToCurrentKeys.get(fpKey) || [];
      bucket.push(stableKey);
      fpToCurrentKeys.set(fpKey, bucket);

      landingLookup.set(stableKey, item.proxy);
      collected.push({
        stableKey,
        sourceId: sub.id,
        sourceName: sub.name,
        originalName: item.originalName,
        proxy: item.proxy,
        pinned: false,
        excluded: false,
        isChain: false,
      });
    }
  }

  // Two-step key resolver: exact stableKey first, then unique unclaimed fingerprint fallback for renamed airport nodes
  const currentLandingKeys = new Set<string>(landingLookup.keys());
  const buildFingerprintAliasMap = (keys: string[]): Map<string, string> => {
    const resolved = new Map<string, string>();
    const claimed = new Set<string>();
    for (const k of keys) {
      if (currentLandingKeys.has(k)) {
        resolved.set(k, k);
        claimed.add(k);
      }
    }
    for (const k of keys) {
      if (resolved.has(k) || !k.startsWith('sub:')) continue;
      const secondColon = k.indexOf(':', 4);
      if (secondColon <= 4) continue;
      const subId = k.slice(4, secondColon);
      const rawTail = k.slice(secondColon + 1);
      const history = subHistoryMap.get(subId);
      // Look up full name first (preserving legitimate node names ending in #2), then strip dup suffix
      const oldFp = history?.[rawTail] || history?.[rawTail.replace(/#\d+$/, '')];
      if (!oldFp) continue;
      const candidates = (fpToCurrentKeys.get(`${subId}:${oldFp}`) || []).filter(
        (cand) => !claimed.has(cand),
      );
      if (candidates.length === 1) {
        resolved.set(k, candidates[0]);
        claimed.add(candidates[0]);
      }
    }
    return resolved;
  };

  // 4. Generate cloned chain proxy nodes (dialer-proxy) with rename-resilient landing resolution
  if (profile.include_chains) {
    const enabledChains = data.chains.filter((ch) => ch.enabled);
    const chainLandingAliases = buildFingerprintAliasMap(enabledChains.map((ch) => ch.landing_key));

    for (const chain of enabledChains) {
      const resolvedLandingKey = chainLandingAliases.get(chain.landing_key) || chain.landing_key;
      const baseProxy = landingLookup.get(resolvedLandingKey);
      if (!baseProxy) {
        issues.push({
          level: 'warning',
          message: `链式代理「${chain.name}」的落地节点 (${chain.landing_key}) 未找到或未启用，已跳过`,
        });
        continue;
      }

      if (!profile.include_custom_nodes && resolvedLandingKey.startsWith('custom:')) {
        issues.push({
          level: 'warning',
          message: `提示：当前方案已隐藏普通自建节点，但链式代理「${chain.name}」仍包含自建落地节点连接参数`,
        });
      }

      const stableKey = `chain:${chain.id}`;
      const cloned: ProxyNode = {
        ...baseProxy,
        ...chain.override_json,
        name: chain.name,
        'dialer-proxy': chain.dialer_proxy,
      };
      landingLookup.set(stableKey, cloned);
      currentLandingKeys.add(stableKey);
      collected.push({
        stableKey,
        sourceId: 'chains',
        sourceName: '链式代理',
        originalName: chain.name,
        proxy: cloned,
        pinned: false,
        excluded: false,
        isChain: true,
      });
    }
  }

  // Resolve pinned / excluded / manual order keys with fingerprint fallback
  const pinnedAlias = buildFingerprintAliasMap(profile.pinned_keys);
  const excludedAlias = buildFingerprintAliasMap(profile.excluded_keys);
  const effectivePinnedSet = new Set(profile.pinned_keys.map((k) => pinnedAlias.get(k) || k));
  const effectiveExcludedSet = new Set(profile.excluded_keys.map((k) => excludedAlias.get(k) || k));
  for (const node of collected) {
    node.pinned = effectivePinnedSet.has(node.stableKey);
    node.excluded = effectiveExcludedSet.has(node.stableKey);
  }

  // 5. Three-tier stable sorting
  const sourceRank = new Map<string, number>();
  profile.source_order.forEach((srcId, idx) => sourceRank.set(srcId, idx));

  const tier12Sorted = [...collected].sort((a, b) =>
    compareNodesTier12(a, b, sourceRank, profile.auto_sort_mode),
  );

  let ordered: ResolvedNode[];
  if (profile.node_order.length > 0) {
    const orderAlias = buildFingerprintAliasMap(profile.node_order);
    const manualRank = new Map<string, number>();
    profile.node_order.forEach((k, idx) => {
      const targetKey = orderAlias.get(k) || k;
      if (!manualRank.has(targetKey)) manualRank.set(targetKey, idx);
    });
    const known: ResolvedNode[] = [];
    const newcomersBySource = new Map<string, ResolvedNode[]>();
    for (const n of tier12Sorted) {
      if (manualRank.has(n.stableKey)) {
        known.push(n);
      } else {
        const bucket = newcomersBySource.get(n.sourceId) || [];
        bucket.push(n);
        newcomersBySource.set(n.sourceId, bucket);
      }
    }
    known.sort((a, b) => manualRank.get(a.stableKey)! - manualRank.get(b.stableKey)!);

    const lastIndexBySource = new Map<string, number>();
    known.forEach((n, i) => lastIndexBySource.set(n.sourceId, i));

    ordered = [];
    const insertedSources = new Set<string>();
    known.forEach((n, i) => {
      ordered.push(n);
      if (lastIndexBySource.get(n.sourceId) === i) {
        const extras = newcomersBySource.get(n.sourceId);
        if (extras && extras.length > 0) {
          ordered.push(...extras);
          insertedSources.add(n.sourceId);
        }
      }
    });

    for (const n of tier12Sorted) {
      if (!manualRank.has(n.stableKey) && !insertedSources.has(n.sourceId)) {
        ordered.push(n);
      }
    }
  } else {
    ordered = tier12Sorted;
  }

  if (effectivePinnedSet.size > 0) {
    const pinned = ordered.filter((n) => n.pinned);
    const rest = ordered.filter((n) => !n.pinned);
    ordered = [...pinned, ...rest];
  }

  // 6. Prepare proxy-groups (user groups + per-airport auto-generated tabs)
  const rawUserGroups = data.proxyGroups.filter(
    (g) => g.enabled && matchesSelection(profile.group_ids, g.id),
  );

  // Build auto-generated per-airport dedicated tabs
  const autoAirportGroups: ProxyGroupRecord[] = [];
  const autoAirportRawNames: string[] = [];
  for (const sub of activeSubs) {
    if (!sub.auto_group) continue;
    const tabName = (sub.auto_group_name || '').trim() || `✈️ ${sub.name}`;
    autoAirportRawNames.push(tabName);
    autoAirportGroups.push({
      id: `auto_sub_${sub.id}`,
      name: tabName,
      type: sub.auto_group_type || 'select',
      include_sources: [sub.id],
      filter_regex: '',
      exclude_regex: '',
      static_proxies: [],
      include_all_proxies: true,
      url: 'https://www.gstatic.com/generate_204',
      interval: 300,
      tolerance: 50,
      lazy: true,
      strategy: 'consistent-hashing',
      enabled: true,
      sort_order: 9000,
      created_at: sub.created_at,
    });
  }

  // Group name rewrite map when strip_group_emoji is enabled
  const groupNameMap = new Map<string, string>();
  const mapGroupName = (rawName: string): string => {
    if (!profile.strip_group_emoji || BUILTIN_TARGETS.has(rawName)) return rawName;
    return groupNameMap.get(rawName) || stripEmoji(rawName);
  };

  const allRawGroups = [...rawUserGroups, ...autoAirportGroups];
  for (const g of allRawGroups) {
    if (profile.strip_group_emoji) {
      groupNameMap.set(g.name, stripEmoji(g.name));
    } else {
      groupNameMap.set(g.name, g.name);
    }
  }

  const seenGroupName = new Set<string>();
  const candidateGroups: ProxyGroupRecord[] = [];
  let firstSelectAttached = false;

  for (const g of allRawGroups) {
    const finalName = mapGroupName(g.name);
    if (BUILTIN_TARGETS.has(finalName) || seenGroupName.has(finalName)) {
      if (!g.id.startsWith('auto_sub_')) {
        issues.push({ level: 'warning', message: `策略组「${finalName}」与内置策略或已有组重名，已跳过` });
      }
      continue;
    }
    seenGroupName.add(finalName);

    let mappedStatic = g.static_proxies.map((sp) => mapGroupName(sp));
    // Auto-attach per-airport tabs to the primary (first) select group if not already listed
    if (!firstSelectAttached && g.type === 'select' && !g.id.startsWith('auto_sub_')) {
      firstSelectAttached = true;
      if (autoAirportRawNames.length > 0) {
        const mappedAirportNames = autoAirportRawNames
          .map((n) => mapGroupName(n))
          .filter((n) => !mappedStatic.includes(n) && n !== finalName);
        if (mappedAirportNames.length > 0) {
          // Insert after leading auto/chain groups, or right at the start
          const insertIdx = Math.min(2, mappedStatic.length);
          mappedStatic = [
            ...mappedStatic.slice(0, insertIdx),
            ...mappedAirportNames,
            ...mappedStatic.slice(insertIdx),
          ];
        }
      }
    }

    candidateGroups.push({
      ...g,
      name: finalName,
      static_proxies: mappedStatic,
    });
  }

  // Deduplicate node display names (applying strip_node_emoji & avoiding collisions with group names)
  const usedNames = new Set<string>([...BUILTIN_TARGETS, ...seenGroupName]);
  const nodeNameMap = new Map<string, string>();
  const finalAllNodes: ResolvedNode[] = ordered.map((item) => {
    const rawDisplayName = item.proxy.name;
    let candidate = profile.strip_node_emoji ? stripEmoji(rawDisplayName) : rawDisplayName;
    if (usedNames.has(candidate)) {
      let n = 2;
      while (usedNames.has(`${candidate} (${n})`)) n++;
      candidate = `${candidate} (${n})`;
    }
    usedNames.add(candidate);
    if (!nodeNameMap.has(rawDisplayName)) nodeNameMap.set(rawDisplayName, candidate);
    if (!nodeNameMap.has(item.originalName)) nodeNameMap.set(item.originalName, candidate);

    const nextProxy: ProxyNode = { ...item.proxy, name: candidate };
    if (profile.force_udp === 'true') nextProxy.udp = true;
    else if (profile.force_udp === 'false') nextProxy.udp = false;

    return {
      ...item,
      proxy: nextProxy,
    };
  });

  // Second pass: rewrite dialer-proxy against both groupNameMap and nodeNameMap (covers emoji strip & dedupe rename)
  for (const item of finalAllNodes) {
    const rawDp = item.proxy['dialer-proxy'];
    if (typeof rawDp === 'string' && rawDp.trim()) {
      const trimmedDp = rawDp.trim();
      if (groupNameMap.has(trimmedDp)) {
        item.proxy['dialer-proxy'] = groupNameMap.get(trimmedDp)!;
      } else if (nodeNameMap.has(trimmedDp)) {
        item.proxy['dialer-proxy'] = nodeNameMap.get(trimmedDp)!;
      }
    }
  }

  let activeNodes = finalAllNodes.filter((n) => !n.excluded);

  // Profile-level node include / exclude regex (for lite/share profiles)
  const profileIncRaw = (profile.node_include_regex || '').trim();
  const profileExcRaw = (profile.node_exclude_regex || '').trim();
  if (profileIncRaw) {
    const incRe = safeRegex(profileIncRaw);
    if (incRe) {
      activeNodes = activeNodes.filter((n) => incRe.test(n.proxy.name) || incRe.test(n.originalName));
    } else {
      issues.push({ level: 'warning', message: '方案的节点包含正则无效或过长，已忽略' });
    }
  }
  if (profileExcRaw) {
    const excRe = safeRegex(profileExcRaw);
    if (excRe) {
      activeNodes = activeNodes.filter(
        (n) => !excRe.test(n.proxy.name) && !excRe.test(n.originalName),
      );
    } else {
      issues.push({ level: 'warning', message: '方案的节点排除正则无效或过长，已忽略' });
    }
  }

  if (profile.dedupe_nodes) {
    const seenEndpoint = new Set<string>();
    activeNodes = activeNodes.filter((n) => {
      const ep = computeNodeEndpointKey(n.proxy);
      if (seenEndpoint.has(ep)) return false;
      seenEndpoint.add(ep);
      return true;
    });
  }
  const activeProxyNameSet = new Set(activeNodes.map((n) => n.proxy.name));

  // Pass 1: match nodes for each group (excluding chain nodes whose dialer-proxy points to this group!)
  const groupMatchedNodes = new Map<string, string[]>();
  for (const grp of candidateGroups) {
    if (!grp.include_all_proxies) {
      groupMatchedNodes.set(grp.name, []);
      continue;
    }
    const sourceFilter = new Set(grp.include_sources);
    const incRe = safeRegex(grp.filter_regex);
    if (grp.filter_regex.trim() && !incRe) {
      issues.push({ level: 'warning', message: `策略组「${grp.name}」的筛选正则无效` });
    }
    const excRe = safeRegex(grp.exclude_regex);
    if (grp.exclude_regex.trim() && !excRe) {
      issues.push({ level: 'warning', message: `策略组「${grp.name}」的排除正则无效` });
    }

    const matched: string[] = [];
    for (const node of activeNodes) {
      if (sourceFilter.size > 0 && !sourceFilter.has(node.sourceId)) continue;
      if (node.proxy['dialer-proxy'] === grp.name) continue;
      if (incRe && !incRe.test(node.proxy.name) && !incRe.test(node.originalName)) continue;
      if (excRe && (excRe.test(node.proxy.name) || excRe.test(node.originalName))) continue;
      matched.push(node.proxy.name);
    }
    groupMatchedNodes.set(grp.name, matched);
  }

  // Pass 2: iteratively omit groups with 0 matched nodes and 0 valid static targets
  const omittedGroupNames = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    const activeGroupNameSet = new Set(
      candidateGroups.filter((g) => !omittedGroupNames.has(g.name)).map((g) => g.name),
    );
    for (const grp of candidateGroups) {
      if (omittedGroupNames.has(grp.name)) continue;
      const matched = groupMatchedNodes.get(grp.name) || [];
      const validStatic = grp.static_proxies.filter(
        (sp) =>
          sp !== grp.name &&
          !omittedGroupNames.has(sp) &&
          (BUILTIN_TARGETS.has(sp) || activeGroupNameSet.has(sp) || activeProxyNameSet.has(sp)),
      );
      if (matched.length === 0 && validStatic.length === 0) {
        omittedGroupNames.add(grp.name);
        changed = true;
      }
    }
  }

  const keptGroups = candidateGroups.filter((g) => !omittedGroupNames.has(g.name));
  const keptGroupNames = new Set(keptGroups.map((g) => g.name));

  // Pass 3: build Mihomo proxy-group objects
  const compiledGroups: {
    name: string;
    type: string;
    proxies: string[];
    [key: string]: unknown;
  }[] = [];

  for (const grp of keptGroups) {
    const matched = groupMatchedNodes.get(grp.name) || [];
    const combined: string[] = [];
    const seen = new Set<string>();

    for (const sp of grp.static_proxies) {
      if (omittedGroupNames.has(sp) || sp === grp.name) continue;
      if (!BUILTIN_TARGETS.has(sp) && !keptGroupNames.has(sp) && !activeProxyNameSet.has(sp)) {
        issues.push({
          level: 'warning',
          message: `策略组「${grp.name}」引用了不存在的目标「${sp}」，已忽略`,
        });
        continue;
      }
      if (!seen.has(sp)) {
        seen.add(sp);
        combined.push(sp);
      }
    }

    for (const name of matched) {
      if (!seen.has(name)) {
        seen.add(name);
        combined.push(name);
      }
    }

    if (combined.length === 0) {
      combined.push('DIRECT');
    }

    const obj: { name: string; type: string; proxies: string[]; [key: string]: unknown } = {
      name: grp.name,
      type: grp.type,
      proxies: combined,
    };

    if (grp.type === 'url-test' || grp.type === 'fallback' || grp.type === 'load-balance') {
      obj.url = grp.url || 'https://www.gstatic.com/generate_204';
      obj.interval = grp.interval || 300;
      obj.lazy = grp.lazy;
    }
    if (grp.type === 'url-test') {
      obj.tolerance = grp.tolerance || 50;
    }
    if (grp.type === 'load-balance') {
      obj.strategy = grp.strategy || 'consistent-hashing';
    }

    compiledGroups.push(obj);
  }

  // Validate dialer-proxy references on active nodes
  // Cloned chain nodes with invalid dialer-proxy are safely dropped instead of silently falling back to direct landing
  const clonedChainNames = new Set(
    activeNodes.filter((n) => n.stableKey.startsWith('chain:')).map((n) => n.proxy.name),
  );
  const droppedChainNames = new Set<string>();
  let sanitizedProxies: ProxyNode[] = [];

  for (const node of activeNodes) {
    const copy: ProxyNode = { ...node.proxy };
    const dp = copy['dialer-proxy'];
    if (typeof dp === 'string' && dp.trim()) {
      const invalid =
        dp === copy.name || (!activeProxyNameSet.has(dp) && !keptGroupNames.has(dp));
      if (invalid) {
        if (clonedChainNames.has(copy.name)) {
          issues.push({
            level: 'warning',
            message: `链式节点「${copy.name}」的前置代理 dialer-proxy「${dp}」无效或指向自身，已安全剔除该链式节点以避免静默裸连落地机`,
          });
          droppedChainNames.add(copy.name);
          continue;
        }
        issues.push({
          level: 'warning',
          message: `节点「${copy.name}」的前置代理 dialer-proxy「${dp}」无效或指向自身，已自动移除该字段以保证配置可加载`,
        });
        delete copy['dialer-proxy'];
      }
    }
    sanitizedProxies.push(copy);
  }

  // Pass 4: unified DFS cycle detection across groups AND proxy dialer-proxy references
  const cycleDroppedChains = breakAllReferenceCycles(
    compiledGroups,
    sanitizedProxies,
    clonedChainNames,
    issues,
  );
  for (const name of cycleDroppedChains) droppedChainNames.add(name);

  if (droppedChainNames.size > 0) {
    sanitizedProxies = sanitizedProxies.filter((p) => !droppedChainNames.has(p.name));
    activeNodes = activeNodes.filter((n) => !droppedChainNames.has(n.proxy.name));
    for (const name of droppedChainNames) activeProxyNameSet.delete(name);
    for (const grp of compiledGroups) {
      const remaining = grp.proxies.filter((member) => !droppedChainNames.has(member));
      grp.proxies = remaining.length > 0 ? remaining : ['DIRECT'];
    }
  }

  // 7. Build inline rules: custom top rules -> enabled rulesets -> MATCH
  const validTargets = new Set<string>([
    ...BUILTIN_TARGETS,
    ...keptGroupNames,
    ...activeProxyNameSet,
  ]);
  const mappedFinalTarget = mapGroupName(profile.final_target);
  const fallbackTarget = validTargets.has(mappedFinalTarget)
    ? mappedFinalTarget
    : keptGroups[0]?.name || 'DIRECT';

  if (profile.final_target && !validTargets.has(mappedFinalTarget)) {
    issues.push({
      level: 'warning',
      message: `兜底策略「${mappedFinalTarget}」不存在，已自动回退为「${fallbackTarget}」`,
    });
  }

  const finalRules: string[] = [];
  const seenRuleKey = new Set<string>();

  const CASE_SENSITIVE_RULE_TYPES = new Set([
    'DOMAIN-REGEX',
    'PROCESS-NAME-REGEX',
    'PROCESS-PATH-REGEX',
    'PROCESS-PATH',
  ]);

  const pushRule = (ruleType: string, payload: string, rawTarget: string, noResolve: boolean) => {
    const typeUpper = ruleType.toUpperCase();
    const mappedTarget = mapGroupName(rawTarget);
    const resolvedTarget = validTargets.has(mappedTarget) ? mappedTarget : fallbackTarget;
    const effectiveNoResolve = (noResolve || profile.force_no_resolve) && isIpRuleType(typeUpper);
    const dedupePayload = CASE_SENSITIVE_RULE_TYPES.has(typeUpper)
      ? payload
      : payload.toLowerCase();
    const dedupeKey = `${typeUpper},${dedupePayload}`;
    if (seenRuleKey.has(dedupeKey)) return;
    seenRuleKey.add(dedupeKey);

    if (effectiveNoResolve) {
      finalRules.push(`${typeUpper},${payload},${resolvedTarget},no-resolve`);
    } else {
      finalRules.push(`${typeUpper},${payload},${resolvedTarget}`);
    }
  };

  // Build unified interleaved rule stream sorted by flow_order ASC
  const activeRulesets = data.rulesets.filter(
    (rs) => rs.enabled && matchesSelection(profile.ruleset_ids, rs.id),
  );
  const excludedCrIds = new Set(profile.excluded_custom_rule_ids || []);
  const activeCustomRules =
    profile.include_custom_rules === false
      ? []
      : data.customRules.filter(
          (cr) =>
            cr.enabled &&
            cr.rule_type.toUpperCase() !== 'MATCH' &&
            !excludedCrIds.has(cr.id),
        );

  type FlowEntry =
    | { kind: 'cr'; order: number; subOrder: number; cr: CustomRuleRecord }
    | { kind: 'rs'; order: number; subOrder: number; rs: RulesetRecord };

  const flow: FlowEntry[] = [
    ...activeCustomRules.map((cr) => ({
      kind: 'cr' as const,
      order: cr.flow_order,
      subOrder: cr.sort_order,
      cr,
    })),
    ...activeRulesets.map((rs) => ({
      kind: 'rs' as const,
      order: rs.flow_order,
      subOrder: rs.sort_order,
      rs,
    })),
  ].sort((a, b) => a.order - b.order || a.subOrder - b.subOrder);

  for (const item of flow) {
    if (item.kind === 'cr') {
      const { cr } = item;
      pushRule(cr.rule_type, cr.payload, cr.target, cr.no_resolve);
    } else {
      const { rs } = item;
      if (rs.cached_rules.length === 0) {
        issues.push({
          level: 'warning',
          message: `规则集「${rs.name}」尚未拉取缓存，当前跳过（请在规则集页点击同步）`,
        });
        continue;
      }
      const mappedRsTarget = mapGroupName(rs.target);
      if (!validTargets.has(mappedRsTarget)) {
        issues.push({
          level: 'warning',
          message: `规则集「${rs.name}」指向的目标「${mappedRsTarget}」不存在，已回退为「${fallbackTarget}」`,
        });
      }
      for (const entry of rs.cached_rules) {
        const comma = entry.indexOf(',');
        if (comma < 0) continue;
        const rType = entry.slice(0, comma);
        const rPayload = entry.slice(comma + 1);
        pushRule(rType, rPayload, rs.target, rs.no_resolve);
      }
    }
  }

  finalRules.push(`MATCH,${fallbackTarget}`);

  // 8. Parse base YAML template (supports full replace or field-level recursive merge)
  const customYamlText = (profile.custom_base_yaml || '').trim();
  let baseObj: Record<string, unknown> = {};
  if (profile.base_yaml_mode === 'merge' && customYamlText) {
    try {
      const baseLoaded = yaml.load(data.defaultBaseYaml);
      if (isPlainObject(baseLoaded)) {
        baseObj = { ...baseLoaded };
      } else {
        issues.push({ level: 'error', message: '全局基础 YAML 模板根节点必须是键值对对象' });
      }
    } catch (err) {
      issues.push({
        level: 'error',
        message: `全局基础 YAML 模板语法错误: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
    try {
      const overrideLoaded = yaml.load(customYamlText);
      if (isPlainObject(overrideLoaded)) {
        baseObj = deepMergeYaml(baseObj, overrideLoaded);
      } else {
        issues.push({ level: 'error', message: '方案覆盖 YAML 根节点必须是键值对对象' });
      }
    } catch (err) {
      issues.push({
        level: 'error',
        message: `方案覆盖 YAML 语法错误: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  } else {
    const baseYamlText = customYamlText || data.defaultBaseYaml;
    try {
      const loaded = yaml.load(baseYamlText);
      if (isPlainObject(loaded)) {
        baseObj = { ...loaded };
      } else {
        issues.push({ level: 'error', message: '基础 YAML 模板根节点必须是键值对对象' });
      }
    } catch (err) {
      issues.push({
        level: 'error',
        message: `基础 YAML 模板语法错误: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  delete baseObj['rule-providers'];
  baseObj.proxies = sanitizedProxies;
  baseObj['proxy-groups'] = compiledGroups;
  baseObj.rules = finalRules;

  const yamlStr = options.skipSerialize
    ? ''
    : yaml.dump(baseObj, {
        lineWidth: -1,
        noRefs: true,
        quotingType: '"',
        forceQuotes: false,
      });

  // 9. Aggregate Subscription-Userinfo across active subscriptions
  let userinfo: SubscriptionUserinfo | null = null;
  if (profile.aggregate_userinfo) {
    let upload = 0;
    let download = 0;
    let total = 0;
    let earliestExpire: number | undefined;
    let hasAny = false;

    for (const sub of activeSubs) {
      const ui = sub.userinfo;
      if (!ui || typeof ui !== 'object') continue;
      if (ui.total !== undefined || ui.upload !== undefined || ui.download !== undefined) {
        hasAny = true;
        upload = Math.min(Number.MAX_SAFE_INTEGER, upload + (Number.isFinite(ui.upload) ? ui.upload! : 0));
        download = Math.min(
          Number.MAX_SAFE_INTEGER,
          download + (Number.isFinite(ui.download) ? ui.download! : 0),
        );
        total = Math.min(Number.MAX_SAFE_INTEGER, total + (Number.isFinite(ui.total) ? ui.total! : 0));
      }
      if (ui.expire && Number.isFinite(ui.expire) && ui.expire > 0) {
        hasAny = true;
        const expSec = Math.floor(normalizeExpireMs(ui.expire) / 1000);
        if (earliestExpire === undefined || expSec < earliestExpire) {
          earliestExpire = expSec;
        }
      }
    }
    if (hasAny) {
      userinfo = { upload, download, total, expire: earliestExpire };
    }
  }

  // 10. Base64 pure node export
  const base64 = options.skipSerialize
    ? ''
    : Buffer.from(
        activeNodes
          .filter((n) => !n.isChain)
          .map((n) => proxyToUri(n.proxy))
          .filter((u): u is string => Boolean(u))
          .join('\n'),
        'utf8',
      ).toString('base64');

  if (activeNodes.length === 0) {
    issues.push({
      level: 'warning',
      message: '当前方案没有可用节点（请先添加并同步机场订阅或自建节点）',
    });
  }

  return {
    yaml: yamlStr,
    base64,
    nodes: finalAllNodes,
    activeNodes,
    groupNames: keptGroups.map((g) => g.name),
    compiledGroups,
    finalRules,
    ruleCount: finalRules.length,
    userinfo,
    nextExpireAt,
    issues,
  };
}
