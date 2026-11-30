import { z } from 'zod';
import { beijingDate, parseBeijingDate } from '../shared/duty-calendar.js';

export const leaveTypes = ['年假', '调休', '出差', '事假', '病假', '今天不想上班'] as const;
const date = z.iso.date().nullable();
const clock = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable();
const field = z.string().max(64).nullable();
export const slots = z.strictObject({
  intent: z.enum(['late', 'early', 'leave', 'help', 'unknown']),
  leaveType: z.enum(leaveTypes).nullable(),
  startDate: date,
  startTime: clock,
  endDate: date,
  endTime: clock,
  arrivalDate: date,
  arrivalTime: clock,
  mentorName: field,
  missingFields: z.array(z.string().max(40)),
});
export type Slots = z.infer<typeof slots>;
const dayPattern = /今天|今日|明天|明日|后天|20\d{2}-\d\d-\d\d/g;
const clockPattern =
  /(凌晨|早上|上午|中午|下午|晚上)?\s*([零一两二三四五六七八九十\d]{1,3})(?:[点时](半|[零一二三四五六七八九十\d]{1,3}分?)?|[:：](\d{2}))/g;
function number(s: string) {
  if (/^\d+$/.test(s)) return Number(s);
  const digit = (v: string) => '零一二三四五六七八九'.indexOf(v.replace('两', '二'));
  const parts = s.split('十');
  return parts.length === 2
    ? (parts[0] ? digit(parts[0]) : 1) * 10 + (parts[1] ? digit(parts[1]) : 0)
    : digit(s);
}
export function localSlots(text: string, now: number, names: string[]): Slots {
  const today = beijingDate(now);
  const dates = [...text.matchAll(dayPattern)]
    .filter((m) => !m[0].startsWith('20') || z.iso.date().safeParse(m[0]).success)
    .map((m) => ({
      index: m.index!,
      value: m[0].startsWith('20')
        ? m[0]
        : beijingDate(
            parseBeijingDate(today) + (m[0] === '后天' ? 2 : m[0].startsWith('明') ? 1 : 0) * 86400000,
          ),
    }));
  const clocks = [...text.matchAll(clockPattern)].map((m) => {
    let h = number(m[2]);
    if ((['下午', '晚上'].includes(m[1]) && h < 12) || (m[1] === '中午' && h < 10)) h += 12;
    if (m[1] === '凌晨' && h === 12) h = 0;
    const min = m[4] ? Number(m[4]) : m[3] === '半' ? 30 : m[3] ? number(m[3].replace('分', '')) : 0;
    return {
      date: dates.filter((d) => d.index < m.index!).at(-1)?.value || today,
      time:
        h >= 0 && h < 24 && min >= 0 && min < 60
          ? [h, min].map((n) => String(n).padStart(2, '0')).join(':')
          : null,
    };
  });
  const leaveType = leaveTypes.find((v) => text.includes(v)) || null;
  const intent =
    /怎么|如何|帮助|查询|查一下|看看|谁|记录|登记了吗|[?？]|不要登记|不用登记|取消|撤销|修改|如果|假如|能不能|可以.*吗|不(?:用|想|会|要)(?:晚到|早退|请假)/.test(
      text,
    )
      ? 'help'
      : leaveType || /请假|休假/.test(text)
        ? 'leave'
        : /晚到|迟到|晚点到/.test(text)
          ? 'late'
          : /早退|提前离开|提前走/.test(text)
            ? 'early'
            : 'unknown';
  const mentioned = names.filter((n) => text.includes(n));
  const requested = text.match(
    /(?:找|[Mm]entor\s*[是为：:]?\s*)([\p{L}]{1,16}?)(?:请假|登记|[，,。\s]|$)/u,
  )?.[1];
  return slots.parse({
    intent,
    leaveType,
    mentorName:
      mentioned.length === 1 ? mentioned[0] : requested || (mentioned.length ? '待确认' : null),
    startDate: clocks[0]?.date || dates[0]?.value || null,
    startTime: clocks[0]?.time || null,
    endDate:
      clocks[1]?.date || dates[1]?.value || (clocks[0] ? clocks[0].date : dates[0]?.value) || null,
    endTime: clocks[1]?.time || null,
    arrivalDate: dates[0]?.value || today,
    arrivalTime: clocks[0]?.time || null,
    missingFields: [],
  });
}
function missing(value: Slots, hasDefault: boolean) {
  const fields: (keyof Slots)[] =
    value.intent === 'leave'
      ? ['leaveType', 'startDate', 'startTime', 'endDate', 'endTime']
      : value.intent === 'late'
        ? ['arrivalDate', 'arrivalTime']
        : [];
  if (!hasDefault && ['late', 'early', 'leave'].includes(value.intent)) fields.push('mentorName');
  return { ...value, missingFields: fields.filter((k) => !value[k]) };
}
type AgentContext = { now: number; employee: string; names: string[]; hasDefault: boolean };
export async function parseMessage(text: string, context: AgentContext): Promise<Slots> {
  const local = localSlots(text, context.now, context.names);
  const key = process.env.LLM_API_KEY;
  if (key && local.intent !== 'help') {
    try {
      const url = new URL(
        (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '') +
          '/chat/completions',
      );
      if (url.protocol !== 'https:') throw Error('HTTPS required');
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(4500),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: process.env.LLM_MODEL || 'gpt-4o-mini',
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'registration',
              strict: true,
              schema: z.toJSONSchema(slots),
            },
          },
          messages: [
            {
              role: 'system',
              content:
                '提取员工明确表达的登记意图。咨询、假设、否定、查询或修改现有记录返回 help。时间使用北京时间 YYYY-MM-DD、HH:mm。缺失值用 null，不猜测姓名或起止时间。仅有早退意图表示立即离开。',
            },
            {
              role: 'user',
              content: JSON.stringify({
                text,
                employee: context.employee,
                memberNames: context.names,
                beijingTime: new Date(context.now + 28800000).toISOString().slice(0, 16),
              }),
            },
          ],
        }),
      });
      if (res.ok) {
        const parsed = slots.parse(JSON.parse((await res.json()).choices[0].message.content));
        return missing(parsed, context.hasDefault);
      }
    } catch {
      /* Unavailable or invalid model output falls back to the same local contract. */
    }
  }
  return missing(local, context.hasDefault);
}
