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

export const SEND_LOADING = sendLoading;

type LottieNode = Record<string, unknown>;

/**
 * CSS-цвет краски (hex/rgb/rgba) → цвет Lottie [r,g,b,1] в долях единицы.
 * Альфа исходника не переносится: прозрачностью слоя управляет сам Lottie,
 * а цвет иконки в интерфейсе и так задан её контекстом.
 */
function cssToLottieColor(input: string): [number, number, number, number] | null {
  const value = input.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const raw = hex[1];
    const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
    const n = parseInt(full, 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
  }
  const m = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (!m) return null;
  const parts = m[1].split(',').map((p) => Number(p.trim()));
  if (parts.length < 3 || parts.slice(0, 3).some((p) => !Number.isFinite(p))) return null;
  return [parts[0] / 255, parts[1] / 255, parts[2] / 255, 1].map((p) => Math.max(0, Math.min(1, p))) as [
    number,
    number,
    number,
    number,
  ];
}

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
