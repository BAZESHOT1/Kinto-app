/**
 * Медиа поста в ленте.
 *
 * Hub отдаёт зашифрованную ссылку на файл (objectId + key + mime) и blurhash.
 * Тяжёлые MediaMessage/MediaAlbum из чата здесь не переиспользуются: им нужен
 * ViewMessage и весь контекст пузыря. Вместо этого честная витрина:
 *  - фото/альбом/GIF: сетка до 4 картинок; blurhash виден, пока файл грузится;
 *  - тап по медиа открывает полноэкранный MediaViewer (тот же, что в чате);
 *  - кнопка скачивания расшифровывает файл через openMessageFile и сохраняет
 *    его через saveToDevice (общий путь вложений);
 *  - видео: постер-рамка с play и длительностью;
 *  - файлы/аудио/голосовые: строка вложения с именем и размером.
 *
 * Все ветки защитные: неизвестный kind рисует нейтральный чип «Вложение»,
 * отсутствие ключа не ломает сетку.
 */
import React from 'react';
import {
  ActivityIndicator,
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  UIManager,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { formatBytes, formatDuration } from './feedFormat';
import { clampMediaAspect, feedMediaLayout } from './feedMediaLayout';
import {
  isVisualMedia,
  normalizeMediaKind,
  type FeedMedia as FeedMediaData,
  type FeedMediaItem,
} from './feedTypes';
import { dataUriToBytes, getCachedMediaUri, loadMediaFile, loadMediaUri, mediaFileName } from '../chat/mediaCache';
import type { ViewMessage } from '../../data/messaging';
import { useDataSaverActive } from '../../data/dataSaver';
import { MediaViewer, type MediaViewerItem } from '../media/MediaViewer';
import { MediaDownloadButton, useMediaDownload, type MediaLoader } from '../chat/MediaMessage';

/**
 * Потолки медиа в ленте: карточка не должна превращаться в простыню на ПК,
 * где ширина поста теперь занимает всю панель. Высота одиночного фото
 * ограничена 420px (и 60% высоты окна), коллаж целиком - 400px (55%).
 * Ширина при этом подстраивается под пропорции, а не растягивается.
 */
const SINGLE_MAX_HEIGHT = 420;
const COLLAGE_MAX_HEIGHT = 400;
/** Минимальная высота «тройки»: на телефоне коллаж не должен схлопнуться. */
const TRIO_MIN_HEIGHT = 200;
const MEDIA_GAP = 3;

const KIND_LABEL: Record<string, string> = {
  image: 'Фото',
  photo: 'Фото',
  picture: 'Фото',
  album: 'Альбом',
  gif: 'GIF',
  sticker: 'Стикер',
  video: 'Видео',
  media: 'Медиа',
  file: 'Файл',
  audio: 'Аудио',
  voice: 'Голосовое',
  document: 'Документ',
};

function labelOf(kind: string): string {
  return KIND_LABEL[kind] ?? 'Вложение';
}

function fileIcon(kind: string): keyof typeof Ionicons.glyphMap {
  if (kind === 'voice') return 'mic-outline';
  if (kind === 'audio') return 'musical-notes-outline';
  if (kind === 'video') return 'videocam-outline';
  if (kind === 'media') return 'attach-outline';
  if (kind === 'image' || kind === 'album' || kind === 'gif' || kind === 'sticker') return 'images-outline';
  return 'document-outline';
}

function itemKind(media: FeedMediaData, item: FeedMediaItem): string {
  return normalizeMediaKind(item.kind ?? media.kind, item.mime);
}

/** Плавно меняем высоту карточки, когда картинка сообщила свои размеры. */
function animateFeedLayout(): void {
  try {
    if (Platform.OS === 'android') {
      UIManager.setLayoutAnimationEnabledExperimental?.(true);
    }
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  } catch {
    /* старый/новый движок без LayoutAnimation: высота просто сменится */
  }
}

function mimeFor(media: FeedMediaData, item: FeedMediaItem): string {
  if (item.mime) return item.mime;
  const kind = itemKind(media, item);
  if (kind === 'image' || kind === 'album' || kind === 'sticker') return 'image/jpeg';
  if (kind === 'gif') return 'image/gif';
  if (kind === 'video') return 'video/mp4';
  if (kind === 'voice' || kind === 'audio') return 'audio/mpeg';
  // Hub не отдал mime, но blurhash есть только у картинки.
  if (item.blurhash) return 'image/jpeg';
  return 'application/octet-stream';
}

/** Минимальный ViewMessage для общих путей mediaCache/openMessageFile/MediaViewer. */
function syntheticMessage(
  postId: string,
  media: FeedMediaData,
  item: FeedMediaItem,
  index: number,
): ViewMessage | null {
  if (!item.objectId || !item.key) return null;
  return {
    id: `${postId}#${index}`,
    seq: 0,
    senderUsername: '',
    mine: false,
    createdAt: '',
    kind: 'media',
    file: {
      id: item.objectId,
      key: item.key,
      name: item.name ?? media.name ?? 'Файл',
      mime: mimeFor(media, item),
      size: media.sizeBytes ?? 0,
      ...(media.durationSec ? { duration: media.durationSec } : {}),
      ...(item.blurhash ? { blur: item.blurhash } : {}),
    },
    delivered: true,
    pending: false,
    failed: false,
  };
}

/**
 * Загрузка/скачивание одного файла ленты: общий LRU mediaCache для картинок,
 * loadMediaFile + useMediaDownload (кнопка с прогрессом/паузой/сохранением из
 * медиа-хелперов чата). В экономии трафика автозагрузка выключена до явного запроса.
 */
function useFeedFile(
  postId: string,
  media: FeedMediaData,
  item: FeedMediaItem,
  index: number,
  /** Только витрине картинок нужна автозагрузка: видео/файл качает кнопка. */
  loadPreview: boolean,
) {
  const message = React.useMemo(
    () => syntheticMessage(postId, media, item, index),
    [postId, media, item, index],
  );
  const saver = useDataSaverActive();
  const [uri, setUri] = React.useState<string | null>(() => (message ? getCachedMediaUri(message) : null));
  const [failed, setFailed] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [requested, setRequested] = React.useState(false);
  const enabled = loadPreview && Boolean(message) && (!saver || requested);
  const loadedRef = React.useRef<((uri: string) => void) | null>(null);

  React.useEffect(() => {
    if (!message) {
      setUri(null);
      return undefined;
    }
    const hit = getCachedMediaUri(message);
    if (hit) {
      setUri(hit);
      setFailed(false);
      return undefined;
    }
    if (!enabled) return undefined;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    void loadMediaUri(message)
      .then((next) => {
        if (cancelled) return;
        if (next) {
          setUri(next);
          loadedRef.current?.(next);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // message пересобирается каждый рендер: слушаем идентичность файла.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message?.file?.id, message?.file?.key, enabled]);

  const request = React.useCallback(() => setRequested(true), []);

  // Скачивание с прогрессом/паузой/отменой: общий хук медиа-хелперов чата.
  const loader = React.useCallback<MediaLoader>(
    ({ onProgress, signal }) => {
      if (!message) return Promise.resolve(null);
      // Уже показанная картинка лежит в LRU: скачивать её заново незачем.
      const hit = getCachedMediaUri(message);
      const parsed = hit ? dataUriToBytes(hit) : null;
      if (parsed) {
        onProgress(1);
        return Promise.resolve({ bytes: parsed.bytes, mime: parsed.mime, name: mediaFileName(message) });
      }
      return loadMediaFile(message, { onProgress, signal });
    },
    [message],
  );
  const download = useMediaDownload(loader, { auto: false });

  // Скачали картинку — сразу показываем её в витрине (тот же LRU).
  React.useEffect(() => {
    if (download.uri) {
      setUri(download.uri);
      loadedRef.current?.(download.uri);
    }
  }, [download.uri]);

  const onDownloadPress = React.useCallback(() => {
    if (download.phase === 'downloading') download.pause();
    else if (download.phase === 'ready') void download.save();
    else download.start();
  }, [download]);

  const onLoaded = React.useCallback((fn: (uri: string) => void) => {
    loadedRef.current = fn;
  }, []);

  return { message, uri: uri ?? download.uri ?? null, failed, loading, request, download, onDownloadPress, onLoaded };
}

function MediaTile({
  postId,
  media,
  item,
  index,
  style,
  onOpen,
  onUri,
  onAspect,
  overlayCount,
}: {
  postId: string;
  media: FeedMediaData;
  item: FeedMediaItem;
  index: number;
  /** Размер плитки задаёт раскладка: aspectRatio для одиночной, flex для коллажа. */
  style?: StyleProp<ViewStyle>;
  onOpen: (id: string) => void;
  onUri: (id: string, uri: string) => void;
  /** Одиночная картинка сообщает свои пропорции, чтобы высота карточки была честной. */
  onAspect?: (index: number, aspect: number) => void;
  /** Затемнение «+N» на последней плитке коллажа. */
  overlayCount?: number;
}) {
  const theme = useTheme();
  const kind = itemKind(media, item);
  const video = kind === 'video';
  const file = useFeedFile(postId, media, item, index, !video);
  const label = labelOf(kind);
  const id = `${postId}#${index}`;
  const pendingOpen = React.useRef(false);

  React.useEffect(() => {
    if (video) return undefined;
    file.onLoaded((uri) => onUri(id, uri));
    return undefined;
  }, [video, file.onLoaded, id, onUri]);

  React.useEffect(() => {
    if (file.uri && pendingOpen.current) {
      pendingOpen.current = false;
      onOpen(id);
    }
  }, [file.uri, id, onOpen]);

  const press = () => {
    if (video) {
      onOpen(id);
      return;
    }
    if (file.uri) {
      onOpen(id);
      return;
    }
    if (!file.message) return;
    pendingOpen.current = true;
    file.request();
  };

  const blur = item.blurhash;

  return (
    <View style={[styles.tile, style]}>
      <Pressable
        onPress={press}
        accessibilityRole="imagebutton"
        accessibilityLabel={`${label}${item.name ? `: ${item.name}` : ''}`}
        style={({ pressed }) => [
          styles.tileFill,
          { backgroundColor: theme.surfaceElevated, opacity: pressed ? 0.92 : 1 },
        ]}
      >
        {file.uri ? (
          <Image
            source={{ uri: file.uri }}
            placeholder={blur ? { blurhash: blur, width: 24, height: 24 } : undefined}
            placeholderContentFit="cover"
            contentFit="cover"
            transition={120}
            autoplay={kind === 'gif' ? true : undefined}
            onLoad={
              onAspect
                ? (event) => {
                    const { width, height } = event.source ?? { width: 0, height: 0 };
                    if (width > 0 && height > 0) onAspect(index, width / height);
                  }
                : undefined
            }
            style={StyleSheet.absoluteFill as never}
          />
        ) : blur ? (
          <Image
            source={null}
            placeholder={{ blurhash: blur, width: 24, height: 24 }}
            placeholderContentFit="cover"
            style={StyleSheet.absoluteFill as never}
          />
        ) : (
          <View style={styles.tileEmpty}>
            <Ionicons name={fileIcon(kind)} size={26} color={theme.textSecondary} />
            <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>{label}</Text>
          </View>
        )}
        {file.loading ? (
          <View style={styles.tileOverlay}>
            <ActivityIndicator size="small" color="#FFFFFF" />
          </View>
        ) : null}
        {!file.uri && file.failed ? (
          <View style={styles.tileOverlay}>
            <Ionicons name="alert-circle-outline" size={20} color="#FFFFFF" />
            <Text style={styles.overlayText}>Недоступно</Text>
          </View>
        ) : null}
        {video ? (
          <View style={styles.playBadge} pointerEvents="none">
            <Ionicons name="play" size={26} color="#FFFFFF" />
          </View>
        ) : null}
        <View style={[styles.kindBadge, { backgroundColor: 'rgba(0,0,0,0.55)' }]}>
          <Ionicons name={fileIcon(kind)} size={13} color="#FFFFFF" />
          <Text style={styles.kindBadgeText}>{label}</Text>
        </View>
        {overlayCount ? (
          <View style={styles.moreOverlay} pointerEvents="none">
            <Text style={styles.moreOverlayText}>+{overlayCount}</Text>
          </View>
        ) : null}
      </Pressable>
      {file.message ? (
        <MediaDownloadButton
          phase={file.download.phase}
          progress={file.download.progress}
          onPress={file.onDownloadPress}
          size={28}
          inset={8}
          compact
        />
      ) : null}
    </View>
  );
}

function VideoTile({
  postId,
  media,
  item,
  index,
  onOpen,
}: {
  postId: string;
  media: FeedMediaData;
  item: FeedMediaItem;
  index: number;
  onOpen: (id: string) => void;
}) {
  const theme = useTheme();
  const file = useFeedFile(postId, media, item, index, false);
  const id = `${postId}#${index}`;
  const duration = formatDuration(media.durationSec);
  return (
    <View>
      <Pressable
        onPress={() => (file.message ? onOpen(id) : file.onDownloadPress())}
        accessibilityRole="button"
        accessibilityLabel={`Видео${duration ? `, ${duration}` : ''}`}
        style={({ pressed }) => [
          styles.video,
          { backgroundColor: theme.bubbleOther, borderColor: theme.line, opacity: pressed ? 0.92 : 1 },
        ]}
      >
        <View style={[styles.playCircle, { backgroundColor: theme.accent }]}>
          {file.loading ? (
            <ActivityIndicator size="small" color={theme.onAccent} />
          ) : (
            <Ionicons name="play" size={22} color={theme.onAccent} />
          )}
        </View>
        {duration ? (
          <View style={styles.durationBadge}>
            <Text style={styles.durationText}>{duration}</Text>
          </View>
        ) : null}
      </Pressable>
      {file.message ? (
        <MediaDownloadButton
          phase={file.download.phase}
          progress={file.download.progress}
          onPress={file.onDownloadPress}
          size={28}
          inset={8}
          compact
        />
      ) : null}
    </View>
  );
}

function FileRow({
  postId,
  media,
  item,
  index,
}: {
  postId: string;
  media: FeedMediaData;
  item: FeedMediaItem;
  index: number;
}) {
  const theme = useTheme();
  const file = useFeedFile(postId, media, item, index, false);
  const kind = itemKind(media, item);
  const label = labelOf(kind);
  const size = formatBytes(media.sizeBytes);
  const name = item.name ?? media.name ?? label;
  const phase = file.download.phase;
  const busy = phase === 'downloading' || phase === 'paused';
  return (
    <Pressable
      onPress={file.onDownloadPress}
      accessibilityRole="button"
      accessibilityLabel={`Скачать ${name}`}
      style={({ pressed }) => [
        styles.fileRow,
        { backgroundColor: theme.surfaceElevated, borderColor: theme.line, opacity: pressed ? 0.9 : 1 },
      ]}
    >
      <View style={[styles.fileIcon, { backgroundColor: theme.accentSoft }]}>
        <Ionicons name={fileIcon(kind)} size={18} color={theme.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
          {name}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 11.5 }}>
          {[label, size, busy ? `${Math.round(file.download.progress * 100)}%` : null].filter(Boolean).join(' · ')}
        </Text>
      </View>
      {phase === 'downloading' ? (
        <ActivityIndicator size="small" color={theme.accent} />
      ) : (
        <Ionicons
          name={phase === 'ready' ? 'checkmark' : phase === 'error' ? 'refresh' : phase === 'paused' ? 'play' : 'download-outline'}
          size={18}
          color={phase === 'ready' ? theme.success : phase === 'error' ? theme.warning : theme.textDisabled}
        />
      )}
    </Pressable>
  );
}

/**
 * Полноэкранный просмотр: элементы строятся из тех же данных, что и витрина.
 * Уже загруженные картинки идут с готовым uri, остальные MediaViewer догрузит
 * через message/file сам (общий mediaCache).
 */
export const FeedMedia = React.memo(function FeedMedia({
  media,
  postId,
  createdAt,
  channelName,
}: {
  media: FeedMediaData;
  /** id поста: ключ элемента просмотра и кэша. */
  postId: string;
  createdAt?: string;
  channelName?: string;
}) {
  const theme = useTheme();
  // Потолки зависят от высоты окна: на низком ноутбуке медиа не занимает
  // весь экран целиком.
  const { height: windowHeight } = useWindowDimensions();
  const singleCap = Math.min(SINGLE_MAX_HEIGHT, Math.max(180, windowHeight * 0.6));
  const collageCap = Math.min(COLLAGE_MAX_HEIGHT, Math.max(150, windowHeight * 0.55));
  // Ширина витрины: от неё считаются размеры коллажа и ширина одиночного фото.
  const [boxWidth, setBoxWidth] = React.useState(0);
  const [viewerId, setViewerId] = React.useState<string | null>(null);
  const [uris, setUris] = React.useState<Record<string, string>>({});
  const reportUri = React.useCallback((id: string, uri: string) => {
    setUris((prev) => (prev[id] === uri ? prev : { ...prev, [id]: uri }));
  }, []);
  // Пропорции одиночной картинки: приходят из onLoad expo-image, поэтому
  // карточка растёт под фото, а не режет его фиксированной высотой.
  const [aspects, setAspects] = React.useState<Record<number, number>>({});
  const aspectsRef = React.useRef(aspects);
  aspectsRef.current = aspects;
  const reportAspect = React.useCallback((index: number, aspect: number) => {
    const next = clampMediaAspect(aspect);
    if (aspectsRef.current[index] === next) return;
    animateFeedLayout();
    setAspects((prev) => ({ ...prev, [index]: next }));
  }, []);

  const entries = media.items.slice(0, 4);
  // Hub может прислать только kind без файла: рисуем один плейсхолдер.
  const tiles = entries.length ? entries : [{ kind: media.kind }];
  const visual =
    isVisualMedia(media.kind) ||
    tiles.some((item) => {
      const kind = itemKind(media, item);
      return isVisualMedia(kind) || Boolean(item.blurhash) || (item.mime ?? '').toLowerCase().startsWith('image/');
    });

  const viewerItems = React.useMemo<MediaViewerItem[]>(() => {
    const out: MediaViewerItem[] = [];
    media.items.slice(0, 4).forEach((item, index) => {
      const kind = itemKind(media, item);
      const video = kind === 'video';
      if (!video && !isVisualMedia(kind) && !item.blurhash) return;
      const id = `${postId}#${index}`;
      const message = syntheticMessage(postId, media, item, index);
      const uri = uris[id];
      if (!message && !uri) return;
      out.push({
        id,
        kind: video ? 'video' : 'image',
        ...(uri ? { uri } : {}),
        ...(message ? { message, file: message.file } : {}),
        caption: media.name,
        createdAt,
        ...(item.blurhash ? { blur: item.blurhash } : {}),
      });
    });
    return out;
  }, [media, postId, createdAt, uris]);

  const viewerIndex = viewerId ? viewerItems.findIndex((item) => item.id === viewerId) : -1;
  const open = React.useCallback((id: string) => setViewerId(id), []);
  const close = React.useCallback(() => setViewerId(null), []);

  return (
    <View
      style={{ gap: 6 }}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        setBoxWidth((prev) => (Math.abs(prev - w) > 0.5 ? w : prev));
      }}
    >
      {visual ? (
        (() => {
          const layout = feedMediaLayout(tiles.length);
          const tileKey = (item: FeedMediaItem, index: number) =>
            `${item.objectId ?? item.key ?? item.kind ?? 'item'}-${index}`;
          if (layout === 'single') {
            const item = tiles[0]!;
            const video = itemKind(media, item) === 'video';
            const aspect = aspects[0] ?? (video ? 16 / 9 : 4 / 3);
            // Ширина = минимум из доступной и той, при которой высота упирается
            // в потолок: пропорции сохраняются, фото не обрезается.
            const singleStyle =
              boxWidth > 0
                ? { width: Math.min(boxWidth, singleCap * aspect), alignSelf: 'center' as const, aspectRatio: aspect }
                : { width: '100%' as const, aspectRatio: aspect };
            return (
              <MediaTile
                key={tileKey(item, 0)}
                postId={postId}
                media={media}
                item={item}
                index={0}
                style={singleStyle}
                onOpen={open}
                onUri={reportUri}
                onAspect={video ? undefined : reportAspect}
              />
            );
          }
          if (layout === 'pair') {
            // Пара квадратная на телефоне и вытянутая по ширине колонки на ПК,
            // но не выше потолка коллажа.
            const half = boxWidth > 0 ? (boxWidth - MEDIA_GAP) / 2 : 0;
            const tileHeight = half > 0 ? Math.min(half, collageCap) : undefined;
            return (
              <View style={styles.row}>
                {tiles.map((item, index) => (
                  <MediaTile
                    key={tileKey(item, index)}
                    postId={postId}
                    media={media}
                    item={item}
                    index={index}
                    style={tileHeight ? { flex: 1, height: tileHeight } : { flex: 1, aspectRatio: 1 }}
                    onOpen={open}
                    onUri={reportUri}
                  />
                ))}
              </View>
            );
          }
          if (layout === 'trio') {
            const trioHeight =
              boxWidth > 0
                ? Math.min(Math.max(TRIO_MIN_HEIGHT, boxWidth * 0.38), collageCap)
                : 220;
            return (
              <View style={[styles.row, { height: trioHeight }]}>
                <MediaTile
                  key={tileKey(tiles[0]!, 0)}
                  postId={postId}
                  media={media}
                  item={tiles[0]!}
                  index={0}
                  style={{ flex: 2 }}
                  onOpen={open}
                  onUri={reportUri}
                />
                <View style={styles.trioColumn}>
                  {tiles.slice(1, 3).map((item, offset) => (
                    <MediaTile
                      key={tileKey(item, offset + 1)}
                      postId={postId}
                      media={media}
                      item={item}
                      index={offset + 1}
                      style={{ flex: 1 }}
                      onOpen={open}
                      onUri={reportUri}
                    />
                  ))}
                </View>
              </View>
            );
          }
          const hidden = Math.max(0, media.items.length - 4);
          // Сетка 2x2: плитки квадратные на телефоне, на ПК высота плитки
          // ограничена так, чтобы весь коллаж уложился в потолок.
          const cellWidth = boxWidth > 0 ? (boxWidth - MEDIA_GAP) / 2 : 0;
          const cellHeight = cellWidth > 0 ? Math.min(cellWidth, (collageCap - MEDIA_GAP) / 2) : 0;
          return (
            <View style={styles.grid}>
              {tiles.map((item, index) => (
                <MediaTile
                  key={tileKey(item, index)}
                  postId={postId}
                  media={media}
                  item={item}
                  index={index}
                  style={cellWidth > 0 ? { width: cellWidth, height: cellHeight } : styles.gridTile}
                  onOpen={open}
                  onUri={reportUri}
                  overlayCount={index === tiles.length - 1 && hidden > 0 ? hidden : undefined}
                />
              ))}
            </View>
          );
        })()
      ) : media.kind === 'video' ? (
        <VideoTile postId={postId} media={media} item={tiles[0]!} index={0} onOpen={open} />
      ) : (
        tiles.map((item, index) => (
          <FileRow key={`${item.objectId ?? item.key ?? item.kind ?? 'file'}-${index}`} postId={postId} media={media} item={item} index={index} />
        ))
      )}
      {media.items.length > 4 ? (
        <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Ещё {media.items.length - 4} вложения</Text>
      ) : null}
      <MediaViewer
        items={viewerItems}
        index={viewerIndex >= 0 ? viewerIndex : null}
        onClose={close}
        chatTitle={channelName}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 3 },
  gridTile: { width: '49.4%', aspectRatio: 1 },
  row: { flexDirection: 'row', gap: MEDIA_GAP },
  trioColumn: { flex: 1, gap: MEDIA_GAP },
  moreOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  moreOverlayText: { color: '#FFFFFF', fontSize: 22, fontWeight: '800' },
  tile: { borderRadius: 12, overflow: 'hidden' },
  tileFill: { flex: 1 },
  tileEmpty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6 },
  tileOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  overlayText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '700' },
  kindBadge: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 22,
    paddingHorizontal: 8,
    borderRadius: 11,
  },
  kindBadgeText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '700' },
  playBadge: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.22)',
  },
  video: {
    height: 190,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playCircle: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', paddingLeft: 3 },
  durationBadge: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    paddingHorizontal: 7,
    height: 20,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  durationText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fileIcon: { width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
