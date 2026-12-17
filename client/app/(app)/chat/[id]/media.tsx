/**
 * «Общие медиа» чата (/chat/:id/media): медиа / файлы / ссылки / голосовые одним
 * серверным эндпоинтом GET /v1/chats/:id/media с пагинацией beforeSeq.
 * Для E2E-чатов Hub список не отдаёт (note='e2e_unavailable') — показываем пояснение.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScreenTransition } from '../../../../src/components/transitions/ScreenTransition';
import { DirectChatResolver, directPeerFromParam } from '../../../../src/components/chat/DirectChatResolver';
import { safeBack } from '../../../../src/navigation/safeBack';
import { useTheme } from '../../../../src/theme/useTheme';
import { useShellMetrics } from '../../../../src/components/AppShell';
import { PressableScale } from '../../../../src/components/profile/PressableScale';
import { EmptyState } from '../../../../src/components/EmptyState';
import { InfoTabs, type InfoTabItem } from '../../../../src/components/chatinfo/InfoTabs';
import { ChatMediaList, mediaItemToViewMessage } from '../../../../src/components/chatinfo/SharedMedia';
import { MediaGridSkeleton } from '../../../../src/components/skeletons/PageSkeletons';
import { setVoiceQueue } from '../../../../src/components/chat/voicePlayback';
import * as api from '../../../../src/data/api';
import type { ChatMediaItem, ChatMediaKind } from '../../../../src/data/api';

const TABS: InfoTabItem[] = [
  { key: 'media', label: 'Медиа', icon: 'images-outline' },
  { key: 'file', label: 'Файлы', icon: 'document-attach-outline' },
  { key: 'link', label: 'Ссылки', icon: 'link-outline' },
  { key: 'voice', label: 'Голосовые', icon: 'mic-outline' },
];

const EMPTY_TEXT: Record<ChatMediaKind, { icon: keyof typeof Ionicons.glyphMap; title: string; subtitle: string }> = {
  media: { icon: 'images-outline', title: 'Нет медиа', subtitle: 'В этом чате пока нет фото и видео' },
  file: { icon: 'document-outline', title: 'Нет файлов', subtitle: 'В этом чате пока нет вложений' },
  link: { icon: 'link-outline', title: 'Нет ссылок', subtitle: 'В сообщениях пока нет ссылок' },
  voice: { icon: 'mic-outline', title: 'Нет голосовых', subtitle: 'В этом чате пока нет голосовых сообщений' },
};

const SEARCH_PLACEHOLDER: Record<ChatMediaKind, string> = {
  media: 'Поиск по именам файлов',
  file: 'Поиск по именам файлов',
  voice: 'Поиск по именам файлов',
  link: 'Поиск по ссылкам',
};

function ChatMediaScreenRoute() {
  const routeParams = useLocalSearchParams<{ id: string }>();
  const peer = directPeerFromParam(String(routeParams.id ?? ''));
  if (peer) return <DirectChatResolver username={peer} render={(id) => <ChatMediaScreen forcedId={id} />} />;
  return <ChatMediaScreen />;
}

function ChatMediaScreen({ forcedId }: { forcedId?: string } = {}) {
  const theme = useTheme();
  const router = useRouter();
  const shell = useShellMetrics();
  const params = useLocalSearchParams<{ id: string }>();
  const chatId = forcedId ?? String(params.id ?? '');

  const [kind, setKind] = React.useState<ChatMediaKind>('media');
  const [queryInput, setQueryInput] = React.useState('');
  const [debouncedQ, setDebouncedQ] = React.useState('');
  const [items, setItems] = React.useState<ChatMediaItem[]>([]);
  const [nextBeforeSeq, setNextBeforeSeq] = React.useState<number | null>(null);
  const [note, setNote] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState('');
  const [retryTick, setRetryTick] = React.useState(0);

  const loadingMoreRef = React.useRef(false);
  const nextRef = React.useRef<number | null>(null);
  nextRef.current = nextBeforeSeq;

  // Дебаунс поиска: запрос уходит на сервер по q, а не фильтрует локально.
  React.useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(queryInput.trim()), 300);
    return () => clearTimeout(t);
  }, [queryInput]);

  const loadFirst = React.useCallback(
    async (signal: { cancelled: boolean }) => {
      setLoading(true);
      setError('');
      try {
        const res = await api.api.getChatMedia(chatId, { kind, q: debouncedQ || undefined, limit: 30 });
        if (signal.cancelled) return;
        setItems(res.items);
        setNextBeforeSeq(res.nextBeforeSeq);
        setNote(res.note ?? null);
      } catch (e: unknown) {
        if (!signal.cancelled) setError(e instanceof Error ? e.message : 'Не удалось загрузить');
      } finally {
        if (!signal.cancelled) setLoading(false);
      }
    },
    [chatId, kind, debouncedQ],
  );

  React.useEffect(() => {
    const signal = { cancelled: false };
    void loadFirst(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [loadFirst, retryTick]);

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const res = await api.api.getChatMedia(chatId, { kind, q: debouncedQ || undefined, limit: 30 });
      setItems(res.items);
      setNextBeforeSeq(res.nextBeforeSeq);
      setNote(res.note ?? null);
      setError('');
    } catch {
      setError((prev) => prev || 'Не удалось обновить');
    } finally {
      setRefreshing(false);
    }
  }

  const loadMore = React.useCallback(async () => {
    const cursor = nextRef.current;
    if (loadingMoreRef.current || cursor == null) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const res = await api.api.getChatMedia(chatId, { kind, q: debouncedQ || undefined, beforeSeq: cursor, limit: 30 });
      setItems((prev) => {
        const seen = new Set(prev.map((it) => `${it.messageId}:${it.seq}`));
        return [...prev, ...res.items.filter((it) => !seen.has(`${it.messageId}:${it.seq}`))];
      });
      setNextBeforeSeq(res.nextBeforeSeq);
      setNote(res.note ?? null);
    } catch {
      // Нижний догрузчик молча повторится при следующем onEndReached.
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [chatId, kind, debouncedQ]);

  // Очередь плеера: следующее голосовое берётся из этого списка, как из открытого чата.
  React.useEffect(() => {
    if (kind === 'voice') setVoiceQueue(items.map(mediaItemToViewMessage));
  }, [kind, items]);

  const empty = EMPTY_TEXT[kind];
  const isE2eNote = note === 'e2e_unavailable';

  return (
    <View style={[styles.root, { paddingTop: shell.paddingTop }]}>
      <View style={styles.topBar}>
        <PressableScale
          onPress={() => safeBack(router, '/chat/' + chatId)}
          accessibilityRole="button"
          accessibilityLabel="Назад"
          hitSlop={8}
          style={[styles.chip, { backgroundColor: theme.surfacePressed }]}
        >
          <Ionicons name="chevron-back" size={20} color={theme.textPrimary} />
          <Text style={{ color: theme.textPrimary, fontWeight: '600', fontSize: 13 }}>Назад</Text>
        </PressableScale>
        <Text style={[styles.title, { color: theme.textPrimary }]} numberOfLines={1}>
          Общие медиа
        </Text>
        <View style={{ width: 40 }} />
      </View>

      <View style={styles.searchWrap}>
        <View style={[styles.searchBar, { borderColor: theme.line }]}>
          <Ionicons name="search" size={16} color={theme.textDisabled} />
          <TextInput
            value={queryInput}
            onChangeText={setQueryInput}
            placeholder={SEARCH_PLACEHOLDER[kind]}
            placeholderTextColor={theme.textDisabled}
            accessibilityLabel="Поиск в общих медиа"
            style={[styles.searchInput, { color: theme.textPrimary }]}
            returnKeyType="search"
            autoCorrect={false}
          />
          {queryInput ? (
            <Pressable
              onPress={() => setQueryInput('')}
              accessibilityRole="button"
              accessibilityLabel="Очистить поиск"
              hitSlop={6}
              style={styles.clearBtn}
            >
              <Ionicons name="close" size={16} color={theme.textSecondary} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <View style={styles.tabsWrap}>
        <InfoTabs tabs={TABS} value={kind} onChange={(k) => setKind(k as ChatMediaKind)} />
      </View>

      {loading ? (
        <View style={{ padding: 12 }}>
          <MediaGridSkeleton count={9} columns={3} tileHeight={96} />
        </View>
      ) : error && !items.length ? (
        <EmptyState
          icon="alert-circle-outline"
          title="Не удалось загрузить"
          subtitle={error}
          actionLabel="Повторить"
          onAction={() => setRetryTick((t) => t + 1)}
        />
      ) : !items.length ? (
        isE2eNote ? (
          <EmptyState
            icon="lock-closed-outline"
            title="Секретный чат"
            subtitle="Хаб не может читать сообщения E2E-чата, поэтому общие медиа недоступны. Откройте сам чат — медиа там видны."
          />
        ) : debouncedQ ? (
          <EmptyState
            icon="search-outline"
            title="Ничего не найдено"
            subtitle={`По запросу «${debouncedQ}» в этой вкладке пусто`}
            actionLabel="Сбросить поиск"
            onAction={() => setQueryInput('')}
          />
        ) : (
          <EmptyState icon={empty.icon} title={empty.title} subtitle={empty.subtitle} />
        )
      ) : (
        <ChatMediaList
          key={kind}
          kind={kind}
          items={items}
          hasMore={nextBeforeSeq != null}
          loadingMore={loadingMore}
          refreshing={refreshing}
          onRefresh={() => void refresh()}
          onEndReached={() => void loadMore()}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 12 },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingTop: 8 },
  chip: { minWidth: 40, height: 40, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: 999 },
  title: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '700' },
  searchWrap: { paddingTop: 10 },
  searchBar: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, minHeight: 42 },
  searchInput: { flex: 1, fontSize: 14.5, paddingVertical: 8 },
  clearBtn: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  tabsWrap: { paddingTop: 10 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});

export default function ChatMediaScreenRouteScreen() {
  return (
    <ScreenTransition kind="origin">
      <ChatMediaScreenRoute />
    </ScreenTransition>
  );
}
