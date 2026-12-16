import net from 'node:net';
import type {
  ProfileRecord,
  RulePipelineStage,
  RuleSimulationResult,
  RuleSimulationStep,
} from '../types.js';
import {
  BUILTIN_TARGETS,
  composeProfile,
  loadComposeContextData,
  matchesSelection,
  stripEmoji,
  type ComposeContextData,
} from './composer.js';

function ipv4ToBigInt(ip: string): bigint | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return (
    (BigInt(parts[0]) << 24n) |
    (BigInt(parts[1]) << 16n) |
    (BigInt(parts[2]) << 8n) |
    BigInt(parts[3])
  );
}

function ipv6ToBigInt(ip: string): bigint | null {
  const cleaned = ip.toLowerCase().split('%')[0];
  let normalized = cleaned;
  const lastColon = cleaned.lastIndexOf(':');
  if (lastColon >= 0 && cleaned.slice(lastColon + 1).includes('.')) {
    const v4 = cleaned.slice(lastColon + 1);
    if (!net.isIPv4(v4)) return null;
    const octets = v4.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${cleaned.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const sides = normalized.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':').filter(Boolean) : [];
  const right = sides[1] ? sides[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (sides.length === 1 && missing !== 0)) return null;
  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;

  let res = 0n;
  for (const h of full) {
    const num = Number.parseInt(h, 16);
    if (Number.isNaN(num) || num < 0 || num > 0xffff) return null;
    res = (res << 16n) | BigInt(num);
  }
  return res;
}

function matchCidr(ip: string, cidr: string, version: 4 | 6): boolean {
  const slash = cidr.indexOf('/');
  const netIp = slash >= 0 ? cidr.slice(0, slash) : cidr;
  const prefix = slash >= 0 ? Number(cidr.slice(slash + 1)) : version === 4 ? 32 : 128;
  const maxBits = version === 4 ? 32 : 128;
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxBits) return false;

  const targetVal = version === 4 ? ipv4ToBigInt(ip) : ipv6ToBigInt(ip);
  const netVal = version === 4 ? ipv4ToBigInt(netIp) : ipv6ToBigInt(netIp);
  if (targetVal === null || netVal === null) return false;
  if (prefix === 0) return true;

  const shift = BigInt(maxBits - prefix);
  return (targetVal >> shift) === (netVal >> shift);
}

const DYNAMIC_CONTEXT_RULE_TYPES = new Set([
  'GEOIP',
  'GEOSITE',
  'IP-ASN',
  'DST-PORT',
  'SRC-PORT',
  'IN-PORT',
  'SRC-IP-CIDR',
  'NETWORK',
  'UID',
  'DSCP',
  'AND',
  'OR',
  'NOT',
]);

function matchesRule(
  ruleType: string,
  payload: string,
  query: string,
  queryType: 'domain' | 'ipv4' | 'ipv6' | 'process',
): boolean {
  const t = ruleType.toUpperCase();
  const qLower = query.toLowerCase();
  const pLower = payload.toLowerCase();

  if (queryType === 'domain') {
    if (t === 'DOMAIN') return qLower === pLower;
    if (t === 'DOMAIN-SUFFIX') return qLower === pLower || qLower.endsWith(`.${pLower}`);
    if (t === 'DOMAIN-KEYWORD') return qLower.includes(pLower);
    if (t === 'DOMAIN-REGEX') {
      try {
        return new RegExp(payload, 'i').test(query);
      } catch {
        return false;
      }
    }
    return false;
  }

  if (queryType === 'ipv4') {
    if (t === 'IP-CIDR') return matchCidr(query, payload, 4);
    return false;
  }

  if (queryType === 'ipv6') {
    if (t === 'IP-CIDR6') return matchCidr(query, payload, 6);
    return false;
  }

  if (queryType === 'process') {
    if (t === 'PROCESS-NAME') return qLower === pLower;
    if (t === 'PROCESS-NAME-REGEX') {
      try {
        return new RegExp(payload, 'i').test(query);
      } catch {
        return false;
      }
    }
    return false;
  }

  return false;
}

interface StageRuleEntry {
  ruleType: string;
  payload: string;
  target: string;
  formatted: string;
}

interface InternalStage {
  id: string;
  kind: 'custom_rules' | 'ruleset' | 'match';
  name: string;
  target: string;
  itemKeys: string[];
  rules: StageRuleEntry[];
}

function buildStages(
  profile: ProfileRecord,
  data: ComposeContextData,
): {
  stages: InternalStage[];
  composed: ReturnType<typeof composeProfile>;
} {
  const composed = composeProfile(profile, data);
  const validTargets = new Set<string>([
    ...BUILTIN_TARGETS,
    ...composed.groupNames,
    ...composed.activeNodes.map((n) => n.proxy.name),
  ]);

  const mapTarget = (raw: string): string => {
    const mapped =
      profile.strip_group_emoji && !BUILTIN_TARGETS.has(raw) ? stripEmoji(raw) : raw;
    if (validTargets.has(mapped)) return mapped;
    const mappedFallback =
      profile.strip_group_emoji && !BUILTIN_TARGETS.has(profile.final_target)
        ? stripEmoji(profile.final_target)
        : profile.final_target;
    return validTargets.has(mappedFallback) ? mappedFallback : composed.groupNames[0] || 'DIRECT';
  };

  const stages: InternalStage[] = [];

  // Unified interleaved stream matching composer.ts flow_order ASC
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
    | { kind: 'cr'; order: number; subOrder: number; cr: (typeof activeCustomRules)[number] }
    | { kind: 'rs'; order: number; subOrder: number; rs: (typeof activeRulesets)[number] };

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

  let customBlockIndex = 0;
  let pendingCustom: (typeof activeCustomRules)[number][] = [];

  const flushPendingCustom = () => {
    if (pendingCustom.length === 0) return;
    customBlockIndex++;
    const uniqueTargets = Array.from(new Set(pendingCustom.map((cr) => mapTarget(cr.target))));
    const firstComment = pendingCustom.find((cr) => cr.comment)?.comment || '';
    const blockName =
      customBlockIndex === 1 && flow[0]?.kind === 'cr' && pendingCustom.every((c) => c.position !== 'bottom')
        ? firstComment
          ? `自定义规则 #1 · ${firstComment}`
          : '置顶自定义规则'
        : firstComment
          ? `自定义规则 #${customBlockIndex} · ${firstComment}`
          : `自定义规则段 #${customBlockIndex}`;

    stages.push({
      id: `stage_custom_${customBlockIndex}`,
      kind: 'custom_rules',
      name: blockName,
      target: uniqueTargets.length === 1 ? uniqueTargets[0] : `混合 (${uniqueTargets.length} 个目标)`,
      itemKeys: pendingCustom.map((cr) => `cr:${cr.id}`),
      rules: pendingCustom.map((cr) => {
        const target = mapTarget(cr.target);
        const formatted = `${cr.rule_type.toUpperCase()},${cr.payload},${target}${cr.no_resolve ? ',no-resolve' : ''}`;
        return {
          ruleType: cr.rule_type.toUpperCase(),
          payload: cr.payload,
          target,
          formatted,
        };
      }),
    });
    pendingCustom = [];
  };

  for (const item of flow) {
    if (item.kind === 'cr') {
      pendingCustom.push(item.cr);
    } else {
      flushPendingCustom();
      const { rs } = item;
      const target = mapTarget(rs.target);
      const rules: StageRuleEntry[] = [];
      for (const entry of rs.cached_rules) {
        const comma = entry.indexOf(',');
        if (comma < 0) continue;
        const rType = entry.slice(0, comma).toUpperCase();
        const rPayload = entry.slice(comma + 1);
        rules.push({
          ruleType: rType,
          payload: rPayload,
          target,
          formatted: `${rType},${rPayload},${target}`,
        });
      }
      stages.push({
        id: rs.id,
        kind: 'ruleset',
        name: rs.name,
        target,
        itemKeys: [`rs:${rs.id}`],
        rules,
      });
    }
  }
  flushPendingCustom();

  // Final stage: MATCH fallback
  const finalTarget = mapTarget(profile.final_target);
  stages.push({
    id: 'stage_match',
    kind: 'match',
    name: '兜底规则 (MATCH)',
    target: finalTarget,
    itemKeys: [],
    rules: [
      {
        ruleType: 'MATCH',
        payload: '*',
        target: finalTarget,
        formatted: `MATCH,${finalTarget}`,
      },
    ],
  });

  return { stages, composed };
}

export function analyzeRulePipeline(
  profile: ProfileRecord,
  data: ComposeContextData = loadComposeContextData({ rulesetIds: profile.ruleset_ids }),
): {
  stages: RulePipelineStage[];
  totalEffectiveRules: number;
  totalShadowedRules: number;
} {
  const { stages } = buildStages(profile, data);
  const seenOwner = new Map<string, string>(); // dedupeKey -> earlier stage name
  const out: RulePipelineStage[] = [];
  let totalEffectiveRules = 0;
  let totalShadowedRules = 0;

  for (const stage of stages) {
    let effective = 0;
    let shadowedCount = 0;
    const shadowedSamples: { rule: string; overriddenBy: string }[] = [];
    const sampleRules: string[] = [];

    for (const r of stage.rules) {
      if (stage.kind === 'match') {
        effective++;
        sampleRules.push(r.formatted);
        continue;
      }
      const key = `${r.ruleType},${r.payload.toLowerCase()}`;
      const earlierOwner = seenOwner.get(key);
      if (earlierOwner) {
        shadowedCount++;
        if (shadowedSamples.length < 15) {
          shadowedSamples.push({ rule: r.formatted, overriddenBy: earlierOwner });
        }
      } else {
        seenOwner.set(key, stage.name);
        effective++;
        if (sampleRules.length < 5) {
          sampleRules.push(r.formatted);
        }
      }
    }

    totalEffectiveRules += effective;
    totalShadowedRules += shadowedCount;
    out.push({
      id: stage.id,
      kind: stage.kind,
      name: stage.name,
      target: stage.target,
      itemKeys: stage.itemKeys,
      totalRules: stage.rules.length,
      effectiveRules: effective,
      shadowedCount,
      shadowedSamples,
      sampleRules,
    });
  }

  return { stages: out, totalEffectiveRules, totalShadowedRules };
}

function detectQueryType(raw: string, explicit?: string): 'domain' | 'ipv4' | 'ipv6' | 'process' {
  if (explicit === 'domain' || explicit === 'ipv4' || explicit === 'ipv6' || explicit === 'process') {
    return explicit;
  }
  const clean = raw.trim().replace(/^\[|\]$/g, '');
  const ver = net.isIP(clean);
  if (ver === 4) return 'ipv4';
  if (ver === 6) return 'ipv6';
  if (/\.(exe|app|bin|dll|so|dylib|com\.exe)$/i.test(clean)) return 'process';
  if (clean.includes('.')) return 'domain';
  return 'process';
}

function resolveRouteChain(
  startTarget: string,
  composed: ReturnType<typeof composeProfile>,
): string[] {
  const chain: string[] = [startTarget];
  const groupMap = new Map(composed.compiledGroups.map((g) => [g.name, g]));
  const proxyMap = new Map(composed.activeNodes.map((n) => [n.proxy.name, n.proxy]));
  const visited = new Set<string>([startTarget]);

  let current = startTarget;
  for (let depth = 0; depth < 6; depth++) {
    const grp = groupMap.get(current);
    if (grp && grp.proxies.length > 0) {
      const next = grp.proxies[0];
      const suffix =
        grp.type === 'url-test'
          ? `${next} (测速候选 ${grp.proxies.length} 项)`
          : grp.proxies.length > 1
            ? `${next} (默认首项，共 ${grp.proxies.length} 项)`
            : next;
      chain.push(suffix);
      if (visited.has(next)) break;
      visited.add(next);
      current = next;
      continue;
    }

    const proxy = proxyMap.get(current);
    if (proxy && typeof proxy['dialer-proxy'] === 'string' && proxy['dialer-proxy'].trim()) {
      const dp = proxy['dialer-proxy'].trim();
      chain.push(`前置中转: ${dp}`);
      if (visited.has(dp)) break;
      visited.add(dp);
      current = dp;
      continue;
    }
    break;
  }

  return chain;
}

export function simulateRuleMatch(
  profile: ProfileRecord,
  rawQuery: string,
  explicitType?: string,
  data: ComposeContextData = loadComposeContextData({ rulesetIds: profile.ruleset_ids }),
): RuleSimulationResult {
  // Normalize URL input if user pastes https://api.openai.com/v1/...
  let query = rawQuery.trim();
  if (/^https?:\/\//i.test(query)) {
    try {
      query = new URL(query).hostname;
    } catch {
      // keep raw
    }
  }
  query = query.replace(/^\[|\]$/g, '');

  const queryType = detectQueryType(query, explicitType);
  const { stages, composed } = buildStages(profile, data);
  const steps: RuleSimulationStep[] = [];

  let matched = false;
  let matchedStageName = '';
  let matchedRule = '';
  let target = '';
  let skippedDynamicCount = 0;

  for (const stage of stages) {
    if (matched) {
      steps.push({
        stageId: stage.id,
        stageName: stage.name,
        kind: stage.kind,
        status: 'not_reached',
        checkedCount: 0,
      });
      continue;
    }

    if (stage.kind === 'match') {
      const mr = stage.rules[0];
      matched = true;
      matchedStageName = stage.name;
      matchedRule = mr.formatted;
      target = mr.target;
      steps.push({
        stageId: stage.id,
        stageName: stage.name,
        kind: stage.kind,
        status: 'matched',
        checkedCount: 1,
        matchedRule: mr.formatted,
        target: mr.target,
      });
      continue;
    }

    let checked = 0;
    let hit: StageRuleEntry | null = null;
    for (const r of stage.rules) {
      checked++;
      if (DYNAMIC_CONTEXT_RULE_TYPES.has(r.ruleType)) {
        skippedDynamicCount++;
        continue;
      }
      if (matchesRule(r.ruleType, r.payload, query, queryType)) {
        hit = r;
        break;
      }
    }

    if (hit) {
      matched = true;
      matchedStageName = stage.name;
      matchedRule = hit.formatted;
      target = hit.target;
      steps.push({
        stageId: stage.id,
        stageName: stage.name,
        kind: stage.kind,
        status: 'matched',
        checkedCount: checked,
        matchedRule: hit.formatted,
        target: hit.target,
      });
    } else {
      steps.push({
        stageId: stage.id,
        stageName: stage.name,
        kind: stage.kind,
        status: 'skipped',
        checkedCount: checked,
      });
    }
  }

  return {
    query,
    queryType,
    matched,
    matchedStageName,
    matchedRule,
    target,
    routeChain: target ? resolveRouteChain(target, composed) : [],
    skippedDynamicCount,
    steps,
  };
}
