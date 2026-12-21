/**
 * Перевод сообщений на клиенте.
 *
 * Здесь живут: список языков перевода, настройки (автоперевод входящих и
 * целевой язык), кэш переводов «id сообщения + язык» и дедупликация запросов.
 * Сам перевод выполняет Hub (POST /v1/translate): клиент отправляет только
 * текст сообщения, поэтому в секретных (E2E) чатах перевод не предлагается.
 *
 * Настройки хранятся локально в kv: это настройка устройства, а не аккаунта
 * (перевод может быть недоступен на одном сервере и доступен на другом).
 */
import React from 'react';
import { ApiError, api } from './api';
import { detectLanguage, sameLanguage } from './languageDetect';
import { parseInlineStickers } from './inlineStickers';
import { kv } from '../crypto/storage';

export interface TranslateLanguage {
  code: string;
  /** Название по-русски (как в интерфейсе). */
  label: string;
  /** Самоназвание языка. */
  native: string;
  flag: string;
}

/**
 * Общие языки. Реальная доступность зависит от провайдера на сервере:
 * LibreTranslate - от установленных моделей, DeepL - от своего списка.
 */
export const TRANSLATE_LANGUAGES: TranslateLanguage[] = [
  { code: 'ru', label: 'Русский', native: 'Русский', flag: '🇷🇺' },
  { code: 'en', label: 'Английский', native: 'English', flag: '🇬🇧' },
  { code: 'de', label: 'Немецкий', native: 'Deutsch', flag: '🇩🇪' },
  { code: 'es', label: 'Испанский', native: 'Español', flag: '🇪🇸' },
  { code: 'fr', label: 'Французский', native: 'Français', flag: '🇫🇷' },
  { code: 'it', label: 'Итальянский', native: 'Italiano', flag: '🇮🇹' },
  { code: 'pt', label: 'Португальский', native: 'Português', flag: '🇵🇹' },
  { code: 'zh', label: 'Китайский', native: '中文', flag: '🇨🇳' },
  { code: 'ja', label: 'Японский', native: '日本語', flag: '🇯🇵' },
  { code: 'ko', label: 'Корейский', native: '한국어', flag: '🇰🇷' },
  { code: 'tr', label: 'Турецкий', native: 'Türkçe', flag: '🇹🇷' },
  { code: 'uk', label: 'Украинский', native: 'Українська', flag: '🇺🇦' },
  { code: 'pl', label: 'Польский', native: 'Polski', flag: '🇵🇱' },
  { code: 'ar', label: 'Арабский', native: 'العربية', flag: '🇸🇦' },
  { code: 'hi', label: 'Хинди', native: 'हिन्दी', flag: '🇮🇳' },
];

const SUPPORTED = new Set(TRANSLATE_LANGUAGES.map((l) => l.code));

/** Совпадает с лимитом Hub (services/hub/src/routes/translate.ts). */
export const MAX_TRANSLATE_CHARS = 2000;

/** Название языка по коду (для подписей). */
export function translateLanguageLabel(code: string): string {
  return TRANSLATE_LANGUAGES.find((l) => l.code === code)?.label ?? code.toUpperCase();
}

/* ---------------------------------------------------------- язык сообщения */

/**
 * Язык сообщения для интерфейса перевода.
 *
 * null - «не определить»: цифры, эмодзи, ссылки, слишком короткий или
 * смешанный текст. Вызывающий код трактует null как «может быть другой язык».
 * Сам детектор (письменность + franc-min) живёт в ./languageDetect.
 */
export function detectTextLanguage(text: string): string | null {
  return detectLanguage(text).language;
}

/**
 * Нужно ли предлагать перевод сообщения: кнопка прячется только когда язык
 * сообщения уверенно совпал с языком приложения (locale; сравниваем по
 * базовому коду, поэтому ru == ru-RU). Неопределённый язык (null) переводить
 * предлагаем - вдруг это другой язык.
 */
export function shouldOfferTranslation(text: string, appLanguage: string): boolean {
  const detected = detectTextLanguage(text);
  return detected === null || !sameLanguage(detected, appLanguage);
}

/* ------------------------------------------------------------------ настройки */

const PREFS_KEY = 'sg:translate-prefs';

export interface TranslatePrefs {
  /** Автоперевод входящих сообщений. */
  auto: boolean;
  /** Целевой язык (код из TRANSLATE_LANGUAGES). */
  target: string;
}

/** Язык системы, если он поддерживается, иначе русский (интерфейс русскоязычный). */
function systemLanguage(): string {
  try {
    const raw = Intl.DateTimeFormat().resolvedOptions().locale || 'ru';
    const base = raw.toLowerCase().split(/[-_]/)[0] ?? 'ru';
    if (SUPPORTED.has(base)) return base;
  } catch {
    /* Intl может быть недоступен на старых движках */
  }
  return 'ru';
}

// Автоперевод включён по умолчанию (пользователь может выключить в настройках):
// основная аудитория - люди, читающие чужие сообщения на неродном языке.
let prefs: TranslatePrefs = { auto: true, target: systemLanguage() };
const prefListeners = new Set<() => void>();
let prefsHydrated = false;
let prefsHydrating: Promise<void> | null = null;
/** Пользователь уже что-то переключил: поздняя гидратация не должна это перетереть. */
let prefsDirty = false;

function emitPrefs(): void {
  for (const listener of prefListeners) listener();
}

/** Ленивая загрузка сохранённых настроек (один раз на процесс). */
export function ensureTranslationPrefs(): void {
  if (prefsHydrated || prefsHydrating) return;
  prefsHydrating = kv
    .get(PREFS_KEY)
    .then((raw) => {
      if (!raw) return;
      try {
        const stored = JSON.parse(raw) as { auto?: unknown; target?: unknown };
        if (prefsDirty) return;
        prefs = {
          auto: stored.auto === true,
          target: typeof stored.target === 'string' && SUPPORTED.has(stored.target) ? stored.target : prefs.target,
        };
        emitPrefs();
      } catch {
        /* битые настройки игнорируем */
      }
    })
    .catch(() => undefined)
    .finally(() => {
      prefsHydrated = true;
      prefsHydrating = null;
    });
}

function savePrefs(): void {
  void kv.set(PREFS_KEY, JSON.stringify(prefs)).catch(() => undefined);
}

export function setAutoTranslate(auto: boolean): void {
  prefsDirty = true;
  prefs = { ...prefs, auto };
  emitPrefs();
  savePrefs();
}

export function setTranslateTarget(target: string): void {
  if (!SUPPORTED.has(target)) return;
  prefsDirty = true;
  prefs = { ...prefs, target };
  emitPrefs();
  savePrefs();
}

/** Подписка на настройки перевода (автоперевод, целевой язык). */
function subscribePrefs(cb: () => void): () => void {
  prefListeners.add(cb);
  return () => prefListeners.delete(cb);
}
const getPrefs = () => prefs;

export function useTranslationPrefs(): TranslatePrefs {
  React.useEffect(() => {
    ensureTranslationPrefs();
  }, []);
  return React.useSyncExternalStore(subscribePrefs, getPrefs, getPrefs);
}

/* ------------------------------------------------------------ подсказка -- */

const HINT_KEY = 'sg:translate-hint-at';
/** Подсказка про отключение автоперевода - не чаще раза в 30 дней. */
export const AUTO_TRANSLATE_HINT_EVERY_MS = 30 * 24 * 60 * 60 * 1000;

let hintClaimed = false;
let hintShownAt: number | null = null;
let hintLoading: Promise<void> | null = null;

/**
 * Можно ли показать разовую подсказку «автоперевод можно отключить».
 *
 * Вызывается из каждого переведённого пузыря, поэтому:
 * - в пределах запуска приложения подсказку забирает только первый вызов
 *   (hintClaimed), остальные сразу получают false;
 * - отметка времени хранится в kv и обновляется в момент показа, а не
 *   закрытия: даже если подсказку не закрыли, второй раз за месяц её нет;
 * - ошибки хранилища не показывают подсказку повторно - молчаливое «нет»
 *   безопаснее навязчивого «да».
 */
export async function claimAutoTranslateHint(): Promise<boolean> {
  if (hintClaimed) return false;
  hintClaimed = true;
  try {
    if (hintShownAt === null) {
      if (!hintLoading) {
        hintLoading = kv
          .get(HINT_KEY)
          .then((raw) => {
            const at = raw ? Number(raw) : 0;
            hintShownAt = Number.isFinite(at) ? at : 0;
          })
          .catch(() => {
            hintShownAt = 0;
          })
          .finally(() => {
            hintLoading = null;
          });
      }
      await hintLoading;
    }
    if (Date.now() - (hintShownAt ?? 0) < AUTO_TRANSLATE_HINT_EVERY_MS) return false;
    hintShownAt = Date.now();
    await kv.set(HINT_KEY, String(hintShownAt)).catch(() => undefined);
    return true;
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------------- кэш */

interface CacheHit {
  text: string;
  /** Исходный текст: после правки сообщения старый перевод не показываем. */
  source: string;
  at: number;
}

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 1000;
const cache = new Map<string, CacheHit>();
const inflight = new Map<string, Promise<string>>();

function cacheKey(messageId: string, to: string): string {
  return `${messageId}\u0000${to}`;
}

/** Перевод из кэша, если он ещё свеж и относится к текущему тексту сообщения. */
export function getCachedTranslation(messageId: string, to: string, source: string): string | null {
  const key = cacheKey(messageId, to);
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.source !== source || Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  // LRU: перечитывание переставляет запись в конец.
  cache.delete(key);
  cache.set(key, hit);
  return hit.text;
}

function cacheSet(messageId: string, to: string, source: string, text: string): void {
  const key = cacheKey(messageId, to);
  cache.delete(key);
  cache.set(key, { text, source, at: Date.now() });
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * Текст для провайдера без служебных токенов инлайн-стикеров: невидимые
 * символы токена не нужны переводчику, вместо них остаётся видимый эмодзи.
 */
function plainTranslatable(text: string): string {
  const segments = parseInlineStickers(text);
  if (segments.length === 1 && segments[0]!.type === 'text') return text;
  return segments.map((seg) => (seg.type === 'sticker' ? seg.emoji : seg.value)).join('');
}

/**
 * Перевод сообщения с кэшем и дедупликацией: два пузыря одного сообщения
 * (или автоперевод и ручное нажатие) не отправят два запроса.
 */
export async function translateMessage(messageId: string, text: string, to: string): Promise<string> {
  const cached = getCachedTranslation(messageId, to, text);
  if (cached) return cached;
  const key = cacheKey(messageId, to);
  const running = inflight.get(key);
  if (running) return running;

  const payload = plainTranslatable(text);
  // Только стикеры/пробелы - переводить нечего.
  if (!payload.trim()) return text;

  const job = api
    .translate({ text: payload, to })
    .then((res) => {
      // Провайдер понял, что язык уже целевой: показываем оригинал, но кэшируем,
      // чтобы не тратить квоту повторно.
      const out = res.detected && res.detected.toLowerCase() === to.toLowerCase() ? text : res.text;
      cacheSet(messageId, to, text, out);
      return out;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, job);
  return job;
}

/* ------------------------------------------------------------- состояние API */

export type TranslateFailure = 'unavailable' | 'limited' | 'error';

/** Человеческое состояние по ошибке Hub: 503 - провайдер не настроен, 429 - лимит. */
export function classifyTranslateError(error: unknown): TranslateFailure {
  if (error instanceof ApiError) {
    if (error.status === 503) return 'unavailable';
    if (error.status === 429) return 'limited';
  }
  return 'error';
}

export interface TranslateStatus {
  available: boolean;
  provider: string | null;
  maxChars: number;
}

let statusCache: { value: TranslateStatus; at: number } | null = null;

/** Доступен ли перевод на этом сервере (кэш 5 минут). */
export async function loadTranslateStatus(force = false): Promise<TranslateStatus> {
  if (!force && statusCache && Date.now() - statusCache.at < 5 * 60 * 1000) return statusCache.value;
  const value = await api.translateStatus();
  statusCache = { value, at: Date.now() };
  return value;
}
