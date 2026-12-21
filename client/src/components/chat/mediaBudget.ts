/**
 * Общий бюджет кэша медиа: один лимит на все виды (фото, видео, голосовые,
 * стикеры/GIF, мини-приложения) и одно глобальное LRU-вытеснение.
 *
 * Это не второй кэш, а координатор уже существующих:
 *  - mediaCache: LRU картинок в памяти + индекс видеофайлов (videoIndex);
 *  - voicePlayback: байтовый LRU голосовых (+ усиленные WAV);
 *  - stickers: расшифрованные байты стикеров и разобранные Lottie-JSON;
 *  - mediaDisk: временные файлы стикеров и мини-приложений в cacheDirectory.
 *
 * Каждое хранилище регистрирует здесь «вид» (store) с четырьмя операциями:
 * сколько занимает, какая запись самая старая и как её вытеснить. Бюджет
 * спрашивает у всех самых старую запись и вытесняет глобально самую старую,
 * пока сумма не влезет в лимит. Поэтому снижение лимита в настройках
 * подрезает все виды сразу, а не только видео.
 *
 * Модуль не импортирует RN и файловую систему: только реестр и арифметика.
 * Индекс видеофайлов переживает перезапуск (syncKv в mediaCache), а дисковые
 * виды пересобирают свой индекс сканированием каталога (mediaDisk.refresh).
 */

export type MediaKind = 'image' | 'video' | 'voice' | 'sticker' | 'miniapp';

export const MEDIA_KIND_LABELS: Record<MediaKind, string> = {
  image: 'Фото',
  video: 'Видео',
  voice: 'Голосовые',
  sticker: 'Стикеры и GIF',
  miniapp: 'Мини-приложения',
};

/** Один источник медиа-байтов в общем бюджете. */
export interface MediaCacheStore {
  /** Уникальный id источника (в одном виде может быть несколько: память и диск). */
  id: string;
  kind: MediaKind;
  /** Сколько байтов занимает источник сейчас. */
  bytes(): number;
  /** Сколько записей в источнике. */
  count(): number;
  /** Самая старая запись (по lastUsed) или null, если вытеснять нечего. */
  oldest(): { key: string; lastUsed: number } | null;
  /** Вытеснить самую старую запись; вернуть освобождённые байты. */
  evictOldest(): number;
  /** Полностью очистить источник. */
  clear(): void;
}

const stores = new Map<string, MediaCacheStore>();

/** Зарегистрировать (или заменить по id) источник. Повторная регистрация идемпотентна. */
export function registerMediaStore(store: MediaCacheStore): void {
  stores.set(store.id, store);
}

export interface MediaKindUsage {
  kind: MediaKind;
  label: string;
  bytes: number;
  count: number;
}

/** Использование по видам: сумма всех источников вида. */
export function getMediaKindUsage(): MediaKindUsage[] {
  const byKind = new Map<MediaKind, MediaKindUsage>();
  for (const kind of Object.keys(MEDIA_KIND_LABELS) as MediaKind[]) {
    byKind.set(kind, { kind, label: MEDIA_KIND_LABELS[kind], bytes: 0, count: 0 });
  }
  for (const store of stores.values()) {
    const row = byKind.get(store.kind);
    if (!row) continue;
    try {
      row.bytes += Math.max(0, store.bytes());
      row.count += Math.max(0, store.count());
    } catch {
      /* сломанный источник не ломает статистику остальных */
    }
  }
  return [...byKind.values()];
}

export function getMediaTotalBytes(): number {
  let total = 0;
  for (const store of stores.values()) {
    try {
      total += Math.max(0, store.bytes());
    } catch {
      /* ignore */
    }
  }
  return total;
}

/**
 * Вытеснять глобально самые старые записи, пока сумма не влезет в `maxBytes`.
 * 0/нечисло — без ограничения (ничего не делаем). Источники без метаданных
 * (oldest() === null) пропускаются: у них нет порядка вытеснения.
 * Возвращает, сколько байтов вытеснено и что осталось.
 */
export function enforceMediaBudget(maxBytes: number): { total: number; evicted: number } {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : 0;
  let evicted = 0;
  if (!limit) return { total: getMediaTotalBytes(), evicted };
  // Предохранитель от источника, который «вытесняет», но не уменьшает байты.
  for (let guard = 0; guard < 5000; guard += 1) {
    if (getMediaTotalBytes() <= limit) break;
    let victim: MediaCacheStore | null = null;
    let victimAge = Infinity;
    for (const store of stores.values()) {
      let head: { key: string; lastUsed: number } | null = null;
      try {
        head = store.oldest();
      } catch {
        head = null;
      }
      if (!head) continue;
      if (head.lastUsed < victimAge) {
        victim = store;
        victimAge = head.lastUsed;
      }
    }
    if (!victim) break;
    try {
      evicted += Math.max(0, victim.evictOldest());
    } catch {
      break;
    }
  }
  return { total: getMediaTotalBytes(), evicted };
}

/** Очистить все виды медиа-кэша (кнопка «Очистить весь кэш медиа»). */
export function clearAllMediaStores(): void {
  for (const store of stores.values()) {
    try {
      store.clear();
    } catch {
      /* ignore */
    }
  }
}
