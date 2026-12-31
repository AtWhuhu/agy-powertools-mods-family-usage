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
import { readPowertoolsIncludeCli, readPowertoolsUsage, sanitizeUsageRecord } from '../lib/usage-reader.mjs';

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

function writeMockPowertoolsCaches(ptDir, { archiveRows = [], cachedRows = [] } = {}) {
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
