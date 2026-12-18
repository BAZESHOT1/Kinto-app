/**
 * Шумоподавление на iOS/Android: встроенный в нативный WebRTC APM (high-pass + noiseSuppression +
 * echoCancellation + AGC, включаются в audioCaptureDefaults комнаты по режиму из audioPrefs).
 * RNNoise сюда не ставится: это AudioWorklet/WASM браузера, в Hermes его нет. Универсальный метод
 * на телефоне - APM, а PCM-путь kMesh дополнительно проходит полную JS-цепочку с винеровским
 * шумодавом (noiseControl.ts). Режим «Нейросеть» на телефоне пока означает APM: DeepFilterNet3
 * требует нативного рантайма (ONNX Runtime Mobile / LiteRT) - см. neuralDenoise.native.ts.
 */
import type { TrackProcessor, Track } from 'livekit-client';

export function createNoiseProcessor(): TrackProcessor<Track.Kind.Audio> | null {
  return null;
}
