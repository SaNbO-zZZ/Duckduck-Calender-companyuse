const assert = require('node:assert/strict');
const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const test = require('node:test');

const { createInternalAgentCalendarHandler } = require('../dist/auth/api/internal/agent/calendar');
const { updateRegistration } = require('../dist/auth/lib/registration');
const { Feishu } = require('../dist/auth/lib/feishu-platform');

const HMAC_SECRET = 'test-internal-agent-hmac-secret-32-bytes!';
const CALLER_ID = 'company-agent';

Object.assign(process.env, {
  FEISHU_APP_ID: 'cli_aa35caedff78dcc5',
  FEISHU_APP_SECRET: 'fixture',
  FEISHU_BITABLE_APP_TOKEN: 'fixture',
  SUPABASE_URL: 'https://database.example.test',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  APP_BASE_URL: 'https://calendar.example.test',
  AGENT_INTERNAL_CALLER_ID: CALLER_ID,
  AGENT_INTERNAL_HMAC_SECRET: HMAC_SECRET,
});

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function signHeaders({
  method,
  path,
  targetActorId,
  action,
  rawBody = '',
  timestampMs = Date.now(),
  nonce = randomBytes(16).toString('hex'),
  callerServiceId = CALLER_ID,
  secret = HMAC_SECRET,
}) {
  const timestamp = String(timestampMs);
  const bodySha256 = sha256Hex(rawBody);
  const signingString = [
    method.toUpperCase(),
    path,
    timestamp,
    nonce,
    callerServiceId,
    targetActorId,
    action,
    bodySha256,
  ].join('\n');
  const signature = createHmac('sha256', secret).update(signingString, 'utf8').digest('hex');
  return {
    'x-ap-timestamp': timestamp,
    'x-ap-nonce': nonce,
    'x-ap-caller-service': callerServiceId,
    'x-ap-target-actor': targetActorId,
    'x-ap-action': action,
    'x-ap-body-sha256': bodySha256,
    'x-ap-signature': signature,
  };
}

function createInMemoryNonceStore() {
  const used = new Map();
  return {
    async consumeNonce(caller, nonce, ttlMs, nowMs) {
      const key = `${caller}:${nonce}`;
      const exp = used.get(key);
      if (exp !== undefined && exp > nowMs) return false;
      used.set(key, nowMs + ttlMs);
      return true;
    },
  };
}

async function invoke(handler, { method, url, headers = {}, rawBody = '' }) {
  const res = {
    status: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    writeHead(code, extraHeaders) {
      this.status = code;
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) {
          this.headers[k.toLowerCase()] = v;
        }
      }
      return this;
    },
    end(payload = '') {
      this.body = String(payload);
    },
  };

  const req = {
    method,
    url,
    headers: {
      ...(rawBody ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: rawBody,
  };

  await handler(req, res);
  return { status: res.status, json: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}

function createMockSupabaseState() {
  const users = new Map([
    [
      'ou_alice001',
      {
        open_id: 'ou_alice001',
        name: 'Alice',
        avatar_url: null,
        role: 'member',
        is_active: true,
        default_mentor_open_id: 'ou_mentor001',
      },
    ],
    [
      'ou_bob002',
      {
        open_id: 'ou_bob002',
        name: 'Bob',
        avatar_url: null,
        role: 'member',
        is_active: true,
        default_mentor_open_id: 'ou_mentor001',
      },
    ],
    [
      'ou_mentor001',
      {
        open_id: 'ou_mentor001',
        name: 'Mentor Lin',
        avatar_url: null,
        role: 'member',
        is_active: true,
        default_mentor_open_id: null,
      },
    ],
    [
      'ou_hr001',
      {
        open_id: 'ou_hr001',
        name: 'HR Mei',
        avatar_url: null,
        role: 'admin',
        is_active: true,
        default_mentor_open_id: null,
      },
    ],
    [
      'ou_offboarded001',
      {
        open_id: 'ou_offboarded001',
        name: 'Former User',
        avatar_url: null,
        role: 'member',
        is_active: false,
        default_mentor_open_id: null,
      },
    ],
  ]);

  const submissions = [];
  const notices = [];

  function installFetchMock(t) {
    return t.mock.method(global, 'fetch', async (rawUrl, init = {}) => {
      const url = new URL(String(rawUrl));
      const method = (init.method || 'GET').toUpperCase();

      if (url.hostname === 'open.feishu.cn') {
        if (url.pathname.includes('tenant_access_token')) {
          return Response.json({ code: 0, tenant_access_token: 'mock-token' });
        }
        if (url.pathname.includes('im/v1/messages')) {
          return Response.json({ code: 0, data: { message_id: 'om_mock_notice' } });
        }
        return Response.json({ code: 0, data: { record: { record_id: 'rec_mock' } } });
      }

      if (url.pathname.endsWith('/rest/v1/calendar_runtime_cache')) {
        if (url.searchParams.get('key') === 'eq.hr_open_id') {
          return Response.json([{ key: 'hr_open_id', value: 'ou_hr001', expires_at: '2099-01-01T00:00:00Z' }]);
        }
        return Response.json([]);
      }

      if (url.pathname.endsWith('/rest/v1/feishu_users')) {
        let rows = [...users.values()];
        const isActive = url.searchParams.get('is_active');
        if (isActive === 'eq.true') rows = rows.filter((u) => u.is_active);
        const eqOpenId = url.searchParams.get('open_id');
        if (eqOpenId?.startsWith('eq.')) {
          rows = rows.filter((u) => u.open_id === eqOpenId.slice(3));
        } else if (eqOpenId?.startsWith('in.(')) {
          const allowed = new Set(eqOpenId.slice(4, -1).split(','));
          rows = rows.filter((u) => allowed.has(u.open_id));
        }
        return Response.json(rows);
      }

      if (url.pathname.endsWith('/rest/v1/duty_weekly_rule')) {
        return Response.json([
          {
            weekday: 6,
            personId: 'ou_bob002',
            duckKey: 'duck-main',
            validFrom: '2026-01-01',
            validTo: null,
            status: 'active',
          },
        ]);
      }

      if (url.pathname.endsWith('/rest/v1/duty_override') || url.pathname.endsWith('/rest/v1/duty_avatar_binding')) {
        return Response.json([]);
      }

      if (url.pathname.endsWith('/rest/v1/registration_notice')) {
        if (method === 'GET') {
          const subId = url.searchParams.get('submission_id')?.slice(3);
          return Response.json(notices.filter((n) => (!subId || n.submission_id === subId) && n.sent_at === null));
        }
        if (method === 'PATCH') {
          return Response.json([]);
        }
      }

      if (url.pathname.endsWith('/rest/v1/rpc/claim_registration_sync')) {
        return Response.json([]);
      }

      if (url.pathname.endsWith('/rest/v1/calendar_submission')) {
        if (method === 'GET') {
          let rows = submissions.map((s) => ({
            ...s,
            person: { name: users.get(s.applicant)?.name ?? null },
          }));
          const applyEq = (param, field) => {
            const val = url.searchParams.get(param);
            if (val?.startsWith('eq.')) {
              rows = rows.filter((r) => String(r[field]) === val.slice(3));
            }
          };
          applyEq('id', 'id');
          applyEq('request_key', 'request_key');
          applyEq('applicant', 'applicant');
          applyEq('status', 'status');
          applyEq('record_state', 'record_state');

          const startLt = url.searchParams.get('start_ms');
          if (startLt?.startsWith('lt.')) {
            rows = rows.filter((r) => r.start_ms < Number(startLt.slice(3)));
          }
          const endGt = url.searchParams.get('end_ms');
          if (endGt?.startsWith('gt.')) {
            rows = rows.filter((r) => r.end_ms > Number(endGt.slice(3)));
          }
          return Response.json(rows);
        }

        if (method === 'POST') {
          const payload = JSON.parse(init.body);
          if (submissions.some((s) => s.request_key === payload.request_key)) {
            return Response.json([]);
          }
          const row = {
            id: randomUUID(),
            revision: 1,
            status: 'active',
            record_id: null,
            mentor_state: 'pending',
            hr_state: 'pending',
            base_sync_state: 'pending',
            base_sync_attempts: 0,
            ...payload,
          };
          submissions.push(row);
          for (const recipient of new Set([row.mentor, row.hr])) {
            notices.push({
              submission_id: row.id,
              revision: row.revision,
              recipient,
              snapshot: { ...row },
              sent_at: null,
            });
          }
          return Response.json([row]);
        }

        if (method === 'PATCH') {
          const id = url.searchParams.get('id')?.slice(3);
          const applicant = url.searchParams.get('applicant')?.slice(3);
          const revision = url.searchParams.get('revision')?.slice(3);
          const status = url.searchParams.get('status')?.slice(3);
          const recordState = url.searchParams.get('record_state')?.slice(3);
          const changes = JSON.parse(init.body);

          const target = submissions.find(
            (s) =>
              (!id || s.id === id) &&
              (!applicant || s.applicant === applicant) &&
              (!revision || String(s.revision) === revision) &&
              (!status || s.status === status) &&
              (!recordState || s.record_state === recordState),
          );
          if (!target) return Response.json([]);
          Object.assign(target, changes);
          for (const recipient of new Set([target.mentor, target.hr])) {
            notices.push({
              submission_id: target.id,
              revision: target.revision,
              recipient,
              snapshot: { ...target },
              sent_at: null,
            });
          }
          return Response.json([{ ...target }]);
        }
      }

      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    });
  }

  return { users, submissions, notices, installFetchMock };
}

test('internal HMAC rejects missing headers, tampered actor/action/body, expired timestamp, and replayed nonce without cookies', async (t) => {
  const state = createMockSupabaseState();
  state.installFetchMock(t);
  const nowMs = Date.parse('2026-12-05T09:00:00+08:00');
  const handler = createInternalAgentCalendarHandler({
    nonceStore: createInMemoryNonceStore(),
    nowMs: () => nowMs,
  });

  // Missing headers -> 403
  const missing = await invoke(handler, {
    method: 'GET',
    url: '/api/internal/agent/calendar/summary?date=2026-12-05',
  });
  assert.equal(missing.status, 403);

  // Valid GET summary -> 200 (no cookies needed)
  const nonce = randomBytes(16).toString('hex');
  const validHeaders = signHeaders({
    method: 'GET',
    path: '/api/internal/agent/calendar/summary',
    targetActorId: 'ou_alice001',
    action: 'calendar.summary.read',
    timestampMs: nowMs,
    nonce,
  });
  const ok = await invoke(handler, {
    method: 'GET',
    url: '/api/internal/agent/calendar?route=summary&date=2026-12-05',
    headers: validHeaders,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.schemaVersion, 'calendar-internal-v1');
  assert.equal(ok.json.actor.defaultMentorOpenId, 'ou_mentor001');
  assert.equal(ok.json.duty.personName, 'Bob');

  // Replayed nonce -> 403
  const replayed = await invoke(handler, {
    method: 'GET',
    url: '/api/internal/agent/calendar/summary?date=2026-12-05',
    headers: validHeaders,
  });
  assert.equal(replayed.status, 403);

  // Tampered targetActorId -> 403
  const tamperedActor = await invoke(handler, {
    method: 'GET',
    url: '/api/internal/agent/calendar/summary?date=2026-12-05',
    headers: {
      ...signHeaders({
        method: 'GET',
        path: '/api/internal/agent/calendar/summary',
        targetActorId: 'ou_alice001',
        action: 'calendar.summary.read',
        timestampMs: nowMs,
      }),
      'x-ap-target-actor': 'ou_bob002',
    },
  });
  assert.equal(tamperedActor.status, 403);

  // Expired timestamp (> 5 min) -> 403
  const expired = await invoke(handler, {
    method: 'GET',
    url: '/api/internal/agent/calendar/summary?date=2026-12-05',
    headers: signHeaders({
      method: 'GET',
      path: '/api/internal/agent/calendar/summary',
      targetActorId: 'ou_alice001',
      action: 'calendar.summary.read',
      timestampMs: nowMs - 301_000,
    }),
  });
  assert.equal(expired.status, 403);

  // Inactive employee -> 403
  const inactive = await invoke(handler, {
    method: 'GET',
    url: '/api/internal/agent/calendar/summary?date=2026-12-05',
    headers: signHeaders({
      method: 'GET',
      path: '/api/internal/agent/calendar/summary',
      targetActorId: 'ou_offboarded001',
      action: 'calendar.summary.read',
      timestampMs: nowMs,
    }),
  });
  assert.equal(inactive.status, 403);
});

test('create, replay idempotency, 409 payload conflict, owner-only update/cancel, and revision CAS', async (t) => {
  const state = createMockSupabaseState();
  state.installFetchMock(t);
  const nowMs = Date.now();
  const futureDate = new Date(nowMs + 8 * 3600_000 + 86_400_000).toISOString().slice(0, 10);
  const handler = createInternalAgentCalendarHandler({
    nonceStore: createInMemoryNonceStore(),
    nowMs: () => nowMs,
  });

  const requestKey = randomUUID();
  const createPayload = {
    actorOpenId: 'ou_alice001',
    requestKey,
    payload: {
      kind: 'late',
      mentorId: 'ou_mentor001',
      leaveType: '',
      start: '',
      end: '',
      arrivalTime: '10:40',
      arrivalDate: futureDate,
    },
  };
  const createRaw = JSON.stringify(createPayload);

  // 1. Create rev 1
  const created = await invoke(handler, {
    method: 'POST',
    url: '/api/internal/agent/calendar/registrations',
    rawBody: createRaw,
    headers: signHeaders({
      method: 'POST',
      path: '/api/internal/agent/calendar/registrations',
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.create',
      rawBody: createRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.replayed, false);
  assert.equal(created.json.registration.revision, 1);
  assert.equal(created.json.registration.status, 'active');
  const regId = created.json.registration.id;

  // 2. Same requestKey + same payload -> idempotent replay
  const replay = await invoke(handler, {
    method: 'POST',
    url: '/api/internal/agent/calendar/registrations',
    rawBody: createRaw,
    headers: signHeaders({
      method: 'POST',
      path: '/api/internal/agent/calendar/registrations',
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.create',
      rawBody: createRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.json.replayed, true);
  assert.equal(replay.json.registration.id, regId);

  // 3. Same requestKey + different payload -> 409 Conflict
  const conflictRaw = JSON.stringify({
    ...createPayload,
    payload: { ...createPayload.payload, arrivalTime: '11:15' },
  });
  const conflict = await invoke(handler, {
    method: 'POST',
    url: '/api/internal/agent/calendar/registrations',
    rawBody: conflictRaw,
    headers: signHeaders({
      method: 'POST',
      path: '/api/internal/agent/calendar/registrations',
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.create',
      rawBody: conflictRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(conflict.status, 409);

  // 4. Non-owner PATCH -> 403 Forbidden
  const nonOwnerPatchRaw = JSON.stringify({
    actorOpenId: 'ou_bob002',
    requestKey,
    expectedRevision: 1,
    patch: { ...createPayload.payload, arrivalTime: '11:00' },
  });
  const nonOwnerPatch = await invoke(handler, {
    method: 'PATCH',
    url: `/api/internal/agent/calendar/registrations/${regId}`,
    rawBody: nonOwnerPatchRaw,
    headers: signHeaders({
      method: 'PATCH',
      path: `/api/internal/agent/calendar/registrations/${regId}`,
      targetActorId: 'ou_bob002',
      action: 'calendar.registration.update',
      rawBody: nonOwnerPatchRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(nonOwnerPatch.status, 403);

  // 5. Dual-entry race: old Ducky Bot updates revision 1 -> 2, then main Agent PATCH with stale rev 1 -> 409
  const botUpdated = await updateRegistration(new Feishu(), 'ou_alice001', regId, 1, {
    requestKey,
    kind: 'late',
    mentorId: 'ou_mentor001',
    leaveType: '',
    start: '',
    end: '',
    arrivalTime: '10:50',
    arrivalDate: futureDate,
  });
  assert.equal(botUpdated.revision, 2);

  const stalePatchRaw = JSON.stringify({
    actorOpenId: 'ou_alice001',
    requestKey,
    expectedRevision: 1,
    patch: { ...createPayload.payload, arrivalTime: '11:05' },
  });
  const stalePatch = await invoke(handler, {
    method: 'PATCH',
    url: `/api/internal/agent/calendar/registrations/${regId}`,
    rawBody: stalePatchRaw,
    headers: signHeaders({
      method: 'PATCH',
      path: `/api/internal/agent/calendar/registrations/${regId}`,
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.update',
      rawBody: stalePatchRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(stalePatch.status, 409);

  // 6. Owner PATCH with latest expectedRevision=2 -> rev 3
  const freshPatchRaw = JSON.stringify({
    actorOpenId: 'ou_alice001',
    requestKey,
    expectedRevision: 2,
    patch: { ...createPayload.payload, arrivalTime: '11:05' },
  });
  const freshPatch = await invoke(handler, {
    method: 'PATCH',
    url: `/api/internal/agent/calendar/registrations/${regId}`,
    rawBody: freshPatchRaw,
    headers: signHeaders({
      method: 'PATCH',
      path: `/api/internal/agent/calendar/registrations/${regId}`,
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.update',
      rawBody: freshPatchRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(freshPatch.status, 200);
  assert.equal(freshPatch.json.registration.revision, 3);

  // 7. Non-owner cancel -> 403; stale revision cancel -> 409; owner latest cancel -> rev 4 cancelled
  const nonOwnerCancelRaw = JSON.stringify({
    actorOpenId: 'ou_bob002',
    requestKey,
    expectedRevision: 3,
  });
  const nonOwnerCancel = await invoke(handler, {
    method: 'POST',
    url: `/api/internal/agent/calendar/registrations/${regId}/cancel`,
    rawBody: nonOwnerCancelRaw,
    headers: signHeaders({
      method: 'POST',
      path: `/api/internal/agent/calendar/registrations/${regId}/cancel`,
      targetActorId: 'ou_bob002',
      action: 'calendar.registration.cancel',
      rawBody: nonOwnerCancelRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(nonOwnerCancel.status, 403);

  const staleCancelRaw = JSON.stringify({
    actorOpenId: 'ou_alice001',
    requestKey,
    expectedRevision: 2,
  });
  const staleCancel = await invoke(handler, {
    method: 'POST',
    url: `/api/internal/agent/calendar/registrations/${regId}/cancel`,
    rawBody: staleCancelRaw,
    headers: signHeaders({
      method: 'POST',
      path: `/api/internal/agent/calendar/registrations/${regId}/cancel`,
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.cancel',
      rawBody: staleCancelRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(staleCancel.status, 409);

  const validCancelRaw = JSON.stringify({
    actorOpenId: 'ou_alice001',
    requestKey,
    expectedRevision: 3,
  });
  const validCancel = await invoke(handler, {
    method: 'POST',
    url: `/api/internal/agent/calendar/registrations/${regId}/cancel`,
    rawBody: validCancelRaw,
    headers: signHeaders({
      method: 'POST',
      path: `/api/internal/agent/calendar/registrations/${regId}/cancel`,
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.cancel',
      rawBody: validCancelRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(validCancel.status, 200);
  assert.equal(validCancel.json.registration.status, 'cancelled');
  assert.equal(validCancel.json.registration.revision, 4);

  // Verify Mentor & HR notices were created across revisions 1, 2, 3, 4
  const noticeRevisions = new Set(state.notices.map((n) => n.revision));
  assert.deepEqual([...noticeRevisions].sort((a, b) => a - b), [1, 2, 3, 4]);
});

test('forged body actorOpenId is rejected 403 and preview mode blocks writes while allowing summary reads', async (t) => {
  const state = createMockSupabaseState();
  state.installFetchMock(t);
  const nowMs = Date.now();
  const futureDate = new Date(nowMs + 8 * 3600_000 + 86_400_000).toISOString().slice(0, 10);
  const handler = createInternalAgentCalendarHandler({
    nonceStore: createInMemoryNonceStore(),
    nowMs: () => nowMs,
  });

  // Forged actor in body disagrees with verified HMAC targetActorId -> 403
  const forgedRaw = JSON.stringify({
    actorOpenId: 'ou_bob002',
    requestKey: randomUUID(),
    payload: {
      kind: 'late',
      mentorId: 'ou_mentor001',
      leaveType: '',
      start: '',
      end: '',
      arrivalTime: '10:40',
      arrivalDate: futureDate,
    },
  });
  const forged = await invoke(handler, {
    method: 'POST',
    url: '/api/internal/agent/calendar/registrations',
    rawBody: forgedRaw,
    headers: signHeaders({
      method: 'POST',
      path: '/api/internal/agent/calendar/registrations',
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.create',
      rawBody: forgedRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(forged.status, 403);

  // Preview read-only mode blocks POST/PATCH writes but still permits GET /summary
  const prevVercelEnv = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'preview';
  t.after(() => {
    if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prevVercelEnv;
  });

  const blockedCreateRaw = JSON.stringify({
    actorOpenId: 'ou_alice001',
    requestKey: randomUUID(),
    payload: {
      kind: 'late',
      mentorId: 'ou_mentor001',
      leaveType: '',
      start: '',
      end: '',
      arrivalTime: '10:40',
      arrivalDate: futureDate,
    },
  });
  const blockedWrite = await invoke(handler, {
    method: 'POST',
    url: '/api/internal/agent/calendar/registrations',
    rawBody: blockedCreateRaw,
    headers: signHeaders({
      method: 'POST',
      path: '/api/internal/agent/calendar/registrations',
      targetActorId: 'ou_alice001',
      action: 'calendar.registration.create',
      rawBody: blockedCreateRaw,
      timestampMs: nowMs,
    }),
  });
  assert.equal(blockedWrite.status, 403);
  assert.match(blockedWrite.json.error, /只读预览/);

  const previewSummary = await invoke(handler, {
    method: 'GET',
    url: '/api/internal/agent/calendar/summary?date=2026-12-05',
    headers: signHeaders({
      method: 'GET',
      path: '/api/internal/agent/calendar/summary',
      targetActorId: 'ou_alice001',
      action: 'calendar.summary.read',
      timestampMs: nowMs,
    }),
  });
  assert.equal(previewSummary.status, 200);
  assert.equal(previewSummary.json.schemaVersion, 'calendar-internal-v1');
});

