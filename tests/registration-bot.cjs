const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, createCipheriv, randomBytes, randomUUID } = require('node:crypto');
const { POST } = require('../dist/auth/api/feishu');
const { authenticate } = require('../dist/auth/lib/bot-webhook');
const { dispatchBot } = require('../dist/auth/lib/feishu-bot');
const { localSlots, parseMessage } = require('../dist/auth/lib/bot-agent');
const {
  createRegistration,
  updateRegistration,
  cancelRegistration,
  register,
} = require('../dist/auth/lib/registration');
const { monthData } = require('../dist/auth/lib/calendar-reads');
const delivery = require('../dist/auth/lib/registration-delivery');
const { Feishu } = require('../dist/auth/lib/feishu-platform');
const { HttpError } = require('../dist/auth/lib/feishu-auth');
const setup = require('./helpers/registration-db.cjs');
Object.assign(process.env, {
  FEISHU_APP_ID: 'fixture',
  FEISHU_TENANT_KEY: 'tenant',
  FEISHU_ENCRYPT_KEY: 'fixture-key',
  FEISHU_VERIFICATION_TOKEN: 'fixture-token',
  FEISHU_BOT_OPEN_ID: 'ou_Bot',
  SUPABASE_URL: 'https://db.example.test',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture',
});
const actor = 'ou_Applicant',
  mentor = 'ou_Mentor',
  hr = 'ou_Hr';
const at = Date.parse('2026-12-02T10:20:00+08:00');
function encrypted(data, stamp = String(Math.floor(Date.now() / 1000))) {
  const iv = randomBytes(16),
    key = process.env.FEISHU_ENCRYPT_KEY;
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(key).digest(), iv);
  const raw = JSON.stringify(
    {
      encrypt: Buffer.concat([iv, cipher.update(JSON.stringify(data)), cipher.final()]).toString(
        'base64',
      ),
    },
    null,
    1,
  );
  const nonce = randomUUID();
  return new Request('https://fixture.example/api/feishu/events', {
    method: 'POST',
    body: raw,
    headers: {
      'x-lark-request-timestamp': stamp,
      'x-lark-request-nonce': nonce,
      'x-lark-signature': createHash('sha256')
        .update(stamp + nonce + key + raw)
        .digest('hex'),
    },
  });
}
function envelope(type, event, id = randomUUID()) {
  return {
    schema: '2.0',
    header: {
      app_id: 'fixture',
      tenant_key: 'tenant',
      token: 'fixture-token',
      event_id: id,
      event_type: type,
      create_time: String(at),
    },
    event,
  };
}
function mockApi(t) {
  return {
    hr: async () => hr,
    sendCard: t.mock.fn(async () => 'om_card'),
    send: t.mock.fn(async () => 'om_notice'),
    create: t.mock.fn(async () => 'rec1'),
    update: t.mock.fn(async () => {}),
    search: t.mock.fn(async () => []),
  };
}
function form() {
  return {
    requestKey: randomUUID(),
    kind: 'leave',
    mentorId: mentor,
    leaveType: '年假',
    start: '2026-12-02T09:00',
    end: '2026-12-02T17:00',
    arrivalTime: '',
  };
}

test('signed raw bytes, encrypted challenge, identity and read-only gate', async (t) => {
  const { network } = setup(t);
  const challenge = { type: 'url_verification', challenge: 'handshake', token: 'fixture-token' };
  assert.deepEqual(await (await POST(encrypted(challenge))).json(), { challenge: 'handshake' });
  assert.equal((await POST(encrypted({ ...challenge, token: 'wrong' }))).status, 403);
  const msg = envelope('application.bot.menu_v6', {
    event_key: 'quick_late',
    operator: { operator_id: { open_id: actor } },
  });
  const bad = encrypted(msg);
  bad.headers.set('x-lark-signature', 'invalid');
  assert.equal((await POST(bad)).status, 403);
  const omitted = encrypted(msg);
  omitted.headers.delete('x-lark-signature');
  assert.equal((await POST(omitted)).status, 403);
  msg.header.tenant_key = 'other';
  assert.equal((await POST(encrypted(msg))).status, 403);
  msg.header.tenant_key = 'tenant';
  process.env.DUCKY_READ_ONLY = '1';
  t.after(() => delete process.env.DUCKY_READ_ONLY);
  assert.equal((await POST(encrypted(msg))).status, 403);
  assert.equal((await POST(encrypted(challenge))).status, 200);
  await assert.rejects(createRegistration({}, actor, form()), { status: 403 });
  await assert.rejects(delivery.compensate({}), { status: 403 });
  assert.equal(network.mock.callCount(), 0);
});

test('card signatures use the original timestamp at each Unix precision and reject replay', async () => {
  const payload = envelope('card.action.trigger', {
    operator: { open_id: actor }, context: { open_message_id: 'om_fixture' },
    action: { name: 'submit_registration_fixture', form_value: {} },
  });
  const now = String(Date.now());
  for (const stamp of [now.slice(0, 10), now, now + '456', now + '456789']) {
    const req = encrypted(payload, stamp);
    assert.equal(authenticate(await req.text(), req.headers).event.type, 'card.action.trigger');
  }
  for (const stamp of [String(Date.now() - 301_000), String(Date.now() + 301_000) + '000', now + '1']) {
    const req = encrypted(payload, stamp);
    const raw = await req.text();
    assert.throws(() => authenticate(raw, req.headers), { status: 403 });
  }
  const altered = encrypted(payload, now);
  altered.headers.set('x-lark-request-timestamp', now + '000');
  const raw = await altered.text();
  assert.throws(() => authenticate(raw, altered.headers), { status: 403 });
});

test('opaque signed card timestamps require a fresh authenticated callback creation time', async () => {
  const data = envelope('card.action.trigger', {
    operator: { open_id: actor }, context: { open_message_id: 'om_fixture' },
    action: { name: 'submit_registration_fixture', value: '', form_value: {} },
  });
  data.header.create_time = String(Date.now()) + '123';
  const signed = encrypted(data, new Date().toISOString());
  assert.equal(authenticate(await signed.text(), signed.headers).event.action.name, 'submit_registration_fixture');
  for (const time of ['', '0', String(Date.now() - 301_000) + '000', String(Date.now() + 301_000)]) {
    data.header.create_time = time;
    const req = encrypted(data, 'opaque');
    const raw = await req.text();
    assert.throws(() => authenticate(raw, req.headers), { status: 403 });
  }
});

test('identical repeated signature headers verify once and conflicting signatures are refused', async () => {
  const data = envelope('im.message.receive_v1', { sender: { sender_type: 'app' },
    message: { message_type: 'text', chat_type: 'p2p' } });
  const req = encrypted(data);
  for (const header of ['x-lark-request-timestamp', 'x-lark-request-nonce', 'x-lark-signature'])
    req.headers.append(header, req.headers.get(header));
  const raw = await req.text();
  assert.equal(authenticate(raw, req.headers).event, undefined);
  req.headers.append('x-lark-signature', 'different');
  assert.throws(() => authenticate(raw, req.headers), { status: 403 });
});

test('concurrent event delivery acknowledges once and group mentions route privately', async (t) => {
  const { tables } = setup(t);
  const send = t.mock.method(Feishu.prototype, 'sendCard', async () => 'om_card');
  const message = {
    sender: { sender_type: 'user', sender_id: { open_id: actor } },
    message: {
      message_type: 'text',
      chat_type: 'group',
      message_id: 'om_group',
      content: JSON.stringify({ text: '@_user_1 帮助' }),
      mentions: [{ id: { open_id: 'ou_Bot' }, key: '@_user_1' }],
    },
  };
  const data = envelope('im.message.receive_v1', message);
  const responses = await Promise.all([POST(encrypted(data)), POST(encrypted(data))]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [200, 200],
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(tables.feishu_bot_event.length, 1);
  assert.ok(tables.feishu_bot_event[0].processed_at);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(send.mock.calls[0].arguments[3], undefined);
  message.message.mentions[0].id.open_id = 'ou_Other';
  const req = encrypted(data);
  assert.equal(authenticate(await req.text(), req.headers).event, undefined);
});

test('local Mandarin slots, missing fields, model output and timeout fallback', async (t) => {
  const context = { now: at, employee: '甲', names: ['乙'], hasDefault: false };
  assert.equal(localSlots('后天11点半晚到', at, []).arrivalDate, '2026-12-04');
  const value = await parseMessage('找乙请假，明天上午九点到后天下午2点请病假', context);
  assert.deepEqual(
    [value.startTime, value.endTime, value.endDate, value.mentorName, value.missingFields],
    ['09:00', '14:00', '2026-12-04', '乙', []],
  );
  assert.ok((await parseMessage('请年假', context)).missingFields.includes('endTime'));
  process.env.LLM_API_KEY = 'fixture';
  t.after(() => delete process.env.LLM_API_KEY);
  const fetch = t.mock.method(global, 'fetch', async (url, init) => {
    assert.equal(JSON.parse(init.body).response_format.json_schema.strict, true);
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ ...value, leaveType: '调休' }) } }],
    });
  });
  assert.equal((await parseMessage('我想休息', context)).leaveType, '调休');
  fetch.mock.mockImplementation(async () => {
    throw new DOMException('Timeout', 'TimeoutError');
  });
  assert.equal((await parseMessage('明天14:30晚到', context)).arrivalTime, '14:30');
  assert.equal((await parseMessage('怎么请年假？', context)).intent, 'help');
});

test('menu registration, one-time mentor choice, each leave form, revision and owner checks', async (t) => {
  t.mock.method(Date, 'now', () => at);
  t.mock.method(delivery, 'scheduleDelivery', () => {});
  const { tables, users } = setup(t),
    api = mockApi(t);
  const menu = async (key, when = at) => {
    await dispatchBot(api, {
      type: 'application.bot.menu_v6',
      id: randomUUID(),
      actor,
      at: when,
      menu: key,
    });
    return api.sendCard.mock.calls.at(-1).arguments[2];
  };
  const submit = (card, fields, who = actor) =>
    dispatchBot(api, {
      type: 'card.action.trigger',
      id: randomUUID(),
      actor: who,
      at,
      action: { name: card.body.elements.at(-1).elements.at(-1).name, form_value: fields },
    });
  const click = (button, who = actor) =>
    dispatchBot(api, {
      type: 'card.action.trigger',
      id: randomUUID(),
      actor: who,
      at,
      action: { value: button.behaviors[0].value },
    });
  const first = await menu('quick_late');
  const lateFields = first.body.elements.at(-1).elements;
  assert.equal(lateFields.find((f) => f.name === 'arrivalDate').initial_date, '2026-12-02');
  assert.equal(lateFields.find((f) => f.name === 'arrivalTime').initial_time, '11:20');
  assert.equal(tables.calendar_submission.length, 0);
  const lateValues = { mentorId: mentor, arrivalDate: '2026-12-02', arrivalTime: '11:20' };
  await assert.rejects(submit(first, lateValues, hr), { status: 403 });
  await submit(first, lateValues);
  assert.equal(users[0].default_mentor_open_id, mentor);
  assert.equal(tables.calendar_submission[0].end_ms, at + 3600000);
  const early = await menu('quick_early');
  await menu('quick_early');
  await menu('quick_late');
  assert.equal(tables.calendar_submission.length, 1);
  const earlyFields = early.body.elements.at(-1).elements;
  assert.equal(earlyFields.find((f) => f.name === 'startDate').initial_date, '2026-12-02');
  assert.equal(earlyFields.find((f) => f.name === 'startTime').initial_time, '10:20');
  assert.equal(earlyFields.find((f) => f.name === 'mentorId').initial_option, mentor);
  const earlyValues = { mentorId: mentor, startDate: '2026-12-04', startTime: '17:30' };
  await submit(early, earlyValues);
  await submit(early, earlyValues);
  assert.equal(tables.calendar_submission.length, 2);
  assert.deepEqual(
    [tables.calendar_submission[1].start_ms, tables.calendar_submission[1].end_ms],
    [Date.parse('2026-12-04T17:30:00+08:00'), Date.parse('2026-12-05T00:00:00+08:00')],
  );
  for (const when of ['08:50', '23:30'])
    assert.match(
      (await menu('quick_late', Date.parse('2026-12-02T' + when + ':00+08:00'))).body.elements[0].text
        .content,
      /确认/,
    );
  for (const [key, type] of [
    ['leave_sick', '病假'],
    ['leave_personal', '事假'],
    ['leave_business', '出差'],
  ]) {
    const card = await menu(key);
    assert.equal(card.body.elements.at(-1).elements[0].initial_option, type);
    const fields = {
      mentorId: mentor,
      leaveType: type,
      startDate: '2026-12-03 +0800',
      startTime: '09:00 +0800',
      endDate: '2026-12-04',
      endTime: '18:00',
    };
    const receipt = await submit(card, fields),
      [edit, cancel] = receipt.body.elements.slice(-2);
    await assert.rejects(click(edit, hr), { status: 403 });
    await assert.rejects(click(cancel, hr), { status: 403 });
    const editing = await click(edit);
    const latest = await submit(editing, { ...fields, endTime: '17:00' });
    assert.match(latest.body.elements[0].text.content, /17:00/);
    assert.equal((await click(cancel)).header.title.content, '登记回执 · ' + type);
    const locked = await click(latest.body.elements.at(-1));
    assert.equal(locked.header.title.content, '登记已撤销');
    assert.ok(!locked.body.elements.some((x) => x.tag === 'button'));
  }
  const active = await monthData(api, '2026-12', at);
  assert.equal(active.events.length, 2);
  assert.equal(tables.registration_notice.length, 22);
});

test('primary receipt survives quota exhaustion; concurrent compensation reconciles an ambiguous create once', async (t) => {
  t.mock.method(delivery, 'scheduleDelivery', () => {});
  const { tables } = setup(t),
    api = mockApi(t),
    f = form();
  api.create.mock.mockImplementation(async () => {
    throw new HttpError(502, '429 / 99991403');
  });
  const first = await register(api, actor, f),
    row = tables.calendar_submission[0];
  assert.equal(first.recorded, true);
  assert.equal(first.recordId, row.id);
  assert.equal(api.create.mock.callCount(), 0);
  await delivery.deliverRegistration(api, row.id);
  assert.equal(row.base_sync_state, 'pending');
  assert.match(row.base_sync_error, /99991403/);
  assert.equal(api.send.mock.callCount(), 2);
  assert.equal((await register(api, actor, f)).recorded, true);
  await assert.rejects(register(api, actor, { ...f, leaveType: '调休' }), { status: 409 });
  api.search.mock.mockImplementation(async () => [{ record_id: 'recExisting' }]);
  row.base_lease_until = '-infinity';
  await Promise.all([delivery.compensate(api), delivery.compensate(api)]);
  assert.equal(row.base_sync_state, 'synced');
  assert.equal(row.record_id, 'recExisting');
  assert.equal(api.create.mock.callCount(), 1);
  assert.equal(api.update.mock.callCount(), 1);
  assert.equal(api.send.mock.callCount(), 2);
  await updateRegistration(api, actor, row.id, 1, { ...f, leaveType: '调休' });
  await delivery.deliverRegistration(api, row.id);
  await cancelRegistration(actor, row.id, 2);
  await delivery.deliverRegistration(api, row.id);
  assert.equal(api.update.mock.calls.at(-1).arguments[2]['状态'], '已撤销');
  assert.match(api.send.mock.calls.at(-1).arguments[2].title, /登记已撤销知会/);
  assert.match(api.send.mock.calls[2].arguments[2].title, /登记变更知会/);
});

test('card HTTP callback returns a raw card; a slow callback patches the originating message after ACK', async (t) => {
  t.mock.method(Date, 'now', () => at);
  const { tables } = setup(t),
    api = mockApi(t);
  const row = await createRegistration(api, actor, form());
  const event = () =>
    envelope('card.action.trigger', {
      operator: { open_id: actor },
      context: { open_message_id: 'om_original' },
      action: { value: { action: 'edit_registration', id: row.id, revision: row.revision } },
    });
  const fast = await POST(encrypted(event()));
  assert.equal(fast.status, 200);
  const answer = await fast.json();
  assert.equal(answer.card.type, 'raw');
  assert.equal(answer.card.data.schema, '2.0');
  const directory = require('../dist/auth/lib/business-http');
  const original = directory.directory;
  let release;
  const paused = new Promise((resolve) => {
    release = resolve;
  });
  t.mock.method(directory, 'directory', async (...args) => {
    await paused;
    return original(...args);
  });
  let signal;
  const patched = new Promise((resolve) => {
    signal = resolve;
  });
  t.mock.method(Feishu.prototype, 'updateCard', async (id, data) => {
    signal([id, data.schema]);
  });
  const start = performance.now();
  const slow = await POST(encrypted(event()));
  const elapsed = performance.now() - start;
  assert.equal(slow.status, 200);
  assert.equal((await slow.json()).toast.type, 'info');
  assert.ok(elapsed < 3000, 'acknowledgement took ' + elapsed + ' ms');
  release();
  assert.deepEqual(await patched, ['om_original', '2.0']);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(tables.feishu_bot_event.every((e) => e.processed_at));
});

test('monthly legacy-only snapshot merges once, ignores a cancelled mirror and survives cold-source failure', async (t) => {
  const { tables } = setup(t),
    api = mockApi(t);
  const row = await createRegistration(api, actor, form());
  row.record_id = 'recKnown';
  await cancelRegistration(actor, row.id, 1);
  api.search.mock.mockImplementation(async (table) => {
    if (table !== 'tbl8QsErHASp6bc8') return [];
    const fields = {
      申请人: [{ id: actor, name: '测试' }],
      开始时间: row.start_ms,
      结束时间: row.end_ms,
      类型: '病假',
    };
    return [
      { record_id: 'recKnown', fields: { ...fields, 登记编号: row.request_key } },
      { record_id: 'recLegacy', fields },
    ];
  });
  const first = await monthData(api, '2026-12', at);
  assert.deepEqual(
    first.events.map((e) => e.id),
    ['recLegacy'],
  );
  const before = api.search.mock.callCount();
  api.search.mock.mockImplementation(async () => {
    throw new HttpError(502, '99991403');
  });
  assert.deepEqual((await monthData(api, '2026-12', at)).events, first.events);
  assert.equal(api.search.mock.callCount(), before);
  const next = await createRegistration(api, actor, {
    ...form(),
    start: '2027-01-04T09:00',
    end: '2027-01-04T17:00',
  });
  const cold = await monthData(api, '2027-01', Date.parse('2027-01-04T11:00:00+08:00'));
  assert.deepEqual(
    cold.events.map((e) => e.id),
    [next.id],
  );
  assert.ok(tables.calendar_runtime_cache.some((e) => e.key === 'legacy:2026-12'));
});
