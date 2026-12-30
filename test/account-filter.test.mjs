import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  listLocalAccounts,
  maskAccountEmail,
  normalizeAccountEmail,
  readAccountTimeline,
  resolveAccountAt,
  sanitizeAccountLabel
} from '../lib/account-filter.mjs';
import { createConfigStore } from '../lib/config-store.mjs';
import { validateGossipPayload } from '../lib/lan-p2p.mjs';
import { createLanMeshStore } from '../lib/lan-store.mjs';
import { readLocalQuotaSnapshots } from '../lib/quota-estimator.mjs';
import { readPowertoolsUsage } from '../lib/usage-reader.mjs';

function makeTempDir(prefix = 'fu-acct-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('normalizeAccountEmail cleans valid emails and rejects invalid inputs', () => {
  assert.equal(normalizeAccountEmail('  Family@Example.COM \n'), 'family@example.com');
  assert.equal(normalizeAccountEmail('not-an-email'), '');
  assert.equal(normalizeAccountEmail('a@b@c.com'), '');
  assert.equal(normalizeAccountEmail('alice@corp.com extra'), '');
  assert.equal(normalizeAccountEmail(''), '');
  assert.equal(normalizeAccountEmail(null), '');
});

test('readAccountTimeline sorts, folds consecutive duplicates, and resolves timestamps', () => {
  const ptDir = makeTempDir();
  try {
    writeFileSync(
      join(ptDir, 'account-timeline.json'),
      JSON.stringify([
        { email: 'solo@example.com', sinceMs: 3000 },
        { email: 'Family@Example.com', sinceMs: 1000 },
        { email: 'family@example.com', sinceMs: 2000 },
        { email: 'family@example.com', sinceMs: 5000 }
      ]),
      'utf8'
    );

    const timeline = readAccountTimeline(ptDir);
    assert.deepEqual(timeline, [
      { email: 'family@example.com', sinceMs: 1000 },
      { email: 'solo@example.com', sinceMs: 3000 },
      { email: 'family@example.com', sinceMs: 5000 }
    ]);

    assert.equal(resolveAccountAt(timeline, 999), '');
    assert.equal(resolveAccountAt(timeline, 1000), 'family@example.com');
    assert.equal(resolveAccountAt(timeline, 2999), 'family@example.com');
    assert.equal(resolveAccountAt(timeline, 3000), 'solo@example.com');
    assert.equal(resolveAccountAt(timeline, 4999), 'solo@example.com');
    assert.equal(resolveAccountAt(timeline, 5000), 'family@example.com');
    assert.equal(resolveAccountAt(timeline, 999999), 'family@example.com');
  } finally {
    rmSync(ptDir, { recursive: true, force: true });
  }
});

test('listLocalAccounts merges timeline and quota snapshot accounts without duplicating', () => {
  const ptDir = makeTempDir();
  try {
    const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
    writeFileSync(
      join(ptDir, 'account-timeline.json'),
      JSON.stringify([
        { email: 'family@example.com', sinceMs: baseMs },
        { email: 'solo@example.com', sinceMs: baseMs + 10000 }
      ]),
      'utf8'
    );
    writeFileSync(
      join(ptDir, 'quota-snapshots.json'),
      JSON.stringify({
        'family@example.com': {
          email: 'family@example.com',
          observedAt: baseMs + 20000,
          groups: []
        },
        'extra@example.com': {
          email: 'extra@example.com',
          observedAt: baseMs + 5000,
          groups: []
        }
      }),
      'utf8'
    );

    const accounts = listLocalAccounts({ powertoolsDataDir: ptDir });
    assert.equal(accounts.length, 3);
    assert.equal(accounts[0].email, 'family@example.com');
    assert.equal(accounts[0].hasSnapshot, true);
    assert.equal(accounts[0].timelineCount, 1);
    assert.equal(accounts[1].email, 'solo@example.com');
    assert.equal(accounts[1].hasSnapshot, false);
    assert.equal(accounts[2].email, 'extra@example.com');
    assert.equal(accounts[2].hasSnapshot, true);
    assert.equal(accounts[2].timelineCount, 0);
  } finally {
    rmSync(ptDir, { recursive: true, force: true });
  }
});

test('readPowertoolsUsage filters records by trackedAccount using timeline and never leaks emails', () => {
  const ptDir = makeTempDir();
  try {
    const t0 = Date.UTC(2026, 6, 1, 10, 0, 0);
    writeFileSync(
      join(ptDir, 'usage-history-cache.json'),
      JSON.stringify([
        { id: 'r0', conversationId: 'c1', timestampMs: t0 - 1000, source: 'app', model: 'Gemini Hydrogen', status: 'success', inputTokens: 100, outputTokens: 50 },
        { id: 'r1', conversationId: 'c1', timestampMs: t0 + 1000, source: 'app', model: 'Gemini Hydrogen', status: 'success', inputTokens: 200, outputTokens: 80 },
        { id: 'r2', conversationId: 'c1', timestampMs: t0 + 5000, source: 'app', model: 'Gemini Neon', status: 'success', inputTokens: 500, outputTokens: 200 },
        { id: 'r3', conversationId: 'c2', timestampMs: t0 + 9000, source: 'app', model: 'Gemini Carbon', status: 'success', inputTokens: 300, outputTokens: 120 }
      ]),
      'utf8'
    );

    // 未有 timeline 时指定账号应安全返回空记录，避免混入全部账号
    const noTimeline = readPowertoolsUsage({
      powertoolsDataDir: ptDir,
      allowNativeFallback: false,
      trackedAccount: 'family@example.com'
    });
    assert.equal(noTimeline.available, true);
    assert.equal(noTimeline.reason, 'account-timeline-unavailable');
    assert.equal(noTimeline.records.length, 0);

    writeFileSync(
      join(ptDir, 'account-timeline.json'),
      JSON.stringify([
        { email: 'family@example.com', sinceMs: t0 },
        { email: 'solo@example.com', sinceMs: t0 + 4000 },
        { email: 'family@example.com', sinceMs: t0 + 8000 }
      ]),
      'utf8'
    );

    const familyRes = readPowertoolsUsage({
      powertoolsDataDir: ptDir,
      allowNativeFallback: false,
      trackedAccount: 'Family@Example.com'
    });
    assert.equal(familyRes.available, true);
    assert.equal(familyRes.reason, '');
    assert.equal(familyRes.records.length, 2);
    assert.deepEqual(
      familyRes.records.map(r => r.inputTokens),
      [200, 300]
    );
    assert.equal('accountEmail' in familyRes.records[0], false);
    assert.equal('email' in familyRes.records[0], false);

    const soloRes = readPowertoolsUsage({
      powertoolsDataDir: ptDir,
      allowNativeFallback: false,
      trackedAccount: 'solo@example.com'
    });
    assert.equal(soloRes.records.length, 1);
    assert.equal(soloRes.records[0].inputTokens, 500);

    const allRes = readPowertoolsUsage({
      powertoolsDataDir: ptDir,
      allowNativeFallback: false,
      trackedAccount: ''
    });
    assert.equal(allRes.records.length, 4);
  } finally {
    rmSync(ptDir, { recursive: true, force: true });
  }
});

test('readLocalQuotaSnapshots selects only trackedAccount snapshot when configured', () => {
  const ptDir = makeTempDir();
  try {
    const now = Date.UTC(2026, 6, 1, 12, 0, 0);
    writeFileSync(
      join(ptDir, 'quota-snapshots.json'),
      JSON.stringify({
        'family@example.com': {
          email: 'family@example.com',
          observedAt: now - 60000,
          groups: [
            {
              displayName: 'Gemini Models',
              buckets: [
                { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.72, resetTimeMs: now + 86400000 }
              ]
            }
          ]
        },
        'solo@example.com': {
          email: 'solo@example.com',
          observedAt: now,
          groups: [
            {
              displayName: 'Gemini Models',
              buckets: [
                { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.99, resetTimeMs: now + 86400000 }
              ]
            }
          ]
        }
      }),
      'utf8'
    );

    const familySnaps = readLocalQuotaSnapshots({ powertoolsDataDir: ptDir, trackedAccount: 'family@example.com' });
    assert.equal(familySnaps.length, 1);
    assert.equal(familySnaps[0].remainingFraction, 0.72);

    const missingSnaps = readLocalQuotaSnapshots({ powertoolsDataDir: ptDir, trackedAccount: 'other@example.com' });
    assert.deepEqual(missingSnaps, []);

    const latestSnaps = readLocalQuotaSnapshots({ powertoolsDataDir: ptDir });
    assert.equal(latestSnaps.length, 1);
    assert.equal(latestSnaps[0].remainingFraction, 0.99);
  } finally {
    rmSync(ptDir, { recursive: true, force: true });
  }
});

test('config store persists and validates trackedAccount', () => {
  const dataDir = makeTempDir();
  try {
    const store = createConfigStore({ dataDir });
    assert.equal(store.get().trackedAccount, '');
    assert.equal(store.getPublicConfig().trackedAccount, '');
    assert.equal(store.get().shareAccountLabel, false);
    assert.equal(store.getPublicConfig().shareAccountLabel, false);

    store.update({ trackedAccount: '  Family@Example.COM ' });
    assert.equal(store.get().trackedAccount, 'family@example.com');
    assert.equal(store.getPublicConfig().trackedAccount, 'family@example.com');

    assert.throws(() => store.update({ trackedAccount: 'bad-email' }), /统计账号格式无效/);

    store.update({ trackedAccount: '' });
    assert.equal(store.get().trackedAccount, '');
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('lan-store upsertLocalMember clears stale buckets when replaceBuckets is true', () => {
  const dataDir = makeTempDir();
  const store = createLanMeshStore({ dataDir });
  try {
    const member = { memberId: 'member-test01', memberName: 'test', memberColor: '#ec4899', pluginVersion: '1.4.0' };
    const h1 = Date.UTC(2026, 6, 1, 10, 0, 0);
    const h2 = Date.UTC(2026, 6, 1, 11, 0, 0);

    store.upsertLocalMember(
      member,
      [
        { hourMs: h1, source: 'app', modelId: 'gemini-hydrogen', requests: 10, success: 10, errors: 0, recorded: 0, retries: 0, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 200, thinkingTokens: 0, costUsd: 0.1 },
        { hourMs: h2, source: 'app', modelId: 'gemini-neon', requests: 5, success: 5, errors: 0, recorded: 0, retries: 0, inputTokens: 500, cacheReadTokens: 0, outputTokens: 100, thinkingTokens: 0, costUsd: 0.05 }
      ],
      h2 + 1000
    );

    let snap = store.exportSnapshot();
    assert.equal(snap.buckets.length, 2);

    // 切换 trackedAccount 后仅剩 h1，replaceBuckets 应清掉旧的 h2
    store.upsertLocalMember(
      member,
      [
        { hourMs: h1, source: 'app', modelId: 'gemini-hydrogen', requests: 10, success: 10, errors: 0, recorded: 0, retries: 0, inputTokens: 1000, cacheReadTokens: 0, outputTokens: 200, thinkingTokens: 0, costUsd: 0.1 }
      ],
      h2 + 2000,
      { replaceBuckets: true }
    );

    snap = store.exportSnapshot();
    assert.equal(snap.buckets.length, 1);
    assert.equal(snap.buckets[0].hourMs, h1);
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('maskAccountEmail and sanitizeAccountLabel mask raw emails and keep safe labels', () => {
  assert.equal(maskAccountEmail('sunny@gmail.com'), 'su***@gmail.com');
  assert.equal(maskAccountEmail('ab@gmail.com'), 'a***@gmail.com');
  assert.equal(maskAccountEmail('A@gmail.com'), 'a***@gmail.com');
  assert.equal(maskAccountEmail('not-email'), '');

  assert.equal(sanitizeAccountLabel('su***@gmail.com'), 'su***@gmail.com');
  assert.equal(sanitizeAccountLabel('A***@gmail.com'), 'a***@gmail.com');
  assert.equal(sanitizeAccountLabel('sunny@gmail.com'), 'su***@gmail.com');
  assert.equal(sanitizeAccountLabel('realname***@company.com'), 're***@company.com');
  assert.equal(sanitizeAccountLabel('alice@corp.com ***@x'), '');
  assert.equal(sanitizeAccountLabel('arbitrary-text'), '');
  assert.equal(sanitizeAccountLabel('全部账号'), '全部账号');
  assert.equal(sanitizeAccountLabel(''), '');
});

test('lan-store and validateGossipPayload preserve masked accountLabel and stay compatible with legacy peers', () => {
  const dataDir = makeTempDir();
  const store = createLanMeshStore({ dataDir });
  try {
    const now = Date.UTC(2026, 6, 1, 12, 0, 0);
    const validated = validateGossipPayload({
      schemaVersion: 1,
      members: [
        { memberId: 'member-new01', memberName: 'new', memberColor: '#ec4899', pluginVersion: '1.4.0', accountLabel: 'sunny@gmail.com', updatedAtMs: now, lastSyncedAtMs: now },
        { memberId: 'member-old01', memberName: 'old', memberColor: '#3b82f6', pluginVersion: '1.4.0', updatedAtMs: now, lastSyncedAtMs: now }
      ],
      buckets: []
    });
    assert.equal(validated.ok, true);
    assert.equal(validated.value.members[0].accountLabel, 'su***@gmail.com');
    assert.equal(validated.value.members[1].accountLabel, '');

    store.mergeGossip(validated.value);
    const summary = store.getFamilySummary({ now });
    const byId = new Map(summary.members.map(m => [m.memberId, m]));
    assert.equal(byId.get('member-new01').accountLabel, 'su***@gmail.com');
    assert.equal(byId.get('member-old01').accountLabel, '');
  } finally {
    store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
