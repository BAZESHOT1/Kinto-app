/**
 * Вкладка «Управление»: одна страница для владельца, администратора и
 * модератора канала/группы.
 *
 * Роль определяет не только набор подразделов, но и их группировку:
 *  - «Модерация» — заявки, блокировки, комментарии, журнал;
 *  - «Контент» — статистика постов и отложенные публикации;
 *  - «Настройки» — информация, права, ссылки, приглашения, опасные действия.
 * Шапка объясняет, что роль может и что закрыто, чтобы недоступные разделы не
 * исчезали молча. Внутри разделов действия без прав гасятся с причиной.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../../theme/useTheme';
import { useChatPermissionsSafe, useJoinRequestsSafe } from './ManageData';
import { ManageChips } from './ManageUI';
import { ManageRoleCard } from './ManageRoleCard';
import { ManageInfo } from './ManageInfo';
import { ManagePermissions } from './ManagePermissions';
import { ManageInvites } from './ManageInvites';
import { ManageInvitePolicy } from './ManageInvitePolicy';
import { ManageRequests } from './ManageRequests';
import { ManageBans } from './ManageBans';
import { ManageAudit } from './ManageAudit';
import { ManageDanger } from './ManageDanger';
import { ManageComments } from './ManageComments';
import { ManageStats } from './ManageStats';
import { ManageScheduled } from './ManageScheduled';
import {
  canManageScheduled,
  canModerateComments,
  canViewStats,
  hasRight,
  resolvePermissions,
  roleOf,
  type ManageChat,
} from './ManageTypes';

interface NavItem {
  key: string;
  label: string;
  badge?: number;
  icon: React.ComponentProps<typeof ManageChips>['items'][number]['icon'];
}

interface NavGroup {
  key: string;
  label: string;
  hint: string;
  items: NavItem[];
}

export function ManageTab({
  chat,
  myUsername,
  onChanged,
  onDelete,
}: {
  chat: ManageChat;
  myUsername: string;
  onChanged: () => Promise<void> | void;
  onDelete: () => void;
}) {
  const theme = useTheme();
  const role = roleOf(chat, myUsername);
  const isOwner = role === 'owner';
  const canInfo = hasRight(chat, myUsername, 'manageInfo');
  const canInvites = hasRight(chat, myUsername, 'manageInvites');
  const canRequests = hasRight(chat, myUsername, 'manageRequests');
  const canBans = hasRight(chat, myUsername, 'manageBans');
  const canAudit = isOwner || role === 'admin';
  const canComments = canModerateComments(chat, myUsername);
  const canStats = canViewStats(chat, myUsername);
  const canScheduled = canManageScheduled(chat, myUsername);

  const requests = useJoinRequestsSafe(chat.id);
  const pendingCount = requests.data.length || chat.pendingRequests || 0;
  const fallbackPerms = React.useMemo(
    () => resolvePermissions(chat),
    [chat.id, chat.permissions, chat.ownerUsername, chat.myRole],
  );
  const perms = useChatPermissionsSafe(chat.id, fallbackPerms);
  const qc = useQueryClient();

  // Действия ниже дергают api напрямую; принудительно обновляем список чатов,
  // чтобы бейдж заявок и роли в списке не отставали.
  const refresh = React.useCallback(async () => {
    await qc.invalidateQueries({ queryKey: ['chats'] });
    await qc.invalidateQueries({ queryKey: ['requests', chat.id] });
    await qc.invalidateQueries({ queryKey: ['invites', chat.id] });
    await qc.invalidateQueries({ queryKey: ['bans', chat.id] });
    await qc.invalidateQueries({ queryKey: ['audit', chat.id] });
    // Скрытие/удаление комментариев меняет счётчик под постом и сводку канала.
    await qc.invalidateQueries({ queryKey: ['messages', chat.id] });
    await qc.invalidateQueries({ queryKey: ['channel-stats', chat.id] });
    await qc.invalidateQueries({ queryKey: ['comment-review', chat.id] });
    await qc.invalidateQueries({ queryKey: ['scheduled-posts', chat.id, myUsername] });
    await onChanged();
  }, [qc, chat.id, myUsername, onChanged]);

  const groups = React.useMemo<NavGroup[]>(() => {
    const overview: NavItem[] = [{ key: 'info', label: 'Информация', icon: 'information-circle-outline' }];
    const moderation: NavItem[] = [];
    if (canComments) moderation.push({ key: 'comments', label: 'Комментарии', icon: 'chatbubble-ellipses-outline' });
    if (canRequests) moderation.push({ key: 'requests', label: 'Заявки', badge: pendingCount, icon: 'mail-unread-outline' });
    if (canBans) moderation.push({ key: 'bans', label: 'Блокировки', icon: 'ban-outline' });
    if (canAudit) moderation.push({ key: 'audit', label: 'Журнал', icon: 'receipt-outline' });
    const content: NavItem[] = [];
    if (canStats) content.push({ key: 'stats', label: 'Статистика', icon: 'stats-chart-outline' });
    if (canScheduled) content.push({ key: 'scheduled', label: 'Отложенные', icon: 'calendar-outline' });
    const settings: NavItem[] = [];
    if (isOwner) settings.push({ key: 'rights', label: 'Права', icon: 'shield-checkmark-outline' });
    if (canInvites) settings.push({ key: 'links', label: 'Ссылки', icon: 'link-outline' });
    if (isOwner || canInvites) settings.push({ key: 'policy', label: 'Приглашения', icon: 'person-add-outline' });
    if (isOwner) settings.push({ key: 'danger', label: 'Опасное', icon: 'warning-outline' });

    return [
      { key: 'overview', label: 'Обзор', hint: 'Карточка чата и оформление', items: overview },
      { key: 'moderation', label: 'Модерация', hint: 'Заявки, блокировки, комментарии', items: moderation },
      { key: 'content', label: 'Контент', hint: 'Статистика и отложенные посты', items: content },
      { key: 'settings', label: 'Настройки', hint: 'Права, ссылки, опасные действия', items: settings },
    ].filter((g) => g.items.length > 0);
  }, [
    isOwner,
    canInvites,
    canRequests,
    canBans,
    canAudit,
    canComments,
    canStats,
    canScheduled,
    pendingCount,
  ]);

  const allKeys = React.useMemo(() => groups.flatMap((g) => g.items.map((i) => i.key)), [groups]);
  const [tab, setTab] = React.useState(canRequests && pendingCount > 0 ? 'requests' : 'info');

  // После смены роли/прав активный подраздел может исчезнуть — возвращаемся к «Информации».
  React.useEffect(() => {
    if (!allKeys.includes(tab)) setTab('info');
  }, [allKeys, tab]);

  return (
    <View>
      <ManageRoleCard chat={chat} myUsername={myUsername} />

      <View style={{ gap: 8, marginTop: 10 }}>
        {groups.map((group) => (
          <View key={group.key}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4, marginBottom: 4 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '800', letterSpacing: 0.3 }}>
                {group.label.toUpperCase()}
              </Text>
              <Text style={{ color: theme.textDisabled, fontSize: 10.5, flex: 1 }} numberOfLines={1}>
                {group.hint}
              </Text>
            </View>
            <ManageChips items={group.items} value={tab} onChange={setTab} />
          </View>
        ))}
      </View>

      <View style={{ marginTop: 12 }}>
        {tab === 'info' ? <ManageInfo chat={chat} canEdit={canInfo} onChanged={refresh} /> : null}

        {tab === 'comments' && canComments ? (
          <ManageComments chat={chat} myUsername={myUsername} onChanged={refresh} />
        ) : null}

        {tab === 'requests' && canRequests ? <ManageRequests chatId={chat.id} onChanged={refresh} /> : null}

        {tab === 'bans' && canBans ? <ManageBans chat={chat} onChanged={refresh} /> : null}

        {tab === 'audit' && canAudit ? <ManageAudit chat={chat} /> : null}

        {tab === 'stats' && canStats ? (
          <ManageStats chat={chat} myUsername={myUsername} onOpenComments={() => setTab('comments')} />
        ) : null}

        {tab === 'scheduled' && canScheduled ? (
          <ManageScheduled chat={chat} myUsername={myUsername} onChanged={refresh} />
        ) : null}

        {tab === 'rights' && isOwner ? (
          <ManagePermissions
            chatId={chat.id}
            permissions={perms.permissions}
            loading={perms.loading}
            onSaved={async () => {
              await perms.refetch();
              await refresh();
            }}
          />
        ) : null}

        {tab === 'links' && canInvites ? <ManageInvites chatId={chat.id} chatTitle={chat.title} onChanged={refresh} /> : null}

        {tab === 'policy' && (isOwner || canInvites) ? <ManageInvitePolicy chat={chat} onChanged={refresh} /> : null}

        {tab === 'danger' && isOwner ? <ManageDanger chat={chat} onChanged={refresh} onDelete={onDelete} /> : null}
      </View>
    </View>
  );
}
