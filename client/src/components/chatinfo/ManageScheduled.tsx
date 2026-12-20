/**
 * Отложенные публикации канала: список pending-постов (в канале владелец и
 * администратор видят все, автор — свои), перенос времени и отмена.
 *
 * Планирование нового поста остаётся в композере канала: конверт шифруется и
 * уходит на узлы в момент планирования, здесь уже нельзя подменить содержимое.
 * Доставку в sendAt делает воркер монитора Hub.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '../../theme/useTheme';
import { EmptyState } from '../EmptyState';
import { SettingsConfirm, SettingsModal } from '../settings/SettingsWidgets';
import { LottieLoader } from '../lottie/LottieLoader';
import { LottieRefreshControl, RefreshLottieOverlay } from '../lottie/LottieRefreshControl';
import { useStore } from '../../state/useStore';
import { ManageBadge, ManageChoice, ManageLocked, ManageSection } from './ManageUI';
import { creatorActions, manageError, useScheduledPostsSafe, type ScheduledPostItem } from './ManageData';
import {
  canManageScheduled,
  formatWhen,
  manageDeniedReason,
  type ManageChat,
} from './ManageTypes';

const SCHED_LIST_MAX_H = 400;
const SCHED_ROW_H = 74;

const HOUR = 60 * 60 * 1000;
const DELAY_OPTIONS: { hours: number; label: string; hint?: string }[] = [
  { hours: 0.25, label: 'Через 15 минут' },
  { hours: 1, label: 'Через час' },
  { hours: 3, label: 'Через 3 часа' },
  { hours: 24, label: 'Завтра' },
  { hours: 72, label: 'Через 3 дня' },
  { hours: 168, label: 'Через неделю' },
];

const KIND_LABEL: Record<string, string> = {
  text: 'Текст',
  media: 'Медиа',
  voice: 'Голосовое',
  sticker: 'Стикер',
};

function fullWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return formatWhen(iso);
  }
}

const ScheduledRow = React.memo(function ScheduledRow({
  item,
  busy,
  onReschedule,
  onCancel,
}: {
  item: ScheduledPostItem;
  busy: boolean;
  onReschedule: (item: ScheduledPostItem) => void;
  onCancel: (item: ScheduledPostItem) => void;
}) {
  const theme = useTheme();
  const soon = Date.parse(item.sendAt) - Date.now() < HOUR;
  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: soon ? theme.accent : theme.line,
        backgroundColor: theme.surface,
        borderRadius: 12,
        padding: 10,
        gap: 7,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
        <View style={{ width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.accentSoft }}>
          <Ionicons name="calendar-outline" size={15} color={theme.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }} numberOfLines={1}>
            {KIND_LABEL[item.kind] ?? item.kind} · @{item.senderUsername}
          </Text>
          <Text style={{ color: soon ? theme.accent : theme.textSecondary, fontSize: 11 }} numberOfLines={1}>
            {fullWhen(item.sendAt)}
            {item.asChannel ? ' · от имени канала' : ''}
          </Text>
        </View>
        {item.mine ? <ManageBadge text="вы" tone="accent" /> : <ManageBadge text="канал" tone="neutral" />}
      </View>
      <View style={{ flexDirection: 'row', gap: 6 }}>
        <Pressable
          onPress={() => onReschedule(item)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Перенести время публикации"
          style={({ pressed }) => [
            styles.action,
            { borderColor: theme.accent, backgroundColor: theme.accentSoft, opacity: pressed || busy ? 0.6 : 1 },
          ]}
        >
          <Ionicons name="time-outline" size={12} color={theme.accent} />
          <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '700' }}>Перенести</Text>
        </Pressable>
        <Pressable
          onPress={() => onCancel(item)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel="Отменить отложенную публикацию"
          style={({ pressed }) => [
            styles.action,
            { borderColor: theme.danger, backgroundColor: theme.dangerSoft, opacity: pressed || busy ? 0.6 : 1 },
          ]}
        >
          <Ionicons name="close-circle-outline" size={12} color={theme.danger} />
          <Text style={{ color: theme.danger, fontSize: 11, fontWeight: '700' }}>Отменить</Text>
        </Pressable>
      </View>
    </View>
  );
});

export function ManageScheduled({
  chat,
  myUsername,
  onChanged,
}: {
  chat: ManageChat;
  myUsername: string;
  onChanged: () => Promise<void> | void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const pushToast = useStore((s) => s.pushToast);
  const allowed = canManageScheduled(chat, myUsername);
  const list = useScheduledPostsSafe(chat.id, myUsername, allowed);
  const [busyId, setBusyId] = React.useState('');
  const [rescheduleTarget, setRescheduleTarget] = React.useState<ScheduledPostItem | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<ScheduledPostItem | null>(null);
  const [confirmBusy, setConfirmBusy] = React.useState(false);

  async function applyDelay(hours: number) {
    if (!rescheduleTarget || busyId) return;
    const sendAt = new Date(Date.now() + hours * HOUR).toISOString();
    setBusyId(rescheduleTarget.id);
    try {
      await creatorActions.reschedule(rescheduleTarget.id, sendAt);
      pushToast({ kind: 'success', message: `Публикация перенесена на ${fullWhen(sendAt)}` });
      setRescheduleTarget(null);
      await list.refetch();
      await onChanged();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setBusyId('');
    }
  }

  async function cancel() {
    if (!cancelTarget || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await creatorActions.cancel(cancelTarget.id);
      pushToast({ kind: 'success', message: 'Отложенная публикация отменена' });
      setCancelTarget(null);
      await list.refetch();
      await onChanged();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setConfirmBusy(false);
    }
  }

  const renderItem = ({ item }: { item: ScheduledPostItem }) => (
    <ScheduledRow
      item={item}
      busy={busyId === item.id}
      onReschedule={setRescheduleTarget}
      onCancel={setCancelTarget}
    />
  );
  const keyItem = React.useCallback((item: ScheduledPostItem) => item.id, []);

  if (!allowed) {
    return (
      <ManageLocked
        icon="calendar-outline"
        title="Отложенные публикации"
        reason={manageDeniedReason(chat, myUsername, 'scheduled')}
      />
    );
  }

  return (
    <>
      <ManageSection
        icon="calendar-outline"
        title="Отложенные публикации"
        subtitle="Посты, которые Hub опубликует автоматически. Новый пост планируется в чате: меню отправки → «Отправить позже»."
        right={<ManageBadge text={String(list.data.length)} tone={list.data.length ? 'accent' : 'neutral'} />}
      >
        {list.error ? <Text style={{ color: theme.danger, fontSize: 12, marginBottom: 8 }}>{list.error}</Text> : null}

        <Pressable
          onPress={() => router.push(`/chat/${chat.id}` as never)}
          accessibilityRole="button"
          accessibilityLabel="Открыть чат и запланировать новый пост"
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            marginBottom: 9,
            paddingHorizontal: 9,
            paddingVertical: 8,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.accent,
            backgroundColor: pressed ? theme.surfacePressed : theme.accentSoft,
          })}
        >
          <Ionicons name="add-circle-outline" size={15} color={theme.accent} />
          <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700', flex: 1 }}>
            Запланировать новый пост
          </Text>
          <Ionicons name="chevron-forward" size={13} color={theme.accent} />
        </Pressable>

        {list.loading && list.data.length === 0 ? (
          <View style={{ paddingVertical: 18, alignItems: 'center' }}>
            <LottieLoader size={54} />
            <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 2 }}>Загружаем отложенные…</Text>
          </View>
        ) : list.data.length === 0 ? (
          <EmptyState
            icon="calendar-outline"
            title="Отложенных публикаций нет"
            subtitle="Запланируйте пост в канале: он появится здесь, и время можно будет перенести или отменить."
          />
        ) : (
          <View style={{ height: Math.min(list.data.length * SCHED_ROW_H + 4, SCHED_LIST_MAX_H) }}>
            <FlashList
              data={list.data}
              renderItem={renderItem}
              keyExtractor={keyItem}
              estimatedItemSize={SCHED_ROW_H}
              nestedScrollEnabled
              showsVerticalScrollIndicator={false}
              refreshControl={<LottieRefreshControl refreshing={list.loading} onRefresh={() => void list.refetch()} />}
            />
            <RefreshLottieOverlay visible={list.loading} top={2} />
          </View>
        )}

        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 9, paddingHorizontal: 2 }}>
          <Ionicons name="information-circle-outline" size={13} color={theme.textDisabled} />
          <Text style={{ color: theme.textDisabled, fontSize: 10.5, flex: 1, lineHeight: 14 }}>
            Содержимое уже зашифровано и лежит на узлах: перенести можно только время, текст правится в самом чате до
            публикации.
          </Text>
        </View>
      </ManageSection>

      <SettingsModal
        visible={Boolean(rescheduleTarget)}
        title="Перенести публикацию"
        subtitle={rescheduleTarget ? `Сейчас: ${fullWhen(rescheduleTarget.sendAt)}` : undefined}
        onClose={() => setRescheduleTarget(null)}
      >
        <Text style={{ color: theme.textSecondary, fontSize: 12, marginBottom: 8 }}>
          Новое время считается от текущего момента:
        </Text>
        <ManageChoice
          options={DELAY_OPTIONS.map((o) => ({ value: String(o.hours), label: o.label }))}
          value=""
          onChange={(key) => void applyDelay(Number(key))}
          disabled={Boolean(busyId)}
          compact
        />
        {busyId ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 10 }}>
            <LottieLoader size={22} />
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Переносим…</Text>
          </View>
        ) : null}
      </SettingsModal>

      <SettingsConfirm
        visible={Boolean(cancelTarget)}
        title="Отменить публикацию?"
        message={
          cancelTarget
            ? `Пост от @${cancelTarget.senderUsername} на ${fullWhen(cancelTarget.sendAt)} не будет опубликован. Отменить это нельзя, но можно запланировать заново.`
            : ''
        }
        confirmLabel="Отменить публикацию"
        loading={confirmBusy}
        onClose={() => setCancelTarget(null)}
        onConfirm={() => void cancel()}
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
