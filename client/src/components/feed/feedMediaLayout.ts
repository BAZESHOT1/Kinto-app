/**
 * Чистая математика витрины медиа в ленте: пропорции и раскладка коллажа.
 * Отдельный файл без react-native — чтобы правила можно было прогнать
 * node-смоуком, не поднимая UI.
 */

/** Telegram-подобные пределы одного фото: очень узкое и очень широкое обрезаем. */
export const MIN_MEDIA_ASPECT = 0.5;
export const MAX_MEDIA_ASPECT = 1.91;

/** Соотношение сторон одной плитки: ширина/высота, зажатое в [0.5, 1.91]. */
export function clampMediaAspect(ratio: number | null | undefined): number {
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) return 1;
  return Math.min(MAX_MEDIA_ASPECT, Math.max(MIN_MEDIA_ASPECT, ratio));
}

/**
 * Пропорция файла по известным размерам (width/height из payload Hub-превью).
 * null, если размеров нет или они битые: тогда витрина резервирует нейтральную
 * рамку и НЕ меняет её после загрузки картинки.
 *
 * Blurhash пропорций не несёт: data/blur.ts всегда кодирует 4×3 компоненты на
 * квадратном холсте, поэтому по строке blurhash ширину/высоту не восстановить.
 */
export function mediaAspect(width: number | null | undefined, height: number | null | undefined): number | null {
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return clampMediaAspect(width / height);
}

/** Раскладка витрины: одиночная, пара, тройка (большая + две) или сетка 2x2. */
export function feedMediaLayout(count: number): 'single' | 'pair' | 'trio' | 'grid' {
  if (count <= 1) return 'single';
  if (count === 2) return 'pair';
  if (count === 3) return 'trio';
  return 'grid';
}
