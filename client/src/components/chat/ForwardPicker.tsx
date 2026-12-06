import React from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { useChats, useSearchUsers } from '../../data/queries';
import type { Chat, SearchUser } from '../../data/api';

export type ForwardTarget = { kind: 'chat'; chat: Chat } | { kind: 'user'; user: SearchUser };

type Row =
  | { key: string; type: 'header'; title: string }
  | { key: string; type: 'chat'; chat: Chat; title: string; sub: string }
  | { key: string; type: 'user'; user: SearchUser };

/** Окно выбора получателя пересылки: существующие чаты + поиск пользователей без чата. */
export function ForwardPicker({
  visible,
  myUsername,
  onClose,
  onPick,
}: {
  visible: boolean;
  myUsername: string;
  onClose: () => void;
  onPick: (target: ForwardTarget) => void;
}) {
  const theme = useTheme();
  const [q, setQ] = React.useState('');
  const chatsQuery = useChats();
  const query = q.trim().replace(/^@/, '');
  const search = useSearchUsers(query);

  React.useEffect(() => {
    if (!visible) setQ('');
  }, [visible]);

  const rows = React.useMemo<Row[]>(() => {
    const me = myUsername.toLowerCase();
    const chats = ((chatsQuery.data as Chat[] | undefined) ?? []).filter(
      (c) => c.type !== 'channel' || c.canPublish === true,
    );
    const lower = query.toLowerCase();
    const known = new Set<string>();
    const chatRows: Row[] = [];
    for (const c of chats) {
      const peer = c.type === 'direct' ? c.members?.find((m) => m.username.toLowerCase() !== me) : undefined;
      const title = c.type === 'direct' ? peer?.displayName || peer?.username || c.title : c.title;
      if (peer && c.encryption !== 'e2e') known.add(peer.username.toLowerCase());
      if (lower && !title.toLowerCase().includes(lower) && !(peer?.username ?? '').toLowerCase().includes(lower))
        continue;
      chatRows.push({
        key: `c:${c.id}`,
        type: 'chat',
        chat: c,
        title,
        sub:
          c.encryption === 'e2e'
            ? 'секретный чат'
            : c.type === 'direct'
              ? `@${peer?.username ?? ''}`
              : c.type === 'channel'
                ? 'канал'
                : 'группа',
      });
    }
    const out: Row[] = [];
    if (chatRows.length) out.push({ key: 'h:chats', type: 'header', title: 'Чаты' }, ...chatRows);
    if (query.length >= 2) {
      const users = (search.data ?? []).filter(
        (u) => u.username.toLowerCase() !== me && !known.has(u.username.toLowerCase()),
      );
      if (users.length) {
        out.push({ key: 'h:users', type: 'header', title: 'Другие пользователи' });
        for (const u of users) out.push({ key: `u:${u.id}`, type: 'user', user: u });
      }
    }
    return out;
  }, [chatsQuery.data, search.data, query, myUsername]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={{
          flex: 1,
          backgroundColor: 'rgba(0,0,0,0.5)',
          justifyContent: 'center',
          alignItems: 'center',
          padding: 16,
        }}
        onPress={onClose}
      >
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={{
            width: '100%',
            maxWidth: 420,
            maxHeight: '86%',
            borderRadius: 22,
            padding: 14,
            gap: 10,
            backgroundColor: theme.surfaceElevated,
            borderWidth: 1,
            borderColor: theme.line,
          }}
        >
          <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }}>Переслать</Text>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingHorizontal: 12,
              borderRadius: 12,
              backgroundColor: theme.surface,
            }}
          >
            <Ionicons name="search" size={16} color={theme.textSecondary} />
            <TextInput
              value={q}
              onChangeText={setQ}
              placeholder="Поиск по имени или @username"
              placeholderTextColor={theme.textDisabled}
              autoCapitalize="none"
              autoCorrect={false}
              style={{ flex: 1, color: theme.textPrimary, paddingVertical: 10, fontSize: 15 }}
            />
            {search.isFetching && query.length >= 2 ? <ActivityIndicator size="small" color={theme.accent} /> : null}
          </View>
          <FlatList
            data={rows}
            keyExtractor={(r) => r.key}
            keyboardShouldPersistTaps="handled"
            style={{ flexGrow: 0 }}
            ListEmptyComponent={
              <Text style={{ color: theme.textSecondary, textAlign: 'center', padding: 18 }}>
                {query.length >= 2 ? 'Ничего не найдено' : 'Чатов пока нет — найдите пользователя по имени'}
              </Text>
            }
            renderItem={({ item }) => {
              if (item.type === 'header') {
                return (
                  <Text
                    style={{
                      color: theme.textSecondary,
                      fontSize: 12,
                      fontWeight: '700',
                      paddingTop: 8,
                      paddingBottom: 4,
                    }}
                  >
                    {item.title}
                  </Text>
                );
              }
              const name = item.type === 'chat' ? item.title : item.user.displayName || item.user.username;
              const sub = item.type === 'chat' ? item.sub : `@${item.user.username}`;
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Переслать: ${name}`}
                  onPress={() =>
                    onPick(item.type === 'chat' ? { kind: 'chat', chat: item.chat } : { kind: 'user', user: item.user })
                  }
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingVertical: 8,
                    paddingHorizontal: 6,
                    borderRadius: 12,
                    backgroundColor: pressed ? theme.surfacePressed : 'transparent',
                  })}
                >
                  <Avatar name={name} size={38} avatar={item.type === 'user' ? (item.user.avatar ?? null) : null} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '600' }} numberOfLines={1}>
                      {name}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>
                      {sub}
                    </Text>
                  </View>
                </Pressable>
              );
            }}
          />
          <Pressable onPress={onClose} accessibilityRole="button" style={{ paddingVertical: 10, alignItems: 'center' }}>
            <Text style={{ color: theme.textSecondary, fontSize: 15, fontWeight: '600' }}>Отмена</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
