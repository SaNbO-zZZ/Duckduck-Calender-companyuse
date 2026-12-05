import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { db, HttpError } from './feishu-auth.js';
import { openId } from './feishu-platform.js';

export const INTERNAL_HMAC_HEADERS = {
  timestamp: 'x-ap-timestamp',
  nonce: 'x-ap-nonce',
  callerServiceId: 'x-ap-caller-service',
  targetActorId: 'x-ap-target-actor',
  action: 'x-ap-action',
  bodySha256: 'x-ap-body-sha256',
  signature: 'x-ap-signature',
} as const;

export const DEFAULT_HMAC_WINDOW_MS = 300_000;
export const DEFAULT_NONCE_TTL_MS = 600_000;
const MAX_INTERNAL_BODY_BYTES = 16_384;

export interface InternalNonceStore {
  consumeNonce(
    callerServiceId: string,
    nonce: string,
    ttlMs: number,
    nowMs: number,
  ): Promise<boolean>;
}

export interface VerifiedInternalAgentContext {
  method: string;
  path: string;
  timestampMs: number;
  nonce: string;
  callerServiceId: string;
  targetActorId: string;
  action: string;
  bodySha256: string;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function constantTimeEquals(expected: string, actual: string): boolean {
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  const actualDigest = createHash('sha256').update(actual, 'utf8').digest();
  return timingSafeEqual(expectedDigest, actualDigest);
}

function assertNoControlChars(value: string): void {
  if (value.includes('\n') || value.includes('\r') || value.includes('\0')) {
    throw new HttpError(403, '内部鉴权请求头格式无效。');
  }
}

function readHeader(req: IncomingMessage, name: string): string | null {
  const raw = req.headers[name.toLowerCase()];
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw) && raw.length === 1 && typeof raw[0] === 'string') {
    return raw[0].trim();
  }
  return null;
}

export function parseUnixMillis(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{10,16}$/.test(trimmed)) return null;
  const numeric = Number(trimmed);
  if (!Number.isSafeInteger(numeric) || numeric <= 0) return null;
  return trimmed.length <= 10 ? numeric * 1000 : numeric;
}

export function buildSigningString(input: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  callerServiceId: string;
  targetActorId: string;
  action: string;
  rawBody: string;
}): string {
  const method = input.method.trim().toUpperCase();
  const path = input.path.trim();
  if (!/^[A-Z]+$/.test(method) || !path.startsWith('/')) {
    throw new HttpError(403, '内部鉴权请求路径或方法无效。');
  }
  assertNoControlChars(path);
  assertNoControlChars(input.timestamp);
  assertNoControlChars(input.nonce);
  assertNoControlChars(input.callerServiceId);
  assertNoControlChars(input.targetActorId);
  assertNoControlChars(input.action);

  return [
    method,
    path,
    input.timestamp,
    input.nonce,
    input.callerServiceId,
    input.targetActorId,
    input.action,
    sha256Hex(input.rawBody),
  ].join('\n');
}

export async function readRawRequestBody(req: IncomingMessage): Promise<string> {
  const preParsed = (req as IncomingMessage & { body?: unknown }).body;
  if (typeof preParsed === 'string') {
    if (Buffer.byteLength(preParsed, 'utf8') > MAX_INTERNAL_BODY_BYTES) {
      throw new HttpError(413, '请求过大。');
    }
    return preParsed;
  }
  if (Buffer.isBuffer(preParsed)) {
    if (preParsed.length > MAX_INTERNAL_BODY_BYTES) {
      throw new HttpError(413, '请求过大。');
    }
    return preParsed.toString('utf8');
  }
  if (preParsed !== undefined && preParsed !== null) {
    const serialized = JSON.stringify(preParsed);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_INTERNAL_BODY_BYTES) {
      throw new HttpError(413, '请求过大。');
    }
    return serialized;
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_INTERNAL_BODY_BYTES) {
      throw new HttpError(413, '请求过大。');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export const supabaseInternalNonceStore: InternalNonceStore = {
  async consumeNonce(callerServiceId, nonce, ttlMs, nowMs) {
    const result = await db<boolean>('rpc/consume_internal_agent_hmac_nonce', 'POST', {
      p_caller_service_id: callerServiceId,
      p_nonce: nonce,
      p_ttl_ms: ttlMs,
      p_now: new Date(nowMs).toISOString(),
    });
    if (typeof result !== 'boolean') {
      throw new Error('Unexpected nonce verification payload');
    }
    return result;
  },
};

export function resolveInternalCallerSecret(callerServiceId: string): string | null {
  const configuredSecret = process.env.AGENT_INTERNAL_HMAC_SECRET?.trim() ?? '';
  if (configuredSecret.length < 16) return null;
  const allowedCaller = (process.env.AGENT_INTERNAL_CALLER_ID?.trim() || 'company-agent');
  if (!constantTimeEquals(allowedCaller, callerServiceId)) return null;
  return configuredSecret;
}

export async function verifyInternalAgentHmac(input: {
  req: IncomingMessage;
  method: string;
  canonicalPath: string;
  rawBody: string;
  expectedAction: string;
  nowMs?: number;
  windowMs?: number;
  nonceStore?: InternalNonceStore;
}): Promise<VerifiedInternalAgentContext> {
  const nowMs = input.nowMs ?? Date.now();
  const windowMs = input.windowMs ?? DEFAULT_HMAC_WINDOW_MS;
  const nonceTtlMs = Math.max(DEFAULT_NONCE_TTL_MS, windowMs * 2);
  const nonceStore = input.nonceStore ?? supabaseInternalNonceStore;

  const timestamp = readHeader(input.req, INTERNAL_HMAC_HEADERS.timestamp);
  const nonce = readHeader(input.req, INTERNAL_HMAC_HEADERS.nonce);
  const callerServiceId = readHeader(input.req, INTERNAL_HMAC_HEADERS.callerServiceId);
  const targetActorId = readHeader(input.req, INTERNAL_HMAC_HEADERS.targetActorId);
  const action = readHeader(input.req, INTERNAL_HMAC_HEADERS.action);
  const signature = readHeader(input.req, INTERNAL_HMAC_HEADERS.signature);
  const declaredBodySha256 = readHeader(input.req, INTERNAL_HMAC_HEADERS.bodySha256);

  if (!timestamp || !nonce || !callerServiceId || !targetActorId || !action || !signature) {
    throw new HttpError(403, '内部服务鉴权失败。');
  }
  if (nonce.length < 8 || nonce.length > 128) {
    throw new HttpError(403, '内部服务鉴权失败。');
  }
  if (!openId.safeParse(targetActorId).success) {
    throw new HttpError(403, '内部服务鉴权目标身份无效。');
  }

  const secret = resolveInternalCallerSecret(callerServiceId);
  if (!secret) {
    throw new HttpError(403, '内部服务调用方未授权。');
  }

  const timestampMs = parseUnixMillis(timestamp);
  if (timestampMs === null || Math.abs(nowMs - timestampMs) >= windowMs) {
    throw new HttpError(403, '内部服务签名已过期。');
  }

  const actualBodySha256 = sha256Hex(input.rawBody);
  if (declaredBodySha256 && !constantTimeEquals(actualBodySha256, declaredBodySha256)) {
    throw new HttpError(403, '内部服务请求体摘要不匹配。');
  }

  const signingString = buildSigningString({
    method: input.method,
    path: input.canonicalPath,
    timestamp,
    nonce,
    callerServiceId,
    targetActorId,
    action,
    rawBody: input.rawBody,
  });
  const expectedSignature = createHmac('sha256', secret)
    .update(signingString, 'utf8')
    .digest('hex');

  if (!constantTimeEquals(expectedSignature, signature)) {
    throw new HttpError(403, '内部服务签名校验失败。');
  }
  if (!constantTimeEquals(input.expectedAction, action)) {
    throw new HttpError(403, '内部服务操作类型不匹配。');
  }

  const fresh = await nonceStore.consumeNonce(callerServiceId, nonce, nonceTtlMs, nowMs);
  if (!fresh) {
    throw new HttpError(403, '内部服务请求重放已被拒绝。');
  }

  return {
    method: input.method.trim().toUpperCase(),
    path: input.canonicalPath,
    timestampMs,
    nonce,
    callerServiceId,
    targetActorId,
    action,
    bodySha256: actualBodySha256,
  };
}
