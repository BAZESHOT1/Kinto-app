/**
 * Статус «в сети»: свой и собеседников из пяти последних личных чатов. Один короткий запрос раз в 180 секунд —
 * он же отмечает в сети самого пользователя, в том числе когда идёт по kMesh. Hub считает человека в сети 200 секунд.
 */
import type { QueryClient } from '@tanstack/react-query';
import { api } from './api';

const EVERY_MS = 180_000;
const VALID_MS = 200_000;
const seen = new Map<string, { online: boolean; lastSeenAt: string | null; at: number }>();

/** Свежий статус поверх профиля (в том числе взятого из сохранённого на телефоне). */
export function applyPresence<T>(profile: T): T {
  const p = profile as unknown as { username?: string; online?: boolean; lastSeenAt?: string | null } | null | undefined;
  const hit = p?.username ? seen.get(p.username.toLowerCase()) : undefined;
  if (!p || !hit || Date.now() - hit.at > VALID_MS) return profile;
  if (p.online === hit.online && p.lastSeenAt === hit.lastSeenAt) return profile;
  return { ...p, online: hit.online, lastSeenAt: hit.lastSeenAt } as unknown as T;
}

export function startPresencePolling(qc: QueryClient): () => void {
  let stopped = false;
  const tick = async () => {
    const res = await api.recentPresence().catch(() => null);
    if (stopped || !res?.users) return;
    for (const u of res.users) {
      seen.set(u.username.toLowerCase(), { online: u.online, lastSeenAt: u.lastSeenAt, at: Date.now() });
      qc.setQueryData(['profile', u.username], (old: unknown) => (old ? applyPresence(old) : old));
    }
  };
  const first = setTimeout(() => void tick(), 8_000);
  const timer = setInterval(() => void tick(), EVERY_MS);
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(timer);
  };
}
