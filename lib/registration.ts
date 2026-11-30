import { scheduleDelivery } from './registration-delivery.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { beijingDate, parseBeijingDate } from '../shared/duty-calendar.js';
import type { RegistrationResult } from '../shared/api.interface.js';
import { db, HttpError, requireBusinessWrites } from './feishu-auth.js';
import { Feishu, openId } from './feishu-platform.js';
import { directory, input, insert, patch, query } from './business-http.js';

const form = z
  .object({
    requestKey: z.uuid(),
    kind: z.enum(['leave', 'late', 'early']),
    mentorId: openId,
    leaveType: z.enum(['年假', '调休', '出差', '事假', '病假', '今天不想上班', '']),
    start: z.string().max(40),
    end: z.string().max(40),
    arrivalTime: z.string().max(8),
    arrivalDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict();
export type Form = z.infer<typeof form>;
export type Submission = {
  id: string;
  request_key: string;
  applicant: string;
  mentor: string;
  hr: string;
  payload_hash: string;
  submitted_ms: number;
  start_ms: number;
  end_ms: number;
  kind: Form['kind'];
  leave_type: Form['leaveType'];
  record_id: string | null;
  record_state: string;
  mentor_state: string;
  hr_state: string;
  supabase_primary: boolean;
  status: 'active' | 'cancelled';
  revision: number;
  base_sync_state: string;
  base_sync_attempts: number;
};
const table = 'calendar_submission';
export const time = (ms: number) =>
  new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');

function stamp(value: string) {
  const ms = Date.parse(value + ':00+08:00');
  if (!Number.isFinite(ms) || time(ms).replace(' ', 'T') !== value)
    throw new HttpError(400, '请选择有效的日期和时间。');
  return ms;
}
export function interval(f: Form, now: number) {
  if (f.kind === 'leave') {
    const start = stamp(f.start),
      end = stamp(f.end);
    if (!f.leaveType || end <= start || end - start > 366 * 86400000)
      throw new HttpError(400, '请检查类型及起止时间。');
    return { start, end };
  }
  const day = beijingDate(now);
  if (f.kind === 'early') return { start: now, end: parseBeijingDate(day) + 86400000 };
  const date = f.arrivalDate || day;
  const start = stamp(date + 'T10:00'),
    end = stamp(date + 'T' + f.arrivalTime);
  if (end <= start || end <= now)
    throw new HttpError(400, '预计到达须晚于所选日期 10:00 且晚于当前时刻。');
  return { start, end };
}
function result(row: Submission): RegistrationResult {
  const recorded = row.record_state === 'created';
  const sent = row.hr_state === 'sent' && row.mentor_state === 'sent';
  const processing =
    recorded &&
    !sent &&
    ![row.mentor_state, row.hr_state].includes('pending_review') &&
    Date.now() - row.submitted_ms < 120000;
  return {
    recorded,
    recordId: recorded ? (row.supabase_primary ? row.id : row.record_id || row.id) : null,
    processing,
    notifications: sent ? 'sent' : processing ? 'sending' : 'pending_review',
    message: !recorded
      ? '历史登记结果待核对。'
      : row.status === 'cancelled'
        ? '登记已撤销。'
        : sent
          ? '已登记，已向 Mentor 和人事发送通知。'
          : '已登记，通知投递中或待补发。',
  };
}
export async function existing(key: string, actor: string) {
  const [row] = await db<Submission[]>(
    query(table, { request_key: 'eq.' + key, applicant: 'eq.' + actor }),
  );
  return row;
}
export async function registrationStatus(key: string | null, actor: string) {
  const row = await existing(input(z.uuid(), key), actor);
  return { result: row ? result(row) : null };
}
export async function owned(id: string, actor: string) {
  const [row] = await db<Submission[]>(
    query(table, {
      id: 'eq.' + input(z.uuid(), id),
      applicant: 'eq.' + openId.parse(actor),
      record_state: 'eq.created',
    }),
  );
  if (!row) throw new HttpError(403, '仅申请人本人可以操作此登记。');
  return row;
}
export async function defaultMentor(actor: string) {
  const [user] = await db<{ default_mentor_open_id: string | null }[]>(
    query('feishu_users', {
      select: 'default_mentor_open_id',
      open_id: 'eq.' + openId.parse(actor),
      is_active: 'eq.true',
    }),
  );
  if (!user) throw new HttpError(403, '仅在职成员可以登记。');
  return user.default_mentor_open_id;
}
function replay(row: Submission | undefined, hash: string) {
  if (!row || row.payload_hash !== hash) throw new HttpError(409, '登记编号冲突。');
  return row;
}
async function validatePeople(ids: string[]) {
  const people = await directory(ids);
  if (ids.some((id) => !people.some((p) => p.open_id === id && p.name)))
    throw new HttpError(400, '登记人员资料未核实，请重新选择。');
}
export async function createRegistration(api: Feishu, actor: string, raw: unknown, at = Date.now()) {
  requireBusinessWrites();
  const f = input(form, raw);
  const hash = createHash('sha256').update(JSON.stringify(f)).digest('hex');
  const prior = await existing(f.requestKey, actor);
  if (prior) return replay(prior, hash);
  const { start, end } = interval(f, at);
  const hr = await api.hr();
  await validatePeople([actor, f.mentorId, hr]);
  const [row] = await insert<Submission>(table, 'request_key', {
    request_key: f.requestKey,
    applicant: actor,
    mentor: f.mentorId,
    hr,
    kind: f.kind,
    leave_type: f.leaveType,
    start_ms: start,
    end_ms: end,
    submitted_ms: Date.now(),
    payload_hash: hash,
    supabase_primary: true,
    record_state: 'created',
    base_status_synced: false,
    _created_by: actor,
    _updated_by: actor,
  });
  return row || replay(await existing(f.requestKey, actor), hash);
}
async function revise(row: Submission, revision: number, changes: object) {
  const [updated] = await patch<Submission>(
    table,
    {
      id: 'eq.' + row.id,
      applicant: 'eq.' + row.applicant,
      revision: 'eq.' + input(z.int().positive(), revision),
      status: 'eq.active',
      record_state: 'eq.created',
    },
    {
      ...changes,
      revision: revision + 1,
      base_sync_state: 'pending',
      base_status_synced: false,
      base_sync_error: null,
      mentor_state: 'pending',
      hr_state: 'pending',
      _updated_by: row.applicant,
    },
  );
  if (!updated) throw new HttpError(409, '这份回执已更新，请使用最新回执。');
  return updated;
}
export async function updateRegistration(
  api: Feishu,
  actor: string,
  id: string,
  revision: number,
  raw: unknown,
) {
  requireBusinessWrites();
  const row = await owned(id, actor),
    f = input(form, raw);
  if (f.kind !== row.kind || f.requestKey !== row.request_key)
    throw new HttpError(400, '登记类型或编号不符。');
  // Early departures always end at the next Beijing midnight.
  const at = f.kind === 'early' ? stamp(f.start) : Date.now();
  const { start, end } = interval(f, at);
  const hr = await api.hr();
  await validatePeople([actor, f.mentorId, hr]);
  return revise(row, revision, {
    start_ms: start,
    end_ms: end,
    leave_type: f.leaveType,
    mentor: f.mentorId,
    hr,
  });
}
export async function cancelRegistration(actor: string, id: string, revision: number) {
  requireBusinessWrites();
  return revise(await owned(id, actor), revision, {
    status: 'cancelled',
    cancelled_ms: Date.now(),
    cancel_reason: '申请人撤销',
  });
}
export async function register(api: Feishu, actor: string, raw: unknown) {
  const row = await createRegistration(api, actor, raw);
  if (row.record_state === 'created') scheduleDelivery(api, row.id);
  return result(row);
}
