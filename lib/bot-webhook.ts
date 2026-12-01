import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { db, HttpError, requireBusinessWrites, setting } from './feishu-auth.js';
import { query } from './business-http.js';
import { Feishu, openId } from './feishu-platform.js';
import { dispatchBot, type BotEvent, type Card } from './feishu-bot.js';

const hash = (s: string) => createHash('sha256').update(s).digest();
function denied(stage: string) {
  // Only fixed stage names reach logs. Never include the request, headers or validator input.
  console.warn('Feishu callback rejected: ' + stage);
  return new HttpError(403, '回调身份校验失败。');
}
// Fetch joins repeated header fields with a comma. A repeated identical value is unambiguous.
function signedHeader(headers: Headers, name: string) {
  const raw = headers.get(name);
  if (!raw?.includes(',')) return raw;
  const parts = raw.split(',').map((part) => part.trim());
  return parts.every((part) => part === parts[0]) ? parts[0] : raw;
}
function unixMillis(stamp: unknown) {
  const text = typeof stamp === 'string' || typeof stamp === 'number' ? String(stamp) : '';
  return /^\d{10}(?:\d{3}){0,3}$/.test(text) ? Number(text.padEnd(13, '0').slice(0, 13)) : null;
}
function checkFresh(ms: number) {
  if (Math.abs(Date.now() - ms) >= 300_000) throw denied('timestamp outside window');
}
export function authenticate(raw: string, headers: Headers) {
  const secret = setting('FEISHU_ENCRYPT_KEY');
  const token = setting('FEISHU_VERIFICATION_TOKEN');
  const timestamp = signedHeader(headers, 'x-lark-request-timestamp'),
    nonce = signedHeader(headers, 'x-lark-request-nonce');
  const signature = signedHeader(headers, 'x-lark-signature');
  if (signature) {
    if (!timestamp || !nonce) throw denied('signature headers');
    // Feishu signs the original header text, independently of its timestamp representation.
    const expected = hash(timestamp + nonce + secret + raw).toString('hex');
    if (!timingSafeEqual(hash(expected), hash(signature))) {
      if (signature.includes(',') || nonce.includes(',') || timestamp.includes(','))
        throw denied('signature digest with combined header');
      throw denied('signature digest');
    }
  }
  const transportTime = unixMillis(timestamp);
  if (signature && transportTime !== null) checkFresh(transportTime);
  let stage = 'encrypted envelope';
  try {
    const box = JSON.parse(raw);
    const bytes = Buffer.from(z.string().min(32).parse(box.encrypt), 'base64');
    stage = 'decryption';
    const cipher = createDecipheriv('aes-256-cbc', hash(secret), bytes.subarray(0, 16));
    const data = JSON.parse(
      Buffer.concat([cipher.update(bytes.subarray(16)), cipher.final()]).toString('utf8'),
    );
    const challenge = data.type === 'url_verification';
    stage = 'signature missing';
    if (!challenge && !signature) throw denied(stage);
    stage = 'verification token';
    if (!timingSafeEqual(hash(token), hash(challenge ? data.token : data.header.token)))
      throw denied(stage);
    if (challenge) {
      if (signature && transportTime === null) throw denied('challenge timestamp');
      stage = 'challenge shape';
      return { challenge: z.string().min(1).parse(data.challenge) };
    }
    if (data.header.app_id !== setting('FEISHU_APP_ID')) throw denied('application');
    if (data.header.tenant_key !== setting('FEISHU_TENANT_KEY')) throw denied('tenant');
    if (transportTime === null) {
      // Card callbacks also carry a creation epoch inside the signed, encrypted body.
      if (data.header.event_type !== 'card.action.trigger') throw denied('event timestamp');
      const created = unixMillis(data.header.create_time);
      if (created === null) throw denied('card creation timestamp');
      checkFresh(created);
    }
    stage = 'event shape';
    return { event: normalize(data.header, data.event) };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof z.ZodError && stage === 'event shape') {
      const fields = ['name','value','form_value','context','open_message_id','operator','open_id',
        'create_time','event_id','event_type'];
      const field = error.issues[0]?.path.at(-1);
      if (typeof field === 'string' && fields.includes(field)) stage += ' ' + field;
    }
    throw denied(stage);
  }
}
const headerSchema = z.object({
  event_id: z.string().min(1).max(128),
  event_type: z.string(),
  create_time: z.coerce.number().int().positive(),
});
const idSchema = z.object({ open_id: openId });
function normalize(header: unknown, event: unknown): BotEvent | undefined {
  const h = headerSchema.parse(header);
  const base = { id: h.event_id, type: h.event_type, at: h.create_time };
  if (h.event_type === 'application.bot.menu_v6') {
    const e = z
      .object({
        operator: z.object({ operator_id: idSchema }),
        event_key: z.string(),
        timestamp: z.coerce.number().int().positive().optional(),
      })
      .parse(event);
    const clicked = e.timestamp || base.at;
    return {
      ...base,
      at: clicked < 1e11 ? clicked * 1000 : clicked,
      actor: e.operator.operator_id.open_id,
      menu: e.event_key,
    };
  }
  if (h.event_type === 'card.action.trigger') {
    const e = z
      .object({
        operator: idSchema,
        context: z.object({ open_message_id: z.string().min(1) }),
        action: z.object({
          name: z.string().optional(),
          value: z.union([z.record(z.string(), z.unknown()), z.string()]).nullish(),
          form_value: z.record(z.string(), z.unknown()).optional(),
        }),
      })
      .parse(event);
    return {
      ...base,
      actor: e.operator.open_id,
      messageId: e.context.open_message_id,
      action: {
        ...e.action,
        value: typeof e.action.value === 'object' && e.action.value !== null ? e.action.value : undefined,
      },
    };
  }
  if (h.event_type !== 'im.message.receive_v1') return;
  const envelope = z
    .object({
      sender: z.object({ sender_type: z.string() }),
      message: z.object({ message_type: z.string(), chat_type: z.string() }),
    })
    .parse(event);
  if (envelope.sender.sender_type !== 'user' || envelope.message.message_type !== 'text') return;
  const e = z
    .object({
      sender: z.object({ sender_id: idSchema }),
      message: z.object({
        message_id: z.string().min(1),
        chat_type: z.string(),
        content: z.string(),
        mentions: z
          .array(
            z.object({
              key: z.string().min(1),
              id: z.object({ open_id: z.string().optional() }),
              name: z.string().optional(),
            }),
          )
          .default([]),
      }),
    })
    .parse(event);
  const m = e.message;
  let text = z.string().max(8000).parse(JSON.parse(m.content).text);
  if (m.chat_type === 'group') {
    const botId = setting('FEISHU_BOT_OPEN_ID');
    if (!m.mentions.some((v) => v.id.open_id === botId && text.includes(v.key))) return;
    for (const mention of [...m.mentions].sort((a, b) => b.key.length - a.key.length))
      text = text.replaceAll(mention.key, mention.id.open_id === botId ? '' : mention.name || '');
  } else if (m.chat_type !== 'p2p') return;
  return {
    ...base,
    actor: e.sender.sender_id.open_id,
    text: text.trim(),
    ...(m.chat_type === 'p2p' && { replyTo: m.message_id }),
  };
}

type Answer = { card?: { type: 'raw'; data: Card }; toast?: { type: string; content: string } };
const busy: Answer = { toast: { type: 'info', content: '正在处理，完成后会更新此卡片。' } };
type Inbox = { payload: BotEvent | null; processed_at: string | null; response: Answer | null };
export async function acceptEvent(e: BotEvent) {
  requireBusinessWrites();
  const lease = new Date(Date.now() + 120000).toISOString();
  const added = await db<Inbox[]>(
    'feishu_bot_event?on_conflict=event_id',
    'POST',
    {
      event_id: e.id,
      event_type: e.type,
      actor_open_id: e.actor,
      payload: e,
      available_at: lease,
    },
    'resolution=ignore-duplicates,return=representation',
    1500,
  );
  if (added.length) return { lease };
  const [prior] = await db<Inbox[]>(
    query('feishu_bot_event', { event_id: 'eq.' + e.id, select: 'processed_at,response' }),
    'GET',
    undefined,
    undefined,
    600,
  );
  return { response: prior?.response || (e.messageId ? busy : {}) };
}
export async function runEvent(
  api: Feishu,
  e: BotEvent,
  lease: string,
  respond: (answer: Answer) => boolean,
): Promise<Answer> {
  requireBusinessWrites();
  let answer: Answer = {};
  try {
    const card = await dispatchBot(api, e);
    if (card) answer = { card: { type: 'raw', data: card } };
  } catch (error) {
    if (!(error instanceof HttpError) || error.status >= 500) throw error;
    answer = { toast: { type: 'error', content: error.message } };
  }
  // Persist before acknowledging so Feishu redeliveries receive the same result.
  // In delayed mode retain the inbox job until the message patch succeeds.
  const immediate = respond(answer);
  if (!immediate && e.messageId && answer.card) await api.updateCard(e.messageId, answer.card.data);
  if (answer.toast && (!e.messageId || !immediate))
    await api.sendCard(e.actor, 'error:' + e.id, {
      schema: '2.0',
      body: { elements: [{ tag: 'div', text: { tag: 'plain_text', content: answer.toast.content } }] },
    });
  await db(query('feishu_bot_event', { event_id: 'eq.' + e.id, available_at: 'eq.' + lease }), 'PATCH', {
    processed_at: new Date().toISOString(),
    payload: null,
    response: answer,
  });
  return answer;
}
export async function retryEvents(api: Feishu) {
  requireBusinessWrites();
  const now = new Date().toISOString();
  const rows = await db<{ event_id: string; payload: BotEvent }[]>(
    query('feishu_bot_event', {
      select: 'event_id,payload',
      processed_at: 'is.null',
      available_at: 'lte.' + now,
      order: 'available_at',
      limit: '8',
    }),
  );
  for (const row of rows) {
    const lease = new Date(Date.now() + 120000).toISOString();
    const claim = await db<Inbox[]>(
      query('feishu_bot_event', {
        event_id: 'eq.' + row.event_id,
        processed_at: 'is.null',
        available_at: 'lte.' + now,
      }),
      'PATCH',
      { available_at: lease },
      'return=representation',
    );
    if (claim.length)
      await runEvent(api, row.payload, lease, () => false).catch(() =>
        console.error('Bot event deferred'),
      );
  }
}
export const processingAnswer = busy;
