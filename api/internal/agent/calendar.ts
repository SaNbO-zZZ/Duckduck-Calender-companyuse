import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError, requireBusinessWrites } from '../../../lib/feishu-auth.js';
import { Feishu } from '../../../lib/feishu-platform.js';
import {
  type InternalNonceStore,
  readRawRequestBody,
  verifyInternalAgentHmac,
} from '../../../lib/internal-agent-auth.js';
import {
  CALENDAR_INTERNAL_ACTIONS,
  cancelInternalRegistration,
  createInternalRegistration,
  getInternalCalendarSummary,
  updateInternalRegistration,
} from '../../../lib/internal-agent-calendar.js';

const PREFIX = '/api/internal/agent/calendar';
const REGISTRATION_ID_RE = /^registrations\/([0-9a-fA-F-]{36})$/;
const REGISTRATION_CANCEL_RE = /^registrations\/([0-9a-fA-F-]{36})\/cancel$/;

export interface InternalCalendarHandlerOptions {
  nonceStore?: InternalNonceStore;
  nowMs?: () => number;
  apiFactory?: () => Feishu;
}

type MatchedRoute =
  | { kind: 'summary'; expectedMethod: 'GET'; expectedAction: string; canonicalPath: string }
  | { kind: 'create'; expectedMethod: 'POST'; expectedAction: string; canonicalPath: string }
  | {
      kind: 'update';
      id: string;
      expectedMethod: 'PATCH';
      expectedAction: string;
      canonicalPath: string;
    }
  | {
      kind: 'cancel';
      id: string;
      expectedMethod: 'POST';
      expectedAction: string;
      canonicalPath: string;
    };

function resolveRoute(url: URL): MatchedRoute {
  const route = url.pathname.startsWith(PREFIX + '/')
    ? url.pathname.slice(PREFIX.length + 1)
    : (url.searchParams.get('route') ?? '');

  if (route === 'summary') {
    return {
      kind: 'summary',
      expectedMethod: 'GET',
      expectedAction: CALENDAR_INTERNAL_ACTIONS.summary,
      canonicalPath: `${PREFIX}/summary`,
    };
  }
  if (route === 'registrations') {
    return {
      kind: 'create',
      expectedMethod: 'POST',
      expectedAction: CALENDAR_INTERNAL_ACTIONS.create,
      canonicalPath: `${PREFIX}/registrations`,
    };
  }
  const updateMatch = REGISTRATION_ID_RE.exec(route);
  if (updateMatch) {
    const id = updateMatch[1];
    return {
      kind: 'update',
      id,
      expectedMethod: 'PATCH',
      expectedAction: CALENDAR_INTERNAL_ACTIONS.update,
      canonicalPath: `${PREFIX}/registrations/${id}`,
    };
  }
  const cancelMatch = REGISTRATION_CANCEL_RE.exec(route);
  if (cancelMatch) {
    const id = cancelMatch[1];
    return {
      kind: 'cancel',
      id,
      expectedMethod: 'POST',
      expectedAction: CALENDAR_INTERNAL_ACTIONS.cancel,
      canonicalPath: `${PREFIX}/registrations/${id}/cancel`,
    };
  }
  throw new HttpError(404, '接口不存在。');
}

function parseJsonBody(req: IncomingMessage, rawBody: string): unknown {
  const contentType = req.headers['content-type']?.split(';')[0]?.trim();
  if (contentType !== 'application/json') {
    throw new HttpError(415, '请提交 JSON。');
  }
  try {
    return JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, 'JSON 格式无效。');
  }
}

export function createInternalAgentCalendarHandler(
  options: InternalCalendarHandlerOptions = {},
) {
  const nowFn = options.nowMs ?? (() => Date.now());
  const apiFactory = options.apiFactory ?? (() => new Feishu());

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      const method = (req.method || '').toUpperCase();
      const url = new URL(req.url || '/', 'https://internal.local');
      const matched = resolveRoute(url);

      if (method !== matched.expectedMethod) {
        res.setHeader('Allow', matched.expectedMethod);
        throw new HttpError(405, '请求方式不支持。');
      }

      if (method === 'POST' || method === 'PATCH') {
        requireBusinessWrites();
      }

      const rawBody = method === 'GET' ? '' : await readRawRequestBody(req);
      const verified = await verifyInternalAgentHmac({
        req,
        method,
        canonicalPath: matched.canonicalPath,
        rawBody,
        expectedAction: matched.expectedAction,
        nowMs: nowFn(),
        nonceStore: options.nonceStore,
      });

      let result: unknown;
      if (matched.kind === 'summary') {
        result = await getInternalCalendarSummary(
          verified.targetActorId,
          url.searchParams,
          nowFn(),
        );
      } else {
        const parsedBody = parseJsonBody(req, rawBody);
        const api = apiFactory();
        if (matched.kind === 'create') {
          result = await createInternalRegistration(
            api,
            verified.targetActorId,
            parsedBody,
            nowFn(),
          );
        } else if (matched.kind === 'update') {
          result = await updateInternalRegistration(
            api,
            verified.targetActorId,
            matched.id,
            parsedBody,
            nowFn(),
          );
        } else {
          result = await cancelInternalRegistration(
            api,
            verified.targetActorId,
            matched.id,
            parsedBody,
            nowFn(),
          );
        }
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.writeHead(200).end(JSON.stringify(result));
    } catch (error) {
      const known = error instanceof HttpError;
      res
        .writeHead(known ? error.status : 503, {
          'Content-Type': 'application/json; charset=utf-8',
        })
        .end(JSON.stringify({ error: known ? error.message : '服务暂时不可用，请稍后重试。' }));
    }
  };
}

export default createInternalAgentCalendarHandler();
