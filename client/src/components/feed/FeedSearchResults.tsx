/**
 * Результаты поиска по «Ленте»: сначала посты каналов, затем сами каналы.
 *
 * Поиск по постам делает Hub (индекс текста постов каналов): каналы всегда
 * серверные, поэтому текст поста ему доступен. Клиент только подсвечивает
 * совпадение в готовом сниппете и ведёт по тапу к обсуждению/каналу.
 */
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { formatCount, formatPostDate } from './feedFormat';
import type { FeedSearchPost, FeedSearchResults as Results, FeedSearchChannel } from './feedTypes';

/** Подсветка первого и следующих совпадений запроса в тексте сниппета. */
export function HighlightedText({
  text,
  query,
  style,
  numberOfLines,
}: {
  text: string;
  query: string;
  style?: object;
  numberOfLines?: number;
}) {
  const theme = useTheme();
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return (
      <Text numberOfLines={numberOfLines} style={style}>
        {text}
      </Text>
    );
  }
  const parts: Array<{ chunk: string; hit: boolean }> = [];
  const hay = text.toLowerCase();
  let at = 0;
  for (;;) {
    const found = hay.indexOf(needle, at);
    if (found < 0) break;
    if (found > at) parts.push({ chunk: text.slice(at, found), hit: false });
    parts.push({ chunk: text.slice(found, found + needle.length), hit: true });
    at = found + needle.length;
  }
  if (at < text.length) parts.push({ chunk: text.slice(at), hit: false });
  return (
    <Text numberOfLines={numberOfLines} style={style}>
      {parts.map((part, index) =>
        part.hit ? (
          <Text key={index} style={{ color: theme.accent, fontWeight: '800' }}>
            {part.chunk}
          </Text>
        ) : (
          part.chunk
        ),
      )}
    </Text>
  );
}

function PostRow({
  post,
  query,
  onPress,
}: {
  post: FeedSearchPost;
  query: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  const [hover, setHover] = React.useState(false);
  return (
    <Pressable
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      accessibilityRole="button"
      accessibilityLabel={`Открыть обсуждение поста канала ${post.channel.name}`}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? theme.surfacePressed : hover ? theme.surface : 'transparent' },
      ]}
    >
      <Avatar
        name={post.channel.name}
        avatar={post.channel.avatarRef ?? null}
        size={38}
        squircle
        hasModule={false}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={styles.rowTitle}>
          <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '800', flexShrink: 1 }}>
            {post.channel.name}
          </Text>
          {post.subscribed || post.channel.subscribed ? (
            <Ionicons name="checkmark-circle" size={13} color={theme.accent} style={{ opacity: 0.55 }} />
          ) : null}
          {post.createdAt ? (
            <Text style={{ color: theme.textDisabled, fontSize: 10.5, fontWeight: '600' }}>
              {formatPostDate(post.createdAt)}
            </Text>
          ) : null}
        </View>
        <HighlightedText
          text={post.snippet}
          query={query}
          numberOfLines={2}
          style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17, marginTop: 1 }}
        />
      </View>
      <Ionicons name="chevron-forward" size={15} color={theme.textDisabled} />
    </Pressable>
  );
}

function ChannelRow({
  channel,
  query,
  onPress,
}: {
  channel: FeedSearchChannel;
  query: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  const [hover, setHover] = React.useState(false);
  const meta = [
    channel.username ? `@${channel.username}` : null,
    channel.subscribers !== undefined ? `${formatCount(channel.subscribers)} подписчиков` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Pressable
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      accessibilityRole="button"
      accessibilityLabel={`Открыть канал ${channel.title}`}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? theme.surfacePressed : hover ? theme.surface : 'transparent' },
      ]}
    >
      <Avatar name={channel.title} avatar={channel.avatarRef ?? null} size={38} squircle hasModule={false} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={styles.rowTitle}>
          <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '800', flexShrink: 1 }}>
            {channel.title}
          </Text>
          {channel.subscribed ? (
            <Ionicons name="checkmark-circle" size={13} color={theme.accent} style={{ opacity: 0.55 }} />
          ) : null}
        </View>
        {meta ? (
          <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5 }}>
            {meta}
          </Text>
        ) : null}
        {channel.snippet ? (
          <HighlightedText
            text={channel.snippet}
            query={query}
            numberOfLines={1}
            style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }}
          />
        ) : null}
      </View>
      <Ionicons name="chevron-forward" size={15} color={theme.textDisabled} />
    </Pressable>
  );
}

export function FeedSearchResults({
  query,
  data,
  loading,
  error,
  onOpenPost,
  onOpenChannel,
}: {
  query: string;
  data?: Results;
  loading: boolean;
  error?: string | null;
  onOpenPost: (post: FeedSearchPost) => void;
  onOpenChannel: (channelId: string) => void;
}) {
  const theme = useTheme();
  const posts = data?.posts ?? [];
  const channels = data?.channels ?? [];
  const empty = !loading && !error && data && !posts.length && !channels.length;

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingBottom: 24 }}
    >
      {loading ? (
        <View style={styles.state}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>Ищем по постам…</Text>
        </View>
      ) : null}
      {error ? (
        <View style={styles.state}>
          <Ionicons name="cloud-offline-outline" size={23} color={theme.warning} />
          <Text style={{ color: theme.textSecondary, fontSize: 12.5, textAlign: 'center' }}>{error}</Text>
        </View>
      ) : null}
      {empty ? (
        <View style={styles.state}>
          <Ionicons name="search-outline" size={23} color={theme.textDisabled} />
          <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '600' }}>Ничего не найдено</Text>
          <Text style={{ color: theme.textDisabled, fontSize: 12, textAlign: 'center' }}>
            Попробуйте другое слово: ищем по тексту постов каналов и по названиям.
          </Text>
        </View>
      ) : null}
      {posts.length ? (
        <View>
          <Text style={[styles.section, { color: theme.textSecondary }]}>ПОСТЫ</Text>
          {posts.map((post) => (
            <PostRow key={post.id} post={post} query={query} onPress={() => onOpenPost(post)} />
          ))}
        </View>
      ) : null}
      {channels.length ? (
        <View>
          <Text style={[styles.section, { color: theme.textSecondary }]}>КАНАЛЫ</Text>
          {channels.map((channel) => (
            <ChannelRow
              key={channel.id}
              channel={channel}
              query={query}
              onPress={() => onOpenChannel(channel.id)}
            />
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  section: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6, paddingHorizontal: 4, paddingTop: 8, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 4, paddingVertical: 9, borderRadius: 12 },
  rowTitle: { flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0 },
  state: { alignItems: 'center', gap: 6, paddingVertical: 30, paddingHorizontal: 18 },
});
