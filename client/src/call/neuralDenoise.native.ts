/**
 * Нейросетевое шумоподавление звонка на iOS/Android.
 *
 * Сейчас нейромодели здесь нет: в мобильной сборке нет ни ONNX Runtime, ни LiteRT,
 * а WASM-AudioWorklet (как на web) в Hermes не работает. Поэтому режим «Нейросеть»
 * в интерфейсе выключен, а звонок использует лучшее из доступного:
 *  - WebRTC APM из @livekit/react-native-webrtc: noiseSuppression + echoCancellation +
 *    high-pass + AGC (включаются ограничениями микрофона в room.ts, режим AVAudioSession
 *    voiceChat на iOS);
 *  - в kMesh-звонках - винеровский статистический шумодав приложения перед кодеком (noiseControl.ts).
 *
 * Чтобы включить DeepFilterNet3 на телефоне, нужен нативный модуль инференса, например
 * onnxruntime-react-native или react-native-fast-tflite, и модель в его формате:
 *  - ONNX: DeepFilterNet3-ONNX (soniqo/DeepFilterNet3-ONNX, MIT) + DSP-обвязка
 *    (STFT 960/480, ERB-банк, deep filter) на JS или C++;
 *  - TFLite: конвертация той же модели в TFLite для LiteRT.
 * Ориентир по объёму: нативный модуль + DSP-обвязка + проверка на устройстве - 1-2 недели.
 */
import type { NeuralDenoiseHandle } from './neuralDenoiseShared';

export { NEURAL_MODEL, neuralStatusText, useNeuralDenoise } from './neuralDenoiseShared';

export const NEURAL_MODE_AVAILABLE = false;

export const NEURAL_MODE_HINT =
  'На телефоне нейросеть пока недоступна: работает системный шумодав WebRTC, а в kMesh-звонках - винеровский шумодав приложения. Для DeepFilterNet нужен нативный рантайм (ONNX Runtime Mobile или LiteRT).';

/** На телефоне нейроузла нет: звонок остаётся на WebRTC APM и спектральном шумодаве. */
export function createNeuralDenoiseNode(): Promise<NeuralDenoiseHandle | null> {
  return Promise.resolve(null);
}
