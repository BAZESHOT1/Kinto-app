import { ScreenTransition } from '../../../src/components/transitions/ScreenTransition';
import React from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { MotiView } from 'moti';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { safeBack } from '../../../src/navigation/safeBack';
import { useTheme } from '../../../src/theme/useTheme';
import { motion } from '../../../src/theme/motion';
import { EmptyState } from '../../../src/components/EmptyState';
import { ProfileSkeleton } from '../../../src/components/skeletons/PageSkeletons';
import { useReducedMotion } from '../../../src/components/useReducedMotion';
import { ActionSheet, InfoHeader, InfoPage, type SheetAction } from '../../../src/components/chatinfo/InfoKit';
import { InfoQuickActions, type QuickAction } from '../../../src/components/chatinfo/InfoQuickActions';
import { InfoTabs, type InfoTabItem } from '../../../src/components/chatinfo/InfoTabs';
import { ModulesList, PeerDetails, lastSeenLabel, profileUrl, type EditField } from '../../../src/components/chatinfo/PeerDetails';
import { SharedChatsList } from '../../../src/components/profile/SharedChatsList';
import { GlassCard } from '../../../src/components/profile/Glass';
import { ProfileQrModal, shareUrl } from '../../../src/components/profile/ProfileQrModal';
import { InviteToChatModal } from '../../../src/components/profile/InviteToChatModal';
import { ReportModal } from '../../../src/components/profile/ReportModal';
import { ConfirmModal } from '../../../src/components/profile/ConfirmModal';
import { Btn } from '../../../src/components/Btn';
import { useMe, useUserProfile, useSetBlock, useReportUser, useCreateChat, useUpdateProfile, humanError } from '../../../src/data/queries';
import * as api from '../../../src/data/api';
import type { Chat, UserProfile } from '../../../src/data/api';
import { useStore } from '../../../src/state/useStore';
import { useCallStore } from '../../../src/call/callStore';

const EDIT_LABELS: Record<EditField, string> = {
  displayName: 'Имя',
  status: 'Статус',
  bio: 'О себе',
  location: 'Адрес',
  birthday: 'День рождения',
};

/** Свой профиль и профиль другого пользователя — тот же вид, что у информации о личном чате. */
function UserProfileScreen() {
  const theme = useTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ username: string }>();
  const username = String(params.username ?? '').trim();
  const reduced = useReducedMotion();
  const mutedUsers = useStore((s) => s.mutedUsers);
  const toggleMutedUser = useStore((s) => s.toggleMutedUser);
  const pushToast = useStore((s) => s.pushToast);

  const qc = useQueryClient();
  const profileQuery = useUserProfile(username || null);
  const profile = profileQuery.data as UserProfile | undefined;
  const meQuery = useMe();
  const setBlock = useSetBlock();
  const reportUser = useReportUser();
  const createChat = useCreateChat();
  const updateProfile = useUpdateProfile();

  const [moreOpen, setMoreOpen] = React.useState(false);
  const [tab, setTab] = React.useState('');
  const [reportOpen, setReportOpen] = React.useState(false);
  const [blockOpen, setBlockOpen] = React.useState(false);
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [qrOpen, setQrOpen] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [editField, setEditField] = React.useState<EditField | null>(null);
  const [editValue, setEditValue] = React.useState('');

  const isSelf = Boolean(profile?.isSelf);
  const blockedByMe = Boolean(profile?.blockedByMe);
  const blockedMe = Boolean(profile?.blockedMe);
  const canChat = Boolean(profile) && !isSelf && !blockedByMe;
  const isBot = api.isBotFlag(profile);
  const botMiniAppId = api.botMiniAppIdOf(profile);
  const botDescription = (profile as unknown as { description?: string } | undefined)?.description;
  const [botCommands, setBotCommands] = React.useState<api.BotCommand[]>([]);
  React.useEffect(() => {
    setBotCommands([]);
    if (!isBot || !profile?.userId) return undefined;
    let alive = true;
    // Hub пускает не-владельца к командам только как участника чата с ботом:
    // если прямой чат уже есть в кэше — предъявляем его id.
    const directChatId = qc
      .getQueriesData<Chat[]>({ queryKey: ['chats'] })
      .flatMap(([, list]) => (Array.isArray(list) ? list : []))
      .find((c) => c.type === 'direct' && c.members.some((m) => m.username.toLowerCase() === profile.username.toLowerCase()))?.id;
    void api.api
      .botCommands(profile.userId, directChatId)
      .then((cmds) => {
        if (alive) setBotCommands(cmds);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isBot, profile?.userId]);

  const share = React.useCallback(async () => {
    const title = profile?.displayName ? `${profile.displayName} · Kinto` : `@${username} · Kinto`;
    try {
      const result = await shareUrl(profileUrl(username), title, `Профиль @${username} в Kinto`);
      if (result === 'copied') pushToast({ kind: 'success', message: 'Ссылка на профиль скопирована' });
    } catch {
      pushToast({ kind: 'error', message: 'Не удалось поделиться' });
    }
  }, [profile?.displayName, pushToast, username]);

  async function openChat(encryption: 'server' | 'e2e') {
    if (!profile || !canChat || creating) return;
    setCreating(true);
    try {
      const created = await createChat.mutateAsync({
        type: 'direct',
        username: profile.username,
        ...(encryption === 'e2e' ? { encryption: 'e2e' as const } : {}),
      });
      if (encryption === 'e2e') {
        // Сразу раскладываем ключ по устройствам — иначе новый E2E-чат будет «пустым».
        try {
          const core = await import('../../../src/crypto/core');
          const keys = await core.storage.loadKeys();
          if (keys) {
            const bundle = await api.api
              .getBundle(profile.username)
              .catch(() => ({ devices: [] as { deviceId: string; ecdhPub: string }[] }));
            const { createAndShareChatKey } = await import('../../../src/data/chatkit');
            await createAndShareChatKey(
              created.id,
              [
                { deviceId: keys.deviceId, ecdhPub: JSON.stringify(core.publicJwkOf(keys.ecdhPriv)) },
                ...bundle.devices.map((d) => ({ deviceId: d.deviceId, ecdhPub: d.ecdhPub })),
              ],
              keys,
            );
            const { refreshKeyBackup } = await import('../../../src/data/auth');
            void refreshKeyBackup();
          }
        } catch {
          /* ключ можно дослать позже: чат уже создан */
        }
        pushToast({ kind: 'success', message: 'Секретный чат создан — история не синхронизируется' });
      }
      router.push(`/chat/${created.id}` as never);
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    } finally {
      setCreating(false);
    }
  }

  async function toggleBlock() {
    if (!profile) return;
    try {
      await setBlock.mutateAsync({ username: profile.username, blocked: !profile.blockedByMe });
      pushToast({ kind: 'success', message: profile.blockedByMe ? 'Пользователь разблокирован' : 'Пользователь заблокирован' });
      setBlockOpen(false);
      await profileQuery.refetch();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function sendReport(reason: string, note: string) {
    if (!profile) return;
    try {
      await reportUser.mutateAsync({ username: profile.username, reason, note });
      pushToast({ kind: 'success', message: 'Жалоба отправлена' });
      setReportOpen(false);
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  if (profileQuery.isLoading) {
    return <ProfileSkeleton onBack={() => safeBack(router, '/chats')} />;
  }
  if (!profile) {
    return (
      <View style={{ flex: 1, paddingTop: 44 }}>
        <EmptyState
          title={profileQuery.isError ? 'Профиль недоступен офлайн' : 'Пользователь не найден'}
          subtitle={
            profileQuery.isError
              ? 'Нет связи с сервером, а этот профиль ещё не сохранён на устройстве.'
              : 'Возможно, аккаунт удалён или username изменился.'
          }
          actionLabel="Назад"
          onAction={() => safeBack(router, '/chats')}
        />
      </View>
    );
  }

  // Свой профиль может отдавать расширенные поля и из /v1/me.
  const mine = isSelf ? meQuery.data : undefined;
  const shown: UserProfile = {
    ...profile,
    avatar: profile.avatar ?? mine?.avatar,
    links: profile.links ?? mine?.links,
    location: profile.location ?? mine?.location,
    birthday: profile.birthday ?? mine?.birthday,
    status: profile.status ?? mine?.status,
  };
  const title = profile.displayName || profile.username;
  const nodeOnline = profile.nodeOnline ?? Boolean(mine?.nodes?.some((n) => n.status === 'online'));
  const moduleOnline = profile.moduleOnline ?? Boolean(mine?.moduleOnline);
  const roleLabel = profile.role === 'admin' ? 'Администратор' : profile.role === 'moderator' ? 'Модератор' : undefined;
  const userMuted = mutedUsers.includes(profile.username.toLowerCase());
  const openEditor = () => router.push(`/user/${profile.username}/edit` as never);

  async function startCall() {
    try {
      // Без связи с Hub createChat не выполнится: звоним в уже известный личный чат из локального кэша.
      const cachedDirect = useStore.getState().transportOnline
        ? undefined
        : qc
            .getQueriesData<Chat[]>({ queryKey: ['chats'] })
            .flatMap(([, list]) => (Array.isArray(list) ? list : []))
            .find(
              (c) => c.type === 'direct' && c.members.some((m) => m.username.toLowerCase() === username.toLowerCase()),
            );
      const chatId = cachedDirect?.id ?? (await api.api.createChat({ type: 'direct', username } as never)).id;
      useCallStore.getState().openCall({ chatId, chatType: 'direct', joinId: '', title, mesh: false });
    } catch (e) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  const quickActions: QuickAction[] = isSelf
    ? [
        { key: 'edit', icon: 'create-outline', label: 'Изменить', onPress: openEditor },
        { key: 'qr', icon: 'qr-code-outline', label: 'QR-код', onPress: () => setQrOpen(true) },
        { key: 'share', icon: 'share-social-outline', label: 'Поделиться', onPress: () => void share() },
      ]
    : [
        ...(canChat
          ? [
              { key: 'write', icon: 'chatbubble-outline' as const, label: 'Написать', disabled: creating, onPress: () => void openChat('server') },
              // Боту звонить нельзя.
              ...(isBot ? [] : [{ key: 'call', icon: 'call-outline' as const, label: 'Звонок', onPress: () => void startCall() }]),
            ]
          : []),
        {
          key: 'mute',
          icon: userMuted ? 'notifications-off-outline' : 'notifications-outline',
          label: userMuted ? 'Без звука' : 'Звук',
          active: userMuted,
          onPress: () => {
            toggleMutedUser(profile.username);
            pushToast({ kind: 'info', message: userMuted ? 'Уведомления от пользователя включены' : 'Уведомления от пользователя выключены' });
          },
        },
        { key: 'more', icon: 'ellipsis-horizontal', label: 'Ещё', onPress: () => setMoreOpen(true) },
      ];

  const more: SheetAction[] = [
    ...(canChat
      ? [
          // Секретный (E2E) чат с ботом не нужен — только обычный серверный.
          ...(isBot ? [] : [{ key: 'secret', icon: 'lock-closed-outline' as const, label: 'Начать секретный чат', onPress: () => void openChat('e2e') }]),
          { key: 'invite', icon: 'person-add-outline' as const, label: 'Пригласить в группу или канал', onPress: () => setInviteOpen(true) },
        ]
      : []),
    { key: 'share', icon: 'share-social-outline', label: 'Поделиться профилем', onPress: () => void share() },
    { key: 'qr', icon: 'qr-code-outline', label: 'QR-код', onPress: () => setQrOpen(true) },
    {
      key: 'block',
      icon: blockedByMe ? 'lock-open-outline' : 'ban-outline',
      label: blockedByMe ? 'Разблокировать' : 'Заблокировать',
      danger: !blockedByMe,
      onPress: () => setBlockOpen(true),
    },
    { key: 'report', icon: 'flag-outline', label: 'Пожаловаться', danger: true, onPress: () => setReportOpen(true) },
  ];

  const tabs: InfoTabItem[] = [
    ...(isSelf ? [] : [{ key: 'shared', label: 'Общие чаты', icon: 'chatbubbles-outline' as const }]),
    { key: 'modules', label: 'Модули', icon: 'hardware-chip-outline' },
  ];
  const activeTab = tabs.some((t) => t.key === tab) ? tab : tabs[0].key;

  const saveEdit = async () => {
    if (!editField) return;
    const value = editValue.trim();
    try {
      await updateProfile.mutateAsync((editField === 'birthday' ? { birthday: value || null } : { [editField]: value }) as never);
      pushToast({ kind: 'success', message: 'Профиль обновлён' });
      setEditField(null);
      await profileQuery.refetch();
    } catch (e) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  };

  return (
    <>
      <InfoPage
        background={profile.background ?? null}
        onBack={() => safeBack(router, '/chats')}
        right={isSelf ? { label: 'Изм.', accessibilityLabel: 'Редактировать профиль', onPress: openEditor } : undefined}
      >
        <InfoHeader
          name={title}
          subtitle={isBot ? 'бот' : isSelf || profile.online ? 'в сети' : lastSeenLabel(profile.lastSeenAt)}
          subtitleAccent={!isBot && (isSelf || profile.online)}
          avatar={shown.avatar ?? null}
          nodeOnline={isBot ? undefined : nodeOnline}
          moduleOnline={isBot ? undefined : moduleOnline}
          tag={isBot ? 'бот' : roleLabel}
        />
        <InfoQuickActions actions={quickActions} />
        {blockedByMe ? (
          <Text style={[styles.note, { color: theme.danger }]}>Вы заблокировали этого пользователя. Переписка недоступна.</Text>
        ) : blockedMe ? (
          <Text style={[styles.note, { color: theme.warning }]}>Пользователь ограничил возможность писать ему.</Text>
        ) : null}

        <PeerDetails
          profile={shown}
          username={profile.username}
          badgeFacts={
            isBot
              ? undefined
              : {
                  createdAt: profile.createdAt,
                  sharedChats: profile.sharedChats?.length ?? 0,
                  nodeOnline,
                  hasNodes: mine ? Boolean(mine.nodes?.length) : undefined,
                  moduleOnline,
                }
          }
          onEdit={
            isSelf
              ? (field, value) => {
                  setEditField(field);
                  setEditValue(value);
                }
              : undefined
          }
        />

        {isBot ? (
          <View style={{ gap: 10, marginTop: 10 }}>
            {botDescription && botDescription !== shown.bio ? (
              <GlassCard padding={12}>
                <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700' }}>Описание</Text>
                <Text style={{ color: theme.textPrimary, fontSize: 14, lineHeight: 20, marginTop: 4 }}>{botDescription}</Text>
              </GlassCard>
            ) : null}
            {botMiniAppId ? (
              <Btn
                title="Открыть приложение"
                onPress={() => router.push({ pathname: '/mini-app', params: { id: botMiniAppId } } as never)}
              />
            ) : null}
            {botCommands.length ? (
              <GlassCard padding={12}>
                <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700' }}>Команды</Text>
                {botCommands.map((c) => (
                  <View key={c.command} style={{ flexDirection: 'row', gap: 8, alignItems: 'baseline', marginTop: 6 }}>
                    <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '800' }} numberOfLines={1}>
                      /{c.command}
                    </Text>
                    {c.description ? (
                      <Text style={{ color: theme.textSecondary, fontSize: 13, flex: 1 }} numberOfLines={2}>
                        {c.description}
                      </Text>
                    ) : null}
                  </View>
                ))}
              </GlassCard>
            ) : null}
          </View>
        ) : null}

        {!isBot ? (
          <>
        <View style={{ marginTop: 10 }}>
          <InfoTabs tabs={tabs} value={activeTab} onChange={setTab} />
        </View>
        <MotiView
          key={activeTab}
          from={reduced ? { opacity: 0 } : { opacity: 0, translateX: 10 }}
          animate={{ opacity: 1, translateX: 0 }}
          transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
        >
          {activeTab === 'shared' ? (
            <GlassCard padding={8}>
              <SharedChatsList chats={profile.sharedChats ?? []} onOpen={(id) => router.push(`/chat/${id}` as never)} />
            </GlassCard>
          ) : (
            <ModulesList profile={profile} />
          )}
        </MotiView>
          </>
        ) : null}
      </InfoPage>

      <ActionSheet visible={moreOpen} actions={more} onClose={() => setMoreOpen(false)} />

      {!isSelf ? (
        <InviteToChatModal visible={inviteOpen} username={profile.username} displayName={profile.displayName} onClose={() => setInviteOpen(false)} />
      ) : null}

      <ProfileQrModal visible={qrOpen} username={profile.username} displayName={profile.displayName} onClose={() => setQrOpen(false)} />

      <ReportModal
        visible={reportOpen}
        loading={reportUser.isPending}
        onClose={() => setReportOpen(false)}
        onSubmit={(reason, note) => void sendReport(reason, note)}
      />

      <ConfirmModal
        visible={blockOpen}
        title={blockedByMe ? 'Разблокировать пользователя?' : 'Заблокировать пользователя?'}
        message={
          blockedByMe
            ? 'Пользователь снова сможет писать вам и видеть ваш профиль.'
            : 'Пользователь не сможет писать вам, а переписка будет скрыта. Разблокировать можно в любой момент.'
        }
        confirmLabel={blockedByMe ? 'Разблокировать' : 'Заблокировать'}
        danger={!blockedByMe}
        loading={setBlock.isPending}
        onClose={() => setBlockOpen(false)}
        onConfirm={() => void toggleBlock()}
      />

      {/* Inline-редактирование полей профиля. */}
      <Modal visible={Boolean(editField)} transparent animationType="fade" onRequestClose={() => setEditField(null)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 20 }} onPress={() => setEditField(null)}>
          <Pressable
            onPress={(event) => event.stopPropagation()}
            style={{ backgroundColor: theme.surfaceElevated, borderRadius: 18, borderWidth: 1, borderColor: theme.line, padding: 16 }}
          >
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }}>
              {editField ? EDIT_LABELS[editField] : ''}
            </Text>
            <TextInput
              value={editValue}
              onChangeText={setEditValue}
              autoFocus
              multiline={editField === 'bio'}
              placeholder={editField === 'birthday' ? 'ГГГГ-ММ-ДД' : editField === 'status' ? 'Короткий статус' : ''}
              placeholderTextColor={theme.textDisabled}
              keyboardType={editField === 'birthday' ? 'numbers-and-punctuation' : 'default'}
              style={{
                marginTop: 12,
                minHeight: editField === 'bio' ? 110 : 46,
                maxHeight: 220,
                borderWidth: 1,
                borderColor: theme.line,
                borderRadius: 12,
                paddingHorizontal: 12,
                paddingVertical: 10,
                color: theme.textPrimary,
                backgroundColor: theme.surface,
                textAlignVertical: editField === 'bio' ? 'top' : 'center',
              }}
            />
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
              <View style={{ flex: 1 }}>
                <Btn title="Отмена" size="s" variant="ghost" onPress={() => setEditField(null)} />
              </View>
              <View style={{ flex: 1 }}>
                <Btn title="Сохранить" size="s" loading={updateProfile.isPending} onPress={() => void saveEdit()} />
              </View>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 12.5, lineHeight: 18, textAlign: 'center', marginTop: 4, paddingHorizontal: 16 },
});


export default function UserProfileScreenScreen() {
  return (
    <ScreenTransition kind="origin" webOnly>
      <UserProfileScreen />
    </ScreenTransition>
  );
}
