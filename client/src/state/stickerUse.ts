/** Частота использования стикеров (локально): «Часто используемые» собираются из любых наборов. */
import { syncKv } from '../storage/kv';
import type { StickerInfo } from '../data/api';

const KEY = 'sticker-use-v1';
interface Entry { n: number; at: number; s: StickerInfo }

function load(): Record<string, Entry> {
  try {
    return JSON.parse(syncKv.getString(KEY) ?? '{}') as Record<string, Entry>;
  } catch {
    return {};
  }
}

export function recordStickerUse(s: StickerInfo): void {
  const all = load();
  const prev = all[s.id];
  all[s.id] = { n: (prev?.n ?? 0) + 1, at: Date.now(), s };
  // Храним не больше 60 стикеров: самые редкие и давние выбывают.
  const keys = Object.keys(all);
  if (keys.length > 60) {
    keys.sort((a, b) => all[a]!.n - all[b]!.n || all[a]!.at - all[b]!.at);
    for (const k of keys.slice(0, keys.length - 60)) delete all[k];
  }
  syncKv.setString(KEY, JSON.stringify(all));
}

export function frequentStickers(limit = 8): StickerInfo[] {
  return Object.values(load())
    .sort((a, b) => b.n - a.n || b.at - a.at)
    .slice(0, limit)
    .map((e) => e.s);
}
