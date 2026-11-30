import { db, previewReadOnly } from './feishu-auth.js';

export async function cached<T>(key: string, ttl: number, source: () => Promise<T>) {
  const path = 'calendar_runtime_cache?' + new URLSearchParams({ key: 'eq.' + key });
  const [entry] = await db<{ value: T; expires_at: string }[]>(path);
  if (entry && Date.parse(entry.expires_at) > Date.now()) return entry.value;
  let value: T;
  try {
    value = await source();
  } catch (error) {
    if (entry) return entry.value;
    throw error;
  }
  if (!previewReadOnly()) {
    await db(
      'calendar_runtime_cache?on_conflict=key',
      'POST',
      { key, value, expires_at: new Date(Date.now() + ttl).toISOString() },
      'resolution=merge-duplicates',
    );
  }
  return value;
}
