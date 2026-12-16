export interface ProxyNode {
  name: string;
  type: string;
  server: string;
  port: number;
  [key: string]: unknown;
}

export interface RenameRule {
  pattern: string;
  replacement: string;
}

export interface SubscriptionUserinfo {
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
}

export interface SubscriptionRecord {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  user_agent: string;
  fetch_proxy: string;
  prefix: string;
  include_regex: string;
  exclude_regex: string;
  rename_rules: RenameRule[];
  udp_override: 'inherit' | 'true' | 'false';
  skip_cert_override: 'inherit' | 'true' | 'false';
  auto_group: boolean;
  auto_group_type: ProxyGroupType;
  auto_group_name: string;
  auto_exclude_expired: boolean;
  cached_nodes: ProxyNode[];
  node_fingerprints?: Record<string, string>;
  raw_node_count: number;
  userinfo: SubscriptionUserinfo;
  last_sync_at: number | null;
  last_status: 'never' | 'ok' | 'error';
  last_error: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface CustomNodeRecord {
  id: string;
  name: string;
  enabled: boolean;
  proxy: ProxyNode;
  source_uri: string;
  dialer_proxy: string;
  tags: string[];
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface ChainProxyRecord {
  id: string;
  name: string;
  enabled: boolean;
  landing_key: string; // e.g. custom:<id> or sub:<subId>:<originalName>
  dialer_proxy: string; // proxy group name or node name
  override_json: Record<string, unknown>;
  sort_order: number;
  created_at: number;
  updated_at: number;
}

export interface RulesetRecord {
  id: string;
  name: string;
  url: string;
  target: string;
  format: 'auto' | 'classical' | 'domain' | 'ipcidr' | 'list';
  enabled: boolean;
  use_mirror: boolean;
  fetch_proxy: string;
  no_resolve: boolean;
  cached_rules: string[];
  rule_count: number;
  last_sync_at: number | null;
  last_status: 'never' | 'ok' | 'error';
  last_error: string;
  sort_order: number;
  flow_order: number;
  created_at: number;
  updated_at: number;
}

export interface CustomRuleRecord {
  id: string;
  rule_type: string;
  payload: string;
  target: string;
  no_resolve: boolean;
  position: 'top' | 'bottom';
  comment: string;
  enabled: boolean;
  sort_order: number;
  flow_order: number;
  created_at: number;
}

export type ProxyGroupType = 'select' | 'url-test' | 'fallback' | 'load-balance';

export interface ProxyGroupRecord {
  id: string;
  name: string;
  type: ProxyGroupType;
  include_sources: string[]; // empty = all enabled sources in profile; values: 'chains', 'custom', or subscription ids
  filter_regex: string;
  exclude_regex: string;
  static_proxies: string[]; // group names, DIRECT, REJECT, etc.
  include_all_proxies: boolean;
  url: string;
  interval: number;
  tolerance: number;
  lazy: boolean;
  strategy: string;
  enabled: boolean;
  sort_order: number;
  created_at: number;
}

export type AutoSortMode = 'none' | 'region_natural' | 'name_natural';

export interface ProfileRecord {
  id: string;
  name: string;
  slug: string;
  token: string;
  enabled: boolean;
  source_ids: string[]; // empty = all enabled subscriptions; ['__none__'] = none
  include_custom_nodes: boolean;
  include_chains: boolean;
  include_custom_rules: boolean;
  excluded_custom_rule_ids?: string[];
  node_include_regex: string;
  node_exclude_regex: string;
  source_order: string[]; // ['chains', 'custom', subId1, subId2...]
  auto_sort_mode: AutoSortMode;
  node_order: string[]; // array of stableKey
  pinned_keys: string[];
  excluded_keys: string[];
  ruleset_ids: string[]; // empty = all enabled rulesets
  group_ids: string[]; // empty = all enabled proxy groups
  aggregate_userinfo: boolean;
  update_interval: number;
  custom_base_yaml: string;
  base_yaml_mode?: 'replace' | 'merge';
  final_target: string;
  strip_group_emoji: boolean;
  strip_node_emoji: boolean;
  force_no_resolve: boolean;
  force_udp: 'inherit' | 'true' | 'false';
  dedupe_nodes: boolean;
  pinned_snapshot_id?: number | null;
  created_at: number;
  updated_at: number;
}

export interface ProfileTokenRecord {
  id: string;
  profile_id: string;
  name: string;
  token: string;
  enabled: boolean;
  expires_at: number | null;
  note: string;
  hit_count: number;
  last_used_at: number | null;
  last_ip: string;
  last_ua: string;
  created_at: number;
  updated_at: number;
}

export interface AuditLogRecord {
  id: number;
  profile_id: string;
  profile_name: string;
  format: string;
  status: number;
  ip: string;
  ua: string;
  node_count: number;
  rule_count: number;
  duration_ms: number;
  message: string;
  created_at: number;
}

export interface ResolvedNode {
  stableKey: string;
  sourceId: string; // 'chains' | 'custom' | subscription.id
  sourceName: string;
  originalName: string;
  proxy: ProxyNode;
  pinned: boolean;
  excluded: boolean;
  isChain: boolean;
}

export interface ValidationIssue {
  level: 'error' | 'warning';
  message: string;
}

export interface ComposedResult {
  yaml: string;
  base64: string;
  nodes: ResolvedNode[];
  activeNodes: ResolvedNode[];
  groupNames: string[];
  compiledGroups: { name: string; type: string; proxies: string[]; [key: string]: unknown }[];
  finalRules: string[];
  ruleCount: number;
  userinfo: SubscriptionUserinfo | null;
  nextExpireAt: number | null;
  issues: ValidationIssue[];
}

export interface RulePipelineStage {
  id: string;
  kind: 'custom_rules' | 'ruleset' | 'match';
  name: string;
  target: string;
  itemKeys: string[]; // e.g. ['cr:id1', 'cr:id2'] or ['rs:id1'] for drag/move reordering
  totalRules: number;
  effectiveRules: number;
  shadowedCount: number;
  shadowedSamples: { rule: string; overriddenBy: string }[];
  sampleRules: string[];
}

export interface RuleSimulationStep {
  stageId: string;
  stageName: string;
  kind: 'custom_rules' | 'ruleset' | 'match';
  status: 'matched' | 'skipped' | 'not_reached';
  checkedCount: number;
  matchedRule?: string;
  target?: string;
}

export interface UncertainRuleHint {
  stageName: string;
  rule: string;
  reason: string;
}

export interface RuleSimulationResult {
  query: string;
  queryType: 'domain' | 'ipv4' | 'ipv6' | 'process';
  port?: number;
  network?: 'tcp' | 'udp';
  process?: string;
  matched: boolean;
  matchedStageName: string;
  matchedRule: string;
  target: string;
  routeChain: string[];
  skippedDynamicCount: number;
  uncertainRules?: UncertainRuleHint[];
  steps: RuleSimulationStep[];
}
