/**
 * Отрисовка видеотрека камеры на web: LiveKit-трек привязывается к обычному <video>.
 * Нативный вариант (RTCView) лежит в CallVideoView.native.tsx.
 */
import React from 'react';
import type { CallVideoTrackInfo } from './room';

export function CallVideoView({
  info,
  mirror = false,
  objectFit = 'cover',
}: {
  info: CallVideoTrackInfo;
  /** Зеркалим превью фронтальной камеры (как в iOS). */
  mirror?: boolean;
  objectFit?: 'cover' | 'contain';
}) {
  const ref = React.useRef<HTMLVideoElement | null>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    // attach отвечает за воспроизведение трека; streamKey меняется при смене камеры.
    info.track.attach(el);
    void el.play?.().catch(() => undefined);
    return () => {
      info.track.detach(el);
    };
  }, [info.track, info.streamKey]);
  return React.createElement('video', {
    ref,
    autoPlay: true,
    playsInline: true,
    muted: true,
    style: {
      width: '100%',
      height: '100%',
      objectFit,
      transform: mirror ? 'scaleX(-1)' : undefined,
      backgroundColor: '#07070C',
    },
  });
}
