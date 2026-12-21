/**
 * Обсуждение поста внутри «Ленты» (в отличие от страницы в чате).
 *
 * Layout в духе Telegram/Reddit, но плоский:
 *  - компактная карточка поста сверху (текст/медиа/опрос/реакции);
 *  - плоский список комментариев: аватар, имя, время, текст, цитата ответа;
 *  - действия строки «Ответить» и удаление своих/модерируемых;
 *  - композер текста (Hub принимает в комментариях только текст);
 *  - назад в ленту, без ухода в чат канала.
 *
 * Данные те же, что у страницы в чате: useChannelComments + те же helper'ы
 * расшифровки/отправки (model.loadCommentBody, getServerChatKey,
 * encryptPayload/uploadEnvelope). Каналы всегда серверные: E2E здесь нет.
 */
import React from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  KeyboardAvoidingView as RNKeyboardAvoidingView,
} from 'react-native';
import { KeyboardAvoidingView as KCKeyboardAvoidingView } from 'react-native-keyboard-controller';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useTheme } from '../../theme/useTheme';
import { useShellMetrics } from '../AppShell';
import { Avatar } from '../Avatar';
import { useStore } from '../../state/useStore';
import * as api from '../../data/api';
import { humanError, useChannelComments } from '../../data/queries';
import { decryptEnvelopeAuto, type ViewMessage } from '../../data/messaging';
import { encryptPayload, getServerChatKey, uploadEnvelope, type MessagePayload } from '../../data/chatkit';
import { fromB64u, storage } from '../../crypto/core';
import { CommentsComposer } from '../chat/comments/CommentsComposer';
import { CommentReactions } from '../chat/comments/CommentReactions';
import { OpBadge, RoleBadge, SortTabs, ThreadLines, ThreadToggle } from '../chat/comments/Pills';
import { roleColor } from '../chat/roles';
import {
  commentsLabel,
  dayKey,
  dayLabel,
  displayCommentText,
  flattenCommentTree,
  fmtTime,
  loadCommentBody,
  MAX_THREAD_INDENT,
  peekCommentBody,
  plural,
  type CommentBody,
  type CommentRow,
  type CommentSort,
  type CommentThreadItem,
  type ReplyTarget,
} from '../chat/comments/model';
import { FeedReactions } from './FeedReactions';
import { formatCount } from './feedFormat';
import {
  FEED_QUERY_KEY,
  optimisticToggleReaction,
  patchFeedCommentsCount,
  patchFeedReactions,
  readFeedPost,
} from './feedQuery';
import type { FeedPage, FeedPost } from './feedTypes';

/** Один контроллер клавиатуры: KeyboardProvider в корне приложения. */
const Avoider: React.ComponentType<any> =
  Platform.OS === 'web' ? RNKeyboardAvoidingView : KCKeyboardAvoidingView;

const MEDIA_LABEL: Record<string, string> = {
  image: 'Фото',
  photo: 'Фото',
  picture: 'Фото',
  album: 'Альбом',
  gif: 'GIF',
  sticker: 'Стикер',
  video: 'Видео',
  media: 'Медиа',
  file: 'Файл',
  audio: 'Аудио',
  voice: 'Голосовое',
  document: 'Документ',
};

function mediaLabel(kind?: string): string | undefined {
  if (!kind) return undefined;
  return MEDIA_LABEL[kind] ?? 'Вложение';
}

function mimeLabel(mime?: string): string | undefined {
  const value = (mime ?? '').toLowerCase();
  if (value.startsWith('image/')) return 'Фото';
  if (value.startsWith('video/')) return 'Видео';
  if (value.startsWith('audio/')) return 'Аудио';
  if (value) return 'Файл';
  return undefined;
}

function errorText(err: unknown): string {
  if (err instanceof api.ApiError) return humanError(err);
  if (err instanceof Error && err.message) return err.message;
  return humanError(err);
}

/** Тело комментария с ленивой расшифровкой и общим кэшем по objectId. */
function useCommentBody(comment: CommentRow, chatId: string): CommentBody | null {
  const [body, setBody] = React.useState<CommentBody | null>(() => peekCommentBody(comment));

  React.useEffect(() => {
    let cancelled = false;
    const known = peekCommentBody(comment);
    if (known !== null) {
      setBody(known);
      return undefined;
    }
    setBody(null);
    void loadCommentBody(comment, chatId)
      .then((value) => {
        if (!cancelled) setBody(value);
      })
      .catch(() => {
        if (!cancelled) setBody(null);
      });
    return () => {
      cancelled = true;
    };
    // Строка пересоздаётся при рефетче: слушаем поля, а не идентичность объекта.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comment.id, comment.text, comment.objectId, comment.nonce, comment.header, chatId]);

  return body;
}

/** Компактная карточка поста: из кэша ленты или из расшифрованного сообщения. */
function PostHead({
  post,
  message,
  chatTitle,
  chatAvatar,
  loading,
  onOpenChannel,
  onToggleReaction,
}: {
  post?: FeedPost;
  message?: ViewMessage | null;
  chatTitle?: string;
  chatAvatar?: api.AvatarInfo | null;
  loading?: boolean;
  onOpenChannel: () => void;
  /** Реакция на пост: доступна только подписчикам канала. */
  onToggleReaction?: (emoji: string) => void;
}) {
  const theme = useTheme();
  const name = post?.channel.name ?? chatTitle ?? message?.senderUsername ?? 'Канал';
  const avatar = post?.channel.avatarRef ?? chatAvatar ?? null;
  const text = post?.text ?? message?.text;
  const caption = post?.caption ?? message?.caption;
  const poll = post?.poll?.question;
  const createdAt = post?.createdAt ?? message?.createdAt;
  const media = mediaLabel(post?.media?.kind) ?? mimeLabel(message?.file?.mime);
  const label = createdAt ? dayLabel(createdAt) : '';

  return (
    <View style={[styles.postCard, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      <View style={styles.postHeadRow}>
        <Avatar name={name} avatar={avatar} size={36} squircle hasModule={false} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.postNameRow}>
            <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '800', flexShrink: 1 }}>
              {name}
            </Text>
            {post?.channel.subscribed === true ? (
              <Ionicons name="checkmark-circle" size={13} color={theme.accent} style={{ opacity: 0.55 }} />
            ) : null}
          </View>
          <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5 }}>
            {[label, post?.commentsCount ? commentsLabel(post.commentsCount) : null].filter(Boolean).join(' · ') || 'Пост канала'}
          </Text>
        </View>
        <Pressable
          onPress={onOpenChannel}
          accessibilityRole="button"
          accessibilityLabel="Открыть канал"
          hitSlop={8}
          style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
        >
          <Ionicons name="open-outline" size={17} color={theme.textSecondary} />
        </Pressable>
      </View>
      {text ? (
        <Text numberOfLines={7} style={{ color: theme.textPrimary, fontSize: 14.5, lineHeight: 20 }} selectable>
          {text}
        </Text>
      ) : null}
      {poll && poll !== text ? (
        <View style={[styles.postChip, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
          <Ionicons name="stats-chart-outline" size={14} color={theme.accent} />
          <Text numberOfLines={2} style={{ flex: 1, color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>
            {poll}
          </Text>
        </View>
      ) : null}
      {media ? (
        <View style={[styles.postChip, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
          <Ionicons name="attach-outline" size={14} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>{media}</Text>
        </View>
      ) : null}
      {caption ? (
        <Text numberOfLines={4} style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }} selectable>
          {caption}
        </Text>
      ) : null}
      {post && (post.reactions.length || post.channel.subscribed === true) ? (
        <FeedReactions
          reactions={post.reactions}
          total={post.reactionsTotal}
          onToggle={post.channel.subscribed === true ? onToggleReaction : undefined}
        />
      ) : null}
      {post?.views !== undefined ? (
        <View style={styles.postViews} accessibilityLabel={`Просмотры: ${post.views}`}>
          <Ionicons name="eye-outline" size={13} color={theme.textDisabled} />
          <Text style={{ color: theme.textDisabled, fontSize: 11, fontWeight: '600' }}>{formatCount(post.views)}</Text>
        </View>
      ) : null}
      {!post && !message && loading ? (
        <View style={styles.postLoading}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Загружаем пост…</Text>
        </View>
      ) : null}
    </View>
  );
}

const FeedCommentRow = React.memo(function FeedCommentRow({
  comment,
  chatId,
  channel,
  role,
  myUserId,
  myUsername,
  dateLabel,
  deleting,
  vdepth,
  hasChildren,
  collapsed,
  onToggleCollapse,
  onDelete,
  onReply,
  onToggleReaction,
}: {
  comment: CommentRow;
  chatId: string;
  /** Идентичность канала: админы подписываются каналом, а не личным ником. */
  channel?: { title: string; avatar?: api.AvatarInfo | null } | null;
  role?: string | null;
  myUserId: string;
  myUsername: string;
  dateLabel?: string | null;
  deleting: boolean;
  /** Визуальная глубина: число линий ветки слева. */
  vdepth: number;
  hasChildren: boolean;
  collapsed: boolean;
  onToggleCollapse: (id: string) => void;
  onDelete: (comment: CommentRow) => void;
  onReply: (comment: CommentRow, body: string) => void;
  onToggleReaction: (comment: CommentRow, emoji: string) => void;
}) {
  const theme = useTheme();
  const body = useCommentBody(comment, chatId);
  const mine = comment.userId === myUserId || comment.username === myUsername;
  const removable = comment.canDelete ?? mine;
  const asChannel = Boolean(comment.asChannel && channel?.title);
  const authorName = asChannel ? channel!.title : comment.username || 'Участник';
  const authorAvatar = asChannel ? channel!.avatar : undefined;
  const nameColor = asChannel
    ? theme.textPrimary
    : mine
      ? theme.accent
      : role && role !== 'member'
        ? roleColor(theme, role)
        : theme.textPrimary;

  return (
    <View>
      {dateLabel ? (
        <View style={styles.dayRow}>
          <View style={[styles.dayLine, { backgroundColor: theme.line }]} />
          <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '700' }}>{dateLabel}</Text>
          <View style={[styles.dayLine, { backgroundColor: theme.line }]} />
        </View>
      ) : null}
      <View style={styles.commentRow}>
        <ThreadLines depth={vdepth} />
        <Avatar name={authorName} avatar={authorAvatar} size={30} hasModule={false} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.commentHead}>
            {hasChildren ? (
              <Pressable
                onPress={() => onToggleCollapse(comment.id)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={collapsed ? 'Развернуть ответы' : 'Свернуть ответы'}
                style={({ pressed }) => [{ opacity: pressed ? 0.55 : 1 }]}
              >
                <Ionicons
                  name={collapsed ? 'chevron-forward' : 'chevron-down'}
                  size={12}
                  color={theme.textSecondary}
                />
              </Pressable>
            ) : null}
            <Text numberOfLines={1} style={{ color: nameColor, fontSize: 12.5, fontWeight: '800', flexShrink: 1 }}>
              {authorName}
            </Text>
            {asChannel ? (
              <Ionicons name="megaphone-outline" size={11} color={theme.accent} />
            ) : (
              <RoleBadge role={role} />
            )}
            {comment.isPostAuthor ? <OpBadge /> : null}
            <Text style={{ color: theme.textDisabled, fontSize: 10.5, fontWeight: '600' }}>
              {fmtTime(comment.createdAt)}
            </Text>
          </View>
          {body?.reply ? (
            <View style={[styles.quote, { backgroundColor: theme.surfacePressed, borderColor: theme.line }]}>
              <View style={[styles.quoteBar, { backgroundColor: theme.accent }]} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: theme.accent, fontSize: 11, fontWeight: '800' }}>
                  @{body.reply.username}
                </Text>
                <Text numberOfLines={2} style={{ color: theme.textSecondary, fontSize: 12 }}>
                  {body.reply.text || '…'}
                </Text>
              </View>
            </View>
          ) : null}
          <Text style={{ color: theme.textPrimary, fontSize: 14, lineHeight: 19, marginTop: 1 }}>
            {body ? displayCommentText(body) : '…'}
          </Text>
          <CommentReactions
            reactions={comment.reactions ?? []}
            onToggle={(emoji) => onToggleReaction(comment, emoji)}
          />
          <View style={styles.commentActions}>
            <Pressable
              onPress={() => onReply(comment, body?.text ?? '')}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Ответить ${authorName}`}
              style={({ pressed }) => [styles.actionBtn, { opacity: pressed ? 0.55 : 1 }]}
            >
              <Ionicons name="arrow-undo-outline" size={12} color={theme.textSecondary} />
              <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>Ответить</Text>
            </Pressable>
            {removable ? (
              <Pressable
                onPress={() => onDelete(comment)}
                disabled={deleting}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Удалить комментарий"
                style={({ pressed }) => [styles.actionBtn, { opacity: deleting ? 0.5 : pressed ? 0.55 : 1 }]}
              >
                {deleting ? (
                  <ActivityIndicator size="small" color={theme.danger} />
                ) : (
                  <Ionicons name="trash-outline" size={12} color={theme.textDisabled} />
                )}
              </Pressable>
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
});

export function FeedCommentsScreen({
  chatId,
  postId,
  onBack,
  onOpenChat,
}: {
  chatId: string;
  postId: string;
  onBack: () => void;
  onOpenChat: () => void;
}) {
  const theme = useTheme();
  const shell = useShellMetrics();
  const qc = useQueryClient();
  const focused = useIsFocused();
  const pushToast = useStore((s) => s.pushToast);
  const myUsername = useStore((s) => s.session?.username ?? '');
  const myUserId = useStore((s) => s.session?.userId ?? '');

  /* ------------------------------------------------------------- данные -- */

  const chatQuery = useQuery({
    queryKey: ['chat', chatId],
    queryFn: () => api.api.getChat(chatId),
    staleTime: 30_000,
    enabled: Boolean(chatId),
  });
  const chat = chatQuery.data ?? null;
  // Читать и писать комментарии Hub разрешает только участникам канала.
  // Лента показывает и посты неподписанных каналов, поэтому честно закрываем
  // обсуждение вместо 403-ошибки в списке.
  const member = chat?.myRole != null;
  const commentsLocked = chatQuery.isSuccess && !member;

  const comments = useChannelComments(chatId, postId, Boolean(postId) && member);
  const list = React.useMemo<CommentRow[]>(() => (comments.data ?? []) as CommentRow[], [comments.data]);

  // Пост из уже загруженной ленты: карточка сверху без сетевого запроса.
  const feedPost = useQuery<InfiniteData<FeedPage, string>, Error, FeedPost | undefined>({
    queryKey: FEED_QUERY_KEY,
    enabled: false,
    queryFn: () => qc.getQueryData<InfiniteData<FeedPage, string>>(FEED_QUERY_KEY) ?? { pages: [], pageParams: [] },
    select: (data) => data.pages.flatMap((page) => page.posts).find((post) => post.id === postId),
  });

  // Прямая ссылка/перезагрузка web: кэша ленты нет — читаем один конверт.
  const postQuery = useQuery({
    queryKey: ['post-card', chatId, postId],
    enabled: Boolean(chat) && Boolean(postId) && !feedPost.data,
    staleTime: 20_000,
    queryFn: async () => {
      if (!chat) throw new Error('Чат не загружен');
      const envelope = await api.api.getMessage(chatId, postId);
      return decryptEnvelopeAuto(envelope, chat, myUsername);
    },
  });
  const postMessage = postQuery.data ?? null;

  const roles = React.useMemo(
    () => new Map((chat?.members ?? []).map((member) => [member.userId, member.role])),
    [chat],
  );

  /** Идентичность канала для комментариев админов «от имени канала». */
  const channelIdentity = React.useMemo(
    () => ({
      title: chat?.title ?? feedPost.data?.channel.name ?? 'Канал',
      avatar: chat?.avatar ?? feedPost.data?.channel.avatarRef ?? null,
    }),
    [chat?.title, chat?.avatar, feedPost.data?.channel.name, feedPost.data?.channel.avatarRef],
  );

  /* --------------------------------------------------------- состояние -- */

  const [text, setText] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [reply, setReply] = React.useState<ReplyTarget | null>(null);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  /** Сортировка каждого уровня дерева: Новые / Топ / Старые. */
  const [sort, setSort] = React.useState<CommentSort>('old');
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const [continued, setContinued] = React.useState<Set<string>>(() => new Set());

  const toggleNode = React.useCallback((id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const continueThread = React.useCallback((nodeId: string) => {
    setContinued((prev) => {
      if (prev.has(nodeId)) return prev;
      const next = new Set(prev);
      next.add(nodeId);
      return next;
    });
  }, []);

  const count = comments.data
    ? Math.max(list.length, list[0]?.totalComments ?? 0)
    : feedPost.data?.commentsCount ?? 0;
  // Для патча счётчика берём максимум: API комментариев может отдать меньше
  // строк (лимит 500), чем реально насчитал Hub.
  const baseCount = Math.max(list.length, feedPost.data?.commentsCount ?? 0);

  // Плоский список дерева: тот же flatten, что и на странице в чате.
  const threadItems = React.useMemo<CommentThreadItem[]>(
    () => flattenCommentTree(list, { sort, collapsed, continued }),
    [list, sort, collapsed, continued],
  );

  const refetch = comments.refetch;

  /**
   * Реакция на комментарий: оптимистичный патч кэша, затем сверка с Hub.
   * Повторный тап по «моей» реакции снимает её (DELETE), иначе ставит (POST).
   */
  const toggleCommentReaction = React.useCallback(
    (comment: CommentRow, emoji: string) => {
      const mine = (comment.reactions ?? []).some((r) => r.emoji === emoji && r.mine);
      qc.setQueryData<CommentRow[]>(['comments', postId], (old) =>
        old?.map((row) => {
          if (row.id !== comment.id) return row;
          const reactions = row.reactions ?? [];
          const existing = reactions.find((r) => r.emoji === emoji);
          const next = mine
            ? existing && existing.count > 1
              ? reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count - 1, mine: false } : r))
              : reactions.filter((r) => r.emoji !== emoji)
            : existing
              ? reactions.map((r) => (r.emoji === emoji ? { ...r, count: r.count + 1, mine: true } : r))
              : [...reactions, { emoji, count: 1, mine: true }];
          return { ...row, reactions: next };
        }),
      );
      const request = mine
        ? api.api.removeChannelCommentReaction(chatId, postId, comment.id, emoji)
        : api.api.addChannelCommentReaction(chatId, postId, comment.id, emoji);
      void request
        .then((reactions) => {
          qc.setQueryData<CommentRow[]>(['comments', postId], (old) =>
            old?.map((row) => (row.id === comment.id ? { ...row, reactions } : row)),
          );
        })
        .catch(() => {
          // Откат к серверу: следующий опрос вернёт настоящее состояние.
          void refetch();
        });
    },
    [qc, chatId, postId, refetch],
  );

  /** Реакция на сам пост: тот же PUT /reactions, что у сообщений (toggle). */
  const togglePostReaction = React.useCallback(
    (emoji: string) => {
      const post = feedPost.data;
      if (!post) return;
      // Свежая версия из кэша ленты: быстрые тапы не решают toggle по старому.
      const current = readFeedPost(qc, post.id) ?? post;
      const mine = current.reactions.some((r) => r.emoji === emoji && r.mine);
      const optimistic = optimisticToggleReaction(current.reactions, emoji, mine);
      patchFeedReactions(qc, post.id, optimistic.reactions, optimistic.total);
      void api.api
        .setReaction(post.chatId, post.id, emoji)
        .then((reactions) => {
          const total = reactions.reduce((sum, r) => sum + r.count, 0);
          patchFeedReactions(qc, post.id, reactions, total);
        })
        .catch(() => {
          // Откат одной карточки, а не всей ленты: инвалидация перестроила бы
          // список и сдвинула место чтения. Возвращаем состояние до патча.
          patchFeedReactions(
            qc,
            post.id,
            current.reactions,
            current.reactionsTotal ?? current.reactions.reduce((sum, r) => sum + r.count, 0),
          );
        });
    },
    [qc, feedPost.data],
  );

  React.useEffect(() => {
    if (!focused) return undefined;
    const timer = setInterval(() => {
      if (useStore.getState().transportOnline) void refetch();
    }, 12_000);
    return () => clearInterval(timer);
  }, [focused, refetch]);

  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refetch();
    });
    return () => sub.remove();
  }, [refetch]);

  /* ------------------------------------------------------- отправка -- */

  async function onSend() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const keys = await storage.loadKeys();
      if (!keys) throw new Error('Нет ключей устройства');
      const { key, version } = await getServerChatKey(chatId);
      // Ветку хранит Hub (parentCommentId), но упоминание в тексте + снимок
      // цитаты рядом в payload понимают и старые клиенты.
      const payloadText = reply ? `@${reply.username}, ${body}` : body;
      const payload = {
        text: payloadText,
        ...(reply ? { reply: { username: reply.username, text: reply.text } } : {}),
      };
      const { ciphertext, nonce } = await encryptPayload(key, payload as MessagePayload);
      const uploaded = await uploadEnvelope(fromB64u(ciphertext));
      const created = await api.api.createChannelComment(chatId, postId, {
        objectId: uploaded.objectId,
        nonce,
        header: { scheme: 'server', keyVersion: version, nonce },
        parentCommentId: reply?.commentId ?? null,
      });
      const row: CommentRow = { ...created, localBody: { text: body, ...(reply ? { reply } : {}) } };
      qc.setQueryData<CommentRow[]>(['comments', postId], (old) => (old ? [...old, row] : [row]));
      patchFeedCommentsCount(qc, postId, baseCount + 1);
      setText('');
      setReply(null);
      void refetch();
      pushToast({ kind: 'success', message: 'Комментарий отправлен' });
    } catch (error) {
      pushToast({ kind: 'error', message: errorText(error) });
    } finally {
      setSending(false);
    }
  }

  async function doDelete(comment: CommentRow) {
    setDeletingId(comment.id);
    try {
      await api.api.deleteChannelComment(chatId, postId, comment.id);
      qc.setQueryData<CommentRow[]>(['comments', postId], (old) => old?.filter((item) => item.id !== comment.id));
      patchFeedCommentsCount(qc, postId, Math.max(0, baseCount - 1));
      void refetch();
      pushToast({ kind: 'success', message: 'Комментарий удалён' });
    } catch (error) {
      pushToast({ kind: 'error', message: errorText(error) });
    } finally {
      setDeletingId(null);
    }
  }

  const doDeleteRef = React.useRef<(comment: CommentRow) => Promise<void>>(async () => undefined);
  doDeleteRef.current = doDelete;

  const confirmDelete = React.useCallback((comment: CommentRow) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (window.confirm('Удалить комментарий?')) void doDeleteRef.current(comment);
      return;
    }
    Alert.alert('Удалить комментарий?', 'Он исчезнет из обсуждения без возможности восстановления.', [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Удалить', style: 'destructive', onPress: () => void doDeleteRef.current(comment) },
    ]);
  }, []);

  const handleReply = React.useCallback(
    (comment: CommentRow, body: string) => {
      // Цитата подписывается тем же именем, что видно в строке: у админа — канал.
      const username = comment.asChannel ? channelIdentity.title : comment.username;
      setReply({ username, text: body, commentId: comment.id });
    },
    [channelIdentity.title],
  );

  const openChannel = React.useCallback(() => onOpenChat(), [onOpenChat]);

  /* ---------------------------------------------------------- разметка -- */

  const countText = count > 0 ? commentsLabel(count) : 'Комментарии';

  const header = (
    <View style={styles.header}>
      <Pressable
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel="Назад в ленту"
        hitSlop={6}
        style={({ pressed }) => [
          styles.headerBtn,
          { backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <Ionicons name="chevron-back" size={20} color={theme.textPrimary} />
      </Pressable>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 18, fontWeight: '800' }}>
          Комментарии
        </Text>
        <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5 }}>
          {countText}
        </Text>
      </View>
      <Pressable
        onPress={onOpenChat}
        accessibilityRole="button"
        accessibilityLabel="Открыть канал"
        hitSlop={6}
        style={({ pressed }) => [
          styles.headerBtn,
          { backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <Ionicons name="chatbubble-ellipses-outline" size={19} color={theme.textPrimary} />
      </Pressable>
    </View>
  );

  const listHeader = (
    <View style={{ gap: 10, paddingBottom: 4 }}>
      <PostHead
        post={feedPost.data}
        message={postMessage}
        chatTitle={chat?.title}
        chatAvatar={chat?.avatar ?? null}
        loading={chatQuery.isLoading || postQuery.isLoading}
        onOpenChannel={openChannel}
        onToggleReaction={togglePostReaction}
      />
      <View style={styles.discussion}>
        <View style={[styles.dayLine, { backgroundColor: theme.line }]} />
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>Обсуждение</Text>
        <View style={[styles.dayLine, { backgroundColor: theme.line }]} />
      </View>
      {list.length > 1 ? <SortTabs value={sort} onChange={setSort} /> : null}
    </View>
  );

  const empty = chatQuery.isLoading ? (
    <View style={styles.state}>
      <ActivityIndicator size="small" color={theme.accent} />
    </View>
  ) : commentsLocked ? (
    <View style={styles.state}>
      <Ionicons name="lock-closed-outline" size={28} color={theme.textDisabled} />
      <Text style={{ color: theme.textSecondary, fontSize: 13.5, fontWeight: '600', textAlign: 'center' }}>
        Обсуждение доступно участникам канала
      </Text>
      <Text style={{ color: theme.textDisabled, fontSize: 12, textAlign: 'center' }}>
        Подпишитесь на канал, чтобы читать и писать комментарии.
      </Text>
      <Pressable
        onPress={onOpenChat}
        accessibilityRole="button"
        accessibilityLabel="Открыть канал"
        style={({ pressed }) => [
          styles.retry,
          { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface },
        ]}
      >
        <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Открыть канал</Text>
      </Pressable>
    </View>
  ) : chatQuery.isError ? (
    <View style={styles.state}>
      <Text style={{ color: theme.danger, fontSize: 13, textAlign: 'center' }}>
        {errorText(chatQuery.error)}
      </Text>
      <Pressable
        onPress={() => void chatQuery.refetch()}
        accessibilityRole="button"
        accessibilityLabel="Повторить загрузку канала"
        style={({ pressed }) => [
          styles.retry,
          { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface },
        ]}
      >
        <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Повторить</Text>
      </Pressable>
    </View>
  ) : comments.isLoading ? (
    <View style={styles.state}>
      <ActivityIndicator size="small" color={theme.accent} />
    </View>
  ) : comments.isError ? (
    <View style={styles.state}>
      <Text style={{ color: theme.danger, fontSize: 13, textAlign: 'center' }}>
        {errorText(comments.error)}
      </Text>
      <Pressable
        onPress={() => void refetch()}
        accessibilityRole="button"
        accessibilityLabel="Повторить загрузку комментариев"
        style={({ pressed }) => [
          styles.retry,
          { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface },
        ]}
      >
        <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Повторить</Text>
      </Pressable>
    </View>
  ) : (
    <View style={styles.state}>
      <Ionicons name="chatbubbles-outline" size={28} color={theme.textDisabled} />
      <Text style={{ color: theme.textSecondary, fontSize: 13.5, fontWeight: '600' }}>Пока нет комментариев</Text>
      <Text style={{ color: theme.textDisabled, fontSize: 12, textAlign: 'center' }}>
        Напишите первым — обсуждение появится под постом.
      </Text>
    </View>
  );

  return (
    <View style={styles.root}>
      {header}
      <Avoider
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
        keyboardVerticalOffset={Platform.OS === 'web' ? 0 : Platform.OS === 'ios' ? 24 : 0}
        style={{ flex: 1 }}
      >
        <FlashList
          data={threadItems}
          estimatedItemSize={96}
          keyExtractor={(item) => item.key}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={empty}
          renderItem={({ item, index }) => {
            if (item.kind === 'more') {
              return (
                <ThreadToggle
                  label={`Ещё ${item.hidden} ${plural(item.hidden, 'ответ', 'ответа', 'ответов')}`}
                  indent={Math.min(item.depth + 1, MAX_THREAD_INDENT) * 12 + 38}
                  onPress={() => toggleNode(item.nodeId)}
                />
              );
            }
            if (item.kind === 'continue') {
              return (
                <ThreadToggle
                  label={`Продолжить ветку · ${item.hidden}`}
                  icon="arrow-forward"
                  indent={Math.min(item.depth + 1, MAX_THREAD_INDENT) * 12 + 38}
                  onPress={() => continueThread(item.nodeId)}
                />
              );
            }
            if (item.kind === 'truncated') {
              return (
                <ThreadToggle
                  label={`Ещё ${item.hidden} ${plural(item.hidden, 'ответ', 'ответа', 'ответов')}`}
                  icon="refresh-outline"
                  indent={16}
                  onPress={() => void refetch()}
                />
              );
            }
            const comment = item.comment;
            // Предыдущий показанный комментарий: чип даты не дублируется.
            let prev: CommentRow | undefined;
            for (let i = index - 1; i >= 0; i -= 1) {
              const before = threadItems[i];
              if (before.kind === 'comment') {
                prev = before.comment;
                break;
              }
            }
            const firstOfDay = prev ? dayKey(prev.createdAt) !== dayKey(comment.createdAt) : true;
            return (
              <FeedCommentRow
                comment={comment}
                chatId={chatId}
                channel={channelIdentity}
                role={roles.get(comment.userId)}
                myUserId={myUserId}
                myUsername={myUsername}
                dateLabel={firstOfDay ? dayLabel(comment.createdAt) : null}
                deleting={deletingId === comment.id}
                vdepth={item.vdepth}
                hasChildren={item.hasChildren}
                collapsed={item.collapsed}
                onToggleCollapse={toggleNode}
                onDelete={confirmDelete}
                onReply={handleReply}
                onToggleReaction={toggleCommentReaction}
              />
            );
          }}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        />
        {!commentsLocked && !chatQuery.isLoading && !chatQuery.isError ? (
          <CommentsComposer
            text={text}
            onChangeText={setText}
            onSend={() => void onSend()}
            sending={sending}
            canSend={Boolean(text.trim()) && !sending}
            myUsername={myUsername}
            reply={reply}
            onCancelReply={() => setReply(null)}
            onAttach={onOpenChat}
            onMic={onOpenChat}
            bottomInset={shell.insets.bottom}
          />
        ) : null}
      </Avoider>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 8,
  },
  headerBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listContent: { paddingHorizontal: 12, paddingBottom: 16 },
  postCard: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 8,
  },
  postHeadRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  postNameRow: { flexDirection: 'row', alignItems: 'center', gap: 4, minWidth: 0 },
  postViews: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  postChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 7,
  },
  postLoading: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  discussion: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4, paddingHorizontal: 4 },
  dayRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 2 },
  dayLine: { flex: 1, height: StyleSheet.hairlineWidth },
  commentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 6, paddingHorizontal: 2 },
  commentHead: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  quote: {
    flexDirection: 'row',
    gap: 7,
    borderRadius: 9,
    borderWidth: 1,
    paddingRight: 7,
    paddingVertical: 5,
    marginTop: 3,
    overflow: 'hidden',
  },
  quoteBar: { width: 3, alignSelf: 'stretch', borderRadius: 2, marginLeft: 1 },
  commentActions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 3 },
  actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 18 },
  state: { alignItems: 'center', gap: 6, paddingVertical: 30, paddingHorizontal: 18 },
  retry: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },
});
