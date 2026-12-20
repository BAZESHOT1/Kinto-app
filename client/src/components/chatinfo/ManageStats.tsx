/**
 * Статистика постов канала: сводка за 7/30/90 дней и счётчики по каждому
 * посту (просмотры, реакции, комментарии). Данные считает Hub по реальным
 * таблицам message_views / message_reactions / post_comments — локальных
 * «накруток» нет.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '../../theme/useTheme';
import { EmptyState } from '../EmptyState';
import { LottieLoader } from '../lottie/LottieLoader';
import { LottieRefreshControl, RefreshLottieOverlay } from '../lottie/LottieRefreshControl';
import { ManageBadge, ManageChips, ManageLocked, ManageSection } from './ManageUI';
import { useChannelStatsSafe } from './ManageData';
import {
  canViewStats,
  formatWhen,
  manageDeniedReason,
  type ManageChat,
} from './ManageTypes';
import type { ChannelPostStats } from '../../data/api';

const STATS_LIST_MAX_H = 360;
const STATS_ROW_H = 62;

function StatTile({
  icon,
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  value: string | number;
  hint?: string;
  tone?: 'neutral' | 'accent' | 'success' | 'warning';
}) {
  const theme = useTheme();
  const color =
    tone === 'accent' ? theme.accent : tone === 'success' ? theme.success : tone === 'warning' ? theme.warning : theme.textPrimary;
  const bg =
    tone === 'accent' ? theme.accentSoft : tone === 'success' ? theme.successSoft : tone === 'warning' ? theme.warningSoft : theme.surface;
  return (
    <View
      style={{
        flexGrow: 1,
        flexBasis: '30%',
        minWidth: 92,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.line,
        backgroundColor: bg,
        padding: 9,
        gap: 2,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <Ionicons name={icon} size={12} color={color} />
        <Text style={{ color: theme.textSecondary, fontSize: 10.5, fontWeight: '600' }} numberOfLines={1}>
          {label}
        </Text>
      </View>
      <Text style={{ color, fontSize: 18, fontWeight: '800' }} numberOfLines={1}>
        {value}
      </Text>
      {hint ? (
        <Text style={{ color: theme.textDisabled, fontSize: 10 }} numberOfLines={1}>
          {hint}
        </Text>
      ) : null}
    </View>
  );
}

const PostRow = React.memo(function PostRow({ item, onOpen }: { item: ChannelPostStats; onOpen: (item: ChannelPostStats) => void }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={() => onOpen(item)}
      accessibilityRole="button"
      accessibilityLabel={`Пост #${item.seq}: открыть статистику поста`}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        paddingVertical: 8,
        paddingHorizontal: 4,
        borderTopWidth: 1,
        borderTopColor: theme.line,
        backgroundColor: pressed ? theme.surfacePressed : 'transparent',
      })}
    >
      <View style={{ width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.accentSoft }}>
        <Ionicons name={item.asChannel ? 'megaphone-outline' : 'chatbox-outline'} size={13} color={theme.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '600' }} numberOfLines={1}>
          Пост #{item.seq} · @{item.senderUsername}
        </Text>
        <Text style={{ color: theme.textDisabled, fontSize: 10.5 }} numberOfLines={1}>
          {formatWhen(item.createdAt)}
        </Text>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ alignItems: 'center' }}>
          <Text style={{ color: theme.textPrimary, fontSize: 12, fontWeight: '700' }}>{item.views}</Text>
          <Text style={{ color: theme.textDisabled, fontSize: 9 }}>просм.</Text>
        </View>
        <View style={{ alignItems: 'center' }}>
          <Text style={{ color: theme.textPrimary, fontSize: 12, fontWeight: '700' }}>{item.reactions}</Text>
          <Text style={{ color: theme.textDisabled, fontSize: 9 }}>реакц.</Text>
        </View>
        <View style={{ alignItems: 'center' }}>
          <Text style={{ color: theme.textPrimary, fontSize: 12, fontWeight: '700' }}>{item.comments}</Text>
          <Text style={{ color: theme.textDisabled, fontSize: 9 }}>комм.</Text>
        </View>
      </View>
    </Pressable>
  );
});

export function ManageStats({
  chat,
  myUsername,
  onOpenComments,
}: {
  chat: ManageChat;
  myUsername: string;
  onOpenComments?: () => void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const allowed = canViewStats(chat, myUsername);
  const [days, setDays] = React.useState<7 | 30 | 90>(7);
  const stats = useChannelStatsSafe(chat.id, days, allowed);
  const summary = stats.data?.summary;
  // Защита от старого/частичного ответа сервера: список постов всегда массив.
  const posts = stats.data?.posts ?? [];

  const openPost = React.useCallback(
    (item: ChannelPostStats) => router.push(`/chat/${chat.id}/comments?post=${item.id}` as never),
    [router, chat.id],
  );
  const renderPost = React.useCallback(
    ({ item }: { item: ChannelPostStats }) => <PostRow item={item} onOpen={openPost} />,
    [openPost],
  );
  const keyPost = React.useCallback((item: ChannelPostStats) => item.id, []);

  if (!allowed) {
    return <ManageLocked icon="stats-chart-outline" title="Статистика постов" reason={manageDeniedReason(chat, myUsername, 'stats')} />;
  }

  return (
    <ManageSection
      icon="stats-chart-outline"
      title="Статистика канала"
      subtitle="Просмотры, реакции и комментарии по постам. Просмотры уникальные: один подписчик считается один раз."
      right={<ManageBadge text={`${days} дн.`} tone="accent" />}
    >
      <View style={{ marginBottom: 10 }}>
        <ManageChips
          items={[
            { key: '7', label: '7 дней', icon: 'calendar-outline' },
            { key: '30', label: '30 дней', icon: 'calendar-outline' },
            { key: '90', label: '90 дней', icon: 'calendar-outline' },
          ]}
          value={String(days)}
          onChange={(key) => setDays(Number(key) as 7 | 30 | 90)}
        />
      </View>

      {stats.error ? (
        <View style={{ gap: 8 }}>
          <Text style={{ color: theme.danger, fontSize: 12 }}>{stats.error}</Text>
          <Pressable
            onPress={() => void stats.refetch()}
            accessibilityRole="button"
            accessibilityLabel="Повторить загрузку статистики"
            style={({ pressed }) => [
              {
                alignSelf: 'flex-start',
                flexDirection: 'row',
                alignItems: 'center',
                gap: 5,
                borderWidth: 1,
                borderColor: theme.accent,
                backgroundColor: theme.accentSoft,
                borderRadius: 9,
                paddingHorizontal: 10,
                paddingVertical: 6,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <Ionicons name="refresh" size={13} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>Повторить</Text>
          </Pressable>
        </View>
      ) : null}

      {stats.loading && !stats.data ? (
        <View style={{ paddingVertical: 18, alignItems: 'center' }}>
          <LottieLoader size={54} />
          <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 2 }}>Считаем статистику…</Text>
        </View>
      ) : !stats.data ? null : (
        <>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <StatTile icon="people-outline" label="Подписчики" value={summary?.subscribers ?? 0} tone="accent" />
            <StatTile
              icon="person-add-outline"
              label="Прирост"
              value={`+${summary?.newSubscribers ?? 0}`}
              hint={`за ${days} дн.`}
              tone="success"
            />
            <StatTile icon="megaphone-outline" label="Посты" value={summary?.posts ?? 0} hint={`за ${days} дн.`} />
            <StatTile icon="eye-outline" label="Просмотры" value={summary?.views ?? 0} hint={`за ${days} дн.`} />
            <StatTile icon="heart-outline" label="Реакции" value={summary?.reactions ?? 0} hint={`за ${days} дн.`} />
            <StatTile icon="chatbubble-outline" label="Комментарии" value={summary?.comments ?? 0} hint={`за ${days} дн.`} />
          </View>

          {(summary?.hiddenComments ?? 0) > 0 ? (
            <Pressable
              onPress={() => (onOpenComments ? onOpenComments() : undefined)}
              accessibilityRole="button"
              accessibilityLabel="Открыть очередь модерации комментариев"
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                marginTop: 8,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.warningSoft,
                backgroundColor: pressed ? theme.surfacePressed : theme.warningSoft,
                paddingHorizontal: 9,
                paddingVertical: 7,
              })}
            >
              <Ionicons name="eye-off-outline" size={13} color={theme.warning} />
              <Text style={{ color: theme.warning, fontSize: 11.5, fontWeight: '600', flex: 1 }}>
                Скрытых комментариев: {summary?.hiddenComments ?? 0}
              </Text>
              <Text style={{ color: theme.warning, fontSize: 10.5 }}>в модерацию</Text>
              <Ionicons name="chevron-forward" size={12} color={theme.warning} />
            </Pressable>
          ) : null}

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 14, marginBottom: 2, paddingHorizontal: 2 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', flex: 1 }}>Последние посты</Text>
            <Text style={{ color: theme.textDisabled, fontSize: 10.5 }}>просм. · реакц. · комм.</Text>
          </View>

          {posts.length === 0 ? (
            <EmptyState
              icon="megaphone-outline"
              title="Постов пока нет"
              subtitle="Опубликуйте первый пост: счётчики появятся здесь автоматически."
            />
          ) : (
            <View style={{ height: Math.min(posts.length * STATS_ROW_H + 4, STATS_LIST_MAX_H) }}>
              <FlashList
                data={posts}
                renderItem={renderPost}
                keyExtractor={keyPost}
                estimatedItemSize={STATS_ROW_H}
                nestedScrollEnabled
                showsVerticalScrollIndicator={false}
                refreshControl={<LottieRefreshControl refreshing={stats.loading} onRefresh={() => void stats.refetch()} />}
              />
              <RefreshLottieOverlay visible={stats.loading} top={2} />
            </View>
          )}
        </>
      )}
    </ManageSection>
  );
}
