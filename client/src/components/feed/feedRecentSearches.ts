/**
 * Недавние поисковые запросы «Ленты» для правого рельса на ПК.
 *
 * Живут в общем kv (web — localStorage, native — AsyncStorage), поэтому
 * переживают перезапуск. Максимум шесть: рельс не должен превращаться в
 * историю. Дедупликация без учёта регистра: «Kinto» и «kinto» — один запрос.
 */
import React from 'react';
import { kv } from '../../crypto/storage';

const KEY = 'sg:feed:recent-searches';
const MAX = 6;

function parse(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length >= 2).slice(0, MAX);
  } catch {
    return [];
  }
}

export interface RecentSearches {
  items: string[];
  remember: (query: string) => void;
  remove: (query: string) => void;
  clear: () => void;
}

export function useRecentSearches(): RecentSearches {
  const [items, setItems] = React.useState<string[]>([]);

  // Гидратация из kv: если пользователь успел что-то найти до ответа хранилища,
  // его свежий запрос остаётся первым, а сохранённые добавляются после него.
  React.useEffect(() => {
    let alive = true;
    void kv
      .get(KEY)
      .then((raw) => {
        if (!alive) return;
        const saved = parse(raw);
        if (!saved.length) return;
        setItems((prev) => {
          const merged = [...prev];
          for (const term of saved) {
            if (!merged.some((item) => item.toLowerCase() === term.toLowerCase())) merged.push(term);
          }
          return merged.slice(0, MAX);
        });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const update = React.useCallback((change: (prev: string[]) => string[]) => {
    setItems((prev) => {
      const next = change(prev);
      void kv.set(KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  }, []);

  const remember = React.useCallback(
    (query: string) => {
      const term = query.trim();
      if (term.length < 2) return;
      update((prev) => [term, ...prev.filter((item) => item.toLowerCase() !== term.toLowerCase())].slice(0, MAX));
    },
    [update],
  );

  const remove = React.useCallback((query: string) => update((prev) => prev.filter((item) => item !== query)), [update]);
  const clear = React.useCallback(() => update(() => []), [update]);

  return { items, remember, remove, clear };
}
