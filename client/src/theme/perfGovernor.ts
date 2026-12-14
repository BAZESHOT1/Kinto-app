/**
 * Чистый (без React/RN) регулятор автобаланса качества: по потокам кадров
 * решает, включён ли облегчённый режим. Выделен отдельно, чтобы логику можно
 * было покрыть тестом без нативного окружения.
 *
 * Гистерезис против флаппинга:
 *  - снижение: средний FPS за скользящее окно ~2 с ниже 50 держится ≥1 с;
 *  - восстановление: FPS выше 58 держится ≥5 с уже в облегчённом режиме;
 *  - между 50 и 58 состояние не меняется (мёртвая зона), а после
 *    восстановления окно сбрасывается — следующее снижение не раньше
 *    ~2 с свежих кадров.
 */

export const PERF = {
  /** Длина скользящего окна среднего FPS, мс. */
  windowMs: 2000,
  /** Минимальный охват окна, с которого FPS вообще оценивается, мс. */
  minSpanMs: 1800,
  /** Ниже этого FPS (в среднем за окно) режим снижается. */
  dropFps: 50,
  /** Сколько держать FPS ниже dropFps, чтобы снизиться, мс. */
  dropHoldMs: 1000,
  /** Выше этого FPS режим восстанавливается. */
  restoreFps: 58,
  /** Сколько держать FPS выше restoreFps, чтобы восстановиться, мс. */
  restoreHoldMs: 5000,
  /** Один кадр длиннее этого считаем заморозкой и обрезаем дельту, мс. */
  maxDeltaMs: 250,
} as const;

export interface GovernorState {
  reduced: boolean;
  /** Виртуальное время: сумма дельт кадров (единый источник, без часов). */
  now: number;
  /** Метки кадров внутри скользящего окна. */
  stamps: number[];
  belowSince: number | null;
  aboveSince: number | null;
}

export function createGovernor(): GovernorState {
  return { reduced: false, stamps: [], now: 0, belowSince: null, aboveSince: null };
}

/** Сброс окна и счётчиков (пауза, уход в фон, смена режима). Текущий reduced сохраняем. */
export function resetGovernor(s: GovernorState): void {
  s.stamps.length = 0;
  s.belowSince = null;
  s.aboveSince = null;
}

/** Средний FPS по текущему окну; null, пока окно не набрало minSpanMs. */
export function windowFps(s: GovernorState): number | null {
  const n = s.stamps.length;
  if (n < 2) return null;
  const span = s.stamps[n - 1] - s.stamps[0];
  if (span < PERF.minSpanMs) return null;
  return ((n - 1) / span) * 1000;
}

/**
 * Подать один кадр с его межкадровой дельтой (мс). Возвращает актуальный
 * reduced после шага. Дельты ≤0 и не-числа игнорируются: первый кадр
 * useFrameCallback приходит с timeSincePreviousFrame=null.
 */
export function governorFrame(s: GovernorState, deltaMs: number): boolean {
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) return s.reduced;
  s.now += Math.min(deltaMs, PERF.maxDeltaMs);
  s.stamps.push(s.now);
  const cutoff = s.now - PERF.windowMs;
  let drop = 0;
  while (drop < s.stamps.length && s.stamps[drop] < cutoff) drop++;
  if (drop) s.stamps.splice(0, drop);

  const fps = windowFps(s);
  if (fps == null) return s.reduced;

  if (!s.reduced) {
    if (fps < PERF.dropFps) {
      if (s.belowSince == null) s.belowSince = s.now;
      if (s.now - s.belowSince >= PERF.dropHoldMs) {
        s.reduced = true;
        s.belowSince = null;
        s.aboveSince = null;
      }
    } else {
      s.belowSince = null;
    }
  } else if (fps > PERF.restoreFps) {
    if (s.aboveSince == null) s.aboveSince = s.now;
    if (s.now - s.aboveSince >= PERF.restoreHoldMs) {
      s.reduced = false;
      s.aboveSince = null;
      s.belowSince = null;
      // Свежее окно: иначе сразу после восстановления старое среднее тут же
      // снова уронит режим — это и была бы флаппинг-петля.
      s.stamps.length = 0;
    }
  } else {
    s.aboveSince = null;
  }
  return s.reduced;
}
