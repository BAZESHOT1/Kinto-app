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
 * Грубое определение языка текста для одного решения интерфейса: предлагать
 * ли перевод, когда сообщение может быть уже на языке приложения.
 *
 * Это не полноценный детектор, а дешёвая эвристика:
 * - письменность (алфавит) даёт семейство языка: кириллица, латиница, CJK,
 *   арабский, иврит, греческий, деванагари, тайский;
 * - короткие списки служебных слов разводят русский и украинский внутри
 *   кириллицы (буквы і/ї/є/ґ - тоже сильный маркер украинского);
 * - диакритика латиницы подсказывает немецкий, испанский, французский,
 *   португальский, польский и турецкий, иначе по умолчанию английский;
 * - смешанный текст (ни одна письменность не набрала 70% букв) решается
 *   теми же служебными словами ru/uk/en, а без уверенного лидера - null.
 *
 * null («не определить») - это честный ответ для цифр, эмодзи, ссылок,
 * @упоминаний и слишком коротких текстов. Вызывающий код трактует null как
 * «может быть другой язык» и ничего не прячет.
 */
export function detectTextLanguage(text: string): string | null {
  const clean = stripForLanguage(text);
  const counts = countScripts(clean);
  if (counts.total < MIN_LANGUAGE_LETTERS) return null;

  // CJK одной группой: кана/хангыль однозначны, чистые иероглифы - китайский.
  const cjk = counts.han + counts.kana + counts.hangul;
  if (cjk / counts.total >= DOMINANT_SCRIPT_SHARE) {
    if (counts.hangul > 0 && counts.hangul >= counts.kana) return 'ko';
    if (counts.kana > 0) return 'ja';
    return 'zh';
  }

  let top: ScriptName | null = null;
  let topCount = 0;
  for (const script of SCRIPT_KEYS) {
    if (counts[script] > topCount) {
      top = script;
      topCount = counts[script];
    }
  }
  if (!top || topCount / counts.total < DOMINANT_SCRIPT_SHARE) return mixedLanguage(clean);

  if (top === 'cyrillic') return cyrillicLanguage(clean);
  if (top === 'latin') return latinLanguage(clean);
  return SCRIPT_LANGUAGE[top] ?? null;
}

/**
 * Нужно ли предлагать перевод сообщения: кнопка прячется только когда язык
 * сообщения уверенно совпал с языком приложения (целевым языком перевода).
 * Неопределённый язык (null) переводить предлагаем - вдруг это другой язык.
 */
export function shouldOfferTranslation(text: string, appLanguage: string): boolean {
  const detected = detectTextLanguage(text);
  return detected === null || detected !== appLanguage;
}

type ScriptName =
  | 'latin'
  | 'cyrillic'
  | 'greek'
  | 'hebrew'
  | 'arabic'
  | 'devanagari'
  | 'han'
  | 'kana'
  | 'hangul'
  | 'thai';

const SCRIPT_KEYS: ScriptName[] = [
  'latin',
  'cyrillic',
  'greek',
  'hebrew',
  'arabic',
  'devanagari',
  'han',
  'kana',
  'hangul',
  'thai',
];

/** Язык для однозначных письменностей (спорные разбираются отдельно). */
const SCRIPT_LANGUAGE: Partial<Record<ScriptName, string>> = {
  greek: 'el',
  hebrew: 'he',
  arabic: 'ar',
  devanagari: 'hi',
  thai: 'th',
  han: 'zh',
  kana: 'ja',
  hangul: 'ko',
};

/** Минимум букв: «ok», «да», эмодзи и цифры язык не доказывают. */
const MIN_LANGUAGE_LETTERS = 3;
/** Доля букв одной письменности, ниже которой текст считается смешанным. */
const DOMINANT_SCRIPT_SHARE = 0.7;

/** Ссылки, почта и @упоминания - не текст сообщения для определения языка. */
const URL_RE = /(?:https?:\/\/|www\.)\S+/gi;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const MENTION_RE = /@[A-Za-z0-9_]+/g;

function stripForLanguage(text: string): string {
  return text.replace(URL_RE, ' ').replace(EMAIL_RE, ' ').replace(MENTION_RE, ' ');
}

/**
 * Письменность одного символа по диапазонам Unicode. Свой классификатор
 * вместо \p{Script=...}: Unicode property escapes есть не во всех движках,
 * на которых работает клиент (Hermes).
 */
function scriptOf(cp: number): ScriptName | null {
  if ((cp >= 0x0400 && cp <= 0x052f) || (cp >= 0x2de0 && cp <= 0x2dff) || (cp >= 0xa640 && cp <= 0xa69f)) {
    return 'cyrillic';
  }
  if (
    (cp >= 0x41 && cp <= 0x5a) ||
    (cp >= 0x61 && cp <= 0x7a) ||
    (cp >= 0x00c0 && cp <= 0x024f) ||
    (cp >= 0x1e00 && cp <= 0x1eff)
  ) {
    return 'latin';
  }
  if ((cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x1f00 && cp <= 0x1fff)) return 'greek';
  if (cp >= 0x0590 && cp <= 0x05ff) return 'hebrew';
  if ((cp >= 0x0600 && cp <= 0x06ff) || (cp >= 0x0750 && cp <= 0x077f) || (cp >= 0x08a0 && cp <= 0x08ff)) {
    return 'arabic';
  }
  if (cp >= 0x0900 && cp <= 0x097f) return 'devanagari';
  if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff)) return 'han';
  if ((cp >= 0x3040 && cp <= 0x309f) || (cp >= 0x30a0 && cp <= 0x30ff)) return 'kana';
  if ((cp >= 0xac00 && cp <= 0xd7af) || (cp >= 0x1100 && cp <= 0x11ff)) return 'hangul';
  if (cp >= 0x0e00 && cp <= 0x0e7f) return 'thai';
  return null;
}

function countScripts(text: string): Record<ScriptName, number> & { total: number } {
  const counts: Record<ScriptName, number> & { total: number } = {
    latin: 0,
    cyrillic: 0,
    greek: 0,
    hebrew: 0,
    arabic: 0,
    devanagari: 0,
    han: 0,
    kana: 0,
    hangul: 0,
    thai: 0,
    total: 0,
  };
  for (const ch of text) {
    const script = scriptOf(ch.codePointAt(0) ?? 0);
    if (!script) continue;
    counts[script] += 1;
    counts.total += 1;
  }
  return counts;
}

/** Слова из букв любого алфавита, в нижнем регистре (цифры и пунктуация - разделители). */
function tokenize(text: string): string[] {
  const words: string[] = [];
  let current = '';
  for (const ch of text) {
    if (scriptOf(ch.codePointAt(0) ?? 0)) {
      current += ch.toLowerCase();
    } else if (current) {
      words.push(current);
      current = '';
    }
  }
  if (current) words.push(current);
  return words;
}

function stopWordHits(words: string[], dictionary: Set<string>): number {
  let hits = 0;
  for (const word of words) if (dictionary.has(word)) hits += 1;
  return hits;
}

/** Буквы, которых нет в русском алфавите: украинский (и белорусский) маркер. */
const UK_LETTERS = 'іїєґ';

// Списки намеренно короткие и только с несовпадающими словами: общие для
// русского и украинского «не», «на», «в», «я» ничего не решают.
const UK_STOP_WORDS = new Set([
  'та', 'це', 'що', 'як', 'мене', 'є', 'буде', 'дуже', 'дякую', 'привіт',
  'будь', 'ласка', 'чому', 'він', 'вона', 'вони', 'але', 'або', 'вже', 'ще',
  'тільки', 'також', 'цей', 'ця', 'ці', 'тобі', 'і',
]);
const RU_STOP_WORDS = new Set([
  'что', 'как', 'это', 'ты', 'мы', 'он', 'быть', 'очень', 'привет', 'спасибо',
  'нет', 'почему', 'где', 'когда', 'всё', 'ещё', 'только', 'или', 'но', 'если',
  'этот', 'эта', 'эти', 'тебя', 'ему', 'и',
]);
const EN_STOP_WORDS = new Set([
  'the', 'and', 'is', 'are', 'you', 'we', 'they', 'this', 'that', 'with',
  'for', 'not', 'what', 'how', 'hello', 'thanks', 'please', 'have', 'from',
  'was', 'were',
]);

function cyrillicLanguage(text: string): string {
  const words = tokenize(text);
  let uk = 0;
  for (const ch of text.toLowerCase()) if (UK_LETTERS.includes(ch)) uk += 2;
  uk += stopWordHits(words, UK_STOP_WORDS);
  const ru = stopWordHits(words, RU_STOP_WORDS);
  // По умолчанию русский: кириллица без украинских маркеров чаще всего ru
  // (болгарский тоже сюда попадёт - это известное ограничение эвристики).
  return uk > ru ? 'uk' : 'ru';
}

/** Диакритика, которая почти однозначно выдаёт язык (латиница). */
const LATIN_ACCENT_LANGUAGE: Record<string, string> = {
  'ß': 'de', 'ä': 'de', 'ö': 'de', 'ü': 'de',
  'ñ': 'es', '¿': 'es', '¡': 'es',
  'œ': 'fr', 'ç': 'fr', 'à': 'fr', 'ê': 'fr', 'ë': 'fr', 'â': 'fr', 'ù': 'fr', 'û': 'fr', 'î': 'fr', 'ï': 'fr',
  'ã': 'pt', 'õ': 'pt',
  'ą': 'pl', 'ć': 'pl', 'ę': 'pl', 'ł': 'pl', 'ń': 'pl', 'ś': 'pl', 'ź': 'pl', 'ż': 'pl',
  'ğ': 'tr', 'ş': 'tr', 'ı': 'tr',
};

function latinLanguage(text: string): string {
  const scores = new Map<string, number>();
  for (const ch of text.toLowerCase()) {
    const lang = LATIN_ACCENT_LANGUAGE[ch];
    if (lang) scores.set(lang, (scores.get(lang) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestScore = 0;
  for (const [lang, score] of scores) {
    if (score > bestScore) {
      best = lang;
      bestScore = score;
    }
  }
  // Без диакритики латиница считается английской - это самое частое.
  return best ?? 'en';
}

/** Смешанный текст: служебные слова решают, если лидер один и набрал 2+ попадания. */
function mixedLanguage(text: string): string | null {
  const words = tokenize(text);
  const scores: [string, number][] = [
    ['ru', stopWordHits(words, RU_STOP_WORDS)],
    ['uk', stopWordHits(words, UK_STOP_WORDS)],
    ['en', stopWordHits(words, EN_STOP_WORDS)],
  ];
  const best = Math.max(...scores.map(([, hits]) => hits));
  if (best < 2) return null;
  const leaders = scores.filter(([, hits]) => hits === best);
  return leaders.length === 1 ? leaders[0]![0] : null;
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
