/**
 * Стикеры и GIF: загрузка файлов на узлы, показ, текстовый протокол сообщения-стикера.
 *
 * Сообщение-стикер — обычное текстовое сообщение вида «⁣stk:<id>:<эмодзи>». Поэтому оно проходит через любой
 * транспорт (интернет, kMesh, e2e), а там, где стикер показать нельзя (уведомление, старый клиент, нет сети),
 * виден его эмодзи — та самая ассоциация, указанная автором пака.
 */
import React from 'react';
import { decryptFileBytes, encryptFileBytes, fromB64u, toB64, toB64u } from '../crypto/core';
import * as api from './api';
import type { StickerInfo } from './api';
import { downloadObject, uploadEnvelope } from './chatkit';
import { registerMediaStore } from '../components/chat/mediaBudget';

const PREFIX = '⁣stk:';

export function makeStickerText(s: Pick<StickerInfo, 'id' | 'emoji'>): string {
  return `${PREFIX}${s.id}:${s.emoji}`;
}

export function parseStickerText(text: string | undefined | null): { id: string; emoji: string } | null {
  if (!text || !text.startsWith(PREFIX)) return null;
  const rest = text.slice(PREFIX.length);
  const i = rest.indexOf(':');
  if (i !== 36) return null;
  return { id: rest.slice(0, 36), emoji: rest.slice(37) };
}

/** Текст для мест, где стикер не нарисовать: уведомление, предпросмотр в списке чатов. */
export function stickerFallback(text: string): string {
  const s = parseStickerText(text);
  return s ? `${s.emoji} Стикер` : text;
}

/** Шифруем файл и кладём на узлы; ключ хранится рядом с записью стикера. */
export async function uploadStickerFile(bytes: Uint8Array): Promise<{ objectId: string; key: string }> {
  const enc = encryptFileBytes(bytes);
  const up = await uploadEnvelope(enc.bytes);
  return { objectId: up.objectId, key: toB64u(enc.rawKey) };
}

const files = new Map<string, Promise<Uint8Array>>();
/** Уже загруженные и расшифрованные байты: позволяет показать стикер сразу, без скелетона. */
interface StickerBytesEntry {
  bytes: Uint8Array;
  /** Время последнего касания: порядок глобального вытеснения в mediaBudget. */
  lastUsed: number;
}
const filesDone = new Map<string, StickerBytesEntry>();
/** Потолок записей в памяти: байтовый бюджет общий, но мелкие стикеры не копим сотнями. */
const STICKER_MEMORY_MAX = 80;
/** Разобранный Lottie-JSON и готовые data-URI: повторный рендер не парсит JSON и не кодирует base64 заново. */
const jsonCache = new Map<string, object>();
const dataUriCache = new Map<string, string>();
const JSON_CACHE_MAX = 60;

function touchEntry(objectId: string, entry: StickerBytesEntry): StickerBytesEntry {
  filesDone.delete(objectId);
  filesDone.set(objectId, entry);
  entry.lastUsed = Date.now();
  return entry;
}

export function peekStickerBytes(objectId: string): Uint8Array | null {
  const hit = filesDone.get(objectId);
  return hit ? touchEntry(objectId, hit).bytes : null;
}

/** Разобранный Lottie-JSON стикера (хит = без JSON.parse на каждый рендер). */
export function getCachedStickerJson(objectId: string): object | null {
  const hit = jsonCache.get(objectId);
  if (!hit) return null;
  jsonCache.delete(objectId);
  jsonCache.set(objectId, hit);
  return hit;
}

export function cacheStickerJson(objectId: string, value: object): void {
  jsonCache.delete(objectId);
  jsonCache.set(objectId, value);
  while (jsonCache.size > JSON_CACHE_MAX) {
    const oldest = jsonCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    jsonCache.delete(oldest);
  }
}

/** Статистика in-memory кэша расшифрованных стикеров (экран «Хранилище»): сумма байтов готовых файлов. */
export interface StickerCacheStats {
  bytes: number;
  count: number;
}

export function getStickerCacheStats(): StickerCacheStats {
  let bytes = 0;
  filesDone.forEach((e) => {
    bytes += e.bytes.length;
  });
  return { bytes, count: filesDone.size };
}

/**
 * Сбросить in-memory кэш стикеров. Уже смонтированные StickerView держат своё состояние
 * (data-URI/JSON) и не ломаются; идущие загрузки по завершении снова положат байты в кэш.
 * Дисковые dotLottie-файлы native чистит экран «Хранилище» отдельно (префиксы stk-).
 */
export function clearStickerCache(): void {
  filesDone.clear();
  files.clear();
  jsonCache.clear();
  dataUriCache.clear();
}

export function loadStickerBytes(objectId: string, key: string): Promise<Uint8Array> {
  if (!objectId || !key) return Promise.reject(new Error('sticker_unavailable'));
  let p = files.get(objectId);
  if (!p) {
    p = (async () => {
      const enc = await downloadObject(objectId);
      if (!enc || !enc.length) throw new Error('sticker_unavailable');
      const out = decryptFileBytes(fromB64u(key), enc);
      filesDone.set(objectId, { bytes: out, lastUsed: Date.now() });
      while (filesDone.size > STICKER_MEMORY_MAX) {
        const oldest = filesDone.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        filesDone.delete(oldest);
        // Промис хранит те же байты: без удаления из files память не освобождается.
        files.delete(oldest);
      }
      return out;
    })();
    p.catch(() => files.delete(objectId));
    files.set(objectId, p);
  }
  return p;
}

/** Уже закодированный data-URI стикера/GIF из памяти (синхронно, без сети) или null. */
export function peekStickerDataUri(objectId: string): string | null {
  const hit = dataUriCache.get(objectId);
  if (!hit) return null;
  dataUriCache.delete(objectId);
  dataUriCache.set(objectId, hit);
  return hit;
}

const mimeOf = (f: StickerInfo['format']): string => (f === 'webp' ? 'image/webp' : f === 'dotlottie' ? 'application/zip' : 'application/json');
export async function loadStickerDataUri(s: Pick<StickerInfo, 'objectId' | 'key' | 'format'>): Promise<string> {
  const hit = dataUriCache.get(s.objectId);
  if (hit) {
    dataUriCache.delete(s.objectId);
    dataUriCache.set(s.objectId, hit);
    return hit;
  }
  const bytes = await loadStickerBytes(s.objectId, s.key);
  const uri = `data:${mimeOf(s.format)};base64,${toB64(bytes)}`;
  dataUriCache.set(s.objectId, uri);
  while (dataUriCache.size > JSON_CACHE_MAX) {
    const oldest = dataUriCache.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    dataUriCache.delete(oldest);
  }
  return uri;
}

registerMediaStore({
  id: 'sticker-memory',
  kind: 'sticker',
  bytes: () => {
    let sum = 0;
    filesDone.forEach((e) => {
      sum += e.bytes.length;
    });
    return sum;
  },
  count: () => filesDone.size,
  oldest: () => {
    const first = filesDone.entries().next();
    if (first.done) return null;
    const [key, entry] = first.value;
    return { key, lastUsed: entry.lastUsed };
  },
  evictOldest: () => {
    const first = filesDone.entries().next();
    if (first.done) return 0;
    const [key, entry] = first.value;
    filesDone.delete(key);
    files.delete(key);
    return entry.bytes.length;
  },
  clear: () => clearStickerCache(),
});

const META_TTL_MS = 60_000;
const meta = new Map<string, { p: Promise<StickerInfo>; at: number }>();
let metaEpoch = 0;
const metaListeners = new Set<() => void>();
/** Данные стикера по id (для показа входящего сообщения). Кэш живёт ~60 с и сбрасывается при блокировке/разблокировке. */
export function loadStickerInfo(id: string): Promise<StickerInfo> {
  const hit = meta.get(id);
  if (hit && Date.now() - hit.at < META_TTL_MS) return hit.p;
  const p = api.api.stickerGet(id);
  p.catch(() => { if (meta.get(id)?.p === p) meta.delete(id); });
  meta.set(id, { p, at: Date.now() });
  return p;
}
const gifBlockCache = new Map<string, { reason: string | null; at: number }>();
/**
 * Блокировка GIF по файлу (id объекта и/или ключ). Блокировка хранится на Hub и действует на файл целиком,
 * поэтому получатель пересланного/полученного GIF узнаёт о ней только запросом. Кэш ~60 с, сбрасывается invalidateStickerInfo.
 * Возвращает причину ('' если не указана) или null, если файл не заблокирован. Сбой сети = не заблокирован.
 */
export async function checkGifBlocked(file: { id?: string; key?: string } | null | undefined): Promise<string | null> {
  const id = file?.id ?? '';
  const key = file?.key ?? '';
  if (!id && !key) return null;
  const ck = `${id}|${key}`;
  const hit = gifBlockCache.get(ck);
  if (hit && Date.now() - hit.at < META_TTL_MS) return hit.reason;
  try {
    const r = await api.api.gifCheck({ ...(id ? { objectIds: [id] } : {}), ...(key ? { keys: [key] } : {}) });
    const reason = r.blocked[id] ?? r.blocked[key] ?? null;
    gifBlockCache.set(ck, { reason, at: Date.now() });
    return reason;
  } catch {
    return null;
  }
}
/** Хук: заблокирован ли GIF-файл сообщения (перепроверяется при смене поколения кэша). */
export function useGifBlocked(file: { id?: string; key?: string } | null | undefined, enabled: boolean): boolean {
  const [blocked, setBlocked] = React.useState(false);
  const epoch = useStickerEpoch();
  const id = file?.id;
  const key = file?.key;
  React.useEffect(() => {
    if (!enabled || (!id && !key)) {
      setBlocked(false);
      return undefined;
    }
    let alive = true;
    void checkGifBlocked({ id, key }).then((r) => alive && setBlocked(r !== null));
    return () => {
      alive = false;
    };
  }, [enabled, id, key, epoch]);
  return blocked;
}
/** Сбросить кэш данных стикеров и заставить уже показанные стикеры перечитаться. */
export function invalidateStickerInfo(): void {
  meta.clear();
  gifBlockCache.clear();
  metaEpoch++;
  metaListeners.forEach((l) => l());
}
/** Номер «поколения» кэша: меняется при invalidateStickerInfo — добавлять в зависимости эффектов загрузки. */
export function useStickerEpoch(): number {
  const [, force] = React.useState(0);
  React.useEffect(() => {
    const l = () => force((n) => n + 1);
    metaListeners.add(l);
    return () => { metaListeners.delete(l); };
  }, []);
  return metaEpoch;
}

export function stickerFormatOf(name: string, mime: string): StickerInfo['format'] | null {
  const n = name.toLowerCase();
  if (n.endsWith('.webp') || mime === 'image/webp') return 'webp';
  if (n.endsWith('.lottie')) return 'dotlottie';
  if (n.endsWith('.json') || mime === 'application/json') return 'lottie';
  return null;
}

/** Ссылка на пак (откроется окно добавления). */
export function stickerPackLink(slug: string): string {
  const base = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://kinto.app';
  return `${base}/sticker/${slug}`;
}

const EMOJI_SEQ = /\p{Extended_Pictographic}(?:️?(?:‍\p{Extended_Pictographic}️?)*)?/gu;
/** Сообщение из 1–3 эмодзи без другого текста: показывается крупно и без фона. */
export function isEmojiOnly(text: string | undefined | null): boolean {
  const t = (text ?? '').trim();
  if (!t || t.length > 40) return false;
  const found = t.match(EMOJI_SEQ);
  if (!found || found.length > 3) return false;
  return t.replace(EMOJI_SEQ, '').replace(/\s/g, '') === '';
}
