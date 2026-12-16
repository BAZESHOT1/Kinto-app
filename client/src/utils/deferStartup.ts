/**
 * Отложенный старт: необязательная работа выполняется после первого
 * интерактивного кадра, когда сессия и тема уже подняты.
 *
 * InteractionManager ждёт завершения текущих анимаций/переходов (сплэш,
 * редирект на список чатов). Если он занят бесконечно (зависшая анимация,
 * фон без кадров), срабатывает таймер-страховка. Задача выполняется не более
 * одного раза за планирование и никогда не бросает наружу: сбой отложенной
 * инициализации не должен ломать запуск приложения.
 */
import React from 'react';
import { InteractionManager } from 'react-native';

type CancelableInteraction = { cancel?: () => void } | null;

/**
 * Планирует task после первого интерактивного кадра.
 * @param fallbackMs страховка: выполнить задачу, даже если InteractionManager не отпустил.
 * @returns отмена планирования (если задача уже выполнилась — no-op).
 */
export function runAfterFirstFrame(task: () => void, fallbackMs = 1200): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let interaction: CancelableInteraction = null;
  let frameA: number | null = null;
  let frameB: number | null = null;

  const run = (): void => {
    if (cancelled) return;
    cancelled = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    try {
      task();
    } catch {
      /* отложенная работа не критична для запуска */
    }
  };

  const scheduleInteraction = (): void => {
    if (cancelled) return;
    try {
      interaction = InteractionManager.runAfterInteractions(run) as unknown as CancelableInteraction;
    } catch {
      /* InteractionManager недоступен — остаётся таймер */
    }
  };

  timer = setTimeout(run, fallbackMs);
  // Двойной rAF — после кадра с уже отрисованным первым экраном: иначе
  // отложенная работа могла бы выполниться раньше скрытия сплэша и задержать его.
  try {
    frameA = requestAnimationFrame(() => {
      frameA = null;
      frameB = requestAnimationFrame(() => {
        frameB = null;
        scheduleInteraction();
      });
    });
  } catch {
    scheduleInteraction();
  }

  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
    timer = null;
    if (frameA !== null) cancelAnimationFrame(frameA);
    if (frameB !== null) cancelAnimationFrame(frameB);
    frameA = null;
    frameB = null;
    interaction?.cancel?.();
    interaction = null;
  };
}

/**
 * Хук-обёртка над runAfterFirstFrame: выполняет task один раз после первого
 * кадра, когда enabled станет true.
 *
 * Повторный запуск эффекта (StrictMode) отменяет прошлое планирование раньше,
 * чем оно успеет выполниться, поэтому задача не выполнится дважды.
 * Deps намеренно только [enabled]: смена task не перепланирует работу.
 */
export function useAfterFirstFrame(enabled: boolean, task: () => void, fallbackMs?: number): void {
  const taskRef = React.useRef(task);
  taskRef.current = task;
  React.useEffect(() => {
    if (!enabled) return undefined;
    return runAfterFirstFrame(() => taskRef.current(), fallbackMs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
}
