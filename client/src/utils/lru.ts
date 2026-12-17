/**
 * Небольшой LRU-кэш на Map: порядок вставки Map = порядок использования.
 * `get`/`set` переставляют ключ в хвост, вытеснение удаляет голову.
 *
 * Лимиты независимы и опциональны:
 *  - `maxEntries` — число записей (аватары ~200, медиа чата ~40);
 *  - `maxBytes` + `sizeOf` — приблизительный суммарный размер значений
 *    (data-URI считаем по длине строки: base64 ≈ исходные байты + 1/3).
 *
 * Без таймеров и подписок: кэш ничего не держит, кроме самих значений,
 * а вытеснение — единственный побочный эффект. Модуль чистый (без RN),
 * поэтому логику можно прогонять в node.
 */

export interface LruCacheOptions<V, K = string> {
  /** Максимум записей; 0/undefined — без лимита по количеству. */
  maxEntries?: number;
  /** Максимум суммарного размера; 0/undefined — без лимита по байтам. */
  maxBytes?: number;
  /** Оценка размера значения; по умолчанию 1 (тогда maxBytes работает как maxEntries). */
  sizeOf?: (value: V, key: K) => number;
}

function normalizeLimit(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

export class LruCache<K, V> {
  private readonly map = new Map<K, V>();
  private totalBytes = 0;
  private maxEntries: number;
  private maxBytes: number;
  private sizeOf: (value: V, key: K) => number;

  constructor(options: LruCacheOptions<V, K> = {}) {
    this.maxEntries = normalizeLimit(options.maxEntries);
    this.maxBytes = normalizeLimit(options.maxBytes);
    this.sizeOf = options.sizeOf ?? (() => 1);
  }

  get size(): number {
    return this.map.size;
  }

  /** Суммарный приблизительный размер значений (по `sizeOf`). */
  get bytes(): number {
    return this.totalBytes;
  }

  get entryLimit(): number {
    return this.maxEntries;
  }

  get byteLimit(): number {
    return this.maxBytes;
  }

  has(key: K): boolean {
    return this.map.has(key);
  }

  /** Чтение с «касанием»: запись становится самой свежей. */
  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key) as V;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  /** Чтение без касания: для статистики/диагностики, не меняет порядок вытеснения. */
  peek(key: K): V | undefined {
    return this.map.get(key);
  }

  set(key: K, value: V): void {
    const size = Math.max(0, this.sizeOf(value, key));
    if (this.map.has(key)) {
      const prev = this.map.get(key) as V;
      this.totalBytes -= Math.max(0, this.sizeOf(prev, key));
      this.map.delete(key);
    }
    // Запись, которая одна не влезает в лимит, не кладём: иначе она вытеснила бы
    // весь кэш и тут же вытеснилась сама.
    if (this.maxBytes > 0 && size > this.maxBytes) {
      this.trim();
      return;
    }
    this.map.set(key, value);
    this.totalBytes += size;
    this.trim();
  }

  delete(key: K): boolean {
    if (!this.map.has(key)) return false;
    const value = this.map.get(key) as V;
    this.totalBytes -= Math.max(0, this.sizeOf(value, key));
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }

  /** Ключи от старейшего к свежему (порядок вытеснения). */
  keys(): IterableIterator<K> {
    return this.map.keys();
  }

  values(): IterableIterator<V> {
    return this.map.values();
  }

  entries(): IterableIterator<[K, V]> {
    return this.map.entries();
  }

  /** Применить новые лимиты (например, из настроек «Хранилища») и сразу подрезать. */
  configure(next: LruCacheOptions<V, K>): void {
    if (next.maxEntries !== undefined) this.maxEntries = normalizeLimit(next.maxEntries);
    if (next.maxBytes !== undefined) this.maxBytes = normalizeLimit(next.maxBytes);
    if (next.sizeOf) {
      this.sizeOf = next.sizeOf;
      this.totalBytes = 0;
      this.map.forEach((value, key) => {
        this.totalBytes += Math.max(0, this.sizeOf(value, key));
      });
    }
    this.trim();
  }

  /**
   * Под давлением памяти: оставить не больше `ratio` (0..1) текущего числа
   * записей и текущего суммарного размера, вытесняя самые старые. Лимиты
   * кэша не меняются — после давления он снова растёт до обычных.
   * Возвращает число вытесненных записей.
   */
  trimTo(ratio: number): number {
    const keep = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0.5));
    const maxEntries = Math.floor(this.map.size * keep);
    const maxBytes = Math.floor(this.totalBytes * keep);
    // Хотя бы одна запись остаётся: пустой кэш под давлением ничего не экономит,
    // а следующий рендер всё равно начнёт с самой свежей картинки.
    const entriesTarget = keep > 0 && this.map.size > 0 ? Math.max(1, maxEntries) : maxEntries;
    let removed = 0;
    while (
      this.map.size > entriesTarget ||
      (this.map.size > 1 && maxBytes > 0 && this.totalBytes > maxBytes)
    ) {
      const oldest = this.map.keys().next().value as K | undefined;
      if (oldest === undefined) break;
      this.delete(oldest);
      removed += 1;
    }
    return removed;
  }

  /** Подрезать до текущих лимитов (после внешнего изменения maxBytes и т.п.). */
  trim(): void {
    while (
      (this.maxEntries > 0 && this.map.size > this.maxEntries) ||
      (this.maxBytes > 0 && this.totalBytes > this.maxBytes)
    ) {
      const oldest = this.map.keys().next().value as K | undefined;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }
}

/**
 * Одна промис-задача на ключ: повторный вызов, пока задача в полёте,
 * возвращает тот же промис (дедупликация одновременных загрузок одного URI).
 * Запись снимается по завершении (успех или ошибка), не отменяя саму задачу.
 */
export async function dedupe<K, V>(
  inflight: Map<K, Promise<V>>,
  key: K,
  task: () => Promise<V>,
): Promise<V> {
  const pending = inflight.get(key);
  if (pending) return pending;
  const promise = task();
  inflight.set(key, promise);
  try {
    return await promise;
  } finally {
    // Только свою запись: пока ждали, по тому же ключу могла стартовать новая.
    if (inflight.get(key) === promise) inflight.delete(key);
  }
}
