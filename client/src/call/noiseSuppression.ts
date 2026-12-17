/**
 * Шумоподавление на iOS/Android: встроенный в нативный WebRTC (noiseSuppression + echoCancellation + AGC,
 * включаются в audioCaptureDefaults комнаты по режиму из audioPrefs). Krisp недоступен: он проприетарный
 * и требует LiveKit Cloud. Для kMesh-пути (без WebRTC) шумодав считается в JS до кодека — см. noiseControl.ts.
 */
import type { TrackProcessor, Track } from 'livekit-client';

export function createNoiseProcessor(): TrackProcessor<Track.Kind.Audio> | null {
  return null;
}
