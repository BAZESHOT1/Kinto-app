/**
 * «Недавние» и «Избранное» магазина Mini: списки id приложений в синхронном KV.
 *
 * Храним только id (не снимки объектов): рендер на главном экране фильтрует их
 * по загруженным данным каталога, поэтому удалённые приложения не показываются.
 * Паттерн подписки — как в miniAdded (useSyncExternalStore + кэш массива).
 */
import React from 'react';
import { syncKv } from '../storage/kv';

export const MINI_RECENTS_KEY = 'sg:mini-recents-v1';
export const MINI_FAVORITES_KEY = 'sg:mini-favorites-v1';
const RECENTS_MAX = 8;

function readIds(key: string): string[] {
  try {
    const raw = syncKv.getJSON<unknown>(key);
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    for (const v of raw) {
      if (typeof v === 'string' && v && !out.includes(v)) out.push(v);
    }
    return out;
  } catch {
    return [];
  }
}

function makeIdListStore(key: string) {
  const listeners = new Set<() => void>();
  let cache: string[] | null = null;
  const read = (): string[] => {
    if (cache) return cache;
    cache = readIds(key);
    return cache;
  };
  const write = (ids: string[]): void => {
    cache = ids;
    syncKv.setJSON(key, ids);
    listeners.forEach((l) => l());
  };
  const useList = (): string[] =>
    React.useSyncExternalStore(
      (cb) => {
        listeners.add(cb);
        return () => {
          listeners.delete(cb);
        };
      },
      read,
      read,
    );
  return { read, write, useList };
}

const recents = makeIdListStore(MINI_RECENTS_KEY);
const favorites = makeIdListStore(MINI_FAVORITES_KEY);

/** Запись запуска: id приложения — первым в «Недавних» (дедуп, максимум 8). */
export function recordMiniLaunch(id: string): void {
  if (!id) return;
  const next = [id, ...recents.read().filter((x) => x !== id)].slice(0, RECENTS_MAX);
  recents.write(next);
}

/** Id недавно запускавшихся приложений, новые первыми. */
export function useMiniRecents(): string[] {
  return recents.useList();
}

/** Переключить приложение в «Избранном» (добавление — в начало списка). */
export function toggleMiniFavorite(id: string): void {
  if (!id) return;
  const cur = favorites.read();
  favorites.write(cur.includes(id) ? cur.filter((x) => x !== id) : [id, ...cur]);
}

/** Id избранных приложений. */
export function useMiniFavorites(): string[] {
  return favorites.useList();
}
