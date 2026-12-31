import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { HOUR_MS, TEN_MIN_MS, aggregateRecordsToFineBuckets, resolveDateRange, summarizeFamily } from '../lib/aggregator.mjs';
import { validateGossipPayload } from '../lib/lan-p2p.mjs';
import { FIVE_HOURS_MS, SEVEN_DAYS_MS, estimateSharedQuotaPools, readLocalQuotaSnapshots, resolveResetCycleWindows } from '../lib/quota-estimator.mjs';
import { startSidecarServer } from '../sidecars/family-usage/main.mjs';

const { DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
  || createRequire(import.meta.url)('node:sqlite');

function seedPowertoolsArchive(ptDir, events) {
  mkdirSync(ptDir, { recursive: true });
  const dbPath = join(ptDir, 'usage-history-cache.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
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

function writeQuotaFiles(ptDir, observedAt, { clampedLastFullAt = null } = {}) {
  mkdirSync(ptDir, { recursive: true });
  const reset5h = observedAt + 4 * HOUR_MS;
  const resetWeekly = observedAt + 5 * 86400_000;
  writeFileSync(join(ptDir, 'quota-snapshots.json'), JSON.stringify({
    'secret.owner@gmail.com': {
      email: 'secret.owner@gmail.com',
      observedAt,
      name: 'Secret Real Name',
      avatarUrl: 'https://example.com/secret-avatar.png',
      tier: { id: 'ultra', name: 'Ultra' },
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.8, remainingPercent: 80, resetTimeMs: reset5h },
            { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.9, remainingPercent: 90, resetTimeMs: resetWeekly }
          ]
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            { bucketId: '3p-5h', window: '5h', remainingFraction: 1, remainingPercent: 100, resetTimeMs: null },
            { bucketId: '3p-weekly', window: 'weekly', remainingFraction: 0.5, remainingPercent: 50, resetTimeMs: resetWeekly }
          ]
        }
      ]
    }
  }), 'utf8');

  if (clampedLastFullAt) {
    writeFileSync(join(ptDir, 'quota-samples.json'), JSON.stringify([
      {
        id: 'secret.owner@gmail.com::gemini-5h',
        active: true,
        resetTimeMs: reset5h,
        clampedLastFullAt,
        cycleSummary: { cycleStartMs: clampedLastFullAt }
      }
    ]), 'utf8');
  }
  return { reset5h, resetWeekly };
}

test('readLocalQuotaSnapshots strips all account PII and uses server-authoritative cycleStartMs', () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-quota-read-'));
  try {
    const now = Date.now();
    const clamped = now - 30 * 60_000;
    const { reset5h, resetWeekly } = writeQuotaFiles(root, now, { clampedLastFullAt: clamped });
    const snaps = readLocalQuotaSnapshots({ powertoolsDataDir: root });
    assert.equal(snaps.length, 4);

    const g5 = snaps.find(s => s.bucketId === 'gemini-5h');
    assert.ok(g5);
    assert.equal(g5.poolKey, 'gemini');
    assert.equal(g5.window, '5h');
    assert.equal(g5.remainingFraction, 0.8);
    // 共享额度池必须使用服务端权威起点 reset5h - 5h，不被单机 clampedLastFullAt 误切
    assert.equal(g5.cycleStartMs, reset5h - FIVE_HOURS_MS);

    const gw = snaps.find(s => s.bucketId === 'gemini-weekly');
    assert.ok(gw);
    assert.equal(gw.cycleStartMs, resetWeekly - SEVEN_DAYS_MS);

    const raw = JSON.stringify(snaps);
    assert.equal(raw.includes('secret.owner@gmail.com'), false);
    assert.equal(raw.includes('Secret Real Name'), false);
    assert.equal(raw.includes('secret-avatar'), false);
    assert.equal(raw.includes('ultra'), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('estimateSharedQuotaPools blends fine & legacy hourly buckets without double-counting and handles edge statuses', () => {
  const now = Math.floor(Date.now() / HOUR_MS) * HOUR_MS + 30 * 60_000;
  const observedAtMs = now;
  const reset5h = now + 4 * HOUR_MS;
  const cycleStart5h = reset5h - FIVE_HOURS_MS;
  const resetWeekly = now + 5 * 86400_000;

  const members = [
    { memberId: 'm-fine-1', memberName: '匿名-0001', memberColor: '#ec4899' },
    { memberId: 'm-fine-2', memberName: '匿名-0002', memberColor: '#3b82f6' },
    { memberId: 'm-legacy', memberName: '匿名-old1', memberColor: '#10b981' }
  ];

  // m-fine-1 用 10 分钟细粒度桶（在周期内发生 5 次 $10），同时给一个旧小时桶验证不会被重复计算
  const rec1 = [
    { timestampMs: now - 20 * 60_000, modelId: 'gemini-neon', inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, costUsd: 2 },
    { timestampMs: now - 15 * 60_000, modelId: 'gemini-neon', inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, costUsd: 3 },
    { timestampMs: now - 12 * 60_000, modelId: 'gemini-hydrogen', inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, costUsd: 5 }
  ];
  const fine1 = aggregateRecordsToFineBuckets(rec1).map(b => ({ memberId: 'm-fine-1', ...b }));

  const fine2 = [
    { memberId: 'm-fine-2', slotMs: Math.floor((now - 10 * 60_000) / TEN_MIN_MS) * TEN_MIN_MS, modelId: 'gemini-neon', requests: 5, totalTokens: 5_000_000, costUsd: 10 }
  ];

  // m-legacy 没有 fineBuckets，但当前小时桶 [now-30m, now] 正处于进行中，必须 100% 计入（不能被折半！）
  // 再加一个早先已完整结束且仅一半落在周期内的历史小时桶，验证比例折算依然精准
  const hourlyBuckets = [
    // m-fine-1 的重复小时桶：5h 窗口必须忽略它（只算 fine1），weekly 窗口则正常用它
    { memberId: 'm-fine-1', hourMs: Math.floor((now - 30 * 60_000) / HOUR_MS) * HOUR_MS, source: 'app', modelId: 'gemini-neon', requests: 99, inputTokens: 99_000_000, cacheReadTokens: 0, outputTokens: 0, costUsd: 999 },
    // m-legacy 当前进行中的小时桶：100% 计入 = $10
    { memberId: 'm-legacy', hourMs: Math.floor((now - 30 * 60_000) / HOUR_MS) * HOUR_MS, source: 'app', modelId: 'gemini-neon', requests: 4, inputTokens: 2_000_000, cacheReadTokens: 0, outputTokens: 0, costUsd: 10 },
    // m-legacy 跨 cycleStart5h 的已完成历史小时桶（cycleStart5h 在该小时 30 分钟处）：一半计入 = $6 * 0.5 = $3
    { memberId: 'm-legacy', hourMs: cycleStart5h - 30 * 60_000, source: 'app', modelId: 'gemini-neon', requests: 2, inputTokens: 2_000_000, cacheReadTokens: 0, outputTokens: 0, costUsd: 6 }
  ];

  const result = estimateSharedQuotaPools({
    quotaSnapshots: [
      { bucketId: 'gemini-5h', poolKey: 'gemini', displayName: 'Gemini', window: '5h', remainingFraction: 0.8, resetTimeMs: reset5h, cycleStartMs: cycleStart5h, observedAtMs },
      { bucketId: '3p-5h', poolKey: 'claude', displayName: 'Claude / GPT', window: '5h', remainingFraction: 1, resetTimeMs: null, cycleStartMs: null, observedAtMs },
      { bucketId: '3p-weekly', poolKey: 'claude', displayName: 'Claude / GPT', window: 'weekly', remainingFraction: 0.5, resetTimeMs: resetWeekly, cycleStartMs: resetWeekly - SEVEN_DAYS_MS, observedAtMs },
      { bucketId: 'gemini-weekly', poolKey: 'gemini', displayName: 'Gemini', window: 'weekly', remainingFraction: 0.995, resetTimeMs: resetWeekly, cycleStartMs: resetWeekly - SEVEN_DAYS_MS, observedAtMs },
      { bucketId: 'expired-5h', poolKey: 'gemini', displayName: 'Gemini', window: '5h', remainingFraction: 0.2, resetTimeMs: now - 10_000, cycleStartMs: now - FIVE_HOURS_MS - 10_000, observedAtMs: now - 60_000 }
    ],
    hourlyBuckets,
    fineBuckets: [...fine1, ...fine2],
    members,
    now
  });

  assert.equal(result.available, true);
  assert.equal(result.fineCoverageCount, 2);

  const g5 = result.pools.find(p => p.bucketId === 'gemini-5h');
  assert.ok(g5);
  assert.equal(g5.status, 'estimated');
  assert.equal(g5.confidence, 'high');
  assert.equal(g5.contributingMemberCount, 3);
  // fine1=$10 + fine2=$10 + legacy进行中($10*1.0) + legacy半跨界历史($6*0.5=$3) = $33
  assert.equal(g5.observedCostUsd, 33);
  // 已用 20% -> 满额 ≈ $165，剩余 80% ≈ $132
  assert.equal(g5.estimatedFullUsd, 165);
  assert.equal(g5.estimatedRemainingUsd, 132);
  // 经过 1 小时耗了 20%，还剩 4 小时 = 刚好撑到重置
  assert.equal(g5.willLastUntilReset, true);

  assert.equal(result.pools.find(p => p.bucketId === '3p-5h').status, 'full');
  assert.equal(result.pools.find(p => p.bucketId === '3p-weekly').status, 'unobserved');
  assert.equal(result.pools.find(p => p.bucketId === 'gemini-weekly').status, 'insufficient');
  assert.equal(result.pools.find(p => p.bucketId === 'expired-5h').status, 'expired');
});

test('validateGossipPayload supports both legacy v1.0.x payloads and v1.1.0 fineBuckets + quotaSnapshots', () => {
  const now = Date.now();
  const hour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const legacy = validateGossipPayload({
    schemaVersion: 1,
    members: [{ memberId: 'legacy-a', memberName: '匿名-aaaa', memberColor: '#ec4899', updatedAtMs: now }],
    buckets: [{ memberId: 'legacy-a', hourMs: hour, source: 'app', modelId: 'gemini-neon', requests: 1, success: 1, errors: 0, recorded: 0, retries: 0, inputTokens: 100, cacheReadTokens: 0, outputTokens: 10, costUsd: 0.01, updatedAtMs: now }]
  });
  assert.equal(legacy.ok, true);
  assert.deepEqual(legacy.value.fineBuckets, []);
  assert.deepEqual(legacy.value.quotaSnapshots, []);

  const v11 = validateGossipPayload({
    schemaVersion: 1,
    members: [],
    buckets: [],
    fineBuckets: [
      { memberId: 'peer-a', slotMs: now, modelId: 'gemini-neon', requests: 3, totalTokens: 5000, costUsd: 0.5, extraSecret: 'drop-me' },
      { memberId: 'BAD ID', slotMs: now, modelId: 'gemini-neon', requests: 1, totalTokens: 1, costUsd: 1 }
    ],
    quotaSnapshots: [
      { bucketId: 'gemini-5h', poolKey: 'gemini', displayName: 'Gemini Models', window: '5h', remainingFraction: 0.75, resetTimeMs: now + HOUR_MS, observedAtMs: now, email: 'leak@example.com' },
      { bucketId: 'bad', poolKey: 'unknown', window: '5h', remainingFraction: 0.5, observedAtMs: now }
    ]
  });
  assert.equal(v11.ok, true);
  assert.equal(v11.value.fineBuckets.length, 1);
  assert.equal(v11.value.fineBuckets[0].slotMs, Math.floor(now / TEN_MIN_MS) * TEN_MIN_MS);
  assert.equal('extraSecret' in v11.value.fineBuckets[0], false);
  assert.equal(v11.value.quotaSnapshots.length, 1);
  assert.equal(v11.value.quotaSnapshots[0].displayName, 'Gemini');
  assert.equal('email' in v11.value.quotaSnapshots[0], false);
});

test('E2E LAN P2P: quota snapshots relay to peer without Powertools and aggregate both members spend', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-quota-e2e-'));
  const ptA = join(root, 'pt-a');
  const ptB = join(root, 'pt-b-empty');
  const dataA = join(root, 'data-a');
  const dataB = join(root, 'data-b');
  for (const d of [ptA, ptB, dataA, dataB]) mkdirSync(d, { recursive: true });

  const now = Date.now();
  const observedAt = now - 60_000;
  writeQuotaFiles(ptA, observedAt);

  // 成员 A 有 2 次 Gemini 请求（共 $6）
  seedPowertoolsArchive(ptA, [
    { conversationId: 'a', id: 'a1', source: 'app', model: 'Gemini Neon (High)', timestampMs: observedAt - 25 * 60_000, inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, status: 'success', retries: 0 },
    { conversationId: 'a', id: 'a2', source: 'app', model: 'Gemini Neon (High)', timestampMs: observedAt - 20 * 60_000, inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, status: 'success', retries: 0 }
  ]);
  // 成员 B 完全没有 Powertools 缓存，仅靠原生或模拟数据：这里放一条原生不可见但通过 Powertools 归档的 $9 记录来模拟无快照成员
  seedPowertoolsArchive(ptB, [
    { conversationId: 'b', id: 'b1', source: 'app', model: 'Gemini Neon (High)', timestampMs: observedAt - 15 * 60_000, inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, status: 'success', retries: 0 },
    { conversationId: 'b', id: 'b2', source: 'app', model: 'Gemini Neon (High)', timestampMs: observedAt - 12 * 60_000, inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, status: 'success', retries: 0 },
    { conversationId: 'b', id: 'b3', source: 'app', model: 'Gemini Neon (High)', timestampMs: observedAt - 10 * 60_000, inputTokens: 1_000_000, cacheReadTokens: 0, outputTokens: 0, status: 'success', retries: 0 }
  ]);

  const sA = await startSidecarServer({ port: 0, token: 'tA', home: root, powertoolsDataDir: ptA, pluginDataDir: dataA, enableScheduler: false, enableLanUdp: false, enableCdpInline: false, lanBindHost: '127.0.0.1' });
  const sB = await startSidecarServer({ port: 0, token: 'tB', home: root, powertoolsDataDir: ptB, pluginDataDir: dataB, enableScheduler: false, enableLanUdp: false, enableCdpInline: false, lanBindHost: '127.0.0.1' });

  try {
    await sA.dispatchRpc('save-config', { syncMode: 'lan', memberId: 'peer-a', memberName: '匿名-aaaa', familyToken: 'quota-test-secret', trackedAccount: '', lanPeerPort: 0 });
    await sB.dispatchRpc('save-config', { syncMode: 'lan', memberId: 'peer-b', memberName: '匿名-bbbb', familyToken: 'quota-test-secret', trackedAccount: '', lanPeerPort: 0, manualPeers: `127.0.0.1:${sA.lanNode.listenPort}` });

    const syncB = await sB.dispatchRpc('sync', {});
    assert.equal(syncB.peersSynced, 1);

    const famB = await sB.dispatchRpc('family', { range: 'week', source: 'all' });
    assert.equal(famB.sharedQuota.available, true);
    const g5 = famB.sharedQuota.pools.find(p => p.bucketId === 'gemini-5h');
    assert.ok(g5);
    assert.equal(g5.status, 'estimated');
    assert.equal(g5.contributingMemberCount, 2);
    // 5 次 Gemini Neon * 1M input * $3 = $15，已用 20% -> 满额 $75，剩余 $60
    assert.equal(g5.observedCostUsd, 15);
    assert.equal(g5.estimatedFullUsd, 75);
    assert.equal(g5.estimatedRemainingUsd, 60);

    // 默认不传 range 参数时应默认返回「重置周期」(cycle) 且 exactCycle=true
    const famDefault = await sB.dispatchRpc('family', {});
    assert.equal(famDefault.range.preset, 'cycle');
    assert.equal(famDefault.range.exactCycle, true);
  } finally {
    await sA.close();
    await sB.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('resolveResetCycleWindows, resolveDateRange(cycle/cycle-5h), and summarizeFamily exactWindow weighting', () => {
  const now = Math.floor(Date.now() / HOUR_MS) * HOUR_MS + 30 * 60_000;
  const resetWeekly = now + 5 * 86400_000;
  const reset5h = now + 4 * HOUR_MS;
  const expiredReset = now - 60_000;

  const cw = resolveResetCycleWindows([
    { bucketId: '3p-weekly', poolKey: 'claude', window: 'weekly', resetTimeMs: resetWeekly + HOUR_MS, observedAtMs: now },
    { bucketId: 'gemini-weekly', poolKey: 'gemini', window: 'weekly', resetTimeMs: resetWeekly, observedAtMs: now - 1000 },
    { bucketId: 'gemini-5h', poolKey: 'gemini', window: '5h', resetTimeMs: reset5h, observedAtMs: now },
    { bucketId: 'expired-5h', poolKey: 'gemini', window: '5h', resetTimeMs: expiredReset, observedAtMs: now }
  ], { now });

  assert.equal(cw.weekly.found, true);
  assert.equal(cw.weekly.poolKey, 'gemini');
  assert.equal(cw.weekly.startMs, resetWeekly - SEVEN_DAYS_MS);
  assert.equal(cw['5h'].found, true);
  assert.equal(cw['5h'].startMs, reset5h - FIVE_HOURS_MS);

  const rCycle = resolveDateRange('cycle', { now, cycleWindows: cw });
  assert.equal(rCycle.preset, 'cycle');
  assert.equal(rCycle.exactCycle, true);
  assert.equal(rCycle.startMs, resetWeekly - SEVEN_DAYS_MS);

  const rCycle5h = resolveDateRange('cycle-5h', { now, cycleWindows: cw });
  assert.equal(rCycle5h.preset, 'cycle-5h');
  assert.equal(rCycle5h.exactCycle, true);
  assert.equal(rCycle5h.startMs, reset5h - FIVE_HOURS_MS);

  // 无额度快照时安全回退到自然周 / 近 5 小时
  const rFallback = resolveDateRange('cycle', { now, tzOffsetMinutes: 480, cycleWindows: null });
  assert.equal(rFallback.preset, 'cycle');
  assert.equal(rFallback.exactCycle, false);
  const rFallback5h = resolveDateRange('cycle-5h', { now, cycleWindows: null });
  assert.equal(rFallback5h.exactCycle, false);
  assert.equal(rFallback5h.startMs, now - FIVE_HOURS_MS);

  // exactWindow: 跨半点边界历史小时桶按 50% 折算，当前进行中小时桶按 100% 计入，且 success+errors+recorded===requests
  // now = HH:30, cycleStart = (HH-1):30 -> prevHour=[(HH-1):00, HH:00) 重叠一半(5次/$5)，curHour=[HH:00, HH:30) 完整计入(4次/$4)
  const cycleStart = now - 60 * 60_000;
  const prevHour = Math.floor(cycleStart / HOUR_MS) * HOUR_MS;
  const curHour = Math.floor(now / HOUR_MS) * HOUR_MS;
  const fam = summarizeFamily(
    [{ memberId: 'm1', memberName: '匿名-0001', memberColor: '#ec4899' }],
    [
      { memberId: 'm1', hourMs: prevHour, source: 'app', modelId: 'gemini-neon', requests: 10, success: 8, errors: 2, recorded: 0, retries: 2, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 200, thinkingTokens: 0, costUsd: 10 },
      { memberId: 'm1', hourMs: curHour, source: 'app', modelId: 'gemini-neon', requests: 4, success: 4, errors: 0, recorded: 0, retries: 0, inputTokens: 400, cacheReadTokens: 0, outputTokens: 100, thinkingTokens: 0, costUsd: 4 }
    ],
    { startMs: cycleStart, endMs: now, exactWindow: true, now }
  );
  // prevHour 一半: 5 次 ($5) + curHour 全部: 4 次 ($4) = 9 次 ($9)
  assert.equal(fam.totals.requests, 9);
  assert.equal(fam.totals.success + fam.totals.errors + fam.totals.recorded, fam.totals.requests);
  assert.equal(fam.totals.costUsd, 9);
});

test('estimateSharedQuotaPools returns full untruncated contributors per pool with shareOfTotalPercent closing to 100%', () => {
  const now = Date.UTC(2026, 6, 10, 12, 0, 0);
  const hourStart = now - 2 * HOUR_MS;
  const members = [
    { memberId: 'm1', memberName: 'A', memberColor: '#ec4899' },
    { memberId: 'm2', memberName: 'B', memberColor: '#3b82f6' },
    { memberId: 'm3', memberName: 'C', memberColor: '#10b981' },
    { memberId: 'm4', memberName: 'D', memberColor: '#f59e0b' }
  ];
  const quotaSnapshots = [
    { bucketId: 'gemini-weekly', poolKey: 'gemini', displayName: 'Gemini', window: 'weekly', remainingFraction: 0.4, resetTimeMs: now + 3 * 86400_000, observedAtMs: now },
    { bucketId: '3p-weekly', poolKey: 'claude', displayName: 'Claude / GPT', window: 'weekly', remainingFraction: 0.8, resetTimeMs: now + 3 * 86400_000, observedAtMs: now }
  ];
  const hourlyBuckets = [
    { memberId: 'm1', hourMs: hourStart, modelId: 'gemini-neon', requests: 4, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 0, costUsd: 40 },
    { memberId: 'm2', hourMs: hourStart, modelId: 'gemini-neon', requests: 3, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 0, costUsd: 30 },
    { memberId: 'm3', hourMs: hourStart, modelId: 'gemini-neon', requests: 2, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 0, costUsd: 20 },
    { memberId: 'm4', hourMs: hourStart, modelId: 'gemini-neon', requests: 1, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 0, costUsd: 10 },
    { memberId: 'm2', hourMs: hourStart, modelId: 'claude-sonnet-5-5', requests: 2, inputTokens: 500, cacheReadTokens: 0, outputTokens: 0, costUsd: 5 }
  ];

  const res = estimateSharedQuotaPools({ quotaSnapshots, hourlyBuckets, members, now });
  const gWeek = res.pools.find(p => p.bucketId === 'gemini-weekly');
  const cWeek = res.pools.find(p => p.bucketId === '3p-weekly');

  assert.equal(gWeek.topContributors.length, 3);
  assert.equal(gWeek.contributors.length, 4);
  assert.equal(gWeek.contributors[0].memberId, 'm1');
  assert.equal(gWeek.contributors[0].shareOfUsedPercent, 40);
  assert.equal(gWeek.contributors[0].shareOfTotalPercent, 24);
  assert.equal(gWeek.contributors[3].memberId, 'm4');
  assert.equal(gWeek.contributors[3].shareOfTotalPercent, 6);
  const gSum = gWeek.contributors.reduce((s, c) => s + c.shareOfTotalPercent, 0) + gWeek.remainingPercent;
  assert.equal(Math.round(gSum * 10) / 10, 100);

  // Claude 池独立计算，不混入 Gemini 消耗
  assert.equal(cWeek.contributors.length, 1);
  assert.equal(cWeek.contributors[0].memberId, 'm2');
  assert.equal(cWeek.contributors[0].shareOfUsedPercent, 100);
  assert.equal(cWeek.contributors[0].shareOfTotalPercent, 20);
});
