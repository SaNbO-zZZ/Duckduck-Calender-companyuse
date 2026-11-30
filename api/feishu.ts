import { waitUntil } from '@vercel/functions';
import { authenticate, acceptEvent, processingAnswer, runEvent } from '../lib/bot-webhook.js';
import { HttpError, requireBusinessWrites } from '../lib/feishu-auth.js';
import { Feishu } from '../lib/feishu-platform.js';

async function rawBody(request: Request) {
  const reader = request.body?.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  if (!reader) throw new HttpError(400, '请求为空。');
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 65536) {
      await reader.cancel();
      throw new HttpError(413, '请求过大。');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// Web Request preserves the exact signed bytes before any JSON middleware.
export async function POST(request: Request) {
  const deadline = Date.now() + 2450;
  try {
    const { challenge, event } = authenticate(await rawBody(request), request.headers);
    if (challenge) return Response.json({ challenge });
    requireBusinessWrites();
    if (!event) return Response.json({});
    const { lease, response } = await acceptEvent(event);
    if (!lease) return Response.json(response);
    const api = new Feishu();
    let resolveAnswer!: (answer: typeof processingAnswer) => void;
    const ready = new Promise<typeof processingAnswer>((resolve) => {
      resolveAnswer = resolve;
    });
    let waiting = !!event.messageId;
    const work = runEvent(api, event, lease, (answer) => {
      if (!waiting) return false;
      waiting = false;
      resolveAnswer(answer);
      return true;
    });
    waitUntil(work.catch(() => console.error('Bot event queued for retry')));
    if (!event.messageId) return Response.json({});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        ready,
        work,
        new Promise<typeof processingAnswer>((resolve) => {
          timer = setTimeout(
            () => {
              waiting = false;
              resolve(processingAnswer);
            },
            Math.max(0, deadline - Date.now()),
          );
        }),
      ]);
      return Response.json(answer);
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return Response.json(
      { error: err instanceof HttpError ? err.message : '服务暂时不可用。' },
      { status: err instanceof HttpError ? err.status : 503 },
    );
  }
}
