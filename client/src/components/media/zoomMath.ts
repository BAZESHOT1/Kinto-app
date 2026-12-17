/**
 * Чистая математика зума просмотрщика (без React/RN): колесо мыши и пинч
 * считают одно и то же. Функции помечены worklet, чтобы их можно было звать
 * из жестов Reanimated на UI-потоке и обычным вызовом с JS (web wheel).
 */

export interface ZoomState {
  scale: number;
  tx: number;
  ty: number;
}

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 4;

/** Жёсткий предел шкалы. */
export function clampZoom(value: number, min = ZOOM_MIN, max = ZOOM_MAX): number {
  'worklet';
  return Math.min(max, Math.max(min, value));
}

/**
 * Резиновый предел: за границами масштаб идёт с сопротивлением, чтобы жест
 * чувствовался упругим, а не обрывался. Отпускание пружинит назад к clampZoom.
 */
export function rubberBandZoom(value: number, min = ZOOM_MIN, max = ZOOM_MAX, resistance = 0.3): number {
  'worklet';
  if (!Number.isFinite(value)) return min;
  if (value < min) return min - (min - value) * resistance;
  if (value > max) return max + (value - max) * resistance;
  return value;
}

/**
 * Зум вокруг точки экрана: точка под курсором/пальцами остаётся на месте.
 * centerX/centerY — центр страницы (масштаб в RN идёт от центра вида).
 */
export function zoomAroundPoint(
  state: ZoomState,
  nextScale: number,
  focalX: number,
  focalY: number,
  centerX: number,
  centerY: number,
): ZoomState {
  'worklet';
  const from = state.scale > 0 ? state.scale : 1;
  const k = nextScale / from;
  return {
    scale: nextScale,
    tx: focalX - centerX - (focalX - centerX - state.tx) * k,
    ty: focalY - centerY - (focalY - centerY - state.ty) * k,
  };
}

/** Не дать утащить кадр в чёрные поля: перевод ограничен размером контента при масштабе s. */
export function clampZoomTranslation(
  tx: number,
  ty: number,
  scale: number,
  contentWidth: number,
  contentHeight: number,
): { tx: number; ty: number } {
  'worklet';
  const maxX = Math.max(0, (contentWidth * (scale - 1)) / 2);
  const maxY = Math.max(0, (contentHeight * (scale - 1)) / 2);
  return {
    tx: Math.min(maxX, Math.max(-maxX, tx)),
    ty: Math.min(maxY, Math.max(-maxY, ty)),
  };
}
