/**
 * Общее для движков расшифровки голосовых: типы, ошибки, кэш результатов.
 *
 * Кэш теперь ПЕРСИСТЕНТНЫЙ: карта messageId→{text,lang,at} (~200 последних,
 * LRU) лежит в syncKv под ключом sg:transcripts-v1 и переживает перезапуск
 * приложения (раньше была только память модуля — эта шапка врала бы, если
 * бы её не поправили). В памяти держим ту же карту целиком (включая
 * необязательные chunks — они в kv НЕ пишутся: чанки с таймингами нужны
 * только для progressive reveal в текущей сессии, а раздувать
 * localStorage/MMKV таймингами не нужно; после перезапуска расшифровка
 * показывается полным текстом). Серверная расшифровка (server chats)
 * тоже пишется сюда при появлении на сообщении — приоритет отображения
 * решает MediaMessage: сервер → этот кэш → ничего.
 * Реальные движки: transcribe.web.ts (Whisper WASM локально в браузере) и
 * transcribe.ts (native: системный распознаватель в on-device режиме, если устройство умеет).
 */
import { voiceKey } from './voicePlayback';
import { syncKv } from '../../storage/kv';
import type { ViewMessage } from '../../data/messaging';

export interface TranscribeProgress {
  stage: 'download' | 'decode' | 'transcribe';
  /** 0…1, когда стадия измерима (загрузка модели). */
  pct?: number;
}

/** Один фрагмент расшифровки с таймингами (web Whisper return_timestamps). */
export interface TranscribeChunk {
  text: string;
  start: number;
  end: number;
}

export interface TranscribeResult {
  text: string;
  /** Аудио было длиннее лимита — показана только его часть. */
  truncated: boolean;
  /** Язык расшифровки, если известен/определён ('ru', 'en', …). */
  lang?: string;
  /** Фрагменты с таймингами, если движок их отдал (только web; в kv не персистятся). */
  chunks?: TranscribeChunk[];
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

/** Человекочитаемая подпись языка для UI («Русский» для ru); null — язык неизвестен. */
export function transcriptLangLabel(lang?: string | null): string | null {
  const l = (lang ?? '').trim().toLowerCase();
  if (!l) return null;
  if (l.startsWith('ru')) return 'Русский';
  if (l.startsWith('en')) return 'English';
  return l.slice(0, 16).toUpperCase();
}

/* ------------------------------------------------- персистентный кэш ----- */

const CACHE_LIMIT = 200;
/** Ключ kv-карты расшифровок: key → запись (чанки в kv не пишем, см. шапку). */
const KV_KEY = 'sg:transcripts-v1';

interface PersistedTranscript {
  text: string;
  lang?: string;
  at: number;
}

const cache = new Map<string, TranscribeResult>();
let persistedLoaded = false;

/** Однократно подмешать kv-карту в память (лениво, при первом чтении/записи). */
function loadPersisted(): void {
  if (persistedLoaded) return;
  persistedLoaded = true;
  try {
    const raw = syncKv.getJSON<Record<string, PersistedTranscript>>(KV_KEY);
    if (!raw || typeof raw !== 'object') return;
    for (const [k, v] of Object.entries(raw)) {
      if (!v || typeof v.text !== 'string' || !v.text) continue;
      cache.set(k, { text: v.text, lang: v.lang, truncated: false });
    }
    trimCache();
  } catch {
    /* хранилище недоступно — живём только памятью */
  }
}

function trimCache(): void {
  while (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Сбросить карту в kv (без chunks). Ошибки хранилища не должны ломать расшифровку. */
function persist(): void {
  try {
    const out: Record<string, PersistedTranscript> = {};
    cache.forEach((r, k) => {
      out[k] = { text: r.text.slice(0, 20_000), lang: r.lang, at: Date.now() };
    });
    syncKv.setJSON(KV_KEY, out);
  } catch {
    /* квота/недоступно — память остаётся источником на сессию */
  }
}

export function transcriptCacheKey(item: ViewMessage): string {
  return voiceKey(item);
}

export function getCachedTranscript(key: string): TranscribeResult | null {
  loadPersisted();
  const hit = cache.get(key);
  if (!hit) return null;
  // Обновляем порядок «недавности» для LRU-вытеснения.
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

export function cacheTranscript(key: string, result: TranscribeResult): void {
  loadPersisted();
  cache.delete(key);
  cache.set(key, result);
  trimCache();
  persist();
}

/** Положить серверную расшифровку (пришла в конверте/realtime) в тот же персистентный кэш. */
export function cacheServerTranscript(key: string, text: string, lang?: string | null): void {
  const clean = (text ?? '').trim();
  if (!clean) return;
  loadPersisted();
  const existing = cache.get(key);
  if (existing && existing.text === clean && existing.lang === (lang ?? undefined)) return;
  cache.delete(key);
  cache.set(key, { text: clean, lang: lang ?? undefined, truncated: false });
  trimCache();
  persist();
}

/* --------------------------------------------------------- общий интерфейс --- */

export type TranscribeProgressFn = (p: TranscribeProgress) => void;

export interface TranscriptionSupport {
  available: boolean;
  /** Человекочитаемая причина недоступности (для UI), если available=false. */
  reason?: string;
}

/**
 * Статус локальной модели расшифровки (для UI-предупреждений вроде
 * kMesh-предложения «скачайте модель заранее» — без загрузки пайплайна):
 *  - 'not-downloaded' — модели ещё нет в кэше браузера (web);
 *  - 'downloading' — модель сейчас грузится (web);
 *  - 'ready' — модель в кэше / системный распознаватель доступен (native);
 *  - 'unavailable' — движок/модель недоступны в этом окружении.
 */
export type TranscriptionModelStatus = 'not-downloaded' | 'downloading' | 'ready' | 'unavailable';
