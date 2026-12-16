import path from 'node:path';
import type { ProxyGroupType } from '../types.js';
import { splitRuleFields, validateCustomRuleInput } from './ruleset.js';

export interface ParsedIniGroup {
  name: string;
  type: ProxyGroupType;
  static_proxies: string[];
  include_all_proxies: boolean;
  filter_regex: string;
  exclude_regex: string;
  url: string;
  interval: number;
  tolerance: number;
  strategy: string;
}

export interface ParsedIniCustomRule {
  kind: 'custom_rule';
  rule_type: string;
  payload: string;
  target: string;
  no_resolve: boolean;
  comment: string;
  flow_order: number;
}

export interface ParsedIniRuleset {
  kind: 'ruleset';
  name: string;
  url: string;
  target: string;
  format: 'auto' | 'classical' | 'domain' | 'ipcidr' | 'list';
  no_resolve: boolean;
  convertedFromMrs: boolean;
  flow_order: number;
}

export interface ParsedSubconverterIni {
  groups: ParsedIniGroup[];
  flowItems: (ParsedIniCustomRule | ParsedIniRuleset)[];
  finalTarget: string | null;
  warnings: string[];
}

/**
 * Rewrite jsDelivr GitHub CDN URLs to canonical raw.githubusercontent.com URLs
 * so SubForge's GitHub mirror setting applies uniformly, and convert `.mrs` binary
 * ruleset paths to sibling `.yaml` text equivalents for server-side full inlining.
 */
export function normalizeIniRulesetUrl(rawUrl: string): {
  url: string;
  convertedFromMrs: boolean;
} {
  let url = rawUrl.trim();
  let convertedFromMrs = false;

  // Convert https://(testingcf|fastly|cdn|gcore).jsdelivr.net/gh/{owner}/{repo}@{branch}/{path}
  // -> https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{path}
  const jsdMatch = url.match(
    /^https?:\/\/[^/]*jsdelivr\.net\/gh\/([^/]+)\/([^/@]+)@([^/]+)\/(.+)$/i,
  );
  if (jsdMatch) {
    const [, owner, repo, branch, filePath] = jsdMatch;
    url = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
  }

  // Convert .mrs binary ruleset to sibling .yaml text source for server-side inlining
  if (/\.mrs(\?.*)?$/i.test(url)) {
    url = url.replace(/\.mrs(\?.*)?$/i, '.yaml$1');
    convertedFromMrs = true;
  }

  return { url, convertedFromMrs };
}

function deriveRulesetName(url: string, target: string): string {
  try {
    const pathname = new URL(url).pathname;
    const base = path.basename(pathname).replace(/\.(yaml|yml|list|txt|mrs)$/i, '');
    if (base) return `${base} (${target})`;
  } catch {
    // ignore
  }
  return `规则集 (${target})`;
}

function parseCustomProxyGroup(rawValue: string): ParsedIniGroup | null {
  const parts = rawValue.split('`').map((s) => s.trim());
  if (parts.length < 2) return null;

  const name = parts[0];
  const rawType = parts[1].toLowerCase();
  if (!name) return null;

  const type: ProxyGroupType =
    rawType === 'url-test' || rawType === 'fallback' || rawType === 'load-balance'
      ? rawType
      : 'select';

  const staticProxies: string[] = [];
  const filterPatterns: string[] = [];
  let includeAll = false;
  let url = 'https://www.gstatic.com/generate_204';
  let interval = 300;
  let tolerance = 50;
  let strategy = 'consistent-hashing';

  for (let i = 2; i < parts.length; i++) {
    const token = parts[i];
    if (!token) continue;

    // Test URL for url-test / fallback / load-balance
    if (/^https?:\/\//i.test(token)) {
      url = token;
      const next = parts[i + 1];
      if (next && /^\d+/.test(next)) {
        const nums = next.split(',').map((n) => Number(n.trim()));
        if (Number.isFinite(nums[0]) && nums[0] > 0) interval = nums[0];
        if (Number.isFinite(nums[2]) && nums[2] > 0) tolerance = nums[2];
        i++;
      }
      continue;
    }

    if (token === 'consistent-hashing' || token === 'round-robin' || token === 'sticky-sessions') {
      strategy = token;
      continue;
    }

    if (token.startsWith('[]')) {
      const ref = token.slice(2).trim();
      if (ref) staticProxies.push(ref);
      continue;
    }

    // Regex node filter
    includeAll = true;
    if (token !== '.*' && token !== '.+') {
      filterPatterns.push(token);
    }
  }

  return {
    name,
    type,
    static_proxies: staticProxies,
    include_all_proxies: includeAll,
    filter_regex: filterPatterns.join('|'),
    exclude_regex: '',
    url,
    interval,
    tolerance,
    strategy,
  };
}

export function parseSubconverterIni(rawText: string): ParsedSubconverterIni {
  const lines = rawText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const groups: ParsedIniGroup[] = [];
  const flowItems: (ParsedIniCustomRule | ParsedIniRuleset)[] = [];
  const warnings: string[] = [];
  let finalTarget: string | null = null;
  let flowSeq = 10;
  let lastComment = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      lastComment = '';
      continue;
    }
    if (line.startsWith(';') || line.startsWith('#')) {
      lastComment = line.replace(/^[;#= ]+|[= ]+$/g, '').slice(0, 80);
      continue;
    }
    if (line.startsWith('[')) {
      lastComment = '';
      continue;
    }

    const eqIdx = line.indexOf('=');
    if (eqIdx < 0) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const value = line.slice(eqIdx + 1).trim();

    if (key === 'custom_proxy_group') {
      const grp = parseCustomProxyGroup(value);
      if (grp) groups.push(grp);
      else warnings.push(`无法解析策略组: ${value.slice(0, 60)}`);
      lastComment = '';
      continue;
    }

    if (key === 'ruleset') {
      const firstComma = value.indexOf(',');
      if (firstComma < 0) continue;
      const target = value.slice(0, firstComma).trim();
      const rest = value.slice(firstComma + 1).trim();
      if (!target || !rest) continue;

      // Inline rule: []FINAL or []RULE-TYPE,PAYLOAD[,no-resolve] (supports AND/OR/NOT nested parens & regex commas)
      if (rest.startsWith('[]')) {
        const rawInline = rest.slice(2).trim();
        const firstInlineComma = rawInline.indexOf(',');
        const rawType = (firstInlineComma >= 0 ? rawInline.slice(0, firstInlineComma) : rawInline)
          .replace(/\s+[;#].*$/, '')
          .trim()
          .toUpperCase();

        if (rawType === 'FINAL' || rawType === 'MATCH') {
          finalTarget = target;
          lastComment = '';
          continue;
        }

        const isRegexRule =
          rawType === 'DOMAIN-REGEX' ||
          rawType === 'PROCESS-NAME-REGEX' ||
          rawType === 'PROCESS-PATH-REGEX';
        const isLogicRule = rawType === 'AND' || rawType === 'OR' || rawType === 'NOT';

        let payload = '';
        let noResolve = false;
        if (isRegexRule && firstInlineComma >= 0) {
          let tail = rawInline.slice(firstInlineComma + 1).trim();
          if (/,\s*no-resolve\s*$/i.test(tail)) {
            noResolve = true;
            tail = tail.replace(/,\s*no-resolve\s*$/i, '').trim();
          }
          payload = tail;
        } else if (isLogicRule && firstInlineComma >= 0) {
          let tail = rawInline.slice(firstInlineComma + 1).replace(/\s+[;#].*$/, '').trim();
          if (/,\s*no-resolve\s*$/i.test(tail)) {
            noResolve = true;
            tail = tail.replace(/,\s*no-resolve\s*$/i, '').trim();
          }
          payload = tail;
        } else {
          const cleanInline = rawInline.replace(/\s+[;#].*$/, '').trim();
          const parts = splitRuleFields(cleanInline);
          payload = parts[1] || '';
          noResolve = parts.slice(2).some((p) => p.toLowerCase() === 'no-resolve');
        }

        const err = validateCustomRuleInput(rawType, payload, target);
        if (err) {
          warnings.push(`跳过无效规则 "${rawInline}": ${err}`);
          lastComment = '';
          continue;
        }

        flowItems.push({
          kind: 'custom_rule',
          rule_type: rawType,
          payload,
          target,
          no_resolve: noResolve,
          comment: lastComment,
          flow_order: flowSeq,
        });
        flowSeq += 10;
        lastComment = '';
        continue;
      }

      // Remote ruleset: [clash-domain:|clash-classic:|clash-ipcidr:]https://...[,interval]
      const restParts = rest.split(',');
      let urlPart = restParts[0].trim();
      let format: ParsedIniRuleset['format'] = 'auto';

      if (urlPart.toLowerCase().startsWith('clash-domain:')) {
        format = 'domain';
        urlPart = urlPart.slice('clash-domain:'.length).trim();
      } else if (urlPart.toLowerCase().startsWith('clash-classic:')) {
        format = 'classical';
        urlPart = urlPart.slice('clash-classic:'.length).trim();
      } else if (urlPart.toLowerCase().startsWith('clash-ipcidr:')) {
        format = 'ipcidr';
        urlPart = urlPart.slice('clash-ipcidr:'.length).trim();
      }

      if (!/^https?:\/\//i.test(urlPart)) {
        warnings.push(`跳过非 HTTP 规则集: ${urlPart.slice(0, 80)}`);
        continue;
      }

      const { url, convertedFromMrs } = normalizeIniRulesetUrl(urlPart);
      if (convertedFromMrs) {
        warnings.push(
          `已将二进制规则集 .mrs 自动转为同目录 .yaml 文本源以支持全量内联: ${path.basename(url)}`,
        );
      }

      // Note: For clash-ipcidr China IP lists placed before non-standard ports, keep no_resolve=false
      // when target is direct CN IP so personal domestic DDNS domains also resolve and match CN IP.
      const isCnIpList = format === 'ipcidr' && /\/cn\.(yaml|mrs)|cncidr/i.test(url);

      flowItems.push({
        kind: 'ruleset',
        name: deriveRulesetName(url, target),
        url,
        target,
        format,
        no_resolve: !isCnIpList,
        convertedFromMrs,
        flow_order: flowSeq,
      });
      flowSeq += 10;
      lastComment = '';
    }
  }

  return { groups, flowItems, finalTarget, warnings };
}
