/**
 * «Общие медиа» чата: сетка медиа и списки файлов/ссылок/голосовых для экрана media.tsx.
 * Превью, скачивание и голос идут существующими путями: openMessageFile (messaging.ts),
 * MediaLightbox из MediaMessage (переиспользуемый просмотрщик), toggleVoice из voicePlayback.
 * Видео доступного переиспользуемого просмотрщика не имеет (плеер живёт внутри пузыря
 * MediaMessage), поэтому тап по видео — тот же запасной путь, что и у пузыря на нативе:
 * расшифровать и сохранить через saveToDevice.
 */
import React from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { saveToDevice } from '../../data/files';
import { useStore } from '../../state/useStore';
import type { ChatMediaItem, ChatMediaKind } from '../../data/api';
import { formatDuration, formatSize, MediaLightbox } from '../chat/MediaMessage';
import { getCachedMediaUri, loadMediaUri } from '../chat/mediaCache';
import { isAutoLoadAllowed, useDataSaverActive } from '../../data/dataSaver';
import { toggleVoice, useVoiceState } from '../chat/voicePlayback';
import { LottieLoader } from '../lottie/LottieLoader';
import { LottieRefreshControl, RefreshLottieOverlay } from '../lottie/LottieRefreshControl';

/** Псевдо-ViewMessage из элемента «Общих медиа»: хватает полям openMessageFile/voicePlayback. */
export function mediaItemToViewMessage(item: ChatMediaItem): ViewMessage {
  const f = item.file;
  return {
    id: item.messageId,
    seq: item.seq,
    senderUsername: '',
    mine: false,
    createdAt: item.createdAt,
    kind: 'media',
    text: item.text,
    file: f
      ? {
          id: f.id ?? 'inline',
          key: f.key ?? '',
          name: f.name,
          mime: f.mime,
          size: f.size,
          duration: f.durationSec,
          data: f.data,
        }
      : undefined,
    delivered: false,
    failed: false,
    pending: false,
  };
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function fileIcon(mime?: string): keyof typeof Ionicons.glyphMap {
  const m = (mime ?? '').toLowerCase();
  if (m.startsWith('image/')) return 'image-outline';
  if (m.startsWith('video/')) return 'videocam-outline';
  if (m.startsWith('audio/')) return 'musical-notes-outline';
  if (m.includes('pdf')) return 'document-text-outline';
  if (m.includes('zip') || m.includes('archive')) return 'archive-outline';
  return 'document-attach-outline';
}

async function downloadItem(item: ChatMediaItem): Promise<boolean> {
  const vm = mediaItemToViewMessage(item);
  const opened = await openMessageFile(vm);
  if (!opened) return false;
  await saveToDevice(opened.name, opened.mime, opened.bytes);
  return true;
}

/* ------------------------------------------------------------------ плитка -- */

function MediaTile({
  item,
  onLoaded,
  onOpen,
}: {
  item: ChatMediaItem;
  onLoaded: (id: string, uri: string) => void;
  onOpen: (id: string) => void;
}) {
  const theme = useTheme();
  const pushToast = useStore((s) => s.pushToast);
  const [failed, setFailed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [uri, setUri] = React.useState<string | null>(() => getCachedMediaUri(mediaItemToViewMessage(item)));
  const mime = (item.file?.mime ?? '').toLowerCase();
  const isVideo = mime.startsWith('video/');
  const vm = React.useMemo(() => mediaItemToViewMessage(item), [item]);
  // Экономия трафика: миниатюру без нажатия не качаем (кэш LRU показываем сразу).
  const saverActive = useDataSaverActive();
  const [userRequested, setUserRequested] = React.useState(false);

  React.useEffect(() => {
    if (isVideo || !item.file?.id) return undefined;
    let cancelled = false;
    const hit = getCachedMediaUri(vm);
    if (hit) {
      setUri(hit);
      onLoaded(item.messageId, hit);
      return undefined;
    }
    if (!userRequested && !isAutoLoadAllowed()) return undefined;
    void (async () => {
      try {
        const next = await loadMediaUri(vm);
        if (cancelled || !next) return;
        setUri(next);
        onLoaded(item.messageId, next);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // onLoaded намеренно вне зависимостей: загрузка один раз на элемент (как в MediaTab).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.messageId, item.file?.id, isVideo, saverActive, userRequested]);

  async function tapVideo() {
    if (busy) return;
    setBusy(true);
    try {
      const ok = await downloadItem(item);
      if (!ok) pushToast({ kind: 'error', message: 'Не удалось получить видео' });
    } catch {
      pushToast({ kind: 'error', message: 'Не удалось получить видео' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Pressable
      onPress={() => {
        if (isVideo) return void tapVideo();
        if (uri) return onOpen(item.messageId);
        if (saverActive) setUserRequested(true);
      }}
      accessibilityRole="button"
      accessibilityLabel={
        isVideo
          ? `Видео ${item.file?.name ?? ''}: скачать`
          : uri
            ? `Открыть ${item.file?.name ?? 'изображение'}`
            : `Загрузить ${item.file?.name ?? 'изображение'}`
      }
      style={({ pressed }) => [
        styles.tile,
        { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.82 : 1 },
      ]}
    >
      {uri ? (
        <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="cover" />
      ) : isVideo ? (
        <Ionicons name="videocam-outline" size={26} color={theme.textSecondary} />
      ) : failed ? (
        <Ionicons name="alert-circle-outline" size={22} color={theme.warning} />
      ) : saverActive && !userRequested ? (
        <Ionicons name="image-outline" size={22} color={theme.textSecondary} />
      ) : (
        <ActivityIndicator size="small" color={theme.accent} />
      )}
      {isVideo ? (
        <View style={[styles.tileBadge, { backgroundColor: 'rgba(0,0,0,0.55)' }]}>
          {busy ? (
            <ActivityIndicator size="small" color="#fff" />
          ) : (
            <>
              <Ionicons name="play" size={11} color="#fff" />
              {item.file?.durationSec ? (
                <Text style={styles.tileBadgeText}>{formatDuration(item.file.durationSec)}</Text>
              ) : null}
            </>
          )}
        </View>
      ) : null}
    </Pressable>
  );
}

/* ------------------------------------------------------------------- строки -- */

function FileRow({ item }: { item: ChatMediaItem }) {
  const theme = useTheme();
  const pushToast = useStore((s) => s.pushToast);
  const [busy, setBusy] = React.useState(false);
  const file = item.file;

  async function tap() {
    if (busy || !file) return;
    setBusy(true);
    try {
      const ok = await downloadItem(item);
      if (ok) pushToast({ kind: 'success', message: 'Файл расшифрован и сохранён' });
      else pushToast({ kind: 'error', message: 'Не удалось получить файл' });
    } catch {
      pushToast({ kind: 'error', message: 'Не удалось получить файл' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Pressable
      onPress={() => void tap()}
      accessibilityRole="button"
      accessibilityLabel={`Скачать ${file?.name ?? 'файл'}`}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? theme.surfacePressed : 'transparent', opacity: busy ? 0.6 : 1 },
      ]}
    >
      <View style={[styles.iconBox, { backgroundColor: theme.accentSoft }]}>
        <Ionicons name={fileIcon(file?.mime)} size={17} color={theme.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }} numberOfLines={1}>
          {file?.name ?? 'Файл'}
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }} numberOfLines={1}>
          {[formatSize(file?.size), file?.mime, formatDate(item.createdAt)].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <Ionicons name={busy ? 'hourglass-outline' : 'download-outline'} size={18} color={theme.textSecondary} />
    </Pressable>
  );
}

function LinkRow({ item }: { item: ChatMediaItem }) {
  const theme = useTheme();
  const url = item.url ?? '';
  let domain = url;
  try {
    domain = new URL(url).hostname.replace(/^www\./, '') || url;
  } catch {
    /* оставляем как есть */
  }

  function tap() {
    if (!url) return;
    // В пузырях ссылки сейчас plain selectable text без обработчика (см. MessageBubble.richText):
    // подтверждаем внешний переход, как saveToDevice подтверждает сохранение.
    Alert.alert(domain, url, [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Открыть',
        onPress: () => void Linking.openURL(url).catch(() => undefined),
      },
    ]);
  }

  return (
    <Pressable
      onPress={tap}
      accessibilityRole="link"
      accessibilityLabel={`Ссылка ${domain}`}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.surfacePressed : 'transparent' }]}
    >
      <View style={[styles.iconBox, { backgroundColor: theme.accentSoft }]}>
        <Ionicons name="link-outline" size={17} color={theme.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }} numberOfLines={1}>
          {domain}
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
          {url}
        </Text>
        {item.text ? (
          <Text style={{ color: theme.textDisabled, fontSize: 11.5, marginTop: 1 }} numberOfLines={1}>
            {item.text}
          </Text>
        ) : null}
      </View>
      <Text style={{ color: theme.textDisabled, fontSize: 11 }}>{formatDate(item.createdAt)}</Text>
    </Pressable>
  );
}

function VoiceRow({ item }: { item: ChatMediaItem }) {
  const theme = useTheme();
  const vm = React.useMemo(() => mediaItemToViewMessage(item), [item]);
  const voice = useVoiceState(vm);
  const duration = voice.duration ?? item.file?.durationSec ?? null;

  return (
    <Pressable
      onPress={() => toggleVoice(vm)}
      accessibilityRole="button"
      accessibilityLabel={voice.playing ? 'Пауза голосового сообщения' : 'Воспроизвести голосовое сообщение'}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? theme.surfacePressed : 'transparent' }]}
    >
      <View style={[styles.playBtn, { backgroundColor: theme.accent }]}>
        {voice.loading ? (
          <ActivityIndicator size="small" color={theme.onAccent} />
        ) : voice.broken ? (
          <Ionicons name="alert-circle" size={18} color={theme.onAccent} />
        ) : (
          <Ionicons name={voice.playing ? 'pause' : 'play'} size={18} color={theme.onAccent} style={voice.playing ? undefined : { marginLeft: 2 }} />
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }} numberOfLines={1}>
          {item.text || 'Голосовое сообщение'}
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>
          {[
            duration ? formatDuration(duration) : null,
            voice.broken ? 'не удалось воспроизвести' : null,
            formatDate(item.createdAt),
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </View>
      <Ionicons name="mic-outline" size={17} color={theme.textDisabled} />
    </Pressable>
  );
}

/* ------------------------------------------------------------------- список -- */

export function ChatMediaList({
  kind,
  items,
  hasMore,
  loadingMore,
  refreshing,
  onRefresh,
  onEndReached,
}: {
  kind: ChatMediaKind;
  items: ChatMediaItem[];
  hasMore: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onEndReached: () => void;
}) {
  const theme = useTheme();
  const [uris, setUris] = React.useState<Record<string, string>>({});
  const [viewerId, setViewerId] = React.useState<string | null>(null);

  const onLoaded = React.useCallback((id: string, uri: string) => {
    setUris((prev) => (prev[id] === uri ? prev : { ...prev, [id]: uri }));
  }, []);

  const lightboxItems = React.useMemo(
    () =>
      items
        .filter((it) => uris[it.messageId])
        .map((it) => ({ id: it.messageId, uri: uris[it.messageId]!, name: it.file?.name })),
    [items, uris],
  );
  const viewerIndex = viewerId ? lightboxItems.findIndex((it) => it.id === viewerId) : null;

  const renderItem = ({ item }: { item: ChatMediaItem }) => {
    if (kind === 'media')
      return (
        <View style={styles.tileWrap}>
          <MediaTile item={item} onLoaded={onLoaded} onOpen={(id) => setViewerId(id)} />
        </View>
      );
    if (kind === 'file') return <FileRow item={item} />;
    if (kind === 'link') return <LinkRow item={item} />;
    return <VoiceRow item={item} />;
  };

  return (
    <>
      <View style={{ flex: 1 }}>
      <FlatList
        key={`${kind}-${kind === 'media' ? 'grid' : 'list'}`}
        data={items}
        keyExtractor={(it) => `${it.messageId}:${it.seq}:${it.kind}`}
        renderItem={renderItem}
        numColumns={kind === 'media' ? 3 : 1}
        columnWrapperStyle={kind === 'media' ? styles.gridRow : undefined}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        onEndReached={onEndReached}
        onEndReachedThreshold={0.4}
        refreshControl={<LottieRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ListFooterComponent={
          loadingMore ? (
            <View style={styles.footer}>
              <LottieLoader size={44} />
            </View>
          ) : !hasMore && items.length ? (
            <Text style={[styles.footerText, { color: theme.textDisabled }]}>Больше нет</Text>
          ) : null
        }
      />
      <RefreshLottieOverlay visible={refreshing} top={4} />
      </View>
      {kind === 'media' ? (
        <MediaLightbox items={lightboxItems} index={viewerIndex != null && viewerIndex >= 0 ? viewerIndex : null} onClose={() => setViewerId(null)} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 12, paddingBottom: 28 },
  gridRow: { gap: 6, marginBottom: 6 },
  tileWrap: { flex: 1, aspectRatio: 1 },
  tile: { flex: 1, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  tileBadge: { position: 'absolute', left: 6, bottom: 6, flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 3 },
  tileBadgeText: { color: '#fff', fontSize: 10.5, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 8, paddingVertical: 8, borderRadius: 10, minHeight: 52 },
  iconBox: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  playBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  footer: { paddingVertical: 16, alignItems: 'center' },
  footerText: { paddingVertical: 14, textAlign: 'center', fontSize: 12 },
});
