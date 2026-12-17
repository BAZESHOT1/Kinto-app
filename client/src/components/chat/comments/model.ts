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
 * `asChannel`/`isPostAuthor`/`totalComments` Hub отдаёт дополнительно к
 * базовому контракту ChannelComment, поэтому они объявлены здесь, а не в api.ts.
 */
export type CommentRow = ChannelComment & {
  text?: string;
  localBody?: CommentBody;
  /** Автор — владелец/админ канала: подписывается именем и аватаром канала. */
  asChannel?: boolean;
  /** Комментарий оставил автор исходного поста (OP). */
  isPostAuthor?: boolean;
  /** Сколько всего комментариев в ветке (до серверного лимита 500). */
  totalComments?: number;
};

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

/* --------------------------------------------------- дерево обсуждения -- */

/**
 * Сортировка веток: `old` — как пришло с Hub (по времени), `new` — свежие
 * сверху, `top` — по «оценке» (реакции + ответы). Дерево сортируется на
 * каждом уровне, как в Reddit.
 */
export type CommentSort = 'new' | 'top' | 'old';

/** Максимальная логическая глубина показа (дальше «Продолжить ветку»). */
export const MAX_THREAD_DEPTH = 8;
/** После четвёртого уровня отступ не растёт: строки остаются читаемыми. */
export const MAX_THREAD_INDENT = 4;

export interface CommentTreeNode {
  comment: CommentRow;
  children: CommentTreeNode[];
  /** Все потомки без самого узла. */
  size: number;
}

/** Сумма всех реакций комментария (реакции и есть «счёт»). */
export function commentReactionsTotal(comment: CommentRow): number {
  return (comment.reactions ?? []).reduce((sum, r) => sum + (Number(r.count) || 0), 0);
}

/** Оценка для сортировки «Топ»: реакции + ответы. */
export function commentScore(comment: CommentRow): number {
  return commentReactionsTotal(comment) + (comment.repliesCount ?? 0);
}

function timeOf(comment: CommentRow): number {
  const value = Date.parse(comment.createdAt);
  return Number.isFinite(value) ? value : 0;
}

function comparator(sort: CommentSort): (a: CommentRow, b: CommentRow) => number {
  if (sort === 'new') return (a, b) => timeOf(b) - timeOf(a) || a.id.localeCompare(b.id);
  if (sort === 'top') {
    return (a, b) =>
      commentScore(b) - commentScore(a) || timeOf(a) - timeOf(b) || a.id.localeCompare(b.id);
  }
  return (a, b) => timeOf(a) - timeOf(b) || a.id.localeCompare(b.id);
}

/**
 * Дерево из плоского списка Hub по parentCommentId. Узлы без родителя в
 * выдаче (лимит 500) становятся корнями, циклы из битых данных не теряются.
 * `size` каждого узла считается итеративно: глубина дерева не ограничена.
 */
export function buildCommentTree(list: CommentRow[], sort: CommentSort = 'old'): CommentTreeNode[] {
  const nodes = new Map<string, CommentTreeNode>();
  for (const comment of list) nodes.set(comment.id, { comment, children: [], size: 0 });
  const roots: CommentTreeNode[] = [];
  for (const comment of list) {
    const node = nodes.get(comment.id)!;
    const parentId = comment.parentCommentId;
    const parent = parentId && parentId !== comment.id ? nodes.get(parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  const cmp = comparator(sort);
  roots.sort((a, b) => cmp(a.comment, b.comment));
  for (const node of nodes.values()) {
    if (node.children.length > 1) node.children.sort((a, b) => cmp(a.comment, b.comment));
  }

  // Битые связи/циклы: узел, до которого не дошли от корней, показываем корнем.
  const reachable = new Set<string>();
  const queue = [...roots];
  while (queue.length) {
    const node = queue.pop()!;
    if (reachable.has(node.comment.id)) continue;
    reachable.add(node.comment.id);
    for (const child of node.children) queue.push(child);
  }
  for (const node of nodes.values()) if (!reachable.has(node.comment.id)) roots.push(node);

  // Размеры поддеревьев: итеративный post-order, стек не растёт от глубины.
  const sized = new Set<string>();
  for (const root of roots) {
    const stack: Array<{ node: CommentTreeNode; phase: 0 | 1 }> = [{ node: root, phase: 0 }];
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      if (top.phase === 0) {
        top.phase = 1;
        if (sized.has(top.node.comment.id)) {
          stack.pop();
          continue;
        }
        sized.add(top.node.comment.id);
        for (const child of top.node.children) stack.push({ node: child, phase: 0 });
      } else {
        stack.pop();
        top.node.size = top.node.children.reduce((n, child) => n + 1 + child.size, 0);
      }
    }
  }
  return roots;
}

/**
 * Плоский список строк для FlashList: комментарии, «Ещё N ответов» у
 * свёрнутых узлов, «Продолжить ветку» после лимита глубины и общий остаток
 * за серверным лимитом. Рекурсии по компонентам нет — только чистый обход.
 */
export type CommentThreadItem =
  | {
      key: string;
      kind: 'comment';
      comment: CommentRow;
      /** Логическая глубина (данные и «Продолжить ветку»). */
      depth: number;
      /** Визуальная глубина: отступ и число линий, максимум MAX_THREAD_INDENT. */
      vdepth: number;
      hasChildren: boolean;
      collapsed: boolean;
      hiddenReplies: number;
    }
  | { key: string; kind: 'more'; nodeId: string; depth: number; hidden: number }
  | { key: string; kind: 'continue'; nodeId: string; depth: number; hidden: number }
  | { key: string; kind: 'truncated'; hidden: number };

export interface FlattenOptions {
  sort?: CommentSort;
  /** Свёрнутые пользователем узлы: их поддеревья не попадают в список. */
  collapsed?: ReadonlySet<string>;
  /** Ветки, развёрнутые дальше лимита глубины («Продолжить ветку»). */
  continued?: ReadonlySet<string>;
  maxDepth?: number;
  maxIndent?: number;
}

export function flattenCommentTree(
  list: CommentRow[],
  options: FlattenOptions = {},
): CommentThreadItem[] {
  const {
    sort = 'old',
    collapsed,
    continued,
    maxDepth = MAX_THREAD_DEPTH,
    maxIndent = MAX_THREAD_INDENT,
  } = options;
  const roots = buildCommentTree(list, sort);
  const out: CommentThreadItem[] = [];
  const visited = new Set<string>();

  for (const root of roots) {
    const stack: Array<{ node: CommentTreeNode; depth: number; forced: boolean }> = [
      { node: root, depth: 0, forced: false },
    ];
    while (stack.length) {
      const entry = stack.pop()!;
      const { node, depth } = entry;
      if (visited.has(node.comment.id)) continue;
      visited.add(node.comment.id);
      const hasChildren = node.children.length > 0;
      const isCollapsed = hasChildren && Boolean(collapsed?.has(node.comment.id));
      const vdepth = Math.min(depth, maxIndent);
      out.push({
        key: node.comment.id,
        kind: 'comment',
        comment: node.comment,
        depth,
        vdepth,
        hasChildren,
        collapsed: isCollapsed,
        hiddenReplies: isCollapsed ? node.size : 0,
      });
      if (!hasChildren) continue;
      if (isCollapsed) {
        out.push({
          key: `more:${node.comment.id}`,
          kind: 'more',
          nodeId: node.comment.id,
          depth,
          hidden: node.size,
        });
        continue;
      }
      const forced = entry.forced || Boolean(continued?.has(node.comment.id));
      if (depth >= maxDepth && !forced) {
        out.push({
          key: `continue:${node.comment.id}`,
          kind: 'continue',
          nodeId: node.comment.id,
          depth,
          hidden: node.size,
        });
        continue;
      }
      // LIFO: кладём детей в обратном порядке, чтобы вышли в порядке сортировки.
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        stack.push({ node: node.children[i]!, depth: depth + 1, forced });
      }
    }
  }

  // Строки, не попавшие в дерево, уже подняты корнями в buildCommentTree;
  // сюда не доходят только потомки свёрнутых/продолженных узлов.

  // Серверный лимит 500: Hub отдал общий счётчик, показываем честный остаток.
  const total = list.find((c) => typeof c.totalComments === 'number')?.totalComments;
  if (typeof total === 'number' && total > list.length) {
    out.push({ key: 'truncated', kind: 'truncated', hidden: total - list.length });
  }
  return out;
}
