import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import zlib from 'node:zlib';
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

    // 7. Valid token returns Mihomo YAML with ETag, UTF-8 display name headers, and If-None-Match returns 304
    res = await app.request(`/sub/${main.token}/${main.slug}.yaml`);
    assert.equal(res.status, 200);
    const etag = res.headers.get('etag');
    assert.ok(etag);
    const cd = res.headers.get('content-disposition') || '';
    assert.ok(cd.includes(`filename="${main.slug}.yaml"`));
    assert.ok(cd.includes(`filename*=UTF-8''${encodeURIComponent('主力配置.yaml')}`));
    assert.equal(
      res.headers.get('profile-title'),
      `base64:${Buffer.from('主力配置', 'utf8').toString('base64')}`,
    );
    assert.equal(res.headers.get('profile-update-interval'), '24');
    const yamlText = await res.text();
    assert.ok(yamlText.includes('US-Direct'));
    assert.ok(yamlText.includes('proxy-groups:'));
    assert.ok(yamlText.includes('MATCH,'));

    res = await app.request(`/sub/${main.token}/${main.slug}.yaml`, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    const gunzipped = zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8');
    assert.equal(gunzipped, yamlText);

    res = await app.request(`/sub/${main.token}/${main.slug}.yaml`, {
      headers: { 'If-None-Match': etag },
    });
    assert.equal(res.status, 304);
    assert.equal(
      res.headers.get('profile-title'),
      `base64:${Buffer.from('主力配置', 'utf8').toString('base64')}`,
    );

    // 8. Base64 format endpoint returns decodable URI list with profile-title header
    res = await app.request(`/sub/${main.token}/${main.slug}.txt`);
    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get('profile-title'),
      `base64:${Buffer.from('主力配置', 'utf8').toString('base64')}`,
    );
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

    // 14. Independent Token Management + Lite Profile + Hot-Swap + Expiry/Disable
    res = await app.request('/api/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        name: '阉割分享版',
        slug: 'lite',
        include_custom_nodes: false,
        include_chains: false,
        include_custom_rules: false,
        node_exclude_regex: 'US|美国',
        final_target: '漏网之鱼',
      }),
    });
    assert.equal(res.status, 201);
    const liteProf = ((await res.json()) as { item: { id: string; slug: string } }).item;

    // Issue a custom token bound to lite profile and an auto-generated token bound to main profile
    res = await app.request('/api/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        name: '朋友A',
        profile_id: liteProf.id,
        token: 'tok-lite-114',
        note: '仅分享基础节点',
      }),
    });
    assert.equal(res.status, 201);
    const tokLite = ((await res.json()) as { item: { id: string; token: string } }).item;
    assert.equal(tokLite.token, 'tok-lite-114');

    // Duplicate token is rejected with 409
    res = await app.request('/api/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        name: '冲突测试',
        profile_id: main.id,
        token: 'tok-lite-114',
      }),
    });
    assert.equal(res.status, 409);

    // Pull via unified short endpoint /sub?token=tok-lite-114 -> gets lite profile (no custom node, no custom rules)
    res = await app.request('/sub?token=tok-lite-114');
    assert.equal(res.status, 200);
    const liteYaml = await res.text();
    assert.ok(!liteYaml.includes('US-Direct'));
    assert.ok(!liteYaml.includes('DOMAIN-SUFFIX,home.local'));

    // Pull full profile via /sub?token=<main.token> -> includes custom node and custom rules
    res = await app.request(`/sub?token=${main.token}`);
    assert.equal(res.status, 200);
    const fullYaml = await res.text();
    assert.ok(fullYaml.includes('US-Direct'));
    assert.ok(fullYaml.includes('DOMAIN-SUFFIX,home.local'));

    // Verify hit counter was recorded on managed token
    res = await app.request('/api/tokens', { headers: { Cookie: cookiePair } });
    assert.equal(res.status, 200);
    const tokList = (await res.json()) as {
      items: { id: string; hit_count: number; last_used_at: number | null }[];
    };
    const foundTok = tokList.items.find((t) => t.id === tokLite.id)!;
    assert.equal(foundTok.hit_count, 1);
    assert.ok(foundTok.last_used_at && foundTok.last_used_at > 0);

    // Hot-swap token to bind to full profile (same URL now serves full version!)
    res = await app.request(`/api/tokens/${tokLite.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ profile_id: main.id }),
    });
    assert.equal(res.status, 200);
    res = await app.request('/sub?token=tok-lite-114');
    assert.equal(res.status, 200);
    assert.ok((await res.text()).includes('US-Direct'));

    // Disabling managed token blocks access with 404
    res = await app.request(`/api/tokens/${tokLite.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(res.status, 200);
    res = await app.request('/sub?token=tok-lite-114');
    assert.equal(res.status, 404);

    // Re-enabling with past expires_at also blocks access with 404
    res = await app.request(`/api/tokens/${tokLite.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ enabled: true, expires_at: Date.now() - 10_000 }),
    });
    assert.equal(res.status, 200);
    res = await app.request('/sub?token=tok-lite-114');
    assert.equal(res.status, 404);

    // Rotate and delete managed token
    res = await app.request(`/api/tokens/${tokLite.id}/rotate`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);
    const rotated = ((await res.json()) as { item: { token: string } }).item;
    assert.notEqual(rotated.token, 'tok-lite-114');

    // 15. Adding a new 'top' custom rule after .ini import still lands BEFORE all rulesets
    res = await app.request('/api/custom-rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        rule_type: 'DOMAIN-SUFFIX',
        payload: 'top-override.example',
        target: '漏网之鱼',
        position: 'top',
      }),
    });
    assert.equal(res.status, 201);

    // Bulk import regex rule with commas in quantifier and inline comment
    res = await app.request('/api/custom-rules/bulk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        text: 'DOMAIN-REGEX,^sub[0-9]{1,3}\\.example\\.com$,漏网之鱼 # keep comment',
        mode: 'append',
        position: 'top',
      }),
    });
    assert.equal(res.status, 201);
    const bulkBody = (await res.json()) as {
      added: number;
      items: { rule_type: string; payload: string; flow_order: number }[];
    };
    assert.equal(bulkBody.added, 1);
    const regexRule = bulkBody.items.find((r) => r.rule_type === 'DOMAIN-REGEX');
    assert.equal(regexRule?.payload, '^sub[0-9]{1,3}\\.example\\.com$');

    // Check pipeline: newly added top rules are genuinely ahead of the imported ruleset
    res = await app.request(`/api/profiles/${main.id}/rule-pipeline`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);
    const afterTopPipeline = (await res.json()) as {
      stages: { kind: string; itemKeys: string[] }[];
    };
    assert.equal(afterTopPipeline.stages[0].kind, 'custom_rules');

    // 16. Lightweight config backup strips heavy caches and restores cleanly (including profile_tokens)
    res = await app.request('/api/system/backup', { headers: { Cookie: cookiePair } });
    assert.equal(res.status, 200);
    const backupJson = (await res.json()) as {
      version: number;
      includeCache: boolean;
      profile_tokens: unknown[];
      rulesets: { cached_rules: string }[];
    };
    assert.equal(backupJson.version, 1);
    assert.equal(backupJson.includeCache, false);
    assert.ok(backupJson.profile_tokens.length >= 1);
    assert.ok(backupJson.rulesets.every((r) => r.cached_rules === '[]'));

    res = await app.request('/api/system/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify(backupJson),
    });
    assert.equal(res.status, 200);

    // Managed token survived backup -> restore round-trip
    res = await app.request(`/api/tokens/${tokLite.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);

    // 17. Group rename cascades across custom rules & profile final_target
    res = await app.request('/api/groups', { headers: { Cookie: cookiePair } });
    assert.equal(res.status, 200);
    const groupsList = ((await res.json()) as { items: { id: string; name: string }[] }).items;
    const finalGrp = groupsList.find((g) => g.name === '漏网之鱼');
    assert.ok(finalGrp);

    res = await app.request(`/api/groups/${finalGrp.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ name: '兜底出口' }),
    });
    assert.equal(res.status, 200);
    const renameBody = (await res.json()) as { item: { name: string }; cascadedReferences: number };
    assert.equal(renameBody.item.name, '兜底出口');
    assert.ok(renameBody.cascadedReferences >= 1);

    // 18. Last-Known-Good snapshot persistence, structured Diff, and fallback protection
    res = await app.request(`/sub?token=${main.token}`);
    assert.equal(res.status, 200);
    const goodYaml = await res.text();
    assert.ok(goodYaml.includes('兜底出口'));

    res = await app.request(`/api/profiles/${main.id}/snapshots`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);
    const snapList = ((await res.json()) as { items: { id: number; node_count: number }[] }).items;
    assert.ok(snapList.length >= 1);

    // Corrupt global template directly in DB to simulate broken base YAML, verify LKG fallback serves last good YAML
    const { getDb } = await import('../src/db/index.js');
    const { bumpConfigVersion } = await import('../src/services/cache.js');
    getDb()
      .prepare("UPDATE kv_settings SET value = '::invalid: [yaml' WHERE key = 'base_template_yaml'")
      .run();
    bumpConfigVersion();

    res = await app.request(`/sub?token=${main.token}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-subforge-fallback'), 'last-known-good');
    const fallbackYaml = await res.text();
    assert.ok(fallbackYaml.includes('兜底出口'));

    // Dashboard exposes runtime metrics and recorded LKG alert
    res = await app.request('/api/system/dashboard', { headers: { Cookie: cookiePair } });
    assert.equal(res.status, 200);
    const dash = (await res.json()) as {
      runtime: { rssMB: number; cacheEntries: number };
      alerts: { title: string }[];
    };
    assert.ok(dash.runtime.rssMB > 0);
    assert.ok(dash.alerts.some((a) => a.title.includes('自动回退上次有效配置')));

    // Restore valid base template before testing nodes proxy_yaml & INI dryRun/multi-profile protection
    const { DEFAULT_BASE_TEMPLATE_YAML } = await import('../src/db/defaults.js');
    getDb()
      .prepare("UPDATE kv_settings SET value = ? WHERE key = 'base_template_yaml'")
      .run(DEFAULT_BASE_TEMPLATE_YAML);
    bumpConfigVersion();

    // 19. Nodes API returns server-serialized js-yaml proxy_yaml
    res = await app.request('/api/nodes', { headers: { Cookie: cookiePair } });
    assert.equal(res.status, 200);
    const nodesList = ((await res.json()) as { items: { proxy_yaml?: string }[] }).items;
    assert.ok(nodesList.length >= 1);
    assert.ok(typeof nodesList[0].proxy_yaml === 'string' && nodesList[0].proxy_yaml.includes('type:'));

    // 20. INI import dryRun preview & multi-profile filter preservation
    const remapIni = [
      '[custom]',
      'ruleset=手动选择,clash-domain:https://example.com/keep.yaml',
      'ruleset=DIRECT,clash-domain:https://example.com/drop.yaml',
      'ruleset=手动选择,[]FINAL',
      'custom_proxy_group=手动选择`select`.*',
      'custom_proxy_group=备用组`select`.*',
    ].join('\n');

    // Dry-run does not mutate existing rulesets/groups
    res = await app.request('/api/rulesets/import-ini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ content: remapIni, dryRun: true }),
    });
    assert.equal(res.status, 200);
    const dryBody = (await res.json()) as {
      preview: boolean;
      importedGroups: number;
      importedRulesets: number;
      affectedProfiles: { slug: string }[];
    };
    assert.equal(dryBody.preview, true);
    assert.equal(dryBody.importedGroups, 2);
    assert.equal(dryBody.importedRulesets, 2);
    assert.ok(dryBody.affectedProfiles.length >= 2);

    // Import once, pin second profile (liteProf) to ONLY the 'keep.yaml' ruleset & '手动选择' group, then re-import and verify remap preserves filters!
    res = await app.request('/api/rulesets/import-ini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        content: remapIni,
        replaceGroups: true,
        replaceRules: true,
        syncNow: false,
        resetProfileFilters: true,
        updateFinalTarget: true,
      }),
    });
    assert.equal(res.status, 201);

    const rsAfterFirst = (
      (await (await app.request('/api/rulesets', { headers: { Cookie: cookiePair } })).json()) as {
        items: { id: string; url: string }[];
      }
    ).items;
    const grpAfterFirst = (
      (await (await app.request('/api/groups', { headers: { Cookie: cookiePair } })).json()) as {
        items: { id: string; name: string }[];
      }
    ).items;
    const keepRs1 = rsAfterFirst.find((r) => r.url === 'https://example.com/keep.yaml')!;
    const manualGrp1 = grpAfterFirst.find((g) => g.name === '手动选择')!;

    res = await app.request(`/api/profiles/${liteProf.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        ruleset_ids: [keepRs1.id],
        group_ids: [manualGrp1.id],
      }),
    });
    assert.equal(res.status, 200);

    // Re-import with replaceGroups/replaceRules=true and default resetProfileFilters=false
    res = await app.request('/api/rulesets/import-ini', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({
        content: remapIni,
        replaceGroups: true,
        replaceRules: true,
        syncNow: false,
      }),
    });
    assert.equal(res.status, 201);

    const rsAfterSecond = (
      (await (await app.request('/api/rulesets', { headers: { Cookie: cookiePair } })).json()) as {
        items: { id: string; url: string }[];
      }
    ).items;
    const grpAfterSecond = (
      (await (await app.request('/api/groups', { headers: { Cookie: cookiePair } })).json()) as {
        items: { id: string; name: string }[];
      }
    ).items;
    const keepRs2 = rsAfterSecond.find((r) => r.url === 'https://example.com/keep.yaml')!;
    const manualGrp2 = grpAfterSecond.find((g) => g.name === '手动选择')!;
    assert.notEqual(keepRs1.id, keepRs2.id);

    const profsAfterSecond = (
      (await (await app.request('/api/profiles', { headers: { Cookie: cookiePair } })).json()) as {
        items: { id: string; ruleset_ids: string[]; group_ids: string[] }[];
      }
    ).items;
    const liteAfter = profsAfterSecond.find((p) => p.id === liteProf.id)!;
    assert.deepEqual(liteAfter.ruleset_ids, [keepRs2.id]);
    assert.deepEqual(liteAfter.group_ids, [manualGrp2.id]);

    // 21. Snapshot rollback pin / unpin serves exact pinned YAML until unpinned
    res = await app.request(`/api/profiles/${main.id}/snapshots`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);
    const snapBeforePin = (await res.json()) as {
      items: { id: number }[];
      pinned_snapshot_id: number | null;
    };
    assert.ok(snapBeforePin.items.length >= 1);
    const targetSnapId = snapBeforePin.items[0].id;

    res = await app.request(`/api/profiles/${main.id}/snapshots/${targetSnapId}/pin`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);

    res = await app.request(`/sub?token=${main.token}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-subforge-pinned-snapshot'), String(targetSnapId));

    res = await app.request(`/api/profiles/${main.id}/snapshots/pin`, {
      method: 'DELETE',
      headers: { Cookie: cookiePair },
    });
    assert.equal(res.status, 200);

    res = await app.request(`/sub?token=${main.token}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-subforge-pinned-snapshot'), null);
  });
});
