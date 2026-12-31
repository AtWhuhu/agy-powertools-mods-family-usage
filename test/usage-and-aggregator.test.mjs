import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  HOUR_MS,
  aggregateRecordsToHourlyBuckets,
  compareSemver,
  detectNewerPeerVersion,
  resolveDateRange,
  summarizeBuckets,
  summarizeFamily,
  validateSyncPayload
} from '../lib/aggregator.mjs';
import { BASELINE_RATES, canonicalModelId, estimateRequestCost, modelDisplayName } from '../lib/pricing.mjs';
import {
  readPowertoolsDisabledAcpSourceIds,
  readPowertoolsExternalAcpOptions,
  readPowertoolsIncludeCli,
  readPowertoolsUsage,
  sanitizeUsageRecord
} from '../lib/usage-reader.mjs';

test('canonicalModelId and modelDisplayName match Powertools conventions', () => {
  assert.equal(canonicalModelId('Gemini Neon (High)'), 'gemini-neon');
  assert.equal(canonicalModelId('gemini-4-neon'), 'gemini-neon');
  assert.equal(canonicalModelId('Claude Opus 5.5 (Thinking)'), 'claude-opus-5-5');
  assert.equal(canonicalModelId('Orchestrator (Neon)'), 'gemini-pro-orchestrator-neon');
  assert.equal(modelDisplayName('gemini-neon'), 'Gemini Neon');
  assert.equal(modelDisplayName('claude-opus-5-5'), 'Claude Opus 5.5');
});

test('estimateRequestCost computes uncached input + cache read + output cost', () => {
  const cost = estimateRequestCost(
    {
      model: 'Gemini Neon (High)',
      inputTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
      outputTokens: 100_000,
      timestampMs: Date.UTC(2026, 11, 29, 4, 0, 0)
    },
    BASELINE_RATES
  );
  // 1M*3 + 1M*0.15 + 0.1M*15 = 3 + 0.15 + 1.5 = 4.65
  assert.equal(Number(cost.toFixed(4)), 4.65);

  const orchExecCost = estimateRequestCost(
    {
      model: 'Orchestrator (Carbon)',
      role: 'execution',
      inputTokens: 1_000_000,
      cacheReadTokens: 0,
      outputTokens: 0
    },
    BASELINE_RATES
  );
  // Orchestrator execution maps to gemini-hydrogen ($1.5 / 1M input)
  assert.equal(Number(orchExecCost.toFixed(4)), 1.5);
});

test('sanitizeUsageRecord strips all private fields and counts retryErrors accurately', () => {
  const raw = {
    id: 'req-1',
    conversationId: 'conv-secret-123',
    projectName: 'SecretProject',
    projectPath: 'F:/secret/repo',
    accountEmail: 'alice@example.com',
    deviceId: 'dev-secret',
    source: 'APP',
    model: 'Gemini Neon (High)',
    timestampMs: Date.UTC(2026, 11, 29, 3, 15, 0),
    inputTokens: 1000,
    cacheReadTokens: 9000,
    outputTokens: 500,
    thinkingTokens: 200,
    responseTokens: 300,
    status: 'success',
    error: '',
    retries: 2,
    retryErrors: ['429 rate limit', '503 temp error']
  };
  const clean = sanitizeUsageRecord(raw, BASELINE_RATES);
  assert.ok(clean);
  assert.equal(clean.source, 'app');
  assert.equal(clean.modelId, 'gemini-neon');
  assert.equal(clean.retries, 2);
  assert.equal('conversationId' in clean, false);
  assert.equal('projectName' in clean, false);
  assert.equal('projectPath' in clean, false);
  assert.equal('accountEmail' in clean, false);
  assert.equal('deviceId' in clean, false);
  assert.equal('error' in clean, false);
  assert.equal('retryErrors' in clean, false);
});

test('aggregateRecordsToHourlyBuckets groups by hour, source, model without leaking private keys', () => {
  const baseHour = Math.floor(Date.UTC(2026, 11, 29, 3, 0, 0) / HOUR_MS) * HOUR_MS;
  const r1 = sanitizeUsageRecord({
    model: 'Gemini Neon (High)',
    source: 'app',
    timestampMs: baseHour + 60_000,
    inputTokens: 1000,
    cacheReadTokens: 9000,
    outputTokens: 200,
    status: 'success',
    retries: 1,
    projectPath: 'C:/private'
  }, BASELINE_RATES);
  const r2 = sanitizeUsageRecord({
    model: 'gemini-4-neon',
    source: 'app',
    timestampMs: baseHour + 120_000,
    inputTokens: 2000,
    cacheReadTokens: 8000,
    outputTokens: 300,
    status: 'error',
    error: 'timeout',
    retries: 0
  }, BASELINE_RATES);

  const buckets = aggregateRecordsToHourlyBuckets([r1, r2]);
  assert.equal(buckets.length, 1);
  assert.equal(buckets[0].hourMs, baseHour);
  assert.equal(buckets[0].requests, 2);
  assert.equal(buckets[0].success, 1);
  assert.equal(buckets[0].errors, 1);
  assert.equal(buckets[0].retries, 1);
  assert.equal(buckets[0].inputTokens, 3000);
  assert.equal(buckets[0].cacheReadTokens, 17000);
  assert.equal(buckets[0].outputTokens, 500);

  const summary = summarizeBuckets(buckets, { startMs: baseHour, endMs: baseHour + HOUR_MS });
  assert.equal(summary.totalInputTokens, 20000);
  assert.equal(summary.totalTokens, 20500);
  assert.equal(summary.cacheHitPercent, 85);
  assert.equal(summary.sparkline.length, 32);
  assert.equal(summary.models[0].displayName, 'Gemini Neon');
});

test('resolveDateRange computes Monday week boundary in specified timezone offset', () => {
  // 2026-12-29 is Tuesday in UTC+8 (11:00 CST = 03:00 UTC)
  const now = Date.UTC(2026, 11, 29, 3, 0, 0);
  const week = resolveDateRange('week', { now, tzOffsetMinutes: 480 });
  // Monday 2026-12-28 00:00:00+08:00 = 2026-12-27 16:00:00 UTC
  assert.equal(week.startMs, Date.UTC(2026, 11, 27, 16, 0, 0));
  assert.equal(week.endMs, now);
});

test('summarizeFamily ranks members and calculates exact share percentages', () => {
  const hour = Math.floor(Date.UTC(2026, 11, 29, 3, 0, 0) / HOUR_MS) * HOUR_MS;
  const members = [
    { memberId: 'alice', memberName: 'Alice', memberColor: '#3b82f6', lastSyncedAtMs: hour + 1000 },
    { memberId: 'bob', memberName: 'Bob', memberColor: '#ec4899', lastSyncedAtMs: hour + 2000 }
  ];
  const rows = [
    { memberId: 'alice', hourMs: hour, source: 'app', modelId: 'gemini-neon', requests: 10, success: 10, errors: 0, recorded: 0, retries: 0, inputTokens: 1000, cacheReadTokens: 2000, outputTokens: 500, thinkingTokens: 100, costUsd: 1.0 },
    { memberId: 'bob', hourMs: hour, source: 'app', modelId: 'gemini-helium', requests: 30, success: 29, errors: 1, recorded: 0, retries: 2, inputTokens: 2000, cacheReadTokens: 4000, outputTokens: 500, thinkingTokens: 100, costUsd: 3.0 }
  ];
  const fam = summarizeFamily(members, rows, { startMs: hour, endMs: hour + HOUR_MS });
  assert.equal(fam.totals.requests, 40);
  assert.equal(fam.totals.totalTokens, 10000);
  assert.equal(fam.totals.costUsd, 4);
  assert.equal(fam.members[0].memberId, 'bob');
  assert.equal(fam.members[0].tokenSharePercent, 65);
  assert.equal(fam.members[1].memberId, 'alice');
  assert.equal(fam.members[1].tokenSharePercent, 35);
});

test('validateSyncPayload enforces schema, memberId format, and bucket sanitization', () => {
  const bad = validateSyncPayload({ schemaVersion: 2, memberId: 'a', memberName: 'x', buckets: [] });
  assert.equal(bad.ok, false);

  const badId = validateSyncPayload({ schemaVersion: 1, memberId: 'INVALID ID!', memberName: 'Alice', buckets: [] });
  assert.equal(badId.ok, false);

  const hour = Math.floor(Date.UTC(2026, 11, 29, 3, 0, 0) / HOUR_MS) * HOUR_MS;
  const good = validateSyncPayload({
    schemaVersion: 1,
    memberId: 'alice-pc',
    memberName: 'Alice\u0000',
    memberColor: '#EC4899',
    buckets: [
      { hourMs: hour + 1234, source: 'app', modelId: 'gemini-neon', requests: 2, success: 2, errors: 0, recorded: 0, retries: 0, inputTokens: 100, cacheReadTokens: 900, outputTokens: 50, thinkingTokens: 10, costUsd: 0.1234567 },
      // 同一小时/来源/模型重复桶在校验时合并去重（取最新）
      { hourMs: hour + 9999, source: 'app', modelId: 'gemini-neon', requests: 5, success: 5, errors: 0, recorded: 0, retries: 0, inputTokens: 500, cacheReadTokens: 4500, outputTokens: 200, thinkingTokens: 50, costUsd: 0.5 }
    ]
  });
  assert.equal(good.ok, true);
  assert.equal(good.value.memberName, 'Alice');
  assert.equal(good.value.buckets.length, 1);
  assert.equal(good.value.buckets[0].hourMs, hour);
  assert.equal(good.value.buckets[0].requests, 5);
});

test('compareSemver and detectNewerPeerVersion find highest peer version cleanly', () => {
  assert.equal(compareSemver('1.0.2', '1.0.1'), 1);
  assert.equal(compareSemver('v1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.2', '1.0.2'), 0);
  assert.equal(compareSemver('1.0.1', '1.0.2'), -1);
  assert.equal(compareSemver('invalid', '1.0.0'), null);

  const none = detectNewerPeerVersion('1.0.3', [
    { memberId: 'a', memberName: 'Alice', pluginVersion: '1.0.2' },
    { memberId: 'b', memberName: 'Bob', pluginVersion: '1.0.3' }
  ]);
  assert.equal(none.available, false);

  const found = detectNewerPeerVersion('1.0.2', [
    { memberId: 'a', memberName: 'Alice', pluginVersion: '1.0.3' },
    { memberId: 'b', memberName: 'Bob', pluginVersion: '1.1.0' },
    { memberId: 'c', memberName: 'Carol', pluginVersion: '1.1.0' }
  ]);
  assert.equal(found.available, true);
  assert.equal(found.latestVersion, '1.1.0');
  assert.deepEqual(found.fromMembers, ['Bob', 'Carol']);
  assert.match(found.upgradePrompt, /v1\.1\.0/);
});

function writeMockPowertoolsCaches(ptDir, { archiveRows = [], cachedRows = [], archiveJson = null, dbEventsJson = null } = {}) {
  mkdirSync(ptDir, { recursive: true });
  if (archiveRows.length > 0) {
    const db = new DatabaseSync(join(ptDir, 'usage-history-cache.sqlite'));
    db.exec('CREATE TABLE archive_events (conversation_id TEXT, id TEXT, timestamp_ms INTEGER, payload TEXT);');
    const stmt = db.prepare('INSERT INTO archive_events (conversation_id, id, timestamp_ms, payload) VALUES (?, ?, ?, ?)');
    for (const r of archiveRows) {
      stmt.run(r.conversation_id, r.id, r.timestamp_ms, JSON.stringify(r.payload));
    }
    db.close();
  }
  if (cachedRows.length > 0) {
    const db = new DatabaseSync(join(ptDir, 'db-events-cache.sqlite'));
    db.exec('CREATE TABLE cached_events (payload TEXT);');
    const stmt = db.prepare('INSERT INTO cached_events (payload) VALUES (?)');
    for (const r of cachedRows) {
      stmt.run(JSON.stringify(r));
    }
    db.close();
  }
  if (archiveJson !== null) {
    writeFileSync(join(ptDir, 'usage-history-cache.json'), JSON.stringify(archiveJson));
  }
  if (dbEventsJson !== null) {
    writeFileSync(join(ptDir, 'db-events-cache.json'), JSON.stringify(dbEventsJson));
  }
}

test('readPowertoolsUsage merges CLI caches following includeCliUsage, timeline, isolation, and fallback keys', () => {
  const home = mkdtempSync(join(tmpdir(), 'fu-cli-merge-'));
  try {
    const ptDir = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
    const cliPtDir = join(home, '.gemini', 'antigravity-cli', 'plugin_data', 'agy-powertools');
    const t1 = Date.UTC(2026, 11, 30, 1, 0, 0);
    const t2 = Date.UTC(2026, 11, 30, 2, 0, 0);
    const t3 = Date.UTC(2026, 11, 30, 3, 0, 0);

    // 桌面端与 CLI 的 cached_events 均故意不带 id，验证兜底 key 不冲突
    writeMockPowertoolsCaches(ptDir, {
      archiveRows: [
        {
          conversation_id: 'app-conv-1',
          id: 'a1',
          timestamp_ms: t1,
          payload: { conversationId: 'app-conv-1', id: 'a1', source: 'app', model: 'Gemini Neon', timestampMs: t1, inputTokens: 100, status: 'success' }
        }
      ],
      cachedRows: [
        { model: 'Gemini Neon', timestampMs: t2, inputTokens: 200, status: 'success' }
      ]
    });
    writeMockPowertoolsCaches(cliPtDir, {
      archiveRows: [
        {
          conversation_id: 'cli-conv-1',
          id: 'c1',
          timestamp_ms: t1 + 1000,
          payload: { conversationId: 'cli-conv-1', id: 'c1', model: 'Gemini Neon', timestampMs: t1 + 1000, inputTokens: 300, status: 'success' }
        }
      ],
      cachedRows: [
        { source: 'cli', model: 'Gemini Neon', timestampMs: t3, inputTokens: 400, status: 'success' }
      ]
    });

    // (a) 无 settings.json 时默认开启 CLI 合并，不传 source 的 CLI 记录补为 'cli'，无 id 兜底 key 不互相覆盖
    assert.equal(readPowertoolsIncludeCli(ptDir), true);
    const mergedRes = readPowertoolsUsage({ home, env: {}, rates: BASELINE_RATES, allowNativeFallback: false });
    assert.equal(mergedRes.available, true);
    assert.equal(mergedRes.cliIncluded, true);
    assert.equal(mergedRes.records.length, 4);
    assert.equal(mergedRes.cliRecordCount, 2);
    assert.equal(mergedRes.records.filter(r => r.source === 'app').length, 2);

    // (b) includeCliUsage: false 时排除 CLI
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({ includeCliUsage: false }));
    assert.equal(readPowertoolsIncludeCli(ptDir), false);
    const appOnlyRes = readPowertoolsUsage({ home, env: {}, rates: BASELINE_RATES, allowNativeFallback: false });
    assert.equal(appOnlyRes.cliIncluded, false);
    assert.equal(appOnlyRes.records.length, 2);
    assert.equal(appOnlyRes.cliRecordCount, 0);

    // (c) 开启后按 account-timeline.json 过滤 trackedAccount，CLI 记录同样按时间线归属
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({ includeCliUsage: true }));
    writeFileSync(join(ptDir, 'account-timeline.json'), JSON.stringify([
      { email: 'alice@example.com', sinceMs: t1 },
      { email: 'bob@example.com', sinceMs: t2 }
    ]));
    const aliceRes = readPowertoolsUsage({ home, env: {}, trackedAccount: 'alice@example.com', rates: BASELINE_RATES, allowNativeFallback: false });
    assert.equal(aliceRes.records.length, 2);
    assert.equal(aliceRes.cliRecordCount, 1);

    // (d) powertoolsDataDir 不在 antigravity 目录下时，不读取外部 CLI 目录
    const isolatedPtDir = join(home, 'custom-isolated-pt');
    writeMockPowertoolsCaches(isolatedPtDir, {
      cachedRows: [{ source: 'app', model: 'Gemini Neon', timestampMs: t2, inputTokens: 100, status: 'success' }]
    });
    const isolatedRes = readPowertoolsUsage({
      powertoolsDataDir: isolatedPtDir,
      home,
      env: {},
      rates: BASELINE_RATES,
      allowNativeFallback: false
    });
    assert.equal(isolatedRes.records.length, 1);
    assert.equal(isolatedRes.cliRecordCount, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('readPowertoolsUsage merges external ACP caches following settings toggles and Powertools account attribution', () => {
  const home = mkdtempSync(join(tmpdir(), 'fu-ext-acp-'));
  try {
    const ptDir = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
    const t1 = Date.UTC(2026, 11, 30, 1, 0, 0);
    const t2 = Date.UTC(2026, 11, 30, 2, 0, 0);

    // 主目录写一条 app 记录，时间线 t1 指向 alice，但再放一条自带 bob 邮箱的 app 记录
    writeMockPowertoolsCaches(ptDir, {
      archiveRows: [
        {
          conversation_id: 'app-c1',
          id: 'a1',
          timestamp_ms: t1,
          payload: { conversationId: 'app-c1', id: 'a1', source: 'app', model: 'Gemini Neon', timestampMs: t1, inputTokens: 100, status: 'success' }
        },
        {
          conversation_id: 'app-c2',
          id: 'a2',
          timestamp_ms: t1 + 500,
          payload: { conversationId: 'app-c2', id: 'a2', source: 'app', accountEmail: 'bob@example.com', model: 'Gemini Neon', timestampMs: t1 + 500, inputTokens: 150, status: 'success' }
        }
      ]
    });

    // 外部目录 1：sqlite 里的 orca（1 条带 alice 邮箱，1 条无邮箱）
    writeMockPowertoolsCaches(join(ptDir, 'external', '0123456789abcdef'), {
      archiveRows: [
        {
          conversation_id: 'orca-c1',
          id: 'o1',
          timestamp_ms: t1 + 1000,
          payload: { conversationId: 'orca-c1', id: 'o1', source: 'orca', accountEmail: 'alice@example.com', model: 'Gemini Neon', timestampMs: t1 + 1000, inputTokens: 200, status: 'success' }
        }
      ],
      cachedRows: [
        { source: 'orca', model: 'Gemini Neon', timestampMs: t2, inputTokens: 250, status: 'success' }
      ]
    });

    // 外部目录 2：json 里的 t3 / kettu / acp / 缺 source（无 id 验证兜底 key 不冲突）
    writeMockPowertoolsCaches(join(ptDir, 'external', 'fedcba9876543210'), {
      archiveJson: [
        { source: 't3', model: 'Gemini Neon', timestampMs: t1 + 2000, inputTokens: 300, status: 'success' },
        { model: 'Gemini Neon', timestampMs: t1 + 3000, inputTokens: 350, status: 'success' }
      ],
      dbEventsJson: {
        version: 4,
        files: {
          'c1.db': {
            stamp: '1:1',
            events: [
              { source: 'kettu', model: 'Gemini Neon', timestampMs: t2 + 1000, inputTokens: 400, status: 'success' },
              { source: 'acp', model: 'Gemini Neon', timestampMs: t2 + 2000, inputTokens: 450, status: 'success' }
            ]
          }
        }
      }
    });

    // 非法目录名：必须被忽略
    writeMockPowertoolsCaches(join(ptDir, 'external', 'not-a-hash'), {
      cachedRows: [
        { source: 'orca', model: 'Gemini Neon', timestampMs: t2 + 3000, inputTokens: 999, status: 'success' }
      ]
    });

    // (a) 无 settings.json 时外部开关默认全关
    assert.deepEqual(readPowertoolsExternalAcpOptions(ptDir), { t3: false, orca: false, kettu: false, acp: false });
    const defaultRes = readPowertoolsUsage({ home, env: {}, rates: BASELINE_RATES, allowNativeFallback: false });
    assert.equal(defaultRes.externalIncluded, false);
    assert.equal(defaultRes.externalRecordCount, 0);
    assert.equal(defaultRes.records.length, 2);

    // (b) 仅开启 includeOrcaAcp 时只计入 orca（2 条），非法目录被忽略
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({ includeOrcaAcp: true }));
    const orcaOnlyRes = readPowertoolsUsage({ home, env: {}, rates: BASELINE_RATES, allowNativeFallback: false });
    assert.equal(orcaOnlyRes.externalIncluded, true);
    assert.equal(orcaOnlyRes.externalRecordCount, 2);
    assert.equal(orcaOnlyRes.records.length, 4);
    assert.equal(orcaOnlyRes.records.filter(r => r.source === 'orca').length, 2);

    // (c) 开启 includeExternalAcp 时四类全部计入，缺 source 计为 t3，兜底 key 无冲突（2 app + 6 external）
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({ includeExternalAcp: true }));
    const allExtRes = readPowertoolsUsage({ home, env: {}, rates: BASELINE_RATES, allowNativeFallback: false });
    assert.equal(allExtRes.externalIncluded, true);
    assert.equal(allExtRes.externalRecordCount, 6);
    assert.equal(allExtRes.records.length, 8);
    assert.equal(allExtRes.records.filter(r => r.source === 't3').length, 2);
    assert.equal(allExtRes.records.filter(r => r.source === 'kettu').length, 1);
    assert.equal(allExtRes.records.filter(r => r.source === 'acp').length, 1);

    // (d)(e) trackedAccount='alice@example.com' + timeline 指向 alice：
    //        - a1（app 无邮箱，时间线=alice）计入
    //        - a2（app 自带 bob 邮箱）排除（验证自带邮箱优先于时间线）
    //        - o1（orca 自带 alice 邮箱）计入
    //        - 其余无邮箱外部记录均排除
    writeFileSync(join(ptDir, 'account-timeline.json'), JSON.stringify([
      { email: 'alice@example.com', sinceMs: t1 }
    ]));
    const aliceRes = readPowertoolsUsage({
      home,
      env: {},
      trackedAccount: 'alice@example.com',
      rates: BASELINE_RATES,
      allowNativeFallback: false
    });
    assert.equal(aliceRes.records.length, 2);
    assert.equal(aliceRes.externalRecordCount, 1);
    assert.equal(aliceRes.records.filter(r => r.source === 'app').length, 1);
    assert.equal(aliceRes.records.filter(r => r.source === 'orca').length, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('readPowertoolsUsage reads JSON-only main + CLI + external caches together and honors disabledAcpSourceIds', () => {
  const home = mkdtempSync(join(tmpdir(), 'fu-json-v220-'));
  try {
    const ptDir = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
    const cliPtDir = join(home, '.gemini', 'antigravity-cli', 'plugin_data', 'agy-powertools');
    const orcaHash = '283153e469b81df2';
    const t3Hash = '99aa11bb22cc33dd';
    const t1 = Date.UTC(2026, 11, 31, 1, 0, 0);
    const t2 = Date.UTC(2026, 11, 31, 2, 0, 0);
    const t3 = Date.UTC(2026, 11, 31, 3, 0, 0);

    // 模拟 Powertools v2.20+ 纯 .json 缓存（无 .sqlite）：主目录 + CLI + external/
    writeMockPowertoolsCaches(ptDir, {
      archiveJson: [
        { conversationId: 'app-c1', id: 'app-1', source: 'app', model: 'Gemini Neon', timestampMs: t1, inputTokens: 100, outputTokens: 20, status: 'success' }
      ],
      dbEventsJson: {
        version: 4,
        files: {
          'app-c1.db': {
            stamp: '1:1|',
            events: [
              { conversationId: 'app-c1', id: 'app-1', source: 'app', model: 'Gemini Neon', timestampMs: t1, inputTokens: 100, outputTokens: 20, status: 'success' },
              { conversationId: 'app-c1', id: 'app-2', source: 'app', model: 'Gemini Neon', timestampMs: t2, inputTokens: 150, outputTokens: 30, status: 'success' }
            ]
          }
        }
      }
    });
    writeMockPowertoolsCaches(cliPtDir, {
      dbEventsJson: {
        version: 4,
        files: {
          'cli-c1.db': {
            stamp: '2:2|',
            events: [
              { conversationId: 'cli-c1', id: 'cli-1', model: 'Gemini Neon', timestampMs: t2, inputTokens: 200, outputTokens: 40, status: 'success' }
            ]
          }
        }
      }
    });
    writeMockPowertoolsCaches(join(ptDir, 'external', orcaHash), {
      dbEventsJson: {
        version: 4,
        files: {
          'orca-c1.db': {
            stamp: '3:3|',
            events: [
              { conversationId: 'orca-c1', id: 'orca-1', source: 'orca', model: 'Gemini Neon', timestampMs: t3, inputTokens: 300, outputTokens: 50, status: 'success' }
            ]
          }
        }
      }
    });
    writeMockPowertoolsCaches(join(ptDir, 'external', t3Hash), {
      archiveJson: [
        { conversationId: 't3-c1', id: 't3-1', source: 't3', model: 'Gemini Neon', timestampMs: t3, inputTokens: 400, outputTokens: 60, status: 'success' }
      ]
    });

    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({
      includeCliUsage: true,
      includeExternalAcp: true
    }));

    // 即使 external/ 存在，主目录 usage-history-cache.json / db-events-cache.json 与 CLI JSON 缓存都不应被跳过
    const merged = readPowertoolsUsage({ home, env: {}, rates: BASELINE_RATES, allowNativeFallback: false });
    assert.equal(merged.available, true);
    assert.equal(merged.source, 'json-merged');
    assert.equal(merged.records.length, 5);
    assert.equal(merged.records.filter(r => r.source === 'app').length, 2);
    assert.equal(merged.cliRecordCount, 1);
    assert.equal(merged.externalRecordCount, 2);
    assert.equal(merged.records.filter(r => r.source === 'orca').length, 1);

    // disabledAcpSourceIds 可精确跳过被禁用的 external/<hash>/ 目录
    const disabledId = `acp-${orcaHash.slice(0, 12)}`;
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({
      includeCliUsage: true,
      includeExternalAcp: true,
      disabledAcpSourceIds: [disabledId]
    }));
    assert.equal(readPowertoolsDisabledAcpSourceIds(ptDir).has(disabledId), true);
    const filtered = readPowertoolsUsage({ home, env: {}, rates: BASELINE_RATES, allowNativeFallback: false });
    assert.equal(filtered.records.length, 4);
    assert.equal(filtered.externalRecordCount, 1);
    assert.equal(filtered.records.filter(r => r.source === 'orca').length, 0);
    assert.equal(filtered.records.filter(r => r.source === 't3').length, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
