const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { dispatchBot, isLegacyChatRedirectEnabled } = require('../dist/auth/lib/feishu-bot');
const { createRegistration } = require('../dist/auth/lib/registration');
const delivery = require('../dist/auth/lib/registration-delivery');
const setup = require('./helpers/registration-db.cjs');

Object.assign(process.env, {
  FEISHU_APP_ID: 'fixture',
  FEISHU_TENANT_KEY: 'tenant',
  FEISHU_ENCRYPT_KEY: 'fixture-key',
  FEISHU_VERIFICATION_TOKEN: 'fixture-token',
  FEISHU_BOT_OPEN_ID: 'ou_Bot',
  SUPABASE_URL: 'https://db.example.test',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  APP_BASE_URL: 'https://calendar.alphapulsex.online',
});

const actor = 'ou_Applicant';
const mentor = 'ou_Mentor';
const hr = 'ou_Hr';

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

test('R16 flag defaults to disabled and activates on true/1', () => {
  assert.equal(isLegacyChatRedirectEnabled({}), false);
  assert.equal(isLegacyChatRedirectEnabled({ DUCKY_LEGACY_CHAT_REDIRECT_ENABLED: 'false' }), false);
  assert.equal(isLegacyChatRedirectEnabled({ DUCKY_LEGACY_CHAT_REDIRECT_ENABLED: '0' }), false);
  assert.equal(isLegacyChatRedirectEnabled({ DUCKY_LEGACY_CHAT_REDIRECT_ENABLED: 'true' }), true);
  assert.equal(isLegacyChatRedirectEnabled({ DUCKY_LEGACY_CHAT_REDIRECT_ENABLED: '1' }), true);
  assert.equal(isLegacyChatRedirectEnabled({ DUCKY_LEGACY_CHAT_REDIRECT_ENABLED: ' TRUE ' }), true);
});

test('R16 redirects new chat messages and legacy bot menus without creating submissions while preserving historical card.action.trigger', async (t) => {
  process.env.DUCKY_LEGACY_CHAT_REDIRECT_ENABLED = 'true';
  t.after(() => delete process.env.DUCKY_LEGACY_CHAT_REDIRECT_ENABLED);
  const scheduleMock = t.mock.method(delivery, 'scheduleDelivery', () => {});
  const { tables } = setup(t);
  const api = mockApi(t);
  const now = Date.now();

  // 1. New im.message.receive_v1 text message -> migration guidance card, zero registrations/drafts
  const textEventId = randomUUID();
  await dispatchBot(api, {
    type: 'im.message.receive_v1',
    id: textEventId,
    actor,
    at: now,
    text: '明天请假一天',
    replyTo: 'om_user_msg_1',
  });
  assert.equal(api.sendCard.mock.callCount(), 1);
  const [recipient, msgKey, sentCard, replyTo] = api.sendCard.mock.calls[0].arguments;
  assert.equal(recipient, actor);
  assert.equal(msgKey, 'bot:' + textEventId);
  assert.equal(replyTo, 'om_user_msg_1');
  assert.match(sentCard.header.title.content, /AlphaPulse Company Agent/);
  const bodyJson = JSON.stringify(sentCard.body);
  assert.match(bodyJson, /AlphaPulse Company Agent/);
  assert.match(bodyJson, /https:\/\/calendar\.alphapulsex\.online/);
  assert.equal(tables.calendar_submission.length, 0);
  assert.equal(tables.calendar_runtime_cache.length, 0);

  // 2. Legacy bot quick menu -> migration guidance card, zero registrations/drafts
  const menuEventId = randomUUID();
  await dispatchBot(api, {
    type: 'application.bot.menu_v6',
    id: menuEventId,
    actor,
    at: now,
    menu: 'quick_late',
  });
  assert.equal(api.sendCard.mock.callCount(), 2);
  assert.match(api.sendCard.mock.calls[1].arguments[2].header.title.content, /AlphaPulse Company Agent/);
  assert.equal(tables.calendar_submission.length, 0);

  // 3. Existing historical receipt card.action.trigger MUST remain 100% operational
  const existingRow = await createRegistration(
    api,
    actor,
    {
      requestKey: randomUUID(),
      kind: 'leave',
      mentorId: mentor,
      leaveType: '年假',
      start: '2026-12-10T09:00',
      end: '2026-12-10T17:00',
      arrivalTime: '',
    },
    now,
  );
  assert.equal(existingRow.revision, 1);

  const editFormCard = await dispatchBot(api, {
    type: 'card.action.trigger',
    id: randomUUID(),
    actor,
    at: now,
    action: {
      value: { action: 'edit_registration', id: existingRow.id, revision: existingRow.revision },
    },
  });
  assert.equal(editFormCard.header.title.content, '修改登记');

  const cancelledReceipt = await dispatchBot(api, {
    type: 'card.action.trigger',
    id: randomUUID(),
    actor,
    at: now,
    action: {
      value: { action: 'cancel_registration', id: existingRow.id, revision: existingRow.revision },
    },
  });
  assert.equal(cancelledReceipt.header.title.content, '登记已撤销');
  assert.equal(tables.calendar_submission[0].status, 'cancelled');
  assert.equal(tables.calendar_submission[0].revision, 2);
  assert.equal(scheduleMock.mock.callCount(), 1);
});
