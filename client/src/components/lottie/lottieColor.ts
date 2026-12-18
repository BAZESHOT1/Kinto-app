/**
 * Общий помощник для Lottie-анимаций: CSS-цвет из темы → краска Lottie.
 *
 * Один и тот же разбор нужен и статусу отправки (SendLoading), и индикатору
 * загрузки Kinto (LottieLoader): цвета в JSON заданы массивами [r,g,b,a] в
 * долях единицы, а тема отдаёт обычные hex/rgb/rgba-строки.
 */

/** Цвет Lottie: [r, g, b, a], каналы 0..1. */
export type LottieColor = [number, number, number, number];

/**
 * CSS-цвет краски (hex/rgb/rgba) → цвет Lottie [r,g,b,a] в долях единицы.
 * По умолчанию альфа исходника не переносится (a = 1): прозрачностью слоя
 * управляет сам Lottie, а цвет иконки в интерфейсе и так задан её контекстом.
 * keepAlpha нужен там, где прозрачность - часть замысла (приглушённые точки
 * индикатора загрузки на цветном фоне).
 */
export function cssToLottieColor(input: string, keepAlpha = false): LottieColor | null {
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
  const alpha = keepAlpha && parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1;
  return [parts[0] / 255, parts[1] / 255, parts[2] / 255, alpha].map((p) =>
    Math.max(0, Math.min(1, p)),
  ) as LottieColor;
}
