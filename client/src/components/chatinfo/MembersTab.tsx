import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { PressableScale } from '../profile/PressableScale';
import { GlassCard } from '../profile/Glass';
import { SettingsConfirm, SettingsModal } from '../settings/SettingsWidgets';
import { Btn } from '../Btn';
import { ROLE_LABEL } from './ManageTypes';
import { LottieRefreshControl, RefreshLottieOverlay } from '../lottie/LottieRefreshControl';

export interface ChatMemberRow {
  userId: string;
  username: string;
  displayName: string;
  role: string;
  /** Персональное разрешение/запрет приглашать (null — по политике чата). */
  inviteOverride?: 'allow' | 'deny' | null;
  /** Участник — бот (в группах/каналах ботов добавляет администрация). */
  isBot?: boolean;
  /** Онлайн-модуль участника (зелёная обводка). */
  moduleOnline?: boolean;
  /** Активное заглушение (ISO until); сервер отдаёт модераторам и самому участнику. */
  mutedUntil?: string | null;
  /** Действующие переключатели прав бота-участника (mig 121; только для ботов). */
  botPermissions?: { canPost: boolean; canDelete: boolean; canPin: boolean };
}

const MUTE_OPTIONS: { minutes: number; label: string; hint: string }[] = [
  { minutes: 10, label: 'Заглушить на 10 минут', hint: 'Писать временно нельзя, история доступна' },
  { minutes: 60, label: 'Заглушить на 1 час', hint: 'Писать временно нельзя, история доступна' },
  { minutes: 1440, label: 'Заглушить на 1 день', hint: 'Писать временно нельзя, история доступна' },
];

type MemberRole = 'admin' | 'moderator' | 'member';

const ROLE_OPTIONS: { role: MemberRole; label: string; hint: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { role: 'admin', label: 'Сделать администратором', hint: 'Права по матрице администратора', icon: 'shield-checkmark-outline' },
  { role: 'moderator', label: 'Сделать модератором', hint: 'Права по матрице модератора', icon: 'shield-half-outline' },
  { role: 'member', label: 'Сделать участником', hint: 'Обычное участие без прав', icon: 'person-outline' },
];

const isMuted = (m: ChatMemberRow) => Boolean(m.mutedUntil && Date.parse(m.mutedUntil) > Date.now());

/** Высота встроенной таблицы: короткий список занимает ровно свои строки,
 *  длинный ограничивается фиксированной областью и скроллится внутри страницы. */
const MEMBERS_MAX_H = 420;
const MEMBER_ROW_H = 52;

/** Строка участника: memo-ячейка FlashList (рециклинг не перерисовывает соседей). */
const MemberRow = React.memo(function MemberRow({
  member,
  myUsername,
  canEdit,
  onOpen,
  onMore,
}: {
  member: ChatMemberRow;
  myUsername: string;
  canEdit: boolean;
  onOpen: (username: string) => void;
  onMore: (member: ChatMemberRow) => void;
}) {
  const theme = useTheme();
  return (
    <PressableScale
      onPress={() => onOpen(member.username)}
      accessibilityRole="button"
      accessibilityLabel={`Профиль @${member.username}`}
      style={styles.row}
    >
      <Avatar name={member.displayName || member.username} size={38} moduleOnline={member.moduleOnline} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }} numberOfLines={1}>
            {member.displayName || member.username}
          </Text>
          {member.username === myUsername ? (
            <Text style={{ color: theme.accent, fontSize: 10.5, fontWeight: '700' }}>вы</Text>
          ) : null}
          {member.role === 'owner' ? <Ionicons name="ribbon" size={12} color={theme.accent} /> : null}
        </View>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5 }} numberOfLines={1}>
          @{member.username}
          {member.isBot ? ' · бот' : ''}
          {isMuted(member)
            ? ` · заглушен до ${new Date(member.mutedUntil as string).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`
            : ''}
        </Text>
      </View>
      <View style={[styles.role, { backgroundColor: member.role === 'owner' ? theme.accentSoft : theme.surfacePressed }]}>
        <Text style={{ color: member.role === 'owner' ? theme.accent : theme.textSecondary, fontSize: 10.5, fontWeight: '600' }}>
          {ROLE_LABEL[member.role as keyof typeof ROLE_LABEL] ?? member.role}
        </Text>
      </View>
      {canEdit ? (
        <Pressable
          onPress={(event) => {
            event.stopPropagation?.();
            onMore(member);
          }}
          accessibilityRole="button"
          accessibilityLabel={`Действия для @${member.username}`}
          hitSlop={8}
          style={({ pressed }) => [styles.more, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="ellipsis-horizontal" size={17} color={theme.textDisabled} />
        </Pressable>
      ) : null}
    </PressableScale>
  );
});

/** Вкладка участников/подписчиков. Для direct показывает карточку собеседника. */
export function MembersTab({
  members,
  myUsername,
  type,
  onOpenUser,
  myRole,
  canManage,
  onChangeRole,
  onRemove,
  onInviteOverride,
  onBotPermission,
  onMute,
  onUnmute,
  onRefresh,
}: {
  members: ChatMemberRow[];
  myUsername: string;
  type: string;
  onOpenUser: (username: string) => void;
  /** Моя роль; нужна, чтобы не давать менять владельца. */
  myRole?: string;
  /** Доступно ли управление ролями/исключением (owner/admin по правам). */
  canManage?: boolean;
  onChangeRole?: (member: ChatMemberRow, role: MemberRole) => Promise<void>;
  onRemove?: (member: ChatMemberRow) => Promise<void>;
  /** Разрешить / запретить конкретному участнику приглашать (null — по политике чата). */
  onInviteOverride?: (member: ChatMemberRow, value: 'allow' | 'deny' | null) => Promise<void>;
  /** Переключатель права бота-участника (canPost/canDelete/canPin). */
  onBotPermission?: (member: ChatMemberRow, key: 'canPost' | 'canDelete' | 'canPin', value: boolean) => Promise<void>;
  /** Временно заглушить участника на N минут (право manageBans). */
  onMute?: (member: ChatMemberRow, minutes: number) => Promise<void>;
  /** Снять заглушение досрочно. */
  onUnmute?: (member: ChatMemberRow) => Promise<void>;
  /** Обновить список жестом pull-to-refresh (перезагрузка данных чата). */
  onRefresh?: () => Promise<void> | void;
}) {
  const theme = useTheme();
  const [actionMember, setActionMember] = React.useState<ChatMemberRow | null>(null);
  const [removeMember, setRemoveMember] = React.useState<ChatMemberRow | null>(null);
  const [busyUser, setBusyUser] = React.useState('');
  const [error, setError] = React.useState('');
  const [refreshing, setRefreshing] = React.useState(false);

  const sorted = React.useMemo(
    () =>
      [...members].sort((a, b) => {
        const rank = (r: string) => (r === 'owner' ? 0 : r === 'admin' ? 1 : r === 'moderator' ? 2 : 3);
        return rank(a.role) - rank(b.role) || (a.username || '').localeCompare(b.username || '');
      }),
    [members],
  );

  const canEditMember = React.useCallback(
    (m: ChatMemberRow) =>
      Boolean(
        (canManage && (onChangeRole || onInviteOverride || (m.isBot && onBotPermission))) || onMute,
      ) &&
      m.role !== 'owner' &&
      m.username !== myUsername,
    [canManage, onChangeRole, onInviteOverride, onBotPermission, onMute, myUsername],
  );

  // Стабильные колбэки для memo-строк: FlashList переиспользует ячейки.
  const openUserRef = React.useRef(onOpenUser);
  openUserRef.current = onOpenUser;
  const handleOpenUser = React.useCallback((username: string) => openUserRef.current(username), []);
  const handleMore = React.useCallback((member: ChatMemberRow) => {
    setError('');
    setActionMember(member);
  }, []);
  const renderMember = React.useCallback(
    ({ item }: { item: ChatMemberRow }) => (
      <MemberRow
        member={item}
        myUsername={myUsername}
        canEdit={canEditMember(item)}
        onOpen={handleOpenUser}
        onMore={handleMore}
      />
    ),
    [myUsername, canEditMember, handleOpenUser, handleMore],
  );
  const getMemberType = React.useCallback((m: ChatMemberRow) => m.role, []);
  const keyMember = React.useCallback((m: ChatMemberRow) => m.userId || m.username, []);
  const handleRefresh = React.useCallback(async () => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh, refreshing]);

  async function changeRole(role: MemberRole) {
    if (!actionMember || !onChangeRole || busyUser) return;
    setBusyUser(actionMember.username);
    setError('');
    try {
      await onChangeRole(actionMember, role);
      setActionMember(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Не удалось изменить роль');
    } finally {
      setBusyUser('');
    }
  }

  async function setInvite(value: 'allow' | 'deny' | null) {
    if (!actionMember || !onInviteOverride || busyUser) return;
    setBusyUser(actionMember.username);
    setError('');
    try {
      await onInviteOverride(actionMember, value);
      setActionMember(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Не удалось изменить право приглашать');
    } finally {
      setBusyUser('');
    }
  }

  /** Переключатель права бота: остаёмся в карточке, чтобы можно было переключить несколько. */
  async function toggleBotPermission(key: 'canPost' | 'canDelete' | 'canPin') {
    if (!actionMember || !onBotPermission || busyUser) return;
    const member = actionMember;
    const value = !member.botPermissions?.[key];
    setBusyUser(member.username);
    setError('');
    try {
      await onBotPermission(member, key, value);
      setActionMember({
        ...member,
        botPermissions: { canPost: false, canDelete: false, canPin: false, ...(member.botPermissions ?? {}), [key]: value },
      });
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Не удалось изменить право бота');
    } finally {
      setBusyUser('');
    }
  }

  async function mute(minutes: number) {
    if (!actionMember || !onMute || busyUser) return;
    setBusyUser(actionMember.username);
    setError('');
    try {
      await onMute(actionMember, minutes);
      setActionMember(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Не удалось заглушить участника');
    } finally {
      setBusyUser('');
    }
  }

  async function unmute() {
    if (!actionMember || !onUnmute || busyUser) return;
    setBusyUser(actionMember.username);
    setError('');
    try {
      await onUnmute(actionMember);
      setActionMember(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Не удалось снять заглушение');
    } finally {
      setBusyUser('');
    }
  }

  async function remove() {
    if (!removeMember || !onRemove || busyUser) return;
    setBusyUser(removeMember.username);
    setError('');
    try {
      await onRemove(removeMember);
      setRemoveMember(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Не удалось исключить участника');
    } finally {
      setBusyUser('');
    }
  }

  return (
    <GlassCard padding={10}>
      {sorted.length === 0 ? (
        <Text style={{ color: theme.textSecondary, fontSize: 13, paddingVertical: 6 }}>Список пока пуст.</Text>
      ) : (
        <View style={{ height: Math.min(sorted.length * MEMBER_ROW_H + 4, MEMBERS_MAX_H) }}>
          <FlashList
            data={sorted}
            renderItem={renderMember}
            keyExtractor={keyMember}
            getItemType={getMemberType}
            estimatedItemSize={MEMBER_ROW_H}
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            refreshControl={
              onRefresh ? <LottieRefreshControl refreshing={refreshing} onRefresh={handleRefresh} /> : undefined
            }
          />
          {onRefresh ? <RefreshLottieOverlay visible={refreshing} top={2} /> : null}
        </View>
      )}

      <SettingsModal
        visible={Boolean(actionMember)}
        title={actionMember ? (actionMember.displayName || actionMember.username) : 'Участник'}
        subtitle={actionMember ? `@${actionMember.username} · ${ROLE_LABEL[actionMember.role as keyof typeof ROLE_LABEL] ?? actionMember.role}` : undefined}
        onClose={() => setActionMember(null)}
      >
        {error ? <Text style={{ color: theme.danger, fontSize: 12.5, marginBottom: 8 }}>{error}</Text> : null}
        <View style={{ gap: 6 }}>
          {(onChangeRole ? ROLE_OPTIONS : []).filter((option) => option.role !== actionMember?.role).map((option) => (
            <Pressable
              key={option.role}
              onPress={() => void changeRole(option.role)}
              disabled={Boolean(busyUser)}
              accessibilityRole="button"
              accessibilityLabel={option.label}
              style={({ pressed }) => [
                styles.optionRow,
                {
                  borderColor: theme.line,
                  backgroundColor: pressed ? theme.surfacePressed : theme.surface,
                  opacity: busyUser ? 0.55 : 1,
                },
              ]}
            >
              <View style={[styles.optionIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name={option.icon} size={16} color={theme.accent} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>{option.label}</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 11, marginTop: 1 }}>{option.hint}</Text>
              </View>
              {busyUser === actionMember?.username ? (
                <Ionicons name="hourglass-outline" size={15} color={theme.textDisabled} />
              ) : (
                <Ionicons name="chevron-forward" size={15} color={theme.textDisabled} />
              )}
            </Pressable>
          ))}
        </View>
        {onInviteOverride ? (
          <View style={{ gap: 6, marginTop: 10 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700', paddingHorizontal: 2 }}>
              Приглашения{actionMember?.inviteOverride === 'allow' ? ' · разрешено' : actionMember?.inviteOverride === 'deny' ? ' · запрещено' : ' · по политике чата'}
            </Text>
            {([
              { value: 'allow' as const, label: 'Разрешить приглашать в группу', icon: 'person-add-outline' as const },
              { value: 'deny' as const, label: 'Запретить приглашать в группу', icon: 'close-circle-outline' as const },
              { value: null, label: 'Как в настройках группы', icon: 'refresh-outline' as const },
            ]).filter((o) => o.value !== (actionMember?.inviteOverride ?? null)).map((o) => (
              <Pressable
                key={String(o.value)}
                onPress={() => void setInvite(o.value)}
                disabled={Boolean(busyUser)}
                accessibilityRole="button"
                accessibilityLabel={o.label}
                style={({ pressed }) => [styles.optionRow, { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface, opacity: busyUser ? 0.55 : 1 }]}
              >
                <View style={[styles.optionIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name={o.icon} size={16} color={theme.accent} />
                </View>
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600', flex: 1 }}>{o.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {actionMember?.isBot && onBotPermission ? (
          <View style={{ gap: 6, marginTop: 10 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700', paddingHorizontal: 2 }}>
              Права бота в этом чате
            </Text>
            {([
              { key: 'canPost' as const, label: 'Публиковать сообщения', icon: 'send-outline' as const },
              { key: 'canDelete' as const, label: 'Удалять сообщения', icon: 'trash-outline' as const },
              { key: 'canPin' as const, label: 'Закреплять сообщения', icon: 'pin-outline' as const },
            ]).map((o) => {
              const on = Boolean(actionMember.botPermissions?.[o.key]);
              return (
                <Pressable
                  key={o.key}
                  onPress={() => void toggleBotPermission(o.key)}
                  disabled={Boolean(busyUser)}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={o.label}
                  style={({ pressed }) => [
                    styles.optionRow,
                    { borderColor: theme.line, backgroundColor: pressed ? theme.surfacePressed : theme.surface, opacity: busyUser ? 0.55 : 1 },
                  ]}
                >
                  <Ionicons name={on ? 'checkbox' : 'square-outline'} size={20} color={on ? theme.accent : theme.textSecondary} />
                  <Ionicons name={o.icon} size={15} color={theme.accent} />
                  <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600', flex: 1 }}>{o.label}</Text>
                </Pressable>
              );
            })}
            <Text style={{ color: theme.textDisabled, fontSize: 11, paddingHorizontal: 2 }}>
              Действует поверх роли участника: канал требует права публикации, для остальных прав — решения модерации.
            </Text>
          </View>
        ) : null}
        {onMute ? (
          <View style={{ gap: 6, marginTop: 10 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700', paddingHorizontal: 2 }}>
              Заглушение{actionMember && isMuted(actionMember) ? ' · активно' : ''}
            </Text>
            {MUTE_OPTIONS.map((o) => (
              <Pressable
                key={o.minutes}
                onPress={() => void mute(o.minutes)}
                disabled={Boolean(busyUser)}
                accessibilityRole="button"
                accessibilityLabel={o.label}
                style={({ pressed }) => [
                  styles.optionRow,
                  {
                    borderColor: theme.line,
                    backgroundColor: pressed ? theme.surfacePressed : theme.surface,
                    opacity: busyUser ? 0.55 : 1,
                  },
                ]}
              >
                <View style={[styles.optionIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="volume-mute-outline" size={16} color={theme.accent} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>{o.label}</Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 11, marginTop: 1 }}>{o.hint}</Text>
                </View>
              </Pressable>
            ))}
            {onUnmute && actionMember && isMuted(actionMember) ? (
              <Pressable
                onPress={() => void unmute()}
                disabled={Boolean(busyUser)}
                accessibilityRole="button"
                accessibilityLabel="Снять заглушение"
                style={({ pressed }) => [
                  styles.optionRow,
                  {
                    borderColor: theme.line,
                    backgroundColor: pressed ? theme.surfacePressed : theme.surface,
                    opacity: busyUser ? 0.55 : 1,
                  },
                ]}
              >
                <View style={[styles.optionIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="volume-high-outline" size={16} color={theme.accent} />
                </View>
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600', flex: 1 }}>
                  Снять заглушение
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        <View style={{ marginTop: 10 }}>
          <Btn
            title="Исключить из чата"
            variant="danger"
            disabled={busyUser === actionMember?.username}
            onPress={() => {
              setRemoveMember(actionMember);
              setActionMember(null);
            }}
          />
        </View>
      </SettingsModal>

      <SettingsConfirm
        visible={Boolean(removeMember)}
        title="Исключить участника?"
        message={
          removeMember
            ? `@${removeMember.username} потеряет доступ к чату. Вернуться можно будет по новой ссылке или заявке.`
            : ''
        }
        confirmLabel="Исключить"
        loading={Boolean(busyUser)}
        onClose={() => setRemoveMember(null)}
        onConfirm={() => void remove()}
      />

      {myRole === 'owner' ? (
        <Text style={{ color: theme.textDisabled, fontSize: 10.5, marginTop: 8, paddingHorizontal: 6, lineHeight: 14 }}>
          Владельца нельзя исключить или понизить. Сначала передайте владение в разделе «Управление».
        </Text>
      ) : null}
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 7, borderRadius: 10, minHeight: 52 },
  role: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  more: { width: 30, height: 34, alignItems: 'center', justifyContent: 'center' },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  optionIcon: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});
