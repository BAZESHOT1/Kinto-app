/**
 * Режим качества графики (автобаланс) и его потребители.
 *
 * Отдельный zustand-store рядом с темой, а не поле в общем useStore:
 * тема/акцент живут в useStore + синхронизируются с Hub (PATCH /v1/me,
 * колонки theme_name/accent_name), а у качества серверной колонки нет —
 * поэтому оно персистится только локально (kv «sg:quality-mode», на web
 * синхронно в localStorage тем же ключом), как соседние appearance-pref'ы.
 * Серверный синк качества потребует миграции на Hub — follow-up.
 *
 * Режимы:
 *  - auto   («Автобаланс», по умолчанию) — FPS-монитор решает сам;
 *  - beauty («Красота») — всегда полный графический режим;
 *  - speed  («Скорость») — всегда облегчённый режим.
 *
 * Облегчённый режим (perfReduced) отключает размытие в централизованных
 * поверхностях (Glass, AppBlur) и даёт анимациям масштаб 0 через
 * useMotionScale()/scaledDuration(). Системный «уменьшить движение»
 * (AccessibilityInfo) дополнительно глушит анимации при любом режиме.
 */
import React from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';
import { create } from 'zustand';
import { useFrameCallback, type FrameInfo } from 'react-native-reanimated';
import { kv } from '../crypto/storage';
import { createGovernor, governorFrame, resetGovernor, type GovernorState } from './perfGovernor';

export type QualityMode = 'auto' | 'beauty' | 'speed';
export const QUALITY_MODES: readonly QualityMode[] = ['auto', 'beauty', 'speed'];

/** Ключ локального персиста — рядом с «sg:theme»/«sg:accent». */
export const QUALITY_MODE_KEY = 'sg:quality-mode';

interface PerfState {
  qualityMode: QualityMode;
  setQualityMode: (mode: QualityMode) => void;
  /** Результат FPS-монитора; значим только при qualityMode='auto'. */
  autoReduced: boolean;
  setAutoReduced: (v: boolean) => void;
  /** Системный reduced-motion; обновляется подпиской AccessibilityInfo. */
  osReduceMotion: boolean;
}

/** На web читаем синхронно (как тему в useStore) — первый кадр уже с нужным режимом. */
function readStoredQualityMode(): QualityMode {
  try {
    if (typeof localStorage !== 'undefined') {
      const v = localStorage.getItem(QUALITY_MODE_KEY);
      if (v === 'auto' || v === 'beauty' || v === 'speed') return v;
    }
  } catch {
    /* хранилище недоступно — дефолт auto */
  }
  return 'auto';
}

/** Пользователь успел выбрать режим до асинхронной гидратации native kv. */
let userPickedQuality = false;

export const usePerfStore = create<PerfState>((set) => ({
  qualityMode: readStoredQualityMode(),
  setQualityMode: (qualityMode) => {
    userPickedQuality = true;
    // Вне auto монитор не работает — устаревший autoReduced сбрасываем сразу,
    // чтобы возвращение в auto не применяло вчерашнее решение.
    set({ qualityMode, autoReduced: false });
    void kv.set(QUALITY_MODE_KEY, qualityMode).catch(() => undefined);
  },
  autoReduced: false,
  setAutoReduced: (autoReduced) => set({ autoReduced }),
  osReduceMotion: false,
}));

/* Native: localStorage нет, первый кадр — auto; stored-значение подхватываем
   из kv один раз при загрузке модуля (паттерн sg:module-notify в useStore). */
void kv
  .get(QUALITY_MODE_KEY)
  .then((v) => {
    if (userPickedQuality) return;
    if (v === 'auto' || v === 'beauty' || v === 'speed') usePerfStore.setState({ qualityMode: v });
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

/** Облегчённый режим прямо сейчас: «Скорость» всегда, «Автобаланс» — по FPS. */
export function isPerfReduced(s: Pick<PerfState, 'qualityMode' | 'autoReduced'>): boolean {
  return s.qualityMode === 'speed' || (s.qualityMode === 'auto' && s.autoReduced);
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

/* ---------------------------------------------------------- FPS-монитор --- */

function readForeground(): boolean {
  if (Platform.OS === 'web' && typeof document !== 'undefined' && document.hidden) return false;
  const state = AppState.currentState;
  return state == null || state === 'active';
}

/**
 * Лёгкий монитор FPS. Монтируется ОДИН раз в AppShell.
 * Активен только при qualityMode='auto' и foreground-приложении:
 * native — useFrameCallback (Reanimated v3), web — rAF-цикл.
 * Пороги и гистерезис — в perfGovernor.ts (PERF).
 */
export function usePerfMonitor(): void {
  const qualityMode = usePerfStore((s) => s.qualityMode);
  const governorRef = React.useRef<GovernorState | null>(null);
  if (!governorRef.current) governorRef.current = createGovernor();

  const feedRef = React.useRef((_deltaMs: number) => undefined as void);
  feedRef.current = (deltaMs: number) => {
    const governor = governorRef.current;
    if (!governor) return;
    const next = governorFrame(governor, deltaMs);
    if (next !== usePerfStore.getState().autoReduced) usePerfStore.getState().setAutoReduced(next);
  };

  // Стабильная ссылка: useFrameCallback перерегистрирует колбэк при смене
  // identity (см. исходник хука), а AppShell перерендерится часто.
  const stableNativeCb = React.useRef((info: FrameInfo) => {
    const delta = info.timeSincePreviousFrame;
    if (delta != null) feedRef.current(delta);
  }).current;
  const frameCallback = useFrameCallback(stableNativeCb, false);

  const [foreground, setForeground] = React.useState<boolean>(() => readForeground());
  React.useEffect(() => {
    const update = () => setForeground(readForeground());
    const sub = AppState.addEventListener('change', update);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', update);
    }
    update();
    return () => {
      sub.remove();
      if (Platform.OS === 'web' && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', update);
      }
    };
  }, []);

  const active = qualityMode === 'auto' && foreground;

  // Native: кадры даёт Reanimated только пока монитор активен.
  React.useEffect(() => {
    if (Platform.OS !== 'web') frameCallback.setActive(active);
    if (!active) {
      const governor = governorRef.current;
      if (governor) {
        governor.reduced = false;
        resetGovernor(governor);
      }
      if (usePerfStore.getState().autoReduced) usePerfStore.getState().setAutoReduced(false);
    }
  }, [active, frameCallback]);

  // Web: rAF замирает на скрытой вкладке сам, но foreground-гард выше всё
  // равно сбрасывает окно при возврате.
  React.useEffect(() => {
    if (Platform.OS !== 'web' || !active) return undefined;
    let raf = 0;
    let last: number | null = null;
    const loop = (t: number) => {
      if (last != null) feedRef.current(t - last);
      last = t;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active]);
}
