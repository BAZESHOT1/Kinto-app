/**
 * Шапка экрана управления: кто вы в этом чате, что можете делать и что
 * закрыто ролью. Один взгляд отвечает на вопрос «почему у меня нет раздела»,
 * вместо того чтобы молча прятать половину настроек.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { GlassCard } from '../profile/Glass';
import { ManageBadge } from './ManageUI';
import {
  ROLE_META,
  canManageScheduled,
  canModerateComments,
  canViewStats,
  hasRight,
  manageDeniedReason,
  roleOf,
  type ManageChat,
} from './ManageTypes';

interface Capability {
  key: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  allowed: boolean;
  reason?: string;
}

/** Полный список возможностей роли в порядке важности; denied-строки режем по лимиту. */
function capabilitiesOf(chat: ManageChat, username: string): Capability[] {
  const role = roleOf(chat, username);
  const list: Capability[] = [
    { key: 'info', label: 'Информация и оформление', icon: 'create-outline', allowed: hasRight(chat, username, 'manageInfo') },
    { key: 'members', label: 'Участники и роли', icon: 'people-outline', allowed: hasRight(chat, username, 'manageMembers') || hasRight(chat, username, 'manageRoles') },
    { key: 'requests', label: 'Заявки на вступление', icon: 'mail-unread-outline', allowed: hasRight(chat, username, 'manageRequests') },
    { key: 'bans', label: 'Блокировки и заглушения', icon: 'ban-outline', allowed: hasRight(chat, username, 'manageBans') },
    {
      key: 'stats',
      label: 'Статистика постов',
      icon: 'stats-chart-outline',
      allowed: canViewStats(chat, username),
      reason: manageDeniedReason(chat, username, 'stats'),
    },
    {
      key: 'scheduled',
      label: 'Отложенные публикации',
      icon: 'calendar-outline',
      allowed: canManageScheduled(chat, username),
      reason: manageDeniedReason(chat, username, 'scheduled'),
    },
    { key: 'links', label: 'Ссылки-приглашения', icon: 'link-outline', allowed: hasRight(chat, username, 'manageInvites') },
    { key: 'audit', label: 'Журнал действий', icon: 'receipt-outline', allowed: role === 'owner' || role === 'admin' },
    { key: 'rights', label: 'Матрица прав ролей', icon: 'shield-checkmark-outline', allowed: role === 'owner' },
    { key: 'danger', label: 'Передача владения и удаление', icon: 'warning-outline', allowed: role === 'owner' },
  ];
  // Комментарии - только у каналов: в группе строка-замок была бы шумом.
  if (chat.type === 'channel') {
    list.splice(4, 0, {
      key: 'comments',
      label: 'Модерация комментариев',
      icon: 'chatbubble-ellipses-outline',
      allowed: canModerateComments(chat, username),
      reason: manageDeniedReason(chat, username, 'comments'),
    });
  }
  return list;
}

export function ManageRoleCard({ chat, myUsername }: { chat: ManageChat; myUsername: string }) {
  const theme = useTheme();
  const role = roleOf(chat, myUsername);
  const meta = ROLE_META[role];
  const caps = React.useMemo(() => capabilitiesOf(chat, myUsername), [chat, myUsername]);
  const allowed = caps.filter((c) => c.allowed);
  const denied = caps.filter((c) => !c.allowed).slice(0, 3);

  return (
    <GlassCard padding={14} glow>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View
          style={{
            width: 38,
            height: 38,
            borderRadius: 12,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: theme.accentSoft,
          }}
        >
          <Ionicons name={meta.icon} size={19} color={theme.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 15.5, fontWeight: '800' }}>
            Управление {chat.type === 'channel' ? 'каналом' : 'группой'}
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }} numberOfLines={1}>
            {chat.title || 'Без названия'}
          </Text>
        </View>
        <ManageBadge text={meta.label} tone={meta.tone} />
      </View>

      <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 10 }}>{meta.summary}</Text>

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 10 }}>
        {allowed.slice(0, 6).map((cap) => (
          <View
            key={cap.key}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 4,
              borderRadius: 999,
              paddingHorizontal: 8,
              paddingVertical: 3,
              backgroundColor: theme.successSoft,
            }}
          >
            <Ionicons name="checkmark" size={10} color={theme.success} />
            <Text style={{ color: theme.success, fontSize: 10.5, fontWeight: '700' }}>{cap.label}</Text>
          </View>
        ))}
        {allowed.length > 6 ? (
          <View
            style={{
              borderRadius: 999,
              paddingHorizontal: 8,
              paddingVertical: 3,
              backgroundColor: theme.surfacePressed,
            }}
          >
            <Text style={{ color: theme.textSecondary, fontSize: 10.5, fontWeight: '700' }}>
              +{allowed.length - 6}
            </Text>
          </View>
        ) : null}
      </View>

      {denied.length ? (
        <View style={{ gap: 4, marginTop: 8 }}>
          {denied.map((cap) => (
            <View key={cap.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <Ionicons name="lock-closed-outline" size={11} color={theme.textDisabled} />
              <Text style={{ color: theme.textDisabled, fontSize: 10.5, flex: 1 }} numberOfLines={1}>
                {cap.label}: {cap.reason}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </GlassCard>
  );
}
