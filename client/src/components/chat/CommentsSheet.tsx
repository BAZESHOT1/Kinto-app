/**
 * Обсуждение под постом канала — полноценная страница, а не нижний лист.
 *
 * Модель данных: Hub отдаёт `post_comments` под конкретным сообщением канала
 * плоским списком с метаданными ветки (parentCommentId/rootCommentId/depth/
 * repliesCount) и реакциями. Пост показываем карточкой сверху, комментарии
 * расшифровываем тем же серверным ключом чата; дерево любой глубины собирает
 * UI (показ до 8 уровней, отступ растёт до 4), узлы сворачиваются по одному,
 * а сортировка «Новые / Топ / Старые» переставляет каждый уровень.
 *
 * Реалтайм: Hub публикует `comment_added`/`comment_deleted`/`comment_reaction`;
 * диспетчер приложения инвалидирует кэш обсуждения, плюс страница обновляется
 * опросом `channelComments` (12 с) и по возврату в foreground; отправленный
 * комментарий вставляется в кэш сразу.
 */
import React from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView as RNKeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { KeyboardAvoidingView as KCKeyboardAvoidingView } from 'react-native-keyboard-controller';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../../theme/useTheme';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';
import { SkeletonBlock } from '../skeletons/Skeleton';
import { Wallpaper } from '../Wallpaper';
import { ReactorsSheet } from './ReactorsSheet';
import { useShellMetrics } from '../AppShell';
import { useStore } from '../../state/useStore';
import { syncKv } from '../../storage/kv';
import * as api from '../../data/api';
import { humanError, useChannelComments } from '../../data/queries';
import { decryptEnvelopeAuto, type ViewMessage } from '../../data/messaging';
import { encryptPayload, getServerChatKey, uploadEnvelope, type MessagePayload } from '../../data/chatkit';
import { fromB64u, storage } from '../../crypto/core';
import { CommentBubble } from './comments/CommentBubble';
import { CommentsComposer } from './comments/CommentsComposer';
import { PostCard } from './comments/PostCard';
import { DateChip, DiscussionStart, SortTabs, ThreadToggle } from './comments/Pills';
import {
  commentSearchText,
  commentsLabel,
  dayKey,
  dayLabel,
  flattenCommentTree,
  loadCommentBody,
  MAX_THREAD_INDENT,
  plural,
  type CommentBody,
  type CommentRow,
  type CommentSort,
  type CommentThreadItem,
  type ReplyTarget,
} from './comments/model';

export type { CommentRow } from './comments/model';

/** Один контроллер клавиатуры: KeyboardProvider в корне приложения. */
const Avoider: React.ComponentType<any> =
  Platform.OS === 'web' ? RNKeyboardAvoidingView : KCKeyboardAvoidingView;

/** Текст ошибки: русские сообщения ApiError + собственные понятные причины. */
function errorText(err: unknown): string {
  if (err instanceof api.ApiError) return humanError(err);
  if (err instanceof Error && err.message) return err.message;
  return humanError(err);
}

function CommentsSkeleton() {
  return (
    <View style={{ paddingHorizontal: 12, paddingTop: 8, gap: 14 }}>
      {[0, 1, 2].map((i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
          <SkeletonBlock width={32} height={32} radius={16} />
          <View style={{ flex: 1, gap: 6 }}>
            <SkeletonBlock width="42%" height={11} radius={5} />
            <SkeletonBlock width={i % 2 ? '88%' : '72%'} height={10} radius={5} />
          </View>
        </View>
      ))}
    </View>
  );
}

export function CommentsScreen({
  chatId,
  postId,
  onBack,
  onOpenChat,
}: {
  chatId: string;
  postId: string;
  onBack: () => void;
  /** Переход в сам чат (кнопки вложений/голосовых в композере). */
  onOpenChat?: () => void;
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
  const secretsOnly = chat?.encryption === 'e2e';

  const comments = useChannelComments(chatId, postId, Boolean(postId) && !secretsOnly);
  // Data-слой может добавить уже расшифрованный `text`; базовый тип Hub его не знает.
  const list = React.useMemo<CommentRow[]>(() => (comments.data ?? []) as CommentRow[], [comments.data]);

  // Пост уже в кэше ленты после перехода из чата; observer без fetch
  // перерисовывается на WS-патчи реакций/просмотров.
  const selectPost = React.useCallback(
    (rows: ViewMessage[] | undefined) => rows?.find((m) => m.id === postId || m.clientId === postId),
    [postId],
  );
  const feedPost = useQuery<ViewMessage[], Error, ViewMessage | undefined>({
    queryKey: ['messages', chatId],
    enabled: false,
    queryFn: () => qc.getQueryData<ViewMessage[]>(['messages', chatId]) ?? [],
    select: selectPost,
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
  const post = feedPost.data ?? postQuery.data ?? null;

  const roles = React.useMemo(
    () => new Map((chat?.members ?? []).map((member) => [member.userId, member.role])),
    [chat?.members],
  );

  /** Идентичность канала для комментариев админов «от имени канала». */
  const channelIdentity = React.useMemo(
    () => ({ title: chat?.title ?? 'Канал', avatar: chat?.avatar ?? null }),
    [chat?.title, chat?.avatar],
  );

  /* -------------------------------------------------------------- состояние -- */

  const [text, setText] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [reply, setReply] = React.useState<ReplyTarget | null>(null);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [bodies, setBodies] = React.useState<Record<string, string>>({});
  const [newCount, setNewCount] = React.useState(0);
  const [unreadId, setUnreadId] = React.useState<string | null>(null);
  const [reactors, setReactors] = React.useState<{ emoji?: string } | null>(null);
  /** Сортировка каждого уровня дерева: Новые / Топ / Старые. */
  const [sort, setSort] = React.useState<CommentSort>('old');
  /** Свёрнутые пользователем узлы: их поддеревья не попадают в плоский список. */
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  /** Ветки, развёрнутые дальше лимита глубины («Продолжить ветку»). */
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

  const listRef = React.useRef<FlashList<CommentThreadItem>>(null);
  const nearBottomRef = React.useRef(true);
  const newCountRef = React.useRef(0);
  const prevLenRef = React.useRef(0);
  const seenInitRef = React.useRef(false);
  const seenKey = `sg:comments-seen:${postId}`;

  const handleDecoded = React.useCallback((id: string, body: CommentBody) => {
    const value = commentSearchText(body);
    setBodies((prev) => (prev[id] === value ? prev : { ...prev, [id]: value }));
  }, []);

  // Поиск по тексту: расшифровываем недостающие комментарии фоном (общий кэш).
  React.useEffect(() => {
    const q = searchQuery.trim();
    if (!q) return undefined;
    let cancelled = false;
    for (const comment of list) {
      if (comment.text !== undefined) {
        handleDecoded(comment.id, { text: comment.text });
        continue;
      }
      if (bodies[comment.id] !== undefined) continue;
      void loadCommentBody(comment, chatId)
        .then((body) => {
          if (!cancelled) handleDecoded(comment.id, body);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
    // bodies намеренно не в зависимостях: догрузка не должна перезапускать проход.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, list, chatId, handleDecoded]);

  const filtered = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((comment) => {
      const author = comment.asChannel ? channelIdentity.title : comment.username;
      return (
        author.toLowerCase().includes(q) ||
        (bodies[comment.id] ?? comment.text ?? '').toLowerCase().includes(q)
      );
    });
  }, [list, searchQuery, bodies, channelIdentity.title]);

  const threadItems = React.useMemo<CommentThreadItem[]>(() => {
    // При активном поиске дерево не строим: плоские совпадения по всем строкам.
    if (searchQuery.trim()) {
      return filtered.map((comment) => ({
        key: comment.id,
        kind: 'comment' as const,
        comment,
        depth: 0,
        vdepth: 0,
        hasChildren: false,
        collapsed: false,
        hiddenReplies: 0,
      }));
    }
    return flattenCommentTree(list, { sort, collapsed, continued });
  }, [list, filtered, searchQuery, sort, collapsed, continued]);

  const count = comments.data ? Math.max(list.length, list[0]?.totalComments ?? 0) : post?.commentsCount ?? 0;

  // Первый непрочитанный: позиция по времени последнего открытия страницы.
  React.useEffect(() => {
    if (!list.length || seenInitRef.current || searchOpen) return;
    seenInitRef.current = true;
    let lastSeen = 0;
    try {
      lastSeen = syncKv.getNumber(seenKey, 0);
    } catch {
      lastSeen = 0;
    }
    const index = lastSeen ? list.findIndex((c) => Date.parse(c.createdAt) > lastSeen) : -1;
    if (index > 0) {
      const targetId = list[index].id;
      setUnreadId(targetId);
      setTimeout(() => {
        // В дереве строка может быть внутри свёрнутой ветки — тогда не скроллим.
        const displayIndex = threadItems.findIndex(
          (item) => item.kind === 'comment' && item.comment.id === targetId,
        );
        if (displayIndex < 0) return;
        try {
          listRef.current?.scrollToIndex({ index: displayIndex, animated: false, viewPosition: 0.15 });
        } catch {
          /* список ещё не разложен — остаёмся сверху */
        }
      }, 120);
    }
    try {
      syncKv.setNumber(seenKey, Date.parse(list[list.length - 1].createdAt) || Date.now());
    } catch {
      /* хранилище недоступно — непрочитанные просто не запомнятся */
    }
  }, [list, threadItems, seenKey, searchOpen]);

  // Новые комментарии из опроса: внизу следуем за лентой, иначе показываем пилюлю.
  React.useEffect(() => {
    const prev = prevLenRef.current;
    prevLenRef.current = list.length;
    if (prev === 0 || list.length <= prev || searchOpen) return;
    const diff = list.length - prev;
    if (nearBottomRef.current) {
      requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
    } else {
      newCountRef.current += diff;
      setNewCount(newCountRef.current);
    }
  }, [list.length, searchOpen]);

  const refetch = comments.refetch;
  React.useEffect(() => {
    if (!focused || secretsOnly) return undefined;
    const timer = setInterval(() => {
      if (useStore.getState().transportOnline) void refetch();
    }, 12_000);
    return () => clearInterval(timer);
  }, [focused, secretsOnly, refetch]);

  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refetch();
    });
    return () => sub.remove();
  }, [refetch]);

  const onScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    nearBottomRef.current = contentOffset.y + layoutMeasurement.height >= contentSize.height - 120;
    if (nearBottomRef.current && newCountRef.current) {
      newCountRef.current = 0;
      setNewCount(0);
    }
  }, []);

  /* --------------------------------------------------------- отправка/удаление -- */

  const patchCount = React.useCallback(
    (next: number) => {
      qc.setQueryData<ViewMessage[]>(['messages', chatId], (old) =>
        old ? old.map((m) => (m.id === postId ? { ...m, commentsCount: next } : m)) : old,
      );
      qc.setQueryData<ViewMessage | undefined>(['post-card', chatId, postId], (old) =>
        old ? { ...old, commentsCount: next } : old,
      );
    },
    [qc, chatId, postId],
  );

  /** Реакция на комментарий: оптимистичный патч кэша, затем сверка с Hub. */
  const toggleReaction = React.useCallback(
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

  async function onSend() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const keys = await storage.loadKeys();
      if (!keys) throw new Error('Нет ключей устройства');
      const freshChat = chat ?? (await api.api.getChat(chatId));
      if (freshChat.encryption === 'e2e') throw new Error('Обсуждения недоступны для секретных каналов');
      const { key, version } = await getServerChatKey(chatId);
      // Ветку хранит Hub (parentCommentId), но в тексте остаётся упоминание
      // автора (поймут все клиенты), а снимок цитаты едет рядом в payload.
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
        // Ветка: ответ привязан к конкретному комментарию на Hub.
        parentCommentId: reply?.commentId ?? null,
      });
      const row: CommentRow = {
        ...created,
        localBody: { text: body, ...(reply ? { reply } : {}) },
      };
      qc.setQueryData<CommentRow[]>(['comments', postId], (old) => (old ? [...old, row] : [row]));
      patchCount(list.length + 1);
      setText('');
      setReply(null);
      nearBottomRef.current = true;
      requestAnimationFrame(() => listRef.current?.scrollToEnd({ animated: true }));
      // Сверяем с сервером в фоне: это же снимает error-состояние после успешной отправки.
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
      // Hub удаляет ветку каскадом: убираем и ответы этого корня.
      qc.setQueryData<CommentRow[]>(['comments', postId], (old) =>
        old?.filter((c) => c.id !== comment.id && c.rootCommentId !== comment.id),
      );
      // Каскад Hub удаляет и ответы ветки (у корня repliesCount — вся ветка).
      patchCount(Math.max(0, list.length - 1 - (comment.repliesCount ?? 0)));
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

  const openChatHint = (what: string) =>
    pushToast({
      kind: 'info',
      message: `${what} отправляются в чате`,
      actionLabel: 'Открыть чат',
      action: onOpenChat ?? onBack,
    });

  const canSend = Boolean(text.trim()) && !sending && !secretsOnly;
  const countText =
    searchOpen && searchQuery.trim()
      ? `Найдено: ${filtered.length}`
      : count > 0
        ? commentsLabel(count)
        : 'Комментарии';

  /* ---------------------------------------------------------------- разметка -- */

  const header = (
    <View style={styles.header}>
      <Glass radius={999} fill={GLASS_FILL_BUTTON} intensity={64} style={styles.headerBtn}>
        <Pressable
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Назад"
          style={({ pressed }) => [styles.headerBtnPress, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="chevron-back" size={20} color={theme.textPrimary} />
        </Pressable>
      </Glass>
      <Glass radius={999} fill={GLASS_FILL_BUTTON} intensity={64} style={styles.countPill}>
        <Text style={[styles.countText, { color: theme.textPrimary }]} numberOfLines={1}>
          {countText}
        </Text>
      </Glass>
      {secretsOnly ? (
        <View style={styles.headerBtn} />
      ) : (
        <Glass radius={999} fill={GLASS_FILL_BUTTON} intensity={64} style={styles.headerBtn}>
          <Pressable
            onPress={() => {
              if (searchOpen) {
                setSearchQuery('');
              } else {
                newCountRef.current = 0;
                setNewCount(0);
              }
              setSearchOpen(!searchOpen);
            }}
            accessibilityRole="button"
            accessibilityLabel={searchOpen ? 'Закрыть поиск' : 'Поиск по комментариям'}
            style={({ pressed }) => [styles.headerBtnPress, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Ionicons name={searchOpen ? 'close' : 'search'} size={19} color={theme.textPrimary} />
          </Pressable>
        </Glass>
      )}
    </View>
  );

  const searchBar = searchOpen ? (
    <Glass radius={14} fill={GLASS_FILL_BUTTON} intensity={64} style={styles.searchPill}>
      <Ionicons name="search" size={16} color={theme.textDisabled} />
      <TextInput
        autoFocus
        value={searchQuery}
        onChangeText={setSearchQuery}
        placeholder="Поиск по комментариям"
        placeholderTextColor={theme.textSecondary}
        accessibilityLabel="Поиск по комментариям"
        style={[styles.searchInput, { color: theme.textPrimary }]}
        returnKeyType="search"
      />
      {searchQuery ? (
        <Pressable
          onPress={() => setSearchQuery('')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Очистить поиск"
        >
          <Ionicons name="close" size={15} color={theme.textSecondary} />
        </Pressable>
      ) : null}
    </Glass>
  ) : null;

  const empty = (
    <View style={styles.empty}>
      <Ionicons
        name={searchQuery ? 'search-outline' : 'chatbubbles-outline'}
        size={28}
        color={theme.textDisabled}
      />
      <Text style={{ color: theme.textSecondary, fontSize: 13.5, fontWeight: '600' }}>
        {searchQuery ? 'Ничего не найдено' : 'Пока нет комментариев'}
      </Text>
      <Text style={{ color: theme.textDisabled, fontSize: 12, textAlign: 'center' }}>
        {searchQuery
          ? 'Попробуйте другой запрос или имя автора.'
          : 'Напишите первым — обсуждение появится под постом.'}
      </Text>
    </View>
  );

  return (
    <View style={styles.root}>
      <Wallpaper image={chat?.background ?? null} bleed />
      <View style={[styles.page, { paddingTop: shell.paddingTop }]}>
        {header}
        {searchBar}
        {!searchOpen ? (
          <>
            {post?.createdAt ? <DateChip label={dayLabel(post.createdAt)} /> : null}
            <View style={styles.postWrap}>
              <PostCard
                post={post}
                chat={chat}
                chatId={chatId}
                loading={!post && (postQuery.isLoading || chatQuery.isLoading)}
                onReact={(emoji) => setReactors({ emoji })}
              />
            </View>
            <DiscussionStart />
            {list.length > 1 ? (
              <View style={styles.sortRow}>
                <SortTabs value={sort} onChange={setSort} />
              </View>
            ) : null}
          </>
        ) : null}

        <Avoider
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
          keyboardVerticalOffset={Platform.OS === 'web' ? 0 : Platform.OS === 'ios' ? 24 : 0}
          style={{ flex: 1 }}
        >
          {secretsOnly ? (
            <View style={styles.secret}>
              <Ionicons name="lock-closed" size={20} color={theme.warning} />
              <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18, flex: 1 }}>
                Обсуждения недоступны для секретных каналов.
              </Text>
            </View>
          ) : (
            <>
              <View style={{ flex: 1, minHeight: 0 }}>
                {comments.isLoading ? (
                  <CommentsSkeleton />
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
                        {
                          borderColor: theme.line,
                          backgroundColor: pressed ? theme.surfacePressed : theme.surface,
                        },
                      ]}
                    >
                      <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Повторить</Text>
                    </Pressable>
                  </View>
                ) : (
                  <FlashList
                    ref={listRef}
                    data={threadItems}
                    estimatedItemSize={92}
                    keyExtractor={(item) => item.key}
                    renderItem={({ item, index }) => {
                      if (item.kind === 'more') {
                        return (
                          <ThreadToggle
                            label={`Ещё ${item.hidden} ${plural(item.hidden, 'ответ', 'ответа', 'ответов')}`}
                            indent={Math.min(item.depth + 1, MAX_THREAD_INDENT) * 12 + 40}
                            onPress={() => toggleNode(item.nodeId)}
                          />
                        );
                      }
                      if (item.kind === 'continue') {
                        return (
                          <ThreadToggle
                            label={`Продолжить ветку · ${item.hidden}`}
                            icon="arrow-forward"
                            indent={Math.min(item.depth + 1, MAX_THREAD_INDENT) * 12 + 40}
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
                      const firstOfDay = prev
                        ? dayKey(prev.createdAt) !== dayKey(comment.createdAt)
                        : searchOpen || !post?.createdAt || dayKey(post.createdAt) !== dayKey(comment.createdAt);
                      return (
                        <CommentBubble
                          comment={comment}
                          chatId={chatId}
                          channel={channelIdentity}
                          role={roles.get(comment.userId)}
                          myUserId={myUserId}
                          myUsername={myUsername}
                          deleting={deletingId === comment.id}
                          dateLabel={firstOfDay ? dayLabel(comment.createdAt) : null}
                          unread={comment.id === unreadId}
                          searchQuery={searchQuery}
                          depth={item.depth}
                          vdepth={item.vdepth}
                          hasChildren={item.hasChildren}
                          collapsed={item.collapsed}
                          onDelete={confirmDelete}
                          onReply={handleReply}
                          onToggleReaction={toggleReaction}
                          onToggleCollapse={toggleNode}
                          onDecoded={handleDecoded}
                        />
                      );
                    }}
                    ListEmptyComponent={empty}
                    contentContainerStyle={styles.listContent}
                    onScroll={onScroll}
                    scrollEventThrottle={64}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                  />
                )}
                {newCount > 0 ? (
                  <Pressable
                    onPress={() => {
                      newCountRef.current = 0;
                      setNewCount(0);
                      listRef.current?.scrollToEnd({ animated: true });
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Показать новые комментарии"
                    style={[styles.newPill, { backgroundColor: theme.accent }]}
                  >
                    <Ionicons name="arrow-down" size={13} color={theme.onAccent} />
                    <Text style={{ color: theme.onAccent, fontSize: 12, fontWeight: '800' }}>
                      Новые · {newCount}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              <CommentsComposer
                text={text}
                onChangeText={setText}
                onSend={() => void onSend()}
                sending={sending}
                canSend={canSend}
                myUsername={myUsername}
                reply={reply}
                onCancelReply={() => setReply(null)}
                onAttach={() => openChatHint('Вложения')}
                onMic={() => openChatHint('Голосовые')}
                bottomInset={shell.insets.bottom}
              />
            </>
          )}
        </Avoider>
      </View>

      <ReactorsSheet
        visible={Boolean(reactors)}
        chatId={chatId}
        messageId={postId}
        emoji={reactors?.emoji}
        onClose={() => setReactors(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  page: { flex: 1, width: '100%', maxWidth: 760, alignSelf: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 6,
  },
  headerBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerBtnPress: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  countPill: { flex: 1, height: 36, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14 },
  countText: { fontSize: 13.5, fontWeight: '800' },
  searchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 12,
    marginBottom: 4,
    paddingHorizontal: 12,
    minHeight: 40,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 7 },
  postWrap: { paddingHorizontal: 12, paddingTop: 2 },
  listContent: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 20 },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 30, paddingHorizontal: 18 },
  state: { alignItems: 'center', gap: 8, paddingVertical: 26, paddingHorizontal: 18 },
  retry: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },
  sortRow: { paddingHorizontal: 12, paddingTop: 2, paddingBottom: 4 },
  secret: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 26, paddingHorizontal: 16 },
  newPill: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
});
