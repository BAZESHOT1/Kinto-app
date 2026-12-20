/**
 * Подраздел «Блокировки»: бан участника по username с причиной и сроком,
 * список активных банов и разблокировка.
 */
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { Btn } from '../Btn';
import { SettingsInput } from '../settings/SettingsWidgets';
import { SettingsRowsSkeleton } from '../skeletons/PageSkeletons';
import { useStore } from '../../state/useStore';
import { ManageBadge, ManageChoice, ManageEmpty, ManageSection } from './ManageUI';
import { LottieRefreshControl, RefreshLottieOverlay } from '../lottie/LottieRefreshControl';
import { manageActions, manageError, useChatBansSafe, type ChatBanItem } from './ManageData';
import { formatWhen, type ManageChat } from './ManageTypes';

const DURATION_OPTIONS = [
  { value: '0', label: 'Навсегда', hint: 'Разблокировать можно вручную' },
  { value: '24', label: '1 день', hint: 'Бан снимется автоматически' },
  { value: '168', label: '7 дней', hint: 'Бан снимется автоматически' },
  { value: '720', label: '30 дней', hint: 'Бан снимется автоматически' },
];

/** Высота встроенной таблицы блокировок: длинный список скроллится внутри. */
const BANS_LIST_MAX_H = 360;

type BannedItem = ChatBanItem;

type MutedItem = ManageChat['members'][number];

const BanRow = React.memo(function BanRow({ item, busy, onUnban }: { item: BannedItem; busy: boolean; onUnban: (userId: string, username: string) => void }) {
  const theme = useTheme();
  return (
    <View style={{ borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, borderRadius: 12, padding: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
        <Avatar name={item.displayName || item.username || '?'} size={34} hasModule={false} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }} numberOfLines={1}>
            {item.displayName || item.username}
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 11 }} numberOfLines={1}>
            @{item.username} · {item.until ? `до ${formatWhen(item.until)}` : 'навсегда'}
          </Text>
        </View>
        <Pressable
          onPress={() => onUnban(item.userId, item.username)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Разблокировать @${item.username}`}
          style={({ pressed }) => [
            styles.unban,
            { borderColor: theme.success, backgroundColor: theme.successSoft, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Ionicons name="lock-open-outline" size={13} color={theme.success} />
          <Text style={{ color: theme.success, fontSize: 11.5, fontWeight: '700' }}>
            {busy ? '…' : 'Разблокировать'}
          </Text>
        </Pressable>
      </View>
      {item.reason ? (
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 6, lineHeight: 15 }}>
          Причина: {item.reason}
        </Text>
      ) : null}
    </View>
  );
});

const MutedRow = React.memo(function MutedRow({ item, busy, onUnmute }: { item: MutedItem; busy: boolean; onUnmute: (userId: string, username: string) => void }) {
  const theme = useTheme();
  return (
    <View style={{ borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, borderRadius: 12, padding: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
        <Avatar name={item.displayName || item.username || '?'} size={34} hasModule={false} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }} numberOfLines={1}>
            {item.displayName || item.username}
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 11 }} numberOfLines={1}>
            @{item.username} · до {formatWhen(item.mutedUntil)}
          </Text>
        </View>
        <Pressable
          onPress={() => onUnmute(item.userId, item.username)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Снять заглушение с @${item.username}`}
          style={({ pressed }) => [
            styles.unban,
            { borderColor: theme.success, backgroundColor: theme.successSoft, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Ionicons name="volume-high-outline" size={13} color={theme.success} />
          <Text style={{ color: theme.success, fontSize: 11.5, fontWeight: '700' }}>{busy ? '…' : 'Снять'}</Text>
        </Pressable>
      </View>
    </View>
  );
});

export function ManageBans({
  chat,
  onChanged,
}: {
  chat: ManageChat;
  onChanged: () => Promise<void> | void;
}) {
  const theme = useTheme();
  const pushToast = useStore((s) => s.pushToast);
  const bans = useChatBansSafe(chat.id);
  const [username, setUsername] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [duration, setDuration] = React.useState('0');
  const [busy, setBusy] = React.useState(false);
  const [unbanBusy, setUnbanBusy] = React.useState('');

  async function ban() {
    const name = username.trim().replace(/^@/, '').toLowerCase();
    if (!name || busy) return;
    const member = (chat.members ?? []).find((m) => m.username.toLowerCase() === name);
    if (!member) {
      pushToast({ kind: 'error', message: 'Пользователь не найден среди участников чата' });
      return;
    }
    if (member.role === 'owner') {
      pushToast({ kind: 'error', message: 'Нельзя заблокировать владельца чата' });
      return;
    }
    setBusy(true);
    try {
      await manageActions.banMember(chat.id, member.userId, {
        reason: reason.trim(),
        durationHours: duration === '0' ? null : Number(duration),
      });
      pushToast({ kind: 'success', message: `@${name} заблокирован(а)` });
      setUsername('');
      setReason('');
      setDuration('0');
      await bans.refetch();
      await onChanged();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setBusy(false);
    }
  }

  const nowMs = Date.now();
  const mutedMembers = (chat.members ?? []).filter(
    (m) => m.mutedUntil && Date.parse(m.mutedUntil) > nowMs,
  );
  const [unmuteBusy, setUnmuteBusy] = React.useState('');

  async function unmute(userId: string, name: string) {
    if (unmuteBusy) return;
    setUnmuteBusy(userId);
    try {
      await manageActions.unmuteMember(chat.id, userId);
      pushToast({ kind: 'success', message: `Заглушение @${name} снято` });
      await onChanged();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setUnmuteBusy('');
    }
  }

  async function unban(userId: string, name: string) {
    if (unbanBusy) return;
    setUnbanBusy(userId);
    try {
      await manageActions.unbanMember(chat.id, userId);
      pushToast({ kind: 'success', message: `@${name} разблокирован(а)` });
      await bans.refetch();
      await onChanged();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setUnbanBusy('');
    }
  }

  // Стабильные колбэки для memo-ячеек FlashList: всегда зовут свежую версию.
  const unbanRef = React.useRef(unban);
  unbanRef.current = unban;
  const handleUnban = React.useCallback((userId: string, name: string) => {
    void unbanRef.current(userId, name);
  }, []);
  const unmuteRef = React.useRef(unmute);
  unmuteRef.current = unmute;
  const handleUnmute = React.useCallback((userId: string, name: string) => {
    void unmuteRef.current(userId, name);
  }, []);

  const renderBan = React.useCallback(
    ({ item }: { item: BannedItem }) => (
      <BanRow item={item} busy={unbanBusy === item.userId} onUnban={handleUnban} />
    ),
    [unbanBusy, handleUnban],
  );
  const keyBan = React.useCallback((item: BannedItem) => item.userId || item.username, []);
  const renderMuted = React.useCallback(
    ({ item }: { item: MutedItem }) => (
      <MutedRow item={item} busy={unmuteBusy === item.userId} onUnmute={handleUnmute} />
    ),
    [unmuteBusy, handleUnmute],
  );
  const keyMuted = React.useCallback((item: MutedItem) => item.userId, []);

  return (
    <>
      <ManageSection
        icon="ban-outline"
        title="Заблокировать участника"
        subtitle="Заблокированный не сможет писать и вступать, пока бан активен."
      >
        <SettingsInput
          label="Username участника"
          value={username}
          onChangeText={(text) => setUsername(text.replace(/^@/, ''))}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          placeholder="username"
          accessibilityLabel="Username для блокировки"
        />
        <SettingsInput
          label="Причина (необязательно)"
          value={reason}
          onChangeText={setReason}
          editable={!busy}
          maxLength={200}
          placeholder="Например, спам"
          accessibilityLabel="Причина блокировки"
        />
        <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', marginBottom: 6 }}>Срок</Text>
        <ManageChoice options={DURATION_OPTIONS} value={duration} onChange={setDuration} compact disabled={busy} />
        <View style={{ marginTop: 10 }}>
          <Btn title="Заблокировать" variant="danger" loading={busy} disabled={!username.trim()} onPress={() => void ban()} />
        </View>
      </ManageSection>

      <ManageSection
        icon="shield-half-outline"
        title="Активные блокировки"
        right={<ManageBadge text={String(bans.data.length)} tone={bans.data.length ? 'danger' : 'neutral'} />}
      >
        {bans.error ? <Text style={{ color: theme.danger, fontSize: 12, marginBottom: 8 }}>{bans.error}</Text> : null}
        {bans.data.length === 0 ? (
          bans.loading ? (
            <SettingsRowsSkeleton rows={3} />
          ) : (
            <ManageEmpty icon="checkmark-circle-outline" text="Активных блокировок нет." />
          )
        ) : (
          <View style={{ height: Math.min(bans.data.length * 72 + 4, BANS_LIST_MAX_H) }}>
            <FlashList
              data={bans.data}
              renderItem={renderBan}
              keyExtractor={keyBan}
              getItemType={() => 'ban'}
              estimatedItemSize={72}
              nestedScrollEnabled
              showsVerticalScrollIndicator={false}
              refreshControl={<LottieRefreshControl refreshing={bans.loading} onRefresh={() => void bans.refetch()} />}
            />
            <RefreshLottieOverlay visible={bans.loading} top={2} />
          </View>
        )}
      </ManageSection>

      <ManageSection
        icon="volume-mute-outline"
        title="Заглушения"
        subtitle="Заглушённый участник не может писать, но остаётся в чате и видит историю. Заглушить — в меню участника во вкладке «Участники»."
        right={<ManageBadge text={String(mutedMembers.length)} tone={mutedMembers.length ? 'warning' : 'neutral'} />}
      >
        {mutedMembers.length === 0 ? (
          <ManageEmpty icon="checkmark-circle-outline" text="Активных заглушений нет." />
        ) : (
          <View style={{ height: Math.min(mutedMembers.length * 56 + 4, BANS_LIST_MAX_H) }}>
            <FlashList
              data={mutedMembers}
              renderItem={renderMuted}
              keyExtractor={keyMuted}
              getItemType={() => 'muted'}
              estimatedItemSize={56}
              nestedScrollEnabled
              showsVerticalScrollIndicator={false}
            />
          </View>
        )}
      </ManageSection>
    </>
  );
}

const styles = {
  unban: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
};
