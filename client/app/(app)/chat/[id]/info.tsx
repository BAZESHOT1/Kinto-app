import { ScreenTransition } from '../../../../src/components/transitions/ScreenTransition';
import { ConfirmDialog } from '../../../../src/components/chat/ConfirmDialog';
import { useCallStore } from '../../../../src/call/callStore';
import { DirectChatResolver, directPeerFromParam } from '../../../../src/components/chat/DirectChatResolver';
import { safeBack } from '../../../../src/navigation/safeBack';
import React from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { InviteMembersModal } from '../../../../src/components/chatinfo/InviteMembersModal';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../../../../src/theme/useTheme';
import { CONTENT_BOTTOM_PAD } from '../../../../src/theme/layout';
import { motion } from '../../../../src/theme/motion';
import { EmptyState } from '../../../../src/components/EmptyState';
import { ChatInfoSkeleton } from '../../../../src/components/skeletons/PageSkeletons';
import { useReducedMotion } from '../../../../src/components/useReducedMotion';
import { PressableScale } from '../../../../src/components/profile/PressableScale';
import { GlassCard } from '../../../../src/components/profile/Glass';
import { ConfirmModal } from '../../../../src/components/profile/ConfirmModal';
import { ReportModal } from '../../../../src/components/profile/ReportModal';
import { ActionSheet, InfoHeader, InfoPage, InfoRow, InfoSection, type SheetAction } from '../../../../src/components/chatinfo/InfoKit';
import { PeerDetails, lastSeenLabel, profileUrl } from '../../../../src/components/chatinfo/PeerDetails';
import { SharedChatsList } from '../../../../src/components/profile/SharedChatsList';
import { ProfileQrModal, shareUrl } from '../../../../src/components/profile/ProfileQrModal';
import { InviteToChatModal } from '../../../../src/components/profile/InviteToChatModal';
import { InfoQuickActions, type QuickAction } from '../../../../src/components/chatinfo/InfoQuickActions';
import { InfoTabs, type InfoTabItem } from '../../../../src/components/chatinfo/InfoTabs';
import { MembersTab } from '../../../../src/components/chatinfo/MembersTab';
import { MediaTab } from '../../../../src/components/chatinfo/MediaTab';
import { FilesTab } from '../../../../src/components/chatinfo/FilesTab';
import { PinnedCard } from '../../../../src/components/chatinfo/PinnedCard';
import { ManageTab } from '../../../../src/components/chatinfo/ManageTab';
import { canOpenManage, hasRight, normalizeVisibility, roleOf, visibilityLabel } from '../../../../src/components/chatinfo/ManageTypes';
import { copyText, inviteUrl, joinByChatId, manageActions, manageError } from '../../../../src/components/chatinfo/ManageData';
import { Avatar } from '../../../../src/components/Avatar';
import { Btn } from '../../../../src/components/Btn';
import { LinkedText } from '../../../../src/components/LinkedText';
import { BackgroundSetting } from '../../../../src/components/BackgroundSetting';
import type { ChatMemberRow } from '../../../../src/components/chatinfo/MembersTab';
import {
  useChatMessages,
  useCreateChat,
  useDeleteChat,
  useLeaveChat,
  useReportUser,
  useSetBlock,
  useSubscribe,
  useUnsubscribe,
  useUserProfile,
  humanError,
} from '../../../../src/data/queries';
import * as api from '../../../../src/data/api';
import type { Chat } from '../../../../src/data/api';
import { useStore } from '../../../../src/state/useStore';

const TYPE_LABEL: Record<string, string> = { direct: 'Диалог', group: 'Группа', channel: 'Канал' };

/** Страница информации о чате: hero, быстрые действия, вкладки и управление чатом. */
function ChatInfoScreenRoute() {
  const routeParams = useLocalSearchParams<{ id: string }>();
  const peer = directPeerFromParam(String(routeParams.id ?? ''));
  if (peer) return <DirectChatResolver username={peer} render={(id) => <ChatInfoScreen forcedId={id} />} />;
  return <ChatInfoScreen />;
}

function ChatInfoScreen({ forcedId }: { forcedId?: string } = {}) {
  const theme = useTheme();
  const router = useRouter();
  const reduced = useReducedMotion();
  const params = useLocalSearchParams<{
    id: string;
    title?: string;
    description?: string;
    visibility?: string;
    type?: string;
    members?: string;
  }>();
  const chatId = forcedId ?? String(params.id ?? '');

  const session = useStore((s) => s.session);
  const myUsername = session?.username ?? '';
  const transportOnline = useStore((s) => s.transportOnline);
  const qc = useQueryClient();
  const pushToast = useStore((s) => s.pushToast);
  const mutedChats = useStore((s) => s.mutedChats);
  const toggleMuted = useStore((s) => s.toggleMuted);

  const [chat, setChat] = React.useState<Chat | null>(null);
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState('');
  const [tab, setTab] = React.useState('');
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [managing, setManaging] = React.useState(false);
  const [backgroundOpen, setBackgroundOpen] = React.useState(false);
  const [qrOpen, setQrOpen] = React.useState(false);
  const [addToChatOpen, setAddToChatOpen] = React.useState(false);
  const [unpinLoading, setUnpinLoading] = React.useState(false);
  const [confirm, setConfirm] = React.useState<'' | 'leave' | 'delete' | 'block'>('');
  const [reportOpen, setReportOpen] = React.useState(false);
  const [secretLoading, setSecretLoading] = React.useState(false);
  const [subscribed, setSubscribed] = React.useState(false);
  const [notMember, setNotMember] = React.useState(false);
  const [joinBusy, setJoinBusy] = React.useState(false);
  const [joinPending, setJoinPending] = React.useState(false);
  const [canStartCall, setCanStartCall] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    void api.api
      .callCanStart(chatId)
      .then((r) => {
        if (alive) setCanStartCall(r.canStart);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [chatId]);

  const createChat = useCreateChat();
  const leaveChat = useLeaveChat();
  const deleteChat = useDeleteChat();
  const setBlock = useSetBlock();
  const reportUser = useReportUser();
  const subscribe = useSubscribe();
  const unsubscribe = useUnsubscribe();

  const placeholderChat = React.useMemo(
    () =>
      ({
        id: chatId,
        type: 'direct',
        title: '',
        encryption: 'server',
        pinnedMessage: null,
        createdAt: '',
        updatedAt: '',
        lastSeq: 0,
        unread: 0,
        members: [],
        lastMessage: null,
      }) as unknown as Chat,
    [chatId],
  );

  const messagesQuery = useChatMessages(chatId ? (chat ?? placeholderChat) : null);
  const messages = messagesQuery.data ?? [];

  const loadedOnce = React.useRef(false);
  const [fromCache, setFromCache] = React.useState(false);

  const loadChat = React.useCallback(async () => {
    // Скелетон только при первом открытии: действия в «Управлении» не должны
    // перерисовывать весь экран.
    if (!loadedOnce.current) setLoading(true);
    setLoadError('');
    const fromList = () =>
      qc.getQueryData<Chat>(['chat', chatId]) ??
      qc.getQueryData<Chat[]>(['chats', myUsername])?.find((c) => c.id === chatId) ??
      null;
    // Без интернета ответ по радио идёт десятки секунд: сначала показываем сохранённое.
    const saved = !loadedOnce.current && !useStore.getState().transportOnline ? fromList() : null;
    if (saved) {
      setChat(saved);
      setFromCache(true);
      setSubscribed(saved.members.some((m) => m.username === myUsername));
      setLoading(false);
      loadedOnce.current = true;
    }
    try {
      const fresh = await api.api.getChat(chatId);
      setChat(fresh);
      setFromCache(false);
      setNotMember(false);
      setSubscribed(fresh.members.some((m) => m.username === myUsername));
      loadedOnce.current = true;
    } catch (e: unknown) {
      // Без интернета (KMesh) показываем данные чата из локального кэша:
      // шапка и вкладки должны открываться, а не упираться в ошибку сети.
      const cached = fromList();
      if (cached) {
        setChat(cached);
        setFromCache(true);
        setNotMember(false);
        setSubscribed(cached.members.some((m) => m.username === myUsername));
        loadedOnce.current = true;
        setLoadError('');
        return;
      }
      // Не участник: даём экран вступления вместо «Чат не найден».
      const code = e instanceof api.ApiError ? e.code : '';
      const status = e instanceof api.ApiError ? e.status : 0;
      setNotMember(code === 'not_a_member' || status === 403);
      setLoadError(humanError(e));
    } finally {
      setLoading(false);
    }
  }, [chatId, myUsername, qc]);

  React.useEffect(() => {
    void loadChat();
  }, [loadChat]);

  const type = chat?.type ?? 'direct';
  const isDirect = type === 'direct';
  const isChannel = type === 'channel';
  const encryption = chat?.encryption === 'e2e' ? 'e2e' : 'server';
  const peer = chat?.members.find((m) => m.username !== myUsername) ?? null;
  const title = isDirect ? peer?.displayName || peer?.username || chat?.title || 'Диалог' : chat?.title || 'Чат';
  const members = chat?.members ?? [];
  const profileQuery = useUserProfile(isDirect && peer ? peer.username : null);
  const profile = isDirect ? profileQuery.data : undefined;
  const muted = mutedChats.includes(chatId);
  const isOwner = Boolean(chat?.ownerUsername && chat.ownerUsername === myUsername);
  const myRole = roleOf(chat, myUsername);
  const manageAvailable = canOpenManage(chat, myUsername);
  /** Подпись входа в управление зависит от роли: модератор видит только модерацию. */
  const manageLabel = myRole === 'moderator' ? 'Модерация' : 'Управление';
  const canManagePeople =
    !isDirect && (myRole === 'owner' || (myRole === 'admin' && hasRight(chat, myUsername, 'manageMembers')));
  const canMutePeople =
    !isDirect && type !== 'saved' && (myRole === 'owner' || hasRight(chat, myUsername, 'manageBans'));
  const managePending = chat?.pendingRequests ?? 0;
  // Топики группы: выключены по умолчанию, включает владелец/админ/модератор.
  const topicsQ = useQuery({
    queryKey: ['topics', chatId],
    queryFn: () => api.api.getTopics(chatId),
    enabled: Boolean(chatId) && type === 'group',
    staleTime: 15_000,
  });
  const topicsOn = topicsQ.data?.enabled === true;
  // Право на топики выдаёт владелец (матрица прав: «Топики»).
  const canManageTopics = !isDirect && type === 'group' && topicsQ.data?.canManage === true;

  const pinned = chat?.pinnedMessage ?? null;
  const pinnedMessage = pinned ? (messages.find((m) => m.id === pinned.id) ?? null) : null;
  const pinnedText = pinnedMessage
    ? pinnedMessage.text || pinnedMessage.file?.name || 'Вложение'
    : pinned
      ? 'Закреплённое сообщение'
      : '';

  // Подписчиков канала видят только владелец и администраторы.
  const seesMembers = type === 'group' || (isChannel && (myRole === 'owner' || myRole === 'admin'));
  const sharedChats = (profile?.sharedChats ?? []).filter((c) => c.id !== chatId);
  const tabs: InfoTabItem[] = [
    ...(seesMembers
      ? [{ key: 'members', label: isChannel ? 'Подписчики' : 'Участники', icon: 'people-outline' as const }]
      : []),
    { key: 'media', label: 'Медиа', icon: 'images-outline' },
    { key: 'files', label: 'Файлы', icon: 'document-attach-outline' },
    ...(isDirect ? [{ key: 'shared', label: 'Общие', icon: 'chatbubbles-outline' as const }] : []),
  ];
  const activeTab = tabs.some((t) => t.key === tab) ? tab : tabs[0].key;

  async function toggleMute() {
    toggleMuted(chatId);
    pushToast({ kind: 'info', message: muted ? 'Уведомления включены' : 'Уведомления выключены' });
  }

  async function unpin() {
    setUnpinLoading(true);
    try {
      await api.api.pinMessage(chatId, null);
      pushToast({ kind: 'success', message: 'Сообщение откреплено' });
      await loadChat();
      await messagesQuery.refetch();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    } finally {
      setUnpinLoading(false);
    }
  }

  async function createSecretChat() {
    if (!isDirect || !peer || encryption === 'e2e' || secretLoading) return;
    setSecretLoading(true);
    try {
      const created = await createChat.mutateAsync({ type: 'direct', username: peer.username, encryption: 'e2e' });
      try {
        const core = await import('../../../../src/crypto/core');
        const keys = await core.storage.loadKeys();
        if (keys) {
          const bundle = await api.api
            .getBundle(peer.username)
            .catch(() => ({ devices: [] as { deviceId: string; ecdhPub: string }[] }));
          const { createAndShareChatKey } = await import('../../../../src/data/chatkit');
          await createAndShareChatKey(
            created.id,
            [
              { deviceId: keys.deviceId, ecdhPub: JSON.stringify(core.publicJwkOf(keys.ecdhPriv)) },
              ...bundle.devices.map((d) => ({ deviceId: d.deviceId, ecdhPub: d.ecdhPub })),
            ],
            keys,
          );
          const { refreshKeyBackup } = await import('../../../../src/data/auth');
          void refreshKeyBackup();
        }
      } catch {
        /* ключ можно дослать позже */
      }
      pushToast({ kind: 'success', message: 'Секретный чат создан' });
      router.push(`/chat/${created.id}` as never);
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    } finally {
      setSecretLoading(false);
    }
  }

  async function doLeave() {
    try {
      await leaveChat.mutateAsync(chatId);
      pushToast({ kind: 'success', message: 'Вы покинули чат' });
      setConfirm('');
      router.replace('/chats' as never);
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function doDelete(scope: 'all' | 'me' = 'all') {
    try {
      await deleteChat.mutateAsync({ id: chatId, scope });
      pushToast({ kind: 'success', message: scope === 'me' ? 'Чат удалён у вас' : 'Чат удалён у всех' });
      setConfirm('');
      router.replace('/chats' as never);
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function doBlock() {
    if (!peer) return;
    try {
      await setBlock.mutateAsync({ username: peer.username, blocked: true });
      pushToast({ kind: 'success', message: 'Пользователь заблокирован' });
      setConfirm('');
      await loadChat();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function unblock() {
    if (!peer) return;
    try {
      await setBlock.mutateAsync({ username: peer.username, blocked: false });
      pushToast({ kind: 'success', message: 'Пользователь разблокирован' });
      await profileQuery.refetch();
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function sendReport(reason: string, note: string) {
    if (!peer) return;
    try {
      await reportUser.mutateAsync({ username: peer.username, reason, note });
      pushToast({ kind: 'success', message: 'Жалоба отправлена' });
      setReportOpen(false);
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  async function toggleSubscription() {
    try {
      if (subscribed) {
        await unsubscribe.mutateAsync(chatId);
        setSubscribed(false);
        pushToast({ kind: 'success', message: 'Вы отписались от канала' });
      } else {
        await subscribe.mutateAsync(chatId);
        setSubscribed(true);
        pushToast({ kind: 'success', message: 'Вы подписались на канал' });
      }
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: humanError(e) });
    }
  }

  /** Смена роли участника из вкладки «Участники». */
  async function changeMemberRole(member: ChatMemberRow, role: 'admin' | 'moderator' | 'member') {
    try {
      await manageActions.setMemberRole(chatId, member.userId, role);
      pushToast({ kind: 'success', message: `Роль @${member.username} обновлена` });
      await loadChat();
      void qc.invalidateQueries({ queryKey: ['chats'] });
    } catch (e: unknown) {
      const message = manageError(e);
      pushToast({ kind: 'error', message });
      throw new Error(message);
    }
  }

  /** Переключатель прав бота-участника (canPost/canDelete/canPin). */
  async function changeBotPermission(member: ChatMemberRow, key: 'canPost' | 'canDelete' | 'canPin', value: boolean) {
    try {
      await api.api.setBotChatPermissions(chatId, member.userId, { [key]: value });
      pushToast({ kind: 'success', message: `Права @${member.username} обновлены` });
      await loadChat();
      void qc.invalidateQueries({ queryKey: ['chats'] });
    } catch (e: unknown) {
      const message = manageError(e);
      pushToast({ kind: 'error', message });
      throw new Error(message);
    }
  }

  /** Персональное разрешение/запрет участнику приглашать. */
  async function changeInviteOverride(member: ChatMemberRow, value: 'allow' | 'deny' | null) {
    try {
      await api.api.setInviteOverride(chatId, member.userId, value);
      pushToast({
        kind: 'success',
        message:
          value === 'allow'
            ? `@${member.username} может приглашать`
            : value === 'deny'
              ? `@${member.username} не может приглашать`
              : 'Право приглашать сброшено',
      });
      await loadChat();
      void qc.invalidateQueries({ queryKey: ['chats'] });
    } catch (e: unknown) {
      const message = manageError(e);
      pushToast({ kind: 'error', message });
      throw new Error(message);
    }
  }

  /** Временное заглушение участника (право manageBans, как у банов). */
  async function muteChatMember(member: ChatMemberRow, minutes: number) {
    try {
      await manageActions.muteMember(chatId, member.userId, { minutes });
      pushToast({ kind: 'success', message: `@${member.username} заглушён(а)` });
      await loadChat();
      void qc.invalidateQueries({ queryKey: ['chats'] });
    } catch (e: unknown) {
      const message = manageError(e);
      pushToast({ kind: 'error', message });
      throw new Error(message);
    }
  }

  /** Снятие заглушения досрочно. */
  async function unmuteChatMember(member: ChatMemberRow) {
    try {
      await manageActions.unmuteMember(chatId, member.userId);
      pushToast({ kind: 'success', message: `Заглушение @${member.username} снято` });
      await loadChat();
      void qc.invalidateQueries({ queryKey: ['chats'] });
    } catch (e: unknown) {
      const message = manageError(e);
      pushToast({ kind: 'error', message });
      throw new Error(message);
    }
  }

  /** Исключение участника (кроме владельца). */
  async function removeChatMember(member: ChatMemberRow) {
    try {
      await manageActions.removeMember(chatId, member.userId);
      pushToast({ kind: 'success', message: `@${member.username} исключён(а)` });
      await loadChat();
      void qc.invalidateQueries({ queryKey: ['chats'] });
    } catch (e: unknown) {
      const message = manageError(e);
      pushToast({ kind: 'error', message });
      throw new Error(message);
    }
  }

  /** Вступление/заявка из информации о найденной в поиске группе. */
  async function joinFromInfo() {
    if (joinBusy || joinPending) return;
    setJoinBusy(true);
    try {
      const outcome = await joinByChatId(chatId);
      if (outcome.status === 'pending') {
        setJoinPending(true);
        pushToast({ kind: 'success', message: 'Заявка отправлена, ожидайте одобрения' });
      } else {
        pushToast({ kind: 'success', message: 'Вы вступили в чат' });
        router.replace(`/chat/${outcome.chatId || chatId}` as never);
      }
    } catch (e: unknown) {
      pushToast({ kind: 'error', message: manageError(e) });
    } finally {
      setJoinBusy(false);
    }
  }

  async function copyShareLink() {
    try {
      const { token } = await api.api.chatShareLink(chatId);
      const url = inviteUrl(token);
      const ok = await copyText(url);
      pushToast({ kind: ok ? 'success' : 'info', message: ok ? 'Ссылка-приглашение скопирована' : url });
    } catch (e) {
      pushToast({ kind: 'error', message: manageError(e) });
    }
  }

  // Канал (интернет или kMesh) выбирается сам: для пользователя это один и тот же звонок.
  const startCall = () =>
    useCallStore.getState().openCall({ chatId, chatType: String(type), joinId: '', title: '', mesh: false });

  async function shareProfile() {
    if (!peer) return;
    try {
      const result = await shareUrl(profileUrl(peer.username), `${title} · Kinto`, `Профиль @${peer.username} в Kinto`);
      if (result === 'copied') pushToast({ kind: 'success', message: 'Ссылка на профиль скопирована' });
    } catch {
      pushToast({ kind: 'error', message: 'Не удалось поделиться' });
    }
  }

  // Chat.canInvite приносит data-слой не всегда (поле опционально): читаем безопасно.
  const canInvite = !isDirect && (chat as (Chat & { canInvite?: boolean }) | null)?.canInvite !== false;
  // Без связи с Hub ответ /calls/can-start не приходит: решаем по локальным данным, как сервер (личный чат — всегда, группа — владелец/админ).
  const callAllowed =
    canStartCall || (!transportOnline && !isChannel && (isDirect || myRole === 'owner' || myRole === 'admin'));
  const blockedByMe = Boolean(profile?.blockedByMe);

  const quickActions: QuickAction[] = [
    ...(isChannel && !isOwner && !subscribed
      ? [
          {
            key: 'subscribe',
            icon: 'add-circle-outline' as const,
            label: 'Подписаться',
            onPress: () => void toggleSubscription(),
          },
        ]
      : []),
    ...(callAllowed
      ? [{ key: 'call', icon: 'call-outline' as const, label: 'Звонок', onPress: () => startCall() }]
      : []),
    {
      key: 'mute',
      icon: muted ? 'notifications-off-outline' : 'notifications-outline',
      label: muted ? 'Без звука' : 'Звук',
      active: muted,
      onPress: () => void toggleMute(),
    },
    {
      key: 'search',
      icon: 'search-outline',
      label: 'Поиск',
      onPress: () => router.push(`/chat/${chatId}?search=1` as never),
    },
    { key: 'more', icon: 'ellipsis-horizontal', label: 'Ещё', onPress: () => setMoreOpen(true) },
  ];

  const more: SheetAction[] = [];
  if (isDirect && peer) {
    if (encryption === 'server') {
      more.push({
        key: 'secret',
        icon: 'lock-closed-outline',
        label: 'Начать секретный чат',
        onPress: () => void createSecretChat(),
      });
    }
    more.push({
      key: 'add-to-chat',
      icon: 'person-add-outline',
      label: 'Пригласить в группу или канал',
      onPress: () => setAddToChatOpen(true),
    });
    more.push({
      key: 'share',
      icon: 'share-social-outline',
      label: 'Поделиться профилем',
      onPress: () => void shareProfile(),
    });
    more.push({ key: 'qr', icon: 'qr-code-outline', label: 'QR-код', onPress: () => setQrOpen(true) });
  }
  if (chat?.canSetBackground) {
    more.push({
      key: 'background',
      icon: 'color-wand-outline',
      label: isDirect ? 'Фон чата' : isChannel ? 'Фон канала' : 'Фон группы',
      onPress: () => setBackgroundOpen(true),
    });
  }
  if (isDirect && peer) {
    more.push({
      key: 'block',
      icon: blockedByMe ? 'lock-open-outline' : 'ban-outline',
      label: blockedByMe ? 'Разблокировать' : 'Заблокировать',
      danger: !blockedByMe,
      onPress: () => (blockedByMe ? void unblock() : setConfirm('block')),
    });
    more.push({
      key: 'report',
      icon: 'flag-outline',
      label: 'Пожаловаться',
      danger: true,
      onPress: () => setReportOpen(true),
    });
    more.push({
      key: 'delete',
      icon: 'trash-outline',
      label: 'Удалить чат',
      danger: true,
      onPress: () => setConfirm('delete'),
    });
  }
  if (isChannel && !isOwner && subscribed) {
    more.push({
      key: 'unsubscribe',
      icon: 'exit-outline',
      label: 'Отписаться от канала',
      danger: true,
      onPress: () => void toggleSubscription(),
    });
  }
  if (type === 'group') {
    more.push({
      key: 'leave',
      icon: 'exit-outline',
      label: 'Покинуть группу',
      danger: true,
      onPress: () => setConfirm('leave'),
    });
  }

  const count = chat?.membersCount ?? members.length;
  const subtitle = isDirect
    ? profile
      ? profile.online
        ? 'в сети'
        : lastSeenLabel(profile.lastSeenAt)
      : peer
        ? `@${peer.username}`
        : ''
    : `${count} ${isChannel ? plural(count, 'подписчик', 'подписчика', 'подписчиков') : plural(count, 'участник', 'участника', 'участников')}`;

  if (loading) {
    return <ChatInfoSkeleton onBack={() => safeBack(router, '/chat/' + chatId)} />;
  }

  // Пользователь ещё не участник: показываем карточку вступления с данными из поиска.
  if (notMember && !chat) {
    const fallbackTitle = String(params.title ?? (params.type === 'channel' ? 'Канал' : 'Группа'));
    const fallbackType = params.type === 'channel' ? 'channel' : 'group';
    const fallbackVisibility = normalizeVisibility(params.visibility);
    const fallbackMembers = Number(params.members) || 0;
    const isClosed = fallbackVisibility === 'closed';
    return (
      <ScrollView
        contentContainerStyle={{ padding: 12, paddingTop: 44, paddingBottom: CONTENT_BOTTOM_PAD }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.center}>
          <PressableScale
            onPress={() => safeBack(router, '/chat/' + chatId)}
            accessibilityRole="button"
            accessibilityLabel="Назад"
            style={[styles.backRow, { backgroundColor: theme.dark ? 'rgba(24,32,46,0.6)' : 'rgba(255,255,255,0.7)' }]}
          >
            <Ionicons name="chevron-back" size={20} color={theme.textPrimary} />
            <Text style={{ color: theme.textPrimary, fontWeight: '600', fontSize: 13 }}>Назад</Text>
          </PressableScale>

          <GlassCard glow padding={20} style={{ alignItems: 'center' }}>
            <Avatar name={fallbackTitle} size={78} hasModule={false} />
            <Text
              style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '700', marginTop: 12, textAlign: 'center' }}
            >
              {fallbackTitle}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 9, justifyContent: 'center' }}>
              <View style={[styles.fallbackBadge, { backgroundColor: theme.surfacePressed, borderColor: theme.line }]}>
                <Ionicons
                  name={fallbackType === 'channel' ? 'megaphone-outline' : 'people-outline'}
                  size={11}
                  color={theme.textSecondary}
                />
                <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '600' }}>
                  {fallbackType === 'channel' ? 'Канал' : 'Группа'}
                </Text>
              </View>
              <View style={[styles.fallbackBadge, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}>
                <Ionicons
                  name={
                    fallbackVisibility === 'private'
                      ? 'key-outline'
                      : fallbackVisibility === 'closed'
                        ? 'shield-half-outline'
                        : 'globe-outline'
                  }
                  size={11}
                  color={theme.accent}
                />
                <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '600' }}>
                  {visibilityLabel(fallbackVisibility, fallbackType)}
                </Text>
              </View>
              {fallbackMembers > 0 ? (
                <View
                  style={[styles.fallbackBadge, { backgroundColor: theme.surfacePressed, borderColor: theme.line }]}
                >
                  <Ionicons name="person-outline" size={11} color={theme.textSecondary} />
                  <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '600' }}>
                    {fallbackMembers} {fallbackType === 'channel' ? 'подписчиков' : 'участников'}
                  </Text>
                </View>
              ) : null}
            </View>

            {params.description ? (
              <LinkedText
                text={String(params.description)}
                style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 12, textAlign: 'center' }}
              />
            ) : null}

            <Text
              style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 12, textAlign: 'center' }}
            >
              {isClosed
                ? 'Это закрытая группа: отправьте заявку, и администратор её рассмотрит.'
                : fallbackVisibility === 'private'
                  ? 'Это частная группа: вступление возможно по приглашению.'
                  : 'Вы можете вступить в эту группу прямо сейчас.'}
            </Text>

            <View style={{ width: '100%', marginTop: 16 }}>
              {joinPending ? (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 7,
                    paddingVertical: 12,
                  }}
                >
                  <Ionicons name="hourglass-outline" size={16} color={theme.warning} />
                  <Text style={{ color: theme.warning, fontSize: 13, fontWeight: '600' }}>
                    Заявка отправлена, ожидайте одобрения
                  </Text>
                </View>
              ) : (
                <Btn
                  title={isClosed ? 'Подать заявку' : 'Вступить'}
                  loading={joinBusy}
                  onPress={() => void joinFromInfo()}
                />
              )}
            </View>
          </GlassCard>

          <Text style={{ color: theme.textDisabled, fontSize: 11, marginTop: 12, textAlign: 'center' }}>
            {loadError || 'Чтобы открыть чат, нужно вступить в него.'}
          </Text>
        </View>
      </ScrollView>
    );
  }

  if (loadError || !chat) {
    return (
      <View style={{ flex: 1, paddingTop: 44 }}>
        <EmptyState
          title="Чат не найден"
          subtitle={loadError || 'Возможно, чат удалён или вы не участник.'}
          actionLabel="Назад"
          onAction={() => safeBack(router, '/chat/' + chatId)}
        />
      </View>
    );
  }

  const deleteDialog = (
    <ConfirmDialog
      visible={confirm === 'delete'}
      title="Удалить чат?"
      message={
        '«Удалить у всех» — чат и сообщения удалятся на серверах (хранятся ещё 7 дней на случай обращения в поддержку).\n«Удалить только у себя» — чат и сообщения исчезнут только у вас, на сервере они сохранятся.'
      }
      confirmLabel="Удалить у всех"
      secondaryLabel="Удалить только у себя"
      onSecondary={() => void doDelete('me')}
      busy={deleteChat.isPending}
      onCancel={() => setConfirm('')}
      onConfirm={() => void doDelete('all')}
    />
  );

  if (managing && manageAvailable) {
    return (
      <>
        <InfoPage title={myRole === 'moderator' ? 'Модерация' : 'Управление'} onBack={() => setManaging(false)}>
          <View style={{ marginTop: 12 }}>
            <ManageTab chat={chat} myUsername={myUsername} onChanged={loadChat} onDelete={() => setConfirm('delete')} />
          </View>
        </InfoPage>
        {deleteDialog}
      </>
    );
  }

  return (
    <>
      <InfoPage
        background={profile?.background ?? null}
        onBack={() => safeBack(router, '/chat/' + chatId)}
        right={
          manageAvailable
            ? {
                label: manageLabel,
                badge: managePending || undefined,
                accessibilityLabel: 'Управление чатом',
                onPress: () => setManaging(true),
              }
            : undefined
        }
      >
        <InfoHeader
          name={title}
          subtitle={subtitle}
          subtitleAccent={Boolean(isDirect && profile?.online)}
          avatar={isDirect ? (profile?.avatar ?? peer?.avatar ?? null) : (chat.avatar ?? null)}
          moduleOnline={isDirect ? (profile?.moduleOnline ?? peer?.moduleOnline) : undefined}
          locked={encryption === 'e2e'}
          tag={
            isDirect
              ? undefined
              : visibilityLabel(normalizeVisibility(chat.visibility), isChannel ? 'channel' : 'group')
          }
        />

        <InfoQuickActions actions={quickActions} />

        {fromCache ? (
          <Text style={[styles.note, { color: theme.textSecondary }]}>
            Данные из локального кэша: связи с Hub нет, работает kMesh.
          </Text>
        ) : null}
        {blockedByMe ? (
          <Text style={[styles.note, { color: theme.danger }]}>Вы заблокировали этого пользователя.</Text>
        ) : profile?.blockedMe ? (
          <Text style={[styles.note, { color: theme.warning }]}>Пользователь ограничил возможность писать ему.</Text>
        ) : null}

        {isDirect && peer ? (
          <PeerDetails
            profile={profile}
            username={peer.username}
            badgeFacts={
              profile
                ? {
                    createdAt: profile.createdAt,
                    sharedChats: profile.sharedChats.length,
                    moduleOnline: profile.moduleOnline,
                  }
                : undefined
            }
          />
        ) : (
          <InfoSection>
            {chat.description ? <InfoRow value={chat.description} label="Описание" lines={20} linkify /> : null}
            {canInvite ? (
              <InfoRow
                icon="link-outline"
                value="Скопировать ссылку-приглашение"
                accent
                onPress={() => void copyShareLink()}
              />
            ) : null}
            {canManageTopics ? (
              <InfoRow
                icon="albums-outline"
                value="Топики"
                trailingText={topicsOn ? 'Вкл.' : 'Выкл.'}
                onPress={() =>
                  void api.api
                    .setTopicsEnabled(chatId, !topicsOn)
                    .then(() => topicsQ.refetch())
                    .catch((e) => pushToast({ kind: 'error', message: humanError(e) }))
                }
              />
            ) : null}
          </InfoSection>
        )}

        {/* Голосовые/текстовые топики группы: из карточки информации можно сразу
            войти в голосовой топик (постоянная комната, телефон никому не звонит). */}
        {!isDirect && type === 'group' && topicsOn && (topicsQ.data?.topics.length ?? 0) > 0 ? (
          <InfoSection title="Топики">
            {topicsQ.data!.topics.map((t) => (
              <InfoRow
                key={t.id}
                icon={t.kind === 'voice' ? 'volume-high' : 'pricetag-outline'}
                value={t.title}
                label={
                  t.kind === 'voice'
                    ? `Голосовой топик · ${t.members.length} ${t.members.length === 1 ? 'участник' : t.members.length < 5 ? 'участника' : 'участников'}`
                    : 'Текстовый топик'
                }
                trailing={t.kind === 'voice' ? 'call-outline' : undefined}
                onPress={
                  t.kind === 'voice'
                    ? () => {
                        const s = useCallStore.getState();
                        // Не обрываем другой звонок входом в топик: сначала надо выйти.
                        if (s.session && s.session.topicId !== t.id) {
                          pushToast({ kind: 'info', message: 'Вы уже в звонке' });
                          return;
                        }
                        s.openCall({
                          chatId,
                          chatType: 'group',
                          joinId: '',
                          title: t.title,
                          mesh: false,
                          topicId: t.id,
                        });
                      }
                    : undefined
                }
              />
            ))}
          </InfoSection>
        ) : null}

        <InfoSection>
          <InfoRow
            icon="folder-outline"
            value="Общие медиа"
            label="Медиа, файлы, ссылки и голосовые"
            trailing="chevron-forward"
            onPress={() => router.push(`/chat/${chatId}/media` as never)}
          />
        </InfoSection>

        {backgroundOpen && chat.canSetBackground ? (
          <GlassCard style={{ marginTop: 10, padding: 14 }}>
            <BackgroundSetting
              title={isDirect ? 'Фон чата' : isChannel ? 'Фон канала' : 'Фон группы'}
              hint={
                isDirect
                  ? 'Фон видят оба участника. В чате появится уведомление о смене фона.'
                  : 'Фон видят все участники. Менять его могут владелец и роли с правом «Смена фона».'
              }
              current={chat.background ?? null}
              onSave={async (image) => {
                const next = await api.api.setChatBackground(chat.id, image);
                setChat(next as never);
                void qc.invalidateQueries({ queryKey: ['chats'] });
                void qc.invalidateQueries({ queryKey: ['chat', chat.id] });
              }}
              onRemove={async () => {
                const next = await api.api.deleteChatBackground(chat.id);
                setChat(next as never);
                void qc.invalidateQueries({ queryKey: ['chats'] });
                void qc.invalidateQueries({ queryKey: ['chat', chat.id] });
              }}
            />
          </GlassCard>
        ) : null}

        {pinned ? (
          <View style={{ marginTop: 10 }}>
            <PinnedCard
              text={pinnedText}
              username={pinned.senderUsername}
              loading={unpinLoading}
              onUnpin={() => void unpin()}
            />
          </View>
        ) : null}

        <View style={{ marginTop: 10 }}>
          <InfoTabs tabs={tabs} value={activeTab} onChange={setTab} />
        </View>

        <MotiView
          key={activeTab}
          from={reduced ? { opacity: 0 } : { opacity: 0, translateX: 10 }}
          animate={{ opacity: 1, translateX: 0 }}
          transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
        >
          {activeTab === 'members' ? (
            <>
              {canInvite ? (
                <View style={{ marginBottom: 10 }}>
                  <InfoSection>
                    <InfoRow
                      icon="person-add-outline"
                      value={isChannel ? 'Добавить подписчиков' : 'Добавить участников'}
                      accent
                      onPress={() => setInviteOpen(true)}
                    />
                  </InfoSection>
                </View>
              ) : null}
              <MembersTab
                members={members}
                myUsername={myUsername}
                type={type}
                myRole={myRole}
                canManage={canManagePeople}
                onChangeRole={canManagePeople ? changeMemberRole : undefined}
                onRemove={removeChatMember}
                onInviteOverride={canManagePeople ? changeInviteOverride : undefined}
                onBotPermission={canManagePeople ? changeBotPermission : undefined}
                onMute={canMutePeople ? muteChatMember : undefined}
                onUnmute={canMutePeople ? unmuteChatMember : undefined}
                onRefresh={loadChat}
                onOpenUser={(u) => router.push(`/user/${u}` as never)}
              />
            </>
          ) : activeTab === 'media' ? (
            <MediaTab messages={messages} />
          ) : activeTab === 'files' ? (
            <FilesTab messages={messages} />
          ) : (
            <GlassCard padding={8}>
              <SharedChatsList chats={sharedChats} onOpen={(id) => router.push(`/chat/${id}` as never)} />
            </GlassCard>
          )}
        </MotiView>

        <Text style={[styles.note, { color: theme.textSecondary }]}>
          {encryption === 'e2e'
            ? 'Секретный чат: ключ хранится только на устройствах участников.'
            : 'История шифруется серверным ключом и доступна на ваших устройствах.'}
        </Text>
      </InfoPage>

      <ActionSheet visible={moreOpen} actions={more} onClose={() => setMoreOpen(false)} />
      {isDirect && peer ? (
        <>
          <ProfileQrModal
            visible={qrOpen}
            username={peer.username}
            displayName={title}
            onClose={() => setQrOpen(false)}
          />
          <InviteToChatModal
            visible={addToChatOpen}
            username={peer.username}
            displayName={title}
            onClose={() => setAddToChatOpen(false)}
          />
        </>
      ) : null}

      <InviteMembersModal
        visible={inviteOpen}
        chatId={chatId}
        title={chat?.title ?? ''}
        onClose={() => setInviteOpen(false)}
      />

      <ConfirmModal
        visible={confirm === 'leave'}
        title="Покинуть чат?"
        message="Вы перестанете получать сообщения этого чата. Вернуться можно будет по приглашению."
        confirmLabel="Покинуть"
        loading={leaveChat.isPending}
        onClose={() => setConfirm('')}
        onConfirm={() => void doLeave()}
      />
      {deleteDialog}
      <ConfirmModal
        visible={confirm === 'block'}
        title="Заблокировать пользователя?"
        message="Пользователь не сможет писать вам. Разблокировать можно здесь же, в меню «Ещё»."
        confirmLabel="Заблокировать"
        loading={setBlock.isPending}
        onClose={() => setConfirm('')}
        onConfirm={() => void doBlock()}
      />
      <ReportModal
        visible={reportOpen}
        loading={reportUser.isPending}
        onClose={() => setReportOpen(false)}
        onSubmit={(reason, note) => void sendReport(reason, note)}
      />
    </>
  );
}

function plural(n: number, one: string, few: string, many: string): string {
  const d = n % 10;
  const h = n % 100;
  if (d === 1 && h !== 11) return one;
  return d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

const styles = StyleSheet.create({
  note: { fontSize: 12, lineHeight: 17, textAlign: 'center', marginTop: 10, paddingHorizontal: 16 },
  center: { width: '100%', maxWidth: 720, alignSelf: 'center' },
  profileLink: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, marginTop: 10 },
  backRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    marginBottom: 10,
  },
  fallbackBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
});


export default function ChatInfoScreenRouteScreen() {
  return (
    <ScreenTransition kind="origin" webOnly>
      <ChatInfoScreenRoute />
    </ScreenTransition>
  );
}
