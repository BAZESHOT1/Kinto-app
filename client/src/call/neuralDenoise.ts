/**
 * Нейросетевое шумоподавление звонка: точка входа для общего кода и typecheck.
 *
 * Платформенные реализации перекрывают этот файл в сборке Metro:
 *  - web/Windows - neuralDenoise.web.ts (DeepFilterNet3 в AudioWorklet);
 *  - iOS/Android - neuralDenoise.native.ts (нейромодели пока нет: WebRTC APM и спектральный шумодав kMesh).
 *
 * Что реально работает на платформах:
 *  - web/Windows (браузерная оболочка): DeepFilterNet3 - открытая полноспектральная нейросеть
 *    48 кГц (ERB-маска + deep filter, MIT/Apache-2.0). Модель и WASM грузятся лениво с CDN
 *    при первом включении режима «Нейросеть» и кэшируются браузером;
 *  - iOS/Android: нейромодели пока нет - нужен нативный рантайм (ONNX Runtime Mobile или
 *    LiteRT/TFLite) с моделью; сейчас работают системный шумодав WebRTC (APM, режим voiceChat)
 *    и спектральный шумодав kMesh (см. noiseControl.ts).
 */
export { NEURAL_MODEL, neuralStatusText, useNeuralDenoise } from './neuralDenoiseShared';
export type { NeuralBackend, NeuralDenoiseHandle, NeuralStatus } from './neuralDenoiseShared';

/** Доступен ли режим «Нейросеть» на этой платформе (перекрывается в .web/.native). */
export const NEURAL_MODE_AVAILABLE = false;

/** Честная подсказка для платформы, где нейромодели нет. */
export const NEURAL_MODE_HINT =
  'На телефоне нейросеть пока недоступна: работает системный шумодав WebRTC, а в kMesh-звонках - спектральный шумодав приложения.';

/** Заглушка для typecheck: платформенные файлы перекрывают её в сборке Metro. */
export function createNeuralDenoiseNode(_ctx: BaseAudioContext): Promise<import('./neuralDenoiseShared').NeuralDenoiseHandle | null> {
  return Promise.resolve(null);
}
