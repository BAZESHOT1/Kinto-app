/**
 * Отрисовка видеотрека камеры на iOS/Android: RTCView из react-native-webrtc рисует
 * нативный видеопоток по URL MediaStream (его выдаёт room.ts).
 */
import React from 'react';
import { RTCView } from '@livekit/react-native-webrtc';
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
  return (
    <RTCView
      streamURL={info.streamUrl}
      objectFit={objectFit}
      mirror={mirror}
      zOrder={info.local ? 1 : 0}
      style={{ width: '100%', height: '100%' }}
    />
  );
}
