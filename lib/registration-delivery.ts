import { waitUntil } from '@vercel/functions';
import { db, HttpError, requireBusinessWrites } from './feishu-auth.js';
import { directory, patch, query } from './business-http.js';
import { Feishu, messageUuid, tables } from './feishu-platform.js';
import { type Submission, time } from './registration.js';

export const label = (r: Submission) =>
  r.kind === 'leave' ? r.leave_type : r.kind === 'late' ? '晚到' : '提前离开';
const eq = (value: string | number) => 'eq.' + value;
type Notice = { submission_id: string; revision: number; recipient: string; snapshot: Submission };

async function deliverNotice(api: Feishu, task: Notice) {
  const row = task.snapshot;
  const filter = {
    submission_id: eq(row.id),
    revision: eq(row.revision),
    recipient: eq(task.recipient),
  };
  const lease = new Date(Date.now() + 120000).toISOString();
  const claimed = await db<Notice[]>(
    query('registration_notice', {
      ...filter,
      sent_at: 'is.null',
      available_at: 'lte.' + new Date().toISOString(),
    }),
    'PATCH',
    { available_at: lease },
    'return=representation',
  );
  if (!claimed.length) return;
  let state = 'sent';
  try {
    const [actor] = await directory([row.applicant]);
    const change =
      row.status === 'cancelled' ? '登记已撤销' : row.revision > 1 ? '登记变更' : label(row);
    const key =
      'registration:' +
      row.request_key +
      ':' +
      (row.revision > 1 ? row.revision + ':' : '') +
      task.recipient;
    await api.send(task.recipient, key, {
      title: '鸭鸭日历 · ' + change + '知会',
      content: [
        [
          {
            tag: 'text',
            text:
              (actor?.name || '申请人') +
              ' · ' +
              label(row) +
              '，' +
              time(row.start_ms) +
              ' 至 ' +
              time(row.end_ms),
          },
        ],
        row.mentor === row.hr
          ? [
              { tag: 'text', text: 'Mentor 兼人事：' },
              { tag: 'at', user_id: row.hr },
            ]
          : [
              { tag: 'text', text: 'Mentor：' },
              { tag: 'at', user_id: row.mentor },
              { tag: 'text', text: '　人事：' },
              { tag: 'at', user_id: row.hr },
            ],
        [{ tag: 'text', text: '登记编号 ' + row.request_key + ' · 修订 ' + row.revision }],
      ],
    });
  } catch {
    state = 'pending_review';
  }
  await patch(
    'calendar_submission',
    { id: eq(row.id), revision: eq(row.revision) },
    {
      ...(task.recipient === row.mentor && { mentor_state: state }),
      ...(task.recipient === row.hr && { hr_state: state }),
      base_sync_state: 'pending',
      base_status_synced: false,
    },
  );
  await db(
    query('registration_notice', { ...filter, available_at: eq(lease) }),
    'PATCH',
    state === 'sent'
      ? { sent_at: new Date().toISOString() }
      : { available_at: new Date(Date.now() + 900000).toISOString() },
  );
}

export async function syncSubmissionToBitable(api: Feishu, submissionId: string) {
  requireBusinessWrites();
  const [row] = await db<Submission[]>('rpc/claim_registration_sync', 'POST', { p_id: submissionId });
  if (!row) return;
  const target = row.kind === 'leave' ? tables.leave : tables.attendance;
  const lease = { id: eq(row.id), base_sync_attempts: eq(row.base_sync_attempts) };
  let record = row.record_id;
  try {
    // After an ambiguous create, reconcile the business key even outside the client_token lifetime.
    if (!record && row.base_sync_attempts > 1) {
      const matches = await api.search(
        target,
        ['登记编号'],
        [{ field_name: '登记编号', operator: 'is', value: [row.request_key] }],
      );
      if (matches.length > 1) throw new HttpError(409, '登记编号对应多条台账记录。');
      record = matches[0]?.record_id;
    }
    const states = [row.mentor_state, row.hr_state];
    const fields = {
      登记编号: row.request_key,
      申请人: [{ id: row.applicant }],
      Mentor: [{ id: row.mentor }],
      人事: [{ id: row.hr }],
      开始时间: row.start_ms,
      结束时间: row.end_ms,
      状态: row.status === 'cancelled' ? '已撤销' : '已登记',
      通知状态:
        states.every((state) => state === 'suppressed')
          ? '已停止'
          : states.every((state) => state === 'sent')
          ? '已发送'
          : states.includes('pending_review')
            ? '待核对'
            : '发送中',
      ...(row.kind === 'leave'
        ? { 类型: label(row) }
        : { 登记类型: label(row), 登记时间: row.submitted_ms }),
    };
    if (record) await api.update(target, record, fields);
    else record = await api.create(target, fields, messageUuid('record:' + row.request_key));
  } catch (err) {
    await patch('calendar_submission', lease, {
      base_sync_state: err instanceof HttpError && err.status === 409 ? 'failed' : 'pending',
      base_sync_error: err instanceof HttpError ? err.message : '网络异常或超时',
      base_lease_until: new Date(
        Date.now() + Math.min(3600, 30 * 2 ** Math.min(8, row.base_sync_attempts)) * 1000,
      ).toISOString(),
    });
    return;
  }
  const settled = await patch(
    'calendar_submission',
    {
      ...lease,
      revision: eq(row.revision),
      mentor_state: eq(row.mentor_state),
      hr_state: eq(row.hr_state),
    },
    {
      record_id: record,
      base_sync_state: 'synced',
      base_status_synced: true,
      base_sync_error: null,
      base_synced_at: new Date().toISOString(),
      base_lease_until: '-infinity',
    },
  );
  if (!settled.length)
    await patch('calendar_submission', lease, { record_id: record, base_lease_until: '-infinity' });
}
export async function deliverRegistration(api: Feishu, id: string) {
  requireBusinessWrites();
  const jobs = await db<Notice[]>(
    query('registration_notice', {
      submission_id: eq(id),
      sent_at: 'is.null',
      available_at: 'lte.' + new Date().toISOString(),
      order: 'revision.asc',
    }),
  );
  for (const job of jobs) await deliverNotice(api, job);
  await syncSubmissionToBitable(api, id);
}
export function scheduleDelivery(api: Feishu, id: string) {
  waitUntil(deliverRegistration(api, id).catch(() => console.error('Registration delivery deferred')));
}
export async function compensate(api: Feishu) {
  requireBusinessWrites();
  const due = 'lte.' + new Date().toISOString();
  const [mirrors, notices] = await Promise.all([
    db<{ id: string }[]>(
      query('calendar_submission', {
        select: 'id',
        base_sync_state: 'eq.pending',
        base_lease_until: due,
        order: 'base_lease_until,id',
        limit: '12',
      }),
    ),
    db<{ submission_id: string }[]>(
      query('registration_notice', {
        select: 'submission_id',
        sent_at: 'is.null',
        available_at: due,
        order: 'available_at',
        limit: '12',
      }),
    ),
  ]);
  const ids = new Set([...mirrors.map((r) => r.id), ...notices.map((r) => r.submission_id)]);
  for (const id of ids) await deliverRegistration(api, id);
  return { examined: ids.size };
}
