/**
 * Lottie-анимация «идёт отправка» для слота статуса сообщения.
 *
 * JSON лежит в assets/lottie/send-loading.json и рисуется через
 * lottie-react-native (SendLoading.tsx): на native - нативно, на web - его
 * web-реализацией поверх @lottiefiles/dotlottie-react (уже стоит для стикеров).
 * Новых зависимостей нет.
 *
 * Слои называются осмысленно (ArcStroke, DotFill, TrackStroke): по этим
 * именам tintSendLoading подменяет цвета под тему, не трогая геометрию.
 */
import type { AnimationObject } from 'lottie-react-native';
import sendLoading from '../../../assets/lottie/send-loading.json';
import { cssToLottieColor } from './lottieColor';

export const SEND_LOADING = sendLoading;

type LottieNode = Record<string, unknown>;

/** Готовые варианты по паре цветов: в длинном чате десятки пузырей делят один объект. */
const tintCache = new Map<string, AnimationObject>();
const TINT_CACHE_MAX = 12;

/**
 * Копия анимации с цветами под текущую тему: дуга и трек получают цвет
 * статичных иконок статуса, искра - акцент. Геометрия и тайминги не меняются,
 * исходный JSON не мутируется (глубокая копия).
 */
export function tintSendLoading(colors: { arc: string; spark: string }): AnimationObject {
  const key = `${colors.arc}|${colors.spark}`;
  const hit = tintCache.get(key);
  if (hit) return hit;
  const root = JSON.parse(JSON.stringify(SEND_LOADING)) as LottieNode;
  const arc = cssToLottieColor(colors.arc);
  const spark = cssToLottieColor(colors.spark);
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as LottieNode;
    const c = obj.c as { k?: unknown } | undefined;
    if (c && typeof c === 'object') {
      if (obj.nm === 'ArcStroke' || obj.nm === 'TrackStroke') {
        if (arc) c.k = arc;
      } else if (obj.nm === 'DotFill') {
        if (spark) c.k = spark;
      }
    }
    Object.values(obj).forEach(walk);
  };
  walk(root);
  const animation = root as unknown as AnimationObject;
  if (tintCache.size >= TINT_CACHE_MAX) tintCache.delete(tintCache.keys().next().value as string);
  tintCache.set(key, animation);
  return animation;
}
