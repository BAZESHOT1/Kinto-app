/**
 * Админка «Поддержка»: слева список обращений (те же строки, что в списке чатов), справа диалог (тот же экран чата,
 * встроенный в панель) и панель эмодзи/стикеров/GIF. Администратор отвечает от имени «Поддержка»: Hub скрывает
 * его имя от пользователя. Шифрование — серверный ключ чата (см. services/hub/src/support.ts).
 */
import React from 'react';
import { Pressable, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as api from '../../data/api';
import type { Chat, Envelope, SupportFilter, SupportTicket } from '../../data/api';
import { useTheme } from '../../theme/useTheme';
import { useLayoutInsets } from '../../theme/useLayoutInsets';
import { useStore } from '../../state/useStore';
import { humanError } from '../../data/queries';
import { storeServerChatKey } from '../../data/chatkit';
import { decryptEnvelopeAuto } from '../../data/messaging';
import { fromB64 } from '../../crypto/core';
import { getComposerHandlers } from '../../state/composerBus';
import { EmptyState } from '../EmptyState';
import { SettingsRowsSkeleton } from '../skeletons/PageSkeletons';
import { ShellMetricsContext, type ShellMetrics } from '../AppShell';
import { EmojiPanel } from '../stickers/EmojiPanel';
import { ChatRow } from '../../../app/(app)/chats';
import { ChatScreen } from '../../../app/(app)/chat/[id]';

const FILTERS: { id: SupportFilter; label: string }[] = [
  { id: 'all', label: 'Все' },
  { id: 'open', label: 'Не решённые' },
  { id: 'closed', label: 'Решённые' },
];

/** Обращение в виде «чата» для строки списка: превью (text) подставляется после расшифровки. */
function ticketToChat(t: SupportTicket, text: string | undefined): Chat {
  const m = t.lastMessage;
  return {
    id: t.chatId,
    type: 'direct',
    title: t.displayName || t.username,
    visibility: 'private',
    description: '',
    encryption: 'server',
    createdAt: t.updatedAt,
    updatedAt: t.updatedAt,
    lastSeq: m?.seq ?? 0,
    unread: t.unread,
    archived: false,
    pinnedMessage: null,
    members: [],
    avatar: t.avatar,
    lastMessage: m
      ? ({
          id: m.id,
          seq: m.seq,
          kind: m.kind,
          createdAt: m.createdAt,
          senderUserId: m.fromUser ? t.userId : '',
          senderUsername: m.fromUser ? t.username : 'support',
          text: m.kind === 'system' ? (m.systemText ?? '') : (text ?? ''),
        } as NonNullable<Chat['lastMessage']>)
      : null,
  };
}

export function SupportPanel() {
  const theme = useTheme();
  const qc = useQueryClient();
  const { width, height } = useWindowDimensions();
  const insets = useLayoutInsets();
  const myUsername = useStore((s) => s.me?.username ?? '');
  const wide = width >= 900;
  const showEmoji = width >= 1250;
  const [filter, setFilter] = React.useState<SupportFilter>('all');
  const [selected, setSelected] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [previews, setPreviews] = React.useState<Record<string, { id: string; text: string }>>({});

  const tickets = useQuery({
    queryKey: ['admin', 'support', 'tickets', filter],
    queryFn: () => api.api.adminSupportTickets(filter),
    // Запасной опрос: основное обновление приходит событием support_updated.
    refetchInterval: 60_000,
  });
  const list = tickets.data?.tickets ?? [];
  const current = list.find((t) => t.chatId === selected) ?? null;

  // Превью последнего сообщения: ключ чата — админский маршрут (без входа в чат), текст расшифровывается на клиенте.
  React.useEffect(() => {
    let alive = true;
    void (async () => {
      for (const t of list) {
        const m = t.lastMessage;
        if (!alive) return;
        if (!m || m.kind === 'system' || previews[t.chatId]?.id === m.id) continue;
        try {
          if (m.scheme === 'server') {
            const k = await api.api.adminSupportKey(t.chatId, m.keyVersion ?? undefined);
            await storeServerChatKey(t.chatId, k.version, fromB64(k.key));
          }
          const env = {
            ...m,
            chatId: t.chatId,
            keyVersion: m.keyVersion ?? undefined,
            replyTo: null,
            senderUserId: m.fromUser ? t.userId : '',
            senderUsername: m.fromUser ? t.username : 'support',
            senderDeviceId: '',
          } as unknown as Envelope;
          const vm = await decryptEnvelopeAuto(env, ticketToChat(t, undefined), myUsername);
          if (alive) setPreviews((p) => ({ ...p, [t.chatId]: { id: m.id, text: vm.text ?? '' } }));
        } catch {
          /* превью не критично: останется «Сообщение» */
        }
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, myUsername]);

  const toggleStatus = async (t: SupportTicket) => {
    setBusy(true);
    try {
      if (t.status === 'open') await api.api.adminSupportClose(t.chatId);
      else await api.api.adminSupportReopen(t.chatId);
      await qc.invalidateQueries({ queryKey: ['admin', 'support'] });
      useStore
        .getState()
        .pushToast({
          kind: 'success',
          message: t.status === 'open' ? 'Обращение закрыто' : 'Обращение открыто заново',
        });
    } catch (e) {
      useStore.getState().pushToast({ kind: 'error', message: humanError(e) });
    } finally {
      setBusy(false);
    }
  };

  // Встроенный диалог живёт вне оболочки приложения: обнуляем её отступы, чтобы экран чата заполнил свой блок.
  const embeddedMetrics = React.useMemo<ShellMetrics>(
    () => ({
      insets: { ...insets, top: 0, left: 0 },
      wide: false,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      rightPaneWidth: 0,
    }),
    [insets],
  );

  const boxH = Math.max(480, height - 260);
  const listW = wide ? 360 : undefined;
  const showList = wide || !current;
  const showDialog = wide || Boolean(current);

  const listView = (
    <View
      style={{ width: listW, flex: wide ? undefined : 1, borderRightWidth: wide ? 1 : 0, borderRightColor: theme.line }}
    >
      <View style={{ flexDirection: 'row', gap: 6, padding: 10 }}>
        {FILTERS.map((f) => {
          const active = filter === f.id;
          return (
            <Pressable
              key={f.id}
              onPress={() => setFilter(f.id)}
              accessibilityRole="button"
              accessibilityLabel={`Фильтр: ${f.label}`}
              style={{
                paddingHorizontal: 12,
                paddingVertical: 7,
                borderRadius: 999,
                backgroundColor: active ? theme.accent : theme.surface,
              }}
            >
              <Text style={{ color: active ? theme.onAccent : theme.textSecondary, fontSize: 13, fontWeight: '600' }}>
                {f.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {tickets.isLoading ? (
        <View style={{ marginTop: 12 }}>
          <SettingsRowsSkeleton rows={5} />
        </View>
      ) : tickets.isError ? (
        <Text style={{ color: theme.danger, padding: 16 }}>{humanError(tickets.error)}</Text>
      ) : list.length === 0 ? (
        <EmptyState
          icon="chatbubbles-outline"
          title="Обращений нет"
          subtitle="Здесь появятся пользователи, написавшие в поддержку."
        />
      ) : (
        <View style={{ flex: 1, overflow: 'scroll' as never }}>
          {list.map((t) => (
            <View
              key={t.chatId}
              style={{
                backgroundColor: t.chatId === selected ? theme.surface : 'transparent',
                opacity: t.status === 'closed' ? 0.6 : 1,
              }}
            >
              <ChatRow
                chat={ticketToChat(t, previews[t.chatId]?.text)}
                title={t.displayName || t.username}
                myUsername={myUsername}
                unread={t.unread}
                pinned={false}
                muted={false}
                noWarmUp
                onOpen={() => setSelected(t.chatId)}
              />
            </View>
          ))}
        </View>
      )}
    </View>
  );

  const dialogView = (
    <View style={{ flex: 1, minWidth: 0 }}>
      {current ? (
        <>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingHorizontal: 12,
              paddingVertical: 8,
              borderBottomWidth: 1,
              borderBottomColor: theme.line,
              zIndex: 50,
            }}
          >
            {!wide ? (
              <Pressable
                onPress={() => setSelected(null)}
                accessibilityRole="button"
                accessibilityLabel="К списку обращений"
                hitSlop={8}
              >
                <Ionicons name="chevron-back" size={22} color={theme.textPrimary} />
              </Pressable>
            ) : null}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.textPrimary, fontWeight: '600' }} numberOfLines={1}>
                {current.displayName || current.username} · @{current.username}
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
                {current.status === 'open' ? 'Не решено' : 'Решено'}
              </Text>
            </View>
            <Pressable
              onPress={() => void toggleStatus(current)}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel={current.status === 'open' ? 'Закрыть обращение' : 'Открыть заново'}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 8,
                borderRadius: 12,
                backgroundColor: current.status === 'open' ? theme.accent : theme.surface,
                opacity: busy ? 0.6 : 1,
              }}
            >
              <Text
                style={{
                  color: current.status === 'open' ? theme.onAccent : theme.textPrimary,
                  fontWeight: '600',
                  fontSize: 13,
                }}
              >
                {current.status === 'open' ? 'Закрыть обращение' : 'Открыть заново'}
              </Text>
            </Pressable>
          </View>
          <ShellMetricsContext.Provider value={embeddedMetrics}>
            <View style={{ flex: 1, position: 'relative', overflow: 'hidden' }}>
              <ChatScreen key={current.chatId} forcedId={current.chatId} />
            </View>
          </ShellMetricsContext.Provider>
        </>
      ) : (
        <View style={{ flex: 1, justifyContent: 'center' }}>
          <EmptyState
            icon="headset-outline"
            title="Выберите обращение"
            subtitle="Диалог откроется здесь. Ответ уйдёт от имени «Поддержка»."
          />
        </View>
      )}
    </View>
  );

  return (
    <View
      style={{
        height: boxH,
        flexDirection: 'row',
        borderWidth: 1,
        borderColor: theme.line,
        borderRadius: 18,
        overflow: 'hidden',
        marginBottom: 14,
      }}
    >
      {showList ? listView : null}
      {showDialog ? dialogView : null}
      {showEmoji && current ? (
        <View style={{ width: 300, borderLeftWidth: 1, borderLeftColor: theme.line }}>
          <EmojiPanel
            variant="side"
            onEmoji={(e) => getComposerHandlers()?.emoji(e)}
            onSticker={(s) => getComposerHandlers()?.sticker(s)}
            onGif={(g, bytes) => getComposerHandlers()?.gif(g, bytes)}
          />
        </View>
      ) : null}
    </View>
  );
}
