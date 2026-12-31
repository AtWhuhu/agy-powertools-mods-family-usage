import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { createConfigStore, generateAnonymousName, generateRandomFamilyToken, isWeakDefaultToken } from '../lib/config-store.mjs';
import { readNativeAntigravityUsage } from '../lib/native-usage-reader.mjs';
import { getOrcaBaseDir } from '../lib/paths.mjs';
import { readPowertoolsUsage } from '../lib/usage-reader.mjs';

const { DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
  || createRequire(import.meta.url)('node:sqlite');

function encodeVarint(num) {
  let n = BigInt(num);
  const bytes = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    bytes.push(byte);
  } while (n > 0n);
  return Buffer.from(bytes);
}

function pbVarint(fieldNum, value) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(value)]);
}

function pbBytes(fieldNum, buf) {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8');
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(data.length), data]);
}

function pbTimestamp(ms) {
  const sec = Math.floor(ms / 1000);
  const nanos = Math.round((ms - sec * 1000) * 1e6);
  return Buffer.concat([pbVarint(1, sec), pbVarint(2, nanos)]);
}

function pbUsage({ modelEnum = 0, input = 0, output = 0, cacheRead = 0, thinking = 0, response = 0, requestId = '' }) {
  const parts = [];
  if (modelEnum) parts.push(pbVarint(1, modelEnum));
  if (input) parts.push(pbVarint(2, input));
  if (output) parts.push(pbVarint(3, output));
  if (cacheRead) parts.push(pbVarint(5, cacheRead));
  if (requestId) parts.push(pbBytes(7, requestId));
  if (thinking) parts.push(pbVarint(9, thinking));
  if (response) parts.push(pbVarint(10, response));
  return Buffer.concat(parts);
}

function pbGeneration({ executionId, stepIndices, modelEnum, modelName, responseModel, input, output, cacheRead, thinking, requestId, error = '', retries = 0 }) {
  const chatParts = [];
  if (modelEnum) chatParts.push(pbVarint(3, modelEnum));
  chatParts.push(pbBytes(4, pbUsage({ input, output, cacheRead, thinking })));
  if (retries > 0) chatParts.push(pbVarint(14, retries));
  if (responseModel) chatParts.push(pbBytes(19, responseModel));
  if (requestId) {
    chatParts.push(pbBytes(20, Buffer.concat([pbBytes(1, 'request_id'), pbBytes(2, requestId)])));
  }
  if (modelName) chatParts.push(pbBytes(21, modelName));

  const parts = [pbBytes(1, Buffer.concat(chatParts))];
  for (const idx of stepIndices) parts.push(pbVarint(2, idx));
  if (executionId) parts.push(pbBytes(4, executionId));
  if (error) parts.push(pbBytes(5, error));
  return Buffer.concat(parts);
}

function seedNativeConversationDb(convDir, convId, nowMs) {
  mkdirSync(convDir, { recursive: true });
  const dbPath = join(convDir, `${convId}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER);
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
    CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB);
  `);

  const insertGen = db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)');
  const g0 = pbGeneration({
    executionId: 'exec-0',
    stepIndices: [1],
    modelEnum: 1532,
    modelName: 'Gemini Neon (High)',
    responseModel: 'gemini-4-neon',
    input: 100_000,
    cacheRead: 900_000,
    output: 50_000,
    thinking: 10_000,
    requestId: 'req-native-1',
    retries: 2
  });
  insertGen.run(0, g0, g0.length);

  const g1 = pbGeneration({
    executionId: 'exec-1',
    stepIndices: [2],
    modelEnum: 1525,
    modelName: 'Gemini Hydrogen (High)',
    input: 20_000,
    cacheRead: 0,
    output: 0,
    requestId: 'req-native-2',
    error: 'secret server error message'
  });
  insertGen.run(1, g1, g1.length);

  const insertStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
  insertStep.run(1, 15, 3, pbBytes(1, pbTimestamp(nowMs - 20 * 60 * 1000)), Buffer.alloc(0));
  insertStep.run(2, 15, 3, pbBytes(1, pbTimestamp(nowMs - 10 * 60 * 1000)), Buffer.alloc(0));

  // Checkpoint step_type=23 记录未出现在 gen_metadata 中的压缩 LLM 用量（field 9）
  const cpMeta = Buffer.concat([
    pbBytes(1, pbTimestamp(nowMs - 5 * 60 * 1000)),
    pbBytes(9, pbUsage({ modelEnum: 1532, input: 10_000, cacheRead: 40_000, output: 5_000, requestId: 'req-cp-1' }))
  ]);
  insertStep.run(3, 23, 3, cpMeta, Buffer.alloc(0));

  // 写入含敏感路径的 metadata，验证绝不会出现在输出或缓存中
  db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run(
    'main',
    pbBytes(7, 'file:///C:/Users/secret-person/private-repo')
  );
  db.close();
  return dbPath;
}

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

test('native Antigravity DB reader parses generations + checkpoints, caches incrementally, and strips private data', () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-native-'));
  const convDir = join(root, '.gemini', 'antigravity', 'conversations');
  const emptyPt = join(root, 'empty-pt');
  const cacheDir = join(root, 'cache');
  mkdirSync(emptyPt, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });

  const now = Date.now();
  seedNativeConversationDb(convDir, 'conv-secret-xyz', now);

  try {
    const res1 = readNativeAntigravityUsage({ home: root, nativeCacheDir: cacheDir, sinceMs: 0 });
    assert.equal(res1.available, true);
    assert.equal(res1.dbCount, 1);
    assert.equal(res1.events.length, 3);

    const cacheFile = join(cacheDir, 'native-usage-cache.json');
    assert.equal(existsSync(cacheFile), true);
    const cacheRaw = readFileSync(cacheFile, 'utf8');
    assert.equal(cacheRaw.includes('private-repo'), false);
    assert.equal(cacheRaw.includes('secret server error'), false);

    // 第二次读取应直接命中缓存，结果一致
    const res2 = readNativeAntigravityUsage({ home: root, nativeCacheDir: cacheDir, sinceMs: 0 });
    assert.equal(res2.events.length, 3);

    // readPowertoolsUsage 在无 Powertools 缓存时自动兜底到 antigravity-native
    const usage = readPowertoolsUsage({
      home: root,
      powertoolsDataDir: emptyPt,
      nativeCacheDir: cacheDir,
      sinceMs: 0
    });
    assert.equal(usage.available, true);
    assert.equal(usage.source, 'antigravity-native');
    assert.equal(usage.records.length, 3);

    const neon = usage.records.find(r => r.modelId === 'gemini-neon' && r.retries === 2);
    assert.ok(neon);
    assert.equal(neon.status, 'success');
    assert.equal(neon.inputTokens, 100_000);
    assert.equal(neon.cacheReadTokens, 900_000);
    assert.equal(neon.outputTokens, 50_000);
    assert.equal('conversationId' in neon, false);
    assert.equal('error' in neon, false);

    const errRec = usage.records.find(r => r.modelId === 'gemini-hydrogen');
    assert.ok(errRec);
    assert.equal(errRec.status, 'error');

    const cpRec = usage.records.find(r => r.inputTokens === 10_000 && r.outputTokens === 5_000);
    assert.ok(cpRec);
    assert.equal(cpRec.modelId, 'gemini-neon');

    // 当 Powertools 缓存存在且非空时，优先使用 Powertools 缓存
    const populatedPt = join(root, 'pt-populated');
    seedPowertoolsArchive(populatedPt, [{
      conversationId: 'c-pt',
      id: 'pt-1',
      source: 'app',
      model: 'Gemini Neon (High)',
      timestampMs: now - 1000,
      inputTokens: 1000,
      cacheReadTokens: 2000,
      outputTokens: 300,
      status: 'success',
      retries: 0
    }]);
    const preferred = readPowertoolsUsage({
      home: root,
      powertoolsDataDir: populatedPt,
      nativeCacheDir: cacheDir,
      sinceMs: 0
    });
    assert.equal(preferred.available, true);
    assert.equal(preferred.source, 'sqlite-archive');
    assert.equal(preferred.records.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('readPowertoolsUsage supplements live Orca agy-sessions DBs without double-counting external cache', () => {
  const home = mkdtempSync(join(tmpdir(), 'fu-orca-live-'));
  try {
    const ptDir = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
    const extDir = join(ptDir, 'external', '283153e469b81df2');
    const cacheDir = join(home, 'cache');
    const orcaBase = getOrcaBaseDir({ home, env: {} });
    const orcaSessionConvDir = join(orcaBase, 'agy-sessions', '0123456789abcdef0123456789abcdef', 'conversations');
    mkdirSync(ptDir, { recursive: true });
    mkdirSync(extDir, { recursive: true });
    mkdirSync(cacheDir, { recursive: true });

    const now = Date.now();
    // 写入包含 3 条记录（req-native-1, req-native-2, req-cp-1）的 Orca 原生会话库
    seedNativeConversationDb(orcaSessionConvDir, 'orca-live-conv', now);

    // 1. 无 Powertools 缓存与 settings.json 时，原生兜底自动纳入 Orca 记录
    const nativeOnly = readPowertoolsUsage({
      home,
      env: {},
      nativeCacheDir: cacheDir,
      sinceMs: 0
    });
    assert.equal(nativeOnly.available, true);
    assert.equal(nativeOnly.source, 'antigravity-native');
    assert.equal(nativeOnly.externalRecordCount, 3);
    assert.equal(nativeOnly.records.every(r => r.source === 'orca'), true);

    // 2. 存在 Powertools 主缓存与滞后的 external/ 缓存（仅含 req-native-1），应实时补齐其余 2 条且不重复计算
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({ includeExternalAcp: true }));
    writeFileSync(join(ptDir, 'usage-history-cache.json'), JSON.stringify([
      {
        conversationId: 'app-c1',
        id: 'app-only-1',
        source: 'app',
        model: 'Gemini Neon (High)',
        timestampMs: now - 30 * 60 * 1000,
        inputTokens: 1000,
        cacheReadTokens: 2000,
        outputTokens: 300,
        status: 'success'
      }
    ]));
    writeFileSync(join(extDir, 'db-events-cache.json'), JSON.stringify({
      version: 4,
      files: {
        'orca-live-conv.db': {
          stamp: '1:1|',
          events: [
            {
              conversationId: 'orca-live-conv',
              id: 'req-native-1',
              source: 'orca',
              model: 'Gemini Neon (High)',
              timestampMs: now - 20 * 60 * 1000,
              inputTokens: 100_000,
              cacheReadTokens: 900_000,
              outputTokens: 50_000,
              status: 'success',
              retries: 2
            }
          ]
        }
      }
    }));

    const merged = readPowertoolsUsage({
      home,
      env: {},
      nativeCacheDir: cacheDir,
      sinceMs: 0
    });
    assert.equal(merged.available, true);
    assert.equal(merged.source, 'json-merged');
    assert.equal(merged.externalRecordCount, 3);
    assert.equal(merged.records.length, 4);
    assert.equal(merged.records.filter(r => r.source === 'app').length, 1);
    assert.equal(merged.records.filter(r => r.source === 'orca').length, 3);

    // 3. 配置 trackedAccount 时，无邮箱的实时 Orca 记录遵循 v1.5.3 归属规则不计入指定账号
    writeFileSync(join(ptDir, 'account-timeline.json'), JSON.stringify([
      { email: 'alice@example.com', sinceMs: now - 60 * 60 * 1000 }
    ]));
    const filteredAcct = readPowertoolsUsage({
      home,
      env: {},
      trackedAccount: 'alice@example.com',
      nativeCacheDir: cacheDir,
      sinceMs: 0
    });
    assert.equal(filteredAcct.records.length, 1);
    assert.equal(filteredAcct.externalRecordCount, 0);

    // 4. 关闭 Powertools 外部 ACP/Orca 开关后，不再读取 Orca 缓存与原生会话库
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({
      includeExternalAcp: false,
      includeOrcaAcp: false
    }));
    const disabled = readPowertoolsUsage({
      home,
      env: {},
      nativeCacheDir: cacheDir,
      sinceMs: 0
    });
    assert.equal(disabled.externalRecordCount, 0);
    assert.equal(disabled.records.length, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('readPowertoolsUsage expands discovered Orca agy-sessions parent dirs, ignores invalid paths, and cascades parent disabledAcpSourceIds', () => {
  const home = mkdtempSync(join(tmpdir(), 'fu-orca-parent-'));
  try {
    const ptDir = join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-powertools');
    const cacheDir = join(home, 'cache');
    const customParent = join(home, 'custom-orca', 'agy-sessions');
    const childSessionDir = join(customParent, 'abcdef0123456789abcdef0123456789');
    const childConvDir = join(childSessionDir, 'conversations');
    mkdirSync(ptDir, { recursive: true });
    mkdirSync(cacheDir, { recursive: true });

    const now = Date.now();
    seedNativeConversationDb(childConvDir, 'orca-parent-conv', now);

    const canonOf = p => {
      const rp = typeof realpathSync.native === 'function' ? realpathSync.native(p) : realpathSync(p);
      return process.platform === 'win32' ? rp.toLowerCase() : rp;
    };
    const shaOf = p => createHash('sha256').update(canonOf(p)).digest('hex');
    const parentId = `acp-${shaOf(customParent).slice(0, 12)}`;
    const childHash16 = shaOf(childSessionDir).slice(0, 16);

    // 写入 child 对应的 external/<childHash16> 缓存，以及主目录 app 缓存
    const extDir = join(ptDir, 'external', childHash16);
    mkdirSync(extDir, { recursive: true });
    writeFileSync(join(ptDir, 'usage-history-cache.json'), JSON.stringify([
      {
        conversationId: 'app-c1',
        id: 'app-1',
        source: 'app',
        model: 'Gemini Neon (High)',
        timestampMs: now - 30 * 60 * 1000,
        inputTokens: 100,
        outputTokens: 20,
        status: 'success'
      }
    ]));
    writeFileSync(join(extDir, 'usage-history-cache.json'), JSON.stringify([
      {
        conversationId: 'orca-ext-c1',
        id: 'orca-ext-1',
        source: 'orca',
        model: 'Gemini Neon (High)',
        timestampMs: now - 25 * 60 * 1000,
        inputTokens: 200,
        outputTokens: 30,
        status: 'success'
      }
    ]));

    // discovered-acp-dirs.json 指向父目录 agy-sessions，并夹带相对路径与控制字符非法条目
    writeFileSync(join(ptDir, 'discovered-acp-dirs.json'), JSON.stringify({
      entries: [
        { source: 'orca', dataDir: resolve(customParent) },
        { source: 'orca', dataDir: 'relative/path/orca' },
        { source: 'orca', dataDir: `${resolve(customParent)}\u0000bad` }
      ]
    }));

    // 启用外部 ACP 时：应展开 agy-sessions 父目录并同时读到 external 缓存(1条)与原生会话库(3条)
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({
      includeExternalAcp: true,
      disabledAcpSourceIds: []
    }));
    const enabledRes = readPowertoolsUsage({
      home,
      env: {},
      nativeCacheDir: cacheDir,
      sinceMs: 0
    });
    assert.equal(enabledRes.externalRecordCount, 4);
    assert.equal(enabledRes.records.length, 5);

    // 禁用父目录 agy-sessions 的 acp-<12hex> ID 时：应级联跳过子会话 external 缓存与原生会话库
    writeFileSync(join(ptDir, 'settings.json'), JSON.stringify({
      includeExternalAcp: true,
      disabledAcpSourceIds: [parentId]
    }));
    const disabledRes = readPowertoolsUsage({
      home,
      env: {},
      nativeCacheDir: cacheDir,
      sinceMs: 0
    });
    assert.equal(disabledRes.externalRecordCount, 0);
    assert.equal(disabledRes.records.length, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('config-store defaults to anonymous name, migrates legacy OS identity, and keeps custom names', () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-anon-'));
  try {
    let osUser = '';
    let osHost = '';
    try { osUser = userInfo().username || ''; } catch { /* ignore */ }
    try { osHost = hostname() || ''; } catch { /* ignore */ }

    // 1. 新装配置默认匿名代号，不等于用户名或计算机名
    const freshDir = join(root, 'fresh');
    const freshStore = createConfigStore({ dataDir: freshDir });
    const freshCfg = freshStore.getPublicConfig();
    assert.match(freshCfg.memberName, /^匿名-[0-9a-f]{4}$/);
    assert.equal(freshCfg.nameCustomized, false);
    if (osUser) assert.notEqual(freshCfg.memberName.toLowerCase(), osUser.toLowerCase());
    if (osHost) assert.notEqual(freshCfg.memberName.toLowerCase(), osHost.toLowerCase());
    assert.match(generateAnonymousName('member-5f7236c2'), /^匿名-5f72$/);

    // 2. 旧配置若存的是操作系统用户名或计算机名，且没有 nameCustomized 字段，应自动匿名迁移
    const legacyDir = join(root, 'legacy-os');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, 'config.json'), JSON.stringify({
      memberId: 'member-abcd1234',
      memberName: osUser || osHost || 'legacy-user',
      memberColor: '#ec4899',
      syncMode: 'lan',
      familyToken: 'token'
    }), 'utf8');
    const migratedStore = createConfigStore({ dataDir: legacyDir });
    const migrated = migratedStore.getPublicConfig();
    if (osUser || osHost) {
      assert.equal(migrated.memberName, '匿名-abcd');
      assert.equal(migrated.nameCustomized, false);
    }

    // 3. 用户自定义昵称在迁移时必须原样保留
    const customDir = join(root, 'custom');
    mkdirSync(customDir, { recursive: true });
    writeFileSync(join(customDir, 'config.json'), JSON.stringify({
      memberId: 'member-11223344',
      memberName: 'AliceCustomNick',
      memberColor: '#3b82f6',
      syncMode: 'lan',
      familyToken: 'token'
    }), 'utf8');
    const customStore = createConfigStore({ dataDir: customDir });
    assert.equal(customStore.getPublicConfig().memberName, 'AliceCustomNick');
    assert.equal(customStore.getPublicConfig().nameCustomized, true);

    // 4. randomizeAnonymousName 刷新匿名代号并重置 nameCustomized
    customStore.update({ randomizeAnonymousName: true });
    assert.match(customStore.getPublicConfig().memberName, /^匿名-[0-9a-f]{4}$/);
    assert.equal(customStore.getPublicConfig().nameCustomized, false);

    // 5. 新装默认无口令且不开启局域网直传；旧版弱口令 token 标记提醒且禁止开启局域网直传
    assert.equal(freshCfg.hasFamilyToken, false);
    assert.equal(freshCfg.usingWeakDefaultToken, false);
    assert.equal(freshCfg.allowLanBundleUpdate, false);
    assert.equal(migrated.usingWeakDefaultToken, true);
    assert.equal(migrated.allowLanBundleUpdate, false);
    assert.throws(() => migratedStore.update({ allowLanBundleUpdate: true }), /口令/);

    // 6. generateRandomFamilyToken 生成至少 6 位高熵自定义口令
    const randTok = generateRandomFamilyToken();
    assert.match(randTok, /^fu-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}$/);
    assert.equal(isWeakDefaultToken(randTok), false);
    assert.equal(isWeakDefaultToken('token'), true);
    assert.equal(isWeakDefaultToken('12345'), true);
    migratedStore.update({ familyToken: randTok, allowLanBundleUpdate: true });
    assert.equal(migratedStore.getPublicConfig().usingWeakDefaultToken, false);
    assert.equal(migratedStore.getPublicConfig().allowLanBundleUpdate, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
