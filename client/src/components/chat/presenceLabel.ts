/**
 * Подпись присутствия для шапки диалога.
 *
 * Лестница: «В сети» → «Был(а) недавно» (< минуты) → «Был(а) N мин назад» →
 * «Был(а) N ч назад» (сегодня) → «Был(а) вчера» → «Был(а) 23.06.26».
 * «Вчера» считается по календарным суткам, а не по 24 часам: в 00:30
 * вчерашний вечер должен быть «вчера», а не «2 ч назад».
 */
export function presenceLabel(input: { online?: boolean; lastSeenAt?: string | null; now?: number }): string {
  if (input.online) return 'В сети';
  if (!input.lastSeenAt) return 'Был(а) недавно';
  const now = input.now ?? Date.now();
  const t = new Date(input.lastSeenAt).getTime();
  if (!Number.isFinite(t) || t <= 0) return 'Был(а) недавно';
  const diff = Math.max(0, now - t);
  if (diff < 60_000) return 'Был(а) недавно';
  if (diff < 3_600_000) return `Был(а) ${Math.max(1, Math.floor(diff / 60_000))} мин назад`;
  const seen = new Date(t);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (t >= startOfToday) return `Был(а) ${Math.max(1, Math.floor(diff / 3_600_000))} ч назад`;
  if (t >= startOfToday - 86_400_000) return 'Был(а) вчера';
  const pad = (v: number) => String(v).padStart(2, '0');
  return `Был(а) ${pad(seen.getDate())}.${pad(seen.getMonth() + 1)}.${pad(seen.getFullYear() % 100)}`;
}
