/**
 * Режим качества графики и его потребители.
 *
 * Отдельный zustand-store рядом с темой, а не поле в общем useStore:
 * тема/акцент живут в useStore + синхронизируются с Hub (PATCH /v1/me,
 * колонки theme_name/accent_name), а у качества серверной колонки нет —
 * поэтому оно персистится только локально (kv «sg:quality-mode», на web
 * синхронно в localStorage тем же ключом), как соседние appearance-pref'ы.
 * Серверный синк качества потребует миграции на Hub — follow-up.
 *
 * Режимы ровно два:
 *  - beauty («Красота»)  — полный графический режим;
 *  - speed  («Скорость») — облегчённый: без размытия и тяжёлых анимаций.
 *
 * Автобаланса по FPS больше нет (governor и монитор удалены): дефолт один раз
 * выбирается по устройству (defaultQualityMode), а сохранённое старым клиентом
 * значение 'auto' мигрирует в этот дефолт при первом чтении.
 *
 * Облегчённый режим (perfReduced) отключает размытие в централизованных
 * поверхностях (Glass, AppBlur) и даёт анимациям масштаб 0 через
 * useMotionScale()/scaledDuration(). Системный «уменьшить движение»
 * (AccessibilityInfo) дополнительно глушит анимации при любом режиме —
 * это отдельная доступностная настройка, не режим качества.
 */
import { AccessibilityInfo, Platform } from 'react-native';
import { create } from 'zustand';
import { kv } from '../crypto/storage';

export type QualityMode = 'beauty' | 'speed';
export const QUALITY_MODES: readonly QualityMode[] = ['beauty', 'speed'];

/** Ключ локального персиста — рядом с «sg:theme»/«sg:accent». */
export const QUALITY_MODE_KEY = 'sg:quality-mode';

interface PerfState {
  qualityMode: QualityMode;
  setQualityMode: (mode: QualityMode) => void;
  /** Системный reduced-motion; обновляется подпиской AccessibilityInfo. */
  osReduceMotion: boolean;
}

/** Android 14 (API 34) — граница «современного» устройства. */
const ANDROID_14_API = 34;
/** iOS 16 — минимальная общая версия для iPhone 13+ (см. defaultQualityMode). */
const IOS_BEAUTY_MAJOR = 16;

/**
 * Дефолт качества по устройству:
 *  - Android: API 34+ (Android 14+) → beauty, старее → speed;
 *  - iOS: iPad или iOS 16+ → beauty, старее → speed;
 *  - web и прочее: beauty (композитинг размытия делает GPU браузера).
 *
 * expo-device в клиенте НЕ установлен (нет ни в package.json, ни в
 * node_modules), поэтому точной модели iPhone нет: Platform.constants на iOS
 * отдаёт только osVersion/interfaceIdiom/systemName. iPhone 13+ всегда
 * работают на iOS 16+, так что major-версия ОС — консервативный прокси;
 * точная модель («iPhone 13 и новее») потребовала бы новой зависимости
 * expo-device, а новые зависимости в этой задаче запрещены.
 */
export function defaultQualityMode(): QualityMode {
  if (Platform.OS === 'android') {
    return Number(Platform.Version) >= ANDROID_14_API ? 'beauty' : 'speed';
  }
  if (Platform.OS === 'ios') {
    const constants = Platform.constants as unknown as { interfaceIdiom?: string; osVersion?: string };
    // iPad — заведомо мощнее телефона, у всех актуальных моделей есть Metal.
    if (constants?.interfaceIdiom === 'pad') return 'beauty';
    const raw = String(constants?.osVersion ?? Platform.Version ?? '');
    const major = Number.parseInt(raw.split('.')[0] ?? '', 10);
    return Number.isFinite(major) && major >= IOS_BEAUTY_MAJOR ? 'beauty' : 'speed';
  }
  return 'beauty';
}

/**
 * На web читаем синхронно (как тему в useStore) — первый кадр уже с нужным
 * режимом. Старое 'auto' мигрирует в дефолт устройства и сразу перезаписывается,
 * чтобы решение не пересчитывалось на каждом запуске.
 */
function readStoredQualityMode(): QualityMode {
  try {
    if (typeof localStorage !== 'undefined') {
      const v = localStorage.getItem(QUALITY_MODE_KEY);
      if (v === 'beauty' || v === 'speed') return v;
      if (v === 'auto') {
        const migrated = defaultQualityMode();
        localStorage.setItem(QUALITY_MODE_KEY, migrated);
        return migrated;
      }
    }
  } catch {
    /* хранилище недоступно — дефолт устройства */
  }
  return defaultQualityMode();
}

/** Пользователь успел выбрать режим до асинхронной гидратации native kv. */
let userPickedQuality = false;

export const usePerfStore = create<PerfState>((set) => ({
  qualityMode: readStoredQualityMode(),
  setQualityMode: (qualityMode) => {
    userPickedQuality = true;
    set({ qualityMode });
    void kv.set(QUALITY_MODE_KEY, qualityMode).catch(() => undefined);
  },
  osReduceMotion: false,
}));

/* Native: localStorage нет, первый кадр — дефолт устройства; stored-значение
   подхватываем из kv один раз при загрузке модуля (паттерн sg:module-notify
   в useStore). 'auto' от старой версии мигрирует в дефолт и перезаписывается. */
void kv
  .get(QUALITY_MODE_KEY)
  .then((v) => {
    if (userPickedQuality) return;
    if (v === 'beauty' || v === 'speed') {
      usePerfStore.setState({ qualityMode: v });
      return;
    }
    if (v === 'auto') {
      const migrated = defaultQualityMode();
      usePerfStore.setState({ qualityMode: migrated });
      void kv.set(QUALITY_MODE_KEY, migrated).catch(() => undefined);
    }
  })
  .catch(() => undefined);

/* Системный reduced-motion: одна подписка на жизнь приложения. Тот же
   источник, что и у useReducedMotion (components), — здесь нужен объединённый
   флаг с perf-режимом для useMotionScale. */
void AccessibilityInfo.isReduceMotionEnabled?.()
  ?.then((v: boolean) => usePerfStore.setState({ osReduceMotion: v }))
  .catch(() => undefined);
try {
  AccessibilityInfo.addEventListener?.('reduceMotionChanged', (v: boolean) =>
    usePerfStore.setState({ osReduceMotion: v }),
  );
} catch {
  /* платформа без событий AccessibilityInfo */
}

/* ------------------------------------------------------------ производные --- */

/** Облегчённый режим: только «Скорость». Системный reduced-motion — отдельно (useEffectiveReduceMotion). */
export function isPerfReduced(s: Pick<PerfState, 'qualityMode'>): boolean {
  return s.qualityMode === 'speed';
}

/** Non-reactive чтение для мест вне компонентов (константы motion и т.п.). */
export function getPerfReduced(): boolean {
  return isPerfReduced(usePerfStore.getState());
}

export function useQualityMode(): QualityMode {
  return usePerfStore((s) => s.qualityMode);
}

/** Реактивный флаг облегчённого режима (без учёта OS reduced-motion). */
export function usePerfReduced(): boolean {
  return usePerfStore((s) => isPerfReduced(s));
}

export function useOsReduceMotion(): boolean {
  return usePerfStore((s) => s.osReduceMotion);
}

/** Эффективно сокращённые анимации: OS reduced-motion ИЛИ облегчённый режим. */
export function useEffectiveReduceMotion(): boolean {
  return usePerfStore((s) => s.osReduceMotion || isPerfReduced(s));
}

/**
 * Масштаб анимаций: 1 — полные, 0 — отключены. Отдельный хук от usePerfReduced,
 * потому что анимации уважают и системную настройку, а размытие — только режим.
 */
export function useMotionScale(): 0 | 1 {
  return usePerfStore((s) => (s.osReduceMotion || isPerfReduced(s) ? 0 : 1));
}

export function getMotionScale(): 0 | 1 {
  const s = usePerfStore.getState();
  return s.osReduceMotion || isPerfReduced(s) ? 0 : 1;
}

/** Длительность с учётом масштаба: при 0 — мгновенно (принятый в кодбейзе паттерн). */
export function scaledDuration(ms: number): number {
  return Math.round(ms * getMotionScale());
}
