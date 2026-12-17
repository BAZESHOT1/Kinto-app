/**
 * Карточка поста ленты (гибрид Telegram-канала и Reddit-строки):
 *
 *  [аватар] Имя канала · @username · 12,4 тыс. подписчиков   [Подписаться]
 *  текст поста
 *  медиа (фото-сетка / видео-постер / файл)
 *  подпись
 *  [реакции]                          [комментарии N]  дата
 *
 * Строка memo и получает стабильные колбэки: FlashList рециклит ячейки, а
 * точечный patch кэша (feedQuery.ts) заменяет объект только у затронутого
 * поста, так что соседние карточки не перерисовываются.
 *
 * Тап по каналу открывает его чат, кнопка комментариев — пост в чате
 * (?msg=), где живёт обсуждение.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { PressableScale } from '../chat/PressableScale';
import { FeedMedia } from './FeedMedia';
import { FeedReactions } from './FeedReactions';
import { channelMetaLine, formatCount, formatPostDate } from './feedFormat';
import type { FeedPost } from './feedTypes';

export interface FeedPostCardProps {
  post: FeedPost;
  /** Открыть чат канала. */
  onOpenChannel: (chatId: string) => void;
  /** Открыть обсуждение поста. */
  onOpenComments: (post: FeedPost) => void;
  /** Подписаться на канал: сеть и патч кэша живут на экране. */
  onSubscribe: (channelId: string) => Promise<void>;
}

export const FeedPostCard = React.memo(function FeedPostCard({
  post,
  onOpenChannel,
  onOpenComments,
  onSubscribe,
}: FeedPostCardProps) {
  const theme = useTheme();
  const { channel } = post;
  // Ключ по каналу: FlashList переиспользует ячейку под другой пост, и
  // «идёт подписка» не должно переехать на чужую карточку.
  const [subscribingId, setSubscribingId] = React.useState<string | null>(null);
  const subscribing = subscribingId === channel.id;

  // Строка канала: подписчики/тема форматируются один раз на пост.
  const meta = React.useMemo(() => channelMetaLine(channel), [channel]);

  const handleSubscribe = React.useCallback(() => {
    if (subscribing || !channel.id) return;
    setSubscribingId(channel.id);
    void onSubscribe(channel.id).finally(() => setSubscribingId((cur) => (cur === channel.id ? null : cur)));
  }, [channel.id, onSubscribe, subscribing]);

  const showSubscribe = channel.subscribed !== true;
  const commentsLabel =
    post.commentsCount !== undefined
      ? `Комментарии, ${post.commentsCount}`
      : 'Открыть обсуждение поста';

  return (
    <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      {/* ------------------------------------------------------ шапка канала -- */}
      <View style={styles.channelRow}>
        <Pressable
          onPress={() => channel.id && onOpenChannel(channel.id)}
          disabled={!channel.id}
          accessibilityRole="button"
          accessibilityLabel={`Канал ${channel.name}`}
          hitSlop={4}
        >
          <Avatar name={channel.name} avatar={channel.avatarRef ?? null} size={38} squircle hasModule={false} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800' }}>
            {channel.name}
          </Text>
          {meta ? (
            <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }}>
              {meta}
            </Text>
          ) : null}
        </View>
        {showSubscribe ? (
          <PressableScale
            pressedScale={0.94}
            onPress={handleSubscribe}
            disabled={subscribing || !channel.id}
            accessibilityRole="button"
            accessibilityLabel={`Подписаться на ${channel.name}`}
            style={({ pressed }) => [
              styles.subscribe,
              {
                backgroundColor: theme.accentSoft,
                opacity: subscribing || !channel.id ? 0.5 : pressed ? 0.7 : 1,
              },
            ]}
          >
            <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '800' }}>
              {subscribing ? '…' : 'Подписаться'}
            </Text>
          </PressableScale>
        ) : null}
      </View>

      {/* ------------------------------------------------------- содержимое -- */}
      {post.text ? (
        <Text style={[styles.body, { color: theme.textPrimary }]} selectable>
          {post.text}
        </Text>
      ) : null}
      {post.media ? <FeedMedia media={post.media} /> : null}
      {post.caption ? (
        <Text style={[styles.caption, { color: theme.textSecondary }]} selectable>
          {post.caption}
        </Text>
      ) : null}

      {/* ----------------------------------------------------------- футер -- */}
      <View style={styles.footer}>
        {post.reactions.length ? <FeedReactions reactions={post.reactions} /> : null}
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={() => onOpenComments(post)}
          disabled={!post.chatId}
          accessibilityRole="button"
          accessibilityLabel={commentsLabel}
          hitSlop={6}
          style={({ pressed }) => [
            styles.commentsBtn,
            {
              backgroundColor: pressed ? theme.surfacePressed : theme.surfaceElevated,
              borderColor: theme.line,
              opacity: post.chatId ? 1 : 0.45,
            },
          ]}
        >
          <Ionicons name="chatbubble-outline" size={15} color={theme.textSecondary} />
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>
            {post.commentsCount ? formatCount(post.commentsCount) : 'Обсудить'}
          </Text>
        </Pressable>
        {post.createdAt ? (
          <Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>{formatPostDate(post.createdAt)}</Text>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 10,
    marginBottom: 10,
  },
  channelRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  subscribe: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { fontSize: 15, lineHeight: 21 },
  caption: { fontSize: 13, lineHeight: 18, marginTop: -2 },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  commentsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
