export const DEFAULT_BASE_TEMPLATE_YAML = `# Mihomo (Clash Meta) 基础模板
# proxies / proxy-groups / rules 会由 SubForge 自动生成并注入
mixed-port: 7890
allow-lan: false
bind-address: "*"
mode: rule
log-level: info
ipv6: false
unified-delay: true
tcp-concurrent: true
find-process-mode: strict
global-client-fingerprint: chrome

profile:
  store-selected: true
  store-fake-ip: true

sniffer:
  enable: true
  force-dns-mapping: true
  parse-pure-ip: true
  override-destination: false
  sniff:
    HTTP:
      ports: [80, 8080-8880]
      override-destination: true
    TLS:
      ports: [443, 8443]
    QUIC:
      ports: [443, 8443]

dns:
  enable: true
  listen: 0.0.0.0:1053
  ipv6: false
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  fake-ip-filter:
    - "*.lan"
    - "*.local"
    - "localhost.ptlogin2.qq.com"
    - "+.stun.*.*"
    - "+.stun.*.*.*"
    - "time.*.com"
    - "ntp.*.com"
    - "+.msftconnecttest.com"
    - "+.msftncsi.com"
  default-nameserver:
    - 223.5.5.5
    - 119.29.29.29
  proxy-server-nameserver:
    - https://dns.alidns.com/dns-query
    - https://doh.pub/dns-query
  direct-nameserver:
    - https://dns.alidns.com/dns-query
    - https://doh.pub/dns-query
  nameserver:
    - https://dns.alidns.com/dns-query
    - https://doh.pub/dns-query
`;

export const DEFAULT_EXCLUDE_REGEX =
  '剩余流量|已用流量|流量重置|流量查询|套餐到期|过期时间|距离下次重置|官网|失联|防失联|群组|频道|通知|维护中|邀请|客服|教程|客户端|Expire|Traffic|Reset';

export interface DefaultRulesetSeed {
  name: string;
  url: string;
  target: string;
  format: 'auto' | 'classical' | 'domain' | 'ipcidr' | 'list';
  enabled: boolean;
  no_resolve: boolean;
}

export const DEFAULT_RULESETS: DefaultRulesetSeed[] = [
  {
    name: '局域网直连 (Lan)',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/Lan/Lan.yaml',
    target: 'DIRECT',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: '广告拦截精简 (AdBlock)',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/AdvertisingLite/AdvertisingLite.yaml',
    target: 'REJECT',
    format: 'classical',
    enabled: false,
    no_resolve: true,
  },
  {
    name: 'OpenAI',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/OpenAI/OpenAI.yaml',
    target: '🤖 AI 服务',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: 'Claude',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/Claude/Claude.yaml',
    target: '🤖 AI 服务',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: 'Gemini',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/Gemini/Gemini.yaml',
    target: '🤖 AI 服务',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: 'GitHub',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/GitHub/GitHub.yaml',
    target: '🚀 节点选择',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: 'Telegram',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/Telegram/Telegram.yaml',
    target: '📲 电报消息',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: 'YouTube',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/YouTube/YouTube.yaml',
    target: '📹 油管视频',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: 'Google',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/Google/Google.yaml',
    target: '🚀 节点选择',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: 'Apple 直连',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/Apple/Apple.yaml',
    target: 'DIRECT',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: '国内常用直连 (China)',
    url: 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/China/China.yaml',
    target: 'DIRECT',
    format: 'classical',
    enabled: true,
    no_resolve: true,
  },
  {
    name: '国内 IP 段 (CN CIDR)',
    url: 'https://raw.githubusercontent.com/Loyalsoldier/clash-rules/release/cncidr.txt',
    target: 'DIRECT',
    format: 'ipcidr',
    enabled: true,
    no_resolve: true,
  },
];

export interface DefaultGroupSeed {
  name: string;
  type: 'select' | 'url-test' | 'fallback' | 'load-balance';
  static_proxies: string[];
  include_all_proxies: boolean;
  include_sources: string[];
  filter_regex: string;
  exclude_regex: string;
}

export const DEFAULT_PROXY_GROUPS: DefaultGroupSeed[] = [
  {
    name: '🚀 节点选择',
    type: 'select',
    static_proxies: [
      '♻️ 自动选择',
      '🔗 链式落地',
      '🇭🇰 香港节点',
      '🇹🇼 台湾节点',
      '🇯🇵 日本节点',
      '🇸🇬 新加坡节点',
      '🇺🇸 美国节点',
      'DIRECT',
    ],
    include_all_proxies: true,
    include_sources: [],
    filter_regex: '',
    exclude_regex: '',
  },
  {
    name: '♻️ 自动选择',
    type: 'url-test',
    static_proxies: [],
    include_all_proxies: true,
    include_sources: [],
    filter_regex: '',
    exclude_regex: '',
  },
  {
    name: '🤖 AI 服务',
    type: 'select',
    static_proxies: [
      '🔗 链式落地',
      '🇺🇸 美国节点',
      '🇯🇵 日本节点',
      '🇸🇬 新加坡节点',
      '🇹🇼 台湾节点',
      '🚀 节点选择',
    ],
    include_all_proxies: false,
    include_sources: [],
    filter_regex: '',
    exclude_regex: '',
  },
  {
    name: '🔗 链式落地',
    type: 'select',
    static_proxies: [],
    include_all_proxies: true,
    include_sources: ['chains'],
    filter_regex: '',
    exclude_regex: '',
  },
  {
    name: '📲 电报消息',
    type: 'select',
    static_proxies: [
      '🚀 节点选择',
      '🇸🇬 新加坡节点',
      '🇭🇰 香港节点',
      '🇯🇵 日本节点',
      '🇺🇸 美国节点',
      '♻️ 自动选择',
    ],
    include_all_proxies: false,
    include_sources: [],
    filter_regex: '',
    exclude_regex: '',
  },
  {
    name: '📹 油管视频',
    type: 'select',
    static_proxies: [
      '🚀 节点选择',
      '🇭🇰 香港节点',
      '🇹🇼 台湾节点',
      '🇯🇵 日本节点',
      '🇸🇬 新加坡节点',
      '🇺🇸 美国节点',
      '♻️ 自动选择',
    ],
    include_all_proxies: false,
    include_sources: [],
    filter_regex: '',
    exclude_regex: '',
  },
  {
    name: '🇭🇰 香港节点',
    type: 'url-test',
    static_proxies: [],
    include_all_proxies: true,
    include_sources: [],
    filter_regex: '香港|港|\\bHK\\b|Hong\\s?Kong|🇭🇰',
    exclude_regex: '',
  },
  {
    name: '🇹🇼 台湾节点',
    type: 'url-test',
    static_proxies: [],
    include_all_proxies: true,
    include_sources: [],
    filter_regex: '台湾|台北|\\bTW\\b|Taiwan|🇹🇼',
    exclude_regex: '',
  },
  {
    name: '🇯🇵 日本节点',
    type: 'url-test',
    static_proxies: [],
    include_all_proxies: true,
    include_sources: [],
    filter_regex: '日本|东京|大阪|\\bJP\\b|Japan|Tokyo|Osaka|🇯🇵',
    exclude_regex: '',
  },
  {
    name: '🇸🇬 新加坡节点',
    type: 'url-test',
    static_proxies: [],
    include_all_proxies: true,
    include_sources: [],
    filter_regex: '新加坡|狮城|\\bSG\\b|Singapore|🇸🇬',
    exclude_regex: '',
  },
  {
    name: '🇺🇸 美国节点',
    type: 'url-test',
    static_proxies: [],
    include_all_proxies: true,
    include_sources: [],
    filter_regex: '美国|洛杉矶|硅谷|西雅图|圣何塞|\\bUS\\b|\\bUSA\\b|United\\s?States|America|🇺🇸',
    exclude_regex: '',
  },
];
