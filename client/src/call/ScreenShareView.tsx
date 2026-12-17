/**
 * Просмотр демонстрации экрана на web: LiveKit-трек привязывается к обычному <video>.
 * Нативный вариант (RTCView) лежит в ScreenShareView.native.tsx.
 */
import React from 'react';
import type { ScreenShareTrackInfo } from './room';

export function ScreenShareView({ info }: { info: ScreenShareTrackInfo }) {
  const ref = React.useRef<HTMLVideoElement | null>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    el.srcObject = new MediaStream([info.track]);
    void el.play().catch(() => undefined);
    return () => {
      el.srcObject = null;
    };
  }, [info.track]);
  return React.createElement('video', {
    ref,
    autoPlay: true,
    playsInline: true,
    muted: true,
    style: { width: '100%', height: '100%', objectFit: 'contain', backgroundColor: '#07070C' },
  });
}
