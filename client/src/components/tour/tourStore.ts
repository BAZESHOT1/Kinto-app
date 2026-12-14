/**
 * Мини-store тура: активность, текущий шаг, rect-ы якорей и запрос повтора
 * из настроек. Персист флага «видели» — syncKv (`sg:tour-seen-v1`),
 * отдельно от общего useStore, чтобы не трогать его схему.
 */
import { create } from 'zustand';
import { syncKv } from '../../storage/kv';
import { TOUR_SEEN_KEY, TOUR_STEPS, type TourAnchorKey, type TourRect } from './steps';

interface TourState {
  active: boolean;
  /** Индекс в TOUR_STEPS. */
  index: number;
  /** Id шагов, пропущенных в этом запуске из-за недоступного якоря. */
  skipped: string[];
  /** Из настроек запрошен повтор; провайдер ведёт на /chats и стартует тур. */
  pendingReplay: boolean;
  /** Монотонный номер запроса повтора — чтобы навигация не дублировалась. */
  replayNonce: number;
  rects: Partial<Record<TourAnchorKey, TourRect | null>>;
  setRect: (key: TourAnchorKey, rect: TourRect | null) => void;
  startTour: () => void;
  requestReplay: () => void;
  finishTour: () => void;
  next: () => void;
  markSkipped: (id: string) => void;
}

export function hasSeenTour(): boolean {
  try {
    return syncKv.getBool(TOUR_SEEN_KEY, false);
  } catch {
    return false;
  }
}

function markSeen(): void {
  try {
    syncKv.setBool(TOUR_SEEN_KEY, true);
  } catch {
    /* хранилище недоступно — тур просто повторится в следующий запуск */
  }
}

/** Следующий видимый шаг после `from` с учётом пропущенных; -1, если шагов не осталось. */
function nextIndex(from: number, skipped: string[]): number {
  let i = from + 1;
  while (i < TOUR_STEPS.length && skipped.includes(TOUR_STEPS[i].id)) i += 1;
  return i < TOUR_STEPS.length ? i : -1;
}

export const useTourStore = create<TourState>((set, get) => ({
  active: false,
  index: 0,
  skipped: [],
  pendingReplay: false,
  replayNonce: 0,
  rects: {},

  setRect: (key, rect) => {
    const prev = get().rects[key] ?? null;
    if (rect === prev) return;
    if (
      rect &&
      prev &&
      Math.abs(rect.x - prev.x) < 0.5 &&
      Math.abs(rect.y - prev.y) < 0.5 &&
      Math.abs(rect.width - prev.width) < 0.5 &&
      Math.abs(rect.height - prev.height) < 0.5
    ) {
      return;
    }
    set({ rects: { ...get().rects, [key]: rect } });
  },

  startTour: () => set({ active: true, index: 0, skipped: [], pendingReplay: false }),

  requestReplay: () =>
    set((s) => ({ pendingReplay: true, replayNonce: s.replayNonce + 1 })),

  finishTour: () => {
    markSeen();
    set({ active: false, index: 0, skipped: [], pendingReplay: false });
  },

  next: () => {
    const { index, skipped, active } = get();
    if (!active) return;
    const i = nextIndex(index, skipped);
    if (i < 0) get().finishTour();
    else set({ index: i });
  },

  markSkipped: (id) => {
    const { index, skipped, active } = get();
    if (!active || TOUR_STEPS[index]?.id !== id) return;
    const nextSkipped = skipped.includes(id) ? skipped : [...skipped, id];
    const i = nextIndex(index, nextSkipped);
    if (i < 0) {
      markSeen();
      set({ active: false, index: 0, skipped: [], pendingReplay: false });
    } else {
      set({ skipped: nextSkipped, index: i });
    }
  },
}));

/**
 * Повтор из настроек: сбрасываем флаг «видели» и просим провайдер сыграть
 * тур заново (при необходимости он сначала перейдёт на /chats, где якоря).
 */
export function replayTour(): void {
  try {
    syncKv.delete(TOUR_SEEN_KEY);
  } catch {
    /* ignore */
  }
  useTourStore.getState().requestReplay();
}
