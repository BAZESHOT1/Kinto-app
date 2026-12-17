/**
 * Просмотр демонстрации экрана на iOS/Android: RTCView рисует видеопоток по URL
 * MediaStream, который room.ts кладёт в ScreenShareTrackInfo.streamUrl.
 */
import React from 'react';
import { RTCView } from '@livekit/react-native-webrtc';
import type { ScreenShareTrackInfo } from './room';

export function ScreenShareView({ info }: { info: ScreenShareTrackInfo }) {
  // Поток ещё не готов (нет reactTag) — пусть лучше будет пусто, чем чёрный блок.
  if (!info.streamUrl) return null;
  return (
    <RTCView
      streamURL={info.streamUrl}
      objectFit="contain"
      zOrder={info.local ? 1 : 0}
      style={{ width: '100%', height: '100%' }}
    />
  );
}
