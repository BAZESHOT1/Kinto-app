/**
 * Шумоподавление на iOS/Android: встроенный в нативный WebRTC (noiseSuppression + echoCancellation + AGC,
 * включаются в audioCaptureDefaults комнаты по режиму из audioPrefs). RNNoise сюда не ставится: это
 * AudioWorklet браузера, в react-native его нет, а PCM-путь kMesh чистится отдельно (noiseControl.ts).
 * Режим «Нейросеть» на телефоне пока означает WebRTC APM: DeepFilterNet3 требует нативного рантайма
 * (ONNX Runtime Mobile / LiteRT) - план и текущее состояние описаны в neuralDenoise.native.ts.
 */
import type { TrackProcessor, Track } from 'livekit-client';

export function createNoiseProcessor(): TrackProcessor<Track.Kind.Audio> | null {
  return null;
}
