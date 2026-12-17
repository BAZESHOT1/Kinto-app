/**
 * Контракт ленты (GET /v1/feed) и защитная нормализация ответа.
 *
 * Hub отдаёт компактные посты и opaque-курсор. Точная форма полей ещё живёт
 * на стороне бэкенда, поэтому здесь НЕТ жёстких приведений: любой неизвестный
 * или отсутствующий кусок ответа превращается в undefined/пустое значение, а
 * не роняет экран. Принимаем и camelCase, и snake_case, и вложенные варианты
 * (channel/chat/author, posts/items/feed/data).
 *
 * Пост: id, chatId, channel{id,name,username,subscribers,subscribed,topic,
 * avatarRef?}, text/caption, media kind, createdAt, commentsCount, reactions.
 */
import type { AvatarInfo } from '../../data/api';

/** Канал поста: всё, кроме id/name, необязательно. */
export interface FeedChannel {
  id: string;
  name: string;
  username?: string;
  subscribers?: number;
  subscribed?: boolean;
  topic?: string;
  avatarRef?: AvatarInfo | null;
}

/** Сводка реакций: один эмодзи одной строкой. */
export interface FeedReaction {
  emoji: string;
  count: number;
  mine: boolean;
}

/** Элемент медиа: url/blurhash есть только если их реально прислал Hub. */
export interface FeedMediaItem {
  url?: string;
  blurhash?: string;
  mime?: string;
  name?: string;
}

/** Медиа поста: kind обязателен, остальное защитно. */
export interface FeedMedia {
  kind: string;
  items: FeedMediaItem[];
  name?: string;
  sizeBytes?: number;
  durationSec?: number;
}

/** Нормализованный пост ленты. */
export interface FeedPost {
  id: string;
  /** Чат канала (он же цель комментариев, если Hub не отдал commentsChatId). */
  chatId: string;
  /** Чат обсуждения поста, если Hub его отдаёт: туда ведёт кнопка комментариев. */
  commentsChatId?: string;
  channel: FeedChannel;
  text?: string;
  caption?: string;
  media?: FeedMedia | null;
  createdAt?: string;
  commentsCount?: number;
  reactions: FeedReaction[];
}

/** Страница ленты: посты + opaque-курсор следующей страницы. */
export interface FeedPage {
  posts: FeedPost[];
  nextCursor?: string;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function firstString(...values: unknown[]): string | undefined {
  for (const v of values) if (typeof v === 'string' && v.trim()) return v;
  return undefined;
}

function firstNumber(...values: unknown[]): number | undefined {
  for (const v of values) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function firstBool(...values: unknown[]): boolean | undefined {
  for (const v of values) {
    if (typeof v === 'boolean') return v;
    if (v === 1 || v === '1' || v === 'true') return true;
    if (v === 0 || v === '0' || v === 'false') return false;
  }
  return undefined;
}

/** Аватар канала: принимаем только полноценную ссылку на зашифрованный объект. */
export function normalizeAvatarRef(value: unknown): AvatarInfo | null {
  if (!isObj(value)) return null;
  const objectId = firstString(value.objectId, value.object_id, value.id);
  const key = firstString(value.key, value.encKey, value.enc_key);
  if (!objectId || !key) return null;
  const mime = firstString(value.mime, value.contentType, value.content_type) ?? 'image/jpeg';
  const blur = firstString(value.blur, value.blurhash);
  return blur ? { objectId, key, mime, blur } : { objectId, key, mime };
}

function normalizeChannel(value: unknown, post: Obj): FeedChannel {
  const src = isObj(value) ? value : {};
  const usernameRaw = firstString(src.username, src.handle, post.channelUsername, post.channel_username);
  const username = usernameRaw?.replace(/^@+/, '');
  const id =
    firstString(src.id, src.chatId, src.chat_id, post.chatId, post.chat_id, post.channelId, post.channel_id) ?? '';
  const name =
    firstString(src.name, src.title, src.displayName, src.display_name, username, post.channelName, post.channel_name) ??
    'Канал';
  const subscribers = firstNumber(
    src.subscribers,
    src.subscribersCount,
    src.subscribers_count,
    src.membersCount,
    src.members_count,
  );
  const subscribed = firstBool(src.subscribed, src.isSubscribed, src.is_subscribed, src.member, src.joined);
  const topicRaw = src.topic ?? post.topic;
  const topic = typeof topicRaw === 'string' ? topicRaw : isObj(topicRaw) ? firstString(topicRaw.name, topicRaw.title) : undefined;
  return {
    id,
    name,
    ...(username ? { username } : {}),
    ...(subscribers !== undefined ? { subscribers } : {}),
    ...(subscribed !== undefined ? { subscribed } : {}),
    ...(topic ? { topic } : {}),
    avatarRef: normalizeAvatarRef(src.avatarRef ?? src.avatar_ref ?? src.avatar ?? src.photo ?? post.channelAvatar),
  };
}

/** Реакции: массив групп, карта «эмодзи → число» или вложенные object-формы. */
export function normalizeReactions(value: unknown): FeedReaction[] {
  const out: FeedReaction[] = [];
  const push = (emoji: unknown, count: unknown, mine: unknown) => {
    const e = typeof emoji === 'string' ? emoji.trim() : '';
    if (!e) return;
    const n = firstNumber(count) ?? 1;
    if (n <= 0) return;
    out.push({ emoji: e, count: Math.round(n), mine: firstBool(mine) ?? false });
  };
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') push(item, 1, false);
      else if (isObj(item)) {
        push(item.emoji ?? item.key ?? item.reaction, item.count ?? item.n ?? item.total, item.mine ?? item.me ?? item.reacted);
      }
    }
  } else if (isObj(value)) {
    for (const [emoji, v] of Object.entries(value)) {
      if (isObj(v)) push(emoji, v.count ?? v.n, v.mine ?? v.me);
      else push(emoji, v, false);
    }
  }
  // Один эмодзи один раз: порядок первого появления стабилен для layout.
  const seen = new Set<string>();
  return out.filter((r) => (seen.has(r.emoji) ? false : (seen.add(r.emoji), true)));
}

const VISUAL_KINDS = new Set(['image', 'photo', 'picture', 'album', 'gif', 'sticker']);

/** Привести свободный kind/mime к короткому набору, который понимает рендер. */
export function normalizeMediaKind(raw: unknown, mime: unknown): string {
  const m = typeof mime === 'string' ? mime.toLowerCase() : '';
  if (m.startsWith('image/')) return m === 'image/gif' ? 'gif' : 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  const k = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (!k) return '';
  if (k === 'photo' || k === 'picture' || k === 'image') return 'image';
  if (k === 'images' || k === 'photos' || k === 'album') return 'album';
  if (k === 'document' || k === 'attachment') return 'file';
  return k;
}

export function isVisualMedia(kind: string): boolean {
  return VISUAL_KINDS.has(kind);
}

function normalizeMedia(value: unknown, post: Obj): FeedMedia | null {
  // Нет медиа (Hub шлёт null у текстовых постов) — не выводим kind из самого
  // сообщения, иначе каждый текст получил бы чип «Вложение».
  if (value === null || value === undefined) return null;
  const src = isObj(value) ? value : {};
  const rawKind =
    typeof value === 'string'
      ? value
      : src.kind ?? src.type ?? src.mediaKind ?? src.media_kind ?? post.mediaKind ?? post.media_kind ?? post.kind;
  const mime = firstString(src.mime, src.contentType, post.mime);
  const kind = normalizeMediaKind(rawKind, mime);
  const rawItems = Array.isArray(src.items)
    ? src.items
    : Array.isArray(src.album)
      ? src.album
      : Array.isArray(src.photos)
        ? src.photos
        : Array.isArray(post.mediaItems)
          ? post.mediaItems
          : [];
  const items: FeedMediaItem[] = [];
  for (const it of rawItems) {
    const o = isObj(it) ? it : {};
    const url = firstString(o.url, o.uri, o.src);
    const itemMime = firstString(o.mime, o.contentType);
    const blurhash = firstString(o.blurhash, o.blur);
    const name = firstString(o.name, o.fileName, o.filename);
    if (!url && !blurhash && !itemMime && !name) continue;
    items.push({
      ...(url ? { url } : {}),
      ...(blurhash ? { blurhash } : {}),
      ...(itemMime ? { mime: itemMime } : {}),
      ...(name ? { name } : {}),
    });
  }
  // Hub отдаёт blurhash на уровне медиа (media.blurhash): держим его первым
  // элементом, чтобы витрина могла нарисовать размытый набросок без файла.
  const mediaBlur = firstString(src.blurhash, src.blur);
  if (mediaBlur && !items.some((i) => i.blurhash === mediaBlur)) items.unshift({ blurhash: mediaBlur });
  if (!kind && !items.length) return null;
  const sizeBytes = firstNumber(src.size, src.sizeBytes, src.size_bytes, post.mediaSize);
  const durationSec = firstNumber(src.duration, src.durationSec, src.duration_sec);
  const name = firstString(src.name, src.fileName, src.filename, post.fileName);
  return {
    kind: kind || (items.length > 1 ? 'album' : 'image'),
    items,
    ...(name ? { name } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
  };
}

/** Один пост: null, если у записи нет id (такую строку показывать нечем). */
export function normalizeFeedPost(value: unknown): FeedPost | null {
  if (!isObj(value)) return null;
  const id = firstString(value.id, value.messageId, value.message_id, value.postId, value.post_id);
  if (!id) return null;
  const channel = normalizeChannel(value.channel ?? value.chat ?? value.author, value);
  const chatId =
    firstString(value.chatId, value.chat_id, value.channelId, value.channel_id, channel.id) ?? channel.id;
  const message = isObj(value.message) ? value.message : {};
  const comments = isObj(value.comments) ? value.comments : {};
  const text = firstString(value.text, value.body, value.message, message.text);
  const caption = firstString(value.caption, value.mediaCaption, value.media_caption);
  const createdAt = firstString(value.createdAt, value.created_at, value.date, value.timestamp);
  const commentsCount = firstNumber(
    value.commentsCount,
    value.comments_count,
    comments.count,
    value.repliesCount,
    value.replies_count,
  );
  const commentsChatId = firstString(
    value.commentsChatId,
    value.comments_chat_id,
    value.discussionChatId,
    value.discussion_chat_id,
    comments.chatId,
    comments.chat_id,
  );
  const media = normalizeMedia(value.media ?? value.attachment, value);
  const reactions = normalizeReactions(value.reactions ?? value.reactionSummary ?? value.reaction_summary);
  return {
    id,
    chatId,
    channel,
    ...(commentsChatId ? { commentsChatId } : {}),
    ...(text ? { text } : {}),
    ...(caption && caption !== text ? { caption } : {}),
    ...(media ? { media } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(commentsCount !== undefined ? { commentsCount } : {}),
    reactions,
  };
}

/** Страница целиком: массив постов или объект с posts/items/feed/data и курсором. */
export function normalizeFeedPage(value: unknown): FeedPage {
  const src = isObj(value) ? value : {};
  const rawPosts = Array.isArray(value)
    ? value
    : Array.isArray(src.posts)
      ? src.posts
      : Array.isArray(src.items)
        ? src.items
        : Array.isArray(src.feed)
          ? src.feed
          : isObj(src.data) && Array.isArray(src.data.posts)
            ? src.data.posts
            : Array.isArray(src.data)
              ? src.data
              : [];
  const seen = new Set<string>();
  const posts: FeedPost[] = [];
  for (const raw of rawPosts) {
    const post = normalizeFeedPost(raw);
    if (!post || seen.has(post.id)) continue;
    seen.add(post.id);
    posts.push(post);
  }
  const pagination = isObj(src.pagination) ? src.pagination : {};
  const nextCursor = firstString(
    src.nextCursor,
    src.next_cursor,
    src.cursor,
    src.next,
    pagination.nextCursor,
    pagination.next_cursor,
    pagination.cursor,
  );
  return { posts, ...(nextCursor ? { nextCursor } : {}) };
}
