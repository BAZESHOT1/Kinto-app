/**
 * Кольцевой журнал сбоев: падения рендера (ErrorBoundary по зонам), непойманные
 * window-ошибки и нативные фатальные ошибки (ErrorUtils).
 *
 * Консоль сюда НЕ дублируется: `src/debug/appLog.ts` уже перехватывает
 * console.log/info/warn/error в свой буфер и персистит последние строки в kv.
 * Здесь — только то, что в appLog не попадает: componentDidCatch, window
 * `error`/`unhandledrejection` и ErrorUtils. Записи пишутся СИНХРОННО в syncKv:
 * фатальная нативная ошибка может убить процесс сразу после обработчика.
 *
 * В отчёт поддержки (`buildDiagnosticBundle`) берутся только булевы флаги
 * транспорта и scrub-очищенные строки: токены/ключи/секреты вырезаются.
 */
import { Platform } from 'react-native';
import { syncKv } from '../storage/kv';
import { formatLogLine, getAppLog } from '../debug/appLog';
import { APP_VERSION_LABEL } from '../version';
import { useStore } from '../state/useStore';
import { isPerfReduced, usePerfStore } from '../theme/perf';
import type { ErrorBoundaryZone } from '../components/ErrorBoundary';

export type CrashSource = 'boundary' | 'window' | 'unhandledrejection' | 'errorUtils' | 'manual';

export interface CrashEntry {
  ts: number;
  zone: string;
  source: CrashSource;
  message: string;
  /** Стек ошибки + componentStack, обрезанные под кап. */
  stack: string;
  version: string;
  platform: string;
}

export interface CrashRecordInput {
  source: CrashSource;
  zone?: ErrorBoundaryZone | string;
  error?: unknown;
  message?: string;
  stack?: string;
  componentStack?: string;
}

const KEY = 'sg:crashlog:v1';
const MAX_ENTRIES = 50;
const MAX_MESSAGE = 600;
const MAX_STACK = 3000;
/** Дедуп одного и того же события из соседних обработчиков (window + ErrorUtils). */
const DEDUP_MS = 1500;

let entries: CrashEntry[] = loadEntries();
let handlersInstalled = false;
let lastSig = '';
let lastAt = 0;
const listeners = new Set<() => void>();

function loadEntries(): CrashEntry[] {
  try {
    const raw = syncKv.getJSON<CrashEntry[]>(KEY);
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((e) => e && typeof e.ts === 'number' && typeof e.message === 'string')
      .slice(-MAX_ENTRIES);
  } catch {
    return [];
  }
}

function persist(): void {
  try {
    syncKv.setJSON(KEY, entries.slice(-MAX_ENTRIES));
  } catch {
    /* хранилище недоступно — журнал живёт только в памяти */
  }
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore */
    }
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function errorText(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) return { message: error.message || error.name || 'Error', stack: error.stack ?? '' };
  if (typeof error === 'string') return { message: error, stack: '' };
  try {
    return { message: JSON.stringify(error) ?? String(error), stack: '' };
  } catch {
    return { message: String(error), stack: '' };
  }
}

function platformLabel(): string {
  const version = Platform.Version != null ? String(Platform.Version) : '';
  return version ? `${Platform.OS} ${version}` : Platform.OS;
}

/** Записать сбой. Синхронный персист: переживает краш процесса сразу после вызова. */
export function recordCrash(input: CrashRecordInput): CrashEntry {
  const fromError = input.error !== undefined ? errorText(input.error) : null;
  const message = truncate(input.message ?? fromError?.message ?? 'Неизвестная ошибка', MAX_MESSAGE);
  const stack = truncate([input.stack ?? fromError?.stack ?? '', input.componentStack ?? ''].filter(Boolean).join('\n'), MAX_STACK);
  const sig = `${input.source}:${input.zone ?? 'global'}:${message}`;
  const now = Date.now();
  if (sig === lastSig && now - lastAt < DEDUP_MS) return entries[entries.length - 1];
  lastSig = sig;
  lastAt = now;
  const entry: CrashEntry = {
    ts: now,
    zone: input.zone ?? 'global',
    source: input.source,
    message,
    stack,
    version: APP_VERSION_LABEL,
    platform: platformLabel(),
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries = entries.slice(entries.length - MAX_ENTRIES);
  persist();
  notify();
  return entry;
}

export function getCrashLog(): CrashEntry[] {
  return [...entries];
}

export function clearCrashLog(): void {
  entries = [];
  lastSig = '';
  lastAt = 0;
  try {
    syncKv.delete(KEY);
  } catch {
    /* ignore */
  }
  notify();
}

export function subscribeCrashLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function formatCrashEntry(entry: CrashEntry): string {
  const d = new Date(entry.ts);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const time = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  return `${time} [${entry.zone}/${entry.source}] ${entry.message}`;
}

/* --------------------------------------------------------- глобальные хендлеры --- */

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;

/**
 * Подключает window error/unhandledrejection (web/RN-web) и ErrorUtils (native).
 * Идемпотентно. Предыдущий ErrorUtils-обработчик сохраняется и вызывается после
 * записи: поведение LogBox/фатального падения не меняется, а запись уже на диске.
 * Консоль не трогаем — её перехват уже стоит в appLog.
 */
export function installCrashLogHandlers(): void {
  if (handlersInstalled) return;
  handlersInstalled = true;

  const g = globalThis as unknown as {
    addEventListener?: (type: string, fn: (e: never) => void) => void;
    ErrorUtils?: { getGlobalHandler?: () => GlobalHandler | null; setGlobalHandler?: (h: GlobalHandler) => void };
  };

  if (typeof g.addEventListener === 'function') {
    try {
      g.addEventListener('error', ((e: { error?: unknown; message?: string; filename?: string; lineno?: number }) => {
        const fromErr = e.error !== undefined ? errorText(e.error) : null;
        recordCrash({
          source: 'window',
          message: fromErr?.message ?? e.message ?? 'window error',
          stack: fromErr?.stack ?? (e.filename ? `${e.filename}:${e.lineno ?? ''}` : ''),
        });
      }) as never);
    } catch {
      /* браузер без addEventListener — не критично */
    }
    try {
      g.addEventListener('unhandledrejection', ((e: { reason?: unknown }) => {
        const fromErr = errorText(e.reason);
        recordCrash({ source: 'unhandledrejection', message: fromErr.message, stack: fromErr.stack });
      }) as never);
    } catch {
      /* ignore */
    }
  }

  const eu = g.ErrorUtils;
  if (eu && typeof eu.setGlobalHandler === 'function' && typeof eu.getGlobalHandler === 'function') {
    const prev = eu.getGlobalHandler();
    eu.setGlobalHandler((error: unknown, isFatal?: boolean) => {
      const fromErr = errorText(error);
      recordCrash({ source: 'errorUtils', message: fromErr.message, stack: fromErr.stack });
      try {
        prev?.(error, isFatal);
      } catch {
        /* штатный обработчик не должен ронять наш */
      }
    });
  }
}

/* ------------------------------------------------------------- отчёт в поддержку --- */

/** Контекст для бандла; поля по умолчанию читаются из сторов в момент сборки. */
export interface DiagnosticContext {
  theme?: string;
  accent?: string;
  uiVariant?: string;
  qualityMode?: string;
  perfReduced?: boolean;
  locale?: string;
  transportOnline?: boolean;
  transportKnown?: boolean;
  meshIncomingActive?: boolean;
  transportDirectPeer?: boolean;
  transportGateway?: boolean;
  modulePresent?: boolean;
  hasSession?: boolean;
}

const MAX_BUNDLE_CHARS = 12_000;
const BUNDLE_LOG_LINES = 20;
const BUNDLE_CRASHES = 20;
const BUNDLE_CRASH_STACK = 500;
const BUNDLE_LOG_LINE = 300;

/**
 * Вырезает из диагностического текста секреты: JWT, ключи/токены в парах
 * `key=value`, Bearer-токены и длинные base64/hex-блоба (конверты, ключи).
 * Имена пользователей, chatId и обычный текст логов остаются — это не содержимое чатов.
 */
export function scrubDiagnosticText(text: string): string {
  return text
    .replace(/eyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+){2}/g, '[redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(accessToken|refreshToken|token|password|passwd|secret|api[_-]?key|authorization|cookie|pinCode|pin)\b(\s*[:=]\s*)\S+/gi, '$1$2[redacted]')
    .replace(/\b[A-Za-z0-9+/_=-]{64,}\b/g, '[redacted-long]');
}

function webUserAgent(): string {
  if (Platform.OS !== 'web' || typeof navigator === 'undefined') return '';
  return scrubDiagnosticText(navigator.userAgent ?? '').slice(0, 160);
}

/**
 * Текстовый бандл для отправки сообщением в чат поддержки: версия, платформа,
 * тема/perf-режим, булевы флаги транспорта (без токенов и содержимого чатов),
 * последние сбои и последние строки журнала. Размер ограничен сверху.
 */
export function buildDiagnosticBundle(ctx: DiagnosticContext = {}): string {
  const st = useStore.getState();
  const perf = usePerfStore.getState();

  const crashes = entries.slice(-BUNDLE_CRASHES);
  const logLines = getAppLog().slice(-BUNDLE_LOG_LINES);

  const lines: string[] = [
    'Отчёт о сбоях Kinto',
    `Дата: ${new Date().toISOString()}`,
    `Приложение: ${APP_VERSION_LABEL}`,
    `Платформа: ${platformLabel()}${webUserAgent() ? ` (${webUserAgent()})` : ''}`,
    `Тема: ${ctx.theme ?? st.themeName}; акцент: ${ctx.accent ?? st.accentName}; вариант: ${ctx.uiVariant ?? st.uiVariant}`,
    `Качество графики: ${ctx.qualityMode ?? perf.qualityMode} (reduced: ${ctx.perfReduced ?? isPerfReduced(perf)})`,
    `Локаль: ${ctx.locale ?? st.locale}`,
    'Транспорт: ' + [
      `online=${ctx.transportOnline ?? st.transportOnline}`,
      `known=${ctx.transportKnown ?? st.transportKnown}`,
      `meshIncoming=${ctx.meshIncomingActive ?? st.meshIncomingActive}`,
      `directPeer=${ctx.transportDirectPeer ?? st.transportDirectPeer}`,
      `gateway=${ctx.transportGateway ?? st.transportGateway}`,
      `module=${ctx.modulePresent ?? st.transportModule != null}`,
      `session=${ctx.hasSession ?? st.session != null}`,
    ].join(' '),
    '',
    `Сбои (${crashes.length} из ${entries.length}):`,
  ];

  if (crashes.length === 0) lines.push('(сбоев не зафиксировано)');
  crashes.forEach((c, i) => {
    lines.push(`${i + 1}. ${new Date(c.ts).toISOString()} [${c.zone}/${c.source}] ${scrubDiagnosticText(c.message)}`);
    if (c.stack) lines.push(truncate(scrubDiagnosticText(c.stack), BUNDLE_CRASH_STACK));
  });

  lines.push('', `Журнал (последние ${logLines.length}):`);
  if (logLines.length === 0) lines.push('(журнал пуст)');
  for (const e of logLines) lines.push(truncate(scrubDiagnosticText(formatLogLine(e)), BUNDLE_LOG_LINE));

  const bundle = lines.join('\n');
  return bundle.length > MAX_BUNDLE_CHARS ? `${bundle.slice(0, MAX_BUNDLE_CHARS)}\n…(обрезано)` : bundle;
}
