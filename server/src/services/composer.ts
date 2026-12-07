import yaml from 'js-yaml';
import { DEFAULT_BASE_TEMPLATE_YAML } from '../db/defaults.js';
import {
  getSetting,
  listChainProxies,
  listCustomNodes,
  listCustomRules,
  listProxyGroups,
  listRulesets,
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

function getRegionRank(name: string): number {
  for (const r of REGION_RULES) {
    if (r.regex.test(name)) return r.rank;
  }
  return 999;
}

function safeRegex(pattern: string, flags = 'i'): RegExp | null {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > 256) return null;
  // Reject obvious catastrophic nested quantifiers (basic ReDoS guard)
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
    if (sub.prefix) {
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

export function loadComposeContextData(): ComposeContextData {
  return {
    subscriptions: listSubscriptions(),
    customNodes: listCustomNodes(),
    chains: listChainProxies(),
    rulesets: listRulesets(),
    customRules: listCustomRules(),
    proxyGroups: listProxyGroups(),
    defaultBaseYaml: getSetting('base_template_yaml', DEFAULT_BASE_TEMPLATE_YAML),
  };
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

/**
 * Unified DFS cycle detection across BOTH proxy-groups (group -> group/proxy)
 * and proxy dialer-proxy links (proxy -> group/proxy).
 * Breaks group back-edges and strips cyclic dialer-proxy fields so Mihomo never loops.
 */
function breakAllReferenceCycles(
  groups: { name: string; proxies: string[] }[],
  proxies: ProxyNode[],
  issues: ValidationIssue[],
): void {
  const groupMap = new Map<string, { name: string; proxies: string[] }>();
  for (const g of groups) groupMap.set(g.name, g);

  const proxyMap = new Map<string, ProxyNode>();
  for (const p of proxies) proxyMap.set(p.name, p);

  const state = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done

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
          issues.push({
            level: 'warning',
            message: `检测到链式代理循环引用：${[...stack, dp].join(' -> ')}，已自动移除节点「${nodeName}」的 dialer-proxy`,
          });
          delete proxy['dialer-proxy'];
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
}

export function composeProfile(
  profile: ProfileRecord,
  data: ComposeContextData = loadComposeContextData(),
): ComposedResult {
  const issues: ValidationIssue[] = [];

  // 1. Select enabled subscriptions for this profile
  const selectedSubIds = new Set(profile.source_ids);
  const activeSubs = data.subscriptions.filter(
    (s) => s.enabled && (selectedSubIds.size === 0 || selectedSubIds.has(s.id)),
  );

  const landingLookup = new Map<string, ProxyNode>();
  const collected: ResolvedNode[] = [];
  const pinnedSet = new Set(profile.pinned_keys);
  const excludedSet = new Set(profile.excluded_keys);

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
        pinned: pinnedSet.has(stableKey),
        excluded: excludedSet.has(stableKey),
        isChain: Boolean(cn.dialer_proxy),
      });
    }
  }

  // 3. Collect airport subscription nodes
  for (const sub of activeSubs) {
    const processed = processSubscriptionNodes(sub);
    issues.push(...processed.issues);
    const seenSubKeys = new Map<string, number>();

    for (const item of processed.nodes) {
      const baseKey = `sub:${sub.id}:${item.originalName}`;
      const dupIdx = seenSubKeys.get(baseKey) || 0;
      seenSubKeys.set(baseKey, dupIdx + 1);
      const stableKey = dupIdx === 0 ? baseKey : `${baseKey}#${dupIdx + 1}`;

      landingLookup.set(stableKey, item.proxy);
      collected.push({
        stableKey,
        sourceId: sub.id,
        sourceName: sub.name,
        originalName: item.originalName,
        proxy: item.proxy,
        pinned: pinnedSet.has(stableKey),
        excluded: excludedSet.has(stableKey),
        isChain: false,
      });
    }
  }

  // 4. Generate cloned chain proxy nodes (dialer-proxy)
  if (profile.include_chains) {
    for (const chain of data.chains) {
      if (!chain.enabled) continue;
      const baseProxy = landingLookup.get(chain.landing_key);
      if (!baseProxy) {
        issues.push({
          level: 'warning',
          message: `链式代理「${chain.name}」的落地节点 (${chain.landing_key}) 未找到或未启用，已跳过`,
        });
        continue;
      }

      const stableKey = `chain:${chain.id}`;
      const cloned: ProxyNode = {
        ...baseProxy,
        ...chain.override_json,
        name: chain.name,
        'dialer-proxy': chain.dialer_proxy,
      };
      landingLookup.set(stableKey, cloned);
      collected.push({
        stableKey,
        sourceId: 'chains',
        sourceName: '链式代理',
        originalName: chain.name,
        proxy: cloned,
        pinned: pinnedSet.has(stableKey),
        excluded: excludedSet.has(stableKey),
        isChain: true,
      });
    }
  }

  // 5. Three-tier stable sorting
  const sourceRank = new Map<string, number>();
  profile.source_order.forEach((srcId, idx) => sourceRank.set(srcId, idx));

  const tier12Sorted = [...collected].sort((a, b) =>
    compareNodesTier12(a, b, sourceRank, profile.auto_sort_mode),
  );

  let ordered: ResolvedNode[];
  if (profile.node_order.length > 0) {
    const manualRank = new Map<string, number>();
    profile.node_order.forEach((k, idx) => manualRank.set(k, idx));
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

    // Insert each source's newcomers right after the last known node of that source,
    // or append remaining newcomers in Tier 1/2 order.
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

    // Any newcomers from brand-new sources not yet in known
    for (const n of tier12Sorted) {
      if (!manualRank.has(n.stableKey) && !insertedSources.has(n.sourceId)) {
        ordered.push(n);
      }
    }
  } else {
    ordered = tier12Sorted;
  }

  if (pinnedSet.size > 0) {
    const pinned = ordered.filter((n) => n.pinned);
    const rest = ordered.filter((n) => !n.pinned);
    ordered = [...pinned, ...rest];
  }

  // Pre-collect active candidate group names so proxies never collide with group names in Mihomo
  const selectedGroupIds = new Set(profile.group_ids);
  const seenGroupName = new Set<string>();
  const candidateGroups: ProxyGroupRecord[] = [];
  for (const g of data.proxyGroups) {
    if (!g.enabled) continue;
    if (selectedGroupIds.size > 0 && !selectedGroupIds.has(g.id)) continue;
    if (BUILTIN_TARGETS.has(g.name) || seenGroupName.has(g.name)) {
      issues.push({ level: 'warning', message: `策略组「${g.name}」与内置策略或已有组重名，已跳过` });
      continue;
    }
    seenGroupName.add(g.name);
    candidateGroups.push(g);
  }

  // Deduplicate display names (avoiding collisions with builtin targets & proxy-group names)
  const usedNames = new Set<string>([...BUILTIN_TARGETS, ...seenGroupName]);
  const finalAllNodes: ResolvedNode[] = ordered.map((item) => {
    let candidate = item.proxy.name;
    if (usedNames.has(candidate)) {
      let n = 2;
      while (usedNames.has(`${candidate} (${n})`)) n++;
      candidate = `${candidate} (${n})`;
    }
    usedNames.add(candidate);
    return {
      ...item,
      proxy: { ...item.proxy, name: candidate },
    };
  });

  const activeNodes = finalAllNodes.filter((n) => !n.excluded);
  const activeProxyNameSet = new Set(activeNodes.map((n) => n.proxy.name));

  // 6. Compose proxy-groups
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
      // Prevent dialer-proxy self-loop: a chain node routed via group X must not belong to group X
      if (node.proxy['dialer-proxy'] === grp.name) continue;
      if (incRe && !incRe.test(node.proxy.name)) continue;
      if (excRe && excRe.test(node.proxy.name)) continue;
      matched.push(node.proxy.name);
    }
    groupMatchedNodes.set(grp.name, matched);
  }

  // Pass 2: iteratively omit groups that end up with 0 matched nodes and 0 valid static targets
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

  // Validate dialer-proxy references on active nodes; strip broken dialer-proxy so Mihomo loads cleanly
  const sanitizedProxies: ProxyNode[] = activeNodes.map((node) => {
    const copy: ProxyNode = { ...node.proxy };
    const dp = copy['dialer-proxy'];
    if (typeof dp === 'string' && dp.trim()) {
      const invalid =
        dp === copy.name || (!activeProxyNameSet.has(dp) && !keptGroupNames.has(dp));
      if (invalid) {
        issues.push({
          level: 'warning',
          message: `节点「${copy.name}」的前置代理 dialer-proxy「${dp}」无效或指向自身，已自动移除该字段以保证配置可加载`,
        });
        delete copy['dialer-proxy'];
      }
    }
    return copy;
  });

  // Pass 4: break any cycles across groups AND proxy dialer-proxy references
  breakAllReferenceCycles(compiledGroups, sanitizedProxies, issues);

  // 7. Build inline rules: custom top rules -> enabled rulesets -> MATCH
  const validTargets = new Set<string>([
    ...BUILTIN_TARGETS,
    ...keptGroupNames,
    ...activeProxyNameSet,
  ]);
  const fallbackTarget = validTargets.has(profile.final_target)
    ? profile.final_target
    : keptGroups[0]?.name || 'DIRECT';

  if (profile.final_target && !validTargets.has(profile.final_target)) {
    issues.push({
      level: 'warning',
      message: `兜底策略「${profile.final_target}」不存在，已自动回退为「${fallbackTarget}」`,
    });
  }

  const finalRules: string[] = [];
  const seenRuleKey = new Set<string>();

  const pushRule = (ruleType: string, payload: string, target: string, noResolve: boolean) => {
    const typeUpper = ruleType.toUpperCase();
    const resolvedTarget = validTargets.has(target) ? target : fallbackTarget;
    const effectiveNoResolve = noResolve && isIpRuleType(typeUpper);
    const dedupeKey = `${typeUpper},${payload}`;
    if (seenRuleKey.has(dedupeKey)) return;
    seenRuleKey.add(dedupeKey);

    if (effectiveNoResolve) {
      finalRules.push(`${typeUpper},${payload},${resolvedTarget},no-resolve`);
    } else {
      finalRules.push(`${typeUpper},${payload},${resolvedTarget}`);
    }
  };

  for (const cr of data.customRules) {
    if (!cr.enabled) continue;
    if (cr.rule_type.toUpperCase() === 'MATCH') continue;
    pushRule(cr.rule_type, cr.payload, cr.target, cr.no_resolve);
  }

  const selectedRulesetIds = new Set(profile.ruleset_ids);
  const activeRulesets = data.rulesets.filter(
    (rs) => rs.enabled && (selectedRulesetIds.size === 0 || selectedRulesetIds.has(rs.id)),
  );

  for (const rs of activeRulesets) {
    if (rs.cached_rules.length === 0) {
      issues.push({
        level: 'warning',
        message: `规则集「${rs.name}」尚未拉取缓存，当前跳过（请在规则集页点击同步）`,
      });
      continue;
    }
    if (!validTargets.has(rs.target)) {
      issues.push({
        level: 'warning',
        message: `规则集「${rs.name}」指向的目标「${rs.target}」不存在，已回退为「${fallbackTarget}」`,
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

  finalRules.push(`MATCH,${fallbackTarget}`);

  // 8. Parse base YAML template and merge proxies / proxy-groups / rules
  const baseYamlText = (profile.custom_base_yaml || '').trim() || data.defaultBaseYaml;
  let baseObj: Record<string, unknown> = {};
  try {
    const loaded = yaml.load(baseYamlText);
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      baseObj = { ...(loaded as Record<string, unknown>) };
    } else {
      issues.push({ level: 'error', message: '基础 YAML 模板根节点必须是键值对对象' });
    }
  } catch (err) {
    issues.push({
      level: 'error',
      message: `基础 YAML 模板语法错误: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  // Strip remote rule-providers since all rules are inlined
  delete baseObj['rule-providers'];
  baseObj.proxies = sanitizedProxies;
  baseObj['proxy-groups'] = compiledGroups;
  baseObj.rules = finalRules;

  const yamlStr = yaml.dump(baseObj, {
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
      if (ui.total !== undefined || ui.upload !== undefined || ui.download !== undefined) {
        hasAny = true;
        upload += ui.upload || 0;
        download += ui.download || 0;
        total += ui.total || 0;
      }
      if (ui.expire && ui.expire > 0) {
        hasAny = true;
        if (earliestExpire === undefined || ui.expire < earliestExpire) {
          earliestExpire = ui.expire;
        }
      }
    }
    if (hasAny) {
      userinfo = { upload, download, total, expire: earliestExpire };
    }
  }

  // 10. Base64 pure node export (excludes chain nodes since standard URI format cannot express dialer-proxy)
  const uris = activeNodes
    .filter((n) => !n.isChain)
    .map((n) => proxyToUri(n.proxy))
    .filter((u): u is string => Boolean(u));
  const base64 = Buffer.from(uris.join('\n'), 'utf8').toString('base64');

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
    ruleCount: finalRules.length,
    userinfo,
    issues,
  };
}
