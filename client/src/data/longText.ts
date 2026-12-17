/**
 * Длинные сообщения по kMesh: тело забирается у Hub частями (потерянная часть запрашивается отдельно),
 * загруженное сохраняется на телефоне.
 */
import React from 'react';
import { inflateSync } from 'fflate';
import { fromB64, toB64, utf8Decode } from '../crypto/core';
import { kv } from '../crypto/storage';
import { decryptPayload, type MessagePayload } from './chatkit';

export interface LongRef {
  chatId: string;
  id: string;
  nonce: string;
}

export const LONG_PLACEHOLDER = 'Длинное сообщение: загружается по kMesh…';
type Body = Pick<MessagePayload, 'text' | 'file' | 'files'>;
type Stored = { fmt: 'json' | 'cipher'; data: string };

const keyOf = (ref: LongRef): string => `sg:long:${ref.id}:${ref.nonce}`;
/** Недокачанные части: переживают перезапуск приложения и продолжаются с места обрыва. */
const partKey = (key: string, i: number): string => `sg:longp:${key}:${i}`;
const metaKey = (key: string): string => `sg:longm:${key}`;
const listeners = new Set<(ref: LongRef, body: Body) => void>();
const loading = new Set<string>();
const parts = new Map<string, Uint8Array[]>();
const triedAt = new Map<string, number>();
/** Ключ чата, с которым начали докачку: кнопка «Повторить» не теряет его у секретных чатов. */
const keys = new Map<string, Uint8Array | null>();

/** Ход докачки тела сообщения: сколько частей получено, не оборвалась ли загрузка. */
export interface LongProgress {
  have: number;
  total: number;
  failed: boolean;
}
const progress = new Map<string, LongProgress>();
const progressListeners = new Set<() => void>();
function setProgress(id: string, value: LongProgress | null): void {
  if (value) progress.set(id, value);
  else progress.delete(id);
  progressListeners.forEach((l) => l());
}

/** Прогресс докачки по id сообщения (undefined — загрузка ещё не началась). */
export function useLongProgress(id: string | undefined): LongProgress | undefined {
  const read = () => (id ? progress.get(id) : undefined);
  return React.useSyncExternalStore(
    (fn) => {
      progressListeners.add(fn);
      return () => progressListeners.delete(fn);
    },
    read,
    read,
  );
}

/** Повторить докачку сразу, не дожидаясь минутной паузы после неудачи. */
export function retryLong(ref: LongRef, rawKey: Uint8Array | null = null): void {
  triedAt.delete(keyOf(ref));
  setProgress(ref.id, { have: progress.get(ref.id)?.have ?? 0, total: progress.get(ref.id)?.total ?? 0, failed: false });
  ensureLong(ref, rawKey ?? keys.get(keyOf(ref)) ?? null);
}

export function onLongMessage(listener: (ref: LongRef, body: Body) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function open(ref: LongRef, stored: Stored, rawKey: Uint8Array | null): Promise<Body | null> {
  try {
    const payload =
      stored.fmt === 'json'
        ? (JSON.parse(utf8Decode(inflateSync(fromB64(stored.data)))) as MessagePayload)
        : rawKey
          ? await decryptPayload(rawKey, stored.data, ref.nonce)
          : null;
    return payload ? { text: payload.text ?? '', file: payload.file, files: payload.files } : null;
  } catch {
    return null;
  }
}

/** Уже загруженное тело сообщения или null. */
export async function readLong(ref: LongRef, rawKey: Uint8Array | null): Promise<Body | null> {
  const raw = await kv.get(keyOf(ref)).catch(() => null);
  if (!raw) return null;
  try {
    return await open(ref, JSON.parse(raw) as Stored, rawKey);
  } catch {
    return null;
  }
}

/**
 * Начать или продолжить загрузку. Пока она идёт или после неудачи меньше минуты назад — ничего не делает.
 * Ключ нужен только для секретных чатов: текст остальных Hub передаёт внутри сеансового шифрования.
 *
 * Части сохраняются в kv по мере прихода: обрыв сети, уход в фон или убийство приложения
 * не начинают длинное голосовое с нуля — при следующем открытии докачиваются недостающие.
 */
export function ensureLong(ref: LongRef, rawKey: Uint8Array | null): void {
  const key = keyOf(ref);
  keys.set(key, rawKey);
  if (loading.has(key) || Date.now() - (triedAt.get(key) ?? 0) < 60_000) return;
  loading.add(key);
  void (async () => {
    try {
      let body = await readLong(ref, rawKey);
      if (body) {
        // Целое тело уже на телефоне: подчистить хвосты недокачанных частей от прерванного раза.
        try {
          const raw = await kv.get(metaKey(key));
          const total = raw ? Number((JSON.parse(raw) as { total?: unknown }).total) : 0;
          for (let i = 0; i < (Number.isFinite(total) ? total : 0); i += 1) void kv.remove(partKey(key, i)).catch(() => undefined);
        } catch {
          /* мета кривая — не мешает */
        }
        void kv.remove(metaKey(key)).catch(() => undefined);
      }
      if (!body) {
        const { meshHttpFetch } = await import('../modules/meshHttp');
        // Восстановить недокачанное: метаданные (total/fmt) и сами части.
        let stored: { total: number; fmt: Stored['fmt'] } | null = null;
        try {
          const raw = await kv.get(metaKey(key));
          const parsed = raw ? (JSON.parse(raw) as { total?: unknown; fmt?: unknown }) : null;
          if (parsed && Number.isInteger(parsed.total) && ((parsed.total as number) > 0) && (parsed.fmt === 'json' || parsed.fmt === 'cipher')) {
            stored = { total: parsed.total as number, fmt: parsed.fmt };
          }
        } catch {
          stored = null;
        }
        const got: Uint8Array[] = parts.get(key) ?? [];
        parts.set(key, got);
        if (stored) {
          // Продолжаем только если сохранённые части идут подряд с нуля.
          for (let i = got.length; i < stored.total; i += 1) {
            const raw = await kv.get(partKey(key, i)).catch(() => null);
            if (!raw) break;
            got.push(fromB64(raw));
          }
        }
        let total = stored?.total ?? got.length + 1;
        let fmt: Stored['fmt'] = stored?.fmt ?? 'json';
        // Хотя бы один запрос нужен и после обрыва на последней части: из ответа берётся формат.
        if (got.length && got.length >= total) got.pop();
        while (got.length < total) {
          const path = `/v1/chats/${encodeURIComponent(ref.chatId)}/messages/${encodeURIComponent(ref.id)}/mesh-part?i=${got.length}`;
          let res: Awaited<ReturnType<typeof meshHttpFetch>> = null;
          // Пауза между попытками: три запроса подряд в занятый канал только жгли эфир.
          for (let attempt = 0; attempt < 3 && !res; attempt += 1) {
            if (attempt) await new Promise((r) => setTimeout(r, 1000 * attempt));
            res = await meshHttpFetch(path).catch(() => null);
          }
          const b =
            res && res.status === 200 ? (res.body as { total: number; fmt: Stored['fmt']; data: string }) : null;
          if (!b) {
            triedAt.set(key, Date.now());
            setProgress(ref.id, { have: got.length, total, failed: true });
            return;
          }
          if (stored && (b.total !== stored.total || b.fmt !== stored.fmt)) {
            // Сервер пересобрал тело иначе (правка/другая версия) — старые части не подходят.
            const oldTotal = stored.total;
            got.length = 0;
            stored = null;
            for (let j = 0; j < oldTotal; j += 1) void kv.remove(partKey(key, j)).catch(() => undefined);
            await kv.set(metaKey(key), JSON.stringify({ total: b.total, fmt: b.fmt })).catch(() => undefined);
            total = b.total;
            fmt = b.fmt;
            continue;
          }
          total = b.total;
          fmt = b.fmt;
          const part = fromB64(b.data);
          got.push(part);
          await kv.set(metaKey(key), JSON.stringify({ total, fmt })).catch(() => undefined);
          await kv.set(partKey(key, got.length - 1), b.data).catch(() => undefined);
          setProgress(ref.id, { have: got.length, total, failed: false });
          console.log('[kmesh]', 'long message part', `${got.length}/${total}`);
        }
        const whole = new Uint8Array(got.reduce((n, c) => n + c.length, 0));
        let off = 0;
        for (const c of got) {
          whole.set(c, off);
          off += c.length;
        }
        const assembled: Stored = { fmt, data: toB64(whole) };
        body = await open(ref, assembled, rawKey);
        if (!body) {
          triedAt.set(key, Date.now());
          setProgress(ref.id, { have: got.length, total, failed: true });
          return;
        }
        await kv.set(key, JSON.stringify(assembled)).catch(() => undefined);
        // Собранное тело сохранено целиком: части больше не нужны.
        for (let i = 0; i < total; i += 1) void kv.remove(partKey(key, i)).catch(() => undefined);
        void kv.remove(metaKey(key)).catch(() => undefined);
        parts.delete(key);
        keys.delete(key);
      }
      setProgress(ref.id, null);
      for (const listener of listeners) listener(ref, body);
    } finally {
      loading.delete(key);
    }
  })();
}
