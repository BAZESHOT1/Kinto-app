import React from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { Image as BlurImage } from 'expo-image';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { motion } from '../../theme/motion';
import { Avatar } from '../Avatar';
import { type ViewMessage } from '../../data/messaging';
import { MediaDownloadButton, MediaLightbox, useMediaDownload, type MediaLoader, AUTO_VIDEO_MAX_BYTES } from './MediaMessage';
import {
  dataUriToBytes,
  getCachedMediaEntry,
  getCachedMediaUri,
  getCachedVideoSource,
  getVideoPoster,
  loadMediaFile,
  loadVideoPoster,
  mediaCacheKey,
  mediaFileName,
  mimeLooksAnimated,
} from './mediaCache';
import { useDataSaverActive } from '../../data/dataSaver';
import { useMediaThumbUri } from './mediaThumb';
import { usePlaySlot } from '../stickers/stickerRuntime';
import { useMessageVisible } from '../../state/visibleMessages';
import { openMediaViewer } from '../media/mediaViewerBus';
import { viewerItemIdForMessage } from '../media/MediaViewer';
import { roleColor } from './roles';
import { ReactionRow } from './ReactionRow';
import { BUBBLE_MEDIA_RADIUS, BUBBLE_RADIUS, bubblePalette } from './bubbleTokens';

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** Ключ URI в родительской карте альбома: сообщение + файл (смена файла не тащит старое фото в lightbox). */
const albumUriKey = (m: ViewMessage) => `${m.id}:${m.file?.id ?? ''}:${m.file?.key ?? ''}`;

/** Одна плитка альбома: берёт изображение из общего кэша и сообщает URI наверх.
 *  Ключуется по файлу в месте вызова — переиспользование канвы не показывает чужое фото. */
function AlbumTile({
  message,
  width,
  height,
  radius,
  onLoaded,
  onOpen,
  onLongPress,
}: {
  message: ViewMessage;
  width: number;
  height: number;
  radius: number;
  onLoaded: (key: string, uri: string) => void;
  onOpen: (id: string, uri: string) => void;
  onLongPress?: () => void;
}) {
  const theme = useTheme();
  const cacheKey = mediaCacheKey(message);
  const video = (message.file?.mime ?? '').toLowerCase().startsWith('video/');
  const visible = useMessageVisible(message.id);
  // Экономия трафика: плитку без нажатия не качаем (локальное превью и кэш — сразу).
  const saverActive = useDataSaverActive();
  const [cachedUri] = React.useState<string | null>(() => getCachedMediaUri(message));
  const [animated, setAnimated] = React.useState(
    () => mimeLooksAnimated(message) || Boolean(getCachedMediaEntry(message)?.animated),
  );
  const playSlot = usePlaySlot(animated && visible);

  const loader: MediaLoader = React.useCallback(
    async ({ onProgress, signal }) => {
      if (!video) {
        const hit = getCachedMediaUri(message);
        if (hit) {
          const parsed = dataUriToBytes(hit);
          if (parsed) {
            onProgress(1);
            return { bytes: parsed.bytes, mime: parsed.mime, name: mediaFileName(message) };
          }
        }
      }
      return loadMediaFile(message, { onProgress, signal });
    },
    [message, video],
  );
  const sizeOk = (message.file?.size ?? 0) <= AUTO_VIDEO_MAX_BYTES;
  const dl = useMediaDownload(loader, {
    auto: !message.localPreview && Boolean(message.file?.id) && visible && !saverActive && (!video || sizeOk),
  });
  // Плитка уже готова (кэш/скачано): индикатор загрузки убираем совсем.
  const mediaReady = dl.phase === 'ready' || Boolean(dl.uri) || Boolean(cachedUri);

  // Постер видео в плитке (только web: <video>+canvas): native без
  // expo-video-thumbnails кадр не достаёт и остаётся иконка + play.
  const web = Platform.OS === 'web';
  const posterKey = mediaCacheKey(message) ?? message.id;
  const [poster, setPoster] = React.useState<string | null>(() => getVideoPoster(posterKey));
  // Серверная миниатюра Hub: есть сразу, без скачивания самого ролика.
  // В экономии трафика не тянем, пока пользователь не запросил ролик.
  const thumb = useMediaThumbUri(message, video && visible && (!saverActive || dl.phase !== 'idle'));
  React.useEffect(() => {
    if (!web || !video || !dl.opened || thumb) return undefined;
    if (!dl.opened.mime.toLowerCase().startsWith('video/')) return undefined;
    const url = URL.createObjectURL(new Blob([dl.opened.bytes as unknown as BlobPart], { type: dl.opened.mime || 'video/mp4' }));
    let alive = true;
    void loadVideoPoster(posterKey, url).then((made) => {
      if (alive && made) setPoster(made);
    });
    return () => {
      alive = false;
      URL.revokeObjectURL(url);
    };
  }, [web, video, dl.opened, posterKey, thumb]);

  // Native: файл ролика уже лёг в дисковый кэш (loadMediaFile) — снимаем первый
  // кадр через expo-video-thumbnails и запоминаем по ключу, чтобы плитка не
  // пересчитывала его при каждом рендере. Ошибка тихо оставляет иконку.
  const nativePosterTried = React.useRef(false);
  React.useEffect(() => {
    if (web || !video || !dl.opened || thumb || poster || nativePosterTried.current) return undefined;
    if (!dl.opened.mime.toLowerCase().startsWith('video/')) return undefined;
    nativePosterTried.current = true;
    let alive = true;
    void getCachedVideoSource(message)
      .then((path) => (path ? loadVideoPoster(posterKey, path) : null))
      .then((made) => {
        if (alive && made) setPoster(made);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [web, video, dl.opened, posterKey, thumb, poster, message]);

  // Видео не рисуем как картинку: localPreview у него — data-URI самого ролика,
  // а dl.uri у видео нет. Обложка: миниатюра Hub, затем первый кадр (web).
  const uri = video ? null : message.localPreview ?? dl.uri ?? cachedUri;
  const videoCover = thumb ?? poster;
  const uploading = message.mine && message.pending && (message.uploadStage != null || (message.uploadProgress != null && message.uploadProgress < 1));
  const uploadPct = Math.round(Math.max(0, Math.min(1, message.uploadProgress ?? 0)) * 100);

  // Сообщаем URI наверх один раз на значение: onLoaded пересоздаётся на каждый рендер.
  const reportedRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!uri || reportedRef.current === uri) return;
    reportedRef.current = uri;
    onLoaded(albumUriKey(message), uri);
  }, [uri, message, onLoaded]);

  React.useEffect(() => {
    if (dl.phase === 'ready' && getCachedMediaEntry(message)?.animated) setAnimated(true);
  }, [dl.phase, message]);

  // Экономия трафика: плитка ещё не загружена и не нажата — заглушка, грузим по тапу.
  const gated = !uri && !video && saverActive && dl.phase === 'idle' && Boolean(message.file?.id) && !uploading;

  const onDownloadPress = () => {
    if (dl.phase === 'downloading') {
      dl.pause();
      return;
    }
    if (dl.phase === 'ready') {
      void dl.save();
      return;
    }
    dl.start();
  };

  return (
    <View style={{ width, height, borderRadius: radius, overflow: 'hidden', backgroundColor: theme.surface }}>
      <Pressable
        onPress={() => {
          if (video) {
            if (openMediaViewer({ id: viewerItemIdForMessage(message) })) return;
            if (dl.phase === 'ready') void dl.save();
            else if (dl.phase !== 'downloading') dl.start();
            return;
          }
          if (gated) {
            dl.start();
            return;
          }
          if (uri) onOpen(message.id, uri);
          else dl.start();
        }}
        onLongPress={onLongPress}
        delayLongPress={400}
        accessibilityRole="imagebutton"
        accessibilityLabel={video ? 'Открыть видео из альбома' : 'Открыть фотографию из альбома'}
        style={StyleSheet.absoluteFill}
      >
        {!uri && message.file?.blur ? (
          <BlurImage source={null} placeholder={{ blurhash: message.file.blur, width: 24, height: 24 }} placeholderContentFit="cover" style={StyleSheet.absoluteFillObject as never} />
        ) : null}
        {uri ? (
          <BlurImage
            source={{ uri }}
            style={StyleSheet.absoluteFillObject as never}
            contentFit="cover"
            cachePolicy="memory-disk"
            recyclingKey={cacheKey ?? message.file?.id ?? message.id}
            transition={0}
            autoplay={animated ? visible && playSlot && !saverActive : undefined}
            placeholder={message.file?.blur ? { blurhash: message.file.blur, width: 24, height: 24 } : undefined}
            placeholderContentFit="cover"
          />
        ) : video ? (
          videoCover ? (
            <BlurImage source={{ uri: videoCover }} style={StyleSheet.absoluteFillObject as never} contentFit="cover" />
          ) : (
            <View style={styles.tileCenter}>
              {dl.phase === 'downloading' ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <Ionicons name="videocam" size={20} color={theme.textSecondary} />
              )}
            </View>
          )
        ) : message.file?.blur ? null : dl.phase === 'error' ? (
          <View style={styles.tileCenter}>
            <Ionicons name="alert-circle-outline" size={20} color={theme.warning} />
          </View>
        ) : gated ? null : (
          <View style={styles.tileCenter}>
            <ActivityIndicator size="small" color={theme.accent} />
          </View>
        )}
        {gated ? (
          <View style={[StyleSheet.absoluteFillObject, styles.tileGatedOverlay]}>
            <Ionicons name="image-outline" size={20} color="#fff" />
            <Text style={{ color: '#fff', fontSize: 10, fontWeight: '600', textAlign: 'center' }}>Нажмите, чтобы загрузить</Text>
          </View>
        ) : null}
        {uploading ? (
          <>
            <View style={[StyleSheet.absoluteFillObject, styles.tileOverlay]}>
              <Text style={{ color: '#fff', fontSize: 14, fontWeight: '800' }}>{uploadPct}%</Text>
            </View>
            <View style={styles.tileProgressTrack}>
              <View style={[styles.tileProgressFill, { width: `${Math.max(4, uploadPct)}%` }]} />
            </View>
          </>
        ) : null}
        {video ? (
          <View style={styles.playBadge}>
            <Ionicons name="play" size={13} color="#fff" />
          </View>
        ) : null}
      </Pressable>
      {message.file?.id && !uploading && !mediaReady ? (
        <MediaDownloadButton
          phase={dl.phase}
          progress={dl.progress}
          onPress={onDownloadPress}
          size={Math.min(22, Math.max(18, Math.round(Math.min(width, height) * 0.26)))}
          inset={4}
          compact
        />
      ) : null}
    </View>
  );
}
/** Максимальная высота коллажа: альбом не должен занимать весь экран на мобильном. */
const MAX_ALBUM_H = 400;
/** Зазор между плитками коллажа. */
const COLLAGE_GAP = 3;

type TileRect = { left: number; top: number; width: number; height: number };

/**
 * Раскладка медиа-коллажа в духе Telegram:
 *  - 1   — одна крупная плитка;
 *  - 2   — рядом, две равные;
 *  - 3   — большая слева + колонка из двух справа;
 *  - 4   — 2×2;
 *  - 5   — ряд из трёх + ряд из двух пошире;
 *  - 6+  — сетка 3×2, на шестой плитке рисуется «+N» (сколько ещё скрыто).
 * Возвращает прямоугольники видимых плиток (не больше шести), итоговую
 * ширину и высоту. Если высота упирается в MAX_ALBUM_H, весь коллаж
 * пропорционально сжимается — форма плиток сохраняется.
 */
function collageLayout(n: number, width: number, gap: number): { rects: TileRect[]; width: number; height: number } {
  const tile = (cols: number) => (width - gap * (cols - 1)) / cols;
  const rects: TileRect[] = [];
  const push = (left: number, top: number, w: number, h: number) => rects.push({ left, top, width: w, height: h });
  let height: number;
  if (n <= 1) {
    push(0, 0, width, width);
    height = width;
  } else if (n === 2) {
    const w = tile(2);
    push(0, 0, w, w);
    push(w + gap, 0, w, w);
    height = w;
  } else if (n === 3) {
    const small = tile(3);
    const big = width - small - gap;
    push(0, 0, big, big);
    push(big + gap, 0, small, small);
    push(big + gap, small + gap, small, small);
    height = big;
  } else if (n === 4) {
    const w = tile(2);
    push(0, 0, w, w);
    push(w + gap, 0, w, w);
    push(0, w + gap, w, w);
    push(w + gap, w + gap, w, w);
    height = w * 2 + gap;
  } else {
    const w = tile(3);
    if (n === 5) {
      const half = tile(2);
      for (let i = 0; i < 3; i++) push(i * (w + gap), 0, w, w);
      push(0, w + gap, half, w);
      push(half + gap, w + gap, half, w);
    } else {
      for (let i = 0; i < 6; i++) push((i % 3) * (w + gap), Math.floor(i / 3) * (w + gap), w, w);
    }
    height = w * 2 + gap;
  }
  if (height > MAX_ALBUM_H) {
    const k = MAX_ALBUM_H / height;
    return {
      rects: rects.map((r) => ({ left: r.left * k, top: r.top * k, width: r.width * k, height: r.height * k })),
      width: width * k,
      height: MAX_ALBUM_H,
    };
  }
  return { rects, width, height };
}

/**
 * Альбом: подряд идущие фото одного отправителя в одном блоке-сетке.
 * Показывает имя/роль один раз, общие время и просмотры, агрегированные реакции.
 */
export function MediaAlbum({
  messages,
  mine,
  role,
  channelTitle,
  viewsCount,
  onReactionPress,
  onOpenComments,
  commentsCount,
  avatar,
  moduleOnline,
  post = false,
  onOpenMenu,
  animateEnter = false,
}: {
  messages: ViewMessage[];
  mine: boolean;
  role?: string | null;
  /** Заголовок канала для постов «от имени канала». */
  channelTitle?: string | null;
  viewsCount?: number;
  onReactionPress?: (emoji: string, message: ViewMessage) => void;
  onOpenComments?: () => void;
  commentsCount?: number;
  avatar?: { objectId: string; key: string; mime: string } | null;
  moduleOnline?: boolean;
  /** Канал: пост по центру экрана, скругление со всех сторон. */
  post?: boolean;
  /** Долгое нажатие по плитке: меню сообщения (анкер — рамка сетки). */
  onOpenMenu?: (frame: { x: number; y: number; width: number; height: number }) => void;
  /**
   * Въездная анимация — только свежее прибытие хвоста после открытия чата
   * (флаг rows экрана чата; ключ seen — по первому сообщению альбома).
   * По умолчанию false: альбом сразу в финальном состоянии, без переигрывания при рециклинге.
   */
  animateEnter?: boolean;
}) {
  const gridRef = React.useRef<View>(null);
  const theme = useTheme();
  const { width: screenW } = useWindowDimensions();
  const reduced = useEffectiveReduceMotion();
  const [uris, setUris] = React.useState<Record<string, string>>({});
  const [viewer, setViewer] = React.useState<{ id: string } | null>(null);

  const sender = messages[0]?.senderUsername ?? '';
  const asChannel = Boolean(channelTitle);
  const last = messages[messages.length - 1];
  const first = messages[0];

  const albumW = Math.min(300, Math.max(190, screenW - 104));
  const layout = React.useMemo(() => collageLayout(messages.length, albumW, COLLAGE_GAP), [messages.length, albumW]);
  // Скрытые за «+N» файлы: видимых плиток не больше шести, «+N» показывает,
  // сколько файлов не поместилось (а не сколько лежит под оверлеем).
  const hiddenCount = Math.max(0, messages.length - layout.rects.length);

  const items = messages
    .filter((m) => uris[albumUriKey(m)])
    .map((m) => ({ id: m.id, uri: uris[albumUriKey(m)], name: m.file?.name }));
  const viewerIndex = viewer ? Math.max(0, items.findIndex((it) => it.id === viewer.id)) : null;

  // Агрегируем реакции по всем фото альбома.
  const reactions = React.useMemo(() => {    const map = new Map<string, { emoji: string; count: number; mine: boolean }>();
    for (const m of messages) {
      for (const r of m.reactions ?? []) {
        const cur = map.get(r.emoji);
        if (cur) {
          cur.count += r.count;
          cur.mine = cur.mine || r.mine;
        } else {
          map.set(r.emoji, { emoji: r.emoji, count: r.count, mine: r.mine });
        }
      }
    }
    return Array.from(map.values());
  }, [messages]);

  // Та же палитра, что у обычного пузыря: альбом не выпадает из дизайна.
  const palette = bubblePalette(theme, { mine, post });
  // Длительность видео (если в альбоме есть видео) недоступна без загрузки — показываем только фото.
  return (
    <MotiView
      from={reduced || !animateEnter ? { opacity: 1, translateY: 0 } : { opacity: 0, translateY: mine ? 14 : 8 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced || !animateEnter ? { type: 'timing', duration: 0 } : motion.enterSpring}
      style={[styles.row, mine && !post ? styles.rowMine : null]}
    >
      {!mine ? (
        <View style={styles.albumAvatar}>
          <Avatar
            name={(asChannel ? channelTitle : sender) || '?'}
            size={28}
            moduleOnline={moduleOnline}
            avatar={asChannel ? null : avatar}
          />
        </View>
      ) : null}
      <View style={[styles.content, { maxWidth: post ? '100%' : mine ? '86%' : '78%' }]}>
        <View
          style={[
            styles.bubble,
            { borderRadius: BUBBLE_RADIUS, backgroundColor: palette.background, borderColor: palette.border },
          ]}
        >
          {(asChannel || sender) && (!mine || post) ? (
            <View style={styles.whoRow}>
              {asChannel ? <Ionicons name="megaphone" size={12} color={theme.accent} /> : null}
              <Text
                style={{ color: asChannel ? theme.accent : roleColor(theme, role), fontSize: post ? 13 : 12.5, fontWeight: '700' }}
                numberOfLines={1}
              >
                {asChannel ? channelTitle : sender}
              </Text>
            </View>
          ) : null}

          <View ref={gridRef} style={[styles.grid, { width: layout.width, height: layout.height }]}>
            {messages.slice(0, layout.rects.length).map((m, idx) => {
              const rect = layout.rects[idx]!;
              const more = hiddenCount > 0 && idx === layout.rects.length - 1 ? hiddenCount : 0;
              return (
                <View
                  key={`${m.id}:${m.file?.id ?? ''}:${m.file?.key ?? ''}`}
                  style={{ position: 'absolute', left: rect.left, top: rect.top }}
                >
                  <AlbumTile
                    message={m}
                    width={rect.width}
                    height={rect.height}
                    radius={BUBBLE_MEDIA_RADIUS}
                    onLoaded={(key, uri) =>
                      setUris((prev) => (prev[key] === uri ? prev : { ...prev, [key]: uri }))
                    }
                    onOpen={(id) => setViewer({ id })}
                    onLongPress={
                      onOpenMenu
                        ? () => {
                            if (gridRef.current) gridRef.current.measureInWindow((x, y, width, height) => onOpenMenu({ x, y, width, height }));
                            else onOpenMenu({ x: 0, y: 120, width: albumW, height: albumW });
                          }
                        : undefined
                    }
                  />
                  {more ? (
                    // «+N»: сколько ещё файлов скрыто. Тап проходит к плитке под
                    // оверлеем и открывает её в просмотрщике.
                    <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, styles.moreOverlay]}>
                      <Text style={styles.moreText}>+{more}</Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>

          {first?.caption ? (
            <Text style={{ color: palette.text, fontSize: 15, lineHeight: 20, paddingHorizontal: 6, paddingTop: 6 }}>
              {first.caption}
            </Text>
          ) : null}

          <View style={[styles.metaRow, { justifyContent: 'flex-end' }]}>
            {viewsCount != null ? (
              <>
                <Ionicons name="eye-outline" size={12} color={palette.meta} />
                <Text style={{ color: palette.meta, fontSize: 11 }}>{viewsCount}</Text>
              </>
            ) : null}
            <Text style={{ color: palette.meta, fontSize: 10.5 }}>
              {fmtTime(last?.createdAt ?? first?.createdAt ?? '')}
            </Text>
            {last?.pending ? <Ionicons name="time-outline" size={11} color={theme.warning} /> : null}
            {!last?.pending && last?.mine ? (
              <Ionicons
                name={last.read ? 'checkmark-done' : 'checkmark'}
                size={14}
                color={last.read ? palette.tickRead : palette.tickSent}
              />
            ) : null}
          </View>
        </View>

        {reactions.length ? (
          <ReactionRow reactions={reactions} align={post || !mine ? 'flex-start' : 'flex-end'} onPress={onReactionPress ? (e) => onReactionPress(e, first) : undefined} />
        ) : null}

        {onOpenComments ? (
          <Pressable
            onPress={onOpenComments}
            accessibilityRole="button"
            accessibilityLabel={commentsCount ? `Обсуждение, ${commentsCount} комментариев` : 'Открыть обсуждение поста'}
            hitSlop={6}
            style={({ pressed }) => [
              styles.commentsRow,
              post || !mine ? { justifyContent: 'flex-start' } : { justifyContent: 'flex-end' },
              { opacity: pressed ? 0.65 : 1 },
            ]}
          >
            <Ionicons name="chatbubble-outline" size={13} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }} numberOfLines={1}>
              {commentsCount && commentsCount > 0 ? `Обсуждение · ${commentsCount}` : 'Комментировать'}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <MediaLightbox items={items} index={viewerIndex} onClose={() => setViewer(null)} />
    </MotiView>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', paddingHorizontal: 6, marginTop: 8 },
  rowMine: { justifyContent: 'flex-end' },
  content: { maxWidth: '86%', flexShrink: 1 },
  albumAvatar: { marginRight: 6, marginTop: 2, alignSelf: 'flex-start' },
  // Пузырь вокруг сетки: тот же радиус/рамка/паддинг, что у медиа-пузыря.
  bubble: { padding: 5, borderWidth: 1, minWidth: 0 },
  whoRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 4, paddingHorizontal: 6, paddingTop: 2 },
  grid: { position: 'relative' },
  // «+N» поверх последней плитки: тот же радиус, что у медиа.
  moreOverlay: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(5,9,15,0.45)', borderRadius: BUBBLE_MEDIA_RADIUS },
  moreText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
  tileCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tileOverlay: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(5,9,15,0.42)' },
  tileGatedOverlay: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(5,9,15,0.42)', gap: 3, paddingHorizontal: 4 },
  tileProgressTrack: { position: 'absolute', left: 4, right: 4, bottom: 4, height: 3, borderRadius: 2, backgroundColor: 'rgba(0,0,0,0.4)', overflow: 'hidden' },
  tileProgressFill: { height: 3, borderRadius: 2, backgroundColor: '#FFFFFF' },
  playBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, paddingHorizontal: 6, paddingBottom: 1 },
  reactRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 3, paddingHorizontal: 2 },
  reaction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  commentsRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, paddingHorizontal: 4, paddingVertical: 2 },
});
