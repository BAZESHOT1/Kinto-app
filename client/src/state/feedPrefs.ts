/**
 * Локальные настройки ленты: «меньше такого» и «скрыть канал».
 *
 * Зачем: сервер отдаёт фиксированный микс каналов и opaque-курсор, поэтому
 * фильтрация живёт только на клиенте. Мы НЕ трогаем страницы/курсор ответа:
 * посты остаются в кэше React Query, а из видимого списка убираются на рендере.
 * Следующая страница по-прежнему запрашивается тем же курсором.
 *
 * Что хранится (syncKv, один JSON-ключ `sg:feed-prefs-v1`):
 *  - hidden: каналы, скрытые явно («Скрыть канал»);
 *  - less:   каналы, которым нажали «Показать меньше такого», с весом;
 *  - topics: веса тем — посты из тем с большим весом уходят в конец ленты
 *            (мягкое понижение вместо полного скрытия).
 *
 * Снимок иммутабельный: подписка (useSyncExternalStore) получает новый объект
 * только после реального изменения, поэтому memo-строки не перерисовываются
 * зря. Ошибки хранилища не роняют ленту: настройки живут до перезапуска.
 */
import React from 'react';
import { syncKv } from '../storage/kv';

const FEED_PREFS_KEY = 'sg:feed-prefs-v1';
/** Предохранитель от разросшегося хранилища: больше сотни каналов не нужно. */
const MAX_CHANNELS = 100;
/** Вес темы растёт до 5: дальше понижение и так максимальное. */
const MAX_TOPIC_WEIGHT = 5;

/** Минимальная ссылка на канал, которую сохраняем для экрана управления. */
export interface FeedPrefChannel {
  id: string;
  name: string;
}

export interface FeedPrefLessChannel extends FeedPrefChannel {
  /** Сколько раз нажали «меньше такого» (сейчас >= 1 уже скрывает канал). */
  weight: number;
}

export interface FeedPrefs {
  hidden: FeedPrefChannel[];
  less: FeedPrefLessChannel[];
  /** Веса тем по строке темы канала (channel.topic). */
  topics: Record<string, number>;
}

const EMPTY_PREFS: FeedPrefs = { hidden: [], less: [], topics: {} };

function cleanChannel(value: unknown, withWeight: boolean): FeedPrefChannel | FeedPrefLessChannel | null {
  if (!value || typeof value !== 'object') return null;
  const src = value as Record<string, unknown>;
  const id = typeof src.id === 'string' ? src.id.trim() : '';
  if (!id) return null;
  const name = typeof src.name === 'string' && src.name.trim() ? src.name.trim() : id;
  if (!withWeight) return { id, name };
  const raw = typeof src.weight === 'number' ? src.weight : 1;
  const weight = Math.max(1, Math.min(99, Math.round(Number.isFinite(raw) ? raw : 1)));
  return { id, name, weight };
}

function cleanList(value: unknown, withWeight: boolean): FeedPrefChannel[] {
  const out: FeedPrefChannel[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(value)) return out;
  for (const item of value) {
    const channel = cleanChannel(item, withWeight);
    if (!channel || seen.has(channel.id)) continue;
    seen.add(channel.id);
    out.push(channel);
    if (out.length >= MAX_CHANNELS) break;
  }
  return out;
}

/** Защитная нормализация снимка из хранилища (старый формат/битые данные). */
export function normalizeFeedPrefs(value: unknown): FeedPrefs {
  const src = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const hidden = cleanList(src.hidden, false) as FeedPrefChannel[];
  // Канал не может быть одновременно скрытым и «приглушённым»: скрытие сильнее.
  const hiddenIds = new Set(hidden.map((c) => c.id));
  const less = (cleanList(src.less, true) as FeedPrefLessChannel[]).filter((c) => !hiddenIds.has(c.id));
  const topics: Record<string, number> = {};
  if (src.topics && typeof src.topics === 'object' && !Array.isArray(src.topics)) {
    for (const [topic, weight] of Object.entries(src.topics as Record<string, unknown>)) {
      const key = topic.trim();
      const n = typeof weight === 'number' ? weight : Number(weight);
      if (!key || !Number.isFinite(n) || n <= 0) continue;
      topics[key] = Math.max(1, Math.min(MAX_TOPIC_WEIGHT, Math.round(n)));
      if (Object.keys(topics).length >= MAX_CHANNELS) break;
    }
  }
  return { hidden, less, topics };
}

function loadPrefs(): FeedPrefs {
  try {
    return normalizeFeedPrefs(syncKv.getJSON<unknown>(FEED_PREFS_KEY));
  } catch {
    return EMPTY_PREFS;
  }
}

let snapshot: FeedPrefs = loadPrefs();
const listeners = new Set<() => void>();

function commit(next: FeedPrefs): void {
  snapshot = next;
  try {
    syncKv.setJSON(FEED_PREFS_KEY, next);
  } catch {
    /* хранилище недоступно — настройки живут до перезапуска */
  }
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* подписчик не должен ломать обновление */
    }
  }
}

/** Текущий снимок (синхронно, без подписки). */
export function getFeedPrefs(): FeedPrefs {
  return snapshot;
}

export function subscribeFeedPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Реактивные настройки ленты для экранов/карточек. */
export function useFeedPrefs(): FeedPrefs {
  return React.useSyncExternalStore(subscribeFeedPrefs, getFeedPrefs, getFeedPrefs);
}

/** Скрыть канал целиком. */
export function hideFeedChannel(channel: { id: string; name: string }): void {
  const id = channel.id?.trim();
  if (!id) return;
  const name = channel.name?.trim() || id;
  commit({
    ...snapshot,
    hidden: [{ id, name }, ...snapshot.hidden.filter((c) => c.id !== id)].slice(0, MAX_CHANNELS),
    less: snapshot.less.filter((c) => c.id !== id),
  });
}

/**
 * «Показать меньше такого»: канал получает вес (посты убираются из ленты),
 * тема канала — ещё один вес для мягкого понижения похожих каналов.
 */
export function showLessFeedChannel(channel: { id: string; name: string; topic?: string }): void {
  const id = channel.id?.trim();
  if (!id) return;
  const name = channel.name?.trim() || id;
  const existing = snapshot.less.find((c) => c.id === id);
  const weight = Math.min(99, (existing?.weight ?? 0) + 1);
  const topic = channel.topic?.trim();
  const topics = topic
    ? { ...snapshot.topics, [topic]: Math.min(MAX_TOPIC_WEIGHT, (snapshot.topics[topic] ?? 0) + 1) }
    : snapshot.topics;
  commit({
    ...snapshot,
    hidden: snapshot.hidden.filter((c) => c.id !== id),
    less: [{ id, name, weight }, ...snapshot.less.filter((c) => c.id !== id)].slice(0, MAX_CHANNELS),
    topics,
  });
}

/** Вернуть канал в ленту (из скрытых или «приглушённых»). */
export function restoreFeedChannel(id: string): void {
  const key = id?.trim();
  if (!key) return;
  commit({
    ...snapshot,
    hidden: snapshot.hidden.filter((c) => c.id !== key),
    less: snapshot.less.filter((c) => c.id !== key),
  });
}

/** Заменить снимок целиком: отмена действия из snackbar (undo). */
export function replaceFeedPrefs(next: FeedPrefs): void {
  commit(normalizeFeedPrefs(next));
}

/** Сбросить всё: и каналы, и веса тем. */
export function resetFeedPrefs(): void {
  commit(EMPTY_PREFS);
}

/** Сколько каналов сейчас скрыто или приглушено (для бейджа и пустого состояния). */
export function feedPrefsActiveCount(prefs: FeedPrefs = snapshot): number {
  return prefs.hidden.length + prefs.less.length;
}

/**
 * Видимый список постов: убираем скрытые/приглушённые каналы и устойчиво
 * понижаем посты тем с накопленным весом. Серверные страницы и курсор не
 * меняются — фильтр применяется только к уже загруженным постам.
 */
export function applyFeedPrefs<T extends { channel: { id: string; topic?: string } }>(
  posts: readonly T[],
  prefs: FeedPrefs = snapshot,
): T[] {
  const hidden = new Set(prefs.hidden.map((c) => c.id));
  const muted = new Set(prefs.less.map((c) => c.id));
  const visible = posts.filter((post) => !hidden.has(post.channel.id) && !muted.has(post.channel.id));
  const hasTopicWeights = Object.keys(prefs.topics).length > 0;
  if (!hasTopicWeights) return visible;
  // Устойчивая сортировка: вес темы только понижает, порядок внутри группы сохраняется.
  return visible
    .map((post, index) => ({ post, index, weight: prefs.topics[post.channel.topic ?? ''] ?? 0 }))
    .sort((a, b) => a.weight - b.weight || a.index - b.index)
    .map((entry) => entry.post);
}
