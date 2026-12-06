/**
 * Стикеры и GIF: загрузка файлов на узлы, показ, текстовый протокол сообщения-стикера.
 *
 * Сообщение-стикер — обычное текстовое сообщение вида «⁣stk:<id>:<эмодзи>». Поэтому оно проходит через любой
 * транспорт (интернет, kMesh, e2e), а там, где стикер показать нельзя (уведомление, старый клиент, нет сети),
 * виден его эмодзи — та самая ассоциация, указанная автором пака.
 */
import { decryptFileBytes, encryptFileBytes, fromB64u, toB64, toB64u } from '../crypto/core';
import * as api from './api';
import type { StickerInfo } from './api';
import { downloadObject, uploadEnvelope } from './chatkit';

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

export function loadStickerBytes(objectId: string, key: string): Promise<Uint8Array> {
  let p = files.get(objectId);
  if (!p) {
    p = (async () => {
      const enc = await downloadObject(objectId);
      if (!enc || !enc.length) throw new Error('sticker_unavailable');
      return decryptFileBytes(fromB64u(key), enc);
    })();
    p.catch(() => files.delete(objectId));
    files.set(objectId, p);
  }
  return p;
}

const mimeOf = (f: StickerInfo['format']): string => (f === 'webp' ? 'image/webp' : f === 'dotlottie' ? 'application/zip' : 'application/json');
export async function loadStickerDataUri(s: Pick<StickerInfo, 'objectId' | 'key' | 'format'>): Promise<string> {
  const bytes = await loadStickerBytes(s.objectId, s.key);
  return `data:${mimeOf(s.format)};base64,${toB64(bytes)}`;
}

const meta = new Map<string, Promise<StickerInfo>>();
/** Данные стикера по id (для показа входящего сообщения). */
export function loadStickerInfo(id: string): Promise<StickerInfo> {
  let p = meta.get(id);
  if (!p) {
    p = api.api.stickerGet(id);
    p.catch(() => meta.delete(id));
    meta.set(id, p);
  }
  return p;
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
