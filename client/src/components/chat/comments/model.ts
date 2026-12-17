/**
 * Общая модель экрана обсуждения под постом канала.
 *
 * Комментарии приходят из `GET /v1/chats/:id/posts/:messageId/comments`
 * (плоский список `post_comments` с метаданными ветки: parentCommentId,
 * rootCommentId, depth, repliesCount, reactions). Текст лежит зашифрованным
 * объектом на узлах: расшифровываем его тем же серверным ключом чата, что и
 * обычные сообщения, и кэшируем по objectId.
 */
import type { ChannelComment } from '../../../data/api';
import { decryptPayload, downloadObject, getServerChatKey } from '../../../data/chatkit';
import { toB64 } from '../../../crypto/core';

/**
 * Строка комментария: data-слой может сразу положить расшифрованный `text`,
 * а оптимистичная отправка — готовое тело `localBody` (с цитатой ответа).
 */
export type CommentRow = ChannelComment & { text?: string; localBody?: CommentBody };

/**
 * Цель ответа в композере. Hub хранит ветку через `parent_comment_id`
 * (commentId), а в текст по-прежнему кладём упоминание `@username` и снимок
 * цитаты рядом в зашифрованном payload (поле `reply`) — так цитату видят
 * и старые клиенты, а дерево строится по серверной связи.
 */
export interface ReplyTarget {
  username: string;
  text: string;
  /** Комментарий-родитель: уходит в parentCommentId при отправке. */
  commentId?: string;
}

/** Расшифрованное тело комментария. */
export interface CommentBody {
  text: string;
  /** Снимок цитаты для ответа (необязательное расширение payload). */
  reply?: ReplyTarget;
}

/** Кэш расшифрованного тела: objectId → тело (комментарии неизменяемы). */
const decryptedCache = new Map<string, CommentBody>();
/** Одновременные расшифровки одного objectId делят один запрос. */
const inflight = new Map<string, Promise<CommentBody>>();

function parseHeader(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Уже известное тело комментария: из data-слоя или из кэша расшифровки. */
export function peekCommentBody(comment: CommentRow): CommentBody | null {
  if (comment.localBody) return comment.localBody;
  if (typeof comment.text === 'string') return { text: comment.text };
  const objectId = comment.objectId;
  if (!objectId) return null;
  return decryptedCache.get(objectId) ?? null;
}

/** Цитата из payload: проверяем форму, а не доверяем произвольному JSON. */
function parseReply(value: unknown): ReplyTarget | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const username = typeof record.username === 'string' ? record.username : '';
  if (!username) return undefined;
  return { username, text: typeof record.text === 'string' ? record.text : '' };
}

/**
 * Расшифровать тело комментария. Ошибки сети/ключа пробрасываются:
 * строка комментария показывает «…», поиск просто пропускает её до повтора.
 */
export async function loadCommentBody(comment: CommentRow, chatId: string): Promise<CommentBody> {
  if (comment.localBody) return comment.localBody;
  if (typeof comment.text === 'string') return { text: comment.text };
  const objectId = comment.objectId;
  if (!objectId || !comment.nonce) return { text: '' };
  const cached = decryptedCache.get(objectId);
  if (cached !== undefined) return cached;
  const existing = inflight.get(objectId);
  if (existing) return existing;

  const request = (async () => {
    try {
      const header = parseHeader(comment.header);
      const version = typeof header.keyVersion === 'number' ? header.keyVersion : undefined;
      const { key } = await getServerChatKey(chatId, version);
      const bytes = await downloadObject(objectId);
      const payload = bytes ? await decryptPayload(key, toB64(bytes), comment.nonce as string) : null;
      const reply = parseReply((payload as { reply?: unknown } | null)?.reply);
      const value: CommentBody = { text: payload?.text ?? '', ...(reply ? { reply } : {}) };
      decryptedCache.set(objectId, value);
      return value;
    } finally {
      inflight.delete(objectId);
    }
  })();
  inflight.set(objectId, request);
  return request;
}

/**
 * Текст для показа: у наших ответов в начале стоит `@username, ` —
 * при наличии цитаты убираем упоминание, чтобы не дублировать блок ответа.
 */
export function displayCommentText(body: CommentBody): string {
  if (!body.reply) return body.text;
  const prefix = `@${body.reply.username}, `;
  return body.text.startsWith(prefix) ? body.text.slice(prefix.length) : body.text;
}

/** Строка для поиска: текст, автор цитаты и сама цитата. */
export function commentSearchText(body: CommentBody): string {
  return [body.text, body.reply?.username, body.reply?.text].filter(Boolean).join(' ');
}

const MONTHS = [
  'января',
  'февраля',
  'марта',
  'апреля',
  'мая',
  'июня',
  'июля',
  'августа',
  'сентября',
  'октября',
  'ноября',
  'декабря',
];

/** Ключ дня (локальная дата) для группировки комментариев. */
export function dayKey(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date(NaN);
  if (!Number.isFinite(date.getTime())) return '';
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** Подпись разделителя даты: «Сегодня», «Вчера», «5 декабря» (год только для прошлых лет). */
export function dayLabel(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date(NaN);
  if (!Number.isFinite(date.getTime())) return '';
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  if (startOfDay === startOfToday) return 'Сегодня';
  if (startOfDay === startOfToday - 86_400_000) return 'Вчера';
  const base = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return date.getFullYear() === now.getFullYear() ? base : `${base} ${date.getFullYear()}`;
}

/** Время комментария/поста: часы и минуты. */
export function fmtTime(iso?: string | null): string {
  const date = iso ? new Date(iso) : new Date(NaN);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/** Просмотры с разрядами: 12 340. */
export function fmtViews(value?: number | null): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '0';
  return Math.round(n).toLocaleString('ru-RU');
}

/** Склонение числительных: 1 комментарий, 2 комментария, 5 комментариев. */
export function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** «12 комментариев» для шапки. */
export function commentsLabel(n: number): string {
  return `${n} ${plural(n, 'комментарий', 'комментария', 'комментариев')}`;
}
