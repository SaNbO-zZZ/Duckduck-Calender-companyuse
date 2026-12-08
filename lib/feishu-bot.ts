import { z } from 'zod';
import { monthData } from './calendar-reads.js';
import { beijingDate, parseBeijingDate } from '../shared/duty-calendar.js';
import { db, HttpError, requireBusinessWrites } from './feishu-auth.js';
import { directory, input, query } from './business-http.js';
import { Feishu, messageUuid } from './feishu-platform.js';
import {
  cancelRegistration,
  createRegistration,
  defaultMentor,
  existing,
  interval,
  owned,
  time,
  updateRegistration,
  type Form,
  type Submission,
} from './registration.js';
import { label, scheduleDelivery } from './registration-delivery.js';
import { leaveTypes, localSlots, parseMessage, type Slots } from './bot-agent.js';

export type BotEvent = {
  id: string;
  type: string;
  actor: string;
  at: number;
  menu?: string;
  text?: string;
  replyTo?: string;
  messageId?: string;
  action?: { name?: string; value?: Record<string, unknown>; form_value?: Record<string, unknown> };
};
const plain = (content: string) => ({ tag: 'plain_text', content });
const paragraph = (content: string) => ({ tag: 'div', text: plain(content) });
function card(title: string, elements: object[]) {
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: { title: plain(title) },
    body: { elements },
  };
}
export type Card = ReturnType<typeof card>;
const select = (
  name: string,
  title: string,
  values: { label: string; value: string }[],
  initial: string | null,
) => ({
  tag: 'select_static',
  name,
  required: true,
  placeholder: plain(title),
  options: values.map((v) => ({ text: plain(v.label), value: v.value })),
  ...(initial && { initial_option: initial }),
});
function receipt(row: Submission) {
  const cancelled = row.status === 'cancelled';
  const actions = cancelled
    ? []
    : [
        ['edit_registration', '✏️ 修改'],
        ['cancel_registration', '↩️ 撤销'],
      ].map(([action, text]) => ({
        tag: 'button',
        text: plain(text),
        type: action === 'edit_registration' ? 'primary' : 'danger',
        behaviors: [{ type: 'callback', value: { action, id: row.id, revision: row.revision } }],
      }));
  return card(cancelled ? '登记已撤销' : '登记回执 · ' + label(row), [
    paragraph(time(row.start_ms) + ' 至 ' + time(row.end_ms) + '（北京时间）'),
    paragraph('登记编号 ' + row.request_key + ' · 第 ' + row.revision + ' 版'),
    ...actions,
  ]);
}
type Draft = {
  actor: string;
  key: string;
  slots: Slots;
  mentor: string | null;
  at: number;
  kind: Form['kind'];
  onlyMentor?: boolean;
  id?: string;
  revision?: number;
};
type People = Awaited<ReturnType<typeof directory>>;
async function formCard(eventId: string, d: Draft, people: People, hint: string) {
  const uuid = messageUuid('draft:' + eventId);
  await db(
    'calendar_runtime_cache?on_conflict=key',
    'POST',
    {
      key: 'draft:' + uuid,
      value: d,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    },
    'resolution=merge-duplicates',
  );
  const fields: object[] = [];
  const pair = (prefix: 'start' | 'end' | 'arrival', title: string) => {
    fields.push(paragraph(title + '（北京时间）'));
    for (const [suffix, tag, initial] of [
      ['Date', 'date_picker', 'initial_date'],
      ['Time', 'picker_time', 'initial_time'],
    ] as const) {
      const name = (prefix + suffix) as 'startDate' | 'startTime';
      fields.push({
        tag,
        name,
        required: true,
        placeholder: plain(suffix === 'Date' ? '选择日期' : '选择时间'),
        ...(d.slots[name] && { [initial]: d.slots[name] }),
      });
    }
  };
  if (!d.onlyMentor) {
    if (d.kind === 'leave') {
      fields.push(
        select(
          'leaveType',
          '选择请假类型',
          leaveTypes.map((value) => ({ label: value, value })),
          d.slots.leaveType,
        ),
      );
      pair('start', '开始');
      pair('end', '结束');
    } else if (d.kind === 'late') pair('arrival', '预计到达');
    else pair('start', '离开时间');
  }
  fields.push(
    select(
      'mentorId',
      '选择 Mentor',
      people.filter((p) => p.name).map((p) => ({ label: p.name!, value: p.open_id })),
      d.mentor,
    ),
  );
  // Component name is returned on form submission; the opaque key refers to an actor-bound server draft.
  fields.push({
    tag: 'button',
    type: 'primary',
    name: 'submit_registration_' + uuid.replaceAll('-', ''),
    text: plain('确认登记'),
    form_action_type: 'submit',
  });
  return card(d.id ? '修改登记' : '补全登记', [
    paragraph(hint),
    { tag: 'form', name: 'registration', elements: fields },
  ]);
}
function toForm(d: Draft): Form {
  const s = d.slots;
  return {
    requestKey: d.key,
    kind: d.kind,
    mentorId: d.mentor || '',
    leaveType: s.leaveType || '',
    start: s.startDate && s.startTime ? s.startDate + 'T' + s.startTime : '',
    end: s.endDate && s.endTime ? s.endDate + 'T' + s.endTime : '',
    arrivalTime: s.arrivalTime || '',
    ...(s.arrivalDate && { arrivalDate: s.arrivalDate }),
  };
}
async function commit(api: Feishu, d: Draft) {
  const f = toForm(d);
  const at = d.kind === 'early' && f.start ? Date.parse(f.start + ':00+08:00') : d.at;
  if (!Number.isFinite(at) || (d.kind === 'early' && f.start && time(at).replace(' ', 'T') !== f.start))
    throw new HttpError(400, '请选择有效的离开时刻。');
  if (d.kind === 'late' && d.id) interval(f, Date.now());
  const row = d.id
    ? await updateRegistration(api, d.actor, d.id, d.revision!, f)
    : await createRegistration(api, d.actor, f, d.kind === 'late' ? Date.now() : at);
  scheduleDelivery(api, row.id);
  return receipt(row);
}
function rowDraft(actor: string, row: Submission): Draft {
  const s = localSlots('', Date.now(), []);
  const [startDate, startTime] = time(row.start_ms).split(' '),
    [endDate, endTime] = time(row.end_ms).split(' ');
  Object.assign(s, {
    startDate,
    startTime,
    endDate,
    endTime,
    arrivalDate: endDate,
    arrivalTime: endTime,
    leaveType: row.leave_type || null,
  });
  return {
    actor,
    key: row.request_key,
    id: row.id,
    revision: row.revision,
    at: row.start_ms,
    kind: row.kind,
    mentor: row.mentor,
    slots: s,
  };
}
async function actionCard(api: Feishu, e: BotEvent, people: People) {
  const a = e.action || {},
    v = a.value || {};
  if (v.action === 'edit_registration' || v.action === 'cancel_registration') {
    const row = await owned(input(z.uuid(), v.id), e.actor);
    const rev = input(z.int().positive(), v.revision);
    if (row.status === 'cancelled' || rev !== row.revision) return receipt(row);
    if (v.action === 'edit_registration')
      return formCard(e.id, rowDraft(e.actor, row), people, '调整后确认，将知会 Mentor 和人事。');
    const cancelled = await cancelRegistration(e.actor, row.id, rev);
    scheduleDelivery(api, row.id);
    return receipt(cancelled);
  }
  const match = /^submit_registration_([0-9a-f]{32})$/.exec(a.name || '');
  if (!match) throw new HttpError(400, '无法识别卡片操作。');
  const key = match[1].replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
  const [entry] = await db<{ value: Draft }[]>(
    query('calendar_runtime_cache', {
      key: 'eq.draft:' + key,
      expires_at: 'gt.' + new Date().toISOString(),
      select: 'value',
    }),
  );
  if (!entry || entry.value.actor !== e.actor)
    throw new HttpError(403, '表单已失效或不属于当前申请人。');
  const d = entry.value,
    fields = a.form_value || {};
  if (d.id) {
    const latest = await owned(d.id, e.actor);
    if (latest.revision !== d.revision || latest.status === 'cancelled') return receipt(latest);
  }
  d.mentor = input(z.string(), fields.mentorId);
  if (!d.onlyMentor) {
    if (d.kind === 'leave') d.slots.leaveType = input(z.enum(leaveTypes), fields.leaveType);
    for (const prefix of d.kind === 'leave'
      ? ['start', 'end']
      : [d.kind === 'late' ? 'arrival' : 'start']) {
      for (const suffix of ['Date', 'Time']) {
        const name = (prefix + suffix) as 'startDate' | 'startTime';
        const value = input(z.string(), fields[name]).split(' ')[0];
        d.slots[name] = input(
          suffix === 'Date' ? z.iso.date() : z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          value,
        );
      }
    }
  }
  try {
    return await commit(api, d);
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 400) throw err;
    d.onlyMentor = false;
    return formCard(e.id, d, people, err.message);
  }
}
const menuType = { leave_sick: '病假', leave_personal: '事假', leave_business: '出差' } as const;
export function isLegacyChatRedirectEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env.DUCKY_LEGACY_CHAT_REDIRECT_ENABLED ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true';
}
function legacyMigrationCard(): Card {
  const webUrl =
    (process.env.APP_BASE_URL || 'https://calendar.alphapulsex.online').trim() ||
    'https://calendar.alphapulsex.online';
  return card('考勤对话入口已升级至 AlphaPulse Company Agent', [
    paragraph(
      '鸭鸭日历聊天对话入口已平滑升级。请前往飞书搜索并私聊「AlphaPulse Company Agent」办理请假、晚到、早退与团队排班查询。',
    ),
    paragraph(
      '既有鸭鸭日历网页工作台及此前发出的历史考勤回执卡「修改 / 撤销」功能均完整保留，可继续正常使用。',
    ),
    {
      tag: 'button',
      text: plain('打开鸭鸭日历网页工作台'),
      type: 'default',
      behaviors: [{ type: 'open_url', default_url: webUrl }],
    },
  ]);
}
export async function dispatchBot(api: Feishu, e: BotEvent): Promise<Card | undefined> {
  requireBusinessWrites();
  const [people, remembered] = await Promise.all([directory(), defaultMentor(e.actor)]);
  const employee = people.find((p) => p.open_id === e.actor);
  if (!employee) throw new HttpError(403, '仅在职成员可使用。');
  if (e.type === 'card.action.trigger') return actionCard(api, e, people);
  if (isLegacyChatRedirectEnabled()) {
    await api.sendCard(e.actor, 'bot:' + e.id, legacyMigrationCard(), e.replyTo);
    return;
  }
  const key = messageUuid('registration:' + e.id);
  const prior = await existing(key, e.actor);
  if (prior?.record_state === 'created') {
    await api.sendCard(e.actor, 'bot:' + e.id, receipt(prior), e.replyTo);
    return;
  }
  const names = people.flatMap((p) => (p.name ? [p.name] : []));
  let mentor = people.some((p) => p.open_id === remembered) ? remembered : null;
  let s: Slots,
    hint = '请补全以下信息后确认。',
    force = false;
  if (e.menu) {
    s = localSlots('', e.at, names);
    force = true;
    hint = '请选择日期、时间和 Mentor，点击「确认登记」后生效。';
    if (e.menu === 'quick_late') {
      s.intent = 'late';
      const [day, clock] = time(e.at + 3600000).split(' ');
      s.arrivalDate = day;
      s.arrivalTime = clock;
      if (day !== beijingDate(e.at) || clock <= '10:00') {
        hint = '默认到达时间跨日或不晚于 10:00，请重新确认日期和到达时间。';
        if (clock <= '10:00') s.arrivalTime = '10:01';
      }
    } else if (e.menu === 'quick_early') {
      s.intent = 'early';
      [s.startDate, s.startTime] = time(e.at).split(' ');
      hint = '请选择离开日期、时间和 Mentor。确认后登记至所选日期的 24:00。';
    } else if (Object.hasOwn(menuType, e.menu)) {
      s.intent = 'leave';
      s.leaveType = menuType[e.menu as keyof typeof menuType];
    } else return;
  } else {
    s = await parseMessage(e.text || '', {
      now: e.at,
      names,
      employee: employee.name || '',
      hasDefault: !!mentor,
    });
    if (s.mentorName) {
      const found = people.filter((p) => p.name === s.mentorName);
      mentor = found.length === 1 ? found[0].open_id : null;
    }
    force = s.missingFields.some((k) => k !== 'mentorName');
  }
  let response: Card;
  if (s.intent === 'unknown' || s.intent === 'help') {
    if (/谁|团队/.test(e.text || '')) {
      const day = s.startDate || beijingDate(e.at),
        start = parseBeijingDate(day);
      const data = await monthData(api, day.slice(0, 7), e.at);
      const lines = data.events
        .filter((x) => x.start < start + 86400000 && x.end > start)
        .map(
          (x) =>
            x.userIds.map((id) => data.people.find((p) => p.id === id)?.name || '团队成员').join('、') +
            ' · ' +
            x.type,
        );
      response = card(day + ' 团队动态', [
        paragraph(
          (lines.join('\n') || '当天暂无主库登记。') + (data.partial ? '\n部分历史数据待同步。' : ''),
        ),
      ]);
    } else {
      const history = /查|记录|回执|修改|撤销|登记了吗/.test(e.text || '')
        ? await db<Submission[]>(
            query('calendar_submission', {
              applicant: 'eq.' + e.actor,
              record_state: 'eq.created',
              order: 'submitted_ms.desc',
              limit: '1',
            }),
          )
        : [];
      response = history.length
        ? receipt(history[0])
        : card('鸭鸭日历', [
            paragraph(
              '可以说「明天 11 点半晚到」或「明天 9 点到下午 2 点请病假」。发送「查我的登记」查看最近回执，或问「今天谁请假」。',
            ),
          ]);
    }
  } else {
    const d: Draft = {
      actor: e.actor,
      key,
      kind: s.intent,
      at: e.at,
      mentor,
      slots: s,
    };
    if (s.intent === 'early' && !s.startTime && s.startDate) force = true;
    try {
      response = force || !mentor ? await formCard(e.id, d, people, hint) : await commit(api, d);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 400) throw err;
      response = await formCard(e.id, d, people, err.message);
    }
  }
  await api.sendCard(e.actor, 'bot:' + e.id, response, e.replyTo);
}
