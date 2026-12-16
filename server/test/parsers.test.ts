import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_EXCLUDE_REGEX } from '../src/db/defaults.js';
import { parseRulesetContent, validateCustomRuleInput } from '../src/parsers/ruleset.js';
import { parseSubconverterIni } from '../src/parsers/subconverterIni.js';
import { parseSubscriptionContent, parseUserinfoHeader } from '../src/parsers/subscription.js';
import { parseProxyUri, proxyToUri } from '../src/parsers/uri.js';
import { applyGithubMirror, assertSafeFetchTarget, isPrivateOrReservedIp } from '../src/services/fetcher.js';

describe('URI & Subscription Parsers', () => {
  it('parses VLESS Reality URI and round-trips cleanly', () => {
    const uri =
      'vless://11111111-2222-3333-4444-555555555555@us.example.com:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=pubKey123&sid=abcd&type=tcp#%E7%BE%8E%E5%9B%BD%E8%90%BD%E5%9C%B0';
    const node = parseProxyUri(uri);
    assert.ok(node);
    assert.equal(node.type, 'vless');
    assert.equal(node.name, '美国落地');
    assert.equal(node.server, 'us.example.com');
    assert.equal(node.port, 443);
    assert.equal(node.flow, 'xtls-rprx-vision');
    assert.equal(node.servername, 'www.microsoft.com');
    assert.equal(node['client-fingerprint'], 'chrome');
    assert.deepEqual(node['reality-opts'], { 'public-key': 'pubKey123', 'short-id': 'abcd' });

    const roundTrip = proxyToUri(node);
    assert.ok(roundTrip?.startsWith('vless://'));
    const reparsed = parseProxyUri(roundTrip!);
    assert.equal(reparsed?.name, '美国落地');
    assert.deepEqual(reparsed?.['reality-opts'], node['reality-opts']);
  });

  it('parses Hysteria2, Shadowsocks SIP002, VMess, Trojan, TUIC, AnyTLS', () => {
    const hy2 = parseProxyUri(
      'hy2://secretPass@jp.example.com:8443?sni=jp.example.com&obfs=salamander&obfs-password=obfs123&insecure=1#JP-Hy2',
    );
    assert.ok(hy2);
    assert.equal(hy2.type, 'hysteria2');
    assert.equal(hy2.obfs, 'salamander');
    assert.equal(hy2['obfs-password'], 'obfs123');
    assert.equal(hy2['skip-cert-verify'], true);

    const ssUser = Buffer.from('aes-256-gcm:myPass123').toString('base64');
    const ss = parseProxyUri(`ss://${ssUser}@hk.example.com:8388#HK-SS`);
    assert.ok(ss);
    assert.equal(ss.type, 'ss');
    assert.equal(ss.cipher, 'aes-256-gcm');
    assert.equal(ss.password, 'myPass123');

    const vmessPayload = Buffer.from(
      JSON.stringify({
        v: '2',
        ps: 'SG-VMess',
        add: 'sg.example.com',
        port: '443',
        id: 'aaaa-bbbb',
        aid: '0',
        net: 'ws',
        path: '/ws',
        host: 'cdn.example.com',
        tls: 'tls',
      }),
    ).toString('base64');
    const vmess = parseProxyUri(`vmess://${vmessPayload}`);
    assert.ok(vmess);
    assert.equal(vmess.type, 'vmess');
    assert.equal(vmess.network, 'ws');
    assert.equal(vmess.tls, true);

    const trojan = parseProxyUri('trojan://trPass@tw.example.com:443?sni=tw.example.com#TW-Trojan');
    assert.ok(trojan);
    assert.equal(trojan.type, 'trojan');
    assert.equal(trojan.sni, 'tw.example.com');

    const tuic = parseProxyUri('tuic://uuid1:pass1@eu.example.com:443?congestion_control=bbr#EU-TUIC');
    assert.ok(tuic);
    assert.equal(tuic.type, 'tuic');
    assert.equal(tuic['congestion-controller'], 'bbr');

    const anytls = parseProxyUri('anytls://pass2@us2.example.com:443?sni=us2.example.com#US-AnyTLS');
    assert.ok(anytls);
    assert.equal(anytls.type, 'anytls');
  });

  it('auto-detects Clash YAML and Base64 subscriptions', () => {
    const yamlSub = `
proxies:
  - name: HK 01
    type: ss
    server: 1.1.1.1
    port: 443
    cipher: aes-128-gcm
    password: pass
`;
    const resYaml = parseSubscriptionContent(yamlSub);
    assert.equal(resYaml.detectedFormat, 'clash-yaml');
    assert.equal(resYaml.nodes.length, 1);

    const b64 = Buffer.from('trojan://p@2.2.2.2:443#JP01\ntrojan://p@3.3.3.3:443#US01').toString('base64');
    const resB64 = parseSubscriptionContent(b64);
    assert.equal(resB64.detectedFormat, 'base64');
    assert.equal(resB64.nodes.length, 2);
  });

  it('parses Subscription-Userinfo header', () => {
    const info = parseUserinfoHeader('upload=1024; download=2048; total=102400; expire=1799999999');
    assert.deepEqual(info, {
      upload: 1024,
      download: 2048,
      total: 102400,
      expire: 1799999999,
    });
  });

  it('parses classical, domain, and ipcidr rulesets cleanly', () => {
    const classical = `
payload:
  - DOMAIN-SUFFIX,openai.com
  - IP-CIDR,1.2.3.0/24,no-resolve
  - DOMAIN-SUFFIX,openai.com
`;
    assert.deepEqual(parseRulesetContent(classical, 'classical'), [
      'DOMAIN-SUFFIX,openai.com',
      'IP-CIDR,1.2.3.0/24',
    ]);

    const domains = `
payload:
  - '+.qq.com'
  - 'www.baidu.com'
`;
    assert.deepEqual(parseRulesetContent(domains, 'domain'), [
      'DOMAIN-SUFFIX,qq.com',
      'DOMAIN,www.baidu.com',
    ]);

    const cidrs = `
payload:
  - '1.0.1.0/24'
  - '2400::/32'
  - 'cafe'
  - '1.2.3.4/33'
`;
    assert.deepEqual(parseRulesetContent(cidrs, 'ipcidr'), [
      'IP-CIDR,1.0.1.0/24',
      'IP-CIDR6,2400::/32',
    ]);

    const listText = `
+.example.com
1.2.3.0/24
DOMAIN-KEYWORD,claude
`;
    assert.deepEqual(parseRulesetContent(listText, 'list'), [
      'DOMAIN-SUFFIX,example.com',
      'IP-CIDR,1.2.3.0/24',
      'DOMAIN-KEYWORD,claude',
    ]);
  });

  it('rewrites GitHub URLs for both /gh/ gateway and ghproxy prefixes', () => {
    const raw = 'https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/rule/Clash/OpenAI/OpenAI.yaml';
    assert.equal(
      applyGithubMirror(raw, 'https://mirror.example.com/gh/'),
      'https://mirror.example.com/gh/blackmatrix7/ios_rule_script/raw/master/rule/Clash/OpenAI/OpenAI.yaml',
    );
    assert.equal(
      applyGithubMirror(raw, 'https://ghfast.top/'),
      `https://ghfast.top/${raw}`,
    );
  });

  it('round-trips WireGuard URI and blocks private/metadata SSRF targets', async () => {
    const wgUri =
      'wireguard://privKey123@wg.example.com:51820?publickey=pubKey456&address=10.0.0.2/32&mtu=1280#WG-Node';
    const wg = parseProxyUri(wgUri);
    assert.ok(wg);
    assert.equal(wg.type, 'wireguard');
    const exported = proxyToUri(wg);
    assert.ok(exported?.startsWith('wireguard://'));
    const reparsed = parseProxyUri(exported!);
    assert.equal(reparsed?.['public-key'], 'pubKey456');

    // SSRF IP classification
    assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
    assert.equal(isPrivateOrReservedIp('10.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('172.16.0.1'), true);
    assert.equal(isPrivateOrReservedIp('192.168.1.1'), true);
    assert.equal(isPrivateOrReservedIp('100.64.0.1'), true);
    assert.equal(isPrivateOrReservedIp('::1'), true);
    assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('fc00::1'), true);
    assert.equal(isPrivateOrReservedIp('fe80::1'), true);
    assert.equal(isPrivateOrReservedIp('64:ff9b::127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('2002:7f00:0001::1'), true);
    assert.equal(isPrivateOrReservedIp('1.1.1.1'), false);
    assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);

    // WireGuard without publickey must be rejected
    assert.equal(parseProxyUri('wireguard://privKey@wg.example.com:51820#NoPub'), null);

    // SSRF target rejection
    await assert.rejects(() => assertSafeFetchTarget('http://127.0.0.1:9487/api/profiles', false));
    await assert.rejects(() => assertSafeFetchTarget('http://169.254.169.254/latest/meta-data/', true));
    await assert.rejects(() => assertSafeFetchTarget('http://localhost/admin', false));
    await assert.rejects(() => assertSafeFetchTarget('http://[::1]:8080/', false));
    await assert.doesNotReject(() => assertSafeFetchTarget('https://1.1.1.1/sub', false));
  });

  it('parses subconverter .ini with exact interleaved order, groups, and .mrs -> .yaml conversion', () => {
    const content = `
[custom]
ruleset=全球直连,[]GEOSITE,private
ruleset=全球直连,clash-domain:https://testingcf.jsdelivr.net/gh/Aethersailor/Custom_OpenClash_Rules@main/rule/Custom_Direct_Domain.mrs,28800
ruleset=全球直连,[]DST-PORT,53
ruleset=广告轻,https://testingcf.jsdelivr.net/gh/ACL4SSR/ACL4SSR@master/Clash/BanAD.list,86400
ruleset=REJECT,[]AND,((NETWORK,UDP),(DST-PORT,443))
ruleset=AI服务,[]GEOSITE,openai
ruleset=全球直连,clash-ipcidr:https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geoip/cn.mrs,86400
ruleset=全球直连,[]GEOIP,cn
ruleset=非标端口,[]DST-PORT,1-79
ruleset=漏网之鱼,[]FINAL

custom_proxy_group=手动选择\`select\`[]自动选择\`.*
custom_proxy_group=自动选择\`url-test\`.*\`http://www.gstatic.com/generate_204\`300,,50
custom_proxy_group=AI服务\`select\`[]手动选择\`[]自动选择\`.*
custom_proxy_group=非标端口\`select\`[]手动选择\`[]全球直连\`.*
custom_proxy_group=漏网之鱼\`select\`[]手动选择\`[]全球直连\`.*
custom_proxy_group=广告轻\`select\`[]REJECT\`[]DIRECT
custom_proxy_group=全球直连\`select\`[]DIRECT
`;
    const parsed = parseSubconverterIni(content);

    assert.equal(parsed.groups.length, 7);
    assert.equal(parsed.finalTarget, '漏网之鱼');

    const rulesets = parsed.flowItems.filter((i) => i.kind === 'ruleset');
    const customRules = parsed.flowItems.filter((i) => i.kind === 'custom_rule');
    assert.equal(rulesets.length, 3);
    assert.equal(customRules.length, 6);

    const quicRule = customRules.find((r) => r.rule_type === 'AND');
    assert.ok(quicRule);
    assert.equal(quicRule.payload, '((NETWORK,UDP),(DST-PORT,443))');
    assert.equal(quicRule.target, 'REJECT');

    // Logical rule validation catches unbalanced parentheses
    assert.equal(validateCustomRuleInput('AND', '((NETWORK,UDP),(DST-PORT,443))', 'REJECT'), null);
    assert.ok(validateCustomRuleInput('AND', '((NETWORK,UDP)', 'REJECT'));

    // Tightened DEFAULT_EXCLUDE_REGEX filters info placeholders without false-positiving on real nodes
    const excRe = new RegExp(DEFAULT_EXCLUDE_REGEX, 'i');
    assert.equal(excRe.test('剩余流量：91.7 GB'), true);
    assert.equal(excRe.test('距离下次重置剩余：5 天'), true);
    assert.equal(excRe.test('套餐到期：2026-12-12'), true);
    assert.equal(excRe.test('🇯🇵 日本 · CDN（备用，联通快乐机） · 流量紧张'), false);

    // Every .mrs URL was converted to .yaml text equivalent on raw.githubusercontent.com
    const cnIpRs = rulesets.find((r) => r.url.includes('MetaCubeX/meta-rules-dat'));
    assert.ok(cnIpRs);
    assert.equal(
      cnIpRs.url,
      'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.yaml',
    );
    assert.equal(cnIpRs.format, 'ipcidr');
    assert.equal(cnIpRs.no_resolve, false);

    // Verify interleaved ordering: cn.yaml comes BEFORE non-standard port DST-PORT,1-79
    const cnIdx = parsed.flowItems.findIndex(
      (i) => i.kind === 'ruleset' && i.url.includes('MetaCubeX/meta-rules-dat'),
    );
    const nonStdIdx = parsed.flowItems.findIndex(
      (i) => i.kind === 'custom_rule' && i.rule_type === 'DST-PORT' && i.payload === '1-79',
    );
    assert.ok(cnIdx >= 0 && nonStdIdx > cnIdx);
  });

  it('rejects invalid ports/URIs and preserves commas in regex rules', () => {
    // Reject port 0, negative, float, >65535, and NaN in subscription YAML
    const dirtyYaml = `
proxies:
  - { name: valid, type: trojan, server: ok.example, port: 443, password: p }
  - { name: zero, type: trojan, server: z.example, port: 0, password: p }
  - { name: neg, type: trojan, server: n.example, port: -1, password: p }
  - { name: big, type: trojan, server: b.example, port: 70000, password: p }
  - { name: float, type: trojan, server: f.example, port: 443.5, password: p }
  - { name: nan, type: trojan, server: x.example, port: .nan, password: p }
`;
    const subNodes = parseSubscriptionContent(dirtyYaml).nodes;
    assert.deepEqual(
      subNodes.map((n) => n.name),
      ['valid'],
    );

    // Preserve commas inside regex quantifiers when normalizing rulesets
    const rsText = `
payload:
  - 'DOMAIN-REGEX,^a{1,3}\\.example\\.com$'
  - 'PROCESS-NAME-REGEX,^app[0-9]{1,2}\\.exe$'
`;
    const normalized = parseRulesetContent(rsText, 'classical');
    assert.deepEqual(normalized, [
      'DOMAIN-REGEX,^a{1,3}\\.example\\.com$',
      'PROCESS-NAME-REGEX,^app[0-9]{1,2}\\.exe$',
    ]);

    // URI boundary validation: vmess bad aid, tuic missing password, wireguard missing address / bad mtu
    const badAidVmess =
      'vmess://' +
      Buffer.from(
        JSON.stringify({ v: '2', ps: 'vm', add: '1.2.3.4', port: '443', id: 'u1', aid: 'abc' }),
      ).toString('base64');
    const vmNode = parseProxyUri(badAidVmess);
    assert.equal(vmNode?.alterId, 0);

    assert.equal(parseProxyUri('tuic://uuid-only@tuic.example:443#NoPass'), null);
    assert.equal(
      parseProxyUri('wireguard://privKey@wg.example:51820/?publickey=pubKey#NoAddr'),
      null,
    );
    const wgBadMtu = parseProxyUri(
      'wireguard://privKey@wg.example:51820/?publickey=pubKey&address=10.0.0.2/32&mtu=abc#BadMtu',
    );
    assert.ok(wgBadMtu);
    assert.equal(wgBadMtu.mtu, undefined);

    // Round-trip Hysteria2 / TUIC / AnyTLS extended options (alpn, up/down, udp_relay_mode, fp)
    const hy2Uri =
      'hysteria2://pass@hy2.example:443/?sni=hy2.example&alpn=h3&upmbps=50&downmbps=200&insecure=1#HY2';
    const hy2Node = parseProxyUri(hy2Uri);
    assert.ok(hy2Node);
    const hy2RoundTrip = parseProxyUri(proxyToUri(hy2Node)!);
    assert.deepEqual(hy2RoundTrip?.alpn, ['h3']);
    assert.equal(hy2RoundTrip?.up, '50');
    assert.equal(hy2RoundTrip?.down, '200');

    const tuicUri =
      'tuic://11111111-1111-1111-1111-111111111111:secret@tuic.example:443/?sni=tuic.example&alpn=h3&udp_relay_mode=native&reduce_rtt=1#TUIC';
    const tuicNode = parseProxyUri(tuicUri);
    assert.ok(tuicNode);
    const tuicRoundTrip = parseProxyUri(proxyToUri(tuicNode)!);
    assert.deepEqual(tuicRoundTrip?.alpn, ['h3']);
    assert.equal(tuicRoundTrip?.['udp-relay-mode'], 'native');
    assert.equal(tuicRoundTrip?.['reduce-rtt'], true);

    const anytlsUri = 'anytls://pass@any.example:443/?sni=any.example&fp=chrome&alpn=h2,http/1.1#Any';
    const anyNode = parseProxyUri(anytlsUri);
    assert.ok(anyNode);
    const anyRoundTrip = parseProxyUri(proxyToUri(anyNode)!);
    assert.equal(anyRoundTrip?.['client-fingerprint'], 'chrome');
    assert.deepEqual(anyRoundTrip?.alpn, ['h2', 'http/1.1']);

    // Base64-encoded Clash YAML subscription is decoded properly
    const b64Clash = Buffer.from(
      'proxies:\n  - { name: B64YAML, type: trojan, server: y.example, port: 443, password: pw }\n',
    ).toString('base64');
    const b64ClashParsed = parseSubscriptionContent(b64Clash);
    assert.equal(b64ClashParsed.nodes.length, 1);
    assert.equal(b64ClashParsed.nodes[0].name, 'B64YAML');

    // HTTPS proxy preserves TLS on round-trip and does not force udp:true
    const httpsNode = parseProxyUri('https://user:pass@proxy.example:8443#TLSProxy');
    assert.ok(httpsNode);
    assert.equal(httpsNode.tls, true);
    assert.equal(httpsNode.udp, undefined);
    const httpsExport = proxyToUri(httpsNode);
    assert.ok(httpsExport?.startsWith('https://'));

    // WireGuard URI with raw '/' in base64 private key parses cleanly
    const wgSlash = parseProxyUri(
      'wireguard://abc/def+ghi=@wg.example:51820/?publickey=pub123&address=10.0.0.2/32#WGSlash',
    );
    assert.ok(wgSlash);
    assert.equal(wgSlash['private-key'], 'abc/def+ghi=');

    // Reject broken logic rule "(A),(B)" (not wrapped in outer parens) and preserve INI regex commas
    assert.equal(parseRulesetContent('AND,(NETWORK,UDP),(DST-PORT,443)', 'classical').length, 0);
    const iniRegex = parseSubconverterIni(
      '[custom]\nruleset=DIRECT,[]DOMAIN-REGEX,^foo[0-9]{1,3}\\.bar\\.com$\n',
    );
    assert.equal(iniRegex.flowItems.length, 1);
    assert.equal(
      iniRegex.flowItems[0].kind === 'custom_rule' ? iniRegex.flowItems[0].payload : '',
      '^foo[0-9]{1,3}\\.bar\\.com$',
    );
  });
});
