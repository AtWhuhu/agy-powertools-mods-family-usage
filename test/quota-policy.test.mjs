import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createConfigStore } from '../lib/config-store.mjs';
import { createLanMeshStore } from '../lib/lan-store.mjs';
import {
  deriveAdminPublicKey,
  evaluateMemberQuotaStatus,
  fingerprintAdminPublicKey,
  generateAdminKeyPair,
  signQuotaPolicy,
  verifyQuotaPolicy
} from '../lib/quota-policy.mjs';
import { startSidecarServer } from '../sidecars/family-usage/main.mjs';

test('Ed25519 admin keypair, signing, verification, tamper rejection, and anti-rollback', () => {
  const admin = generateAdminKeyPair();
  const impostor = generateAdminKeyPair();

  assert.equal(deriveAdminPublicKey(admin.privateKey), admin.publicKey);
  assert.match(fingerprintAdminPublicKey(admin.publicKey), /^ed25519:[0-9a-f]{4}…[0-9a-f]{4}$/);

  const policy = signQuotaPolicy({
    privateKey: admin.privateKey,
    version: 2,
    updatedAtMs: Date.UTC(2026, 11, 30, 10, 0, 0),
    rules: {
      defaultWeeklySharePercent: 40,
      warnAtRatio: 0.8,
      members: {
        'member-aaaa': { weeklySharePercent: 50 },
        'member-bbbb': { weeklySharePercent: 30 }
      }
    }
  });

  const okRes = verifyQuotaPolicy(policy, { trustedAdminPublicKey: admin.publicKey, currentVersion: 1 });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.policy.version, 2);

  // 篡改规则后签名失效
  const tampered = { ...policy, rules: { ...policy.rules, defaultWeeklySharePercent: 99 } };
  assert.equal(verifyQuotaPolicy(tampered, { trustedAdminPublicKey: admin.publicKey }).reason, 'signature-mismatch');

  // 非信任管理员公钥签发被拒收
  const impostorPolicy = signQuotaPolicy({
    privateKey: impostor.privateKey,
    version: 10,
    rules: { defaultWeeklySharePercent: 100 }
  });
  assert.equal(verifyQuotaPolicy(impostorPolicy, { trustedAdminPublicKey: admin.publicKey }).reason, 'untrusted-admin');

  // 低版本号防回滚
  assert.equal(verifyQuotaPolicy(policy, { trustedAdminPublicKey: admin.publicKey, currentVersion: 3 }).reason, 'stale-version');
});

test('evaluateMemberQuotaStatus respects member overrides and warnAtRatio thresholds', () => {
  const admin = generateAdminKeyPair();
  const policy = signQuotaPolicy({
    privateKey: admin.privateKey,
    version: 1,
    rules: {
      defaultWeeklySharePercent: 40,
      warnAtRatio: 0.8,
      members: {
        'member-bbbb': { weeklySharePercent: 30 }
      }
    }
  });

  // 默认 40% 上限（预警 32%）
  assert.equal(evaluateMemberQuotaStatus(policy, 'member-aaaa', 20).state, 'ok');
  assert.equal(evaluateMemberQuotaStatus(policy, 'member-aaaa', 32).state, 'warn');
  assert.equal(evaluateMemberQuotaStatus(policy, 'member-aaaa', 40).state, 'over');

  // member-bbbb 覆盖为 30% 上限（预警 24%）
  assert.equal(evaluateMemberQuotaStatus(policy, 'member-bbbb', 23.9).state, 'ok');
  assert.equal(evaluateMemberQuotaStatus(policy, 'member-bbbb', 24).state, 'warn');
  assert.equal(evaluateMemberQuotaStatus(policy, 'member-bbbb', 31.2).state, 'over');
});

test('config-store never exposes adminPrivateKey in getPublicConfig()', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'fu-policy-cfg-'));
  try {
    const store = createConfigStore({ dataDir });
    const admin = generateAdminKeyPair();
    store.update({ adminPrivateKey: admin.privateKey });

    const pub = store.getPublicConfig();
    assert.equal(pub.isQuotaAdmin, true);
    assert.equal(pub.trustedAdminPublicKey, admin.publicKey);
    assert.equal('adminPrivateKey' in pub, false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('lan-store rejects untrusted admin policy and E2E LAN P2P propagates signed policy via TOFU', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-policy-e2e-'));
  const ptA = join(root, 'pt-a');
  const ptB = join(root, 'pt-b');
  const dataA = join(root, 'data-a');
  const dataB = join(root, 'data-b');
  for (const d of [ptA, ptB, dataA, dataB]) mkdirSync(d, { recursive: true });

  const sA = await startSidecarServer({
    port: 0,
    token: 'tA',
    home: root,
    powertoolsDataDir: ptA,
    pluginDataDir: dataA,
    enableScheduler: false,
    enableLanUdp: false,
    enableCdpInline: false,
    lanBindHost: '127.0.0.1'
  });
  const sB = await startSidecarServer({
    port: 0,
    token: 'tB',
    home: root,
    powertoolsDataDir: ptB,
    pluginDataDir: dataB,
    enableScheduler: false,
    enableLanUdp: false,
    enableCdpInline: false,
    lanBindHost: '127.0.0.1'
  });

  try {
    await sA.dispatchRpc('save-config', { syncMode: 'lan', memberId: 'peer-a', memberName: 'admin', familyToken: 'policy-test-secret', lanPeerPort: 0 });
    await sB.dispatchRpc('save-config', { syncMode: 'lan', memberId: 'peer-b', memberName: 'member', familyToken: 'policy-test-secret', lanPeerPort: 0, manualPeers: `127.0.0.1:${sA.lanNode.listenPort}` });

    // 普通成员无法直接修改策略
    await assert.rejects(
      () => sB.dispatchRpc('quota-policy-save', { rules: { defaultWeeklySharePercent: 90 } }),
      /仅持有管理员私钥/
    );

    const created = await sA.dispatchRpc('quota-policy-create-admin', {});
    const saved = await sA.dispatchRpc('quota-policy-save', {
      rules: {
        defaultWeeklySharePercent: 40,
        warnAtRatio: 0.8,
        members: { 'peer-b': { weeklySharePercent: 25 } }
      }
    });
    assert.equal(saved.quotaPolicy.version, 1);

    // 节点 B 同步后应自动 TOFU 绑定节点 A 的管理员公钥并收到策略
    await sB.dispatchRpc('sync', {});
    const cfgB = await sB.dispatchRpc('config', {});
    assert.equal(cfgB.config.isQuotaAdmin, false);
    assert.equal(cfgB.config.trustedAdminPublicKey, created.adminPublicKey);
    assert.equal(cfgB.quotaPolicy.version, 1);
    assert.equal(cfgB.quotaPolicy.rules.members['peer-b'].weeklySharePercent, 25);

    // 伪造的管理员私钥即使 version 更高也会被节点 B 的 meshStore 拒收
    const impostor = generateAdminKeyPair();
    const fakePolicy = signQuotaPolicy({
      privateKey: impostor.privateKey,
      version: 99,
      rules: { defaultWeeklySharePercent: 100 }
    });
    const fakeMerge = sB.meshStore.mergeGossip(
      { members: [], buckets: [], fineBuckets: [], quotaSnapshots: [], quotaPolicy: fakePolicy },
      { trustedAdminPublicKey: cfgB.config.trustedAdminPublicKey }
    );
    assert.equal(fakeMerge.acceptedPolicy, null);
    assert.equal(sB.meshStore.getQuotaPolicy().version, 1);

    // 伪造私钥签发撤销墓碑同样必须被拒收
    const fakeRevoke = signQuotaPolicy({
      privateKey: impostor.privateKey,
      version: 100,
      revoked: true
    });
    const fakeRevokeMerge = sB.meshStore.mergeGossip(
      { members: [], buckets: [], fineBuckets: [], quotaSnapshots: [], quotaPolicy: fakeRevoke },
      { trustedAdminPublicKey: cfgB.config.trustedAdminPublicKey }
    );
    assert.equal(fakeRevokeMerge.acceptedPolicy, null);

    // 普通成员 B 调用重置管理员必须被 403 拒绝
    await assert.rejects(
      () => sB.dispatchRpc('quota-policy-reset-admin', {}),
      /仅当前管理员可重置/
    );

    // quota-toast-check：有策略时返回 hasPolicy: true
    const checkWithPolicy = await sB.dispatchRpc('quota-toast-check', {});
    assert.equal(checkWithPolicy.hasPolicy, true);
    assert.equal(checkWithPolicy.quotaPolicy.version, 1);

    // 只有真管理员 A 可以重置管理员，签发撤销墓碑后同步至节点 B 并自动解除全组绑定
    const resetRes = await sA.dispatchRpc('quota-policy-reset-admin', {});
    assert.equal(resetRes.reset, true);
    assert.equal(resetRes.config.isQuotaAdmin, false);
    assert.equal(resetRes.config.trustedAdminPublicKey, '');

    await sB.dispatchRpc('sync', {});
    const cfgBAfterReset = await sB.dispatchRpc('config', {});
    assert.equal(cfgBAfterReset.config.trustedAdminPublicKey, '');
    assert.equal(cfgBAfterReset.quotaPolicy, null);

    // 无策略时 quota-toast-check 零副作用返回 hasPolicy: false, sharedQuota: null
    const checkAfterReset = await sB.dispatchRpc('quota-toast-check', {});
    assert.equal(checkAfterReset.hasPolicy, false);
    assert.equal(checkAfterReset.sharedQuota, null);

    // 旧策略无法回灌至已撤销的节点 B
    const replayMerge = sB.meshStore.mergeGossip(
      { members: [], buckets: [], fineBuckets: [], quotaSnapshots: [], quotaPolicy: saved.quotaPolicy },
      { trustedAdminPublicKey: '' }
    );
    assert.equal(replayMerge.acceptedPolicy, null);

    // 解绑后节点 B 可成为新管理员并签发新策略，节点 A 同步后自动信任新管理员
    const newAdmin = await sB.dispatchRpc('quota-policy-create-admin', {});
    const newPolicy = await sB.dispatchRpc('quota-policy-save', {
      rules: { defaultWeeklySharePercent: 50, warnAtRatio: 0.85, members: {} }
    });
    assert.equal(newPolicy.quotaPolicy.version, 3);
    // 只有节点 B 配置了 manualPeers 指向节点 A，由 B 同步推送新策略给 A
    await sB.dispatchRpc('sync', {});
    const cfgAAfterReelect = await sA.dispatchRpc('config', {});
    assert.equal(cfgAAfterReelect.config.trustedAdminPublicKey, newAdmin.adminPublicKey);
    assert.equal(cfgAAfterReelect.quotaPolicy.rules.defaultWeeklySharePercent, 50);
  } finally {
    await sA.close();
    await sB.close();
    rmSync(root, { recursive: true, force: true });
  }
});
