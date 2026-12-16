import net from 'node:net';
import { isIpRuleType } from '../parsers/ruleset.js';
import type {
  ProfileRecord,
  RulePipelineStage,
  RuleSimulationResult,
  RuleSimulationStep,
  UncertainRuleHint,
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

export interface RuleSimulationOptions {
  queryType?: string;
  port?: number;
  network?: 'tcp' | 'udp';
  process?: string;
}

interface RuleEvalContext {
  query: string;
  queryType: 'domain' | 'ipv4' | 'ipv6' | 'process';
  domain?: string;
  ipv4?: string;
  ipv6?: string;
  port?: number;
  network?: 'tcp' | 'udp';
  process?: string;
  noResolve?: boolean;
}

type TriState = 'match' | 'miss' | 'unknown';

interface EvalOutcome {
  state: TriState;
  reason?: string;
}

function matchDomainWildcard(domain: string, pattern: string): boolean {
  const escaped = pattern
    .toLowerCase()
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^.]*')
    .replace(/\?/g, '[^.]');
  try {
    return new RegExp(`^${escaped}$`).test(domain.toLowerCase());
  } catch {
    return false;
  }
}

function matchPortSpec(port: number, spec: string): boolean {
  const segments = spec
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const seg of segments) {
    const dash = seg.indexOf('-');
    if (dash > 0) {
      const start = Number(seg.slice(0, dash));
      const end = Number(seg.slice(dash + 1));
      if (Number.isInteger(start) && Number.isInteger(end) && port >= start && port <= end) {
        return true;
      }
    } else {
      const exact = Number(seg);
      if (Number.isInteger(exact) && port === exact) return true;
    }
  }
  return false;
}

function splitLogicChildren(payload: string): { ruleType: string; payload: string }[] | null {
  const trimmed = payload.trim();
  if (!trimmed.startsWith('(') || !trimmed.endsWith(')')) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return null;

  const rawParts: string[] = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '(') {
      depth++;
      current += ch;
    } else if (ch === ')') {
      depth--;
      if (depth < 0) return null;
      current += ch;
    } else if (ch === ',' && depth === 0) {
      rawParts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (depth !== 0) return null;
  if (current.trim()) rawParts.push(current.trim());

  const children: { ruleType: string; payload: string }[] = [];
  for (const part of rawParts) {
    if (!part.startsWith('(') || !part.endsWith(')')) return null;
    const expr = part.slice(1, -1).trim();
    let d = 0;
    let firstComma = -1;
    for (let i = 0; i < expr.length; i++) {
      if (expr[i] === '(') d++;
      else if (expr[i] === ')') d--;
      else if (expr[i] === ',' && d === 0) {
        firstComma = i;
        break;
      }
    }
    if (firstComma <= 0) return null;
    const childType = expr.slice(0, firstComma).trim().toUpperCase();
    const childPayload = expr.slice(firstComma + 1).trim();
    if (!childType || !childPayload) return null;
    children.push({ ruleType: childType, payload: childPayload });
  }
  return children.length > 0 ? children : null;
}

function evaluateRule(
  ruleType: string,
  payload: string,
  ctx: RuleEvalContext,
  depth = 0,
): EvalOutcome {
  const t = ruleType.toUpperCase();
  const pLower = payload.toLowerCase();

  // Logical rules (Kleene 3-valued logic)
  if (t === 'AND' || t === 'OR' || t === 'NOT') {
    if (depth >= 8) return { state: 'unknown', reason: '逻辑规则嵌套过深' };
    const children = splitLogicChildren(payload);
    if (!children) return { state: 'unknown', reason: '逻辑规则表达式无法解析' };

    if (t === 'NOT') {
      if (children.length !== 1) {
        return { state: 'unknown', reason: 'NOT 仅允许包含一个子条件' };
      }
      const sub = evaluateRule(children[0].ruleType, children[0].payload, ctx, depth + 1);
      if (sub.state === 'match') return { state: 'miss' };
      if (sub.state === 'miss') return { state: 'match' };
      return { state: 'unknown', reason: sub.reason || '逻辑规则上下文不足' };
    }

    if (t === 'AND') {
      let unknownReason: string | undefined;
      for (const child of children) {
        const sub = evaluateRule(child.ruleType, child.payload, ctx, depth + 1);
        if (sub.state === 'miss') return { state: 'miss' };
        if (sub.state === 'unknown' && !unknownReason) {
          unknownReason = sub.reason || `${child.ruleType} 上下文不足`;
        }
      }
      return unknownReason ? { state: 'unknown', reason: unknownReason } : { state: 'match' };
    }

    // OR
    let unknownReason: string | undefined;
    for (const child of children) {
      const sub = evaluateRule(child.ruleType, child.payload, ctx, depth + 1);
      if (sub.state === 'match') return { state: 'match' };
      if (sub.state === 'unknown' && !unknownReason) {
        unknownReason = sub.reason || `${child.ruleType} 上下文不足`;
      }
    }
    return unknownReason ? { state: 'unknown', reason: unknownReason } : { state: 'miss' };
  }

  // Domain rules
  if (
    t === 'DOMAIN' ||
    t === 'DOMAIN-SUFFIX' ||
    t === 'DOMAIN-KEYWORD' ||
    t === 'DOMAIN-WILDCARD' ||
    t === 'DOMAIN-REGEX'
  ) {
    if (!ctx.domain) return { state: 'miss' };
    const qLower = ctx.domain.toLowerCase();
    if (t === 'DOMAIN') return { state: qLower === pLower ? 'match' : 'miss' };
    if (t === 'DOMAIN-SUFFIX') {
      return { state: qLower === pLower || qLower.endsWith(`.${pLower}`) ? 'match' : 'miss' };
    }
    if (t === 'DOMAIN-KEYWORD') return { state: qLower.includes(pLower) ? 'match' : 'miss' };
    if (t === 'DOMAIN-WILDCARD') {
      return { state: matchDomainWildcard(ctx.domain, payload) ? 'match' : 'miss' };
    }
    try {
      return { state: new RegExp(payload, 'i').test(ctx.domain) ? 'match' : 'miss' };
    } catch {
      return { state: 'miss' };
    }
  }

  // IP CIDR rules
  if (t === 'IP-CIDR') {
    if (ctx.ipv4) return { state: matchCidr(ctx.ipv4, payload, 4) ? 'match' : 'miss' };
    if (ctx.domain && !ctx.noResolve) {
      return { state: 'unknown', reason: '未设 no-resolve，域名需 DNS 解析后匹配 (IP-CIDR)' };
    }
    return { state: 'miss' };
  }
  if (t === 'IP-CIDR6') {
    if (ctx.ipv6) return { state: matchCidr(ctx.ipv6, payload, 6) ? 'match' : 'miss' };
    if (ctx.domain && !ctx.noResolve) {
      return { state: 'unknown', reason: '未设 no-resolve，域名需 DNS 解析后匹配 (IP-CIDR6)' };
    }
    return { state: 'miss' };
  }

  // Port rules (only DST-PORT matches destination ctx.port; SRC-PORT/IN-PORT require runtime client context)
  if (t === 'DST-PORT') {
    if (ctx.port === undefined) return { state: 'unknown', reason: `未指定端口 (${t})` };
    return { state: matchPortSpec(ctx.port, payload) ? 'match' : 'miss' };
  }
  if (t === 'SRC-PORT' || t === 'IN-PORT') {
    return { state: 'unknown', reason: `需客户端源/入站端口上下文 (${t})` };
  }

  // Network protocol rules
  if (t === 'NETWORK') {
    if (!ctx.network) return { state: 'unknown', reason: '未指定协议 (TCP/UDP)' };
    return { state: ctx.network === pLower ? 'match' : 'miss' };
  }

  // Process rules
  if (
    t === 'PROCESS-NAME' ||
    t === 'PROCESS-NAME-REGEX' ||
    t === 'PROCESS-PATH' ||
    t === 'PROCESS-PATH-REGEX'
  ) {
    if (!ctx.process) return { state: 'unknown', reason: '未指定进程名' };
    const procLower = ctx.process.toLowerCase();
    if (t === 'PROCESS-NAME' || t === 'PROCESS-PATH') {
      return { state: procLower === pLower ? 'match' : 'miss' };
    }
    try {
      return { state: new RegExp(payload, 'i').test(ctx.process) ? 'match' : 'miss' };
    } catch {
      return { state: 'miss' };
    }
  }

  // GeoDB / runtime-only rules
  if (t === 'GEOIP' || t === 'GEOSITE' || t === 'IP-ASN') {
    return { state: 'unknown', reason: `需客户端本地 GeoDB (${t})` };
  }

  return { state: 'unknown', reason: `需运行时上下文 (${t})` };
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
  const composed = composeProfile(profile, data, { skipSerialize: true });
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
        const typeUpper = cr.rule_type.toUpperCase();
        const effNoResolve = (cr.no_resolve || profile.force_no_resolve) && isIpRuleType(typeUpper);
        const formatted = `${typeUpper},${cr.payload},${target}${effNoResolve ? ',no-resolve' : ''}`;
        return {
          ruleType: typeUpper,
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
        const effNoResolve = (rs.no_resolve || profile.force_no_resolve) && isIpRuleType(rType);
        rules.push({
          ruleType: rType,
          payload: rPayload,
          target,
          formatted: `${rType},${rPayload},${target}${effNoResolve ? ',no-resolve' : ''}`,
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
      const caseSensitive =
        r.ruleType === 'DOMAIN-REGEX' ||
        r.ruleType === 'PROCESS-NAME-REGEX' ||
        r.ruleType === 'PROCESS-PATH-REGEX' ||
        r.ruleType === 'PROCESS-PATH';
      const key = `${r.ruleType},${caseSensitive ? r.payload : r.payload.toLowerCase()}`;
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
  if (/\.(exe|dll|dylib|com\.exe)$/i.test(clean)) return 'process';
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
  explicitTypeOrOptions?: string | RuleSimulationOptions,
  data: ComposeContextData = loadComposeContextData({ rulesetIds: profile.ruleset_ids }),
): RuleSimulationResult {
  const opts: RuleSimulationOptions =
    typeof explicitTypeOrOptions === 'string'
      ? { queryType: explicitTypeOrOptions }
      : explicitTypeOrOptions || {};

  // Normalize URL / scheme://host:port / [ipv6]:port / host:port input
  let query = rawQuery.trim();
  let inferredPort = opts.port;
  let inferredNetwork = opts.network;

  const schemeMatch = query.match(/^(https?|udp|tcp):\/\//i);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (!inferredNetwork && (scheme === 'udp' || scheme === 'tcp')) {
      inferredNetwork = scheme;
    }
    try {
      const parsedUrl = new URL(query);
      query = parsedUrl.hostname;
      if (inferredPort === undefined) {
        if (parsedUrl.port) {
          const p = Number(parsedUrl.port);
          if (Number.isInteger(p) && p >= 1 && p <= 65535) inferredPort = p;
        } else if (scheme === 'https') {
          inferredPort = 443;
        } else if (scheme === 'http') {
          inferredPort = 80;
        }
      }
    } catch {
      // keep raw
    }
  } else {
    // Check [ipv6]:port or host:port (avoid splitting bare IPv6 with multiple colons)
    const bracketPort = query.match(/^\[([^\]]+)\]:(\d{1,5})$/);
    if (bracketPort) {
      query = bracketPort[1];
      const p = Number(bracketPort[2]);
      if (inferredPort === undefined && p >= 1 && p <= 65535) inferredPort = p;
    } else if (/^[^:\s]+:\d{1,5}$/.test(query)) {
      const idx = query.lastIndexOf(':');
      const hostPart = query.slice(0, idx);
      const p = Number(query.slice(idx + 1));
      if (p >= 1 && p <= 65535) {
        query = hostPart;
        if (inferredPort === undefined) inferredPort = p;
      }
    }
  }
  query = query.replace(/^\[|\]$/g, '');

  const queryType = detectQueryType(query, opts.queryType);
  const evalCtx: RuleEvalContext = {
    query,
    queryType,
    domain: queryType === 'domain' ? query : undefined,
    ipv4: queryType === 'ipv4' ? query : undefined,
    ipv6: queryType === 'ipv6' ? query : undefined,
    port: inferredPort,
    network: inferredNetwork,
    process: opts.process || (queryType === 'process' ? query : undefined),
  };

  const { stages, composed } = buildStages(profile, data);
  const steps: RuleSimulationStep[] = [];

  let matched = false;
  let matchedStageName = '';
  let matchedRule = '';
  let target = '';
  let skippedDynamicCount = 0;
  const uncertainRules: UncertainRuleHint[] = [];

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
    let stageUnknownIpRecorded = false;
    for (const r of stage.rules) {
      checked++;
      const ruleNoResolve = r.formatted.endsWith(',no-resolve');
      const res = evaluateRule(r.ruleType, r.payload, { ...evalCtx, noResolve: ruleNoResolve });
      if (res.state === 'match') {
        hit = r;
        break;
      }
      if (res.state === 'unknown') {
        skippedDynamicCount++;
        const isIpCidrRule = r.ruleType === 'IP-CIDR' || r.ruleType === 'IP-CIDR6';
        if (isIpCidrRule && stage.kind === 'ruleset') {
          if (!stageUnknownIpRecorded && uncertainRules.length < 20) {
            stageUnknownIpRecorded = true;
            uncertainRules.push({
              stageName: stage.name,
              rule: r.formatted,
              reason: res.reason || '需 DNS 解析后匹配',
            });
          }
        } else if (uncertainRules.length < 20) {
          uncertainRules.push({
            stageName: stage.name,
            rule: r.formatted,
            reason: res.reason || '需客户端运行时上下文',
          });
        }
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
    port: evalCtx.port,
    network: evalCtx.network,
    process: evalCtx.process,
    matched,
    matchedStageName,
    matchedRule,
    target,
    routeChain: target ? resolveRouteChain(target, composed) : [],
    skippedDynamicCount,
    uncertainRules,
    steps,
  };
}
