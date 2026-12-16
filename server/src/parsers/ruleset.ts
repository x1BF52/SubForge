import net from 'node:net';
import yaml from 'js-yaml';
import { hasSuspiciousYamlAliases } from './subscription.js';

export const KNOWN_RULE_TYPES = new Set([
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-WILDCARD',
  'DOMAIN-REGEX',
  'GEOSITE',
  'IP-CIDR',
  'IP-CIDR6',
  'IP-SUFFIX',
  'IP-ASN',
  'GEOIP',
  'SRC-IP-CIDR',
  'SRC-PORT',
  'DST-PORT',
  'IN-PORT',
  'IN-TYPE',
  'IN-USER',
  'IN-NAME',
  'PROCESS-NAME',
  'PROCESS-PATH',
  'PROCESS-NAME-REGEX',
  'PROCESS-PATH-REGEX',
  'UID',
  'NETWORK',
  'DSCP',
  'AND',
  'OR',
  'NOT',
]);

const LOGIC_RULE_TYPES = new Set(['AND', 'OR', 'NOT']);

export function splitRuleFields(line: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '(') {
      depth++;
      current += ch;
    } else if (ch === ')') {
      if (depth > 0) depth--;
      current += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim().length > 0 || parts.length > 0) {
    parts.push(current.trim());
  }
  return parts.filter(Boolean);
}

function isBalancedParentheses(input: string): boolean {
  const s = input.trim();
  if (!s.startsWith('(') || !s.endsWith(')')) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') {
      depth--;
      if (depth < 0) return false;
      // The opening '(' at index 0 must match the closing ')' at the very last character (rejects "(A),(B)")
      if (depth === 0 && i !== s.length - 1) return false;
    }
  }
  return depth === 0;
}

const IP_RULE_TYPES = new Set([
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'IP-ASN',
  'GEOIP',
  'IP-SUFFIX',
]);

export function isIpRuleType(ruleType: string): boolean {
  return IP_RULE_TYPES.has(ruleType.toUpperCase());
}

export function isValidCidr(val: string, expectedVersion?: 4 | 6): boolean {
  const slashIdx = val.indexOf('/');
  const ipPart = slashIdx >= 0 ? val.slice(0, slashIdx) : val;
  const prefixPart = slashIdx >= 0 ? val.slice(slashIdx + 1) : null;

  const ver = net.isIP(ipPart);
  if (ver === 0) return false;
  if (expectedVersion && ver !== expectedVersion) return false;

  if (prefixPart !== null) {
    if (!/^(0|[1-9]\d{0,2})$/.test(prefixPart)) return false;
    const prefix = Number(prefixPart);
    const maxBits = ver === 6 ? 128 : 32;
    if (prefix < 0 || prefix > maxBits) return false;
  }
  return true;
}

export function validateCustomRuleInput(
  ruleType: string,
  payload: string,
  target: string,
): string | null {
  const t = ruleType.trim().toUpperCase();
  if (!KNOWN_RULE_TYPES.has(t)) {
    return `不支持的规则类型: ${t}`;
  }
  if (!payload || /[\r\n]/.test(payload)) {
    return '规则匹配内容不能为空或包含换行符';
  }
  if (LOGIC_RULE_TYPES.has(t)) {
    if (!isBalancedParentheses(payload)) {
      return `逻辑规则 ${t} 的条件表达式必须以成对括号包裹，例如 ((NETWORK,UDP),(DST-PORT,443))`;
    }
  } else if (
    t !== 'DOMAIN-REGEX' &&
    t !== 'PROCESS-NAME-REGEX' &&
    t !== 'PROCESS-PATH-REGEX' &&
    payload.includes(',')
  ) {
    return '规则匹配内容不能包含逗号';
  }
  if (t === 'IP-CIDR' && !isValidCidr(payload, 4)) {
    return `无效的 IPv4 CIDR: ${payload}`;
  }
  if (t === 'IP-CIDR6' && !isValidCidr(payload, 6)) {
    return `无效的 IPv6 CIDR: ${payload}`;
  }
  if (!target || /[\r\n,]/.test(target)) {
    return '策略目标不能为空或包含逗号/换行符';
  }
  return null;
}

/**
 * Normalize a single rule entry from classical/domain/ipcidr/list format into a target-free rule prefix:
 * e.g. "DOMAIN-SUFFIX,openai.com" or "IP-CIDR,1.2.3.0/24"
 */
export function normalizeRuleEntry(
  rawLine: string,
  format: 'auto' | 'classical' | 'domain' | 'ipcidr' | 'list',
): string | null {
  const line = rawLine.trim().replace(/^['"]|['"]$/g, '').trim();
  if (!line || line.startsWith('#') || line.startsWith('//') || line.startsWith(';')) {
    return null;
  }

  // Already typed rule? e.g. DOMAIN-SUFFIX,example.com or AND,((NETWORK,UDP),(DST-PORT,443))
  const commaParts = splitRuleFields(line);
  const firstUpper = (commaParts[0] || '').toUpperCase();
  if (commaParts.length >= 2 && KNOWN_RULE_TYPES.has(firstUpper)) {
    const isRegexRule =
      firstUpper === 'DOMAIN-REGEX' ||
      firstUpper === 'PROCESS-NAME-REGEX' ||
      firstUpper === 'PROCESS-PATH-REGEX';
    let payload: string;
    if (isRegexRule) {
      payload = line.slice(line.indexOf(',') + 1).trim();
    } else if (LOGIC_RULE_TYPES.has(firstUpper)) {
      // Preserve complete logical expression after first comma, stripping trailing inline comments / no-resolve
      payload = line
        .slice(line.indexOf(',') + 1)
        .replace(/\s+#.*$/, '')
        .replace(/,\s*no-resolve\s*$/i, '')
        .trim();
    } else {
      payload = commaParts[1].replace(/\s+#.*$/, '').trim();
    }
    if (!payload || /[\r\n]/.test(payload)) return null;
    if (LOGIC_RULE_TYPES.has(firstUpper) && !isBalancedParentheses(payload)) return null;
    if (firstUpper === 'IP-CIDR' && !isValidCidr(payload, 4)) return null;
    if (firstUpper === 'IP-CIDR6' && !isValidCidr(payload, 6)) return null;
    return `${firstUpper},${payload}`;
  }

  // IP CIDR rules (using strict net.isIP + prefix bit validation)
  if (format === 'ipcidr' || format === 'auto' || format === 'list') {
    if (isValidCidr(line)) {
      const slash = line.indexOf('/');
      const ipPart = slash >= 0 ? line.slice(0, slash) : line;
      const isV6 = net.isIP(ipPart) === 6;
      const cidr = slash >= 0 ? line : isV6 ? `${line}/128` : `${line}/32`;
      return `${isV6 ? 'IP-CIDR6' : 'IP-CIDR'},${cidr}`;
    }
  }

  // Domain-style rules (e.g. Loyalsoldier direct.txt or plain .list files)
  if (format === 'domain' || format === 'auto' || format === 'list') {
    if (line.startsWith('+.')) {
      const domain = line.slice(2);
      if (/^[a-zA-Z0-9._-]+$/.test(domain) && domain.includes('.')) {
        return `DOMAIN-SUFFIX,${domain}`;
      }
      return null;
    }
    if (line.startsWith('.')) {
      const domain = line.slice(1);
      if (/^[a-zA-Z0-9._-]+$/.test(domain) && domain.includes('.')) {
        return `DOMAIN-SUFFIX,${domain}`;
      }
      return null;
    }
    if (line.startsWith('*.')) {
      const domain = line.slice(2);
      if (/^[a-zA-Z0-9._-]+$/.test(domain) && domain.includes('.')) {
        return `DOMAIN-SUFFIX,${domain}`;
      }
      return null;
    }
    if (/^[a-zA-Z0-9._-]+$/.test(line) && line.includes('.')) {
      return `DOMAIN,${line}`;
    }
  }

  return null;
}

export function parseRulesetContent(
  rawText: string,
  format: 'auto' | 'classical' | 'domain' | 'ipcidr' | 'list' = 'auto',
): string[] {
  const text = rawText.replace(/^\uFEFF/, '').trim();
  if (!text) return [];

  let entries: string[] = [];

  if (/^\s*payload\s*:/m.test(text) && !hasSuspiciousYamlAliases(text)) {
    try {
      const parsed = yaml.load(text);
      if (
        parsed &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as Record<string, unknown>).payload)
      ) {
        entries = (parsed as { payload: unknown[] }).payload.filter(
          (x): x is string => typeof x === 'string',
        );
      }
    } catch {
      // Fallback to line-by-line parsing below
    }
  }

  if (entries.length === 0) {
    entries = text
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*-\s*/, '').trim())
      .filter((line) => line && !line.startsWith('payload:'));
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of entries) {
    const rule = normalizeRuleEntry(item, format);
    if (rule && !seen.has(rule)) {
      seen.add(rule);
      normalized.push(rule);
    }
  }
  return normalized;
}
