/**
 * Правый рельс «Ленты» на очень широких экранах ПК.
 *
 * Три полезных блока из уже существующих данных:
 *  - «Каналы»: каталог GET /v1/channels (тот же useChannels, что во вкладке
 *    каналов) с быстрой подпиской;
 *  - «В тренде»: верхние посты текущей ленты по реакциям/просмотрам/комментариям
 *    (данные уже в кэше ленты, без нового запроса);
 *  - «Недавние поиски»: локальная история, общая с полем поиска в шапке.
 *
 * Рельс монтируется только при достаточной ширине, поэтому useChannels на
 * телефоне и в узком окне не делает ни одного лишнего запроса.
 */
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useChannels } from '../../data/queries';
import { useTheme } from '../../theme/useTheme';
import { CONTENT_BOTTOM_PAD } from '../../theme/layout';
import { Avatar } from '../Avatar';
import { formatCount } from './feedFormat';
import type { FeedPost } from './feedTypes';

/** Каналов в блоке подсказок: больше пяти рельс превращается в каталог. */
const MAX_CHANNELS = 5;

export interface FeedRailProps {
  /** Ширина рельса в px (её задаёт экран по ширине панели). */
  width: number;
  /** Верхние посты ленты, уже отсортированные экраном. */
  trending: FeedPost[];
  /** Недавние запросы поиска (самые свежие первыми). */
  recentSearches: string[];
  onOpenChannel: (chatId: string) => void;
  /** Подписка: сеть и тосты живут на экране ленты. */
  onSubscribe: (channelId: string) => Promise<void> | void;
  onOpenPost: (post: FeedPost) => void;
  onPickSearch: (query: string) => void;
  onRemoveSearch: (query: string) => void;
  onClearSearches: () => void;
}

export function FeedRail({
  width,
  trending,
  recentSearches,
  onOpenChannel,
  onSubscribe,
  onOpenPost,
  onPickSearch,
  onRemoveSearch,
  onClearSearches,
}: FeedRailProps) {
  const theme = useTheme();
  const channels = useChannels('');
  const [pendingId, setPendingId] = React.useState<string | null>(null);

  // Подписки вперёд, затем самые крупные: пользователю полезнее видеть то,
  // где он уже состоит, а затем популярное, а не случайный порядок каталога.
  const channelRows = React.useMemo(() => {
    const rows = [...(channels.data ?? [])];
    rows.sort(
      (a, b) => Number(b.subscribed) - Number(a.subscribed) || (b.subscribers ?? 0) - (a.subscribers ?? 0),
    );
    return rows.slice(0, MAX_CHANNELS);
  }, [channels.data]);

  const subscribe = React.useCallback(
    (id: string) => {
      setPendingId(id);
      void Promise.resolve(onSubscribe(id)).finally(() => setPendingId((cur) => (cur === id ? null : cur)));
    },
    [onSubscribe],
  );

  return (
    <ScrollView
      style={{ width, flex: 1 }}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      {/* ------------------------------------------------------------- каналы -- */}
      <Section title="Каналы">
        {channels.isLoading ? (
          <View style={styles.state}>
            <ActivityIndicator size="small" color={theme.accent} />
          </View>
        ) : channels.isError ? (
          <Pressable
            onPress={() => void channels.refetch()}
            accessibilityRole="button"
            accessibilityLabel="Повторить загрузку каналов"
            style={styles.state}
          >
            <Ionicons name="cloud-offline-outline" size={16} color={theme.warning} />
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Не удалось загрузить</Text>
            <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '800' }}>Повторить</Text>
          </Pressable>
        ) : channelRows.length ? (
          channelRows.map((channel) => (
            <Pressable
              key={channel.id}
              onPress={() => onOpenChannel(channel.id)}
              accessibilityRole="button"
              accessibilityLabel={`Открыть канал ${channel.title}`}
              style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.surfacePressed }]}
            >
              <Avatar name={channel.title} avatar={null} size={34} squircle hasModule={false} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
                  {channel.title}
                </Text>
                <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
                  {channel.subscribers ? `${formatCount(channel.subscribers)} подписчиков` : channel.owner_username ? `@${channel.owner_username}` : 'Канал'}
                </Text>
              </View>
              {channel.subscribed ? (
                <Ionicons name="checkmark-circle" size={17} color={theme.accent} style={{ opacity: 0.6 }} />
              ) : (
                <Pressable
                  onPress={(event) => {
                    // Кнопка вложена в строку-переход: клик по «+» не должен
                    // заодно открывать канал.
                    event.stopPropagation();
                    subscribe(channel.id);
                  }}
                  disabled={pendingId === channel.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Подписаться на ${channel.title}`}
                  hitSlop={6}
                  style={({ pressed }) => [
                    styles.subBtn,
                    {
                      backgroundColor: theme.accentSoft,
                      opacity: pendingId === channel.id ? 0.5 : pressed ? 0.65 : 1,
                    },
                  ]}
                >
                  {pendingId === channel.id ? (
                    <ActivityIndicator size="small" color={theme.accent} />
                  ) : (
                    <Ionicons name="add" size={16} color={theme.accent} />
                  )}
                </Pressable>
              )}
            </Pressable>
          ))
        ) : (
          <Text style={{ color: theme.textDisabled, fontSize: 12, paddingHorizontal: 4 }}>Каналов пока нет</Text>
        )}
      </Section>

      {/* ------------------------------------------------------------- тренды -- */}
      {trending.length ? (
        <Section title="В тренде">
          {trending.map((post) => {
            const reactions = post.reactionsTotal ?? post.reactions.reduce((sum, reaction) => sum + reaction.count, 0);
            const snippet = post.text ?? post.caption ?? 'Пост канала';
            return (
              <Pressable
                key={post.id}
                onPress={() => onOpenPost(post)}
                accessibilityRole="button"
                accessibilityLabel={`Открыть обсуждение поста канала ${post.channel.name}`}
                style={({ pressed }) => [styles.trend, pressed && { backgroundColor: theme.surfacePressed }]}
              >
                <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>
                  {post.channel.name}
                </Text>
                <Text numberOfLines={2} style={{ color: theme.textPrimary, fontSize: 12.5, lineHeight: 17, marginTop: 2 }}>
                  {snippet}
                </Text>
                <View style={styles.metrics}>
                  <Ionicons name="flame-outline" size={12} color={theme.accent} />
                  <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '700' }}>{formatCount(reactions)}</Text>
                  {post.commentsCount ? (
                    <>
                      <Ionicons name="chatbubble-outline" size={11} color={theme.textDisabled} />
                      <Text style={{ color: theme.textDisabled, fontSize: 11 }}>{formatCount(post.commentsCount)}</Text>
                    </>
                  ) : null}
                  {post.views !== undefined ? (
                    <>
                      <Ionicons name="eye-outline" size={12} color={theme.textDisabled} />
                      <Text style={{ color: theme.textDisabled, fontSize: 11 }}>{formatCount(post.views)}</Text>
                    </>
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </Section>
      ) : null}

      {/* --------------------------------------------------- недавние поиски -- */}
      {recentSearches.length ? (
        <Section
          title="Недавние поиски"
          action={
            <Pressable
              onPress={onClearSearches}
              accessibilityRole="button"
              accessibilityLabel="Очистить недавние поиски"
              hitSlop={6}
              style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
            >
              <Text style={{ color: theme.textDisabled, fontSize: 11.5, fontWeight: '700' }}>Очистить</Text>
            </Pressable>
          }
        >
          {recentSearches.map((term) => (
            <View key={term} style={styles.searchRow}>
              <Pressable
                onPress={() => onPickSearch(term)}
                accessibilityRole="button"
                accessibilityLabel={`Искать снова: ${term}`}
                style={({ pressed }) => [styles.searchMain, { opacity: pressed ? 0.6 : 1 }]}
              >
                <Ionicons name="time-outline" size={15} color={theme.textDisabled} />
                <Text numberOfLines={1} style={{ flex: 1, color: theme.textSecondary, fontSize: 12.5 }}>
                  {term}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => onRemoveSearch(term)}
                accessibilityRole="button"
                accessibilityLabel={`Убрать из недавних: ${term}`}
                hitSlop={6}
                style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1 })}
              >
                <Ionicons name="close" size={14} color={theme.textDisabled} />
              </Pressable>
            </View>
          ))}
        </Section>
      ) : null}
    </ScrollView>
  );
}

/** Карточка-секция рельса: заголовок капсом и необязательное действие справа. */
function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <View style={[styles.section, { backgroundColor: theme.surface, borderColor: theme.line }]}>
      <View style={styles.sectionHead}>
        <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase' }}>
          {title}
        </Text>
        {action}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 2, paddingBottom: CONTENT_BOTTOM_PAD, gap: 14 },
  section: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    paddingTop: 10,
    paddingBottom: 8,
    gap: 2,
  },
  sectionHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    paddingBottom: 6,
    gap: 8,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 6, paddingVertical: 6, borderRadius: 12 },
  subBtn: { width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  trend: { paddingHorizontal: 6, paddingVertical: 7, borderRadius: 12 },
  metrics: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingVertical: 6 },
  searchMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7 },
  state: { alignItems: 'center', gap: 4, paddingVertical: 12, paddingHorizontal: 8 },
});
