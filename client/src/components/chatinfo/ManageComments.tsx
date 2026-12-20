/**
 * Модерация комментариев канала: очередь последних комментариев всех постов.
 *
 * Текст комментария зашифрован и лежит на узлах, поэтому очередь показывает
 * метаданные (автор, пост, время, реакции) и даёт действия: скрыть/вернуть,
 * удалить, забанить автора и открыть обсуждение поста. Скрытие мягкое:
 * строка и ветка остаются, обычные участники её больше не видят.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { EmptyState } from '../EmptyState';
import { SettingsConfirm } from '../settings/SettingsWidgets';
import { LottieLoader } from '../lottie/LottieLoader';
import { LottieRefreshControl, RefreshLottieOverlay } from '../lottie/LottieRefreshControl';
import { useStore } from '../../state/useStore';
import { ManageBadge, ManageChips, ManageLocked, ManageSection } from './ManageUI';
import {
  creatorActions,
  manageError,
  useCommentReviewSafe,
} from './ManageData';
import {
  canModerateComments,
  formatWhen,
  hasRight,
  manageDeniedReason,
  type ManageChat,
} from './ManageTypes';
import type { ChannelCommentReview } from '../../data/api';

const REVIEW_LIST_MAX_H = 460;
const REVIEW_ROW_H = 96;

type Filter = 'all' | 'hidden' | 'visible';

const ReviewRow = React.memo(function ReviewRow({
  item,
  busy,
  canBan,
  onOpenPost,
  onToggleHidden,
  onDelete,
  onBan,
}: {
  item: ChannelCommentReview;
  busy: boolean;
  canBan: boolean;
  onOpenPost: (item: ChannelCommentReview) => void;
  onToggleHidden: (item: ChannelCommentReview) => void;
  onDelete: (item: ChannelCommentReview) => void;
  onBan: (item: ChannelCommentReview) => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: item.hidden ? theme.warningSoft : theme.line,
        backgroundColor: theme.surface,
        borderRadius: 12,
        padding: 10,
        gap: 7,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
        <Avatar name={item.displayName || item.username || '?'} size={34} hasModule={false} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }} numberOfLines={1}>
            {item.displayName || item.username}
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 11 }} numberOfLines={1}>
            @{item.username} · {formatWhen(item.createdAt)}
          </Text>
        </View>
        {item.hidden ? <ManageBadge text="скрыт" tone="warning" /> : null}
        {item.reactions > 0 ? <ManageBadge text={`♥ ${item.reactions}`} tone="neutral" /> : null}
      </View>

      <Pressable
        onPress={() => onOpenPost(item)}
        accessibilityRole="button"
        accessibilityLabel={`Открыть обсуждение поста #${item.postSeq}`}
        style={({ pressed }) => [
          {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
            borderRadius: 9,
            paddingHorizontal: 8,
            paddingVertical: 6,
            backgroundColor: pressed ? theme.surfacePressed : 'transparent',
            borderWidth: 1,
            borderColor: theme.line,
          },
        ]}
      >
        <Ionicons name="chatbubble-ellipses-outline" size={13} color={theme.accent} />
        <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '600', flex: 1 }} numberOfLines={1}>
          Пост #{item.postSeq} · {formatWhen(item.postCreatedAt)}
        </Text>
        <Text style={{ color: theme.textDisabled, fontSize: 10.5 }}>открыть</Text>
        <Ionicons name="chevron-forward" size={12} color={theme.textDisabled} />
      </Pressable>

      {item.hidden && item.hiddenByUsername ? (
        <Text style={{ color: theme.textDisabled, fontSize: 10.5 }}>Скрыл @{item.hiddenByUsername}</Text>
      ) : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Pressable
          onPress={() => onToggleHidden(item)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={item.hidden ? 'Вернуть комментарий' : 'Скрыть комментарий'}
          style={({ pressed }) => [
            styles.action,
            {
              borderColor: item.hidden ? theme.success : theme.warning,
              backgroundColor: item.hidden ? theme.successSoft : theme.warningSoft,
              opacity: pressed || busy ? 0.6 : 1,
            },
          ]}
        >
          <Ionicons name={item.hidden ? 'eye-outline' : 'eye-off-outline'} size={12} color={item.hidden ? theme.success : theme.warning} />
          <Text style={{ color: item.hidden ? theme.success : theme.warning, fontSize: 11, fontWeight: '700' }}>
            {item.hidden ? 'Вернуть' : 'Скрыть'}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => onDelete(item)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Удалить комментарий"
          style={({ pressed }) => [
            styles.action,
            { borderColor: theme.danger, backgroundColor: theme.dangerSoft, opacity: pressed || busy ? 0.6 : 1 },
          ]}
        >
          <Ionicons name="trash-outline" size={12} color={theme.danger} />
          <Text style={{ color: theme.danger, fontSize: 11, fontWeight: '700' }}>Удалить</Text>
        </Pressable>
        <Pressable
          onPress={() => onBan(item)}
          disabled={busy || !canBan}
          accessibilityRole="button"
          accessibilityLabel={canBan ? `Забанить @${item.username}` : 'Бан недоступен: нет права блокировки'}
          style={({ pressed }) => [
            styles.action,
            {
              borderColor: theme.line,
              backgroundColor: pressed && canBan ? theme.surfacePressed : 'transparent',
              opacity: busy || !canBan ? 0.45 : 1,
            },
          ]}
        >
          <Ionicons name="ban-outline" size={12} color={theme.textSecondary} />
          <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '700' }}>Забанить</Text>
        </Pressable>
      </View>
    </View>
  );
});

export function ManageComments({ chat, myUsername, onChanged }: { chat: ManageChat; myUsername: string; onChanged: () => Promise<void> | void }) {
  const theme = useTheme();
  const router = useRouter();
  const pushToast = useStore((s) => s.pushToast);
  const allowed = canModerateComments(chat, myUsername);
  const canBan = hasRight(chat, myUsername, 'manageBans');
  const [filter, setFilter] = React.useState<Filter>('all');
  const review = useCommentReviewSafe(chat.id, filter, allowed);
  const [busyId, setBusyId] = React.useState('');
  const [deleteTarget, setDeleteTarget] = React.useState<ChannelCommentReview | null>(null);
  const [banTarget, setBanTarget] = React.useState<ChannelCommentReview | null>(null);
  const [confirmBusy, setConfirmBusy] = React.useState(false);

  async function toggleHidden(item: ChannelCommentReview) {
    if (busyId) return;
    setBusyId(item.id);
    try {
      if (item.hidden) await creatorActions.unhideComment(chat.id, item.messageId, item.id);
      else await creatorActions.hideComment(chat.id, item.messageId, item.id);
      pushToast({ kind: 'success', message: item.hidden ? 'Комментарий снова виден' : 'Комментарий скрыт' });
      await review.refetch();
      await onChanged();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setBusyId('');
    }
  }

  async function removeComment() {
    if (!deleteTarget || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await creatorActions.deleteComment(chat.id, deleteTarget.messageId, deleteTarget.id);
      pushToast({ kind: 'success', message: 'Комментарий удалён' });
      setDeleteTarget(null);
      await review.refetch();
      await onChanged();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setConfirmBusy(false);
    }
  }

  async function banCommenter() {
    if (!banTarget || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await creatorActions.banCommenter(chat.id, banTarget.userId, 'Модерация комментариев');
      pushToast({ kind: 'success', message: `@${banTarget.username} заблокирован(а) в канале` });
      setBanTarget(null);
      await review.refetch();
      await onChanged();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setConfirmBusy(false);
    }
  }

  const openPost = React.useCallback(
    (item: ChannelCommentReview) => router.push(`/chat/${chat.id}/comments?post=${item.messageId}` as never),
    [router, chat.id],
  );
  const handleToggle = (item: ChannelCommentReview) => void toggleHidden(item);
  const handleDelete = (item: ChannelCommentReview) => setDeleteTarget(item);
  const handleBan = (item: ChannelCommentReview) => setBanTarget(item);
  const renderItem = ({ item }: { item: ChannelCommentReview }) => (
    <ReviewRow
      item={item}
      busy={busyId === item.id}
      canBan={canBan}
      onOpenPost={openPost}
      onToggleHidden={handleToggle}
      onDelete={handleDelete}
      onBan={handleBan}
    />
  );
  const keyItem = React.useCallback((item: ChannelCommentReview) => item.id, []);
  const hiddenCount = review.data.filter((c) => c.hidden).length;

  if (!allowed) {
    return (
      <ManageLocked
        icon="chatbubble-ellipses-outline"
        title="Модерация комментариев"
        reason={manageDeniedReason(chat, myUsername, 'comments')}
      />
    );
  }

  return (
    <>
      <ManageSection
        icon="chatbubble-ellipses-outline"
        title="Модерация комментариев"
        subtitle="Свежие комментарии всех постов канала. Текст открывается в обсуждении поста."
        right={<ManageBadge text={String(review.data.length)} tone={hiddenCount ? 'warning' : 'neutral'} />}
      >
        <View style={{ marginBottom: 9 }}>
          <ManageChips
            items={[
              { key: 'all', label: 'Все', icon: 'list-outline' },
              { key: 'hidden', label: 'Скрытые', icon: 'eye-off-outline' },
              { key: 'visible', label: 'Видимые', icon: 'eye-outline' },
            ]}
            value={filter}
            onChange={(key) => setFilter(key as Filter)}
          />
        </View>

        {review.error ? <Text style={{ color: theme.danger, fontSize: 12, marginBottom: 8 }}>{review.error}</Text> : null}

        {review.loading && review.data.length === 0 ? (
          <View style={{ paddingVertical: 18, alignItems: 'center' }}>
            <LottieLoader size={54} />
            <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 2 }}>Загружаем комментарии…</Text>
          </View>
        ) : review.data.length === 0 ? (
          <EmptyState
            icon="chatbubbles-outline"
            title={filter === 'hidden' ? 'Скрытых комментариев нет' : 'Комментариев пока нет'}
            subtitle={
              filter === 'hidden'
                ? 'Скрытые вами комментарии появятся здесь: их можно вернуть или удалить.'
                : 'Как только подписчики начнут обсуждать посты, они появятся в этой очереди.'
            }
          />
        ) : (
          <View style={{ height: Math.min(review.data.length * REVIEW_ROW_H + 4, REVIEW_LIST_MAX_H) }}>
            <FlashList
              data={review.data}
              renderItem={renderItem}
              keyExtractor={keyItem}
              getItemType={(item: ChannelCommentReview) => (item.hidden ? 'hidden' : 'visible')}
              estimatedItemSize={REVIEW_ROW_H}
              nestedScrollEnabled
              showsVerticalScrollIndicator={false}
              refreshControl={<LottieRefreshControl refreshing={review.loading} onRefresh={() => void review.refetch()} />}
            />
            <RefreshLottieOverlay visible={review.loading} top={2} />
          </View>
        )}

        {!canBan ? (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 9, paddingHorizontal: 2 }}>
            <Ionicons name="lock-closed-outline" size={12} color={theme.textDisabled} />
            <Text style={{ color: theme.textDisabled, fontSize: 10.5, flex: 1, lineHeight: 14 }}>
              Скрывать и удалять комментарии можно с правом «Удаление сообщений», а банить авторов - только с правом
              «Блокировки».
            </Text>
          </View>
        ) : null}
      </ManageSection>

      <SettingsConfirm
        visible={Boolean(deleteTarget)}
        title="Удалить комментарий?"
        message={
          deleteTarget
            ? `Комментарий @${deleteTarget.username} и все ответы на него исчезнут навсегда. Чтобы просто убрать его из вида, используйте «Скрыть».`
            : ''
        }
        confirmLabel="Удалить"
        loading={confirmBusy}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void removeComment()}
      />
      <SettingsConfirm
        visible={Boolean(banTarget)}
        title="Забанить автора?"
        message={
          banTarget
            ? `@${banTarget.username} потеряет подписку и доступ к каналу, пока бан не снимут. Комментарии при этом останутся.`
            : ''
        }
        confirmLabel="Забанить"
        loading={confirmBusy}
        onClose={() => setBanTarget(null)}
        onConfirm={() => void banCommenter()}
      />
    </>
  );
}

const styles = {
  action: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 8,
    paddingVertical: 5,
    minHeight: 30,
  },
};
