/**
 * Мини-стикеры внутри текста сообщения.
 *
 * Композер — обычный TextInput, картинку внутри него не нарисовать, поэтому
 * стикер вставляется в текст невидимым токеном с видимым эмодзи-фолбэком:
 *
 *   U+2063 (INVISIBLE SEPARATOR)
 *   32 × вариационный селектор U+FE00..U+FE0F  — 32 hex-цифры UUID стикера
 *                                              (по одной VS на цифру)
 *   U+2063
 *   <эмодзи стикера>                          — единственное видимое содержимое
 *   U+2063
 *
 * Hub хранит текст как есть (никакого нового kind сообщения), поэтому:
 *  - старые клиенты, уведомления и список чатов видят ровно эмодзи;
 *  - новый клиент разбирает токены и рисует вместо них мини-стикер;
 *  - если платформа вырезала невидимые символы при копировании, остаётся
 *    эмодзи — корректный фолбэк;
 *  - если пользователь стёр хвост токена (backspace), парсер просто перестаёт
 *    его находить, а видимый эмодзи остаётся в тексте.
 *
 * Формат расширяемый: служебные символы (U+2063 + VS) не встречаются в обычном
 * тексте, так что токен можно безопасно искать регуляркой.
 */
import type { StickerInfo } from './api';

/** Невидимый разделитель-маркер токена. */
export const INLINE_STICKER_MARK = '\u2063';

const VS_BASE = 0xfe00;
const ID_HEX_LEN = 32;

export interface InlineStickerSegment {
  type: 'sticker';
  /** UUID стикера. */
  id: string;
  /**
   * Эмодзи-ассоциация: видимый фолбэк и заглушка, пока картинка грузится.
   * Формат стикера здесь не важен: webp рисуется инлайн в Text, Lottie
   * раскладывается отдельной вью в потоке текста (см. richText в MessageBubble).
   */
  emoji: string;
}

export interface InlineTextSegment {
  type: 'text';
  value: string;
}

export type InlineSegment = InlineStickerSegment | InlineTextSegment;

/**
 * UUID стикера → 32 hex-цифры без дефисов. Принимает id в любом обычном виде:
 * с дефисами или без, в фигурных скобках (как из некоторых API), в верхнем
 * регистре. null — если это не UUID-подобный id.
 */
function stickerIdHex(id: string): string | null {
  const hex = String(id ?? '').trim().replace(/[{}-]/g, '').toLowerCase();
  return hex.length === ID_HEX_LEN && /^[0-9a-f]+$/.test(hex) ? hex : null;
}

/**
 * Токен для вставки в текст. UUID стикера кодируется 32 hex-цифрами;
 * если id не UUID-подобный (не 32 hex после снятия дефисов) — возвращаем
 * просто эмодзи: лучше потерять картинку, чем показать мусор.
 *
 * Формат стикера (webp/Lottie/dotLottie) в токен НЕ пишется: токен несёт только
 * id, а рендерер по нему получает StickerInfo и сам решает, картинка это или
 * анимация. Поэтому Lottie-стикеры вставляются тем же путём, что и webp.
 */
export function makeInlineStickerToken(s: Pick<StickerInfo, 'id' | 'emoji'>): string {
  const hex = stickerIdHex(s.id);
  if (!hex) return s.emoji;
  let encoded = '';
  for (const ch of hex) encoded += String.fromCharCode(VS_BASE + Number.parseInt(ch, 16));
  return `${INLINE_STICKER_MARK}${encoded}${INLINE_STICKER_MARK}${s.emoji}${INLINE_STICKER_MARK}`;
}

/** Есть ли в тексте хотя бы один распознаваемый инлайн-стикер. */
export function hasInlineStickers(text: string | undefined | null): boolean {
  return parseInlineStickers(text).some((seg) => seg.type === 'sticker');
}

/** hex-цифры → UUID с дефисами (формат id стикеров Hub). */
function hexToUuid(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Разбор текста на обычные фрагменты и инлайн-стикеры.
 * Возвращает один текстовый сегмент, если токенов нет.
 */
export function parseInlineStickers(text: string | undefined | null): InlineSegment[] {
  if (!text) return [];
  const re = new RegExp(
    `${INLINE_STICKER_MARK}([\\uFE00-\\uFE0F]{${ID_HEX_LEN}})${INLINE_STICKER_MARK}([^${INLINE_STICKER_MARK}]*)${INLINE_STICKER_MARK}`,
    'g',
  );
  const out: InlineSegment[] = [];
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ type: 'text', value: text.slice(last, m.index) });
    let hex = '';
    for (const vs of m[1]!) hex += (vs.charCodeAt(0) - VS_BASE).toString(16);
    out.push({ type: 'sticker', id: hexToUuid(hex), emoji: m[2] ?? '' });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', value: text.slice(last) });
  return out;
}
