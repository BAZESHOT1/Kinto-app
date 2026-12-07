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
const listeners = new Set<(ref: LongRef, body: Body) => void>();
const loading = new Set<string>();
const parts = new Map<string, Uint8Array[]>();
const triedAt = new Map<string, number>();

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
  ensureLong(ref, rawKey);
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
  return raw ? open(ref, JSON.parse(raw) as Stored, rawKey) : null;
}

/**
 * Начать или продолжить загрузку. Пока она идёт или после неудачи меньше минуты назад — ничего не делает.
 * Ключ нужен только для секретных чатов: текст остальных Hub передаёт внутри сеансового шифрования.
 */
export function ensureLong(ref: LongRef, rawKey: Uint8Array | null): void {
  const key = keyOf(ref);
  if (loading.has(key) || Date.now() - (triedAt.get(key) ?? 0) < 60_000) return;
  loading.add(key);
  void (async () => {
    try {
      let body = await readLong(ref, rawKey);
      if (!body) {
        const { meshHttpFetch } = await import('../modules/meshHttp');
        const got = parts.get(key) ?? [];
        parts.set(key, got);
        let total = got.length + 1;
        let fmt: Stored['fmt'] = 'json';
        // Хотя бы один запрос нужен и после обрыва на последней части: из ответа берётся формат.
        if (got.length) got.pop();
        while (got.length < total) {
          const path = `/v1/chats/${encodeURIComponent(ref.chatId)}/messages/${encodeURIComponent(ref.id)}/mesh-part?i=${got.length}`;
          let res: Awaited<ReturnType<typeof meshHttpFetch>> = null;
          for (let attempt = 0; attempt < 3 && !res; attempt += 1) res = await meshHttpFetch(path).catch(() => null);
          const b =
            res && res.status === 200 ? (res.body as { total: number; fmt: Stored['fmt']; data: string }) : null;
          if (!b) {
            triedAt.set(key, Date.now());
            setProgress(ref.id, { have: got.length, total, failed: true });
            return;
          }
          total = b.total;
          fmt = b.fmt;
          got.push(fromB64(b.data));
          setProgress(ref.id, { have: got.length, total, failed: false });
          console.log('[kmesh]', 'long message part', `${got.length}/${total}`);
        }
        const whole = new Uint8Array(got.reduce((n, c) => n + c.length, 0));
        let off = 0;
        for (const c of got) {
          whole.set(c, off);
          off += c.length;
        }
        const stored: Stored = { fmt, data: toB64(whole) };
        body = await open(ref, stored, rawKey);
        parts.delete(key);
        if (!body) {
          triedAt.set(key, Date.now());
          setProgress(ref.id, { have: got.length, total, failed: true });
          return;
        }
        await kv.set(key, JSON.stringify(stored)).catch(() => undefined);
      }
      setProgress(ref.id, null);
      for (const listener of listeners) listener(ref, body);
    } finally {
      loading.delete(key);
    }
  })();
}
