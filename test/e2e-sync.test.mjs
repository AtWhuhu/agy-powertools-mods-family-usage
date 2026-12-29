import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startHubServer } from '../server/main.mjs';
import { startSidecarServer } from '../sidecars/family-usage/main.mjs';

const { DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
  || createRequire(import.meta.url)('node:sqlite');

function seedPowertoolsArchive(ptDir, events) {
  const dbPath = join(ptDir, 'usage-history-cache.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE archive_events (
      conversation_id TEXT NOT NULL,
      id TEXT NOT NULL,
      timestamp_ms INTEGER NOT NULL,
      source TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (conversation_id, id)
    );
  `);
  const insert = db.prepare('INSERT INTO archive_events (conversation_id, id, timestamp_ms, source, payload) VALUES (?, ?, ?, ?, ?)');
  for (const ev of events) {
    insert.run(ev.conversationId, ev.id, ev.timestampMs, ev.source || 'app', JSON.stringify(ev));
  }
  db.close();
}

test('E2E: Hub + Sidecar auth, multi-member sync, idempotency, summary and member deletion', async () => {
  const rootTmp = mkdtempSync(join(tmpdir(), 'fu-e2e-'));
  const hubDataDir = join(rootTmp, 'hub-data');
  const ptDirA = join(rootTmp, 'pt-a');
  const ptDirB = join(rootTmp, 'pt-b');
  const pluginDataA = join(rootTmp, 'plugin-a');
  const pluginDataB = join(rootTmp, 'plugin-b');

  // 创建临时目录
  const { mkdirSync } = await import('node:fs');
  for (const d of [hubDataDir, ptDirA, ptDirB, pluginDataA, pluginDataB]) mkdirSync(d, { recursive: true });

  const now = Date.now();
  seedPowertoolsArchive(ptDirA, [
    {
      conversationId: 'conv-secret-a',
      id: 'a-1',
      projectPath: 'F:/secret/project-a',
      accountEmail: 'alice@example.com',
      source: 'app',
      model: 'Gemini Neon (High)',
      timestampMs: now - 30 * 60 * 1000,
      inputTokens: 100_000,
      cacheReadTokens: 900_000,
      outputTokens: 50_000,
      thinkingTokens: 20_000,
      status: 'success',
      retries: 1,
      retryErrors: ['429']
    },
    {
      conversationId: 'conv-secret-a',
      id: 'a-2',
      source: 'cli',
      model: 'Gemini Helium (High)',
      timestampMs: now - 15 * 60 * 1000,
      inputTokens: 50_000,
      cacheReadTokens: 450_000,
      outputTokens: 10_000,
      status: 'error',
      error: 'network reset',
      retries: 0
    }
  ]);

  seedPowertoolsArchive(ptDirB, [
    {
      conversationId: 'conv-secret-b',
      id: 'b-1',
      source: 'app',
      model: 'Gemini Neon (High)',
      timestampMs: now - 20 * 60 * 1000,
      inputTokens: 200_000,
      cacheReadTokens: 800_000,
      outputTokens: 40_000,
      status: 'success',
      retries: 0
    }
  ]);

  const FAMILY_TOKEN = 'test-family-secret-token-2026';
  const SIDECAR_TOKEN_A = 'sidecar-token-a';
  const SIDECAR_TOKEN_B = 'sidecar-token-b';

  const hub = await startHubServer({ port: 0, host: '127.0.0.1', dataDir: hubDataDir, familyToken: FAMILY_TOKEN });
  const sidecarA = await startSidecarServer({
    port: 0,
    token: SIDECAR_TOKEN_A,
    home: rootTmp,
    powertoolsDataDir: ptDirA,
    pluginDataDir: pluginDataA,
    enableScheduler: false,
    enableLanUdp: false,
    enableCdpInline: false
  });
  const sidecarB = await startSidecarServer({
    port: 0,
    token: SIDECAR_TOKEN_B,
    home: rootTmp,
    powertoolsDataDir: ptDirB,
    pluginDataDir: pluginDataB,
    enableScheduler: false,
    enableLanUdp: false,
    enableCdpInline: false
  });

  try {
    // 1. 未授权请求返回 401
    const hubUnauth = await fetch(`${hub.origin}/api/summary`);
    assert.equal(hubUnauth.status, 401);
    const sidecarUnauth = await fetch(`${sidecarA.origin}/api/local`);
    assert.equal(sidecarUnauth.status, 401);

    // 2. 配置成员 A 与 B
    const cfgARes = await fetch(`${sidecarA.origin}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': SIDECAR_TOKEN_A },
      body: JSON.stringify({
        syncMode: 'hub',
        memberId: 'alice-pc',
        memberName: 'Alice',
        memberColor: '#ec4899',
        hubUrl: hub.origin,
        familyToken: FAMILY_TOKEN,
        autoSync: false,
        syncLookbackDays: 30
      })
    });
    assert.equal(cfgARes.status, 200);
    const cfgAData = await cfgARes.json();
    assert.equal(cfgAData.config.hasFamilyToken, true);
    assert.equal('familyToken' in cfgAData.config, false);

    await fetch(`${sidecarB.origin}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': SIDECAR_TOKEN_B },
      body: JSON.stringify({
        syncMode: 'hub',
        memberId: 'bob-laptop',
        memberName: 'Bob',
        memberColor: '#3b82f6',
        hubUrl: hub.origin,
        familyToken: FAMILY_TOKEN,
        autoSync: false,
        syncLookbackDays: 30
      })
    });

    // 3. 测试连接
    const testRes = await fetch(`${sidecarA.origin}/api/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': SIDECAR_TOKEN_A },
      body: JSON.stringify({})
    });
    assert.equal(testRes.status, 200);
    assert.equal((await testRes.json()).ok, true);

    // 4. 查询成员 A 本机统计
    const localARes = await fetch(`${sidecarA.origin}/api/local?range=24h`, {
      headers: { 'x-sidecar-token': SIDECAR_TOKEN_A }
    });
    assert.equal(localARes.status, 200);
    const localAData = await localARes.json();
    assert.equal(localAData.summary.requests, 2);
    assert.equal(localAData.summary.success, 1);
    assert.equal(localAData.summary.errors, 1);
    assert.equal(localAData.summary.retries, 1);
    assert.equal(localAData.summary.totalTokens, 1_560_000);

    // 5. 同步成员 A（连续两次验证幂等性，不应翻倍！）
    const syncA1 = await fetch(`${sidecarA.origin}/api/sync`, {
      method: 'POST',
      headers: { 'x-sidecar-token': SIDECAR_TOKEN_A }
    });
    assert.equal(syncA1.status, 200);
    const syncA2 = await fetch(`${sidecarA.origin}/api/sync`, {
      method: 'POST',
      headers: { 'x-sidecar-token': SIDECAR_TOKEN_A }
    });
    assert.equal(syncA2.status, 200);

    // 同步成员 B
    const syncB = await fetch(`${sidecarB.origin}/api/sync`, {
      method: 'POST',
      headers: { 'x-sidecar-token': SIDECAR_TOKEN_B }
    });
    assert.equal(syncB.status, 200);

    // 6. 通过 Sidecar A 拉取家庭总览
    const famRes = await fetch(`${sidecarA.origin}/api/family?range=24h`, {
      headers: { 'x-sidecar-token': SIDECAR_TOKEN_A }
    });
    assert.equal(famRes.status, 200);
    const famData = await famRes.json();
    assert.equal(famData.configured, true);
    assert.equal(famData.summary.totals.memberCount, 2);
    assert.equal(famData.summary.totals.requests, 3);
    assert.equal(famData.summary.totals.success, 2);
    assert.equal(famData.summary.totals.errors, 1);
    assert.equal(famData.summary.totals.retries, 1);
    // A: 1,560,000 + B: 1,040,000 = 2,600,000
    assert.equal(famData.summary.totals.totalTokens, 2_600_000);
    assert.equal(famData.summary.members[0].memberId, 'alice-pc');
    assert.equal(famData.summary.members[0].tokenSharePercent, 60);
    assert.equal(famData.summary.members[1].memberId, 'bob-laptop');
    assert.equal(famData.summary.members[1].tokenSharePercent, 40);

    // 7. 删除成员 B 并校验更新
    const delRes = await fetch(`${hub.origin}/api/members/bob-laptop`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${FAMILY_TOKEN}` }
    });
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).deleted, true);

    const afterDelRes = await fetch(`${hub.origin}/api/summary?range=24h`, {
      headers: { Authorization: `Bearer ${FAMILY_TOKEN}` }
    });
    const afterDelData = await afterDelRes.json();
    assert.equal(afterDelData.totals.memberCount, 1);
    assert.equal(afterDelData.totals.requests, 2);
    assert.equal(afterDelData.totals.totalTokens, 1_560_000);

    // 8. 验证 Web 仪表盘 HTML 可访问且不含 innerHTML / eval
    const hubHtml = await (await fetch(`${hub.origin}/`)).text();
    assert.match(hubHtml, /家庭组 Powertools 用量看板/);
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(/.test(hubHtml), false);

    const sidecarHtml = await (await fetch(`${sidecarA.origin}/`)).text();
    assert.match(sidecarHtml, /ptmod-fu-root/);
    assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(/.test(sidecarHtml), false);
  } finally {
    await sidecarA.close();
    await sidecarB.close();
    await hub.close();
    rmSync(rootTmp, { recursive: true, force: true });
  }
});
