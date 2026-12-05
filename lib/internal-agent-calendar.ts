import { z } from 'zod';
import { beijingDate, parseBeijingDate } from '../shared/duty-calendar.js';
import { directory, input, query } from './business-http.js';
import { daySchema, dutyDay } from './duty.js';
import { db, HttpError } from './feishu-auth.js';
import { Feishu, openId } from './feishu-platform.js';
import {
  cancelRegistration,
  createRegistration,
  defaultMentor,
  existing,
  owned,
  type Submission,
  time,
  updateRegistration,
} from './registration.js';
import { label, scheduleDelivery } from './registration-delivery.js';

export const CALENDAR_INTERNAL_SCHEMA_VERSION = 'calendar-internal-v1' as const;

export const CALENDAR_INTERNAL_ACTIONS = {
  summary: 'calendar.summary.read',
  create: 'calendar.registration.create',
  update: 'calendar.registration.update',
  cancel: 'calendar.registration.cancel',
} as const;

const DAY_MS = 86_400_000;

const registrationPayloadSchema = z
  .object({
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

const createBodySchema = z
  .object({
    actorOpenId: openId,
    requestKey: z.uuid(),
    payload: registrationPayloadSchema,
  })
  .strict();

const updateBodySchema = z
  .object({
    actorOpenId: openId,
    requestKey: z.uuid(),
    expectedRevision: z.int().positive(),
    patch: registrationPayloadSchema,
  })
  .strict();

const cancelBodySchema = z
  .object({
    actorOpenId: openId,
    requestKey: z.uuid(),
    expectedRevision: z.int().positive(),
  })
  .strict();

export interface SerializedInternalRegistration {
  id: string;
  requestKey: string;
  applicantOpenId: string;
  mentorOpenId: string;
  mentorName: string | null;
  hrOpenId: string;
  kind: Submission['kind'];
  leaveType: Submission['leave_type'];
  label: string;
  status: Submission['status'];
  revision: number;
  startMs: number;
  endMs: number;
  startText: string;
  endText: string;
  submittedMs: number;
  notifications: 'sent' | 'sending' | 'pending_review';
}

function notificationStatus(row: Submission, nowMs: number): 'sent' | 'sending' | 'pending_review' {
  const sent = row.hr_state === 'sent' && row.mentor_state === 'sent';
  if (sent) return 'sent';
  const processing =
    row.record_state === 'created' &&
    ![row.mentor_state, row.hr_state].includes('pending_review') &&
    nowMs - row.submitted_ms < 120_000;
  return processing ? 'sending' : 'pending_review';
}

function serializeSubmission(
  row: Submission,
  namesByOpenId: Map<string, string>,
  nowMs: number,
): SerializedInternalRegistration {
  return {
    id: row.id,
    requestKey: row.request_key,
    applicantOpenId: row.applicant,
    mentorOpenId: row.mentor,
    mentorName: namesByOpenId.get(row.mentor) ?? null,
    hrOpenId: row.hr,
    kind: row.kind,
    leaveType: row.leave_type,
    label: label(row),
    status: row.status,
    revision: row.revision,
    startMs: row.start_ms,
    endMs: row.end_ms,
    startText: time(row.start_ms),
    endText: time(row.end_ms),
    submittedMs: row.submitted_ms,
    notifications: notificationStatus(row, nowMs),
  };
}

function assertActorMatchesHeader(bodyActorOpenId: string, headerActorOpenId: string): void {
  if (bodyActorOpenId !== headerActorOpenId) {
    throw new HttpError(403, '请求体身份与内部鉴权身份不一致。');
  }
}

export async function getInternalCalendarSummary(
  actorOpenId: string,
  searchParams: URLSearchParams,
  nowMs = Date.now(),
) {
  const verifiedActor = openId.parse(actorOpenId);
  const today = beijingDate(nowMs);
  const requestedDate = searchParams.get('date');
  const date = requestedDate ? input(daySchema, requestedDate) : today;
  const rawLimit = searchParams.get('historyLimit');
  const historyLimit = rawLimit
    ? input(z.coerce.number().int().min(1).max(20), rawLimit)
    : 10;

  // Enforce active employee membership via existing lib/registration.ts check (403 if inactive).
  const defaultMentorOpenId = await defaultMentor(verifiedActor);
  const dayStart = parseBeijingDate(date);
  const dayEnd = dayStart + DAY_MS;

  const [people, duty, teamRows, ownRows] = await Promise.all([
    directory(),
    dutyDay(date, today),
    db<
      Array<{
        id: string;
        applicant: string;
        kind: Submission['kind'];
        leave_type: Submission['leave_type'];
        start_ms: number;
        end_ms: number;
        person: { name: string | null } | null;
      }>
    >(
      query('calendar_submission', {
        select:
          'id,applicant,kind,leave_type,start_ms,end_ms,person:feishu_users!calendar_submission_applicant_fkey(name)',
        status: 'eq.active',
        record_state: 'eq.created',
        start_ms: 'lt.' + dayEnd,
        end_ms: 'gt.' + dayStart,
        order: 'start_ms.asc,id.asc',
        limit: '200',
      }),
    ),
    db<Submission[]>(
      query('calendar_submission', {
        applicant: 'eq.' + verifiedActor,
        record_state: 'eq.created',
        order: 'submitted_ms.desc,id.desc',
        limit: String(historyLimit),
      }),
    ),
  ]);

  const namesByOpenId = new Map<string, string>();
  for (const person of people) {
    if (person.name) namesByOpenId.set(person.open_id, person.name);
  }

  return {
    schemaVersion: CALENDAR_INTERNAL_SCHEMA_VERSION,
    date,
    serverTime: nowMs,
    actor: {
      openId: verifiedActor,
      name: namesByOpenId.get(verifiedActor) ?? null,
      defaultMentorOpenId,
      defaultMentorName: defaultMentorOpenId
        ? (namesByOpenId.get(defaultMentorOpenId) ?? null)
        : null,
    },
    duty: {
      date: duty.selectedDate,
      weekday: duty.weekday,
      personOpenId: duty.duty?.personId ?? null,
      personName: duty.personName,
      source: duty.duty?.source ?? null,
      copy: duty.copy,
    },
    teamEvents: teamRows.map((row) => ({
      id: row.id,
      applicantOpenId: row.applicant,
      applicantName: row.person?.name ?? namesByOpenId.get(row.applicant) ?? '团队成员',
      kind: row.kind,
      leaveType: row.leave_type,
      label: row.kind === 'leave' ? row.leave_type : row.kind === 'late' ? '晚到' : '提前离开',
      startMs: row.start_ms,
      endMs: row.end_ms,
      startText: time(row.start_ms),
      endText: time(row.end_ms),
    })),
    myRegistrations: ownRows.map((row) => serializeSubmission(row, namesByOpenId, nowMs)),
    mentors: people
      .filter((person) => Boolean(person.name))
      .map((person) => ({ openId: person.open_id, name: person.name! })),
  };
}

export async function createInternalRegistration(
  api: Feishu,
  headerActorOpenId: string,
  rawBody: unknown,
  nowMs = Date.now(),
) {
  const parsed = input(createBodySchema, rawBody);
  assertActorMatchesHeader(parsed.actorOpenId, headerActorOpenId);
  // Active employee gate (403 fail-closed before touching registration writes).
  await defaultMentor(parsed.actorOpenId);

  const prior = await existing(parsed.requestKey, parsed.actorOpenId);
  const row = await createRegistration(
    api,
    parsed.actorOpenId,
    {
      requestKey: parsed.requestKey,
      ...parsed.payload,
    },
    nowMs,
  );
  if (row.record_state === 'created') {
    scheduleDelivery(api, row.id);
  }

  const people = await directory([row.applicant, row.mentor]);
  const namesByOpenId = new Map<string, string>();
  for (const person of people) {
    if (person.name) namesByOpenId.set(person.open_id, person.name);
  }

  return {
    schemaVersion: CALENDAR_INTERNAL_SCHEMA_VERSION,
    replayed: Boolean(prior),
    registration: serializeSubmission(row, namesByOpenId, nowMs),
  };
}

export async function updateInternalRegistration(
  api: Feishu,
  headerActorOpenId: string,
  registrationId: string,
  rawBody: unknown,
  nowMs = Date.now(),
) {
  const parsed = input(updateBodySchema, rawBody);
  assertActorMatchesHeader(parsed.actorOpenId, headerActorOpenId);

  const updated = await updateRegistration(
    api,
    parsed.actorOpenId,
    registrationId,
    parsed.expectedRevision,
    {
      requestKey: parsed.requestKey,
      ...parsed.patch,
    },
  );
  scheduleDelivery(api, updated.id);

  const people = await directory([updated.applicant, updated.mentor]);
  const namesByOpenId = new Map<string, string>();
  for (const person of people) {
    if (person.name) namesByOpenId.set(person.open_id, person.name);
  }

  return {
    schemaVersion: CALENDAR_INTERNAL_SCHEMA_VERSION,
    registration: serializeSubmission(updated, namesByOpenId, nowMs),
  };
}

export async function cancelInternalRegistration(
  api: Feishu,
  headerActorOpenId: string,
  registrationId: string,
  rawBody: unknown,
  nowMs = Date.now(),
) {
  const parsed = input(cancelBodySchema, rawBody);
  assertActorMatchesHeader(parsed.actorOpenId, headerActorOpenId);

  const current = await owned(registrationId, parsed.actorOpenId);
  if (current.request_key !== parsed.requestKey) {
    throw new HttpError(400, '登记编号不符。');
  }

  const cancelled = await cancelRegistration(
    parsed.actorOpenId,
    registrationId,
    parsed.expectedRevision,
  );
  scheduleDelivery(api, cancelled.id);

  const people = await directory([cancelled.applicant, cancelled.mentor]);
  const namesByOpenId = new Map<string, string>();
  for (const person of people) {
    if (person.name) namesByOpenId.set(person.open_id, person.name);
  }

  return {
    schemaVersion: CALENDAR_INTERNAL_SCHEMA_VERSION,
    registration: serializeSubmission(cancelled, namesByOpenId, nowMs),
  };
}
