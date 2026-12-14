import { kv } from '../crypto/storage';

/**
 * Ожидающий /start payload из диплинка /bot/<username>?start=<payload>:
 * хранится до открытия прямого чата с ботом, экран чата покажет «Запустить».
 */
export interface PendingBotStart {
  payload: string;
  ts: number;
}

const keyOf = (botId: string) => `sg:pending-start:${botId}`;

export async function setPendingBotStart(botId: string, payload: string): Promise<void> {
  if (!botId) return;
  await kv.set(keyOf(botId), JSON.stringify({ payload, ts: Date.now() } satisfies PendingBotStart));
}

export async function getPendingBotStart(botId: string): Promise<PendingBotStart | null> {
  if (!botId) return null;
  const raw = await kv.get(keyOf(botId)).catch(() => null);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingBotStart>;
    if (typeof parsed.payload === 'string') {
      return { payload: parsed.payload, ts: typeof parsed.ts === 'number' ? parsed.ts : Date.now() };
    }
  } catch {
    return { payload: raw, ts: Date.now() };
  }
  return null;
}

export async function clearPendingBotStart(botId: string): Promise<void> {
  if (!botId) return;
  await kv.remove(keyOf(botId)).catch(() => undefined);
}
