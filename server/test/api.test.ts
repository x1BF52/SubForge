import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { ensureSetupToken } from '../src/auth/auth.js';
import { initDatabase } from '../src/db/index.js';
import { createApp } from '../src/index.js';

describe('Auth & API Integration', () => {
  let app: ReturnType<typeof createApp>;

  before(() => {
    initDatabase(':memory:');
    app = createApp();
  });

  it('requires setup, authenticates via HttpOnly cookie, and serves token-protected subscription', async () => {
    // 1. Auth status before setup
    let res = await app.request('/api/auth/status');
    assert.equal(res.status, 200);
    let body = (await res.json()) as { configured: boolean; authenticated: boolean };
    assert.equal(body.configured, false);
    assert.equal(body.authenticated, false);

    // 2. Protected route rejected without session
    res = await app.request('/api/profiles');
    assert.equal(res.status, 401);

    // 3a. Setup without valid setupToken is rejected (prevents public takeover)
    res = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupToken: 'wrong-token', password: 'test-password-123' }),
    });
    assert.equal(res.status, 403);

    // 3b. Setup with valid one-time setupToken succeeds
    const setupToken = ensureSetupToken();
    res = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupToken, password: 'test-password-123' }),
    });
    assert.equal(res.status, 200);
    const setCookieHeader = res.headers.get('set-cookie') || '';
    assert.ok(setCookieHeader.includes('subforge_session='));
    assert.ok(setCookieHeader.includes('HttpOnly'));
    const cookiePair = setCookieHeader.split(';')[0];

    // 4. Import a custom node
    res = await app.request('/api/nodes/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        content: 'trojan://pass123@us.example.com:443?sni=us.example.com#US-Direct',
      }),
    });
    assert.equal(res.status, 201);

    // 5. Fetch default profile token
    res = await app.request('/api/profiles', { headers: { Cookie: cookiePair } });
    assert.equal(res.status, 200);
    const profiles = ((await res.json()) as { items: { id: string; slug: string; token: string }[] })
      .items;
    assert.equal(profiles.length, 1);
    const main = profiles[0];

    // 6. Wrong token returns 404
    res = await app.request(`/sub/wrong-token/${main.slug}.yaml`);
    assert.equal(res.status, 404);

    // 7. Valid token returns Mihomo YAML with ETag, and If-None-Match returns 304
    res = await app.request(`/sub/${main.token}/${main.slug}.yaml`);
    assert.equal(res.status, 200);
    const etag = res.headers.get('etag');
    assert.ok(etag);
    const yamlText = await res.text();
    assert.ok(yamlText.includes('US-Direct'));
    assert.ok(yamlText.includes('proxy-groups:'));
    assert.ok(yamlText.includes('MATCH,'));

    res = await app.request(`/sub/${main.token}/${main.slug}.yaml`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(res.status, 304);

    // 8. Base64 format endpoint returns decodable URI list
    res = await app.request(`/sub/${main.token}/${main.slug}.txt`);
    assert.equal(res.status, 200);
    const decoded = Buffer.from(await res.text(), 'base64').toString('utf8');
    assert.ok(decoded.includes('trojan://pass123@us.example.com:443'));

    // 9. CSRF cross-origin POST is rejected
    res = await app.request('/api/custom-rules', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'sub.example.com',
        Origin: 'https://evil.example.net',
        Cookie: cookiePair,
      },
      body: JSON.stringify({ rule_type: 'DOMAIN', payload: 'a.com', target: 'DIRECT' }),
    });
    assert.equal(res.status, 403);

    // 10. Invalid rule_type is rejected
    res = await app.request('/api/custom-rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ rule_type: 'INVALID-RULE', payload: 'a.com', target: 'DIRECT' }),
    });
    assert.equal(res.status, 400);

    // 11. Preset catalog endpoint works
    res = await app.request('/api/rulesets/catalog', { headers: { Cookie: cookiePair } });
    assert.equal(res.status, 200);
    const catalog = (await res.json()) as { items: { key: string }[] };
    assert.ok(catalog.items.length >= 15);

    // 12. Import Clash YAML rules block, export, and simulate rule match
    res = await app.request('/api/custom-rules/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        mode: 'replace',
        text: 'rules:\n  - DOMAIN-SUFFIX,myhome.lan,DIRECT\n  - DOMAIN-KEYWORD,chatgpt,🤖 AI 服务\n',
      }),
    });
    assert.equal(res.status, 201);
    const importRes = (await res.json()) as { added: number };
    assert.equal(importRes.added, 2);

    res = await app.request('/api/custom-rules/export?format=yaml', {
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);
    const exportedYaml = await res.text();
    assert.ok(exportedYaml.includes('DOMAIN-SUFFIX,myhome.lan,DIRECT'));

    res = await app.request(`/api/profiles/${main.id}/rule-pipeline`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);
    const pipeline = (await res.json()) as { stages: { kind: string }[] };
    assert.equal(pipeline.stages[0].kind, 'custom_rules');

    res = await app.request(`/api/profiles/${main.id}/simulate-rule`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ query: 'nas.myhome.lan' }),
    });
    assert.equal(res.status, 200);
    const sim = (await res.json()) as { matched: boolean; target: string; matchedStageName: string };
    assert.equal(sim.matched, true);
    assert.equal(sim.target, 'DIRECT');
    assert.equal(sim.matchedStageName, '置顶自定义规则');

    // 13. Import subconverter .ini template via API and reorder pipeline stages
    const sampleIni = `
[custom]
ruleset=全球直连,[]DOMAIN-SUFFIX,home.local
ruleset=广告轻,https://raw.githubusercontent.com/ACL4SSR/ACL4SSR/master/Clash/BanAD.list,86400
ruleset=非标端口,[]DST-PORT,1-79
ruleset=漏网之鱼,[]FINAL
custom_proxy_group=手动选择\`select\`.*
custom_proxy_group=非标端口\`select\`[]手动选择\`[]全球直连
custom_proxy_group=漏网之鱼\`select\`[]手动选择\`[]全球直连
custom_proxy_group=广告轻\`select\`[]REJECT\`[]DIRECT
custom_proxy_group=全球直连\`select\`[]DIRECT
`;
    res = await app.request('/api/rulesets/import-ini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        content: sampleIni,
        replaceGroups: true,
        replaceRules: true,
        syncNow: false,
      }),
    });
    assert.equal(res.status, 201);
    const iniRes = (await res.json()) as {
      importedGroups: number;
      importedCustomRules: number;
      importedRulesets: number;
      finalTarget: string;
    };
    assert.equal(iniRes.importedGroups, 5);
    assert.equal(iniRes.importedCustomRules, 2);
    assert.equal(iniRes.importedRulesets, 1);
    assert.equal(iniRes.finalTarget, '漏网之鱼');

    res = await app.request(`/api/profiles/${main.id}/rule-pipeline`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);
    const interPipeline = (await res.json()) as {
      stages: { kind: string; itemKeys: string[] }[];
    };
    // Exact interleaved order: custom #1 -> ruleset -> custom #2 -> match
    assert.deepEqual(
      interPipeline.stages.map((s) => s.kind),
      ['custom_rules', 'ruleset', 'custom_rules', 'match'],
    );
  });
});
