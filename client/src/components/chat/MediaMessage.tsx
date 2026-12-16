import { openPreview } from '../../state/previewBus';
import React from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  FlatList,

  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Gesture, GestureDetector, type GestureType } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import { saveToDevice } from '../../data/files';
import { useGifBlocked } from '../../data/stickers';
import { retryLong, useLongProgress } from '../../data/longText';
import { BlockedMark } from '../stickers/BlockedMark';
import { cycleVoiceSpeed, saveVoicePositionFor, seekVoice, toggleVoice, useVoiceSpeed, useVoiceState } from './voicePlayback';
import { usePlaySlot } from '../stickers/stickerRuntime';
import { useMessageVisible } from '../../state/visibleMessages';
import { getCachedMediaEntry, getCachedMediaUri, loadMediaUri, mediaCacheKey, mimeLooksAnimated } from './mediaCache';
import { preloadUris } from '../../utils/imagePreload';
import { isAutoLoadAllowed, useDataSaverActive } from '../../data/dataSaver';
import { copyText } from '../../utils/clipboard';
import {
  cacheServerTranscript,
  getCachedTranscript,
  getTranscriptionSupport,
  TranscribeError,
  transcribeVoice,
  transcriptCacheKey,
  transcriptLangLabel,
  TRANSCRIBE_UNAVAILABLE_MSG,
  type TranscribeProgress,
  type TranscribeResult,
  type TranscriptionSupport,
} from './transcribe';
import * as api from '../../data/api';
import { useStore } from '../../state/useStore';

/** Состояние передачи голосового по kMesh/сети: заливка волны по мере отправки или докачки. */
export interface VoiceTransfer {
  /** Доля 0…1. */
  progress: number;
  caption: string;
  failed?: boolean;
  onRetry?: () => void;
}

/** Размеры медиа-пузыря: крупное фото, но не на весь экран. */
const MEDIA_W = 268;
const MEDIA_MAX_H = 360;
const MEDIA_MIN_H = 130;

/** Uint8Array → data-URI с безопасной нарезкой по 32 КБ (без переполнения стека). */
export function bytesToDataUri(bytes: Uint8Array, mime: string): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...Array.from(bytes.subarray(i, i + chunk)));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

export function formatSize(bytes?: number): string {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function formatDuration(sec?: number | null): string {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * GIF — это только файл с явным признаком gif (панель GIF) или настоящий image/gif.
 * Обычное фото (в т.ч. сжатое в webp) GIF не считается и рисуется как фото с пузырём.
 */
export function isGifFile(f: { mime?: string; gif?: boolean } | null | undefined): boolean {
  if (!f) return false;
  const mime = (f.mime ?? '').toLowerCase();
  return f.gif === true ? mime.startsWith('image/') : mime === 'image/gif';
}

export function isImageMessage(m: ViewMessage): boolean {
  if (m.kind !== 'media') return false;
  const mime = (m.file?.mime ?? '').toLowerCase();
  return Boolean(m.localPreview) || mime.startsWith('image/');
}

/** Полноэкранный просмотр изображений (одно или альбом). */
export function MediaLightbox({
  items,
  index,
  onClose,
}: {
  items: { id: string; uri: string; name?: string }[];
  /** null — просмотр закрыт. */
  index: number | null;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const [current, setCurrent] = React.useState(index ?? 0);

  React.useEffect(() => {
    if (index != null) setCurrent(index);
  }, [index]);

  // Соседние кадры греем заранее: свайп в lightbox без мигания. items
  // пересоздаётся на каждый рендер, поэтому читаем его через ref, а эффект
  // зависит только от индекса.
  const itemsRef = React.useRef(items);
  itemsRef.current = items;
  React.useEffect(() => {
    if (index == null) return;
    const list = itemsRef.current;
    preloadUris([list[index - 1]?.uri, list[index + 1]?.uri]);
  }, [index]);

  if (index == null || !items.length) return null;

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.lightboxRoot}>
        <FlatList
          key={`lb-${index}-${items.length}`}
          data={items}
          horizontal
          pagingEnabled
          initialScrollIndex={Math.min(index, items.length - 1)}
          getItemLayout={(_d, i) => ({ length: width, offset: width * i, index: i })}
          keyExtractor={(it) => it.id}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) => setCurrent(Math.round(e.nativeEvent.contentOffset.x / width))}
          renderItem={({ item }) => (
            <View style={{ width, height: '100%', alignItems: 'center', justifyContent: 'center' }}>
              <Image source={{ uri: item.uri }} style={{ width, height: '100%' }} contentFit="contain" cachePolicy="memory-disk" recyclingKey={item.id} transition={0} />
            </View>
          )}
        />
        <View style={styles.lightboxTop}>
          <Text style={{ color: '#fff', fontSize: 13, fontWeight: '600' }} numberOfLines={1}>
            {items.length > 1 ? `${current + 1} / ${items.length}` : ''}
          </Text>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="Закрыть просмотр"
            hitSlop={8}
            style={[styles.lightboxClose, { backgroundColor: theme.overlay }]}
          >
            <Ionicons name="close" size={24} color="#fff" />
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

type MediaImageProps = {
  item: ViewMessage;
  previewUri?: string;
  uploading?: boolean;
  progressPct?: number;
  stageLabel?: string | null;
  onPress: (uri: string) => void;
  width?: number;
};

/**
 * Одиночное изображение: крупный кадр + прогресс + полноэкранный просмотр.
 * Обёртка ключует внутреннюю компоненту по файлу: пузырь переиспользуют под другое
 * сообщение — прежние loadedUri/aspect/failed не должны «переехать» (нет вспышки чужого фото).
 */
function MediaImage(props: MediaImageProps) {
  const file = props.item.file;
  const fileId = file?.id && file.id !== 'inline' && file.id !== 'pending' ? file.id : props.item.id;
  return <MediaImageInner key={`${props.item.id}:${fileId}:${file?.key ?? ''}`} {...props} />;
}

function MediaImageInner({
  item,
  previewUri,
  uploading,
  progressPct,
  stageLabel,
  onPress,
  width = MEDIA_W,
}: MediaImageProps) {
  const theme = useTheme();
  // Общий кэш расшифрованных картинок: хит — URI сразу при первом рендере, без спиннера.
  const cacheKey = mediaCacheKey(item);
  const [loadedUri, setLoadedUri] = React.useState<string | null>(() => getCachedMediaUri(item));
  const [aspect, setAspect] = React.useState(4 / 3);
  const [failed, setFailed] = React.useState(false);
  const [animated, setAnimated] = React.useState(
    () => mimeLooksAnimated(item) || Boolean(getCachedMediaEntry(item)?.animated),
  );
  // Анимация (gif/анимированный webp) играет только у видимого сообщения и только
  // если есть свободный play-слот (лимит stickerRuntime); вне экрана — статичный первый кадр.
  const visible = useMessageVisible(item.id);
  const playSlot = usePlaySlot(animated && visible);
  // Экономия трафика: без нажатия картинку не качаем (из кэша и локальное превью — можно сразу).
  const saverActive = useDataSaverActive();
  const [userRequested, setUserRequested] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    if (previewUri || !item.file?.id) return undefined;
    const hit = getCachedMediaUri(item);
    if (hit) {
      setLoadedUri(hit);
      if (getCachedMediaEntry(item)?.animated) setAnimated(true);
      return undefined;
    }
    if (!userRequested && !isAutoLoadAllowed()) return undefined;
    void (async () => {
      try {
        const uri = await loadMediaUri(item);
        if (cancelled) return;
        if (!uri) {
          setFailed(true);
          return;
        }
        setLoadedUri(uri);
        if (getCachedMediaEntry(item)?.animated) setAnimated(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [item.id, item.file?.id, item.file?.key, previewUri, saverActive, userRequested]);

  // Прогрев соседних сообщений/альбома мог положить картинку в LRU уже после
  // монтирования (например, prefetch открытого чата): при появлении на экране
  // читаем кэш ещё раз — без сети и без спиннера.
  React.useEffect(() => {
    if (!visible) return;
    const hit = getCachedMediaUri(item);
    if (hit) setLoadedUri((prev) => prev ?? hit);
    // item намеренно не в зависимостях: эффект нужен только на смену видимости/файла.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, item.id, item.file?.id, item.file?.key]);

  const uri = previewUri ?? loadedUri;
  const blur = item.file?.blur;
  // Известные размеры из payload главнее промеренных по onLoad: высота верна сразу (без прыжка после загрузки).
  const known = item.file?.width && item.file?.height ? item.file.width / item.file.height : null;
  const height = Math.max(MEDIA_MIN_H, Math.min(MEDIA_MAX_H, width / (known ?? aspect)));

  if (!uri) {
    const pendingUpload = Boolean(uploading);
    // Экономия трафика и файл ещё не загружен: вместо автозагрузки — заглушка по нажатию.
    if (!pendingUpload && saverActive && !userRequested && item.file?.id && !failed) {
      return (
        <Pressable
          onPress={() => setUserRequested(true)}
          accessibilityRole="button"
          accessibilityLabel="Загрузить фотографию"
          style={[styles.mediaFrame, { width, height: blur || known ? height : 170, backgroundColor: theme.surface, overflow: 'hidden' }]}
        >
          {blur ? (
            <Image source={null} placeholder={{ blurhash: blur, width: 32, height: 32 }} placeholderContentFit="cover" style={StyleSheet.absoluteFillObject as never} />
          ) : null}
          <Ionicons name="image-outline" size={26} color={theme.textSecondary} />
          <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Нажмите, чтобы загрузить</Text>
        </Pressable>
      );
    }
    return (
      <View style={[styles.mediaFrame, { width, height: blur || known ? height : 170, backgroundColor: theme.surface, overflow: 'hidden' }]}>
        {blur ? (
          <Image source={null} placeholder={{ blurhash: blur, width: 32, height: 32 }} placeholderContentFit="cover" style={StyleSheet.absoluteFillObject as never} />
        ) : null}
        {pendingUpload ? (
          <>
            <Text style={{ color: theme.textPrimary, fontSize: 17, fontWeight: '800' }}>{progressPct ?? 0}%</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>{stageLabel ?? 'Отправляем'}…</Text>
          </>
        ) : blur && (failed || !item.file?.id) ? null : failed || !item.file?.id ? (
          <>
            <Ionicons name="alert-circle-outline" size={26} color={theme.warning} />
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Фото недоступно</Text>
          </>
        ) : (
          <ActivityIndicator color={theme.accent} />
        )}
      </View>
    );
  }

  return (
    <Pressable
      onPress={() => onPress(uri)}
      accessibilityRole="imagebutton"
      accessibilityLabel="Открыть фотографию"
      style={({ pressed }) => [{ width, height, borderRadius: 14, overflow: 'hidden', opacity: pressed ? 0.92 : 1 }]}
    >
      <Image
        source={{ uri }}
        placeholder={blur ? { blurhash: blur, width: 32, height: 32 } : undefined}
        placeholderContentFit="cover"
        style={{ width: '100%', height: '100%', backgroundColor: theme.surface }}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={cacheKey ?? item.file?.id ?? item.id}
        transition={0}
        autoplay={animated ? visible && playSlot && !saverActive : undefined}
        onLoad={(e) => {
          // Размеры из payload уже задали высоту — перемерять не нужно; onLoad — только запасной вариант.
          if (known) return;
          const src = (e as unknown as { nativeEvent?: { source?: { width?: number; height?: number } } }).nativeEvent?.source;
          if (src?.width && src?.height) setAspect(src.width / src.height);
        }}
      />
      {uploading ? (
        <View style={[StyleSheet.absoluteFillObject, styles.mediaOverlay]}>
          <Text style={styles.overlayPct}>{progressPct ?? 0}%</Text>
          <Text style={styles.overlayStage}>{stageLabel ?? 'Отправляем'}…</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

type MediaVideoProps = { item: ViewMessage; width?: number };

/** Видео: карточка с play, на web — blob URL и <video controls>, на native — скачивание.
 *  Ключуется по файлу (как MediaImage): канва пузыря под другим сообщением не показывает чужой кадр/постер. */
function MediaVideo(props: MediaVideoProps) {
  const file = props.item.file;
  const fileId = file?.id && file.id !== 'inline' && file.id !== 'pending' ? file.id : props.item.id;
  return <MediaVideoInner key={`${props.item.id}:${fileId}`} {...props} />;
}

function MediaVideoInner({ item, width = MEDIA_W }: MediaVideoProps) {
  const theme = useTheme();
  const [uri, setUri] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState(false);
  const [duration, setDuration] = React.useState<number | null>(null);
  const [poster, setPoster] = React.useState<string | null>(null);

  const web = Platform.OS === 'web';

  const prepare = React.useCallback(async () => {
    if (!item.file?.id) return;
    if (uri) return;
    setLoading(true);
    setError(false);
    try {
      const opened = await openMessageFile(item);
      if (!opened) {
        setError(true);
        return;
      }
      if (!web) {
        // Нативный плеер не подключаем: сохраняем расшифрованный файл в кэш.
        await saveToDevice(opened.name, opened.mime, opened.bytes);
        return;
      }
      const blob = new Blob([opened.bytes as unknown as BlobPart], { type: opened.mime || 'video/mp4' });
      const url = URL.createObjectURL(blob);
      setUri(url);
      // Метаданные/первый кадр: скрытый <video> без отображения.
      try {
        const probe = document.createElement('video');
        probe.preload = 'metadata';
        probe.muted = true;
        probe.src = url;
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          };
          probe.onloadedmetadata = done;
          probe.onerror = done;
          setTimeout(done, 4000);
        });
        if (Number.isFinite(probe.duration) && probe.duration > 0) setDuration(probe.duration);
        await new Promise<void>((resolve) => {
          let settled = false;
          const done = () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          };
          probe.onseeked = done;
          probe.onloadeddata = () => {
            try {
              probe.currentTime = Math.min(0.2, Math.max(0, probe.duration / 10));
            } catch {
              done();
            }
          };
          setTimeout(done, 4000);
        });
        try {
          const canvas = document.createElement('canvas');
          canvas.width = probe.videoWidth || 320;
          canvas.height = probe.videoHeight || 180;
          const ctx = canvas.getContext('2d');
          if (ctx && canvas.width && canvas.height) {
            ctx.drawImage(probe, 0, 0, canvas.width, canvas.height);
            setPoster(canvas.toDataURL('image/jpeg', 0.7));
          }
        } catch {
          /* кадр не критичен */
        }
        probe.removeAttribute('src');
        probe.load();
      } catch {
        /* метаданные недоступны */
      }
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [item, uri, web]);

  React.useEffect(
    () => () => {
      if (uri && web) URL.revokeObjectURL(uri);
    },
    [uri, web],
  );

  if (uri && web) {
    return (
      <View style={{ width, borderRadius: 14, overflow: 'hidden', backgroundColor: '#000' }}>
        {React.createElement('video', {
          src: uri,
          controls: true,
          autoPlay: true,
          playsInline: true,
          poster: poster ?? undefined,
          style: { width, height: 190, display: 'block', backgroundColor: '#000' },
        })}
      </View>
    );
  }

  const shownPoster = poster;
  return (
    <Pressable
      onPress={() => void prepare()}
      accessibilityRole="button"
      accessibilityLabel="Воспроизвести видео"
      style={({ pressed }) => [
        styles.videoCard,
        { width, backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.9 : 1 },
      ]}
    >
      {shownPoster ? <Image source={{ uri: shownPoster }} style={StyleSheet.absoluteFillObject as never} contentFit="cover" /> : null}
      <View style={[StyleSheet.absoluteFillObject, shownPoster ? { backgroundColor: 'rgba(0,0,0,0.28)' } : null]} />
      <View style={styles.playCircle}>
        {loading ? <ActivityIndicator color="#fff" /> : <Ionicons name={error ? 'alert-circle' : 'play'} size={30} color="#fff" />}
      </View>
      <View style={styles.videoFooter}>
        <Ionicons name="videocam" size={13} color="rgba(255,255,255,0.9)" />
        <Text style={{ color: 'rgba(255,255,255,0.92)', fontSize: 12, fontWeight: '600' }}>
          {error ? 'Видео недоступно' : duration ? formatDuration(duration) : 'Видео'}
        </Text>
        {!web && !loading ? (
          <Text style={{ color: 'rgba(255,255,255,0.82)', fontSize: 11.5, marginLeft: 'auto' }}>Открыть</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** Детерминированная «волна» по id сообщения: у каждого голосового своя форма. */
function waveOf(id: string, n: number): number[] {
  let h = 2166136261;
  for (let i = 0; i < id.length; i += 1) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  const out: number[] = [];
  for (let i = 0; i < n; i += 1) {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    out.push(0.25 + ((h >>> 0) % 1000) / 1333);
  }
  return out;
}

/** Голосовое сообщение: прозрачное поверх стеклянного пузыря, волна с прогрессом и время. */
function MediaAudio({ item, width = MEDIA_W, transfer, replyGesture }: { item: ViewMessage; width?: number; transfer?: VoiceTransfer | null; replyGesture?: GestureType }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const speed = useVoiceSpeed();
  const speedActive = speed > 1;
  const busy = Boolean(transfer && !transfer.failed);
  // Пока звук передаётся, волна заливается по ходу передачи, а не по ходу воспроизведения.
  const pulse = React.useRef(new Animated.Value(0)).current;
  React.useEffect(() => {
    if (!busy || reduced) return undefined;
    const half = { duration: 800, easing: Easing.inOut(Easing.quad), useNativeDriver: false };
    const loop = Animated.loop(Animated.sequence([Animated.timing(pulse, { toValue: 1, ...half }), Animated.timing(pulse, { toValue: 0, ...half })]));
    loop.start();
    return () => loop.stop();
  }, [busy, reduced, pulse]);
  const mine = Boolean(item.mine);
  const voice = useVoiceState(item);
  const { playing, loading, broken, position } = voice;
  // Длительность сохраняется при отправке — показываем сразу, а не 0:00.
  const duration = voice.duration ?? item.file?.duration ?? null;
  // Реальные пики из payload, если отправитель их прислал; иначе старая детерминированная волна по id.
  const bars = React.useMemo(() => {
    const p = item.file?.peaks;
    if (Array.isArray(p) && p.length) {
      const n = 30;
      return Array.from({ length: n }, (_, i) => {
        const from = Math.floor((i * p.length) / n);
        const to = Math.max(from + 1, Math.floor(((i + 1) * p.length) / n));
        let s = 0;
        let c = 0;
        for (let j = from; j < to && j < p.length; j += 1) {
          s += Math.max(0, Math.min(1, p[j]!));
          c += 1;
        }
        return c ? s / c : 0.25;
      });
    }
    return waveOf(String(item.id), 30);
  }, [item.file?.peaks, item.id]);

  const progress = transfer ? Math.max(0, Math.min(1, transfer.progress)) : duration ? Math.min(1, position / duration) : 0;
  const played = theme.dark || mine ? (mine && !theme.dark ? theme.onAccent : '#FFFFFF') : theme.accent;
  const rest = theme.dark ? 'rgba(255,255,255,0.32)' : mine ? 'rgba(26,18,6,0.3)' : 'rgba(0,0,0,0.22)';
  const timeColor = theme.dark ? 'rgba(255,255,255,0.7)' : theme.textSecondary;
  const shown = playing || position > 0 ? position : duration;

  /* Перемотка по волне: тап — прыжок (Pressable ниже), горизонтальный драг — живой скруб.
     Пан на RNGH: failOffsetY уступает вертикальный свайп списку, activeOffsetX
     берёт только горизонтальное движение. Панseek блокирует внешний свайп-ответ
     пузыря (blocksExternalGesture): на волне горизонтальный скруб выигрывает,
     пузырь не уезжает влево. Сообщение пузырю целиком не тогглит: play/pause —
     только отдельная кнопка слева. */
  const seekItemRef = React.useRef(item);
  seekItemRef.current = item;
  const seekDurRef = React.useRef<number | null>(duration);
  seekDurRef.current = duration;
  const waveWidthRef = React.useRef(0);
  const lastSeekSecRef = React.useRef(0);
  const lastWaveXRef = React.useRef(0);
  const seekActiveRef = React.useRef(false);
  const seekToX = React.useCallback(
    (x: number, commit: boolean) => {
      lastWaveXRef.current = x;
      const w = waveWidthRef.current;
      const it = seekItemRef.current;
      if (!w || transfer) return;
      const dur = seekDurRef.current ?? it.file?.duration ?? null;
      if (!dur) {
        if (commit) toggleVoice(it);
        return;
      }
      const sec = Math.max(0, Math.min(1, x / w)) * dur;
      if (!commit && Math.abs(sec - lastSeekSecRef.current) < 0.25) return;
      lastSeekSecRef.current = sec;
      seekVoice(it, sec, { commit });
    },
    [transfer],
  );
  const startSeek = React.useCallback(
    (x: number) => {
      seekActiveRef.current = true;
      seekToX(x, false);
    },
    [seekToX],
  );
  const endSeek = React.useCallback(
    (x: number) => {
      seekActiveRef.current = false;
      seekToX(x, true);
    },
    [seekToX],
  );
  // Terminate прежнего респондера: активированный скруб коммитится в finalize,
  // а провалившийся по вертикали (активации не было) — нет, как раньше.
  const finalizeSeek = React.useCallback(() => {
    if (!seekActiveRef.current) return;
    seekActiveRef.current = false;
    seekToX(lastWaveXRef.current, true);
  }, [seekToX]);
  const seekGesture = React.useMemo(() => {
    const pan = Gesture.Pan()
      .enabled(!transfer)
      .activeOffsetX([-8, 8])
      .failOffsetY([-12, 12])
      .onStart((event) => {
        runOnJS(startSeek)(event.x);
      })
      .onUpdate((event) => {
        runOnJS(seekToX)(event.x, false);
      })
      .onEnd((event, success) => {
        if (success) runOnJS(endSeek)(event.x);
      })
      .onFinalize(() => {
        runOnJS(finalizeSeek)();
      });
    return replyGesture && !transfer ? pan.blocksExternalGesture(replyGesture) : pan;
  }, [transfer, replyGesture, seekToX, startSeek, endSeek, finalizeSeek]);
  // Позиция на паузе/перемотке сохраняется в плеере; здесь — добить при размонтировании карточки.
  React.useEffect(
    () => () => {
      saveVoicePositionFor(seekItemRef.current);
    },
    [],
  );

  /* Расшифровка голосового: squircle-кнопка справа в строке длительности/скорости,
     результат — раскрывающийся текст под карточкой. Видна только у готовых голосовых
     (не во время передачи по kMesh/сети); ошибки расшифровки не трогают воспроизведение. */
  const showTranscribe = !transfer && Boolean(item.file?.id);
  const transcriptKey = transcriptCacheKey(item);
  const [transcript, setTranscript] = React.useState<TranscribeResult | null>(() => getCachedTranscript(transcriptKey));
  const [transcribeBusy, setTranscribeBusy] = React.useState<TranscribeProgress['stage'] | null>(null);
  const [downloadPct, setDownloadPct] = React.useState<number | undefined>(undefined);
  const [transcribeError, setTranscribeError] = React.useState<string | null>(null);
  const [transcribeErrorRetry, setTranscribeErrorRetry] = React.useState(true);
  const [transcriptExpanded, setTranscriptExpanded] = React.useState(false);
  const [transcriptCopied, setTranscriptCopied] = React.useState(false);
  const [transcribeSupport, setTranscribeSupport] = React.useState<TranscriptionSupport | null>(null);
  const transcribeRunRef = React.useRef(false);
  // Экземпляр пузыря может переиспользоваться для другого сообщения: состояние расшифровки
  // прежнего голосового не должно «переехать» на новое.
  const currentTranscriptKeyRef = React.useRef(transcriptKey);
  currentTranscriptKeyRef.current = transcriptKey;
  const prevTranscriptKeyRef = React.useRef(transcriptKey);
  React.useEffect(() => {
    if (prevTranscriptKeyRef.current === transcriptKey) return;
    prevTranscriptKeyRef.current = transcriptKey;
    setTranscript(getCachedTranscript(transcriptKey));
    setTranscribeBusy(null);
    setTranscribeError(null);
    setTranscriptExpanded(false);
    setTranscriptCopied(false);
    transcribeRunRef.current = false;
  }, [transcriptKey]);

  /* Серверная расшифровка главнее локальной: пришла в конверте/realtime — показываем её,
     а заодно сеем в персистентный кэш (переживёт и офлайн, и перезапуск). */
  const serverTranscriptText = item.transcript?.text ?? '';
  const serverTranscriptLang = item.transcript?.lang ?? undefined;
  const shownTranscript: TranscribeResult | null = serverTranscriptText
    ? { text: serverTranscriptText, lang: serverTranscriptLang, truncated: false }
    : transcript;
  const shownLangLabel = transcriptLangLabel(shownTranscript?.lang);
  React.useEffect(() => {
    if (serverTranscriptText) {
      cacheServerTranscript(transcriptKey, serverTranscriptText, serverTranscriptLang);
    }
  }, [transcriptKey, serverTranscriptText, serverTranscriptLang]);

  /* Progressive reveal по чанкам web-Whisper (если движок отдал тайминги): при раскрытии
     текст нарастает фрагментами; без чанков/reduced motion — сразу целиком. */
  const chunkList = shownTranscript?.chunks;
  const [revealCount, setRevealCount] = React.useState(0);
  const shownTextKey = shownTranscript?.text ?? '';
  React.useEffect(() => {
    if (!transcriptExpanded) return undefined;
    if (!chunkList?.length || reduced) {
      setRevealCount(chunkList?.length ?? 0);
      return undefined;
    }
    setRevealCount(0);
    const total = chunkList.length;
    const timer = setInterval(() => {
      setRevealCount((c) => {
        if (c >= total) {
          clearInterval(timer);
          return c;
        }
        return c + 1;
      });
    }, 450);
    return () => clearInterval(timer);
  }, [transcriptExpanded, chunkList, reduced, shownTextKey, transcriptKey]);
  const visibleTranscriptText = !shownTranscript
    ? ''
    : chunkList?.length
      ? chunkList.slice(0, Math.max(revealCount, 0)).map((c) => c.text).join(' ')
      : shownTranscript.text;

  React.useEffect(() => {
    if (!showTranscribe) return undefined;
    let alive = true;
    void getTranscriptionSupport()
      .then((s) => {
        if (alive) setTranscribeSupport(s);
      })
      .catch(() => {
        if (alive) setTranscribeSupport({ available: false });
      });
    return () => {
      alive = false;
    };
  }, [showTranscribe, item.id]);

  const runTranscribe = React.useCallback(() => {
    if (transcribeRunRef.current) return;
    transcribeRunRef.current = true;
    setTranscribeError(null);
    setTranscriptCopied(false);
    setDownloadPct(undefined);
    setTranscribeBusy('decode');
    void (async () => {
      try {
        const result = await transcribeVoice(item, (p) => {
          setTranscribeBusy(p.stage);
          if (typeof p.pct === 'number') setDownloadPct(p.pct);
        });
        // Делимся с сервером (fire-and-forget): только онлайн, только серверные чаты
        // (e2e — transcript_e2e_local_only, клиент туда и не стучится), только если
        // серверного текста ещё не было. Ошибка глушится: локальный кэш уже сохранён.
        if (useStore.getState().transportOnline && item.scheme !== 'e2e' && !item.transcript?.text) {
          const activeChatId = useStore.getState().activeChat?.id;
          if (activeChatId) {
            void api.api
              .postMessageTranscript(activeChatId, item.id, {
                text: result.text.slice(0, 20_000),
                ...(result.lang ? { lang: result.lang } : {}),
              })
              .catch(() => undefined);
          }
        }
        // Пока расшифровывалось, канва пузыря успела переиспользоваться — результат уже в кэше по ключу.
        if (currentTranscriptKeyRef.current !== transcriptKey) return;
        setTranscript(result);
        setTranscriptExpanded(true);
      } catch (e) {
        if (currentTranscriptKeyRef.current !== transcriptKey) return;
        setTranscribeErrorRetry(!(e instanceof TranscribeError && e.code === 'unavailable'));
        setTranscribeError(e instanceof TranscribeError ? e.message : 'Расшифровка не удалась. Попробуйте ещё раз.');
      } finally {
        transcribeRunRef.current = false;
        setTranscribeBusy(null);
      }
    })();
  }, [item]);

  const copyTranscript = React.useCallback(() => {
    const text = shownTranscript?.text;
    if (!text) return;
    void copyText(text).then((ok) => {
      if (!ok) return;
      setTranscriptCopied(true);
      setTimeout(() => setTranscriptCopied(false), 1600);
    });
  }, [shownTranscript]);

  const transcribeUnsupported = Boolean(transcribeSupport && !transcribeSupport.available);
  const onTranscribeButton = React.useCallback(() => {
    if (transcribeBusy) return;
    if (shownTranscript) {
      setTranscriptExpanded((v) => !v);
      return;
    }
    if (transcribeError && !transcribeErrorRetry) return;
    runTranscribe();
  }, [transcribeBusy, shownTranscript, transcribeError, transcribeErrorRetry, runTranscribe]);

  const transcribeBusyLabel =
    transcribeBusy === 'download'
      ? typeof downloadPct === 'number'
        ? `Загрузка модели… ${Math.round(downloadPct * 100)}%`
        : 'Загрузка модели…'
      : transcribeBusy === 'decode'
        ? 'Читаем аудио…'
        : 'Расшифровываем…';

  return (
    <View style={{ width: Math.min(width, 280) }}>
    <View style={[styles.audioCard, { width: '100%' }]}>
      <Pressable
        onPress={() => {
          if (transfer?.failed) transfer.onRetry?.();
          else if (!transfer) toggleVoice(item);
        }}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={transfer?.failed ? 'Повторить передачу голосового сообщения' : busy ? `Голосовое сообщение передаётся, ${Math.round(progress * 100)}%` : loading ? 'Остановить загрузку голосового сообщения' : broken ? 'Повторить воспроизведение голосового сообщения' : playing ? 'Пауза голосового сообщения' : 'Воспроизвести голосовое сообщение'}
        style={({ pressed }) => [styles.audioPlay, { backgroundColor: theme.accent, opacity: pressed ? 0.85 : 1 }]}
      >
        {transfer?.failed || broken ? (
          <Ionicons name="refresh" size={20} color={theme.onAccent} />
        ) : busy ? (
          <Text style={{ color: theme.onAccent, fontSize: 12, fontWeight: '800', fontVariant: ['tabular-nums'] as never }}>{Math.round(progress * 100)}%</Text>
        ) : loading ? (
          <ActivityIndicator size="small" color={theme.onAccent} />
        ) : (
          <Ionicons name={playing ? 'pause' : 'play'} size={20} color={theme.onAccent} style={playing ? undefined : { marginLeft: 2 }} />
        )}
      </Pressable>
      <View style={{ flex: 1, gap: 4 }}>
        <GestureDetector gesture={seekGesture}>
        <Pressable
          onPress={(e) => seekToX(e.nativeEvent.locationX, true)}
          onLayout={(e) => {
            waveWidthRef.current = e.nativeEvent.layout.width;
          }}
          disabled={Boolean(transfer)}
          accessibilityRole="button"
          accessibilityLabel="Перемотка голосового сообщения"
          accessibilityHint="Проведите по волне, чтобы перемотать голосовое"
        >
        <Animated.View
          style={[
            styles.waveRow,
            busy && !reduced ? { opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.7, 1] }) } : null,
          ]}
        >
          {bars.map((v, i) => (
            <View
              key={i}
              style={{
                flex: 1,
                maxWidth: 3,
                borderRadius: 2,
                height: Math.round(4 + v * 20),
                backgroundColor: transfer?.failed ? rest : (i + 0.5) / bars.length <= progress ? played : rest,
              }}
            />
          ))}
        </Animated.View>
        </Pressable>
        </GestureDetector>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ color: timeColor, fontSize: 11.5, flexShrink: 1, fontVariant: ['tabular-nums'] as never }}>
            {transfer
              ? `${formatDuration(shown ?? 0) || '0:00'}${transfer.failed ? ' · не передано, нажмите для повтора' : ` · ${transfer.caption}`}`
              : duration
                ? position > 0 || playing
                  ? `${formatDuration(position)} / ${formatDuration(duration)}`
                  : formatDuration(duration)
                : formatDuration(shown ?? 0) || '0:00'}
            {broken && !transfer ? ' · не удалось воспроизвести, значок слева — повтор' : ''}
            {item.file?.truncated ? ' · первые 60 с, остальное при интернете' : ''}
          </Text>
          {mine && item.played && !transfer ? (
            <Ionicons name="checkmark-done" size={14} color={theme.accent} accessibilityLabel="Прослушано" />
          ) : null}
          {!transfer ? (
            <Pressable
              onPress={() => cycleVoiceSpeed()}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`Скорость голосового ${speed}×, нажмите чтобы изменить`}
              style={({ pressed }) => [
                styles.speedBtn,
                {
                  backgroundColor: speedActive ? theme.accentSoft : theme.surfacePressed,
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Text
                style={{
                  color: speedActive ? theme.accent : timeColor,
                  fontSize: 11,
                  fontWeight: '700',
                  fontVariant: ['tabular-nums'] as never,
                }}
              >
                {speed}×
              </Text>
            </Pressable>
          ) : null}
          {showTranscribe ? (
            <Pressable
              onPress={onTranscribeButton}
              disabled={Boolean(transcribeBusy) || transcribeUnsupported}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={
                shownTranscript
                  ? transcriptExpanded
                    ? 'Скрыть расшифровку'
                    : 'Показать расшифровку'
                  : transcribeError
                    ? 'Повторить расшифровку голосового сообщения'
                    : 'Расшифровать голосовое сообщение'
              }
              accessibilityHint={
                transcribeUnsupported
                  ? (transcribeSupport?.reason ?? TRANSCRIBE_UNAVAILABLE_MSG)
                  : shownTranscript
                    ? undefined
                    : 'Первая расшифровка загрузит языковую модель (~76 МБ), дальше она берётся из кэша браузера'
              }
              accessibilityState={{
                disabled: Boolean(transcribeBusy) || transcribeUnsupported,
                busy: Boolean(transcribeBusy),
                ...(shownTranscript ? { expanded: transcriptExpanded } : {}),
              }}
              style={({ pressed }) => [
                styles.transcriptIconBtn,
                {
                  backgroundColor:
                    transcribeError && !shownTranscript ? theme.dangerSoft : shownTranscript || transcriptExpanded ? theme.accentSoft : theme.surfacePressed,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              {transcribeBusy ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <Ionicons
                  name="language-outline"
                  size={18}
                  color={transcribeError && !shownTranscript ? theme.danger : shownTranscript ? theme.accent : timeColor}
                />
              )}
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
    {showTranscribe ? (
      <View style={styles.transcriptWrap}>
        {transcribeBusy ? (
          <Text style={[styles.transcriptBtnText, { color: timeColor }]}>{transcribeBusyLabel}</Text>
        ) : shownTranscript ? (
          <>
            <Pressable
              onPress={() => setTranscriptExpanded((v) => !v)}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={transcriptExpanded ? 'Скрыть расшифровку' : 'Показать расшифровку'}
              accessibilityState={{ expanded: transcriptExpanded }}
              style={({ pressed }) => [styles.transcriptRow, { opacity: pressed ? 0.7 : 1 }]}
            >
              <Ionicons name={transcriptExpanded ? 'chevron-down' : 'chevron-forward'} size={13} color={played} />
              <Text style={[styles.transcriptBtnText, { color: timeColor }]}>
                Расшифровка{shownLangLabel ? ` · ${shownLangLabel}` : ''}{shownTranscript.truncated ? ' · первые 10 минут' : ''}
              </Text>
            </Pressable>
            {transcriptExpanded ? (
              <View style={{ gap: 4 }}>
                <Text selectable style={[styles.transcriptText, { color: timeColor }]}>
                  {visibleTranscriptText}
                </Text>
                <Pressable
                  onPress={copyTranscript}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="Копировать расшифровку"
                  style={({ pressed }) => [styles.transcriptRow, { opacity: pressed ? 0.7 : 1 }]}
                >
                  <Ionicons name={transcriptCopied ? 'checkmark' : 'copy-outline'} size={13} color={played} />
                  <Text style={[styles.transcriptBtnText, { color: timeColor }]}>{transcriptCopied ? 'Скопировано' : 'Копировать'}</Text>
                </Pressable>
              </View>
            ) : null}
          </>
        ) : transcribeError ? (
          <View style={{ gap: 3 }}>
            <Text style={[styles.transcriptText, { color: theme.danger }]}>{transcribeError}</Text>
            {transcribeErrorRetry ? (
              <Pressable
                onPress={runTranscribe}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Повторить расшифровку"
                style={({ pressed }) => [styles.transcriptRow, { opacity: pressed ? 0.7 : 1 }]}
              >
                <Ionicons name="refresh" size={13} color={played} />
                <Text style={[styles.transcriptBtnText, { color: timeColor }]}>Повторить</Text>
              </Pressable>
            ) : null}
          </View>
        ) : transcribeUnsupported ? (
          <Text style={[styles.transcriptText, { color: timeColor }]}>{transcribeSupport?.reason ?? TRANSCRIBE_UNAVAILABLE_MSG}</Text>
        ) : null}
      </View>
    ) : null}
    </View>
  );
}

/** Голосовое, которое ещё докачивается по kMesh: скелетон волны с заливкой по числу полученных частей. */
function MediaVoiceIncoming({ item, width = MEDIA_W, replyGesture }: { item: ViewMessage; width?: number; replyGesture?: GestureType }) {
  const ref = item.longRef;
  const got = useLongProgress(ref?.id);
  const share = got && got.total > 0 ? got.have / got.total : 0;
  const transfer: VoiceTransfer = {
    progress: Math.max(0.04, share),
    caption: got && got.total > 0 ? `загрузка по kMesh · ${got.have}/${got.total}` : 'загрузка по kMesh',
    failed: got?.failed,
    onRetry: ref ? () => retryLong(ref) : undefined,
  };
  return <MediaAudio item={{ ...item, file: { id: 'pending', key: '', name: 'voice-kmesh.c2', mime: 'audio/codec2', size: 0 } }} width={width} transfer={transfer} replyGesture={replyGesture} />;
}

/** Компактная карточка документа: имя и размер остаются, как в Telegram. */
function MediaDocument({ item, width = MEDIA_W }: { item: ViewMessage; width?: number }) {
  const theme = useTheme();
  const name = item.file?.name ?? 'Файл';
  const mime = (item.file?.mime ?? '').toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const icon: keyof typeof Ionicons.glyphMap = mime.includes('pdf') || ext === 'pdf'
    ? 'document-text'
    : mime.startsWith('audio/')
      ? 'musical-notes'
      : mime.includes('zip') || ext === 'zip' || ext === 'rar' || ext === '7z'
        ? 'archive'
        : mime.includes('sheet') || ext === 'xls' || ext === 'xlsx' || ext === 'csv'
          ? 'grid'
          : 'document';
  const [busy, setBusy] = React.useState(false);

  return (
    <Pressable
      onPress={() => {
        void (async () => {
          if (busy || !item.file?.id) return;
          setBusy(true);
          try {
            const opened = await openMessageFile(item);
            if (opened) await saveToDevice(opened.name, opened.mime, opened.bytes);
          } finally {
            setBusy(false);
          }
        })();
      }}
      accessibilityRole="button"
      accessibilityLabel={`Скачать файл ${name}`}
      style={({ pressed }) => [
        styles.docCard,
        { width, backgroundColor: theme.surface, borderColor: theme.line, opacity: pressed ? 0.9 : 1 },
      ]}
    >
      <View style={[styles.docIcon, { backgroundColor: theme.accentSoft }]}>
        <Ionicons name={icon} size={20} color={theme.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }} numberOfLines={1}>
          {name}
        </Text>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>
          {formatSize(item.file?.size) || ext.toUpperCase() || 'Файл'}
        </Text>
      </View>
      <View style={[styles.docDownload, { backgroundColor: theme.surfacePressed }]}>
        {busy ? <ActivityIndicator size="small" color={theme.accent} /> : <Ionicons name="download-outline" size={17} color={theme.accent} />}
      </View>
    </Pressable>
  );
}

/**
 * Медиа-содержимое пузыря: фото, видео, голосовое или документ.
 * Имена файлов у фото/видео не показываются — только у документов.
 */
export function MediaMessage({
  item,
  previewUri,
  uploading,
  progressPct,
  stageLabel,
  transfer,
  replyGesture,
}: {
  item: ViewMessage;
  previewUri?: string;
  /** Передача голосового по kMesh/сети (заливка волны). */
  transfer?: VoiceTransfer | null;
  uploading?: boolean;
  progressPct?: number;
  stageLabel?: string | null;
  /** Внешний свайп-ответ пузыря: скруб голосового блокирует его на волне (см. MediaAudio). */
  replyGesture?: GestureType;
}) {
  const theme = useTheme();
  const { width: screenW } = useWindowDimensions();
  // Крупное фото, но не шире доступной колонки на маленьких экранах.
  const mediaW = Math.min(MEDIA_W, Math.max(190, screenW - 118));
  const [viewerUri, setViewerUri] = React.useState<string | null>(null);
  const mime = (item.file?.mime ?? '').toLowerCase();

  React.useEffect(() => {
    setViewerUri(null);
  }, [item.id]);

  // GIF, заблокированный администрацией (в том числе позже, уже после получения/пересылки): значок вместо файла.
  const gifBlocked = useGifBlocked(
    item.file as { id?: string; key?: string } | undefined,
    !previewUri && isGifFile(item.file),
  );

  if (gifBlocked) {
    return (
      <View style={{ width: mediaW, alignItems: 'center', justifyContent: 'center', paddingVertical: 6 }}>
        <BlockedMark size={140} />
      </View>
    );
  }

  if (!item.file && item.longRef) {
    return <MediaVoiceIncoming item={item} width={mediaW} replyGesture={replyGesture} />;
  }

  if (!item.file && !previewUri) {
    return (
      <View style={[styles.mediaFrame, { width: mediaW, height: 90, backgroundColor: theme.surface }]}>
        <Ionicons name="cloud-offline-outline" size={22} color={theme.textDisabled} />
        <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Вложение недоступно</Text>
      </View>
    );
  }

  if (isImageMessage(item) || mime.startsWith('image/')) {
    return (
      <>
        <MediaImage
          item={item}
          previewUri={previewUri}
          uploading={uploading}
          progressPct={progressPct}
          stageLabel={stageLabel}
          onPress={(uri) => {
            // GIF/анимированный WebP открываем так же, как стикер: по центру, с добавлением в коллекцию.
            if (isGifFile(item.file)) {
              const f = item.file as { id?: string; key?: string } | undefined;
              openPreview({ kind: 'gif', uri, mime, sender: item.senderUsername, objectId: f?.id, key: f?.key });
            } else setViewerUri(uri);
          }}
          width={mediaW}
        />
        <MediaLightbox
          items={viewerUri ? [{ id: item.id, uri: viewerUri, name: item.file?.name }] : []}
          index={viewerUri ? 0 : null}
          onClose={() => setViewerUri(null)}
        />
      </>
    );
  }

  if (mime.startsWith('video/')) {
    return <MediaVideo item={item} width={mediaW} />;
  }

  if (mime.startsWith('audio/') && (item.file?.name ?? '').toLowerCase().startsWith('voice-')) {
    return <MediaAudio item={item} width={mediaW} transfer={transfer} replyGesture={replyGesture} />;
  }

  return <MediaDocument item={item} width={mediaW} />;
}

/** Лёгкая анимация появления медиа внутри пузыря. */
export function MediaAppear({ children, mine }: { children: React.ReactNode; mine: boolean }) {
  const reduced = useReducedMotion();
  return (
    <MotiView
      from={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.97, translateY: mine ? 6 : 2 }}
      animate={{ opacity: 1, scale: 1, translateY: 0 }}
      transition={reduced ? { type: 'timing', duration: 0 } : { type: 'spring', damping: 22, stiffness: 280 }}
    >
      {children}
    </MotiView>
  );
}

const styles = StyleSheet.create({
  mediaFrame: { borderRadius: 14, alignItems: 'center', justifyContent: 'center', gap: 6, overflow: 'hidden' },
  mediaOverlay: { alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(5,9,15,0.42)', gap: 2 },
  overlayPct: { color: '#fff', fontSize: 18, fontWeight: '800' },
  overlayStage: { color: 'rgba(255,255,255,0.86)', fontSize: 11.5, fontWeight: '600' },
  videoCard: { height: 190, borderRadius: 14, borderWidth: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  playCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoFooter: {
    position: 'absolute',
    left: 8,
    right: 8,
    bottom: 7,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  audioCard: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4, paddingHorizontal: 2 },
  audioPlay: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  waveRow: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 26 },
  speedBtn: { marginLeft: 'auto', minWidth: 36, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  transcriptIconBtn: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  transcriptWrap: { marginTop: 3, paddingHorizontal: 2, gap: 3 },
  transcriptRow: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start' },
  transcriptBtnText: { fontSize: 12, fontWeight: '600' },
  transcriptText: { fontSize: 12.5, lineHeight: 17 },
  docCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 9, borderRadius: 14, borderWidth: 1 },
  docIcon: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  docDownload: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  lightboxRoot: { flex: 1, backgroundColor: 'rgba(0,0,0,0.96)' },
  lightboxTop: {
    position: 'absolute',
    top: 44,
    left: 16,
    right: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  lightboxClose: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
});
