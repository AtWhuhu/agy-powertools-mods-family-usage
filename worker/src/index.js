import {
  MEMBER_ID_RE,
  resolveDateRange,
  summarizeFamily,
  validateSyncPayload
} from '../../lib/aggregator.mjs';
import { renderHubDashboardHtml } from '../../server/web-ui.mjs';

const WORKER_VERSION = '1.0.0';
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const D1_BATCH_SIZE = 100;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

async function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = await crypto.subtle.digest('SHA-256', enc.encode(String(a || '')));
  const bb = await crypto.subtle.digest('SHA-256', enc.encode(String(b || '')));
  const ua = new Uint8Array(ab);
  const ub = new Uint8Array(bb);
  if (ua.length !== ub.length) return false;
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

async function isAuthorized(request, env) {
  const expected = typeof env?.FAMILY_TOKEN === 'string' ? env.FAMILY_TOKEN.trim() : '';
  if (!expected) return false;
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const provided = auth.slice(7).trim();
  if (!provided) return false;
  return constantTimeEqual(provided, expected);
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);

      if (request.method === 'GET' && url.pathname === '/') {
        return new Response(renderHubDashboardHtml({ version: WORKER_VERSION }), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store'
          }
        });
      }

      if (request.method === 'GET' && url.pathname === '/api/health') {
        return jsonResponse({ ok: true, version: WORKER_VERSION, engine: 'cloudflare-d1' });
      }

      if (url.pathname.startsWith('/api/')) {
        if (!(await isAuthorized(request, env))) {
          return jsonResponse({ ok: false, error: '家庭口令无效或未授权' }, 401);
        }
      }

      if (request.method === 'POST' && url.pathname === '/api/sync') {
        const contentLen = Number(request.headers.get('content-length') || 0);
        if (contentLen > MAX_BODY_BYTES) {
          return jsonResponse({ ok: false, error: '请求体过大' }, 413);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ ok: false, error: 'JSON 格式无效' }, 400);
        }

        const validated = validateSyncPayload(body);
        if (!validated.ok) {
          return jsonResponse({ ok: false, error: validated.error }, 400);
        }

        const { memberId, memberName, memberColor, pluginVersion, buckets } = validated.value;
        const now = Date.now();

        const statements = [
          env.DB.prepare(`
            INSERT INTO members (member_id, member_name, member_color, plugin_version, last_synced_at_ms, updated_at_ms)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(member_id) DO UPDATE SET
              member_name = excluded.member_name,
              member_color = excluded.member_color,
              plugin_version = excluded.plugin_version,
              last_synced_at_ms = excluded.last_synced_at_ms,
              updated_at_ms = excluded.updated_at_ms
          `).bind(memberId, memberName, memberColor, pluginVersion, now, now)
        ];

        for (const b of buckets) {
          statements.push(
            env.DB.prepare(`
              INSERT INTO usage_buckets (
                member_id, hour_ms, source, model_id,
                requests, success, errors, recorded, retries,
                input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
                cost_usd, updated_at_ms
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(member_id, hour_ms, source, model_id) DO UPDATE SET
                requests = excluded.requests,
                success = excluded.success,
                errors = excluded.errors,
                recorded = excluded.recorded,
                retries = excluded.retries,
                input_tokens = excluded.input_tokens,
                cache_read_tokens = excluded.cache_read_tokens,
                output_tokens = excluded.output_tokens,
                thinking_tokens = excluded.thinking_tokens,
                cost_usd = excluded.cost_usd,
                updated_at_ms = excluded.updated_at_ms
            `).bind(
              memberId,
              b.hourMs,
              b.source,
              b.modelId,
              b.requests,
              b.success,
              b.errors,
              b.recorded,
              b.retries,
              b.inputTokens,
              b.cacheReadTokens,
              b.outputTokens,
              b.thinkingTokens,
              b.costUsd,
              now
            )
          );
        }

        for (let i = 0; i < statements.length; i += D1_BATCH_SIZE) {
          await env.DB.batch(statements.slice(i, i + D1_BATCH_SIZE));
        }

        return jsonResponse({ ok: true, accepted: buckets.length, syncedAtMs: now });
      }

      if (request.method === 'GET' && url.pathname === '/api/summary') {
        const preset = url.searchParams.get('range') || 'week';
        const source = url.searchParams.get('source') || 'all';
        const tzRaw = Number(url.searchParams.get('tzOffsetMinutes'));
        const tzOffsetMinutes = Number.isFinite(tzRaw) ? tzRaw : 480;
        const rawStart = url.searchParams.get('startMs');
        const rawEnd = url.searchParams.get('endMs');

        let startMs;
        let endMs;
        if (rawStart !== null && rawEnd !== null && Number.isFinite(Number(rawStart)) && Number.isFinite(Number(rawEnd))) {
          startMs = Number(rawStart);
          endMs = Number(rawEnd);
        } else {
          const r = resolveDateRange(preset, { tzOffsetMinutes });
          startMs = r.startMs;
          endMs = r.endMs;
        }

        const membersRes = await env.DB.prepare(`
          SELECT member_id, member_name, member_color, plugin_version, last_synced_at_ms
          FROM members
          ORDER BY last_synced_at_ms DESC
        `).all();

        const bucketsRes = preset === 'all' && startMs <= 0
          ? await env.DB.prepare(`
              SELECT member_id, hour_ms, source, model_id,
                     requests, success, errors, recorded, retries,
                     input_tokens, cache_read_tokens, output_tokens, thinking_tokens, cost_usd
              FROM usage_buckets
            `).all()
          : await env.DB.prepare(`
              SELECT member_id, hour_ms, source, model_id,
                     requests, success, errors, recorded, retries,
                     input_tokens, cache_read_tokens, output_tokens, thinking_tokens, cost_usd
              FROM usage_buckets
              WHERE hour_ms >= ? AND hour_ms < ?
            `).bind(startMs - 3600000, endMs).all();

        const members = (membersRes.results || []).map(m => ({
          memberId: m.member_id,
          memberName: m.member_name,
          memberColor: m.member_color,
          pluginVersion: m.plugin_version,
          lastSyncedAtMs: m.last_synced_at_ms
        }));

        const bucketRows = (bucketsRes.results || []).map(r => ({
          memberId: r.member_id,
          hourMs: r.hour_ms,
          source: r.source,
          modelId: r.model_id,
          requests: r.requests,
          success: r.success,
          errors: r.errors,
          recorded: r.recorded,
          retries: r.retries,
          inputTokens: r.input_tokens,
          cacheReadTokens: r.cache_read_tokens,
          outputTokens: r.output_tokens,
          thinkingTokens: r.thinking_tokens,
          costUsd: r.cost_usd
        }));

        const summary = summarizeFamily(members, bucketRows, { startMs, endMs, source });
        return jsonResponse({ ok: true, ...summary });
      }

      if (request.method === 'DELETE' && url.pathname.startsWith('/api/members/')) {
        const memberId = decodeURIComponent(url.pathname.slice('/api/members/'.length)).trim().toLowerCase();
        if (!MEMBER_ID_RE.test(memberId)) {
          return jsonResponse({ ok: false, error: 'memberId 格式无效' }, 400);
        }
        const [, delMember] = await env.DB.batch([
          env.DB.prepare('DELETE FROM usage_buckets WHERE member_id = ?').bind(memberId),
          env.DB.prepare('DELETE FROM members WHERE member_id = ?').bind(memberId)
        ]);
        return jsonResponse({ ok: true, deleted: Number(delMember?.meta?.changes || 0) > 0, memberId });
      }

      return jsonResponse({ ok: false, error: 'not-found' }, 404);
    } catch (err) {
      return jsonResponse({ ok: false, error: err?.message || 'internal-error' }, 500);
    }
  }
};
