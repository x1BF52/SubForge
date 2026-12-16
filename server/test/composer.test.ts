import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import yaml from 'js-yaml';
import { DEFAULT_BASE_TEMPLATE_YAML } from '../src/db/defaults.js';
import { computeNodeFingerprint } from '../src/db/fingerprint.js';
import { composeProfile, type ComposeContextData } from '../src/services/composer.js';
import { analyzeRulePipeline, simulateRuleMatch } from '../src/services/ruleMatcher.js';
import type { ProfileRecord } from '../src/types.js';

function makeProfile(overrides: Partial<ProfileRecord> = {}): ProfileRecord {
  const now = Date.now();
  return {
    id: 'p1',
    name: '主力',
    slug: 'main',
    token: 'tok',
    enabled: true,
    source_ids: [],
    include_custom_nodes: true,
    include_chains: true,
    include_custom_rules: true,
    node_include_regex: '',
    node_exclude_regex: '',
    source_order: ['chains', 'custom', 'sub_a'],
    auto_sort_mode: 'region_natural',
    node_order: [],
    pinned_keys: [],
    excluded_keys: [],
    ruleset_ids: [],
    group_ids: [],
    aggregate_userinfo: true,
    update_interval: 24,
    custom_base_yaml: '',
    final_target: '🚀 节点选择',
    strip_group_emoji: false,
    strip_node_emoji: false,
    force_no_resolve: false,
    force_udp: 'inherit',
    dedupe_nodes: false,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeContext(): ComposeContextData {
  const now = Date.now();
  return {
    defaultBaseYaml: DEFAULT_BASE_TEMPLATE_YAML,
    subscriptions: [
      {
        id: 'sub_a',
        name: '机场A',
        url: 'https://a.example/sub',
        enabled: true,
        user_agent: 'clash-verge',
        fetch_proxy: '',
        prefix: '[A] ',
        include_regex: '',
        exclude_regex: '剩余流量|过期',
        rename_rules: [],
        udp_override: 'true',
        skip_cert_override: 'inherit',
        auto_group: true,
        auto_group_type: 'select',
        auto_group_name: '',
        auto_exclude_expired: true,
        cached_nodes: [
          { name: '剩余流量 100GB', type: 'ss', server: '0.0.0.0', port: 1 },
          { name: 'US 10', type: 'trojan', server: 'us10.a', port: 443, password: 'p' },
          { name: 'HK 2', type: 'trojan', server: 'hk2.a', port: 443, password: 'p' },
          { name: 'HK 10', type: 'trojan', server: 'hk10.a', port: 443, password: 'p' },
        ],
        raw_node_count: 4,
        userinfo: { upload: 100, download: 200, total: 1000, expire: 1800000000 },
        last_sync_at: now,
        last_status: 'ok',
        last_error: '',
        sort_order: 0,
        created_at: now,
        updated_at: now,
      },
    ],
    customNodes: [
      {
        id: 'node_us',
        name: '自建美国落地',
        enabled: true,
        proxy: { name: '自建美国落地', type: 'vless', server: '1.2.3.4', port: 443, uuid: 'u1' },
        source_uri: '',
        dialer_proxy: '',
        tags: [],
        sort_order: 0,
        created_at: now,
        updated_at: now,
      },
    ],
    chains: [
      {
        id: 'chain_1',
        name: '🔗 链式美国',
        enabled: true,
        landing_key: 'custom:node_us',
        dialer_proxy: '🇭🇰 香港节点',
        override_json: {},
        sort_order: 0,
        created_at: now,
        updated_at: now,
      },
    ],
    rulesets: [
      {
        id: 'rs_ai',
        name: 'OpenAI',
        url: 'https://example.com/openai.yaml',
        target: '🤖 AI 服务',
        format: 'classical',
        enabled: true,
        use_mirror: true,
        fetch_proxy: '',
        no_resolve: true,
        cached_rules: ['DOMAIN-SUFFIX,openai.com', 'IP-CIDR,1.1.1.0/24'],
        rule_count: 2,
        last_sync_at: now,
        last_status: 'ok',
        last_error: '',
        sort_order: 0,
        flow_order: 100000,
        created_at: now,
        updated_at: now,
      },
    ],
    customRules: [
      {
        id: 'cr_1',
        rule_type: 'DOMAIN-SUFFIX',
        payload: 'openai.com',
        target: 'DIRECT',
        no_resolve: false,
        position: 'top',
        comment: '置顶覆盖',
        enabled: true,
        sort_order: 0,
        flow_order: 1000,
        created_at: now,
      },
    ],
    proxyGroups: [
      {
        id: 'g_main',
        name: '🚀 节点选择',
        type: 'select',
        include_sources: [],
        filter_regex: '',
        exclude_regex: '',
        static_proxies: ['🇭🇰 香港节点', '🇹🇼 台湾节点', 'DIRECT'],
        include_all_proxies: true,
        url: 'https://www.gstatic.com/generate_204',
        interval: 300,
        tolerance: 50,
        lazy: true,
        strategy: 'consistent-hashing',
        enabled: true,
        sort_order: 0,
        created_at: now,
      },
      {
        id: 'g_ai',
        name: '🤖 AI 服务',
        type: 'select',
        include_sources: ['chains'],
        filter_regex: '',
        exclude_regex: '',
        static_proxies: ['🚀 节点选择'],
        include_all_proxies: true,
        url: 'https://www.gstatic.com/generate_204',
        interval: 300,
        tolerance: 50,
        lazy: true,
        strategy: 'consistent-hashing',
        enabled: true,
        sort_order: 1,
        created_at: now,
      },
      {
        id: 'g_hk',
        name: '🇭🇰 香港节点',
        type: 'url-test',
        include_sources: [],
        filter_regex: 'HK|香港',
        exclude_regex: '',
        static_proxies: [],
        include_all_proxies: true,
        url: 'https://www.gstatic.com/generate_204',
        interval: 300,
        tolerance: 50,
        lazy: true,
        strategy: 'consistent-hashing',
        enabled: true,
        sort_order: 2,
        created_at: now,
      },
      {
        id: 'g_tw',
        name: '🇹🇼 台湾节点',
        type: 'url-test',
        include_sources: [],
        filter_regex: 'TW|台湾',
        exclude_regex: '',
        static_proxies: [],
        include_all_proxies: true,
        url: 'https://www.gstatic.com/generate_204',
        interval: 300,
        tolerance: 50,
        lazy: true,
        strategy: 'consistent-hashing',
        enabled: true,
        sort_order: 3,
        created_at: now,
      },
    ],
  };
}

describe('Mihomo Composer Engine', () => {
  it('filters garbage, clones chain proxy, sorts naturally, strips empty groups, and inlines deduplicated rules', () => {
    const profile = makeProfile();

    const result = composeProfile(profile, makeContext());
    assert.equal(result.issues.length, 0);

    // Check order: chains -> custom -> sub_a (HK 2 before HK 10, HK before US)
    const names = result.activeNodes.map((n) => n.proxy.name);
    assert.deepEqual(names, ['🔗 链式美国', '自建美国落地', '[A] HK 2', '[A] HK 10', '[A] US 10']);

    // Verify parsed YAML validity
    const parsed = yaml.load(result.yaml) as {
      proxies: Record<string, unknown>[];
      'proxy-groups': { name: string; proxies: string[] }[];
      rules: string[];
    };

    // Per-airport dedicated tab was auto-generated and attached to primary select group
    const airportTab = parsed['proxy-groups'].find((g) => g.name === '✈️ 机场A');
    assert.ok(airportTab);
    assert.deepEqual(airportTab.proxies, ['[A] HK 2', '[A] HK 10', '[A] US 10']);

    // Chain proxy keeps dialer-proxy and original custom node stays direct
    const chainNode = parsed.proxies.find((p) => p.name === '🔗 链式美国');
    assert.equal(chainNode?.['dialer-proxy'], '🇭🇰 香港节点');
    const origNode = parsed.proxies.find((p) => p.name === '自建美国落地');
    assert.equal(origNode?.['dialer-proxy'], undefined);

    // Empty TW group is omitted and stripped from main group references
    const groupNames = parsed['proxy-groups'].map((g) => g.name);
    assert.ok(!groupNames.includes('🇹🇼 台湾节点'));
    const mainGroup = parsed['proxy-groups'].find((g) => g.name === '🚀 节点选择')!;
    assert.ok(!mainGroup.proxies.includes('🇹🇼 台湾节点'));
    assert.ok(mainGroup.proxies.includes('✈️ 机场A'));

    // Top custom rule overrides ruleset duplicate for openai.com, and IP-CIDR gets no-resolve
    assert.deepEqual(parsed.rules, [
      'DOMAIN-SUFFIX,openai.com,DIRECT',
      'IP-CIDR,1.1.1.0/24,🤖 AI 服务,no-resolve',
      'MATCH,🚀 节点选择',
    ]);
  });

  it('respects manual node_order, pinned_keys, and excluded_keys while appending newcomers', () => {
    const profile = makeProfile({
      id: 'p2',
      name: '手动序',
      slug: 'manual',
      token: 'tok2',
      node_order: ['sub:sub_a:US 10', 'sub:sub_a:HK 10'],
      pinned_keys: ['custom:node_us'],
      excluded_keys: ['sub:sub_a:HK 2'],
    });

    const result = composeProfile(profile, makeContext());
    const activeNames = result.activeNodes.map((n) => n.proxy.name);
    // Pinned first, then manual order (US 10, HK 10), then newcomers (chain_1); HK 2 excluded
    assert.deepEqual(activeNames, ['自建美国落地', '[A] US 10', '[A] HK 10', '🔗 链式美国']);
  });

  it('breaks proxy-group cycles, prevents chain self-loop, and strips broken dialer-proxy', () => {
    const ctx = makeContext();
    // Add cyclic groups A <-> B
    ctx.proxyGroups.push(
      {
        id: 'g_cyc_a',
        name: '组A',
        type: 'select',
        include_sources: [],
        filter_regex: '',
        exclude_regex: '',
        static_proxies: ['组B'],
        include_all_proxies: false,
        url: '',
        interval: 300,
        tolerance: 50,
        lazy: true,
        strategy: 'consistent-hashing',
        enabled: true,
        sort_order: 10,
        created_at: Date.now(),
      },
      {
        id: 'g_cyc_b',
        name: '组B',
        type: 'select',
        include_sources: [],
        filter_regex: '',
        exclude_regex: '',
        static_proxies: ['组A'],
        include_all_proxies: false,
        url: '',
        interval: 300,
        tolerance: 50,
        lazy: true,
        strategy: 'consistent-hashing',
        enabled: true,
        sort_order: 11,
        created_at: Date.now(),
      },
    );
    // Add chain with invalid dialer-proxy
    ctx.chains.push({
      id: 'chain_broken',
      name: '🔗 失效链式',
      enabled: true,
      landing_key: 'custom:node_us',
      dialer_proxy: '不存在的组',
      override_json: {},
      sort_order: 2,
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    // Also add chain whose name matches HK regex while dialing HK group -> must NOT appear inside HK group
    ctx.chains.push({
      id: 'chain_hk_loop',
      name: '🔗 HK 链式防环',
      enabled: true,
      landing_key: 'custom:node_us',
      dialer_proxy: '🇭🇰 香港节点',
      override_json: {},
      sort_order: 3,
      created_at: Date.now(),
      updated_at: Date.now(),
    });

    const profile = makeProfile({
      id: 'p3',
      name: '安全测试',
      slug: 'safe',
      token: 'tok3',
      auto_sort_mode: 'none',
      aggregate_userinfo: false,
    });

    const result = composeProfile(profile, ctx);
    const parsed = yaml.load(result.yaml) as {
      proxies: Record<string, unknown>[];
      'proxy-groups': { name: string; proxies: string[] }[];
    };

    // Cloned chain node with broken dialer-proxy is safely dropped instead of silently falling back to direct landing
    const broken = parsed.proxies.find((p) => p.name === '🔗 失效链式');
    assert.equal(broken, undefined);
    assert.ok(
      !parsed['proxy-groups'].some((g) => g.proxies.includes('🔗 失效链式')),
      'dropped chain node must also be removed from proxy-groups',
    );
    assert.ok(result.issues.some((i) => i.message.includes('安全剔除该链式节点')));

    // HK group must NOT contain the chain node that dials HK group
    const hkGroup = parsed['proxy-groups'].find((g) => g.name === '🇭🇰 香港节点')!;
    assert.ok(!hkGroup.proxies.includes('🔗 HK 链式防环'));

    // Cycle A <-> B was broken
    const groupB = parsed['proxy-groups'].find((g) => g.name === '组B')!;
    assert.ok(!groupB.proxies.includes('组A'));
    assert.ok(result.issues.some((i) => i.message.includes('循环引用')));
  });

  it('breaks indirect group -> chain -> group cycle and avoids proxy/group name collision', () => {
    const ctx = makeContext();
    // Create indirect cycle: G1 -> chain_in_g1 -> G2 -> chain_in_g2 -> G1
    ctx.proxyGroups.push(
      {
        id: 'g_ind_1',
        name: '间接组1',
        type: 'select',
        include_sources: ['chains'],
        filter_regex: '链1',
        exclude_regex: '',
        static_proxies: [],
        include_all_proxies: true,
        url: '',
        interval: 300,
        tolerance: 50,
        lazy: true,
        strategy: 'consistent-hashing',
        enabled: true,
        sort_order: 20,
        created_at: Date.now(),
      },
      {
        id: 'g_ind_2',
        name: '间接组2',
        type: 'select',
        include_sources: ['chains'],
        filter_regex: '链2',
        exclude_regex: '',
        static_proxies: [],
        include_all_proxies: true,
        url: '',
        interval: 300,
        tolerance: 50,
        lazy: true,
        strategy: 'consistent-hashing',
        enabled: true,
        sort_order: 21,
        created_at: Date.now(),
      },
    );
    ctx.chains.push(
      {
        id: 'ch_ind_1',
        name: '链1',
        enabled: true,
        landing_key: 'custom:node_us',
        dialer_proxy: '间接组2',
        override_json: {},
        sort_order: 20,
        created_at: Date.now(),
        updated_at: Date.now(),
      },
      {
        id: 'ch_ind_2',
        name: '链2',
        enabled: true,
        landing_key: 'custom:node_us',
        dialer_proxy: '间接组1',
        override_json: {},
        sort_order: 21,
        created_at: Date.now(),
        updated_at: Date.now(),
      },
    );
    // Add custom node colliding with existing group name "🚀 节点选择"
    ctx.customNodes.push({
      id: 'node_collide',
      name: '🚀 节点选择',
      enabled: true,
      proxy: { name: '🚀 节点选择', type: 'trojan', server: 'c.example', port: 443, password: 'p' },
      source_uri: '',
      dialer_proxy: '',
      tags: [],
      sort_order: 22,
      created_at: Date.now(),
      updated_at: Date.now(),
    });

    const profile = makeProfile({
      id: 'p4',
      name: '间接环与命名冲突',
      slug: 'ind',
      token: 'tok4',
      auto_sort_mode: 'none',
      aggregate_userinfo: false,
    });

    const result = composeProfile(profile, ctx);
    const parsed = yaml.load(result.yaml) as {
      proxies: Record<string, unknown>[];
      'proxy-groups': { name: string; proxies: string[] }[];
    };

    // Colliding proxy name must have been suffixed so it doesn't shadow proxy-group
    assert.ok(!parsed.proxies.some((p) => p.name === '🚀 节点选择'));
    assert.ok(parsed.proxies.some((p) => p.name === '🚀 节点选择 (2)'));

    // Verify the resulting combined (group + dialer-proxy) graph is completely acyclic!
    const edges = new Map<string, string[]>();
    for (const g of parsed['proxy-groups']) edges.set(g.name, g.proxies);
    for (const p of parsed.proxies) {
      if (typeof p['dialer-proxy'] === 'string') {
        edges.set(String(p.name), [p['dialer-proxy']]);
      }
    }
    const vis = new Map<string, number>();
    const hasCycle = (u: string): boolean => {
      vis.set(u, 1);
      for (const v of edges.get(u) || []) {
        if (!edges.has(v)) continue;
        if (vis.get(v) === 1) return true;
        if (!vis.get(v) && hasCycle(v)) return true;
      }
      vis.set(u, 2);
      return false;
    };
    for (const node of edges.keys()) {
      if (!vis.get(node)) assert.equal(hasCycle(node), false, `Cycle remained at ${node}`);
    }
    assert.ok(result.issues.some((i) => i.message.includes('循环引用')));
  });

  it('strips emojis consistently across groups, dialer-proxy, and rules, and simulates rule matches & overrides', () => {
    const ctx = makeContext();
    const profile = makeProfile({
      strip_group_emoji: true,
      strip_node_emoji: true,
      force_no_resolve: true,
    });

    const composed = composeProfile(profile, ctx);
    assert.equal(composed.issues.length, 0);
    assert.ok(composed.groupNames.includes('节点选择'));
    assert.ok(composed.groupNames.includes('香港节点'));
    assert.ok(composed.groupNames.includes('机场A'));

    const parsed = yaml.load(composed.yaml) as {
      proxies: Record<string, unknown>[];
      rules: string[];
    };
    const chain = parsed.proxies.find((p) => p.name === '链式美国');
    assert.ok(chain);
    assert.equal(chain['dialer-proxy'], '香港节点');
    assert.ok(parsed.rules.includes('MATCH,节点选择'));
    assert.ok(parsed.rules.includes('IP-CIDR,1.1.1.0/24,AI 服务,no-resolve'));

    // Pipeline analysis detects shadowed openai.com rule in OpenAI ruleset (overridden by top custom rule)
    const pipeline = analyzeRulePipeline(profile, ctx);
    const rsStage = pipeline.stages.find((s) => s.name === 'OpenAI')!;
    assert.equal(rsStage.shadowedCount, 1);
    assert.ok(rsStage.shadowedSamples[0].overriddenBy.includes('自定义规则'));

    // Simulator hits top custom rule for api.openai.com -> DIRECT, and OpenAI CIDR for 1.1.1.8 -> AI 服务
    const simDomain = simulateRuleMatch(profile, 'https://api.openai.com/v1/chat', undefined, ctx);
    assert.ok(simDomain.matchedStageName.includes('自定义规则'));
    assert.equal(simDomain.target, 'DIRECT');

    const simIp = simulateRuleMatch(profile, '1.1.1.8', undefined, ctx);
    assert.equal(simIp.matchedStageName, 'OpenAI');
    assert.equal(simIp.target, 'AI 服务');
    assert.ok(simIp.routeChain.length >= 2);
  });

  it('places bottom custom rules after rulesets and supports endpoint deduplication', () => {
    const ctx = makeContext();
    // Add duplicate server:port node and bottom custom rule
    ctx.subscriptions[0].cached_nodes.push({
      name: 'HK 2 重复节点',
      type: 'trojan',
      server: 'hk2.a',
      port: 443,
      password: 'p',
    });
    ctx.customRules.push({
      id: 'cr_bottom',
      rule_type: 'DOMAIN-SUFFIX',
      payload: 'example.org',
      target: 'DIRECT',
      no_resolve: false,
      position: 'bottom',
      comment: '兜底前直连',
      enabled: true,
      sort_order: 1,
      flow_order: 200000,
      created_at: Date.now(),
    });

    const profile = makeProfile({ dedupe_nodes: true });
    const composed = composeProfile(profile, ctx);
    // Duplicate hk2.a:443 trojan node was dropped
    assert.equal(composed.activeNodes.filter((n) => n.proxy.server === 'hk2.a').length, 1);

    // Bottom custom rule appears after ruleset IP-CIDR and before MATCH
    const ipIdx = composed.finalRules.findIndex((r) => r.startsWith('IP-CIDR,1.1.1.0/24'));
    const bottomIdx = composed.finalRules.findIndex((r) => r.startsWith('DOMAIN-SUFFIX,example.org'));
    const matchIdx = composed.finalRules.findIndex((r) => r.startsWith('MATCH,'));
    assert.ok(ipIdx >= 0 && bottomIdx > ipIdx && matchIdx > bottomIdx);
  });

  it('supports profile-level node include/exclude regex and hiding custom rules for lite profiles', () => {
    const ctx = makeContext();
    const lite = makeProfile({
      include_custom_nodes: false,
      include_chains: false,
      include_custom_rules: false,
      node_include_regex: 'HK|US',
      node_exclude_regex: '10$',
    });

    const composed = composeProfile(lite, ctx);
    assert.deepEqual(
      composed.activeNodes.map((n) => n.proxy.name),
      ['[A] HK 2'],
    );
    // Top custom rule (openai.com -> DIRECT) is hidden, so openai.com comes from OpenAI ruleset
    assert.ok(!composed.finalRules.includes('DOMAIN-SUFFIX,openai.com,DIRECT'));
    assert.ok(composed.finalRules.includes('DOMAIN-SUFFIX,openai.com,🤖 AI 服务'));

    const pipeline = analyzeRulePipeline(lite, ctx);
    assert.equal(pipeline.stages.some((s) => s.kind === 'custom_rules'), false);
  });

  it('auto-excludes expired and traffic-exhausted subscriptions while keeping unlimited ones', () => {
    const ctx = makeContext();
    const nowSec = Math.floor(Date.now() / 1000);
    const futureSec = nowSec + 30 * 86400;

    // sub_a: valid future expiry
    ctx.subscriptions[0].userinfo = { upload: 100, download: 200, total: 10000, expire: futureSec };

    // sub_expired: expired yesterday (auto_exclude_expired = true)
    ctx.subscriptions.push({
      ...ctx.subscriptions[0],
      id: 'sub_expired',
      name: '过期机场',
      prefix: '[EXP] ',
      auto_exclude_expired: true,
      userinfo: { upload: 10, download: 20, total: 5000, expire: nowSec - 86400 },
      cached_nodes: [{ name: 'EXPIRED 1', type: 'trojan', server: 'exp.example', port: 443, password: 'p' }],
    });

    // sub_exhausted: traffic exhausted (upload + download >= total)
    ctx.subscriptions.push({
      ...ctx.subscriptions[0],
      id: 'sub_exhausted',
      name: '流量耗尽机场',
      prefix: '[ZERO] ',
      auto_exclude_expired: true,
      userinfo: { upload: 600, download: 400, total: 1000, expire: futureSec },
      cached_nodes: [{ name: 'ZERO 1', type: 'trojan', server: 'zero.example', port: 443, password: 'p' }],
    });

    // sub_unlimited: expire = 0 (unlimited time), should stay active
    ctx.subscriptions.push({
      ...ctx.subscriptions[0],
      id: 'sub_unlimited',
      name: '不限时机场',
      prefix: '[UNL] ',
      auto_exclude_expired: true,
      userinfo: { upload: 50, download: 50, total: 5000, expire: 0 },
      cached_nodes: [{ name: 'UNL 1', type: 'trojan', server: 'unl.example', port: 443, password: 'p' }],
    });

    const composed = composeProfile(makeProfile({ include_custom_nodes: false, include_chains: false }), ctx);
    const names = composed.activeNodes.map((n) => n.proxy.name);
    assert.ok(names.some((n) => n.startsWith('[A] ')));
    assert.ok(names.includes('[UNL] UNL 1'));
    assert.ok(!names.some((n) => n.startsWith('[EXP] ')));
    assert.ok(!names.some((n) => n.startsWith('[ZERO] ')));
    // Aggregated userinfo should exclude expired/exhausted airports
    assert.equal(composed.userinfo?.expire, futureSec);
    assert.equal(composed.userinfo?.total, 15000);
    assert.equal(composed.nextExpireAt, futureSec * 1000);

    // Turning off auto_exclude_expired retains the expired airport
    ctx.subscriptions[1].auto_exclude_expired = false;
    const composed2 = composeProfile(makeProfile({ include_custom_nodes: false, include_chains: false }), ctx);
    assert.ok(composed2.activeNodes.some((n) => n.proxy.name === '[EXP] EXPIRED 1'));

    // Millisecond expire timestamp (13-digit) is also handled properly
    ctx.subscriptions[1].auto_exclude_expired = true;
    ctx.subscriptions[1].userinfo = { upload: 10, download: 10, total: 1000, expire: Date.now() - 60_000 };
    const composed3 = composeProfile(makeProfile({ include_custom_nodes: false, include_chains: false }), ctx);
    assert.ok(!composed3.activeNodes.some((n) => n.proxy.name === '[EXP] EXPIRED 1'));
  });

  it('supports field-level recursive merge mode for profile base YAML overrides', () => {
    const ctx = makeContext();
    const routerOverride = `
allow-lan: true
find-process-mode: off
log-level: warning
dns:
  listen: 0.0.0.0:1053
  fake-ip-range: 198.19.128.1/17
  fake-ip-filter-mode: rule
sniffer: null
`;
    const composed = composeProfile(
      makeProfile({
        base_yaml_mode: 'merge',
        custom_base_yaml: routerOverride,
      }),
      ctx,
    );
    assert.equal(
      composed.issues.filter((i) => i.level === 'error').length,
      0,
    );
    const parsed = yaml.load(composed.yaml) as Record<string, any>;
    // Overridden fields
    assert.equal(parsed['allow-lan'], true);
    assert.equal(parsed['find-process-mode'], 'off');
    assert.equal(parsed['log-level'], 'warning');
    assert.equal(parsed.dns.listen, '0.0.0.0:1053');
    assert.equal(parsed.dns['fake-ip-range'], '198.19.128.1/17');
    assert.equal(parsed.dns['fake-ip-filter-mode'], 'rule');
    // Deleted via null
    assert.equal('sniffer' in parsed, false);
    // Inherited from global default base template
    assert.equal(parsed['mixed-port'], 7890);
    assert.equal(parsed.dns['enhanced-mode'], 'fake-ip');
    assert.ok(Array.isArray(parsed.dns.nameserver) && parsed.dns.nameserver.length > 0);
  });

  it('supports explicit NONE selection, per-profile custom rule exclusion, and credential-aware deduplication', () => {
    const ctx = makeContext();
    // Add two custom nodes on same host:port with DIFFERENT uuid -> strict dedupe must keep both
    ctx.customNodes.push({
      id: 'node_us_2',
      name: '自建美国账号2',
      enabled: true,
      proxy: { name: '自建美国账号2', type: 'vless', server: '1.2.3.4', port: 443, uuid: 'u2' },
      source_uri: '',
      dialer_proxy: '',
      tags: [],
      sort_order: 1,
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    // Add desktop process rule to exclude in router profile
    ctx.customRules.push({
      id: 'cr_proc',
      rule_type: 'PROCESS-NAME',
      payload: 'SimplePlanes 2.exe',
      target: 'DIRECT',
      no_resolve: false,
      position: 'top',
      comment: '',
      enabled: true,
      sort_order: 5,
      flow_order: 1005,
      created_at: Date.now(),
    });

    const composed = composeProfile(
      makeProfile({
        source_ids: ['__none__'], // Explicitly exclude all airports (custom-only)
        ruleset_ids: ['__none__'], // Explicitly exclude all remote rulesets
        include_chains: false,
        excluded_custom_rule_ids: ['cr_proc'],
        dedupe_nodes: true,
      }),
      ctx,
    );

    const names = composed.activeNodes.map((n) => n.proxy.name);
    // No airport nodes included, both distinct-UUID custom nodes preserved
    assert.ok(!names.some((n) => n.startsWith('[A] ')));
    assert.ok(names.includes('自建美国落地'));
    assert.ok(names.includes('自建美国账号2'));
    // Excluded custom rule and remote rulesets are absent, other custom rules stay
    assert.ok(!composed.finalRules.some((r) => r.includes('SimplePlanes 2.exe')));
    assert.ok(!composed.finalRules.some((r) => r.includes('1.1.1.0/24')));
    assert.ok(composed.finalRules.some((r) => r.includes('openai.com')));
  });

  it('evaluates tri-state simulation for logical AND/OR/NOT, port, network, and DOMAIN-WILDCARD rules', () => {
    const ctx = makeContext();
    const now = Date.now();
    ctx.customRules = [
      {
        id: 'cr_quic',
        rule_type: 'AND',
        payload: '((NETWORK,udp),(DST-PORT,443))',
        target: 'REJECT',
        no_resolve: false,
        position: 'top',
        comment: '禁用 QUIC',
        enabled: true,
        sort_order: 0,
        flow_order: 100,
        created_at: now,
      },
      {
        id: 'cr_stun',
        rule_type: 'DOMAIN-WILDCARD',
        payload: 'stun.*.*',
        target: 'DIRECT',
        no_resolve: false,
        position: 'top',
        comment: 'STUN',
        enabled: true,
        sort_order: 1,
        flow_order: 200,
        created_at: now,
      },
      {
        id: 'cr_mail',
        rule_type: 'DST-PORT',
        payload: '465/587/993',
        target: 'DIRECT',
        no_resolve: false,
        position: 'top',
        comment: '邮件端口',
        enabled: true,
        sort_order: 2,
        flow_order: 300,
        created_at: now,
      },
    ];
    const prof = makeProfile();

    // 1. udp://youtube.com:443 matches AND((NETWORK,udp),(DST-PORT,443)) -> REJECT
    const quicSim = simulateRuleMatch(prof, 'udp://youtube.com:443', undefined, ctx);
    assert.equal(quicSim.target, 'REJECT');
    assert.equal(quicSim.network, 'udp');
    assert.equal(quicSim.port, 443);

    // 2. tcp://openai.com:443 definitively misses AND(udp,443) (not uncertain!) and hits openai ruleset
    const tcpSim = simulateRuleMatch(prof, 'tcp://openai.com:443', undefined, ctx);
    assert.equal(tcpSim.target, '🤖 AI 服务');
    assert.equal(
      (tcpSim.uncertainRules || []).some((u) => u.rule.includes('AND,')),
      false,
    );

    // 3. Plain openai.com without network/port marks AND(udp,443) as uncertain while still hitting openai ruleset
    const plainSim = simulateRuleMatch(prof, 'openai.com', undefined, ctx);
    assert.equal(plainSim.target, '🤖 AI 服务');
    assert.ok((plainSim.uncertainRules || []).some((u) => u.rule.includes('AND,')));

    // 4. DOMAIN-WILDCARD stun.*.* matches 3-label stun.qq.com but not 4-label a.stun.qq.com
    const stunHit = simulateRuleMatch(prof, 'stun.qq.com', { network: 'tcp', port: 3478 }, ctx);
    assert.equal(stunHit.target, 'DIRECT');
    assert.ok(stunHit.matchedRule.includes('DOMAIN-WILDCARD,stun.*.*'));

    const stunMiss = simulateRuleMatch(prof, 'a.stun.qq.com', { network: 'tcp', port: 3478 }, ctx);
    assert.notEqual(stunMiss.matchedRule, stunHit.matchedRule);

    // 5. host:port extraction hits DST-PORT 465/587/993
    const mailSim = simulateRuleMatch(prof, 'smtp.gmail.com:587', { network: 'tcp' }, ctx);
    assert.equal(mailSim.target, 'DIRECT');
    assert.equal(mailSim.port, 587);
  });

  it('falls back to unique node fingerprint when airport renames nodes, while refusing ambiguous duplicates', () => {
    const ctx = makeContext();
    const sub = ctx.subscriptions[0];
    const hk2Orig = sub.cached_nodes.find((n) => n.name === 'HK 2')!;
    const us10Orig = sub.cached_nodes.find((n) => n.name === 'US 10')!;

    // Record historical fingerprints before airport renames its nodes
    sub.node_fingerprints = {
      [hk2Orig.name]: computeNodeFingerprint(sub.id, hk2Orig),
      [us10Orig.name]: computeNodeFingerprint(sub.id, us10Orig),
      'SG Ambiguous': computeNodeFingerprint(sub.id, {
        name: 'SG Ambiguous',
        type: 'trojan',
        server: 'dup.example.com',
        port: 443,
        password: 'same',
      }),
    };

    // Simulate airport renaming HK 2 & US 10, plus adding two ambiguous nodes sharing identical params
    sub.cached_nodes = [
      { ...hk2Orig, name: 'HK 2 | 2x' },
      { ...us10Orig, name: 'US 10 | IPLC' },
      { name: 'SG Dup A', type: 'trojan', server: 'dup.example.com', port: 443, password: 'same' },
      { name: 'SG Dup B', type: 'trojan', server: 'dup.example.com', port: 443, password: 'same' },
    ];

    // Add a chain bound to the OLD airport node name 'US 10'
    ctx.chains.push({
      id: 'ch_us_rename',
      name: '🔗 链式→改名美国',
      enabled: true,
      landing_key: `sub:${sub.id}:US 10`,
      dialer_proxy: '🚀 节点选择',
      override_json: {},
      sort_order: 2,
      created_at: Date.now(),
      updated_at: Date.now(),
    });

    const composed = composeProfile(
      makeProfile({
        excluded_keys: [`sub:${sub.id}:HK 2`, `sub:${sub.id}:SG Ambiguous`],
        pinned_keys: [`sub:${sub.id}:US 10`],
        node_order: [`sub:${sub.id}:US 10`, 'custom:node_us'],
      }),
      ctx,
    );

    const activeNames = composed.activeNodes.map((n) => n.proxy.name);
    // 1. Renamed HK 2 still excluded via unique fingerprint fallback
    assert.ok(!activeNames.some((n) => n.includes('HK 2 | 2x')));
    // 2. Renamed US 10 still pinned to index 0
    assert.equal(activeNames[0], '[A] US 10 | IPLC');
    // 3. Chain bound to old US 10 name still resolves the renamed landing node
    assert.ok(activeNames.includes('🔗 链式→改名美国'));
    // 4. Ambiguous duplicate fingerprint nodes are NOT blindly excluded
    assert.ok(activeNames.includes('[A] SG Dup A'));
    assert.ok(activeNames.includes('[A] SG Dup B'));
  });

  it('hardens node-name dialer-proxy rewrite, case-sensitive REGEX dedupe, and IP-CIDR domain unknown state', () => {
    const ctx = makeContext();
    // Custom relay node with emoji, and a chain referencing the node by its original name
    ctx.customNodes.push({
      id: 'node_relay',
      name: '🇭🇰 中转机',
      enabled: true,
      proxy: { name: '🇭🇰 中转机', type: 'trojan', server: 'relay.example', port: 443, password: 'r' },
      source_uri: '',
      dialer_proxy: '',
      tags: [],
      sort_order: 2,
      created_at: Date.now(),
      updated_at: Date.now(),
    });
    ctx.chains[0].dialer_proxy = '🇭🇰 中转机';

    // Two DOMAIN-REGEX rules differing only by case must NOT be collapsed by dedupe
    ctx.customRules.push(
      {
        id: 'cr_re1',
        rule_type: 'DOMAIN-REGEX',
        payload: '^Api\\.Example\\.com$',
        target: 'DIRECT',
        no_resolve: false,
        position: 'top',
        comment: '',
        enabled: true,
        sort_order: 5,
        flow_order: 50,
        created_at: Date.now(),
      },
      {
        id: 'cr_re2',
        rule_type: 'DOMAIN-REGEX',
        payload: '^api\\.example\\.com$',
        target: 'DIRECT',
        no_resolve: false,
        position: 'top',
        comment: '',
        enabled: true,
        sort_order: 6,
        flow_order: 60,
        created_at: Date.now(),
      },
      // Non-no-resolve IP-CIDR before MATCH should surface as unknown on domain queries
      {
        id: 'cr_ip_no_nr',
        rule_type: 'IP-CIDR',
        payload: '10.99.0.0/16',
        target: 'DIRECT',
        no_resolve: false,
        position: 'top',
        comment: '',
        enabled: true,
        sort_order: 7,
        flow_order: 70,
        created_at: Date.now(),
      },
      // SRC-PORT should be unknown even if destination port is given
      {
        id: 'cr_src_port',
        rule_type: 'SRC-PORT',
        payload: '443',
        target: 'REJECT',
        no_resolve: false,
        position: 'top',
        comment: '',
        enabled: true,
        sort_order: 8,
        flow_order: 80,
        created_at: Date.now(),
      },
    );

    const profile = makeProfile({ strip_node_emoji: true, strip_group_emoji: true });
    const composed = composeProfile(profile, ctx);
    const parsed = yaml.load(composed.yaml) as {
      proxies: Record<string, unknown>[];
      rules: string[];
    };

    // Emoji stripped on node AND rewritten on chain's dialer-proxy referencing that node name
    const chainProxy = parsed.proxies.find((p) => String(p.name).includes('链式美国'));
    assert.ok(chainProxy);
    assert.equal(chainProxy['dialer-proxy'], '中转机');

    // Both case-distinct DOMAIN-REGEX rules preserved
    assert.ok(parsed.rules.includes('DOMAIN-REGEX,^Api\\.Example\\.com$,DIRECT'));
    assert.ok(parsed.rules.includes('DOMAIN-REGEX,^api\\.example\\.com$,DIRECT'));

    // Tri-state simulator marks non-no-resolve IP-CIDR and SRC-PORT as unknown for domain:443
    const sim = simulateRuleMatch(profile, 'unknown.app:443', undefined, ctx);
    assert.equal(sim.queryType, 'domain');
    assert.ok(sim.uncertainRules?.some((u) => u.rule.startsWith('IP-CIDR,10.99.0.0/16')));
    assert.ok(sim.uncertainRules?.some((u) => u.rule.startsWith('SRC-PORT,443')));
  });
});
