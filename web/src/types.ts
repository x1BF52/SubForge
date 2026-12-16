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

export interface SubscriptionItem {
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
  auto_group_type: 'select' | 'url-test' | 'fallback' | 'load-balance';
  auto_group_name: string;
  auto_exclude_expired?: boolean;
  raw_node_count: number;
  filtered_node_count?: number;
  userinfo: SubscriptionUserinfo;
  last_sync_at: number | null;
  last_status: 'never' | 'ok' | 'error';
  last_error: string;
}

export interface CustomNodeItem {
  id: string;
  name: string;
  enabled: boolean;
  proxy: Record<string, unknown>;
  proxy_yaml?: string;
  source_uri: string;
  dialer_proxy: string;
  tags: string[];
}

export interface ChainProxyItem {
  id: string;
  name: string;
  enabled: boolean;
  landing_key: string;
  dialer_proxy: string;
  override_json: Record<string, unknown>;
}

export interface LandingOption {
  key: string;
  label: string;
  group: string;
  type: string;
}

export interface RulesetItem {
  id: string;
  name: string;
  url: string;
  target: string;
  format: 'auto' | 'classical' | 'domain' | 'ipcidr' | 'list';
  enabled: boolean;
  use_mirror: boolean;
  fetch_proxy: string;
  no_resolve: boolean;
  rule_count: number;
  last_sync_at: number | null;
  last_status: 'never' | 'ok' | 'error';
  last_error: string;
  sort_order: number;
}

export interface CustomRuleItem {
  id: string;
  rule_type: string;
  payload: string;
  target: string;
  no_resolve: boolean;
  position: 'top' | 'bottom';
  comment: string;
  enabled: boolean;
  sort_order: number;
}

export interface ProxyGroupItem {
  id: string;
  name: string;
  type: 'select' | 'url-test' | 'fallback' | 'load-balance';
  include_sources: string[];
  filter_regex: string;
  exclude_regex: string;
  static_proxies: string[];
  include_all_proxies: boolean;
  url: string;
  interval: number;
  tolerance: number;
  lazy: boolean;
  strategy: string;
  enabled: boolean;
  sort_order: number;
}

export interface ProfileItem {
  id: string;
  name: string;
  slug: string;
  token: string;
  enabled: boolean;
  source_ids: string[];
  include_custom_nodes: boolean;
  include_chains: boolean;
  include_custom_rules: boolean;
  excluded_custom_rule_ids?: string[];
  node_include_regex: string;
  node_exclude_regex: string;
  source_order: string[];
  auto_sort_mode: 'none' | 'region_natural' | 'name_natural';
  node_order: string[];
  pinned_keys: string[];
  excluded_keys: string[];
  ruleset_ids: string[];
  group_ids: string[];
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
}

export interface ProfileTokenItem {
  id: string;
  profile_id: string;
  profile_name: string;
  profile_slug: string;
  profile_enabled: boolean;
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

export interface ProfileNodeItem {
  stableKey: string;
  sourceId: string;
  sourceName: string;
  originalName: string;
  name: string;
  type: string;
  server: string;
  port: number;
  dialerProxy: string;
  pinned: boolean;
  excluded: boolean;
  isChain: boolean;
}

export interface AuditLogItem {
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

export interface ValidationIssue {
  level: 'error' | 'warning';
  message: string;
}

export interface RulesetCatalogItem {
  key: string;
  category: string;
  name: string;
  description: string;
  url: string;
  defaultTarget: string;
  format: RulesetItem['format'];
  noResolve: boolean;
  alreadyAdded: boolean;
}

export interface RulePipelineStage {
  id: string;
  kind: 'custom_rules' | 'ruleset' | 'match';
  name: string;
  target: string;
  itemKeys: string[];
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
