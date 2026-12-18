/**
 * Общая часть нейросетевого шумодава звонка для web и native (состояние загрузки, метаданные).
 *
 * Отдельный файл, как captionsShared.ts: платформенные neuralDenoise.web.ts / neuralDenoise.native.ts
 * не могут импортировать сами себя через './neuralDenoise' - Metro подставил бы ту же платформенную
 * версию, и получился бы циклический импорт.
 */
import { create } from 'zustand';

export type NeuralBackend = 'deepfilternet' | 'webrtc';
export type NeuralStatus = 'idle' | 'loading' | 'ready' | 'error';

type NeuralState = {
  status: NeuralStatus;
  backend: NeuralBackend | null;
  /** Подробность для листа «Звук звонка»: причина ошибки, перегрузки или готовности. */
  detail: string;
  /** Сколько заняла загрузка модели, мс (диагностика). */
  loadMs: number | null;
  set: (patch: Partial<Pick<NeuralState, 'status' | 'backend' | 'detail' | 'loadMs'>>) => void;
  reset: () => void;
};

export const useNeuralDenoise = create<NeuralState>((set) => ({
  status: 'idle',
  backend: null,
  detail: '',
  loadMs: null,
  set: (patch) => set(patch),
  reset: () => set({ status: 'idle', backend: null, detail: '', loadMs: null }),
}));

/**
 * Готовый узел обработки микрофона. На web - AudioWorkletNode DeepFilterNet3,
 * на native реализации пока нет (createNeuralDenoiseNode возвращает null).
 */
export type NeuralDenoiseHandle = {
  node: AudioNode;
  ready: Promise<void>;
  dispose: () => void;
};

/** Метаданные модели: показываются в настройках и описаны в базе знаний. */
export const NEURAL_MODEL = {
  name: 'DeepFilterNet3',
  author: 'Hendrik Schröter и участники DeepFilterNet',
  license: 'MIT / Apache-2.0 (на выбор)',
  sampleRate: 48000,
  /** Размер модели (tar.gz) и WASM-рантайма на CDN: ~22 МБ при первом включении. */
  modelBytes: 7_983_136,
  wasmBytes: 14_643_565,
  /** Задержка цепочки: модель 30 мс + перекадровка 10,7 мс + паузный гейт 20 мс + свой AudioContext ~21 мс. */
  latencyMs: 82,
} as const;

/** Текст состояния для листа «Звук звонка». */
export function neuralStatusText(status: NeuralStatus, detail: string, loadMs: number | null): string {
  if (status === 'loading') return 'Загрузка нейромодели… (~22 МБ один раз, дальше из кэша)';
  if (status === 'ready') return `DeepFilterNet3 готова${loadMs ? ` · ${(loadMs / 1000).toFixed(1)} с` : ''}`;
  if (status === 'error') return `Нейросеть недоступна, работает обычный шумодав${detail ? `: ${detail}` : ''}`;
  return 'Нейросеть загрузится при включении режима';
}
