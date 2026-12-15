/**
 * Блокировка приложения (PIN + биометрия): конфигурация, хэш PIN, состояние «закрыто» и защита от перебора.
 *
 * ЧЕСТНО О ЗАЩИТЕ: это защита от случайного доступа к уже открытому приложению
 * (чужой человек взял разблокированный телефон / открытую вкладку). PIN хранится
 * только как SHA-256(salt + PIN) в локальном kv — сам kv (localStorage/MMKV)
 * читается любым, кто получил доступ к устройству или выгрузил хранилище, а PIN
 * из 4–6 цифр перебирается офлайн за секунды. Это НЕ шифрование данных и НЕ
 * защита от компрометации устройства: сообщения и ключи эта блокировка не
 * шифрует и не прячет. Биометрия — только жест ОС «этот человек рядом», она
 * тоже ничего не расшифровывает.
 */
import React from 'react';
import { Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import type * as LocalAuthentication from 'expo-local-authentication';

/*
 * Биометрия грузится лениво под try/catch: JS-обёртка expo-local-authentication
 * делает requireNativeModule на верхнем уровне, а файл импортируется из
 * AppShell (AppLockOverlay) — недоступный модуль не должен ронять старт.
 */
type LocalAuthModule = typeof import('expo-local-authentication');
let localAuthMod: LocalAuthModule | null | undefined;
function localAuth(): LocalAuthModule | null {
  if (localAuthMod !== undefined) return localAuthMod;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    localAuthMod = require('expo-local-authentication') as LocalAuthModule;
  } catch {
    localAuthMod = null;
  }
  return localAuthMod;
}
import { syncKv } from '../storage/kv';
import { randomBytes } from '../crypto/random';

export const APP_LOCK_KEY = 'sg:app-lock-v1';
const ATTEMPTS_KEY = 'sg:app-lock-attempts-v1';

/** Неудачных вводов PIN подряд до временной блокировки ввода. */
export const MAX_PIN_ATTEMPTS = 5;
/** Длительность блокировки ввода после серии неудач, мс. */
export const PIN_LOCKOUT_MS = 30_000;

export interface AppLockConfig {
  enabled: boolean;
  /** SHA-256 в hex от `${salt}:${pin}`; null, пока PIN не задан. */
  pinHash: string | null;
  /** Случайная соль (hex) на момент установки PIN. */
  salt: string | null;
  /** Длина заданного PIN (4–6) — по ней экран разблокировки знает, когда вводить полностью. */
  pinLen: number;
  /** Секунд в фоне до автоблокировки; 0 — сразу при сворачивании. */
  autoLockSec: number;
  /** Разрешать разблокировку биометрией (только если устройство это умеет). */
  biometric: boolean;
}

export const AUTO_LOCK_OPTIONS: readonly { sec: number; label: string }[] = [
  { sec: 0, label: 'Сразу при сворачивании' },
  { sec: 60, label: 'Через 1 минуту' },
  { sec: 300, label: 'Через 5 минут' },
];

const DEFAULT_CONFIG: AppLockConfig = {
  enabled: false,
  pinHash: null,
  salt: null,
  pinLen: 4,
  autoLockSec: 0,
  biometric: false,
};

/* ------------------------------------------------------------- конфиг --- */

function loadConfig(): AppLockConfig {
  try {
    const raw = syncKv.getJSON<Partial<AppLockConfig>>(APP_LOCK_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    return {
      enabled: raw.enabled === true && typeof raw.pinHash === 'string' && raw.pinHash.length > 0,
      pinHash: typeof raw.pinHash === 'string' && raw.pinHash ? raw.pinHash : null,
      salt: typeof raw.salt === 'string' && raw.salt ? raw.salt : null,
      pinLen: typeof raw.pinLen === 'number' && raw.pinLen >= 4 && raw.pinLen <= 6 ? Math.floor(raw.pinLen) : 4,
      autoLockSec:
        typeof raw.autoLockSec === 'number' && AUTO_LOCK_OPTIONS.some((o) => o.sec === raw.autoLockSec) ? raw.autoLockSec : 0,
      biometric: raw.biometric === true,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

let config: AppLockConfig = loadConfig();
const configListeners = new Set<() => void>();

export function getAppLockConfig(): AppLockConfig {
  return config;
}

export function saveAppLockConfig(patch: Partial<AppLockConfig>): AppLockConfig {
  config = { ...config, ...patch };
  try {
    syncKv.setJSON(APP_LOCK_KEY, config);
  } catch {
    /* хранилище недоступно — конфиг живёт в памяти до перезапуска */
  }
  configListeners.forEach((l) => l());
  return config;
}

/** Реактивный конфиг для настроек и оверлея блокировки. */
export function useAppLockConfig(): AppLockConfig {
  return React.useSyncExternalStore(
    (fn) => {
      configListeners.add(fn);
      return () => {
        configListeners.delete(fn);
      };
    },
    () => config,
    () => config,
  );
}

/* ------------------------------------------------------ попытки и таймаут --- */

interface PinAttempts {
  fails: number;
  /** epoch мс, до которого ввод PIN запрещён (0 — нет блокировки). */
  lockoutUntil: number;
}

function loadAttempts(): PinAttempts {
  try {
    const raw = syncKv.getJSON<PinAttempts>(ATTEMPTS_KEY);
    if (raw && typeof raw.fails === 'number') {
      return { fails: Math.max(0, Math.floor(raw.fails)), lockoutUntil: typeof raw.lockoutUntil === 'number' ? raw.lockoutUntil : 0 };
    }
  } catch {
    /* ниже — пустые счётчики */
  }
  return { fails: 0, lockoutUntil: 0 };
}

function saveAttempts(a: PinAttempts): void {
  try {
    syncKv.setJSON(ATTEMPTS_KEY, a);
  } catch {
    /* счётчики попыток в kv — лучшая защита, а не единственная */
  }
}

/** Остаток блокировки ввода PIN в секундах (0 — можно вводить). Истёкший таймаут сбрасывает счётчик. */
export function getPinLockoutRemainingSec(now: number = Date.now()): number {
  const a = loadAttempts();
  if (!a.lockoutUntil) return 0;
  if (a.lockoutUntil <= now) {
    saveAttempts({ fails: 0, lockoutUntil: 0 });
    return 0;
  }
  return Math.ceil((a.lockoutUntil - now) / 1000);
}

/** Фиксирует неверный PIN. На MAX_PIN_ATTEMPTS-й неудаче стартует 30-секундная блокировка ввода. */
export function registerFailedPinAttempt(): { lockout: boolean; remainingSec: number; fails: number } {
  const now = Date.now();
  const cur = loadAttempts();
  if (cur.lockoutUntil > now) return { lockout: true, remainingSec: Math.ceil((cur.lockoutUntil - now) / 1000), fails: cur.fails };
  const fails = cur.fails + 1;
  if (fails >= MAX_PIN_ATTEMPTS) {
    saveAttempts({ fails, lockoutUntil: now + PIN_LOCKOUT_MS });
    return { lockout: true, remainingSec: PIN_LOCKOUT_MS / 1000, fails };
  }
  saveAttempts({ fails, lockoutUntil: 0 });
  return { lockout: false, remainingSec: 0, fails };
}

export function resetPinAttempts(): void {
  saveAttempts({ fails: 0, lockoutUntil: 0 });
}

/* -------------------------------------------------------------- PIN --- */

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

async function hashPin(pin: string, salt: string): Promise<string> {
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `${salt}:${pin}`);
}

/** Установка/смена PIN: новая соль, SHA-256, блокировка включается. */
export async function setAppLockPin(pin: string): Promise<void> {
  const salt = bytesToHex(randomBytes(16));
  const pinHash = await hashPin(pin, salt);
  saveAppLockConfig({ enabled: true, pinHash, salt, pinLen: pin.length });
}

export async function verifyAppLockPin(pin: string): Promise<boolean> {
  const cfg = config;
  if (!cfg.enabled || !cfg.pinHash || !cfg.salt) return false;
  try {
    const candidate = await hashPin(pin, cfg.salt);
    // Обе строки — SHA-256 hex одинаковой длины; постоянное время здесь не спасает
    // от офлайн-перебора выгруженного kv (см. шапку файла), просто не светим ранний выход.
    let diff = candidate.length ^ cfg.pinHash.length;
    for (let i = 0; i < Math.min(candidate.length, cfg.pinHash.length); i += 1) diff |= candidate.charCodeAt(i) ^ cfg.pinHash.charCodeAt(i);
    return diff === 0;
  } catch {
    // expo-crypto на web требует secure context; без него проверка честно не проходит.
    return false;
  }
}

/** Отключение блокировки: только с верным текущим PIN. */
export async function disableAppLock(pin: string): Promise<boolean> {
  if (!(await verifyAppLockPin(pin))) return false;
  resetPinAttempts();
  saveAppLockConfig({ enabled: false, pinHash: null, salt: null, biometric: false });
  return true;
}

export function setAppLockBiometric(v: boolean): void {
  saveAppLockConfig({ biometric: v });
}

export function setAppLockAutoLockSec(sec: number): void {
  if (!AUTO_LOCK_OPTIONS.some((o) => o.sec === sec)) return;
  saveAppLockConfig({ autoLockSec: sec });
}

/* ----------------------------------------------------------- биометрия --- */

/** Доступна ли биометрия на этом устройстве: есть железо и что-то зарегистрировано. На web — никогда. */
export async function getBiometricAvailability(): Promise<{ available: boolean; types: LocalAuthentication.AuthenticationType[] }> {
  if (Platform.OS === 'web') return { available: false, types: [] };
  const auth = localAuth();
  if (!auth) return { available: false, types: [] };
  try {
    const [hardware, enrolled] = await Promise.all([auth.hasHardwareAsync(), auth.isEnrolledAsync()]);
    if (!hardware || !enrolled) return { available: false, types: [] };
    let types: LocalAuthentication.AuthenticationType[] = [];
    try {
      types = await auth.supportedAuthenticationTypesAsync();
    } catch {
      types = [];
    }
    return { available: true, types };
  } catch {
    return { available: false, types: [] };
  }
}

/**
 * Один запрос биометрии. Отмена пользователем — просто false (экран остаётся закрытым,
 * PIN остаётся доступен). Device-fallback отключён: системный PIN устройства мы не подменяем нашим.
 */
export async function authenticateWithBiometric(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  const auth = localAuth();
  if (!auth) return false;
  try {
    const res = await auth.authenticateAsync({
      promptMessage: 'Разблокируйте Kinto',
      cancelLabel: 'Отмена',
      fallbackLabel: 'Ввести PIN',
      disableDeviceFallback: true,
    });
    return res.success === true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------- состояние «закрыто» --- */

let locked = false;
const lockListeners = new Set<() => void>();

function emitLocked(): void {
  lockListeners.forEach((l) => l());
}

/** Закрыть приложение прямо сейчас (оверлей покажется). Без заданного PIN — no-op. */
export function lockAppNow(): void {
  if (!config.enabled || !config.pinHash) return;
  if (locked) return;
  locked = true;
  emitLocked();
}

/** Успешная разблокировка: оверлей прячется, счётчик неудач сброшен. */
export function unlockApp(): void {
  resetPinAttempts();
  if (!locked) return;
  locked = false;
  emitLocked();
}

export function isAppLocked(): boolean {
  return locked;
}

export function useAppLocked(): boolean {
  return React.useSyncExternalStore(
    (fn) => {
      lockListeners.add(fn);
      return () => {
        lockListeners.delete(fn);
      };
    },
    () => locked,
    () => locked,
  );
}
