/**
 * Видеоплеер просмотрщика на web: обычный <video> с нашими контролами из хрома.
 * Автоплей со звуком браузер может запретить — тогда первый запуск делаем
 * беззвучным и сообщаем наверх onMutedChange (пользователь включит звук сам).
 *
 * О стриминге: `src` — blob URL уже расшифрованного целиком файла (один
 * AES-GCM блок, частичная расшифровка невозможна). MediaSource с
 * почанковым decrypt потребовал бы смены формата шифрования на сервере.
 * Без новых зависимостей честный максимум: скачивание стартует при открытии,
 * прогресс виден, <video preload="auto"> буферизует готовый blob, играем сразу
 * после готовности.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { MediaVideoController, MediaVideoPaneProps, MediaVideoStatus } from './videoTypes';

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
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const statusRef = React.useRef<MediaVideoStatus>({ ...INITIAL_STATUS, muted });
  const listenersRef = React.useRef<Set<() => void>>(new Set());
  const resumedRef = React.useRef(false);
  const onMutedChangeRef = React.useRef(onMutedChange);
  onMutedChangeRef.current = onMutedChange;
  const onErrorRef = React.useRef(onError);
  onErrorRef.current = onError;
  const resumeKeyRef = React.useRef(resumeKey);
  resumeKeyRef.current = resumeKey;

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
        const v = videoRef.current;
        if (v) void v.play().catch(() => undefined);
      },
      pause: () => {
        videoRef.current?.pause();
      },
      toggle: () => {
        const v = videoRef.current;
        if (!v) return;
        if (v.paused) void v.play().catch(() => undefined);
        else v.pause();
      },
      seek: (sec) => {
        const v = videoRef.current;
        if (!v) return;
        const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : sec;
        const target = Math.max(0, Math.min(sec, dur));
        try {
          v.currentTime = target;
        } catch {
          /* метаданные ещё не готовы */
        }
        patchStatus({ position: target });
      },
      setMuted: (next) => {
        const v = videoRef.current;
        if (v) v.muted = next;
        patchStatus({ muted: next });
        onMutedChangeRef.current?.(next);
      },
    }),
    [patchStatus],
  );

  const onControllerRef = React.useRef(onController);
  onControllerRef.current = onController;
  React.useEffect(() => {
    onControllerRef.current(controller);
    return () => onControllerRef.current(null);
  }, [controller]);

  React.useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (!active) {
      v.pause();
      if (v.currentTime > 0.5) resumePositions.set(resumeKey, v.currentTime);
      return;
    }
    if (!autoplay) return;
    v.muted = muted;
    void v
      .play()
      .catch(() => {
        // Браузер запретил звук: беззвучный автоплей разрешён, состояние mute синхронизируем.
        v.muted = true;
        patchStatus({ muted: true });
        onMutedChangeRef.current?.(true);
        void v.play().catch(() => undefined);
      });
    // muted намеренно не в зависимостях: смена mute не должна перезапускать play.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, autoplay, uri]);

  React.useEffect(() => {
    const v = videoRef.current;
    if (v) v.muted = muted;
    patchStatus({ muted });
  }, [muted, patchStatus]);

  React.useEffect(
    () => () => {
      const v = videoRef.current;
      if (!v) return;
      if (v.currentTime > 0.5) resumePositions.set(resumeKeyRef.current, v.currentTime);
      v.pause();
    },
    [],
  );

  const videoProps = {
    src: uri,
    playsInline: true,
    muted,
    preload: 'auto' as const,
    style: { width: '100%', height: '100%', objectFit: 'contain' as const, backgroundColor: '#000', display: 'block' },
    ref: (el: HTMLVideoElement | null) => {
      videoRef.current = el;
    },
    onLoadedMetadata: () => {
      const v = videoRef.current;
      if (!v) return;
      const saved = resumePositions.get(resumeKeyRef.current);
      if (!resumedRef.current && saved && saved > 1 && saved < v.duration - 1) {
        resumedRef.current = true;
        try {
          v.currentTime = saved;
        } catch {
          /* ignore */
        }
      }
      patchStatus({ loaded: true, duration: v.duration || 0, buffering: false });
    },
    onTimeUpdate: () => {
      const v = videoRef.current;
      if (!v) return;
      if (v.currentTime > 0.5) resumePositions.set(resumeKeyRef.current, v.currentTime);
      patchStatus({ position: v.currentTime, duration: v.duration || 0 });
    },
    onPlay: () => patchStatus({ playing: true, buffering: false }),
    onPause: () => patchStatus({ playing: false }),
    onWaiting: () => patchStatus({ buffering: true }),
    onCanPlay: () => patchStatus({ buffering: false }),
    onPlaying: () => patchStatus({ buffering: false, playing: true }),
    onEnded: () => {
      resumePositions.delete(resumeKeyRef.current);
      patchStatus({ playing: false, position: 0 });
    },
    onError: () => {
      patchStatus({ error: true, loaded: false, buffering: false });
      onErrorRef.current?.();
    },
  };

  return <View style={[StyleSheet.absoluteFill, style as never]}>{React.createElement('video', videoProps)}</View>;
}
