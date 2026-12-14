/**
 * Реестр якорей тура: узлы View по ключу + замер окна через measureInWindow.
 *
 * Rect-ы живут в tourStore (реактивно для оверлея); узлы — здесь, без
 * ре-рендеров. Ref/обработчики на ключ кэшируются, чтобы React не дёргал
 * ref колбэком null→node на каждый рендер списка чатов.
 *
 * Координаты — оконные (window), поэтому на ПК (≥900px) оверлей в корне
 * AppShell выравнивается по якорям левой панели без отдельной логики.
 */
import type { LayoutChangeEvent, View } from 'react-native';
import { useTourStore } from './tourStore';
import type { TourAnchorKey, TourRect } from './steps';

const nodes = new Map<TourAnchorKey, View | null>();
const refCallbacks = new Map<TourAnchorKey, (node: View | null) => void>();
const layoutHandlers = new Map<TourAnchorKey, (e: LayoutChangeEvent) => void>();

export const TOUR_ANCHOR_KEYS: TourAnchorKey[] = ['search', 'chips', 'saved'];

/** Замер узла в оконных координатах; при успехе rect уходит в store. */
export function measureAnchor(key: TourAnchorKey, onRect?: (rect: TourRect | null) => void): void {
  const node = nodes.get(key) ?? null;
  if (!node || typeof node.measureInWindow !== 'function') {
    onRect?.(null);
    return;
  }
  node.measureInWindow((x, y, w, h) => {
    // Узел мог смениться (переиспользование ячейки FlashList), пока шёл замер.
    let rect: TourRect | null = null;
    if (nodes.get(key) === node && w > 0 && h > 0) {
      rect = { x, y, width: w, height: h };
      useTourStore.getState().setRect(key, rect);
    }
    onRect?.(rect);
  });
}

/**
 * Регистрация узла якоря. Снятие (null) сбрасывает rect, чтобы оверлей
 * не показывал кольцо на уже удалённом элементе.
 */
export function registerAnchorNode(key: TourAnchorKey, node: View | null): void {
  const prev = nodes.get(key) ?? null;
  if (prev === node) {
    if (node) measureAnchor(key);
    return;
  }
  nodes.set(key, node);
  if (!node) {
    useTourStore.getState().setRect(key, null);
    return;
  }
  measureAnchor(key);
}

export function getAnchorNode(key: TourAnchorKey): View | null {
  return nodes.get(key) ?? null;
}

/** Перезамер всех якорей (поворот/смена размера окна). */
export function measureAllAnchors(): void {
  for (const key of TOUR_ANCHOR_KEYS) measureAnchor(key);
}

/** Стабильный ref-колбэк для якоря: `ref={tourAnchorRef('chips')}`. */
export function tourAnchorRef(key: TourAnchorKey): (node: View | null) => void {
  let fn = refCallbacks.get(key);
  if (!fn) {
    fn = (node: View | null) => registerAnchorNode(key, node);
    refCallbacks.set(key, fn);
  }
  return fn;
}

/** Стабильный onLayout для якоря: `onLayout={tourAnchorLayout('chips')}`. */
export function tourAnchorLayout(key: TourAnchorKey): (e: LayoutChangeEvent) => void {
  let fn = layoutHandlers.get(key);
  if (!fn) {
    fn = () => measureAnchor(key);
    layoutHandlers.set(key, fn);
  }
  return fn;
}
