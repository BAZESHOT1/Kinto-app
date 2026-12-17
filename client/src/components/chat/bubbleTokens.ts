/**
 * Единые токены пузырей диалога (Telegram-референс).
 *
 * Один набор для всех типов чатов: личные, группы и каналы больше не
 * различаются цветом. Свои сообщения — мягкий акцентный оттенок поверхности,
 * чужие и посты каналов — нейтральная поверхность. Пост канала читается как
 * обычное входящее сообщение, а не как отдельная «плашка».
 */
import type { Theme } from '../../theme/theme';

/** Большой радиус пузыря (свободные углы). */
export const BUBBLE_RADIUS = 16;
/** Малый радиус у «хвоста» группы подряд идущих сообщений. */
export const BUBBLE_RADIUS_JOINED = 6;
/** Радиус медиа внутри пузыря: 16 − паддинг 5 ≈ 12. */
export const BUBBLE_MEDIA_RADIUS = 12;
/** Горизонтальный паддинг текстового пузыря. */
export const BUBBLE_PAD_H = 12;

/**
 * Смешать два hex-цвета: t=0 → a, t=1 → b. Нужен, чтобы собрать оттенки
 * пузыря из токенов темы, не заводя новых цветовых констант. Не-hex
 * значения (rgba) не смешиваются — возвращается b.
 */
export function mixColor(a: string, b: string, t: number): string {
  const parse = (c: string) => {
    const m = /^#([0-9a-f]{6})$/i.exec(c);
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const ca = parse(a);
  const cb = parse(b);
  if (!ca || !cb) return b;
  const mixed = ca.map((v, i) => Math.round(v + (cb[i] - v) * t));
  return `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export interface BubblePalette {
  /** Заливка пузыря. */
  background: string;
  /** Заливка на время нажатия. */
  pressed: string;
  /** Рамка (в тёмной теме тонкая светлая, в светлой — line). */
  border: string;
  /** Основной текст. */
  text: string;
  /** Время, просмотры, вторичные подписи. */
  meta: string;
  /** Галочка «отправлено». */
  tickSent: string;
  /** Галочка «прочитано». */
  tickRead: string;
  /** Акцентная ссылка/имя внутри пузыря (пересылка, цитата) — светлее на тёмном пузыре. */
  link: string;
  /** Фон цитаты ответа. */
  quote: string;
}

/**
 * Палитра пузыря. `post` (пост канала) всегда нейтрален, даже если написан
 * текущим пользователем: в канале пост говорит от имени канала.
 */
export function bubblePalette(theme: Theme, opts: { mine?: boolean; post?: boolean } = {}): BubblePalette {
  const mine = Boolean(opts.mine) && !opts.post;
  const neutral = theme.dark ? theme.bubbleOther : theme.surface;
  const background = mine ? mixColor(theme.surfaceElevated, theme.accent, theme.dark ? 0.22 : 0.15) : neutral;
  // На тёплом тёмном пузыре вторичный текст чуть светлее — иначе мелкая мета не читается.
  const meta = mine && theme.dark ? mixColor(theme.textSecondary, '#FFFFFF', 0.3) : theme.textSecondary;
  return {
    background,
    pressed: mine ? mixColor(background, theme.textPrimary, 0.07) : theme.surfacePressed,
    border: mine ? 'transparent' : theme.dark ? 'rgba(255,255,255,0.07)' : theme.line,
    text: theme.textPrimary,
    meta,
    tickSent: meta,
    tickRead: theme.dark ? mixColor(theme.accent, '#FFFFFF', 0.45) : theme.accent,
    link: theme.dark ? mixColor(theme.accent, '#FFFFFF', 0.45) : theme.accent,
    quote: mine ? 'rgba(0,0,0,0.14)' : theme.surfacePressed,
  };
}
