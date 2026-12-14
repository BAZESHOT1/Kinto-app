/**
 * Обсуждение под постом канала.
 *
 * Комментарии живут отдельно от ленты канала: список приходит из data-слоя
 * (`channelComments`), текст расшифровывается тем же серверным ключом чата.
 * Отправка повторяет путь сообщения: encryptPayload → uploadEnvelope → Hub.
 * Если data-слой ещё не содержит хуков, используется локальный фолбэк на api.
 */
import React from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView as RNKeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { KeyboardAvoidingView as KCKeyboardAvoidingView } from 'react-native-keyboard-controller';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../../theme/useTheme';
import { motion } from '../../theme/motion';
import { useReducedMotion } from '../useReducedMotion';
import { Avatar } from '../Avatar';
import { SkeletonBlock } from '../skeletons/Skeleton';
import * as api from '../../data/api';
import * as queries from '../../data/queries';
import { humanError } from '../../data/queries';
import { decryptPayload, downloadObject, encryptPayload, getServerChatKey, uploadEnvelope } from '../../data/chatkit';
import { fromB64u, storage, toB64 } from '../../crypto/core';
import { useStore } from '../../state/useStore';

/** Комментарий в том виде, в котором его отдаёт data-слой. */
export interface ChannelComment {
  id: string;
  messageId: string;
  userId: string;
  username: string;
  createdAt: string;
  objectId?: string | null;
  nonce?: string;
  header?: unknown;
  canDelete?: boolean;
  /** Расшифрованный текст: data-слой может добавлять его сразу. */
  text?: string;
}

/** Пост, под которым открыто обсуждение. */
export interface CommentsPost {
  id: string;
  text?: string;
  senderUsername: string;
  createdAt?: string;
  kind?: string;
}

export type InviteEncryption = 'server' | 'e2e';

type CommentsResult = {
  data?: ChannelComment[];
  isLoading?: boolean;
  isError?: boolean;
  error?: unknown;
  refetch?: () => unknown;
};

/** Запасной вариант, пока data-слой не отдаёт useChannelComments. */
function useCommentsFallback(chatId: string, messageId: string, enabled: boolean): CommentsResult {
  return useQuery<ChannelComment[]>({
    queryKey: ['channel-comments', chatId, messageId],
    enabled: enabled && Boolean(chatId) && Boolean(messageId),
    staleTime: 0,
    queryFn: async () => {
      const fn = (api.api as unknown as {
        channelComments?: (chatId: string, messageId: string) => Promise<ChannelComment[]>;
      }).channelComments;
      if (typeof fn !== 'function') throw new Error('Комментарии пока недоступны');
      const list = await fn(chatId, messageId);
      return Array.isArray(list) ? list : [];
    },
  });
}

/** Берём хук data-слоя, если он уже появился; иначе — локальный фолбэк. */
const useComments =
  (queries as unknown as { useChannelComments?: typeof useCommentsFallback }).useChannelComments ??
  useCommentsFallback;

/** Кэш расшифрованного текста: objectId → текст (комментарии не меняются). */
const decryptedCache = new Map<string, string>();

/**
 * Один контроллер клавиатуры: KeyboardProvider в корне приложения.
 * На нативе — KAV из react-native-keyboard-controller (поднимает композер и на
 * Android, где RN KAV без behavior не работает), на web — RN KAV.
 */
const Avoider: React.ComponentType<any> = Platform.OS === 'web' ? RNKeyboardAvoidingView : KCKeyboardAvoidingView;

/** Текст ошибки: русские сообщения ApiError + собственные понятные причины. */
function errorText(err: unknown): string {
  if (err instanceof api.ApiError) return humanError(err);
  if (err instanceof Error && err.message) return err.message;
  return humanError(err);
}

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

function fmtWhen(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleDateString('ru-RU', { day: '2-digit', month: 'short' });
}

function postPreview(post: CommentsPost | null): string {
  if (!post) return '';
  if (post.text) return post.text;
  return post.kind === 'media' ? 'Вложение' : 'Зашифрованное сообщение';
}

/**
 * Строка комментария: расшифровывает свой текст сама (кэш по objectId общий),
 * чтобы виртуализированный FlashList не держал батч-расшифровку всего списка.
 */
const CommentItem = React.memo(function CommentItem({
  comment,
  chatId,
  myUserId,
  myUsername,
  isDeleting,
  onDelete,
}: {
  comment: ChannelComment;
  chatId: string;
  myUserId: string;
  myUsername: string;
  isDeleting: boolean;
  onDelete: (comment: ChannelComment) => void;
}) {
  const theme = useTheme();
  const [body, setBody] = React.useState<string>(() =>
    typeof comment.text === 'string' ? comment.text : comment.objectId ? decryptedCache.get(comment.objectId) ?? '' : '',
  );

  React.useEffect(() => {
    if (typeof comment.text === 'string') {
      setBody(comment.text);
      return undefined;
    }
    const objectId = comment.objectId;
    if (!objectId || !comment.nonce) return undefined;
    const cached = decryptedCache.get(objectId);
    if (cached !== undefined) {
      setBody(cached);
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      try {
        const header = parseHeader(comment.header);
        const version = typeof header.keyVersion === 'number' ? header.keyVersion : undefined;
        const { key } = await getServerChatKey(chatId, version);
        const bytes = await downloadObject(objectId);
        const payload = bytes ? await decryptPayload(key, toB64(bytes), comment.nonce as string) : null;
        const value = payload?.text ?? '';
        decryptedCache.set(objectId, value);
        if (!cancelled) setBody(value);
      } catch {
        if (!cancelled) setBody('');
      }
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [comment.id, comment.text, comment.objectId, comment.nonce, comment.header, chatId]);

  const mine = comment.userId === myUserId || comment.username === myUsername;
  const removable = comment.canDelete ?? mine;
  return (
    <View style={styles.commentRow}>
      <Avatar name={comment.username || '?'} size={30} hasModule={false} hasNode={false} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '700', flexShrink: 1 }} numberOfLines={1}>
            {comment.username}
          </Text>
          <Text style={{ color: theme.textDisabled, fontSize: 11 }}>{fmtWhen(comment.createdAt)}</Text>
        </View>
        <Text style={{ color: theme.textPrimary, fontSize: 14, lineHeight: 19, marginTop: 1 }}>{body || '…'}</Text>
      </View>
      {removable ? (
        <Pressable
          onPress={() => onDelete(comment)}
          disabled={isDeleting}
          accessibilityRole="button"
          accessibilityLabel="Удалить комментарий"
          hitSlop={6}
          style={({ pressed }) => [styles.deleteBtn, { opacity: isDeleting ? 0.5 : pressed ? 0.6 : 1 }]}
        >
          {isDeleting ? (
            <ActivityIndicator size="small" color={theme.danger} />
          ) : (
            <Ionicons name="trash-outline" size={16} color={theme.textDisabled} />
          )}
        </Pressable>
      ) : null}
    </View>
  );
});

export function CommentsSheet({
  visible,
  chatId,
  post,
  encryption,
  onClose,
  onChanged,
}: {
  visible: boolean;
  chatId: string;
  post: CommentsPost | null;
  /** Секретные каналы комментарии не поддерживают. */
  encryption?: InviteEncryption;
  onClose: () => void;
  /** Вызывается после успешной отправки/удаления — обновляет счётчики в ленте. */
  onChanged?: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const qc = useQueryClient();
  const pushToast = useStore((s) => s.pushToast);
  const myUsername = useStore((s) => s.session?.username ?? '');
  const myUserId = useStore((s) => s.session?.userId ?? '');

  const messageId = post?.id ?? '';
  const secretsOnly = encryption === 'e2e';
  const open = visible && Boolean(post) && !secretsOnly;

  const comments = useComments(chatId, messageId, open);

  const [text, setText] = React.useState('');
  const [sending, setSending] = React.useState(false);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const inputRef = React.useRef<TextInput | null>(null);

  const list = comments.data ?? [];

  // Расшифровка — в CommentItem (поэлементно, с общим кэшем по objectId).

  // При открытии другого поста очищаем недописанный текст.
  React.useEffect(() => {
    if (!visible) {
      setText('');
      setSending(false);
      setDeletingId(null);
    }
  }, [visible, messageId]);

  async function refresh() {
    // Реальный хук data-слоя ключует список как ['comments', messageId],
    // локальный фолбэк — ['channel-comments', chatId, messageId]: читаем/инвалидируем оба.
    const readCount = () =>
      qc.getQueryData<ChannelComment[]>(['comments', messageId])?.length ??
      qc.getQueryData<ChannelComment[]>(['channel-comments', chatId, messageId])?.length;
    const before = readCount() ?? list.length;
    await Promise.resolve(comments.refetch?.()).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: ['comments', messageId] });
    void qc.invalidateQueries({ queryKey: ['channel-comments', chatId, messageId] });
    const nowCount = readCount();
    if (nowCount !== undefined && nowCount !== before) {
      // Число комментариев изменилось: ленту за шитом не трогаем целиком —
      // правим счётчик поста прямо в кэше сообщений. onChanged (refetch у родителя) —
      // только если кэша сообщений нет и править нечего.
      if (qc.getQueryData(['messages', chatId]) != null) {
        qc.setQueryData<Array<{ id: string; commentsCount?: number }>>(['messages', chatId], (old) =>
          old ? old.map((m) => (m.id === messageId ? { ...m, commentsCount: nowCount } : m)) : old,
        );
      } else {
        onChanged?.();
      }
    }
  }

  async function onSend() {
    const body = text.trim();
    if (!body || sending || !post) return;
    setSending(true);
    try {
      const keys = await storage.loadKeys();
      if (!keys) throw new Error('Нет ключей устройства');
      const chat = await api.api.getChat(chatId);
      if (chat.encryption === 'e2e') throw new Error('Обсуждения недоступны для секретных каналов');
      const { key, version } = await getServerChatKey(chatId);
      const { ciphertext, nonce } = await encryptPayload(key, { text: body });
      const uploaded = await uploadEnvelope(fromB64u(ciphertext));
      const create = (api.api as unknown as {
        createChannelComment?: (
          chatId: string,
          messageId: string,
          body: { objectId: string; nonce: string; header: unknown },
        ) => Promise<unknown>;
      }).createChannelComment;
      if (typeof create !== 'function') throw new Error('Комментарии пока недоступны');
      await create(chatId, post.id, {
        objectId: uploaded.objectId,
        nonce,
        header: { scheme: 'server', keyVersion: version, nonce },
      });
      setText('');
      await refresh();
      pushToast({ kind: 'success', message: 'Комментарий отправлен' });
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: errorText(e) });
    } finally {
      setSending(false);
    }
  }

  async function doDelete(comment: ChannelComment) {
    setDeletingId(comment.id);
    try {
      const remove = (api.api as unknown as {
        deleteChannelComment?: (chatId: string, messageId: string, commentId: string) => Promise<unknown>;
      }).deleteChannelComment;
      if (typeof remove !== 'function') throw new Error('Удаление пока недоступно');
      await remove(chatId, post?.id ?? messageId, comment.id);
      await refresh();
      pushToast({ kind: 'success', message: 'Комментарий удалён' });
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: errorText(e) });
    } finally {
      setDeletingId(null);
    }
  }

  // Стабильный обработчик для memo-строк FlashList: всегда зовёт свежий doDelete через ref.
  const doDeleteRef = React.useRef<(comment: ChannelComment) => Promise<void>>(async () => undefined);
  doDeleteRef.current = doDelete;
  const confirmDelete = React.useCallback((comment: ChannelComment) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (window.confirm('Удалить комментарий?')) void doDeleteRef.current(comment);
      return;
    }
    Alert.alert('Удалить комментарий?', 'Он исчезнет из обсуждения без возможности восстановления.', [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Удалить', style: 'destructive', onPress: () => void doDeleteRef.current(comment) },
    ]);
  }, []);

  const renderComment = React.useCallback(
    ({ item }: { item: ChannelComment }) => (
      <CommentItem
        comment={item}
        chatId={chatId}
        myUserId={myUserId}
        myUsername={myUsername}
        isDeleting={deletingId === item.id}
        onDelete={confirmDelete}
      />
    ),
    [chatId, myUserId, myUsername, deletingId, confirmDelete],
  );

  const canSend = !secretsOnly && Boolean(post) && Boolean(text.trim()) && !sending;

  return (
    <Modal visible={visible && Boolean(post)} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть обсуждение"
        />
        <Avoider
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
          keyboardVerticalOffset={Platform.OS === 'web' ? 0 : Platform.OS === 'ios' ? 24 : 0}
          style={styles.keyboardWrap}
        >
          <MotiView
            from={reduced ? { opacity: 0 } : { opacity: 0, translateY: 46, scale: 0.98 }}
            animate={{ opacity: 1, translateY: 0, scale: 1 }}
            transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
            style={[styles.sheet, { backgroundColor: theme.surfaceElevated, borderColor: theme.line, ...theme.shadow }]}
          >
            <View style={styles.grabber}>
              <View style={{ width: 38, height: 4, borderRadius: 2, backgroundColor: theme.line }} />
            </View>

            <View style={styles.head}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }} numberOfLines={1}>
                  Обсуждение
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                  {list.length ? `${list.length} ${plural(list.length, 'комментарий', 'комментария', 'комментариев')}` : 'Под постом'}
                </Text>
              </View>
              <Pressable
                onPress={onClose}
                accessibilityRole="button"
                accessibilityLabel="Закрыть"
                hitSlop={8}
                style={({ pressed }) => [styles.close, { backgroundColor: pressed ? theme.surfacePressed : theme.surface }]}
              >
                <Ionicons name="close" size={18} color={theme.textSecondary} />
              </Pressable>
            </View>

            {post ? (
              <View style={[styles.post, { backgroundColor: theme.surface, borderColor: theme.line }]}>
                <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }} numberOfLines={1}>
                  {post.senderUsername}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }} numberOfLines={3}>
                  {postPreview(post)}
                </Text>
              </View>
            ) : null}

            {secretsOnly ? (
              <View style={styles.secret}>
                <Ionicons name="lock-closed" size={18} color={theme.warning} />
                <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18, flex: 1 }}>
                  Обсуждения недоступны для секретных каналов.
                </Text>
              </View>
            ) : (
              <>
                {comments.isLoading ? (
                  <View style={[styles.list, { gap: 12, paddingVertical: 8 }]}>
                      {[0, 1, 2].map((i) => (
                        <View key={i} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
                          <SkeletonBlock width={30} height={30} radius={15} />
                          <View style={{ flex: 1, gap: 6 }}>
                            <SkeletonBlock width="42%" height={11} radius={5} />
                            <SkeletonBlock width={i % 2 ? '88%' : '72%'} height={10} radius={5} />
                          </View>
                        </View>
                      ))}
                    </View>
                  ) : comments.isError ? (
                    <View style={[styles.list, { paddingVertical: 16, gap: 8, alignItems: 'center' }]}>
                      <Text style={{ color: theme.danger, fontSize: 13, textAlign: 'center' }}>
                        {errorText(comments.error)}
                      </Text>
                      <Pressable
                        onPress={() => void refresh()}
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
                  ) : list.length === 0 ? (
                    <View style={[styles.list, styles.empty]}>
                      <Ionicons name="chatbubbles-outline" size={26} color={theme.textDisabled} />
                      <Text style={{ color: theme.textSecondary, fontSize: 13.5, fontWeight: '600' }}>Пока нет комментариев</Text>
                      <Text style={{ color: theme.textDisabled, fontSize: 12, textAlign: 'center' }}>
                        Напишите первым — обсуждение появится под постом.
                      </Text>
                    </View>
                  ) : (
                    <FlashList
                      data={list}
                      estimatedItemSize={64}
                      getItemType={() => 'comment'}
                      keyExtractor={(c) => c.id}
                      renderItem={renderComment}
                      style={styles.list}
                      contentContainerStyle={{ paddingVertical: 6 }}
                      keyboardShouldPersistTaps="handled"
                      showsVerticalScrollIndicator={false}
                    />
                  )}

                <View style={[styles.composer, { borderTopColor: theme.line }]}>
                  <TextInput
                    ref={inputRef}
                    value={text}
                    onChangeText={setText}
                    multiline
                    placeholder="Комментарий"
                    placeholderTextColor={theme.textSecondary}
                    accessibilityLabel="Текст комментария"
                    maxLength={2000}
                    style={[
                      styles.input,
                      { backgroundColor: theme.surface, color: theme.textPrimary, borderColor: theme.line },
                    ]}
                  />
                  <Pressable
                    onPress={() => void onSend()}
                    disabled={!canSend}
                    accessibilityRole="button"
                    accessibilityLabel="Отправить комментарий"
                    style={({ pressed }) => [
                      styles.send,
                      { backgroundColor: theme.accent, opacity: !canSend ? 0.45 : pressed ? 0.85 : 1 },
                    ]}
                  >
                    {sending ? (
                      <ActivityIndicator size="small" color={theme.onAccent} />
                    ) : (
                      <Ionicons name="paper-plane" size={16} color={theme.onAccent} />
                    )}
                  </Pressable>
                </View>
              </>
            )}
          </MotiView>
        </Avoider>
      </View>
    </Modal>
  );
}

function plural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  keyboardWrap: { width: '100%', maxWidth: 560, justifyContent: 'flex-end' },
  sheet: {
    width: '100%',
    maxHeight: '86%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 12,
    paddingBottom: Platform.OS === 'ios' ? 22 : 12,
    paddingTop: 6,
  },
  grabber: { alignItems: 'center', paddingVertical: 6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 2, paddingBottom: 8 },
  close: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  post: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 8, gap: 2 },
  secret: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 26,
    paddingHorizontal: 8,
  },
  list: { maxHeight: 420, minHeight: 120, marginTop: 4 },
  commentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, paddingVertical: 7, paddingHorizontal: 2 },
  deleteBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  empty: { alignItems: 'center', gap: 6, paddingVertical: 26, paddingHorizontal: 18 },
  retry: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, borderTopWidth: 1, paddingTop: 9, marginTop: 2 },
  input: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 40,
    maxHeight: 110,
    textAlignVertical: 'top',
    fontSize: 14.5,
  },
  send: { width: 40, height: 40, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
});
