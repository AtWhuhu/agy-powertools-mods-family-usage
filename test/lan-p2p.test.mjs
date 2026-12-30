import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HOUR_MS } from '../lib/aggregator.mjs';
import {
  createLanP2PNode,
  deriveGroupHash,
  deriveLanHttpToken,
  parseManualPeers,
  signBeacon,
  validateGossipPayload,
  verifyBeacon
} from '../lib/lan-p2p.mjs';
import { createLanMeshStore } from '../lib/lan-store.mjs';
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

test('beacon HMAC signing rejects tampering, wrong token, and expired timestamp', () => {
  const token = 'family-secret-lan-2026';
  const now = Date.now();
  const fields = {
    type: 'announce',
    v: 1,
    groupHash: deriveGroupHash(token),
    memberId: 'alice-pc',
    memberName: 'Alice',
    memberColor: '#ec4899',
    syncPort: 18787,
    ts: now,
    nonce: 'abc123def456'
  };
  const validPacket = { ...fields, sig: signBeacon(fields, token) };

  assert.equal(verifyBeacon(validPacket, token, { now }), true);
  assert.equal(verifyBeacon(validPacket, 'wrong-token', { now }), false);
  assert.equal(verifyBeacon({ ...validPacket, syncPort: 19999 }, token, { now }), false);
  assert.equal(verifyBeacon(validPacket, token, { now: now + 10 * 60 * 1000 }), false);
});

test('parseManualPeers and validateGossipPayload sanitize inputs', () => {
  assert.deepEqual(
    parseManualPeers('192.168.1.10:18787, invalid, http://192.168.1.20:18788/\n192.168.1.10:18787'),
    ['192.168.1.10:18787', '192.168.1.20:18788']
  );

  const hour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
  const g = validateGossipPayload({
    schemaVersion: 1,
    members: [{ memberId: 'alice', memberName: 'Alice\u0000', memberColor: '#EC4899', updatedAtMs: Date.now() }],
    buckets: [{ memberId: 'alice', hourMs: hour + 123, source: 'app', modelId: 'gemini-neon', requests: 2, success: 2, errors: 0, recorded: 0, retries: 0, inputTokens: 100, cacheReadTokens: 200, outputTokens: 50, thinkingTokens: 10, costUsd: 0.25, updatedAtMs: Date.now() }]
  });
  assert.equal(g.ok, true);
  assert.equal(g.value.members[0].memberName, 'Alice');
  assert.equal(g.value.buckets[0].hourMs, hour);
});

test('LAN P2P 3-node gossip relay converges even after first member goes offline + intruder blocked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-lan-mesh-'));
  const dirA = join(root, 'a');
  const dirB = join(root, 'b');
  const dirC = join(root, 'c');
  const dirX = join(root, 'intruder');
  for (const d of [dirA, dirB, dirC, dirX]) mkdirSync(d, { recursive: true });

  const token = 'lan-mesh-secret-2026';
  const hour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
  const storeA = createLanMeshStore({ dataDir: dirA });
  const storeB = createLanMeshStore({ dataDir: dirB });
  const storeC = createLanMeshStore({ dataDir: dirC });
  const storeX = createLanMeshStore({ dataDir: dirX });

  storeA.upsertLocalMember(
    { memberId: 'alice', memberName: 'Alice', memberColor: '#ec4899', pluginVersion: '1.0.0' },
    [{ hourMs: hour, source: 'app', modelId: 'gemini-neon', requests: 10, success: 10, errors: 0, recorded: 0, retries: 1, inputTokens: 1000, cacheReadTokens: 9000, outputTokens: 500, thinkingTokens: 100, costUsd: 1.0 }],
    hour + 1000
  );
  storeB.upsertLocalMember(
    { memberId: 'bob', memberName: 'Bob', memberColor: '#3b82f6', pluginVersion: '1.0.0' },
    [{ hourMs: hour, source: 'app', modelId: 'gemini-helium', requests: 20, success: 19, errors: 1, recorded: 0, retries: 0, inputTokens: 2000, cacheReadTokens: 8000, outputTokens: 1000, thinkingTokens: 200, costUsd: 2.0 }],
    hour + 2000
  );
  storeC.upsertLocalMember(
    { memberId: 'charlie', memberName: 'Charlie', memberColor: '#10b981', pluginVersion: '1.0.0' },
    [{ hourMs: hour, source: 'cli', modelId: 'gemini-neon', requests: 5, success: 5, errors: 0, recorded: 0, retries: 0, inputTokens: 500, cacheReadTokens: 4500, outputTokens: 250, thinkingTokens: 50, costUsd: 0.5 }],
    hour + 3000
  );

  // 选取独立 UDP 发现端口避免与正在运行的实例冲突
  const testDiscoveryPort = 41567 + Math.floor(Math.random() * 1000);
  const cfgA = { memberId: 'alice', memberName: 'Alice', memberColor: '#ec4899', familyToken: token, manualPeers: [] };
  const cfgB = { memberId: 'bob', memberName: 'Bob', memberColor: '#3b82f6', familyToken: token, manualPeers: [] };
  const cfgC = { memberId: 'charlie', memberName: 'Charlie', memberColor: '#10b981', familyToken: token, manualPeers: [] };
  const cfgX = { memberId: 'eve', memberName: 'Eve', memberColor: '#ef4444', familyToken: 'wrong-secret', manualPeers: [] };

  const nodeA = await createLanP2PNode({ getConfig: () => cfgA, meshStore: storeA, discoveryPort: testDiscoveryPort, peerPort: 0, bindHost: '127.0.0.1', enableUdp: true, announceIntervalMs: 5000, peerSyncCooldownMs: 0 });
  const nodeB = await createLanP2PNode({ getConfig: () => cfgB, meshStore: storeB, discoveryPort: testDiscoveryPort, peerPort: 0, bindHost: '127.0.0.1', enableUdp: true, announceIntervalMs: 5000, peerSyncCooldownMs: 0 });
  const nodeX = await createLanP2PNode({ getConfig: () => cfgX, meshStore: storeX, discoveryPort: testDiscoveryPort, peerPort: 0, bindHost: '127.0.0.1', enableUdp: false });
  let nodeC = null;

  try {
    // 1. 入侵者节点使用错误口令无法访问 /lan/snapshot 或 /lan/gossip
    const unauthSnap = await fetch(`http://127.0.0.1:${nodeA.listenPort}/lan/snapshot`, {
      headers: { Authorization: `Bearer ${deriveLanHttpToken('wrong-secret')}` }
    });
    assert.equal(unauthSnap.status, 401);

    const intruderSync = await nodeX.syncWithPeer({ host: '127.0.0.1', port: nodeA.listenPort }, { force: true });
    assert.equal(intruderSync.ok, false);

    // 2. 等待 UDP 自动发现完成或显式同步 A <-> B
    await new Promise(r => setTimeout(r, 250));
    await nodeA.syncWithPeer({ host: '127.0.0.1', port: nodeB.listenPort }, { force: true });
    await nodeB.syncWithPeer({ host: '127.0.0.1', port: nodeA.listenPort }, { force: true });

    const summaryB = storeB.getFamilySummary({ startMs: hour, endMs: hour + HOUR_MS });
    assert.equal(summaryB.totals.memberCount, 2);
    assert.equal(summaryB.totals.requests, 30);

    // 3. Alice 关机离线！
    await nodeA.close();

    // 4. Charlie 随后上线，仅与在线的 Bob 同步一次，应接力拿到 Alice + Bob + Charlie 全部 3 人数据！
    cfgC.manualPeers = [`127.0.0.1:${nodeB.listenPort}`];
    nodeC = await createLanP2PNode({ getConfig: () => cfgC, meshStore: storeC, discoveryPort: testDiscoveryPort, peerPort: 0, bindHost: '127.0.0.1', enableUdp: false });
    const syncResC = await nodeC.discoverAndSyncNow();
    assert.equal(syncResC.peersSynced, 1);

    const summaryC = storeC.getFamilySummary({ startMs: hour, endMs: hour + HOUR_MS });
    assert.equal(summaryC.totals.memberCount, 3);
    assert.equal(summaryC.totals.requests, 35);
    assert.equal(summaryC.totals.errors, 1);
    assert.equal(summaryC.totals.retries, 1);
    assert.equal(summaryC.totals.totalTokens, 10500 + 11000 + 5250);
    assert.equal(summaryC.totals.costUsd, 3.5);
    assert.equal(summaryC.members.map(m => m.memberId).sort().join(','), 'alice,bob,charlie');

    // Bob 也同步拿到了 Charlie
    const summaryBAfter = storeB.getFamilySummary({ startMs: hour, endMs: hour + HOUR_MS });
    assert.equal(summaryBAfter.totals.memberCount, 3);
    assert.equal(summaryBAfter.totals.requests, 35);

    // 5. 重复同步严格幂等，不会重复计数
    await nodeC.discoverAndSyncNow();
    const summaryCIdempotent = storeC.getFamilySummary({ startMs: hour, endMs: hour + HOUR_MS });
    assert.equal(summaryCIdempotent.totals.requests, 35);
    assert.equal(summaryCIdempotent.totals.totalTokens, 26750);
  } finally {
    if (nodeC) await nodeC.close();
    await nodeX.close();
    await nodeB.close();
    await nodeA.close();
    storeA.close();
    storeB.close();
    storeC.close();
    storeX.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Sidecar LAN P2P E2E: /api/config, /api/family, /api/sync, /api/lan/status, /api/lan/members/:id', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-sidecar-lan-'));
  const pt1 = join(root, 'pt1');
  const pt2 = join(root, 'pt2');
  const data1 = join(root, 'data1');
  const data2 = join(root, 'data2');
  for (const d of [pt1, pt2, data1, data2]) mkdirSync(d, { recursive: true });

  const now = Date.now();
  seedPowertoolsArchive(pt1, [{
    conversationId: 'c1',
    id: 'r1',
    source: 'app',
    model: 'Gemini Neon (High)',
    timestampMs: now - 10 * 60 * 1000,
    inputTokens: 100_000,
    cacheReadTokens: 400_000,
    outputTokens: 50_000,
    status: 'success',
    retries: 0
  }]);
  seedPowertoolsArchive(pt2, [{
    conversationId: 'c2',
    id: 'r2',
    source: 'app',
    model: 'Gemini Helium (High)',
    timestampMs: now - 5 * 60 * 1000,
    inputTokens: 200_000,
    cacheReadTokens: 800_000,
    outputTokens: 50_000,
    status: 'success',
    retries: 0
  }]);

  const token = 'sidecar-lan-secret';
  const scToken1 = 'sc-1';
  const scToken2 = 'sc-2';

  const s1 = await startSidecarServer({ port: 0, token: scToken1, home: root, powertoolsDataDir: pt1, pluginDataDir: data1, enableScheduler: false, enableLanUdp: false, enableCdpInline: false, lanBindHost: '127.0.0.1' });
  const s2 = await startSidecarServer({ port: 0, token: scToken2, home: root, powertoolsDataDir: pt2, pluginDataDir: data2, enableScheduler: false, enableLanUdp: false, enableCdpInline: false, lanBindHost: '127.0.0.1' });

  try {
    // 新装默认无口令且不监听 0.0.0.0 局域网端口，同时局域网直传热更新默认关闭
    assert.equal(s1.lanNode, null);
    assert.equal(s1.configStore.get().familyToken, '');
    assert.equal(s1.configStore.getPublicConfig().allowLanBundleUpdate, false);

    // 启用成员 1 (lan 模式)
    await fetch(`${s1.origin}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': scToken1 },
      body: JSON.stringify({ syncMode: 'lan', memberId: 'alice-pc', memberName: 'Alice', memberColor: '#3b82f6', familyToken: token, lanPeerPort: 0 })
    });
    assert.ok(s1.lanNode);

    // 启用成员 2 并通过 manualPeers 指向成员 1（模拟路由器隔离场景）
    await fetch(`${s2.origin}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': scToken2 },
      body: JSON.stringify({
        syncMode: 'lan',
        memberId: 'bob-mac',
        memberName: 'Bob',
        memberColor: '#ec4899',
        familyToken: token,
        lanPeerPort: 0,
        manualPeers: `127.0.0.1:${s1.lanNode.listenPort}`
      })
    });

    // 成员 2 触发同步 -> 双向合并
    const syncRes = await fetch(`${s2.origin}/api/sync`, {
      method: 'POST',
      headers: { 'x-sidecar-token': scToken2 }
    });
    const syncData = await syncRes.json();
    assert.equal(syncRes.status, 200);
    assert.equal(syncData.ok, true);
    assert.equal(syncData.peersSynced, 1);

    // 成员 1 面板应立刻能看到 Alice + Bob 两位成员合计 1.6M Token
    const famRes = await fetch(`${s1.origin}/api/family?range=24h`, {
      headers: { 'x-sidecar-token': scToken1 }
    });
    const famData = await famRes.json();
    assert.equal(famData.configured, true);
    assert.equal(famData.syncMode, 'lan');
    assert.equal(famData.summary.totals.memberCount, 2);
    assert.equal(famData.summary.totals.requests, 2);
    assert.equal(famData.summary.totals.totalTokens, 1_600_000);
    assert.ok(famData.lan.active);

    // /api/lan/status 正常返回
    const lanSt = await (await fetch(`${s1.origin}/api/lan/status`, { headers: { 'x-sidecar-token': scToken1 } })).json();
    assert.equal(lanSt.ok, true);
    assert.equal(lanSt.lan.active, true);

    // 删除成员
    const del = await (await fetch(`${s1.origin}/api/lan/members/bob-mac`, { method: 'DELETE', headers: { 'x-sidecar-token': scToken1 } })).json();
    assert.equal(del.deleted, true);

    const famAfter = await (await fetch(`${s1.origin}/api/family?range=24h`, { headers: { 'x-sidecar-token': scToken1 } })).json();
    assert.equal(famAfter.summary.totals.memberCount, 1);
  } finally {
    await s1.close();
    await s2.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Regression: performSync before setting familyToken does not stick syncInFlight, and zero-cache peer still registers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-regress-'));
  const ptEmpty = join(root, 'pt-empty');
  const data1 = join(root, 'data1');
  mkdirSync(ptEmpty, { recursive: true });
  mkdirSync(data1, { recursive: true });

  const s = await startSidecarServer({
    port: 0,
    token: 'reg-token',
    home: root,
    powertoolsDataDir: ptEmpty,
    pluginDataDir: data1,
    enableScheduler: false,
    enableLanUdp: false,
    enableCdpInline: false,
    lanBindHost: '127.0.0.1'
  });

  try {
    // 未配置口令时 LAN 监听为空；先调用一次同步返回错误，但不能卡死后续同步
    assert.equal(s.lanNode, null);
    const first = await s.performSync();
    assert.equal(first.ok, false);
    assert.match(first.error, /口令/);

    // 保存口令后再次同步（且本机无 Powertools 缓存文件）-> 必须成功并登记进成员表
    await s.dispatchRpc('save-config', {
      syncMode: 'lan',
      memberId: 'zero-cache-peer',
      memberName: 'ZeroCache',
      memberColor: '#10b981',
      familyToken: 'reg-family-secret',
      lanPeerPort: 0
    });

    const second = await s.performSync();
    assert.equal(second.ok, true);
    assert.equal(second.config.lastSyncStatus, 'ok');
    assert.ok(second.config.lastSyncAtMs > 0);

    const fam = await s.dispatchRpc('family', { range: '24h', source: 'all' });
    assert.equal(fam.summary.totals.memberCount, 1);
    assert.equal(fam.summary.members[0].memberId, 'zero-cache-peer');
    assert.equal(fam.summary.members[0].requests, 0);
    assert.equal(fam.updateNotice.available, false);

    // 模拟组内其他成员已升级至 1.9.0，应自动检测并透出 updateNotice
    s.meshStore.upsertLocalMember(
      { memberId: 'upgraded-peer', memberName: 'UpgradedPeer', memberColor: '#3b82f6', pluginVersion: '1.9.0' },
      [],
      Date.now()
    );
    const famWithUpdate = await s.dispatchRpc('family', { range: '24h', source: 'all' });
    assert.equal(famWithUpdate.updateNotice.available, true);
    assert.equal(famWithUpdate.updateNotice.latestVersion, '1.9.0');
    assert.deepEqual(famWithUpdate.updateNotice.fromMembers, ['UpgradedPeer']);
  } finally {
    await s.close();
    rmSync(root, { recursive: true, force: true });
  }
});
