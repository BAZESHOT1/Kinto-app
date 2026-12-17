/**
 * Шумоподавление на iOS/Android: встроенный в нативный WebRTC (noiseSuppression + echoCancellation + AGC,
 * включаются в audioCaptureDefaults комнаты по режиму из audioPrefs). RNNoise сюда не ставится: это
 * AudioWorklet браузера, в react-native его нет, а PCM-путь kMesh чистится отдельно (noiseControl.ts).
 * Krisp недоступен: он проприетарный и требует LiveKit Cloud.
 */
import type { TrackProcessor, Track } from 'livekit-client';

export function createNoiseProcessor(): TrackProcessor<Track.Kind.Audio> | null {
  return null;
}
