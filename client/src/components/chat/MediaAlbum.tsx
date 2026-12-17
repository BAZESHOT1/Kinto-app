import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { Image as BlurImage } from 'expo-image';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { motion } from '../../theme/motion';
import { Avatar } from '../Avatar';
import { type ViewMessage } from '../../data/messaging';
import { MediaLightbox } from './MediaMessage';
import { getCachedMediaEntry, getCachedMediaUri, loadMediaUri, mediaCacheKey, mimeLooksAnimated } from './mediaCache';
import { isAutoLoadAllowed, useDataSaverActive } from '../../data/dataSaver';
import { usePlaySlot } from '../stickers/stickerRuntime';
import { useMessageVisible } from '../../state/visibleMessages';
import { roleColor } from './roles';
import { ReactionRow } from './ReactionRow';

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

/** Ключ URI в родительской карте альбома: сообщение + файл (смена файла не тащит старое фото в lightbox). */
const albumUriKey = (m: ViewMessage) => `${m.id}:${m.file?.id ?? ''}:${m.file?.key ?? ''}`;

/** Одна плитка альбома: берёт изображение из общего кэша и сообщает URI наверх.
 *  Ключуется по файлу в месте вызова — переиспользование канвы не показывает чужое фото. */
function AlbumTile({
  message,
  size,
  radius,
  onLoaded,
  onOpen,
  onLongPress,
}: {
  message: ViewMessage;
  size: number;
  radius: number;
  onLoaded: (key: string, uri: string) => void;
  onOpen: (id: string, uri: string) => void;
  onLongPress?: () => void;
}) {
  const theme = useTheme();
  const cacheKey = mediaCacheKey(message);
  const [uri, setUri] = React.useState<string | null>(() => message.localPreview ?? getCachedMediaUri(message));
  const [failed, setFailed] = React.useState(false);
  const [animated, setAnimated] = React.useState(
    () => mimeLooksAnimated(message) || Boolean(getCachedMediaEntry(message)?.animated),
  );
  const visible = useMessageVisible(message.id);
  const playSlot = usePlaySlot(animated && visible);
  // Экономия трафика: плитку без нажатия не качаем (локальное превью и кэш — сразу).
  const saverActive = useDataSaverActive();
  const [userRequested, setUserRequested] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    const key = albumUriKey(message);
    if (message.localPreview) {
      setUri(message.localPreview);
      onLoaded(key, message.localPreview);
      return undefined;
    }
    if (!message.file?.id) return undefined;
    const hit = getCachedMediaUri(message);
    if (hit) {
      setUri(hit);
      if (getCachedMediaEntry(message)?.animated) setAnimated(true);
      onLoaded(key, hit);
      return undefined;
    }
    if (!userRequested && (!isAutoLoadAllowed() || !visible)) return undefined;
    void (async () => {
      try {
        const next = await loadMediaUri(message);
        if (cancelled) return;
        if (!next) {
          setFailed(true);
          return;
        }
        setUri(next);
        if (getCachedMediaEntry(message)?.animated) setAnimated(true);
        onLoaded(key, next);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // onLoaded намеренно не в зависимостях: загрузка идёт один раз на сообщение.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message.id, message.localPreview, message.file?.id, message.file?.key, saverActive, userRequested, visible]);

  const uploading = message.mine && message.pending && (message.uploadStage != null || (message.uploadProgress != null && message.uploadProgress < 1));
  // Экономия трафика: плитка ещё не загружена и не нажата — показываем заглушку, грузим по тапу.
  const gated = !uri && saverActive && !userRequested && Boolean(message.file?.id) && !failed && !uploading;

  return (
    <Pressable
      onPress={() => {
        if (gated) setUserRequested(true);
        else if (uri) onOpen(message.id, uri);
      }}
      onLongPress={onLongPress}
      delayLongPress={400}
      accessibilityRole="imagebutton"
      accessibilityLabel="Открыть фотографию из альбома"
      style={({ pressed }) => [
        { width: size, height: size, borderRadius: radius, overflow: 'hidden', backgroundColor: theme.surface, opacity: pressed ? 0.9 : 1 },
      ]}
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
      ) : message.file?.blur ? null : failed ? (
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
        <View style={[StyleSheet.absoluteFillObject, styles.tileOverlay]}>
          <Text style={{ color: '#fff', fontSize: 14, fontWeight: '800' }}>
            {Math.round(Math.max(0, Math.min(1, message.uploadProgress ?? 0)) * 100)}%
          </Text>
        </View>
      ) : null}
      {message.file?.mime?.toLowerCase().startsWith('video/') ? (
        <View style={styles.playBadge}>
          <Ionicons name="play" size={13} color="#fff" />
        </View>
      ) : null}
    </Pressable>
  );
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

  const columns = messages.length === 2 ? 2 : messages.length === 3 ? 3 : messages.length === 4 ? 2 : 3;
  const albumW = Math.min(300, Math.max(190, screenW - 104));
  const gap = 3;
  const tile = Math.floor((albumW - gap * (columns - 1)) / columns);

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

  // Длительность видео (если в альбоме есть видео) недоступна без загрузки — показываем только фото.
  return (
    <MotiView
      from={reduced || !animateEnter ? { opacity: 1, translateY: 0 } : { opacity: 0, translateY: mine ? 14 : 8 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced || !animateEnter ? { type: 'timing', duration: 0 } : motion.enterSpring}
      style={[styles.row, mine && !post ? styles.rowMine : null, post && { justifyContent: 'center' as const }]}
    >
      {!mine && !post ? (
        <View style={styles.albumAvatar}>
          <Avatar
            name={(asChannel ? channelTitle : sender) || '?'}
            size={28}
            moduleOnline={moduleOnline}
            avatar={asChannel ? null : avatar}
          />
        </View>
      ) : null}
      <View
        style={[
          styles.content,
          { maxWidth: post ? '100%' : mine ? '86%' : '76%' },
          post ? { alignItems: 'center' as const } : mine ? { alignItems: 'flex-end' as const } : { alignItems: 'flex-start' as const },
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

        <View ref={gridRef} style={[styles.grid, { width: albumW, gap }]}>
          {messages.map((m) => (
            <AlbumTile
              key={`${m.id}:${m.file?.id ?? ''}:${m.file?.key ?? ''}`}
              message={m}
              size={tile}
              radius={10}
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
          ))}
        </View>

        <View style={[styles.metaRow, post ? { justifyContent: 'center' } : mine ? { justifyContent: 'flex-end' } : null]}>
          {viewsCount != null ? (
            <>
              <Ionicons name="eye-outline" size={12} color={theme.textSecondary} />
              <Text style={{ color: theme.textSecondary, fontSize: 11 }}>{viewsCount}</Text>
            </>
          ) : null}
          <Text style={{ color: theme.textSecondary, fontSize: 10.5 }}>
            {fmtTime(last?.createdAt ?? first?.createdAt ?? '')}
          </Text>
          {last?.pending ? <Ionicons name="time-outline" size={11} color={theme.warning} /> : null}
          {!last?.pending && last?.mine ? (
            <Ionicons name={last.read ? 'checkmark-done' : 'checkmark'} size={14} color={last.read ? theme.accent : theme.textSecondary} />
          ) : null}
        </View>

        {reactions.length ? (
          <ReactionRow reactions={reactions} align={mine ? 'flex-end' : 'flex-start'} onPress={onReactionPress ? (e) => onReactionPress(e, first) : undefined} />
        ) : null}

        {onOpenComments ? (
          <Pressable
            onPress={onOpenComments}
            accessibilityRole="button"
            accessibilityLabel={commentsCount ? `Обсуждение, ${commentsCount} комментариев` : 'Открыть обсуждение поста'}
            hitSlop={6}
            style={({ pressed }) => [
              styles.commentsRow,
              post ? { justifyContent: 'center' } : mine ? { justifyContent: 'flex-end' } : null,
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
  content: { maxWidth: '86%' },
  albumAvatar: { marginRight: 6, marginTop: 2, alignSelf: 'flex-start' },
  whoRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 4, paddingHorizontal: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  tileCenter: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tileOverlay: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(5,9,15,0.42)' },
  tileGatedOverlay: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(5,9,15,0.42)', gap: 3, paddingHorizontal: 4 },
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
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, paddingHorizontal: 2 },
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
