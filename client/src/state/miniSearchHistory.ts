/**
 * История поисковых запросов магазина Mini: строки в синхронном KV.
 *
 * Храним только сам текст запроса (не результаты): чипсы «недавних запросов»
 * под полем поиска. Паттерн подписки — как в miniHome (useSyncExternalStore
 * + кэш массива), поэтому все подписчики видят одно и то же без ререндеров.
 */
import React from 'react';
import { syncKv } from '../storage/kv';

export const MINI_SEARCH_HISTORY_KEY = 'sg:mini-search-history-v1';
const HISTORY_MAX = 8;

const listeners = new Set<() => void>();
let cache: string[] | null = null;

function read(): string[] {
  if (cache) return cache;
  try {
    const raw = syncKv.getJSON<unknown>(MINI_SEARCH_HISTORY_KEY);
    const out: string[] = [];
    if (Array.isArray(raw)) {
      for (const v of raw) {
        const term = typeof v === 'string' ? v.trim() : '';
        if (term && !out.includes(term)) out.push(term);
      }
    }
    cache = out.slice(0, HISTORY_MAX);
  } catch {
    cache = [];
  }
  return cache;
}

function write(next: string[]): void {
  cache = next;
  try {
    syncKv.setJSON(MINI_SEARCH_HISTORY_KEY, next);
  } catch {
    /* хранилище недоступно — история живёт до перезапуска */
  }
  listeners.forEach((l) => l());
}

/** Запомнить запрос: короткие (<2 символов) и пустые не сохраняем, дубль поднимаем наверх. */
export function rememberMiniSearch(term: string): void {
  const clean = term.trim();
  if (clean.length < 2) return;
  const cur = read();
  if (cur[0] === clean) return;
  write([clean, ...cur.filter((x) => x !== clean)].slice(0, HISTORY_MAX));
}

/** Очистить историю поиска магазина. */
export function clearMiniSearchHistory(): void {
  if (!read().length) return;
  write([]);
}

/** Последние запросы, новые первыми. */
export function useMiniSearchHistory(): string[] {
  return React.useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    read,
    read,
  );
}
