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

/**
 * Элемент медиа. Hub присылает зашифрованную ссылку (objectId + key + mime),
 * поэтому url/blurhash есть только если их реально прислал сервер.
 */
export interface FeedMediaItem {
  url?: string;
  /** Объект вложения на узлах и ключ расшифровки (путь openMessageFile). */
  objectId?: string;
  key?: string;
  blurhash?: string;
  mime?: string;
  name?: string;
  /** Вид конкретного элемента альбома (Hub кладёт kind на каждый файл). */
  kind?: string;
  /**
   * Реальные размеры картинки из payload вложения: Hub расшифровывает пост и
   * может отдать их вместе с key/mime. Нужны, чтобы зарезервировать точную
   * высоту медиа ДО загрузки файла (без прыжка вёрстки после onLoad).
   */
  width?: number;
  height?: number;
}

/** Индикатор опроса в посте: вопрос необязателен. */
export interface FeedPoll {
  question?: string;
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
  /** Пост-опрос: карточка всё равно должна показать индикатор. */
  poll?: FeedPoll;
  createdAt?: string;
  commentsCount?: number;
  /** Просмотры поста (message_views): Hub считает по уникальным зрителям. */
  views?: number;
  reactions: FeedReaction[];
  /** Всего реакций (Hub отдаёт только топ-3 группы): для честного «+N». */
  reactionsTotal?: number;
}

/** Совпадение поиска по постам каналов (GET /v1/feed/search). */
export interface FeedSearchPost {
  id: string;
  chatId: string;
  channel: FeedChannel;
  /** Окно текста вокруг совпадения (сервер уже обрезал). */
  snippet: string;
  createdAt?: string;
  subscribed?: boolean;
}

/** Совпадение поиска по самим каналам. */
export interface FeedSearchChannel {
  id: string;
  title: string;
  username?: string;
  subscribers?: number;
  subscribed?: boolean;
  snippet?: string;
  avatarRef?: AvatarInfo | null;
}

export interface FeedSearchResults {
  posts: FeedSearchPost[];
  channels: FeedSearchChannel[];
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Один элемент медиа. Hub отдаёт плоский объект
 * { kind, objectId, key, mime, blurhash, name, sizeBytes, durationSec } или
 * такой же элемент внутри items/album; старые формы с url тоже принимаем.
 */
function normalizeMediaItem(value: unknown): FeedMediaItem | null {
  if (!isObj(value)) return null;
  const objectId = firstString(
    value.objectId,
    value.object_id,
    value.fileId,
    value.file_id,
    typeof value.id === 'string' && UUID_RE.test(value.id) ? value.id : undefined,
  );
  const key = firstString(value.key, value.encKey, value.enc_key, value.fileKey, value.file_key);
  const url = firstString(value.url, value.uri, value.src);
  const mime = firstString(value.mime, value.contentType, value.content_type);
  const blurhash = firstString(value.blurhash, value.blur);
  const name = firstString(value.name, value.fileName, value.filename);
  const kind = firstString(value.kind, value.type, value.mediaKind, value.media_kind);
  // Размеры нужны только положительные: 0/NaN витрина считает «неизвестно».
  const width = firstNumber(value.width, value.w);
  const height = firstNumber(value.height, value.h);
  if (!objectId && !key && !url && !mime && !blurhash && !name) return null;
  return {
    ...(url ? { url } : {}),
    ...(objectId ? { objectId } : {}),
    ...(key ? { key } : {}),
    ...(blurhash ? { blurhash } : {}),
    ...(mime ? { mime } : {}),
    ...(name ? { name } : {}),
    ...(kind ? { kind } : {}),
    ...(width !== undefined && width > 0 ? { width } : {}),
    ...(height !== undefined && height > 0 ? { height } : {}),
  };
}

function mediaItemKey(item: FeedMediaItem): string {
  return [item.objectId, item.key, item.url, item.blurhash, item.mime, item.name].filter(Boolean).join('|');
}

function normalizeMedia(value: unknown, post: Obj): FeedMedia | null {
  // Нет медиа (Hub шлёт null у текстовых постов) — не выводим kind из самого
  // сообщения, иначе каждый текст получил бы чип «Вложение».
  if (value === null || value === undefined) return null;
  const containers = Array.isArray(value) ? value : [value];
  const items: FeedMediaItem[] = [];
  const seen = new Set<string>();
  let kindHint: unknown;
  let name: string | undefined;
  let sizeBytes: number | undefined;
  let durationSec: number | undefined;
  let mediaBlur: string | undefined;

  const add = (raw: unknown) => {
    const item = normalizeMediaItem(raw);
    if (!item) return;
    const key = mediaItemKey(item);
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  for (const raw of containers) {
    const src = isObj(raw) ? raw : typeof raw === 'string' ? { kind: raw } : {};
    kindHint ??= src.kind ?? src.type ?? src.mediaKind ?? src.media_kind;
    const list = Array.isArray(src.items)
      ? src.items
      : Array.isArray(src.album)
        ? src.album
        : Array.isArray(src.photos)
          ? src.photos
          : [src];
    for (const entry of list) add(entry);
    name ??= firstString(src.name, src.fileName, src.filename);
    sizeBytes ??= firstNumber(src.size, src.sizeBytes, src.size_bytes);
    durationSec ??= firstNumber(src.duration, src.durationSec, src.duration_sec);
    mediaBlur ??= firstString(src.blurhash, src.blur);
  }
  // Старая форма: элементы отдельным массивом рядом с media.
  if (!items.length && Array.isArray(post.mediaItems)) {
    for (const entry of post.mediaItems) add(entry);
  }

  const mime = items.find((item) => item.mime)?.mime;
  const fallbackKind = post.mediaKind ?? post.media_kind ?? (post.kind === 'media' ? 'media' : undefined);
  const kind = items.length > 1
    ? 'album'
    : normalizeMediaKind(kindHint ?? fallbackKind ?? items.find((item) => item.kind)?.kind, mime);
  if (!kind && !items.length) return null;
  // Hub отдаёт blurhash на уровне медиа (media.blurhash): держим его первым
  // элементом, чтобы витрина могла нарисовать размытый набросок без файла.
  if (mediaBlur && !items.some((item) => item.blurhash === mediaBlur)) items.unshift({ blurhash: mediaBlur });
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
  const pollRaw = value.poll;
  const pollQuestion = isObj(pollRaw) ? firstString(pollRaw.question) : undefined;
  const poll = isObj(pollRaw) || pollRaw === true ? { ...(pollQuestion ? { question: pollQuestion } : {}) } : undefined;
  const reactions = normalizeReactions(value.reactions ?? value.reactionSummary ?? value.reaction_summary);
  const reactionsTotal = firstNumber(value.reactionsTotal, value.reactions_total);
  const views = firstNumber(value.views, value.viewsCount, value.views_count, value.viewCount, value.view_count);
  // Пустой пост не показываем: карточка без текста, медиа и опроса бесполезна,
  // а полный контент всё равно открывается только переходом в канал.
  if (!text && !caption && !media && !poll) return null;
  return {
    id,
    chatId,
    channel,
    ...(commentsChatId ? { commentsChatId } : {}),
    ...(text ? { text } : {}),
    ...(caption && caption !== text ? { caption } : {}),
    ...(media ? { media } : {}),
    ...(poll ? { poll } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(commentsCount !== undefined ? { commentsCount } : {}),
    ...(views !== undefined ? { views } : {}),
    reactions,
    ...(reactionsTotal !== undefined ? { reactionsTotal } : {}),
  };
}

/**
 * Результаты поиска ленты: { posts: [...], channels: [...] }.
 * Как и страница ленты, форма не контрактная: всё лишнее отбрасывается,
 * пост без id или текста не показывается.
 */
export function normalizeFeedSearch(value: unknown): FeedSearchResults {
  const src = isObj(value) ? value : {};
  const rawPosts = Array.isArray(src.posts) ? src.posts : Array.isArray(src.items) ? src.items : [];
  const rawChannels = Array.isArray(src.channels) ? src.channels : [];

  const posts: FeedSearchPost[] = [];
  const seen = new Set<string>();
  for (const raw of rawPosts) {
    if (!isObj(raw)) continue;
    const id = firstString(raw.id, raw.messageId, raw.message_id, raw.postId, raw.post_id);
    if (!id || seen.has(id)) continue;
    const channel = normalizeChannel(raw.channel ?? raw.chat ?? raw.author, raw);
    const chatId = firstString(raw.chatId, raw.chat_id, raw.channelId, raw.channel_id, channel.id) ?? channel.id;
    const snippet = firstString(raw.snippet, raw.text, raw.preview, raw.body) ?? '';
    if (!snippet) continue;
    seen.add(id);
    posts.push({
      id,
      chatId,
      channel,
      snippet,
      ...(firstString(raw.createdAt, raw.created_at, raw.date) ? { createdAt: firstString(raw.createdAt, raw.created_at, raw.date) } : {}),
      ...(firstBool(raw.subscribed, raw.isSubscribed, raw.is_subscribed) !== undefined
        ? { subscribed: firstBool(raw.subscribed, raw.isSubscribed, raw.is_subscribed) }
        : {}),
    });
  }

  const channels: FeedSearchChannel[] = [];
  const seenChannels = new Set<string>();
  for (const raw of rawChannels) {
    if (!isObj(raw)) continue;
    const id = firstString(raw.id, raw.chatId, raw.chat_id);
    const title = firstString(raw.title, raw.name, raw.username);
    if (!id || !title || seenChannels.has(id)) continue;
    seenChannels.add(id);
    const usernameRaw = firstString(raw.username, raw.handle)?.replace(/^@+/, '');
    channels.push({
      id,
      title,
      ...(usernameRaw ? { username: usernameRaw } : {}),
      ...(firstNumber(raw.subscribers, raw.subscribersCount, raw.subscribers_count, raw.membersCount) !== undefined
        ? {
            subscribers: firstNumber(
              raw.subscribers,
              raw.subscribersCount,
              raw.subscribers_count,
              raw.membersCount,
            ),
          }
        : {}),
      ...(firstBool(raw.subscribed, raw.isSubscribed, raw.is_subscribed) !== undefined
        ? { subscribed: firstBool(raw.subscribed, raw.isSubscribed, raw.is_subscribed) }
        : {}),
      ...(firstString(raw.snippet, raw.description) ? { snippet: firstString(raw.snippet, raw.description) } : {}),
      avatarRef: normalizeAvatarRef(raw.avatarRef ?? raw.avatar_ref ?? raw.avatar ?? raw.photo),
    });
  }

  return { posts, channels };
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
