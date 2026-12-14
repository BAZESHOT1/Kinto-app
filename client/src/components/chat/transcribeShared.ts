/**
 * Общее для движков расшифровки голосовых: типы, ошибки, кэш результатов.
 *
 * Кэш — только в памяти модуля (без персиста в kv): расшифровки — производные
 * данные, после перезапуска приложения их можно получить повторной расшифровкой,
 * а раздувать хранилище текстами не нужно. Карта ограничена ~50 записями (LRU-вытеснение старой).
 * Реальные движки: transcribe.web.ts (Whisper WASM локально в браузере) и
 * transcribe.ts (native: системный распознаватель в on-device режиме, если устройство умеет).
 */
import { voiceKey } from './voicePlayback';
import type { ViewMessage } from '../../data/messaging';

export interface TranscribeProgress {
  stage: 'download' | 'decode' | 'transcribe';
  /** 0…1, когда стадия измерима (загрузка модели). */
  pct?: number;
}

export interface TranscribeResult {
  text: string;
  /** Аудио было длиннее лимита — показана только его часть. */
  truncated: boolean;
}

export type TranscribeErrorCode = 'unavailable' | 'model' | 'decode' | 'failed';

export class TranscribeError extends Error {
  readonly code: TranscribeErrorCode;
  constructor(code: TranscribeErrorCode, message: string) {
    super(message);
    this.name = 'TranscribeError';
    this.code = code;
  }
}

/** Точный текст для устройств/форматов, где локальная расшифровка недоступна. */
export const TRANSCRIBE_UNAVAILABLE_MSG =
  'Локальная расшифровка недоступна на этом устройстве — откройте в веб-версии Kinto';

/* --------------------------------------------------------------- кэш в памяти --- */

const CACHE_LIMIT = 50;
const cache = new Map<string, TranscribeResult>();

export function transcriptCacheKey(item: ViewMessage): string {
  return voiceKey(item);
}

export function getCachedTranscript(key: string): TranscribeResult | null {
  const hit = cache.get(key);
  if (!hit) return null;
  // Обновляем порядок «недавности» для LRU-вытеснения.
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

export function cacheTranscript(key: string, result: TranscribeResult): void {
  cache.delete(key);
  cache.set(key, result);
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/* --------------------------------------------------------- общий интерфейс --- */

export type TranscribeProgressFn = (p: TranscribeProgress) => void;

export interface TranscriptionSupport {
  available: boolean;
  /** Человекочитаемая причина недоступности (для UI), если available=false. */
  reason?: string;
}
