/**
 * Единая Lottie-анимация загрузки Kinto: пять точек собираются в круг.
 *
 * JSON лежит в assets/lottie/loading-kinto.json (Abstract Loading 14 из
 * LottieFiles, лицензия Lottie Simple License) и рисуется через
 * lottie-react-native: на native - нативно, на web - его web-реализацией
 * поверх @lottiefiles/dotlottie-react (уже стоит для стикеров). Новых
 * зависимостей нет.
 *
 * Исходник нарисован в двух цветах - оранжевом и тёмно-графитовом. Тёмная
 * точка на тёмной теме не видна, а на оранжевом сплэше не видна оранжевая,
 * поэтому tintLoadingKinto подменяет оба цвета под фон места, не трогая
 * геометрию и тайминги.
 */
import type { AnimationObject } from 'lottie-react-native';
import loadingKinto from '../../../assets/lottie/loading-kinto.json';
import { cssToLottieColor, type LottieColor } from './lottieColor';

export const LOADING_KINTO = loadingKinto as unknown as AnimationObject;

type LottieNode = Record<string, unknown>;

/** Цвета исходника: «горячая» точка и спокойная. */
const SOURCE_HOT: LottieColor = [1, 0.4431, 0, 1];
const SOURCE_CALM: LottieColor = [0.1255, 0.1529, 0.1725, 1];

function sameColor(value: unknown, ref: LottieColor): boolean {
  if (!Array.isArray(value) || value.length < 3) return false;
  return [0, 1, 2].every((i) => Math.abs(Number(value[i]) - ref[i]) < 0.002);
}

/** Готовые варианты по паре цветов: экраны с одинаковой темой делят один объект. */
const tintCache = new Map<string, AnimationObject>();
const TINT_CACHE_MAX = 12;

/**
 * Копия анимации с цветами под тему: горячие точки получают color (акцент),
 * спокойные - muted (вторичный текст или полупрозрачный onAccent на сплэше).
 * Исходный JSON не мутируется (глубокая копия), результаты кешируются.
 */
export function tintLoadingKinto(colors: { color: string; muted: string }): AnimationObject {
  const key = `${colors.color}|${colors.muted}`;
  const hit = tintCache.get(key);
  if (hit) return hit;

  const hot = cssToLottieColor(colors.color) ?? SOURCE_HOT;
  // Альфа приглушённого цвета сохраняется: на сплэше это полупрозрачный
  // onAccent, а не второй непрозрачный белый.
  const calm = cssToLottieColor(colors.muted, true) ?? SOURCE_CALM;
  const root = JSON.parse(JSON.stringify(LOADING_KINTO)) as LottieNode;

  const remap = (value: unknown): unknown => {
    if (sameColor(value, SOURCE_HOT)) return hot;
    if (sameColor(value, SOURCE_CALM)) return calm;
    return value;
  };

  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as LottieNode;
    const c = obj.c as { k?: unknown } | undefined;
    if (c && typeof c === 'object' && Array.isArray(c.k)) {
      // c.k: либо статичный цвет [r,g,b,a], либо массив кейфреймов { s: [...] }.
      c.k = c.k.map((entry) => {
        if (entry && typeof entry === 'object' && 's' in (entry as LottieNode)) {
          const frame = entry as LottieNode;
          return { ...frame, s: remap(frame.s) };
        }
        return remap(entry);
      });
    }
    Object.values(obj).forEach(walk);
  };
  walk(root);

  const animation = root as unknown as AnimationObject;
  if (tintCache.size >= TINT_CACHE_MAX) tintCache.delete(tintCache.keys().next().value as string);
  tintCache.set(key, animation);
  return animation;
}
