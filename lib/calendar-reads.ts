import { z } from 'zod';
import { beijingDate, parseBeijingDate } from '../shared/duty-calendar.js';
import type { CalendarPerson, CalendarEvent, CalendarData } from '../shared/api.interface.js';
import { db, HttpError, MissingColumnError } from './feishu-auth.js';
import { input, query } from './business-http.js';
import { Feishu, openId, tables } from './feishu-platform.js';

import { cached } from './runtime-cache.js';

const DAY = 86400000;
const personField = z.array(
  z.object({ id: openId, name: z.string().optional(), avatar_url: z.string().optional() }),
);
const textField = z.union([
  z.string(),
  z.array(z.object({ text: z.string() })).transform((parts) => parts.map((part) => part.text).join('')),
]);
function bounds(month: string | null) {
  const value = input(z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/), month);
  const start = parseBeijingDate(value + '-01');
  const end = Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5)), 1) - 8 * 3600000;
  return { start, end };
}
function dateCondition(field_name: string, operator: string, ms: number) {
  return { field_name, operator, value: ['ExactDate', String(ms)] };
}
async function readHolidays(api: Feishu, start: number, end: number) {
  const rows = await api.search(
    tables.holiday,
    ['日期', '节日名', '类型'],
    [dateCondition('日期', 'isGreater', start - DAY), dateCondition('日期', 'isLess', end + DAY)],
  );
  return rows
    .filter((r) => Number(r.fields['日期']) >= start && Number(r.fields['日期']) < end)
    .map(({ fields }) => ({
      date: beijingDate(z.number().parse(fields['日期'])),
      name: textField.parse(fields['节日名']),
      type: z.string().parse(fields['类型']),
    }));
}
// Only the public holiday fields are shared within a warm function instance.
const holidayCache = new Map<
  number,
  {
    expires: number;
    result: ReturnType<typeof readHolidays>;
  }
>();

export function holidays(api: Feishu, month: string | null) {
  const { start, end } = bounds(month);
  const warm = holidayCache.get(start);
  if (warm && warm.expires > Date.now()) return warm.result;
  holidayCache.delete(start);
  if (holidayCache.size >= 12) holidayCache.delete(holidayCache.keys().next().value!);
  const result = cached('holidays:' + month, 86400000, () => readHolidays(api, start, end)).catch(
    (error: unknown) => {
      if (holidayCache.get(start)?.result === result) holidayCache.delete(start);
      throw error;
    },
  );
  holidayCache.set(start, { result, expires: Date.now() + 3600000 });
  return result;
}

async function legacySnapshot(api: Feishu, start: number, end: number) {
  const people = new Map<string, CalendarPerson>();
  const output: CalendarEvent[] = [];
  for (const [table, typeField] of [
    [tables.leave, '类型'],
    [tables.attendance, '登记类型'],
  ]) {
    const rows = await api.search(
      table,
      ['登记编号', '申请人', typeField, '开始时间', '结束时间'],
      [
        { field_name: '状态', operator: 'is', value: ['已登记'] },
        dateCondition('开始时间', 'isLess', end + DAY),
        dateCondition('结束时间', 'isGreater', start - DAY),
      ],
    );
    // Also match cancelled or moved submissions, even outside this month.
    const known = new Set<string>();
    for (let offset = 0; offset < rows.length; offset += 40) {
      const batch = rows.slice(offset, offset + 40);
      const ids = batch.map((r) =>
        z
          .string()
          .regex(/^[a-zA-Z0-9]+$/)
          .parse(r.record_id),
      );
      const keys = batch
        .map((r) => textField.safeParse(r.fields['登记编号']).data)
        .filter((k) => z.uuid().safeParse(k).success);
      const filters = ['record_id.in.(' + ids.join(',') + ')'];
      if (keys.length) filters.push('request_key.in.(' + keys.join(',') + ')');
      const hits = await db<{ record_id: string; request_key: string }[]>(
        query('calendar_submission', {
          select: 'record_id,request_key',
          record_state: 'eq.created',
          or: '(' + filters.join(',') + ')',
        }),
      );
      for (const hit of hits) {
        known.add(hit.record_id);
        known.add(hit.request_key);
      }
    }
    for (const { record_id, fields } of rows) {
      if (known.has(record_id) || known.has(textField.safeParse(fields['登记编号']).data || ''))
        continue;
      const from = z.number().parse(fields['开始时间']),
        until = z.number().parse(fields['结束时间']);
      if (from >= end || until <= start) continue;
      const persons = personField.parse(fields['申请人'] ?? []);
      for (const person of persons)
        people.set(person.id, {
          id: person.id,
          name: person.name || '账号暂不可用',
          avatar: person.avatar_url,
        });
      const label = z.string().parse(fields[typeField]);
      output.push({
        id: record_id,
        type: label === '早退' ? '提前离开' : label === '迟到' ? '晚到' : label,
        userIds: persons.map((person) => person.id),
        start: from,
        end: until,
      });
    }
  }
  return { events: output, people: [...people.values()] };
}

async function events(api: Feishu, start: number, end: number, people: Map<string, CalendarPerson>) {
  const month = beijingDate(start).slice(0, 7);
  const span = bounds(month);
  const history = await cached('legacy:' + month, 3650 * DAY, async () => {
    return legacySnapshot(api, span.start, span.end);
  }).catch((error: unknown) => {
    if (
      (error instanceof HttpError && error.status === 502) ||
      error instanceof TypeError ||
      error instanceof DOMException
    )
      return null;
    throw error;
  });
  for (const person of history?.people || []) people.set(person.id, person);
  const output = history?.events.filter((e) => e.start < end && e.end > start) || [];
  for (let offset = 0; ; offset += 500) {
    const rows = await db<
      Array<{
        id: string;
        applicant: string;
        kind: string;
        leave_type: string;
        start_ms: number;
        end_ms: number;
        person: { name: string; avatar_url: string | null };
      }>
    >(
      query('calendar_submission', {
        select:
          'id,applicant,kind,leave_type,start_ms,end_ms,person:feishu_users!calendar_submission_applicant_fkey(name,avatar_url)',
        status: 'eq.active',
        record_state: 'eq.created',
        start_ms: 'lt.' + end,
        end_ms: 'gt.' + start,
        order: 'id',
        limit: '500',
        offset: String(offset),
      }),
    );
    for (const row of rows) {
      people.set(row.applicant, {
        id: row.applicant,
        name: row.person?.name || '团队成员',
        avatar: row.person?.avatar_url || undefined,
      });
      output.push({
        id: row.id,
        type: row.kind === 'leave' ? row.leave_type : row.kind === 'early' ? '提前离开' : '晚到',
        userIds: [row.applicant],
        start: row.start_ms,
        end: row.end_ms,
      });
    }
    if (rows.length < 500) return { rows: output, complete: history !== null };
  }
}
async function monthBirthdays(month: string): Promise<CalendarData['birthdays']> {
  const [year, number] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const members = await db<
    Array<{ open_id: string; name: string | null; avatar_url: string | null; birth_day: number }>
  >(
    query('feishu_users', {
      select: 'open_id,name,avatar_url,birth_day',
      is_active: 'eq.true',
      birth_month: 'eq.' + number,
      birth_day: 'not.is.null',
      order: 'birth_day.asc,open_id.asc',
    }),
  ).catch((error: unknown) => {
    if (
      error instanceof MissingColumnError &&
      ['feishu_users.birth_month', 'feishu_users.birth_day'].includes(error.column)
    )
      return [];
    throw error;
  });
  return members.map((member) => ({
    date: month + '-' + String(Math.min(lastDay, member.birth_day)).padStart(2, '0'),
    userId: member.open_id,
    name: member.name || '团队成员',
    avatar: member.avatar_url ?? undefined,
  }));
}
export async function monthData(
  api: Feishu,
  month: string | null,
  now = Date.now(),
): Promise<CalendarData> {
  const { start, end } = bounds(month);
  const today = parseBeijingDate(beijingDate(now)),
    people = new Map<string, CalendarPerson>();
  const [monthly, days, birthdays] = await Promise.all([
    events(api, start, end, people),
    holidays(api, month).catch((error: unknown) => {
      if (
        (error instanceof HttpError && error.status === 502) ||
        error instanceof DOMException ||
        error instanceof TypeError
      )
        return null;
      throw error;
    }),
    monthBirthdays(beijingDate(start).slice(0, 7)),
  ]);
  const current =
    today >= start && today < end
      ? {
          rows: monthly.rows.filter((e) => e.start < today + DAY && e.end > today),
          complete: monthly.complete,
        }
      : await events(api, today, today + DAY, people);
  return {
    birthdays,
    events: monthly.rows,
    todayEvents: current.rows,
    activeEvents: current.rows.filter((e) => e.start <= now && e.end > now),
    todayUserIds: [...new Set(current.rows.flatMap((e) => e.userIds))],
    people: [...people.values()],
    holidays: days || [],
    partial: !monthly.complete || !current.complete || days === null,
    serverTime: now,
  };
}
