/**
 * Защита секретных (E2E) чатов на уровне клиента: захват экрана, размытие при
 * сворачивании, локальные системные уведомления и контроль смены ключей.
 *
 * ЧЕСТНАЯ МАТРИЦА ЗАЩИТЫ (проверено по нативному коду expo-screen-capture 7.0.1):
 * - Android: preventScreenCaptureAsync ставит FLAG_SECURE — скриншоты, запись
 *   экрана и миниатюра в переключателе приложений физически невозможны у
 *   открытого секретного чата. Детектор скриншотов там не нужен и не работает
 *   без READ_EXTERNAL_STORAGE (мы это разрешение ради детекта не запрашиваем).
 * - iOS: preventScreenCaptureAsync блокирует только ЗАПИСЬ экрана (чёрная
 *   плашка поверх при isCaptured). Скриншоты iOS запретить нельзя — поэтому
 *   работает addScreenshotListener (уведомление в ленту) + наше размытие при
 *   AppState != 'active' (миниатюра переключателя приложений; снимок iOS
 *   делает при resign-active, поэтому срабатывание защиты снимка — best
 *   effort, а не гарантия).
 * - Web: нативного API нет (prevent* бросает UnavailabilityError) — методы
 *   вызываем только вне web. Аналог: слушаем visibilitychange и показываем то
 *   же размытие, когда вкладка скрыта.
 *
 * Локальные уведомления («Сделан снимок экрана», «Ключ собеседника изменился»)
 * — синтетические ViewMessage kind='system' с localOnly=true: только syncKv и
 * оптимистичный слой экрана чата, на Hub НЕ отправляются и в дисковый кэш
 * сообщений не пишутся (экран чата фильтрует localOnly при сохранении).
 */
import React from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import type * as ScreenCapture from 'expo-screen-capture';

/*
 * expo-screen-capture грузится лениво под try/catch: его JS-обёртка делает
 * requireNativeModule на верхнем уровне, а файл импортируется из AppShell —
 * недоступный модуль не должен ронять старт приложения на всех экранах.
 */
type ScreenCaptureModule = typeof import('expo-screen-capture');
let screenCaptureMod: ScreenCaptureModule | null | undefined;
function screenCapture(): ScreenCaptureModule | null {
  if (screenCaptureMod !== undefined) return screenCaptureMod;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    screenCaptureMod = require('expo-screen-capture') as ScreenCaptureModule;
  } catch {
    screenCaptureMod = null;
  }
  return screenCaptureMod;
}
import { syncKv } from '../storage/kv';
import type { ViewMessage } from '../data/messaging';

/* ---------------------------------------------------- активный секретный чат --- */

let activeSecretChatId: string | null = null;
const secretChatListeners = new Set<() => void>();

/**
 * Экран чата сообщает, что открыт секретный (E2E) чат: AppShell по этому
 * признаку показывает размытие при сворачивании приложения. Деактивация с
 * чужим chatId игнорируется (переход секретный→секретный при смене параметра
 * маршрута: cleanup старого чата не должен гасить новый).
 */
export function setSecretChatActive(active: boolean, chatId?: string | null): void {
  const next = active
    ? (chatId ?? activeSecretChatId ?? '')
    : chatId && activeSecretChatId && chatId !== activeSecretChatId
      ? activeSecretChatId
      : null;
  if (next === activeSecretChatId) return;
  activeSecretChatId = next;
  secretChatListeners.forEach((l) => l());
}

export function isSecretChatActive(): boolean {
  return activeSecretChatId != null;
}

export function useSecretChatActive(): boolean {
  return React.useSyncExternalStore(
    (fn) => {
      secretChatListeners.add(fn);
      return () => {
        secretChatListeners.delete(fn);
      };
    },
    () => activeSecretChatId != null,
    () => activeSecretChatId != null,
  );
}

/* ------------------------------------------------ захват экрана (FLAG_SECURE) --- */

const CAPTURE_KEY = 'secret-chat';

/**
 * Пока активен секретный чат: Android — FLAG_SECURE, iOS — блок записи экрана
 * (см. матрицу в шапке файла), плюс детектор скриншотов → onScreenshot.
 * На web — no-op (методы библиотеки там бросают UnavailabilityError).
 */
export function useSecretCaptureGuard(active: boolean, onScreenshot: () => void): void {
  const callbackRef = React.useRef(onScreenshot);
  callbackRef.current = onScreenshot;
  React.useEffect(() => {
    if (!active || Platform.OS === 'web') return undefined;
    const capture = screenCapture();
    if (!capture) return undefined;
    let alive = true;
    void capture.preventScreenCaptureAsync(CAPTURE_KEY).catch(() => undefined);
    let subscription: ReturnType<typeof ScreenCapture.addScreenshotListener> | null = null;
    try {
      subscription = capture.addScreenshotListener(() => {
        if (alive) callbackRef.current();
      });
    } catch {
      subscription = null;
    }
    return () => {
      alive = false;
      subscription?.remove();
      void capture.allowScreenCaptureAsync(CAPTURE_KEY).catch(() => undefined);
    };
  }, [active]);
}

/* ------------------------------------------- размытие при сворачивании --- */

/** Не давать оверлею моргать при коротких inactive (шторка, Control Center). */
export const SECRET_BLUR_HIDE_DEBOUNCE_MS = 150;

/**
 * true, пока приложение не активно (или вкладка скрыта на web) И открыт
 * секретный чат. Показ — мгновенно при уходе в inactive/hidden, скрытие —
 * через 150 мс после возврата в active (против мерцания).
 */
export function useSecretPrivacyBlurVisible(): boolean {
  const secretActive = useSecretChatActive();
  const [hidden, setHidden] = React.useState(false);
  React.useEffect(() => {
    if (!secretActive) {
      setHidden(false);
      return undefined;
    }
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const clearHideTimer = () => {
      if (hideTimer) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
    };
    const show = () => {
      clearHideTimer();
      setHidden(true);
    };
    const scheduleHide = () => {
      clearHideTimer();
      hideTimer = setTimeout(() => setHidden(false), SECRET_BLUR_HIDE_DEBOUNCE_MS);
    };
    const onAppState = (next: AppStateStatus) => {
      if (next === 'active') scheduleHide();
      else show();
    };
    const sub = AppState.addEventListener('change', onAppState);
    let onVisibility: (() => void) | null = null;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      onVisibility = () => {
        if (document.hidden) show();
        else scheduleHide();
      };
      document.addEventListener('visibilitychange', onVisibility);
      if (document.hidden) setHidden(true);
    } else if (AppState.currentState != null && AppState.currentState !== 'active') {
      setHidden(true);
    }
    return () => {
      clearHideTimer();
      sub.remove();
      if (onVisibility && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [secretActive]);
  return secretActive && hidden;
}

/* ------------------------------------------- локальные системные уведомления --- */

export const SECRET_SCREENSHOT_TEXT = 'Сделан снимок экрана';
export const SECRET_KEY_CHANGED_TEXT =
  'Ключ собеседника изменился. Сообщения ниже могут не читаться на старом ключе';

export type SecretNoticeTag = 'screenshot' | 'key-change';

/** Синтетическое локальное сообщение: никогда не уходит на Hub и в кэш ленты. */
export type LocalSystemMessage = ViewMessage & {
  localOnly?: true;
  secretNotice?: SecretNoticeTag;
};

export function isLocalSecretNotice(message: ViewMessage): boolean {
  return (message as LocalSystemMessage).localOnly === true;
}

/**
 * Создаёт локальное системное сообщение для оптимистичного слоя экрана чата.
 * id с префиксом loc- — сортировка ленты ставит его после подтверждённых
 * сообщений по createdAt, а квитанции/разделители непрочитанных его пропускают.
 */
export function createLocalSystemMessage(
  text: string,
  tag: SecretNoticeTag,
  myUsername: string,
  at: Date = new Date(),
): LocalSystemMessage {
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return {
    id: `loc-secret-${tag}-${stamp}`,
    seq: 0,
    senderUsername: myUsername,
    mine: true,
    createdAt: at.toISOString(),
    kind: 'system',
    text,
    scheme: 'e2e',
    delivered: true,
    failed: false,
    pending: false,
    localOnly: true,
    secretNotice: tag,
  };
}

const NOTICES_PREFIX = 'sg:secret-notices:';
const MAX_STORED_NOTICES = 20;

function isValidStoredNotice(value: unknown): value is LocalSystemMessage {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<LocalSystemMessage>;
  return (
    typeof m.id === 'string' &&
    m.id.startsWith('loc-secret-') &&
    m.kind === 'system' &&
    typeof m.text === 'string' &&
    typeof m.createdAt === 'string' &&
    !Number.isNaN(Date.parse(m.createdAt))
  );
}

/** Ранее сохранённые локальные уведомления чата (переживают перезаход в чат). */
export function loadSecretNotices(chatId: string): LocalSystemMessage[] {
  const raw = syncKv.getJSON<unknown>(NOTICES_PREFIX + chatId);
  if (!Array.isArray(raw)) return [];
  return raw.filter(isValidStoredNotice).map((m) => ({ ...m, localOnly: true as const }));
}

/** Сохранить уведомление локально (дедуп по id, хвост обрезан до последних N). */
export function appendSecretNotice(chatId: string, message: LocalSystemMessage): void {
  const existing = loadSecretNotices(chatId).filter((m) => m.id !== message.id);
  const next = [...existing, message].slice(-MAX_STORED_NOTICES);
  syncKv.setJSON(NOTICES_PREFIX + chatId, next);
}

/* ------------------------------------------------- контроль смены ключей --- */

export interface SecretKeyRecord {
  /** Версия серверного ключа чата; для E2E ViewMessage её не несёт — всегда null. */
  keyVersion: number | null;
  /** Отпечаток публичных ключей собеседника (accountPub + identity_pub устройств). */
  fp: string | null;
  /** Отпечаток самого ключа чата (rawKey): ловит смену именно ключа шифрования. */
  keyFp: string | null;
  updatedAt: number;
}

export type SecretKeyCheck = 'first' | 'same' | 'changed';

const keyRecordStoreKey = (chatId: string) => `sg:secret-keys:${chatId}`;

/** Синхронный короткий хэш строки (cyrb53 ×2): только для детекта изменений. */
function hashString(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Отпечаток ключей собеседника по его публичному бандлу (GET /v1/users/:name/bundle):
 * accountPub аккаунта + отсортированный набор identity_pub устройств. Смена
 * accountPub ловит перерегистрацию аккаунта; набор устройств меняется и при
 * добавлении устройства (ложное «изменился ключ» в этом случае допустимо —
 * как в Telegram, где новый ключ устройства требует нового подтверждения).
 */
export function peerKeyFingerprint(
  accountPub: string | null | undefined,
  identityPubs: string[] = [],
): string {
  const pubs = [...new Set(identityPubs.map((p) => p.trim()).filter(Boolean))].sort();
  return hashString(`account:${(accountPub ?? '').trim()}|devices:${pubs.join('')}`);
}

/** Отпечаток ключа чата по байтам (null, пока ключ не загружен). */
export function chatKeyFingerprint(rawKey: Uint8Array | null): string | null {
  if (!rawKey || rawKey.length === 0) return null;
  let text = '';
  const CHUNK = 8192;
  for (let i = 0; i < rawKey.length; i += CHUNK) {
    text += String.fromCharCode(...rawKey.subarray(i, i + CHUNK));
  }
  return hashString(`chatkey:${rawKey.length}:${text}`);
}

/**
 * Сверяет текущие отпечатки с сохранёнными по чату и обновляет запись.
 * null в `next` — «нет данных» (офлайн/бандл не получен): смену не триггерит и
 * сохранённое значение не затирает. Первое наблюдение — тихая запись ('first').
 */
export function checkSecretKeyChange(
  chatId: string,
  next: { keyVersion?: number | null; fp?: string | null; keyFp?: string | null },
): SecretKeyCheck {
  const storeKey = keyRecordStoreKey(chatId);
  const stored = syncKv.getJSON<SecretKeyRecord>(storeKey);
  const now = Date.now();
  if (!stored) {
    syncKv.setJSON(storeKey, {
      keyVersion: next.keyVersion ?? null,
      fp: next.fp ?? null,
      keyFp: next.keyFp ?? null,
      updatedAt: now,
    } satisfies SecretKeyRecord);
    return 'first';
  }
  const differs = (a: unknown, b: unknown) => a != null && b != null && a !== b;
  const changed =
    differs(stored.fp, next.fp) ||
    differs(stored.keyFp, next.keyFp) ||
    differs(stored.keyVersion, next.keyVersion);
  syncKv.setJSON(storeKey, {
    keyVersion: next.keyVersion ?? stored.keyVersion ?? null,
    fp: next.fp ?? stored.fp ?? null,
    keyFp: next.keyFp ?? stored.keyFp ?? null,
    updatedAt: now,
  } satisfies SecretKeyRecord);
  return changed ? 'changed' : 'same';
}
