/**
 * Видеоплеер просмотрщика на native: expo-av Video без нативных контролов.
 * Панель управления живёт в хроме MediaViewer и общается с плеером через
 * MediaVideoController (статус + команды). Позиция запоминается по resumeKey:
 * свайп на соседнюю страницу ставит видео на паузу, возврат продолжает с места.
 *
 * О стриминге: `uri` здесь всегда ЛОКАЛЬНЫЙ (file://) и появляется только после
 * полной расшифровки файла. Файл шифруется одним AES-GCM блоком, поэтому
 * расшифровать «по кускам» и отдать в плеер по мере скачивания нельзя без
 * смены формата шифрования. Реально возможное без новых зависимостей:
 * скачивание начинается сразу при открытии страницы (MediaViewer/VideoPage),
 * показывается прогресс, а воспроизведение стартует, как только файл готов.
 */
import React from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { Audio, ResizeMode, Video, type AVPlaybackStatus } from 'expo-av';
import type { MediaVideoController, MediaVideoPaneProps, MediaVideoStatus } from './videoTypes';

/** Позиции просмотра между страницами/открытиями (лёгкий модульный кэш). */
const resumePositions = new Map<string, number>();

const INITIAL_STATUS: MediaVideoStatus = {
  loaded: false,
  playing: false,
  position: 0,
  duration: 0,
  muted: false,
  buffering: true,
  error: false,
};

export function MediaVideoPane({ uri, resumeKey, active, autoplay, muted, onController, onMutedChange, onError, style }: MediaVideoPaneProps) {
  const videoRef = React.useRef<Video>(null);
  const statusRef = React.useRef<MediaVideoStatus>({ ...INITIAL_STATUS, muted });
  const listenersRef = React.useRef<Set<() => void>>(new Set());
  const resumedRef = React.useRef(false);
  const wantsPlayRef = React.useRef(false);
  const [ready, setReady] = React.useState(false);
  const activeRef = React.useRef(active);
  activeRef.current = active;
  const autoplayRef = React.useRef(autoplay);
  autoplayRef.current = autoplay;
  const resumeKeyRef = React.useRef(resumeKey);
  resumeKeyRef.current = resumeKey;
  const onErrorRef = React.useRef(onError);
  onErrorRef.current = onError;

  const emit = React.useCallback(() => listenersRef.current.forEach((l) => l()), []);
  const patchStatus = React.useCallback(
    (patch: Partial<MediaVideoStatus>) => {
      statusRef.current = { ...statusRef.current, ...patch };
      emit();
    },
    [emit],
  );

  const controller = React.useMemo<MediaVideoController>(
    () => ({
      getStatus: () => statusRef.current,
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
      play: () => {
        if (!statusRef.current.loaded) {
          wantsPlayRef.current = true;
          return;
        }
        void videoRef.current?.playAsync().catch(() => undefined);
      },
      pause: () => {
        wantsPlayRef.current = false;
        void videoRef.current?.pauseAsync().catch(() => undefined);
      },
      toggle: () => {
        if (statusRef.current.playing) {
          wantsPlayRef.current = false;
          void videoRef.current?.pauseAsync().catch(() => undefined);
        } else if (!statusRef.current.loaded) {
          wantsPlayRef.current = true;
        } else {
          void videoRef.current?.playAsync().catch(() => undefined);
        }
      },
      seek: (sec) => {
        const target = Math.max(0, sec);
        void videoRef.current?.setPositionAsync(target * 1000).catch(() => undefined);
        patchStatus({ position: target });
      },
      setMuted: (next) => {
        void videoRef.current?.setIsMutedAsync(next).catch(() => undefined);
        patchStatus({ muted: next });
      },
    }),
    [patchStatus],
  );

  // Регистрация контроллера для хрома: колбэк через ref, чтобы не пересоздавать эффект.
  const onControllerRef = React.useRef(onController);
  onControllerRef.current = onController;
  React.useEffect(() => {
    onControllerRef.current(controller);
    return () => onControllerRef.current(null);
  }, [controller]);

  const onPlaybackStatusUpdate = React.useCallback(
    (s: AVPlaybackStatus) => {
      if (!s.isLoaded) {
        if ('error' in s && s.error) {
          patchStatus({ loaded: false, buffering: false, error: true });
          onErrorRef.current?.();
        }
        return;
      }
      const position = (s.positionMillis ?? 0) / 1000;
      const duration = (s.durationMillis ?? 0) / 1000;
      const key = resumeKeyRef.current;
      if (position > 0.5) resumePositions.set(key, position);
      patchStatus({
        loaded: true,
        playing: Boolean(s.isPlaying),
        position,
        duration,
        muted: Boolean(s.isMuted),
        buffering: Boolean(s.isBuffering),
        error: false,
      });
      if (!ready) setReady(true);
      if (wantsPlayRef.current) {
        wantsPlayRef.current = false;
        void videoRef.current?.playAsync().catch(() => undefined);
      }
      // Первый кадр: продолжаем с сохранённой позиции (если она не в самом конце).
      const saved = resumePositions.get(key);
      if (!resumedRef.current && saved && saved > 1 && (!duration || saved < duration - 1)) {
        resumedRef.current = true;
        void videoRef.current?.setPositionAsync(saved * 1000).catch(() => undefined);
      }
      if (s.didJustFinish) {
        resumePositions.delete(key);
        void videoRef.current?.setPositionAsync(0).catch(() => undefined);
        patchStatus({ playing: false, position: 0 });
      }
    },
    [patchStatus, ready],
  );

  // Автовоспроизведение активной страницы и пауза при уходе на соседнюю.
  React.useEffect(() => {
    if (active && autoplay) {
      if (ready) void videoRef.current?.playAsync().catch(() => undefined);
    } else {
      void videoRef.current?.pauseAsync().catch(() => undefined);
      const pos = statusRef.current.position;
      if (pos > 0.5) resumePositions.set(resumeKey, pos);
    }
  }, [active, autoplay, ready, resumeKey]);

  React.useEffect(() => {
    void videoRef.current?.setIsMutedAsync(muted).catch(() => undefined);
  }, [muted]);

  // Фон/блокировка экрана: видео не должно играть в фоне (фокус звука).
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') void videoRef.current?.pauseAsync().catch(() => undefined);
    });
    return () => sub.remove();
  }, []);

  // Аудио-сессия: как у голосовых сообщений, тихий режим iOS не глушит видео.
  React.useEffect(() => {
    void Audio.setAudioModeAsync({ playsInSilentModeIOS: true, allowsRecordingIOS: false, shouldDuckAndroid: false, staysActiveInBackground: false }).catch(() => undefined);
  }, []);

  // Уходим со страницы/закрываем просмотрщик: не теряем позицию и освобождаем звук.
  React.useEffect(
    () => () => {
      const pos = statusRef.current.position;
      if (pos > 0.5) resumePositions.set(resumeKeyRef.current, pos);
      const v = videoRef.current;
      if (v) {
        void v.pauseAsync().catch(() => undefined);
        void v.unloadAsync().catch(() => undefined);
      }
    },
    [],
  );

  return (
    <View style={[StyleSheet.absoluteFill, style as never]}>
      <Video
        ref={videoRef}
        source={{ uri }}
        style={StyleSheet.absoluteFill}
        resizeMode={ResizeMode.CONTAIN}
        useNativeControls={false}
        shouldPlay={false}
        isMuted={muted}
        isLooping={false}
        progressUpdateIntervalMillis={250}
        onPlaybackStatusUpdate={onPlaybackStatusUpdate}
      />
    </View>
  );
}
