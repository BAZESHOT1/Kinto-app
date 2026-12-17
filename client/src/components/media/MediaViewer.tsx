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
import type { ViewMessage } from '../../data/messaging';
import { getCachedMediaUri, loadMediaUri } from '../chat/mediaCache';
import { useDataSaverActive } from '../../data/dataSaver';
import { preloadUris } from '../../utils/imagePreload';
import { stopVoice } from '../chat/voicePlayback';
import type { AvatarInfo } from '../../data/api';
import { MediaVideoPane } from './MediaVideoPane';
import { prepareVideoSource } from './videoSource';
import type { MediaVideoController, MediaVideoStatus } from './videoTypes';
import { registerMediaViewerHost, mediaViewerItemId, type MediaViewerOpen } from './mediaViewerBus';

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
}

const MAX_ZOOM = 5;
const DOUBLE_TAP_ZOOM = 2.5;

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
        <ActivityIndicator color="#fff" />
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
  onClose,
  reduced,
}: {
  enabled: boolean;
  height: number;
  dismissY: SharedValue<number>;
  dismissProgress: SharedValue<number>;
  onClose: () => void;
  reduced: boolean;
}) {
  const closeRef = React.useRef(onClose);
  closeRef.current = onClose;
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
          if (e.translationY > 110 || e.velocityY > 900) {
            const cfg = { duration: reduced ? 0 : 160 };
            dismissY.value = withTiming(height, cfg, (finished) => {
              if (finished) runOnJS(closeRef.current)();
            });
            dismissProgress.value = withTiming(1, cfg);
          } else {
            back();
          }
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
      const maxX = (contentW * (s - 1)) / 2;
      const maxY = (contentH * (s - 1)) / 2;
      tx.value = Math.min(maxX, Math.max(-maxX, tx.value));
      ty.value = Math.min(maxY, Math.max(-maxY, ty.value));
    },
    [contentH, contentW, tx, ty],
  );

  const pinch = React.useMemo(
    () =>
      Gesture.Pinch()
        .onStart((e) => {
          startScale.value = scale.value;
          startTx.value = tx.value;
          startTy.value = ty.value;
          focalX.value = e.focalX;
          focalY.value = e.focalY;
        })
        .onUpdate((e) => {
          const next = Math.min(MAX_ZOOM, Math.max(1, startScale.value * e.scale));
          const k = next / startScale.value;
          scale.value = next;
          tx.value = e.focalX - width / 2 - (focalX.value - width / 2 - startTx.value) * k;
          ty.value = e.focalY - height / 2 - (focalY.value - height / 2 - startTy.value) * k;
        })
        .onEnd(() => {
          if (scale.value <= 1.03) {
            const cfg = reduced ? { duration: 0 } : { duration: 160 };
            scale.value = withTiming(1, cfg);
            tx.value = withTiming(0, cfg);
            ty.value = withTiming(0, cfg);
            runOnJS(reportZoom)(false);
          } else {
            clampTranslation(scale.value);
            runOnJS(reportZoom)(true);
          }
        }),
    [clampTranslation, focalX, focalY, height, reduced, reportZoom, scale, startScale, startTx, startTy, tx, ty, width],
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

  const dismissPan = useDismissGesture({ enabled: !zoomed, height, dismissY, dismissProgress, onClose, reduced });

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
            scale.value = withTiming(s, cfg);
            tx.value = withTiming((e.x - width / 2) * (1 - s), cfg);
            ty.value = withTiming((e.y - height / 2) * (1 - s), cfg);
            runOnJS(reportZoom)(true);
          }
        }),
    [height, reduced, reportZoom, scale, tx, ty, width],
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

  return (
    <Animated.View style={[{ width, height }, pageStyle]}>
      <GestureDetector gesture={gesture}>
        <View style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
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
                onError={() => setFailed(true)}
              />
            ) : null}
          </Animated.View>
        </View>
      </GestureDetector>
      {!uri && loading ? (
        <LoadingOverlay
          blur={item.blur}
          progress={progress}
          label={progress != null ? `Загрузка… ${Math.round(progress * 100)}%` : 'Загрузка…'}
          reduced={reduced}
        />
      ) : null}
      {failed ? (
        <ErrorOverlay
          text="Не удалось открыть фото"
          onRetry={() => {
            setFailed(false);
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
        videoSourceCache.set(currentId, next);
        if (alive) setUri(next);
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

  const dismissPan = useDismissGesture({ enabled: true, height, dismissY, dismissProgress, onClose, reduced });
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

/* --------------------------------------------------------------- модальный просмотрщик */

function MediaViewerModal({
  items,
  initialIndex,
  onClose,
  chatTitle,
}: {
  items: MediaViewerItem[];
  initialIndex: number;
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

  const dismissY = useSharedValue(0);
  const dismissProgress = useSharedValue(0);

  /* --- анимации открытия/закрытия и хрома --------------------------------- */
  // Open: лёгкий spring scale 0.9→1 + fade. Close: короткий тайминг в обратную
  // сторону, onClose вызывается после завершения. Reduced motion — мгновенно.
  const openProgress = useSharedValue(reduced ? 1 : 0);
  const closingRef = React.useRef(false);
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
  const requestClose = React.useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (reduced) {
      onClose();
      return;
    }
    openProgress.value = withTiming(0, { duration: motion.quick.duration }, (finished) => {
      if (finished) runOnJS(onClose)();
    });
  }, [onClose, openProgress, reduced]);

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

  // Соседние фото греем через общий LRU (видео не трогаем: тяжёлое).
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

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: openProgress.value * (1 - dismissProgress.value * 0.9),
  }));
  const pagerDismissStyle = useAnimatedStyle(() => ({
    opacity: openProgress.value,
    transform: [
      { translateY: dismissY.value },
      { scale: (1 - dismissProgress.value * 0.16) * (0.9 + 0.1 * openProgress.value) },
    ],
  }));
  const topChromeStyle = useAnimatedStyle(() => ({
    opacity: openProgress.value * chromeProgress.value * (1 - dismissProgress.value),
    transform: [{ translateY: dismissProgress.value * 28 - (1 - chromeProgress.value) * 16 }],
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
            onClose={onClose}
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
            onClose={onClose}
            onTap={onMediaTap}
            onZoom={onZoom}
          />
        )}
      </View>
    ),
    [current, dismissProgress, dismissY, height, muted, onClose, onController, onMediaTap, onZoom, reduced, saver, width],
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
      (hasBottomContent ? 1 : controlsProgress.value),
    transform: [{ translateY: dismissProgress.value * 28 + (1 - chromeProgress.value) * 16 }],
  }));

  return (
    <Modal
      visible
      transparent
      animationType={reduced ? 'none' : 'fade'}
      onRequestClose={requestClose}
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
            onPress={requestClose}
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
        </Animated.View>

        {/* Нижний хром: контролы видео (гаснут отдельно), подпись, мета. */}
        {hasBottomChrome ? (
          <Animated.View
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
export function MediaViewer({ items, index, onClose, chatTitle }: MediaViewerProps) {
  if (index == null || !items.length) return null;
  const initial = Math.max(0, Math.min(index, items.length - 1));
  return <MediaViewerModal key={`mv-${initial}`} items={items} initialIndex={initial} onClose={onClose} chatTitle={chatTitle} />;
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
  const [opened, setOpened] = React.useState<{ id: string; uri?: string; nonce: number } | null>(null);

  React.useEffect(() => {
    registerMediaViewerHost({
      canOpen: (id) => idsRef.current.has(id),
      open: (req: MediaViewerOpen) => setOpened({ id: req.id, uri: req.uri, nonce: Date.now() }),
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
});
