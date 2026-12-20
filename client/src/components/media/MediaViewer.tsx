/**
 * Полноэкранный просмотр фото/видео чата в духе Telegram.
 *
 * Один просмотрщик на все контексты:
 *  - поверх чата (MediaViewerHost): горизонтальная лента ВСЕХ медиа-сообщений
 *    (альбомы разложены по файлам), соседние фото прогреваются через общий LRU
 *    mediaCache, видео грузится только для текущей страницы;
 *  - локальный fallback (MediaLightbox в MediaMessage, SharedMedia): готовые
 *    URI без сообщений.
 *
 * Жесты: пинч-зум, двойной тап (зум/сброс), пан при зуме, свайп вниз с
 * «следованием» картинки за пальцем, тап — хром. Пейджинг — FlatList,
 * пока страница не увеличена. Видео: expo-av Video (native) / <video> (web),
 * контролы в хроме, автопауза при уходе на соседнюю страницу и автоплей
 * текущей (кроме экономии трафика), автозакрытие контролов через 3 с.
 * Web: стрелки/пробел/M/Escape. Reduced motion уважается.
 */
import React from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type ListRenderItemInfo,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useLayoutInsets } from '../../theme/useLayoutInsets';
import { motion } from '../../theme/motion';
import { useReducedMotion } from '../useReducedMotion';
import { Avatar } from '../Avatar';
import { LottieLoader } from '../lottie/LottieLoader';
import type { ViewMessage } from '../../data/messaging';
import { getCachedMediaUri, loadMediaUri, releaseMediaCacheOutside, dataUriToBytes, loadMediaFile, mediaFileName } from '../chat/mediaCache';
import { useDataSaverActive } from '../../data/dataSaver';
import { preloadUris } from '../../utils/imagePreload';
import { stopVoice } from '../chat/voicePlayback';
import { saveToDevice } from '../../data/files';
import type { AvatarInfo } from '../../data/api';
import { MediaVideoPane } from './MediaVideoPane';
import { prepareVideoSource } from './videoSource';
import type { MediaVideoController, MediaVideoStatus } from './videoTypes';
import { formatLabel, loadConvertedImage, needsFormatConversion } from './mediaFormats';
import { clampZoom, clampZoomTranslation, rubberBandZoom, zoomAroundPoint, ZOOM_MAX } from './zoomMath';
import { registerMediaViewerHost, mediaViewerItemId, type MediaViewerOpen, type MediaViewerRect } from './mediaViewerBus';

/* --------------------------------------------------------------- типы/хелперы */

export interface MediaViewerItem {
  id: string;
  kind: 'image' | 'video';
  /** Готовый URI (альбом/вложения): просмотр не ждёт загрузки. */
  uri?: string | null;
  /** Сообщение и файл: нужны для догрузки из кэша/сети и подписи. */
  message?: ViewMessage;
  file?: NonNullable<ViewMessage['file']>;
  senderName?: string;
  avatar?: AvatarInfo | null;
  caption?: string;
  createdAt?: string;
  blur?: string;
}

export interface MediaViewerProps {
  items: MediaViewerItem[];
  /** null — просмотр закрыт. */
  index: number | null;
  onClose: () => void;
  chatTitle?: string;
  /** Кадр пузыря-источника: из него раскрываемся и в него возвращаемся. */
  originRect?: MediaViewerRect | null;
}

const MAX_ZOOM = ZOOM_MAX;
const DOUBLE_TAP_ZOOM = 2.5;

/* --------------------------------------------------------------- лента миниатюр */

/** Размер плитки ленты и шаг (плитка + зазор). */
const FILM_SIZE = 44;
const FILM_GAP = 6;
const FILM_STEP = FILM_SIZE + FILM_GAP;
const FILM_PAD = 8;
/** Сколько соседей вокруг текущей страницы лента реально догружает (экономия памяти). */
const FILM_LOAD_RADIUS = 1;

function clock(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

function viewerDate(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

function sizeLabel(bytes?: number): string {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

function isVideoMime(mime?: string): boolean {
  return (mime ?? '').toLowerCase().startsWith('video/');
}

function isImageMime(mime?: string): boolean {
  return (mime ?? '').toLowerCase().startsWith('image/');
}

/** id элемента просмотра для сообщения/пузыря: мультифайловое сообщение → `id#index`. */
export function viewerItemIdForMessage(m: ViewMessage): string {
  const files = m.files;
  if (files && files.length > 1 && m.file) {
    const idx = files.findIndex((f) => f === m.file || (f.id === m.file?.id && f.key === m.file?.key));
    if (idx >= 0) return mediaViewerItemId(m.id, idx);
  }
  return m.id;
}

function initialUriFor(item: MediaViewerItem): string | null {
  if (item.uri) return item.uri;
  if (item.message) return item.message.localPreview ?? getCachedMediaUri(item.message);
  return null;
}

/* --------------------------------------------------------------- анимации */

/** Тонкая полоска загрузки: процент, если известен, иначе бегущая «неопределённая». */
function LoadingBar({ progress, color, track, reduced }: { progress: number | null; color: string; track: string; reduced: boolean }) {
  const shift = useSharedValue(0);
  React.useEffect(() => {
    if (progress != null || reduced) return undefined;
    shift.value = 0;
    shift.value = withRepeat(withTiming(1, { duration: 1200 }), -1, false);
    return () => cancelAnimation(shift);
  }, [progress, reduced, shift]);
  const fill = useAnimatedStyle(() => {
    if (progress != null) return { width: `${Math.max(2, Math.min(100, progress * 100))}%`, left: 0 };
    const w = 34;
    return { width: `${w}%`, left: `${shift.value * (100 - w)}%` };
  });
  return (
    <View style={{ height: 3, borderRadius: 2, overflow: 'hidden', backgroundColor: track, width: 128 }}>
      <Animated.View style={[{ height: 3, borderRadius: 2, backgroundColor: color }, fill]} />
    </View>
  );
}

function LoadingOverlay({
  blur,
  progress,
  label,
  reduced,
}: {
  blur?: string;
  progress: number | null;
  label: string;
  reduced: boolean;
}) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center]}>
      {blur ? (
        <Image
          source={null}
          placeholder={{ blurhash: blur, width: 32, height: 32 }}
          placeholderContentFit="cover"
          style={StyleSheet.absoluteFill as never}
        />
      ) : null}
      <View style={styles.loadBadge}>
        <LottieLoader size={56} color="#fff" mutedColor="rgba(255,255,255,0.55)" />
        <Text style={styles.loadLabel}>{label}</Text>
        <LoadingBar progress={progress} color="#fff" track="rgba(255,255,255,0.24)" reduced={reduced} />
      </View>
    </View>
  );
}

function ErrorOverlay({ text, onRetry, theme }: { text: string; onRetry: () => void; theme: ReturnType<typeof useTheme> }) {
  return (
    <View style={[StyleSheet.absoluteFill, styles.center]}>
      <Ionicons name="alert-circle-outline" size={34} color={theme.warning} />
      <Text style={[styles.errText, { color: '#fff' }]}>{text}</Text>
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel="Повторить загрузку"
        style={({ pressed }) => [styles.retryBtn, { backgroundColor: theme.accent, opacity: pressed ? 0.8 : 1 }]}
      >
        <Ionicons name="refresh" size={16} color={theme.onAccent} />
        <Text style={{ color: theme.onAccent, fontSize: 13.5, fontWeight: '700' }}>Повторить</Text>
      </Pressable>
    </View>
  );
}

/* --------------------------------------------------------------- видео-контролы */

function useVideoStatus(controller: MediaVideoController | null): MediaVideoStatus | null {
  const subscribe = React.useCallback(
    (cb: () => void) => (controller ? controller.subscribe(cb) : () => undefined),
    [controller],
  );
  const snapshot = React.useCallback(() => (controller ? controller.getStatus() : null), [controller]);
  return React.useSyncExternalStore(subscribe, snapshot, snapshot);
}

function SeekBar({
  position,
  duration,
  onSeek,
  color,
  track,
}: {
  position: number;
  duration: number;
  onSeek: (sec: number) => void;
  color: string;
  track: string;
}) {
  const widthRef = React.useRef(0);
  const [drag, setDrag] = React.useState<number | null>(null);
  const durationRef = React.useRef(duration);
  durationRef.current = duration;
  const onSeekRef = React.useRef(onSeek);
  onSeekRef.current = onSeek;
  const apply = React.useCallback((x: number, commit: boolean) => {
    const w = widthRef.current;
    if (!w) return;
    const frac = Math.max(0, Math.min(1, x / w));
    setDrag(frac * w);
    if (commit) {
      onSeekRef.current(frac * durationRef.current);
      setDrag(null);
    }
  }, []);
  const pan = React.useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-4, 4])
        .failOffsetY([-10, 10])
        .onBegin((e) => runOnJS(apply)(e.x, false))
        .onUpdate((e) => runOnJS(apply)(e.x, false))
        .onEnd((e) => runOnJS(apply)(e.x, true)),
    [apply],
  );
  const ratio = drag != null && widthRef.current ? drag / widthRef.current : duration > 0 ? position / duration : 0;
  const pct = Math.max(0, Math.min(1, ratio)) * 100;
  return (
    <GestureDetector gesture={pan}>
      <View
        style={styles.seekTouch}
        onLayout={(e) => {
          widthRef.current = e.nativeEvent.layout.width;
        }}
        accessibilityRole="adjustable"
        accessibilityLabel="Перемотка видео"
      >
        <Pressable onPress={(e) => apply(e.nativeEvent.locationX, true)} style={[StyleSheet.absoluteFill, { justifyContent: 'center' }]}>
          <View style={[styles.seekTrack, { backgroundColor: track }]}>
            <View style={[styles.seekFill, { width: `${pct}%`, backgroundColor: color }]} />
          </View>
          <View style={[styles.seekDot, { left: `${pct}%`, backgroundColor: color }]} />
        </Pressable>
      </View>
    </GestureDetector>
  );
}

function VideoControls({
  controller,
  theme,
  onMuted,
  onInteract,
}: {
  controller: MediaVideoController | null;
  theme: ReturnType<typeof useTheme>;
  onMuted: (muted: boolean) => void;
  onInteract: () => void;
}) {
  const status = useVideoStatus(controller);
  if (!controller || !status) return null;
  return (
    <View style={styles.controlsRow} onTouchStart={onInteract}>
      <Pressable
        onPress={() => {
          onInteract();
          controller.toggle();
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={status.playing ? 'Пауза' : 'Воспроизвести'}
        style={({ pressed }) => [styles.ctrlBtn, { backgroundColor: theme.surfacePressed, opacity: pressed ? 0.7 : 1 }]}
      >
        <Ionicons name={status.playing ? 'pause' : 'play'} size={22} color={theme.textPrimary} />
      </Pressable>
      <Text style={[styles.timeText, { color: theme.textSecondary }]}>{clock(status.position)}</Text>
      <SeekBar
        position={status.position}
        duration={status.duration}
        onSeek={(sec) => {
          onInteract();
          controller.seek(sec);
        }}
        color={theme.accent}
        track={theme.line}
      />
      <Text style={[styles.timeText, { color: theme.textSecondary }]}>{clock(status.duration)}</Text>
      <Pressable
        onPress={() => {
          onInteract();
          const next = !status.muted;
          controller.setMuted(next);
          onMuted(next);
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={status.muted ? 'Включить звук' : 'Выключить звук'}
        style={({ pressed }) => [styles.ctrlBtn, { backgroundColor: theme.surfacePressed, opacity: pressed ? 0.7 : 1 }]}
      >
        <Ionicons name={status.muted ? 'volume-mute' : 'volume-high'} size={20} color={theme.textPrimary} />
      </Pressable>
    </View>
  );
}

/* --------------------------------------------------------------- страница фото */

function useDismissGesture({
  enabled,
  height,
  dismissY,
  dismissProgress,
  onDismiss,
  reduced,
}: {
  enabled: boolean;
  height: number;
  dismissY: SharedValue<number>;
  dismissProgress: SharedValue<number>;
  onDismiss: () => void;
  reduced: boolean;
}) {
  const dismissRef = React.useRef(onDismiss);
  dismissRef.current = onDismiss;
  return React.useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .maxPointers(1)
        .activeOffsetY([-12, 12])
        .failOffsetX([-16, 16])
        .onUpdate((e) => {
          const dy = Math.max(0, e.translationY);
          dismissY.value = dy;
          dismissProgress.value = Math.min(1, dy / Math.max(140, height * 0.45));
        })
        .onEnd((e, success) => {
          const back = () => {
            const cfg = reduced ? { duration: 0 } : { damping: 22, stiffness: 240 };
            dismissY.value = withSpring(0, cfg);
            dismissProgress.value = withSpring(0, cfg);
          };
          if (!success) {
            back();
            return;
          }
          // Дальше решает просмотрщик: вернуть кадр в миниатюру или погасить.
          if (e.translationY > 110 || e.velocityY > 900) runOnJS(dismissRef.current)();
          else back();
        }),
    [enabled, height, dismissY, dismissProgress, reduced],
  );
}

function PhotoPage({
  item,
  index,
  active,
  width,
  height,
  saver,
  reduced,
  dismissY,
  dismissProgress,
  onClose,
  onTap,
  onZoom,
}: {
  item: MediaViewerItem;
  index: number;
  active: boolean;
  width: number;
  height: number;
  saver: boolean;
  reduced: boolean;
  dismissY: SharedValue<number>;
  dismissProgress: SharedValue<number>;
  onClose: () => void;
  onTap: () => void;
  onZoom: (index: number, zoomed: boolean) => void;
}) {
  const theme = useTheme();
  const [uri, setUri] = React.useState<string | null>(() => initialUriFor(item));
  const [loading, setLoading] = React.useState(false);
  const [progress, setProgress] = React.useState<number | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [retry, setRetry] = React.useState(0);
  const [zoomed, setZoomed] = React.useState(false);
  // Какой URI уже отрисовался: без этого «тихий» отказ декодера экзотического
  // формата не отличить от медленной загрузки.
  const [loadedUri, setLoadedUri] = React.useState<string | null>(null);
  const loaded = loadedUri === uri && uri != null;
  // Серверная конвертация HEIC/TIFF: пробуем один раз на страницу.
  const [converting, setConverting] = React.useState(false);
  const [convertFailed, setConvertFailed] = React.useState(false);
  const convertTried = React.useRef(false);

  const mime = (item.file?.mime ?? item.message?.file?.mime ?? '').toLowerCase();
  const exoticMime = needsFormatConversion(mime);
  const canConvert = Boolean(
    item.message?.file?.id &&
      item.message.file.key &&
      item.message.file.id !== 'inline' &&
      item.message.file.id !== 'pending',
  );

  // Смена страницы: лёгкий fade/scale при активации. Первый показ не анимируем
  // (его рисует open-анимация просмотрщика), неактивные страницы не трогаем вовсе.
  const pageProgress = useSharedValue(1);
  const pageWasActive = React.useRef(active);
  React.useEffect(() => {
    const becameActive = active && !pageWasActive.current;
    pageWasActive.current = active;
    if (!becameActive) return;
    if (reduced) {
      pageProgress.value = 1;
      return;
    }
    pageProgress.value = 0;
    pageProgress.value = withTiming(1, { duration: motion.base.duration });
  }, [active, pageProgress, reduced]);
  const pageStyle = useAnimatedStyle(() => ({
    opacity: 0.72 + 0.28 * pageProgress.value,
    transform: [{ scale: 0.985 + 0.015 * pageProgress.value }],
  }));

  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const startScale = useSharedValue(1);
  const startTx = useSharedValue(0);
  const startTy = useSharedValue(0);
  const focalX = useSharedValue(0);
  const focalY = useSharedValue(0);
  // Инерция после отпускания пинча: якорь фокуса и флаг, что масштаб меняет
  // уже анимация (реакция ниже подправляет перевод, удерживая точку на месте).
  const inertiaActive = useSharedValue(false);
  const inertiaFocalX = useSharedValue(0);
  const inertiaFocalY = useSharedValue(0);

  // Догрузка картинки: соседей греем (окно FlatList), активную грузим всегда;
  // в экономии трафика соседей не трогаем. Зависимости стабильные (id файла),
  // сам item читаем через ref: хост пересобирает элементы на каждый рендер чата.
  const uriRef = React.useRef(uri);
  uriRef.current = uri;
  const itemRef = React.useRef(item);
  itemRef.current = item;
  React.useEffect(() => {
    if (uriRef.current) return undefined;
    if (!active && saver) return undefined;
    let cancelled = false;
    const message = itemRef.current.message;
    const cached = message ? getCachedMediaUri(message) : null;
    if (cached) {
      setUri(cached);
      return undefined;
    }
    if (!message) return undefined;
    setLoading(true);
    setFailed(false);
    setProgress(null);
    void loadMediaUri(message, {
      onProgress: (p) => {
        if (!cancelled) setProgress(p);
      },
    })
      .then((next) => {
        if (cancelled) return;
        if (next) {
          setUri(next);
          preloadUris([next]);
        } else setFailed(true);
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
  }, [item.id, item.file?.id, item.file?.key, active, saver, retry]);

  const reportZoom = React.useCallback(
    (next: boolean) => {
      setZoomed(next);
      onZoom(index, next);
    },
    [index, onZoom],
  );

  // HEIC/TIFF и прочее, чего нет у платформы: Hub перекодирует объект в JPEG.
  // Ключ файла уходит только с этим запросом (см. mediaFormats).
  const tryConvert = React.useCallback(() => {
    if (convertTried.current || !canConvert) return;
    convertTried.current = true;
    const message = itemRef.current.message;
    if (!message) return;
    setConverting(true);
    void loadConvertedImage(message)
      .then((next) => {
        if (next) {
          setUri(next);
          setLoadedUri(next);
          setFailed(false);
        } else {
          setConvertFailed(true);
        }
      })
      .finally(() => setConverting(false));
  }, [canConvert]);

  React.useEffect(() => {
    if (!failed || converting) return;
    tryConvert();
  }, [converting, failed, tryConvert]);

  // Декодер мог молча ничего не нарисовать: для заведомо чуждого формата не
  // ждём вечно и пробуем конвертацию через паузу.
  React.useEffect(() => {
    if (!exoticMime || !uri || loaded || failed || convertFailed || converting || loading) return undefined;
    const timer = setTimeout(tryConvert, 3000);
    return () => clearTimeout(timer);
  }, [converting, convertFailed, exoticMime, failed, loaded, loading, tryConvert, uri]);

  // Реальные размеры кадра (contain): по ним ограничиваем пан, чтобы нельзя было
  // утащить письмо в чёрные поля. Неизвестен аспект — считаем по всему экрану.
  const aspect =
    item.file?.width && item.file?.height
      ? item.file.width / item.file.height
      : item.message?.file?.width && item.message?.file?.height
        ? item.message.file.width / item.message.file.height
        : null;
  const contentW = aspect ? Math.min(width, height * aspect) : width;
  const contentH = aspect ? Math.min(height, width / aspect) : height;

  const clampTranslation = React.useCallback(
    (s: number) => {
      'worklet';
      const next = clampZoomTranslation(tx.value, ty.value, s, contentW, contentH);
      tx.value = next.tx;
      ty.value = next.ty;
    },
    [contentH, contentW, tx, ty],
  );

  // Инерция масштаба после пинча: удерживаем точку фокуса, пока анимация
  // меняет scale, иначе картинка «уезжает» из-под пальцев.
  useAnimatedReaction(
    () => scale.value,
    (s, prev) => {
      if (!inertiaActive.value || prev == null || prev <= 0 || s === prev) return;
      const anchored = zoomAroundPoint(
        { scale: prev, tx: tx.value, ty: ty.value },
        s,
        inertiaFocalX.value,
        inertiaFocalY.value,
        width / 2,
        height / 2,
      );
      tx.value = anchored.tx;
      ty.value = anchored.ty;
    },
  );

  const pinch = React.useMemo(
    () =>
      Gesture.Pinch()
        .onStart((e) => {
          cancelAnimation(scale);
          inertiaActive.value = false;
          startScale.value = scale.value;
          startTx.value = tx.value;
          startTy.value = ty.value;
          focalX.value = e.focalX;
          focalY.value = e.focalY;
        })
        .onUpdate((e) => {
          // Резина за границами 1..4: жест не обрывается, отпускание пружинит.
          const next = rubberBandZoom(startScale.value * e.scale, 1, MAX_ZOOM, 0.3);
          const anchored = zoomAroundPoint(
            { scale: startScale.value, tx: startTx.value, ty: startTy.value },
            next,
            focalX.value,
            focalY.value,
            width / 2,
            height / 2,
          );
          scale.value = next;
          tx.value = anchored.tx;
          ty.value = anchored.ty;
        })
        .onEnd((e) => {
          const s = scale.value;
          const cfg = reduced ? { duration: 0 } : { damping: 22, stiffness: 240 };
          if (s < 1) {
            const c = reduced ? { duration: 0 } : { duration: 160 };
            scale.value = withTiming(1, c);
            tx.value = withTiming(0, c);
            ty.value = withTiming(0, c);
            runOnJS(reportZoom)(false);
            return;
          }
          if (s > MAX_ZOOM) {
            inertiaFocalX.value = e.focalX;
            inertiaFocalY.value = e.focalY;
            inertiaActive.value = true;
            scale.value = withSpring(MAX_ZOOM, cfg, (finished) => {
              inertiaActive.value = false;
              if (finished) clampTranslation(MAX_ZOOM);
            });
            runOnJS(reportZoom)(true);
            return;
          }
          // Инерция: короткий «довылет» по скорости пинча с затуханием.
          const velocity = e.velocity ?? 0;
          if (!reduced && Math.abs(velocity) > 0.05) {
            const target = clampZoom(s + velocity * 0.16);
            if (Math.abs(target - s) > 0.01) {
              inertiaFocalX.value = e.focalX;
              inertiaFocalY.value = e.focalY;
              inertiaActive.value = true;
              scale.value = withTiming(target, { duration: 240 }, (finished) => {
                inertiaActive.value = false;
                if (finished) clampTranslation(scale.value);
              });
              runOnJS(reportZoom)(target > 1.03);
              return;
            }
          }
          if (s <= 1.03) {
            const c = reduced ? { duration: 0 } : { duration: 160 };
            scale.value = withTiming(1, c);
            tx.value = withTiming(0, c);
            ty.value = withTiming(0, c);
            runOnJS(reportZoom)(false);
          } else {
            clampTranslation(s);
            runOnJS(reportZoom)(true);
          }
        }),
    [
      clampTranslation,
      focalX,
      focalY,
      height,
      inertiaActive,
      inertiaFocalX,
      inertiaFocalY,
      reduced,
      reportZoom,
      scale,
      startScale,
      startTx,
      startTy,
      tx,
      ty,
      width,
    ],
  );

  const zoomPan = React.useMemo(
    () =>
      Gesture.Pan()
        .enabled(zoomed)
        .maxPointers(1)
        .onStart(() => {
          startTx.value = tx.value;
          startTy.value = ty.value;
        })
        .onUpdate((e) => {
          tx.value = startTx.value + e.translationX;
          ty.value = startTy.value + e.translationY;
        })
        .onEnd(() => {
          clampTranslation(scale.value);
        }),
    [clampTranslation, scale, startTx, startTy, tx, ty, zoomed],
  );

  const dismissPan = useDismissGesture({ enabled: !zoomed, height, dismissY, dismissProgress, onDismiss: onClose, reduced });

  const doubleTap = React.useMemo(
    () =>
      Gesture.Tap()
        .numberOfTaps(2)
        .maxDuration(300)
        .maxDistance(24)
        .onEnd((e, ok) => {
          if (!ok) return;
          const cfg = reduced ? { duration: 0 } : { duration: 180 };
          if (scale.value > 1.03) {
            scale.value = withTiming(1, cfg);
            tx.value = withTiming(0, cfg);
            ty.value = withTiming(0, cfg);
            runOnJS(reportZoom)(false);
          } else {
            const s = DOUBLE_TAP_ZOOM;
            const anchored = zoomAroundPoint({ scale: 1, tx: 0, ty: 0 }, s, e.x, e.y, width / 2, height / 2);
            scale.value = withTiming(s, cfg, () => clampTranslation(s));
            tx.value = withTiming(anchored.tx, cfg);
            ty.value = withTiming(anchored.ty, cfg);
            runOnJS(reportZoom)(true);
          }
        }),
    [clampTranslation, height, reduced, reportZoom, scale, tx, ty, width],
  );

  const singleTap = React.useMemo(
    () =>
      Gesture.Tap()
        .maxDuration(220)
        .maxDistance(12)
        .onEnd((_e, ok) => {
          if (ok) runOnJS(onTap)();
        }),
    [onTap],
  );

  const taps = React.useMemo(() => Gesture.Exclusive(doubleTap, singleTap), [doubleTap, singleTap]);
  const gesture = React.useMemo(
    () => Gesture.Simultaneous(pinch, Gesture.Race(zoomPan, dismissPan, taps)),
    [dismissPan, pinch, taps, zoomPan],
  );

  const zoomStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }, { translateX: tx.value }, { translateY: ty.value }],
  }));

  // Web/desktop: колесо мыши и пинч трекпада. ctrl/meta+wheel (пинч трекпада)
  // зумит всегда, обычное колесо — только когда уже приближено, иначе оно
  // остаётся прокруткой чата за модалкой. Дом-узел нужен только на web.
  const containerRef = React.useRef<View>(null);
  React.useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const node = containerRef.current as unknown as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return undefined;
    const onWheel = (ev: WheelEvent) => {
      const pinchLike = ev.ctrlKey || ev.metaKey;
      if (!pinchLike && scale.value <= 1.01) return;
      ev.preventDefault();
      const rect = node.getBoundingClientRect();
      const fx = ev.clientX - rect.left;
      const fy = ev.clientY - rect.top;
      const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 100 : 1;
      const dy = ev.deltaY * unit;
      const factor = Math.exp(-dy * (pinchLike ? 0.01 : 0.0022));
      const next = clampZoom(scale.value * factor);
      if (Math.abs(next - scale.value) < 0.0005) return;
      const anchored = zoomAroundPoint(
        { scale: scale.value, tx: tx.value, ty: ty.value },
        next,
        fx,
        fy,
        width / 2,
        height / 2,
      );
      scale.value = next;
      tx.value = anchored.tx;
      ty.value = anchored.ty;
      if (next <= 1.01) {
        tx.value = 0;
        ty.value = 0;
        reportZoom(false);
        return;
      }
      clampTranslation(next);
      reportZoom(true);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [clampTranslation, height, reportZoom, scale, tx, ty, width]);

  return (
    <Animated.View style={[{ width, height }, pageStyle]}>
      <GestureDetector gesture={gesture}>
        <View ref={containerRef} style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
          <Animated.View style={[{ width, height, alignItems: 'center', justifyContent: 'center' }, zoomStyle]}>
            {uri ? (
              <Image
                source={{ uri }}
                style={{ width, height }}
                contentFit="contain"
                placeholder={item.blur ? { blurhash: item.blur, width: 32, height: 32 } : undefined}
                placeholderContentFit="cover"
                cachePolicy="memory-disk"
                recyclingKey={item.id}
                transition={0}
                onLoad={() => setLoadedUri(uri)}
                onError={() => setFailed(true)}
              />
            ) : null}
          </Animated.View>
        </View>
      </GestureDetector>
      {converting ? (
        <LoadingOverlay blur={item.blur} progress={null} label="Конвертация…" reduced={reduced} />
      ) : null}
      {!uri && loading ? (
        <LoadingOverlay
          blur={item.blur}
          progress={progress}
          label={progress != null ? `Загрузка… ${Math.round(progress * 100)}%` : 'Загрузка…'}
          reduced={reduced}
        />
      ) : null}
      {failed && !converting ? (
        <ErrorOverlay
          text={
            convertFailed && exoticMime
              ? `Формат ${formatLabel(mime)} не поддерживается на этом устройстве`
              : 'Не удалось открыть фото'
          }
          onRetry={() => {
            setFailed(false);
            setConvertFailed(false);
            convertTried.current = false;
            setUri(item.message ? null : (item.uri ?? null));
            setRetry((n) => n + 1);
          }}
          theme={theme}
        />
      ) : null}
    </Animated.View>
  );
}

/* --------------------------------------------------------------- страница видео */

/** Готовые источники видео на сессию: не качаем один и тот же файл при листании туда-обратно. */
const videoSourceCache = new Map<string, string>();

export function revokeViewerVideoSources(): void {
  if (Platform.OS !== 'web') return;
  for (const uri of videoSourceCache.values()) {
    if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
  }
  videoSourceCache.clear();
}

function VideoPage({
  item,
  active,
  width,
  height,
  saver,
  muted,
  reduced,
  dismissY,
  dismissProgress,
  onClose,
  onTap,
  onMutedChange,
  onController,
}: {
  item: MediaViewerItem;
  active: boolean;
  width: number;
  height: number;
  saver: boolean;
  muted: boolean;
  reduced: boolean;
  dismissY: SharedValue<number>;
  dismissProgress: SharedValue<number>;
  onClose: () => void;
  onTap: () => void;
  onMutedChange: (muted: boolean) => void;
  onController: (key: string, controller: MediaVideoController | null) => void;
}) {
  const theme = useTheme();
  const [uri, setUri] = React.useState<string | null>(() => videoSourceCache.get(item.id) ?? null);
  const [loading, setLoading] = React.useState(false);
  const [progress, setProgress] = React.useState<number | null>(null);
  const [failed, setFailed] = React.useState(false);
  const [playbackError, setPlaybackError] = React.useState(false);
  const [retry, setRetry] = React.useState(0);
  const startedRef = React.useRef(false);
  const itemRef = React.useRef(item);
  itemRef.current = item;

  // Страницу вытеснило окно FlatList: blob URL больше не нужен. Возврат
  // пересоздаст источник (файловый кэш на native), зато память не копится.
  React.useEffect(
    () => () => {
      if (Platform.OS !== 'web') return;
      const id = itemRef.current.id;
      const cached = videoSourceCache.get(id);
      if (!cached) return;
      videoSourceCache.delete(id);
      if (cached.startsWith('blob:')) URL.revokeObjectURL(cached);
    },
    [],
  );

  // Та же лёгкая анимация смены страницы, что и у фото: только при активации.
  const pageProgress = useSharedValue(1);
  const pageWasActive = React.useRef(active);
  React.useEffect(() => {
    const becameActive = active && !pageWasActive.current;
    pageWasActive.current = active;
    if (!becameActive) return;
    if (reduced) {
      pageProgress.value = 1;
      return;
    }
    pageProgress.value = 0;
    pageProgress.value = withTiming(1, { duration: motion.base.duration });
  }, [active, pageProgress, reduced]);
  const pageStyle = useAnimatedStyle(() => ({
    opacity: 0.72 + 0.28 * pageProgress.value,
    transform: [{ scale: 0.985 + 0.015 * pageProgress.value }],
  }));

  React.useEffect(() => {
    if (!active || uri || startedRef.current) return undefined;
    const cached = videoSourceCache.get(itemRef.current.id);
    if (cached) {
      setUri(cached);
      return undefined;
    }
    startedRef.current = true;
    let alive = true;
    const currentId = itemRef.current.id;
    const message = itemRef.current.message;
    const file = itemRef.current.file;
    if (!message || !file) {
      setFailed(true);
      startedRef.current = false;
      return undefined;
    }
    setLoading(true);
    setFailed(false);
    setPlaybackError(false);
    setProgress(null);
    void prepareVideoSource(message, file, currentId, (p) => {
      if (alive) setProgress(p);
    })
      .then((next) => {
        if (!next) {
          if (alive) setFailed(true);
          return;
        }
        if (!alive) {
          // Страницу уже вытеснили, пока готовился источник: не копим blob URL.
          if (Platform.OS === 'web' && next.startsWith('blob:')) URL.revokeObjectURL(next);
          return;
        }
        videoSourceCache.set(currentId, next);
        setUri(next);
      })
      .catch(() => {
        if (alive) setFailed(true);
      })
      .finally(() => {
        startedRef.current = false;
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [active, retry, uri]);

  const dismissPan = useDismissGesture({ enabled: true, height, dismissY, dismissProgress, onDismiss: onClose, reduced });
  const tap = React.useMemo(
    () =>
      Gesture.Tap()
        .maxDuration(220)
        .maxDistance(12)
        .onEnd((_e, ok) => {
          if (ok) runOnJS(onTap)();
        }),
    [onTap],
  );
  const gesture = React.useMemo(() => Gesture.Simultaneous(dismissPan, tap), [dismissPan, tap]);

  return (
    <Animated.View style={[{ width, height }, pageStyle]}>
      <GestureDetector gesture={gesture}>
        <View style={StyleSheet.absoluteFill}>
          {uri ? (
            <MediaVideoPane
              uri={uri}
              resumeKey={item.id}
              active={active}
              autoplay={!saver}
              muted={muted}
              onMutedChange={onMutedChange}
              onController={(c) => onController(item.id, c)}
              onError={() => setPlaybackError(true)}
            />
          ) : null}
        </View>
      </GestureDetector>
      {!uri && loading ? (
        <LoadingOverlay
          blur={item.blur}
          progress={progress}
          label={progress != null ? `Загрузка видео… ${Math.round(progress * 100)}%` : 'Загрузка видео…'}
          reduced={reduced}
        />
      ) : null}
      {!uri && !loading && failed ? (
        <ErrorOverlay text="Не удалось открыть видео" onRetry={() => setRetry((n) => n + 1)} theme={theme} />
      ) : null}
      {uri && playbackError ? (
        <ErrorOverlay
          text="Видео не воспроизвелось"
          onRetry={() => {
            videoSourceCache.delete(item.id);
            setPlaybackError(false);
            setUri(null);
            setRetry((n) => n + 1);
          }}
          theme={theme}
        />
      ) : null}
      {!uri && !loading && !failed ? (
        <View style={[StyleSheet.absoluteFill, styles.center]} pointerEvents="none">
          <Ionicons name="videocam-outline" size={36} color="rgba(255,255,255,0.7)" />
          {item.blur ? (
            <Image
              source={null}
              placeholder={{ blurhash: item.blur, width: 32, height: 32 }}
              placeholderContentFit="cover"
              style={StyleSheet.absoluteFill as never}
            />
          ) : null}
        </View>
      ) : null}
    </Animated.View>
  );
}

/* --------------------------------------------------------------- лента миниатюр */

/**
 * Плитка ленты внизу: миниатюра из общего LRU/localPreview или blurhash.
 * Грузим только в радиусе FILM_LOAD_RADIUS от текущей страницы, а уйдя из
 * радиуса, отпускаем строку (LRU вытесняет просмотрщик) — память не копится.
 */
function FilmstripEntry({
  item,
  index,
  current,
  onJump,
}: {
  item: MediaViewerItem;
  index: number;
  current: number;
  onJump: (index: number) => void;
}) {
  const theme = useTheme();
  const inRange = Math.abs(index - current) <= FILM_LOAD_RADIUS;
  const [uri, setUri] = React.useState<string | null>(
    () => item.uri ?? (item.message ? getCachedMediaUri(item.message) : null),
  );
  // Формат, который платформа не рисует (HEIC на web/Android), в ленте не
  // показываем картинкой: остаётся blurhash/иконка, без битой плитки.
  const displayable = !needsFormatConversion(item.file?.mime ?? item.message?.file?.mime);
  React.useEffect(() => {
    if (!inRange || !displayable) {
      setUri(null);
      return undefined;
    }
    const cached = item.uri ?? (item.message ? getCachedMediaUri(item.message) : null);
    if (cached) {
      setUri(cached);
      return undefined;
    }
    if (uri || item.kind !== 'image' || !item.message) return undefined;
    let alive = true;
    void loadMediaUri(item.message)
      .then((next) => {
        if (alive && next) setUri(next);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [displayable, inRange, item, uri]);

  const isCurrent = index === current;
  return (
    <Pressable
      onPress={() => onJump(index)}
      accessibilityRole="button"
      accessibilityLabel={`Медиа ${index + 1}`}
      style={[
        styles.filmItem,
        isCurrent ? { borderColor: theme.accent, borderWidth: 2 } : null,
      ]}
    >
      {uri && displayable ? (
        <Image
          source={{ uri }}
          style={StyleSheet.absoluteFill as never}
          contentFit="cover"
          cachePolicy="memory-disk"
          recyclingKey={item.id}
          transition={0}
        />
      ) : item.blur ? (
        <Image
          source={null}
          placeholder={{ blurhash: item.blur, width: 12, height: 12 }}
          placeholderContentFit="cover"
          style={StyleSheet.absoluteFill as never}
        />
      ) : (
        <View style={[StyleSheet.absoluteFill, styles.center]}>
          <Ionicons
            name={item.kind === 'video' ? 'videocam' : 'image-outline'}
            size={16}
            color="rgba(255,255,255,0.55)"
          />
        </View>
      )}
      {item.kind === 'video' ? (
        <View style={styles.filmPlay}>
          <Ionicons name="play" size={9} color="#fff" />
        </View>
      ) : null}
    </Pressable>
  );
}

/** Горизонтальная лента всех медиа: тап — переход, текущая всегда в центре. */
function Filmstrip({
  items,
  current,
  onJump,
  reduced,
}: {
  items: MediaViewerItem[];
  current: number;
  onJump: (index: number) => void;
  reduced: boolean;
}) {
  const ref = React.useRef<FlatList<MediaViewerItem>>(null);
  const [stripWidth, setStripWidth] = React.useState(0);
  React.useEffect(() => {
    if (!stripWidth) return;
    const offset = Math.max(
      0,
      FILM_PAD + current * FILM_STEP - stripWidth / 2 + FILM_SIZE / 2,
    );
    ref.current?.scrollToOffset({ offset, animated: !reduced });
  }, [current, reduced, stripWidth]);
  return (
    <FlatList
      ref={ref}
      data={items}
      horizontal
      keyExtractor={(it) => it.id}
      showsHorizontalScrollIndicator={false}
      onLayout={(e) => setStripWidth(e.nativeEvent.layout.width)}
      getItemLayout={(_d, i) => ({ length: FILM_STEP, offset: FILM_PAD + FILM_STEP * i, index: i })}
      initialScrollIndex={Math.max(0, Math.min(current, items.length - 1))}
      onScrollToIndexFailed={(info) => {
        ref.current?.scrollToOffset({ offset: FILM_PAD + FILM_STEP * info.index, animated: false });
      }}
      contentContainerStyle={{ paddingHorizontal: FILM_PAD, alignItems: 'center' }}
      renderItem={({ item, index }) => (
        <FilmstripEntry item={item} index={index} current={current} onJump={onJump} />
      )}
      extraData={current}
      windowSize={3}
      initialNumToRender={7}
      maxToRenderPerBatch={5}
      style={styles.filmstrip}
    />
  );
}

/* --------------------------------------------------------------- модальный просмотрщик */

function MediaViewerModal({
  items,
  initialIndex,
  originRect,
  onClose,
  chatTitle,
}: {
  items: MediaViewerItem[];
  initialIndex: number;
  originRect?: MediaViewerRect | null;
  onClose: () => void;
  chatTitle?: string;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const insets = useLayoutInsets();
  const { width, height } = useWindowDimensions();
  const saver = useDataSaverActive();

  const [current, setCurrent] = React.useState(initialIndex);
  const currentRef = React.useRef(current);
  currentRef.current = current;
  const [chrome, setChrome] = React.useState(true);
  const [zoomed, setZoomed] = React.useState(false);
  const zoomedRef = React.useRef(zoomed);
  zoomedRef.current = zoomed;
  const [muted, setMuted] = React.useState(false);
  const [controlsShown, setControlsShown] = React.useState(true);
  const [interaction, setInteraction] = React.useState(0);
  const pagerRef = React.useRef<FlatList<MediaViewerItem>>(null);
  const controllersRef = React.useRef(new Map<string, MediaVideoController>());
  const [, forceChrome] = React.useReducer((n: number) => n + 1, 0);
  // Сохранение текущего медиа из хрома: скачивание с прогрессом → сохранение.
  const [saveState, setSaveState] = React.useState<'idle' | 'downloading' | 'ready' | 'saving' | 'saved' | 'error'>('idle');
  const [saveProgress, setSaveProgress] = React.useState(0);
  const savedFileRef = React.useRef<{ bytes: Uint8Array; mime: string; name: string } | null>(null);
  // Эпоха страницы: поздний ответ загрузки не должен переписать состояние нового медиа.
  const saveEpoch = React.useRef(0);

  const dismissY = useSharedValue(0);
  const dismissProgress = useSharedValue(0);
  /** Высота нижнего хрома: лента миниатюр садится ровно над ним. */
  const [bottomBarH, setBottomBarH] = React.useState(0);

  /* --- возврат в миниатюру ------------------------------------------------ */
  // Кадр пузыря измерен при открытии. Открытие и закрытие морфят полноэкранный
  // пейджер в этот прямоугольник (закрытие = обратное открытие); если кадр
  // неизвестен, страница сменилась или включён reduced motion — прежний fade.
  const originGeom = React.useMemo(() => {
    if (!originRect || originRect.width <= 0 || originRect.height <= 0) return null;
    const scale = Math.max(0.04, Math.min(originRect.width / width, originRect.height / height));
    return {
      scale,
      tx: originRect.x + originRect.width / 2 - width / 2,
      ty: originRect.y + originRect.height / 2 - height / 2,
    };
  }, [height, originRect, width]);
  const morph = useSharedValue(originGeom && !reduced ? 1 : 0);
  // Кадр измерен в исходной ориентации: после поворота координаты уже другие.
  const originDims = React.useRef({ width, height });

  /* --- анимации открытия/закрытия и хрома --------------------------------- */
  // Open: лёгкий spring scale 0.9→1 + fade (или раскрытие из миниатюры).
  // Close: возврат в миниатюру либо короткий тайминг в обратную сторону,
  // onClose вызывается после завершения. Reduced motion — мгновенно.
  const openProgress = useSharedValue(reduced ? 1 : 0);
  const closingRef = React.useRef(false);
  const openedOnce = React.useRef(false);
  React.useEffect(() => {
    if (reduced) {
      openProgress.value = 1;
      return;
    }
    openProgress.value = withSpring(1, {
      damping: motion.softSpring.damping,
      stiffness: motion.softSpring.stiffness,
      mass: motion.softSpring.mass,
    });
  }, [openProgress, reduced]);
  React.useEffect(() => {
    if (openedOnce.current) return;
    openedOnce.current = true;
    if (!originGeom || reduced) return;
    morph.value = withSpring(0, {
      damping: motion.softSpring.damping,
      stiffness: motion.softSpring.stiffness,
      mass: motion.softSpring.mass,
    });
  }, [morph, originGeom, reduced]);
  const requestClose = React.useCallback(
    (fromSwipe = false) => {
      if (closingRef.current) return;
      closingRef.current = true;
      if (reduced) {
        onClose();
        return;
      }
      // Возврат возможен только к той же странице, с которой открылись, не из
      // зума и в той же ориентации: иначе кадр-источник уже не актуален.
      const canReturn =
        Boolean(originGeom) &&
        currentRef.current === initialIndex &&
        !zoomedRef.current &&
        originDims.current.width === width &&
        originDims.current.height === height;
      if (canReturn) {
        const cfg = {
          damping: motion.softSpring.damping,
          stiffness: motion.softSpring.stiffness,
          mass: motion.softSpring.mass,
        };
        dismissY.value = withSpring(0, cfg);
        dismissProgress.value = withSpring(0, cfg);
        morph.value = withSpring(1, cfg, (finished) => {
          if (finished) runOnJS(onClose)();
        });
        return;
      }
      if (fromSwipe) {
        // Свайп без миниатюры: догоняем вниз и гаснем, как раньше.
        const cfg = { duration: 160 };
        dismissY.value = withTiming(height, cfg, (finished) => {
          if (finished) runOnJS(onClose)();
        });
        dismissProgress.value = withTiming(1, cfg);
        return;
      }
      openProgress.value = withTiming(0, { duration: motion.quick.duration }, (finished) => {
        if (finished) runOnJS(onClose)();
      });
    },
    [dismissProgress, dismissY, height, initialIndex, morph, onClose, openProgress, originGeom, reduced, width],
  );
  const onSwipeClose = React.useCallback(() => requestClose(true), [requestClose]);

  // Хром (верх/низ) плавно прячется по тапу, а не исчезает из дерева.
  const chromeProgress = useSharedValue(chrome ? 1 : 0);
  React.useEffect(() => {
    chromeProgress.value = reduced
      ? chrome ? 1 : 0
      : withTiming(chrome ? 1 : 0, { duration: motion.quick.duration });
  }, [chrome, chromeProgress, reduced]);

  // Контролы видео гаснут отдельно от хрома (автоскрытие через 3 с).
  const controlsProgress = useSharedValue(controlsShown ? 1 : 0);
  React.useEffect(() => {
    controlsProgress.value = reduced
      ? controlsShown ? 1 : 0
      : withTiming(controlsShown ? 1 : 0, { duration: motion.quick.duration });
  }, [controlsShown, controlsProgress, reduced]);

  const currentItem = items[Math.min(current, items.length - 1)];
  const currentController = currentItem ? controllersRef.current.get(currentItem.id) ?? null : null;
  const videoStatus = useVideoStatus(currentItem?.kind === 'video' ? currentController : null);

  // Аудио-фокус: голосовые в чате замолкают, фоновые видео ставятся на паузу.
  React.useEffect(() => {
    stopVoice();
    return () => revokeViewerVideoSources();
  }, []);

  // Статус-бар прячется на всё время просмотра (iOS не всегда слушает <StatusBar> в Modal).
  React.useEffect(() => {
    if (Platform.OS === 'web') return undefined;
    Keyboard.dismiss();
    StatusBar.setHidden(true, 'fade');
    return () => StatusBar.setHidden(false, 'fade');
  }, []);

  // Web: клавиатура.
  const scrollTo = React.useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(items.length - 1, next));
      pagerRef.current?.scrollToIndex({ index: clamped, animated: !reduced });
      setCurrent(clamped);
    },
    [items.length, reduced],
  );
  React.useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        // При зуме стрелки не листают: страница зафиксирована жестом.
        if (!zoomedRef.current) scrollTo(currentRef.current + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (!zoomedRef.current) scrollTo(currentRef.current - 1);
      } else if (e.key === ' ' || e.key === 'k') {
        if (!currentController) return;
        e.preventDefault();
        currentController.toggle();
      } else if (e.key === 'm' || e.key === 'M') {
        if (!currentController) return;
        currentController.setMuted(!currentController.getStatus().muted);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [currentController, requestClose, scrollTo]);

  const toggleChrome = React.useCallback(() => setChrome((v) => !v), []);
  const bumpControls = React.useCallback(() => {
    setControlsShown(true);
    setInteraction((n) => n + 1);
  }, []);

  // Контролы видео прячутся через 3 с воспроизведения; пауза возвращает их.
  const playing = videoStatus?.playing ?? false;
  React.useEffect(() => {
    if (!chrome || !currentController || currentItem?.kind !== 'video') return undefined;
    if (!playing) {
      setControlsShown(true);
      return undefined;
    }
    setControlsShown(true);
    const t = setTimeout(() => setControlsShown(false), 3000);
    return () => clearTimeout(t);
  }, [chrome, currentController, currentItem?.kind, interaction, playing]);

  React.useEffect(() => {
    setZoomed(false);
    // Смена страницы: не держим байты и состояние сохранения прошлого медиа.
    saveEpoch.current += 1;
    savedFileRef.current = null;
    setSaveState('idle');
    setSaveProgress(0);
  }, [current]);

  const onMediaTap = React.useCallback(() => {
    // Тап по видео: сначала вернуть хром/контролы, и только потом прятать.
    if (!chrome) {
      setChrome(true);
      if (currentItem?.kind === 'video') bumpControls();
      return;
    }
    if (currentItem?.kind === 'video' && !controlsShown) {
      bumpControls();
      return;
    }
    toggleChrome();
  }, [bumpControls, chrome, controlsShown, currentItem?.kind, toggleChrome]);

  const onZoom = React.useCallback((index: number, next: boolean) => {
    if (index === currentRef.current) setZoomed(next);
  }, []);

  const onController = React.useCallback((key: string, controller: MediaVideoController | null) => {
    if (controller) {
      controllersRef.current.set(key, controller);
      forceChrome();
    } else {
      // Удаление без force: страница размонтируется (закрытие/ретрай), перерисовывать нечего.
      controllersRef.current.delete(key);
    }
  }, []);

  const canSave = Boolean(
    currentItem?.file?.id &&
      currentItem.file.id !== 'inline' &&
      currentItem.file.id !== 'pending' &&
      currentItem.message,
  );

  const saveCurrent = React.useCallback((file: { bytes: Uint8Array; mime: string; name: string }) => {
    setSaveState('saving');
    void saveToDevice(file.name, file.mime, file.bytes)
      .then(() => setSaveState('saved'))
      .catch(() => setSaveState('error'));
  }, []);

  // Одна кнопка на всё: пока медиа не готово — качаем с прогрессом, готовое —
  // сохраняем (картинку из LRU берём без сети).
  const onSavePress = React.useCallback(() => {
    const it = currentItem;
    if (!it) return;
    if (saveState === 'downloading' || saveState === 'saving') return;
    const ready = savedFileRef.current;
    if (ready) {
      saveCurrent(ready);
      return;
    }
    const cached = it.message ? getCachedMediaUri(it.message) : null;
    const parsed = cached ? dataUriToBytes(cached) : null;
    if (parsed && it.message) {
      const file = { bytes: parsed.bytes, mime: parsed.mime, name: mediaFileName(it.message) };
      savedFileRef.current = file;
      saveCurrent(file);
      return;
    }
    if (!it.message) return;
    const epoch = saveEpoch.current;
    setSaveState('downloading');
    setSaveProgress(0);
    void loadMediaFile(it.message, {
      onProgress: (p) => {
        if (saveEpoch.current === epoch) setSaveProgress(p);
      },
    })
      .then((opened) => {
        if (saveEpoch.current !== epoch) return;
        if (!opened) {
          setSaveState('error');
          return;
        }
        savedFileRef.current = { bytes: opened.bytes, mime: opened.mime, name: opened.name };
        setSaveState('ready');
      })
      .catch(() => {
        if (saveEpoch.current === epoch) setSaveState('error');
      });
  }, [currentItem, saveCurrent, saveState]);

  const saveIcon: keyof typeof Ionicons.glyphMap =
    saveState === 'ready'
      ? 'download-outline'
      : saveState === 'saved'
        ? 'checkmark'
        : saveState === 'error'
          ? 'refresh'
          : 'cloud-download-outline';
  const saveLabel =
    saveState === 'downloading'
      ? `Скачивание, ${Math.round(saveProgress * 100)}%`
      : saveState === 'saving'
        ? 'Сохранение'
        : saveState === 'saved'
          ? 'Сохранено'
          : saveState === 'error'
            ? 'Повторить сохранение'
            : saveState === 'ready'
              ? 'Сохранить медиа'
              : 'Скачать медиа';

  // Соседние фото греем через общий LRU (видео не трогаем: тяжёлое).
  // Только ±1: дальние страницы не должны занимать память.
  React.useEffect(() => {
    if (saver) return;
    for (const i of [current - 1, current + 1]) {
      const it = items[i];
      if (!it || it.kind !== 'image' || !it.message) continue;
      void loadMediaUri(it.message)
        .then((uri) => {
          if (uri) preloadUris([uri]);
        })
        .catch(() => undefined);
    }
  }, [current, items, saver]);

  // Память: держим только текущую страницу ±1, остальные строки отпускаем из
  // общего LRU. На закрытии делаем то же по последней странице.
  const releaseFarMedia = React.useCallback(() => {
    const all: ViewMessage[] = [];
    const keep: ViewMessage[] = [];
    items.forEach((it, i) => {
      if (!it.message) return;
      all.push(it.message);
      if (Math.abs(i - currentRef.current) <= 1) keep.push(it.message);
    });
    releaseMediaCacheOutside(all, keep);
  }, [items]);
  const releaseFarMediaRef = React.useRef(releaseFarMedia);
  releaseFarMediaRef.current = releaseFarMedia;
  const prevCurrent = React.useRef(current);
  React.useEffect(() => {
    // На открытии LRU не трогаем: отпускаем только при смене страницы и закрытии.
    if (prevCurrent.current === current) return;
    prevCurrent.current = current;
    releaseFarMedia();
  }, [current, releaseFarMedia]);
  React.useEffect(() => () => releaseFarMediaRef.current(), []);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: openProgress.value * (1 - dismissProgress.value * 0.9) * (1 - morph.value * 0.96),
  }));
  const pagerDismissStyle = useAnimatedStyle(() => {
    const m = morph.value;
    const g = originGeom;
    // Открытие: миниатюра → полный экран; закрытие: обратно. Масштаб идёт от
    // центра страницы, поэтому перевод считаем в экранных координатах.
    const baseScale = g ? 1 : 0.9 + 0.1 * openProgress.value;
    const scale = baseScale * (g ? 1 + (g.scale - 1) * m : 1) * (1 - dismissProgress.value * 0.16);
    return {
      opacity: openProgress.value,
      transform: [
        { translateY: dismissY.value },
        { translateX: g ? g.tx * m : 0 },
        { translateY: g ? g.ty * m : 0 },
        { scale },
      ],
    };
  });
  const topChromeStyle = useAnimatedStyle(() => ({
    opacity: openProgress.value * chromeProgress.value * (1 - dismissProgress.value) * (1 - morph.value),
    transform: [{ translateY: dismissProgress.value * 28 - (1 - chromeProgress.value) * 16 }],
  }));
  const filmstripStyle = useAnimatedStyle(() => ({
    opacity: openProgress.value * chromeProgress.value * (1 - dismissProgress.value) * (1 - morph.value),
    transform: [{ translateY: (1 - chromeProgress.value) * 12 + dismissProgress.value * 24 }],
  }));
  const controlsStyle = useAnimatedStyle(() => ({
    opacity: controlsProgress.value,
    transform: [{ translateY: (1 - controlsProgress.value) * 10 }],
  }));

  const viewabilityConfig = React.useRef({ itemVisiblePercentThreshold: 55 }).current;
  const onViewableItemsChanged = React.useRef((info: { viewableItems: Array<{ index?: number | null }> }) => {
    const i = info.viewableItems[0]?.index;
    if (typeof i === 'number') setCurrent(i);
  }).current;

  const renderItem = React.useCallback(
    ({ item, index }: ListRenderItemInfo<MediaViewerItem>) => (
      <View style={{ width, height }}>
        {item.kind === 'video' ? (
          <VideoPage
            item={item}
            active={index === current}
            width={width}
            height={height}
            saver={saver}
            muted={muted}
            reduced={reduced}
            dismissY={dismissY}
            dismissProgress={dismissProgress}
            onClose={onSwipeClose}
            onTap={onMediaTap}
            onMutedChange={setMuted}
            onController={onController}
          />
        ) : (
          <PhotoPage
            item={item}
            index={index}
            active={index === current}
            width={width}
            height={height}
            saver={saver}
            reduced={reduced}
            dismissY={dismissY}
            dismissProgress={dismissProgress}
            onClose={onSwipeClose}
            onTap={onMediaTap}
            onZoom={onZoom}
          />
        )}
      </View>
    ),
    [current, dismissProgress, dismissY, height, muted, onController, onMediaTap, onSwipeClose, onZoom, reduced, saver, width],
  );

  const senderName = currentItem?.senderName ?? '';
  const dateLabel = viewerDate(currentItem?.createdAt);
  const caption = currentItem?.caption ?? '';
  const fileSize = currentItem?.file?.size;
  const videoPage = currentItem?.kind === 'video';
  const hasBottomContent = Boolean(caption) || Boolean(senderName) || Boolean(fileSize);
  // Низ держим смонтированным и на видео без подписи: контролы гаснут анимацией,
  // а не исчезают из дерева.
  const hasBottomChrome = videoPage || hasBottomContent;
  // Пустая стеклянная полоса не должна висеть, когда контролы видео скрыты:
  // без подписи/меты опасити бара следует за контролами.
  const bottomChromeStyle = useAnimatedStyle(() => ({
    opacity:
      openProgress.value *
      chromeProgress.value *
      (1 - dismissProgress.value) *
      (1 - morph.value) *
      (hasBottomContent ? 1 : controlsProgress.value),
    transform: [{ translateY: dismissProgress.value * 28 + (1 - chromeProgress.value) * 16 }],
  }));

  return (
    <Modal
      visible
      transparent
      animationType={reduced ? 'none' : 'fade'}
      onRequestClose={() => requestClose()}
      statusBarTranslucent
      supportedOrientations={['portrait', 'landscape']}
    >
      {Platform.OS !== 'web' ? <StatusBar hidden /> : null}
      {/* Android: жесты внутри Modal живут только в своём GestureHandlerRootView. */}
      <GestureHandlerRootView style={{ flex: 1 }}>
        <Animated.View style={[styles.root, backdropStyle]}>
        <Animated.View style={[StyleSheet.absoluteFill, pagerDismissStyle]}>
          <FlatList
            key={`mv-pager-${width}`}
            ref={pagerRef}
            data={items}
            horizontal
            pagingEnabled
            scrollEnabled={!zoomed}
            showsHorizontalScrollIndicator={false}
            keyExtractor={(it) => it.id}
            getItemLayout={(_d, i) => ({ length: width, offset: width * i, index: i })}
            initialScrollIndex={Math.max(0, Math.min(current, items.length - 1))}
            onScrollToIndexFailed={(info) => {
              pagerRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
            }}
            windowSize={3}
            initialNumToRender={1}
            maxToRenderPerBatch={2}
            removeClippedSubviews={false}
            onViewableItemsChanged={onViewableItemsChanged}
            viewabilityConfig={viewabilityConfig}
            extraData={`${current}:${muted}`}
            renderItem={renderItem}
          />
        </Animated.View>

        {/* Лента миниатюр всех медиа: тап — переход, текущая держится в центре. */}
        {items.length > 1 ? (
          <Animated.View
            style={[
              styles.filmstripWrap,
              {
                bottom: hasBottomChrome && bottomBarH > 0 ? bottomBarH + 8 : insets.bottom + 10,
                backgroundColor: theme.glass,
                borderTopColor: theme.glassBorder,
              },
              filmstripStyle,
            ]}
            pointerEvents={chrome ? 'auto' : 'none'}
            accessibilityElementsHidden={!chrome}
            importantForAccessibility={chrome ? 'auto' : 'no-hide-descendants'}
          >
            <Filmstrip items={items} current={current} onJump={scrollTo} reduced={reduced} />
          </Animated.View>
        ) : null}

        {/* Верхний хром: закрыть, аватар, имя, дата, счётчик. Не размонтируется:
            при скрытии плавно уезжает вверх и теряет фокус (fade+translate). */}
        <Animated.View
          style={[
            styles.topBar,
            { paddingTop: insets.top + 8, backgroundColor: theme.glass, borderBottomColor: theme.glassBorder },
            topChromeStyle,
          ]}
          pointerEvents={chrome ? 'box-none' : 'none'}
          accessibilityElementsHidden={!chrome}
          importantForAccessibility={chrome ? 'auto' : 'no-hide-descendants'}
        >
          <Pressable
            onPress={() => requestClose()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Закрыть просмотр"
            style={({ pressed }) => [styles.roundBtn, { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons name="chevron-down" size={24} color={theme.textPrimary} />
          </Pressable>
          <Avatar name={senderName || chatTitle || '?'} size={34} avatar={currentItem?.avatar ?? null} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.topName, { color: theme.textPrimary }]} numberOfLines={1}>
              {senderName || chatTitle || 'Медиа'}
            </Text>
            {dateLabel ? (
              <Text style={[styles.topDate, { color: theme.textSecondary }]} numberOfLines={1}>
                {dateLabel}
              </Text>
            ) : null}
          </View>
          <Text style={[styles.counter, { color: theme.textSecondary }]}>
            {items.length > 1 ? `${current + 1} / ${items.length}` : ''}
          </Text>
          {canSave ? (
            <Pressable
              onPress={onSavePress}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={saveLabel}
              style={({ pressed }) => [
                styles.saveBtn,
                { backgroundColor: theme.surfacePressed, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              {saveState === 'downloading' || saveState === 'saving' ? (
                <>
                  {saveState === 'downloading' ? (
                    <Text style={[styles.savePct, { color: theme.textSecondary }]}>
                      {Math.round(saveProgress * 100)}%
                    </Text>
                  ) : null}
                  <ActivityIndicator size="small" color={theme.textPrimary} />
                </>
              ) : (
                <Ionicons
                  name={saveIcon}
                  size={19}
                  color={saveState === 'saved' ? theme.accent : theme.textPrimary}
                />
              )}
            </Pressable>
          ) : null}
        </Animated.View>

        {/* Нижний хром: контролы видео (гаснут отдельно), подпись, мета. */}
        {hasBottomChrome ? (
          <Animated.View
            onLayout={(e) => setBottomBarH(e.nativeEvent.layout.height)}
            style={[
              styles.bottomBar,
              { paddingBottom: insets.bottom + 10, backgroundColor: theme.glass, borderTopColor: theme.glassBorder },
              bottomChromeStyle,
            ]}
            pointerEvents={chrome ? 'box-none' : 'none'}
            accessibilityElementsHidden={!chrome}
            importantForAccessibility={chrome ? 'auto' : 'no-hide-descendants'}
          >
            {videoPage ? (
              <Animated.View style={controlsStyle} pointerEvents={controlsShown ? 'auto' : 'none'}>
                <VideoControls controller={currentController} theme={theme} onMuted={setMuted} onInteract={bumpControls} />
              </Animated.View>
            ) : null}
            {caption ? (
              <Text style={[styles.caption, { color: theme.textPrimary }]} numberOfLines={6}>
                {caption}
              </Text>
            ) : null}
            {senderName || fileSize ? (
              <Text style={[styles.meta, { color: theme.textSecondary }]} numberOfLines={1}>
                {[senderName, sizeLabel(fileSize)].filter(Boolean).join(' · ')}
              </Text>
            ) : null}
          </Animated.View>
        ) : null}
      </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

/** Публичный вход: index == null → ничего не рендерим. */
export function MediaViewer({ items, index, onClose, chatTitle, originRect }: MediaViewerProps) {
  if (index == null || !items.length) return null;
  const initial = Math.max(0, Math.min(index, items.length - 1));
  return (
    <MediaViewerModal
      key={`mv-${initial}`}
      items={items}
      initialIndex={initial}
      originRect={originRect}
      onClose={onClose}
      chatTitle={chatTitle}
    />
  );
}

/* --------------------------------------------------------------- хост чата */

/**
 * Собирает плоский список медиа чата в хронологическом порядке.
 * Мультифайловое сообщение раскладывается по файлам с id `messageId#index` —
 * ровно те же id, что отдают пузырь и альбом при открытии.
 */
export function collectViewerItems(
  messages: readonly ViewMessage[],
  avatarFor?: (username: string) => AvatarInfo | null | undefined,
): MediaViewerItem[] {
  const out: MediaViewerItem[] = [];
  for (const m of messages) {
    if (m.kind !== 'media') continue;
    // Отложенные ещё не отправлены: у них нет серверного объекта, просмотр не откроется.
    if (m.scheduledId) continue;
    const files = m.files?.length ? m.files : m.file ? [m.file] : [];
    files.forEach((f, idx) => {
      const mime = (f.mime ?? '').toLowerCase();
      const video = isVideoMime(mime);
      const image = isImageMime(mime) || (!video && Boolean(m.localPreview));
      if (!video && !image) return;
      // Мультифайловое сообщение: у элемента свой файл, openMessageFile читает
      // именно message.file, поэтому даём синтетическую копию с нужным файлом.
      // localPreview принадлежит только первому файлу — иначе второй показал бы чужой кадр.
      const message =
        files.length > 1
          ? { ...m, file: f, files: undefined, localPreview: idx === 0 ? m.localPreview : undefined }
          : m;
      out.push({
        id: files.length > 1 ? mediaViewerItemId(m.id, idx) : m.id,
        kind: video ? 'video' : 'image',
        uri: idx === 0 ? m.localPreview : undefined,
        message,
        file: f,
        senderName: m.senderUsername,
        avatar: avatarFor?.(m.senderUsername) ?? null,
        caption: m.caption || m.text || '',
        createdAt: m.createdAt,
        blur: f.blur,
      });
    });
  }
  return out;
}

/**
 * Хост просмотрщика на экране чата: пузыри открывают его по id через шину,
 * а список всех медиа берётся из сообщений чата, поэтому листание идёт по всему
 * чату, а не по одному пузырю.
 */
export function MediaViewerHost({
  messages,
  chatTitle,
  avatarFor,
}: {
  messages: readonly ViewMessage[];
  chatTitle?: string;
  avatarFor?: (username: string) => AvatarInfo | null | undefined;
}) {
  const entries = React.useMemo(() => collectViewerItems(messages, avatarFor), [messages, avatarFor]);
  const idsRef = React.useRef(new Set<string>());
  idsRef.current = new Set(entries.map((e) => e.id));
  const [opened, setOpened] = React.useState<{ id: string; uri?: string; rect?: MediaViewerRect; nonce: number } | null>(null);

  React.useEffect(() => {
    registerMediaViewerHost({
      canOpen: (id) => idsRef.current.has(id),
      open: (req: MediaViewerOpen) => setOpened({ id: req.id, uri: req.uri, rect: req.rect, nonce: Date.now() }),
    });
    return () => registerMediaViewerHost(null);
  }, []);

  const index = opened ? entries.findIndex((e) => e.id === opened.id) : -1;
  const items = React.useMemo(() => {
    if (!opened?.uri || index < 0) return entries;
    return entries.map((e, i) => (i === index ? { ...e, uri: opened.uri } : e));
  }, [entries, index, opened?.uri]);

  return (
    <MediaViewer
      key={opened?.nonce ?? 'closed'}
      items={items}
      index={opened && index >= 0 ? index : null}
      originRect={opened?.rect ?? null}
      onClose={() => setOpened(null)}
      chatTitle={chatTitle}
    />
  );
}

/* --------------------------------------------------------------- стили */

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  center: { alignItems: 'center', justifyContent: 'center' },
  loadBadge: { alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.55)' },
  loadLabel: { color: '#fff', fontSize: 13, fontWeight: '600' },
  errText: { marginTop: 8, fontSize: 14, fontWeight: '600' },
  retryBtn: { marginTop: 12, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 9, borderRadius: 999 },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  roundBtn: { width: 42, height: 42, borderRadius: 21, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center' },
  topName: { fontSize: 14.5, fontWeight: '700' },
  topDate: { fontSize: 11.5, marginTop: 1 },
  counter: { fontSize: 12.5, fontWeight: '600', fontVariant: ['tabular-nums'] as never },
  saveBtn: {
    minWidth: 38,
    height: 38,
    borderRadius: 19,
    paddingHorizontal: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  savePct: { fontSize: 10.5, fontWeight: '700', fontVariant: ['tabular-nums'] as never },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  caption: { fontSize: 14.5, lineHeight: 20, fontWeight: '500' },
  meta: { fontSize: 11.5, fontWeight: '500' },
  controlsRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  ctrlBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  timeText: { fontSize: 11, fontVariant: ['tabular-nums'] as never, minWidth: 34, textAlign: 'center' },
  seekTouch: { flex: 1, height: 30, justifyContent: 'center' },
  seekTrack: { height: 4, borderRadius: 2, overflow: 'hidden' },
  seekFill: { height: 4, borderRadius: 2 },
  seekDot: { position: 'absolute', top: 12, width: 6, height: 6, borderRadius: 3, marginLeft: -3 },
  filmstripWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 56,
    justifyContent: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  filmstrip: { flexGrow: 0 },
  filmItem: {
    width: FILM_SIZE,
    height: FILM_SIZE,
    marginRight: FILM_GAP,
    borderRadius: 9,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  filmPlay: {
    position: 'absolute',
    right: 3,
    bottom: 3,
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.62)',
  },
});
