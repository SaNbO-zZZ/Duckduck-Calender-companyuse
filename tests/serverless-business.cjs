const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { Feishu, messageUuid, tables } = require('../dist/auth/lib/feishu-platform');
const { notice } = require('../dist/auth/lib/notices');
const { register } = require('../dist/auth/lib/registration');
const { db } = require('../dist/auth/lib/feishu-auth');
const cron = require('../dist/auth/api/cron/duty-reminder').default;
const calendar = require('../dist/auth/api/calendar').default;
const duty = require('../dist/auth/api/duty').default;
const festivals = require('../dist/auth/api/festivals').default;
const charter = require('../dist/auth/api/charter').default;
const { exchange } = require('../dist/auth/lib/duty');

Object.assign(process.env, {
  FEISHU_APP_ID: 'cli_aa35caedff78dcc5',
  FEISHU_APP_SECRET: 'fixture',
  FEISHU_BITABLE_APP_TOKEN: 'fixture',
  SUPABASE_URL: 'https://database.example.test',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  CRON_SECRET: randomUUID(),
  APP_BASE_URL: 'https://calendar.example.test',
});

test('Base write contention retries with the same person fields and client token', async (t) => {
  const calls = [],
    fields = { 申请人: [{ id: 'ou_fixture' }] },
    key = messageUuid('example');
  t.mock.method(global, 'fetch', async (url, init) => {
    if (url.includes('tenant_access_token'))
      return Response.json({ code: 0, tenant_access_token: 'fixture' });
    calls.push({ url, body: init.body });
    return Response.json(
      calls.length === 1 ? { code: 1254291 } : { code: 0, data: { record: { record_id: 'rec1' } } },
    );
  });
  assert.equal(await new Feishu().create('table', fields, key), 'rec1');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(JSON.parse(calls[0].body), { fields });
  const params = new URL(calls[0].url).searchParams;
  assert.equal(params.get('user_id_type'), 'open_id');
  assert.equal(params.get('client_token'), key);
});

test('cron rejects missing authorization before contacting the database', async (t) => {
  const fetch = t.mock.method(global, 'fetch', () => {
    throw Error('unexpected upstream');
  });
  const res = {
    setHeader() {},
    writeHead(code) {
      this.status = code;
      return this;
    },
    end() {},
  };
  await cron({ method: 'GET', url: '/api/cron/duty-reminder', headers: {} }, res);
  assert.equal(res.status, 401);
  assert.equal(fetch.mock.callCount(), 0);
});

test('PostgREST void RPC accepts an empty response', async (t) => {
  t.mock.method(global, 'fetch', async () => new Response(null, { status: 204 }));
  assert.equal(await db('rpc/ducky_prepare_notice', 'POST', {}), null);
});

test('preview blocks business writes and live cron through either HTTP method', async (t) => {
  const previous = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = 'preview';
  t.after(() => {
    if (previous === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous;
  });
  const fetch = t.mock.method(global, 'fetch', () => {
    throw Error('unexpected upstream');
  });
  for (const [handler, path, method] of [
    [calendar, '/api/calendar/register', 'POST'],
    [calendar, '/api/calendar/release-announcement/publish', 'POST'],
    [duty, '/api/duty/exchange-requests', 'POST'],
    [festivals, '/api/festivals', 'POST'],
    [charter, '/api/charter?action=ack', 'POST'],
    [cron, '/api/cron/duty-reminder', 'POST'],
    [cron, '/api/cron/duty-reminder', 'GET'],
  ]) {
    const res = {
      setHeader() {},
      writeHead(status) {
        this.status = status;
        return this;
      },
      end(data) {
        this.body = data;
      },
    };
    await handler({
      method,
      url: path,
      headers: { authorization: 'Bearer ' + process.env.CRON_SECRET },
    }, res);
    assert.equal(res.status, 403, method + ' ' + path);
    assert.match(JSON.parse(res.body).error, /只读预览/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('preview shows an expired exchange without updating the shared request', async (t) => {
  const previous = process.env.DUCKY_READ_ONLY;
  process.env.DUCKY_READ_ONLY = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.DUCKY_READ_ONLY;
    else process.env.DUCKY_READ_ONLY = previous;
  });
  const id = randomUUID();
  const fetch = t.mock.method(global, 'fetch', async (url, init) => {
    assert.equal(init.method, 'GET');
    if (url.pathname.endsWith('/feishu_users')) return Response.json([]);
    assert.equal(url.pathname, '/rest/v1/duty_exchange_request');
    assert.equal(url.searchParams.get('id'), 'eq.' + id);
    assert.equal(url.searchParams.get('or'), '(initiator_open_id.eq.ou_fixture,invitee_open_id.eq.ou_fixture)');
    return Response.json([{
      id, state: 'awaiting_confirmation', _expires_at: '2026-01-01T00:00:00Z',
      initiator_open_id: 'ou_fixture', invitee_open_id: 'ou_fixture2',
    }]);
  });
  const row = await exchange(new Feishu(), 'ou_fixture', process.env.APP_BASE_URL, id);
  assert.equal(row.state, 'expired');
  assert.equal(fetch.mock.callCount(), 2);
});

for (const [kind, leaveType, table, label] of [
  ['leave', '年假', 'leave', '年假'],
  ['leave', '调休', 'leave', '调休'],
  ['late', '', 'attendance', '晚到'],
  ['early', '', 'attendance', '提前离开'],
]) {
  test('serverless registration writes person fields and separate notifications for ' + label, async (t) => {
    const actor = 'ou_Applicant', mentor = 'ou_Mentor', hr = 'ou_Hr';
    const form = {
      requestKey: randomUUID(), kind, leaveType, mentorId: mentor,
      start: '2099-05-04T09:00', end: '2099-05-04T18:00',
      arrivalDate: '2099-05-04', arrivalTime: '10:30',
    };
    require('./helpers/registration-db.cjs')(t);
    const delivery = require('../dist/auth/lib/registration-delivery');
    t.mock.method(delivery, 'scheduleDelivery', () => {});
    const api = {
      hr: async () => hr,
      create: t.mock.fn(async () => 'record'),
      send: t.mock.fn(async () => 'message'),
      update: t.mock.fn(async () => {}),
    };
    const receipt = await register(api, actor, form);
    assert.equal(receipt.recorded, true);
    await delivery.deliverRegistration(api, receipt.recordId);
    assert.equal((await register(api, actor, form)).recordId, receipt.recordId);
    assert.equal(api.create.mock.callCount(), 1);
    const [target, fields, clientToken] = api.create.mock.calls[0].arguments;
    assert.equal(target, tables[table]);
    assert.equal(fields['登记编号'], form.requestKey);
    assert.equal(clientToken, messageUuid('record:' + form.requestKey));
    assert.equal(fields[kind === 'leave' ? '类型' : '登记类型'], label);
    assert.deepEqual([fields['申请人'], fields.Mentor, fields['人事']], [[{ id: actor }], [{ id: mentor }], [{ id: hr }]]);
    const messages = api.send.mock.calls.map((call) => call.arguments);
    assert.deepEqual(messages.map(([recipient]) => recipient), [mentor, hr]);
    for (const [recipient, key, post] of messages) {
      assert.equal(key, 'registration:' + form.requestKey + ':' + recipient);
      assert.deepEqual(post.content.flat().filter((tag) => tag.tag === 'at').map((tag) => tag.user_id), [mentor, hr]);
    }
    assert.equal(fields['通知状态'], '已发送');
    assert.equal(api.update.mock.callCount(), 0);
  });
}

test('notice publication requires both an administrator and approval for this exact batch', async (t) => {
  const saved = process.env.APPROVED_BROADCAST_VERSION;
  t.after(() => {
    if (saved === undefined) delete process.env.APPROVED_BROADCAST_VERSION;
    else process.env.APPROVED_BROADCAST_VERSION = saved;
  });
  const ctx = {
    req: { method: 'POST', headers: { 'content-type': 'application/json' }, body: { version: 'v9.8.7', highlights: ['测试批次'] } },
    url: new URL('/api/calendar/release-announcement/publish', process.env.APP_BASE_URL),
  };
  const send = t.mock.fn();
  const network = t.mock.method(global, 'fetch', () => { throw Error('unexpected upstream'); });
  for (const [role, approved] of [['member', 'v9.8.7'], ['admin', 'v9.8.6'], ['admin', undefined]]) {
    if (approved === undefined) delete process.env.APPROVED_BROADCAST_VERSION;
    else process.env.APPROVED_BROADCAST_VERSION = approved;
    await assert.rejects(notice(ctx, 'release-announcement/publish', { role }, { send }), { status: 403 });
  }
  assert.equal(network.mock.callCount(), 0);
  assert.equal(send.mock.callCount(), 0);
});
