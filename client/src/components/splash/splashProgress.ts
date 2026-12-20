/**
 * Реальный прогресс запуска для экрана загрузки: взвешенные этапы,
 * которые честно отражают уже выполняющуюся стартовую работу RootLayout.
 * Никакого фейкового таймера: процент растёт только когда этап завершён
 * в коде запуска (см. точки markSplashStepDone в app/_layout.tsx).
 *
 * Этапы (порядок = порядок подсказки долгого старта; веса суммируются в 1.0):
 *  - theme      (0.15, ядро) — тема гидратирована из kv (useThemeHydrated);
 *  - session    (0.35, ядро) — сессия восстановлена и локальные кэши подняты
 *                 (тот же момент, где RootLayout ставит setReady(true));
 *  - me         (0.15) — профиль в сторе: из кэша сразу или догружен /me
 *                 в фоне; без сессии этап неприменим и помечается выполненным
 *                 в точке восстановления сессии. Сеть стартовый гейт не ждёт;
 *  - firstFrame (0.15, ядро) — первый кадр RootLayout смонтирован (mounted);
 *  - feed       (0.20) — предзагрузка первой страницы ленты
 *                 (prefetchFeedFirstPage в feedQuery): стартует в эффекте
 *                 восстановления сессии и ограничена 3 секундами (нет сети —
 *                 экран не ждёт дольше), отметка ставится по любому исходу;
 *                 без сессии этап неприменим и помечается сразу.
 *
 * Ядро (core) — минимум, без которого экран запуска не уходит: тема, сессия
 * и первый кадр. Именно их уже ждал прежний гейт (ready && themeReady &&
 * mounted); сетевые этапы (/me, feed) в ядро не входят, чтобы медленная сеть
 * не держала splash. Failsafe RootLayout (startupTimedOut, 4 с) в любом
 * случае принудительно отпускает экран — прогресс его не обходит.
 *
 * Хранилище внешнее и живёт весь запуск приложения: метки идемпотентны,
 * прогресс монотонный (никогда не убывает), сброс не нужен — splash
 * показывается один раз при старте.
 */
import React from 'react';

/** Идентификаторы этапов запуска. */
export type SplashStepId = 'theme' | 'session' | 'me' | 'firstFrame' | 'feed';

/** Описание одного этапа: вес в общем прогрессе, подпись, входит ли в ядро гейта. */
export interface SplashStep {
  id: SplashStepId;
  weight: number;
  label: string;
  core: boolean;
}

/** Этапы запуска в порядке подсказки долгого старта; веса в сумме дают 1.0. */
export const SPLASH_STEPS: readonly SplashStep[] = [
  { id: 'theme', weight: 0.15, label: 'Загружаем тему…', core: true },
  { id: 'session', weight: 0.35, label: 'Восстанавливаем сессию…', core: true },
  { id: 'me', weight: 0.15, label: 'Загружаем профиль…', core: false },
  { id: 'firstFrame', weight: 0.15, label: 'Готовим первый экран…', core: true },
  { id: 'feed', weight: 0.20, label: 'Загружаем ленту…', core: false },
];

interface SplashSnapshot {
  /** Суммарный вес завершённых этапов, 0..1, монотонно. */
  progress: number;
  /** Подпись первого незавершённого этапа (порядок SPLASH_STEPS) или null. */
  currentStepLabel: string | null;
  /** Все ядерные этапы завершены — стартовый гейт может отпускать splash. */
  coreDone: boolean;
}

const INITIAL_SNAPSHOT: SplashSnapshot = {
  progress: 0,
  currentStepLabel: SPLASH_STEPS[0].label,
  coreDone: false,
};

let snapshot: SplashSnapshot = INITIAL_SNAPSHOT;
const doneSteps = new Set<SplashStepId>();
const listeners = new Set<() => void>();

function computeSnapshot(): SplashSnapshot {
  let progress = 0;
  let coreDone = true;
  let currentStepLabel: string | null = null;
  for (const step of SPLASH_STEPS) {
    if (doneSteps.has(step.id)) {
      progress += step.weight;
    } else {
      if (currentStepLabel === null) currentStepLabel = step.label;
      if (step.core) coreDone = false;
    }
  }
  return { progress: Math.min(1, progress), currentStepLabel, coreDone };
}

/**
 * Пометить этап завершённым. Идемпотентно и монотонно: повторный вызов и
 * вызовы после ухода splash с экрана безопасны, прогресс не убывает.
 */
export function markSplashStepDone(id: SplashStepId): void {
  if (doneSteps.has(id)) return;
  doneSteps.add(id);
  snapshot = computeSnapshot();
  listeners.forEach((listener) => listener());
}

function subscribeSplash(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Реальный прогресс запуска 0..1 (сумма весов завершённых этапов). */
export function useSplashProgress(): number {
  return React.useSyncExternalStore(
    subscribeSplash,
    () => snapshot.progress,
    () => INITIAL_SNAPSHOT.progress,
  );
}

/** Подпись первого незавершённого этапа — для подсказки долгого старта. */
export function useSplashCurrentStep(): string | null {
  return React.useSyncExternalStore(
    subscribeSplash,
    () => snapshot.currentStepLabel,
    () => INITIAL_SNAPSHOT.currentStepLabel,
  );
}

/** Все ядерные этапы (тема, сессия, первый кадр) завершены. */
export function useSplashCoreDone(): boolean {
  return React.useSyncExternalStore(
    subscribeSplash,
    () => snapshot.coreDone,
    () => INITIAL_SNAPSHOT.coreDone,
  );
}
