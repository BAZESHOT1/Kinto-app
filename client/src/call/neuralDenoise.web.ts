/**
 * Нейросетевое шумоподавление звонка на web и Windows (браузерная оболочка).
 *
 * Движок - DeepFilterNet3: открытая полноспектральная нейросеть 48 кГц (ERB-гейны плюс
 * deep filter нижних частот). Она собрана в AudioWorklet библиотекой
 * @workadventure/noise-suppression (MIT), которая запускает официальный libDF через tract,
 * скомпилированный в WASM. Это тот же подход, что у WorkAdventure в продакшене: ONNX-экспорт
 * DeepFilterNet3 нельзя запустить в браузере потоково (у его графов нет входов/выходов для
 * состояния GRU), поэтому берём WASM-сборку libDF, где состоянием управляет tract.
 *
 * Загрузка ленивая, как у Whisper (captions.web.ts): модуль с CDN подключается инлайн-скриптом
 * (CSP без unsafe-eval), модель (~8 МБ) и WASM (~14,6 МБ) качаются только при первом включении
 * режима «Нейросеть» и дальше живут в HTTP-кэше. Любая ошибка загрузки не роняет звонок:
 * noiseSuppression.web.ts остаётся на RNNoise, а лист настроек показывает причину.
 */
import { NEURAL_MODEL, useNeuralDenoise, type NeuralDenoiseHandle } from './neuralDenoiseShared';

export { NEURAL_MODEL, neuralStatusText, useNeuralDenoise } from './neuralDenoiseShared';

/** На web нейросеть есть; текст нужен только для единообразия с native-версией. */
export const NEURAL_MODE_HINT = 'Нейросеть доступна в веб-версии и на Windows (браузерная оболочка).';

const DFN_PACKAGE = 'https://cdn.jsdelivr.net/npm/@workadventure/noise-suppression@0.2.0';
const DFN_MODULE_URL = `${DFN_PACKAGE}/dist/deepfilternet.js`;
const DFN_WORKLET_URL = `${DFN_PACKAGE}/dist/assets/deepfilternet-worklet-processor.js`;
const DFN_WASM_URL = `${DFN_PACKAGE}/dist/assets/deepfilternet/df_bg.wasm`;
const DFN_MODEL_URL = `${DFN_PACKAGE}/dist/assets/deepfilternet/DeepFilterNet3_onnx.tar.gz`;

const READY_EVENT = 'kinto-dfn-ready';
const ERROR_EVENT = 'kinto-dfn-error';
const LOAD_TIMEOUT_MS = 30_000;

type DfnHandle = { node: AudioWorkletNode; ready: Promise<unknown>; dispose: () => void };
type DfnModule = {
  DEEPFILTERNET_SAMPLE_RATE: number;
  createDeepFilterNetAudioWorklet: (ctx: AudioContext, options?: Record<string, unknown>) => Promise<DfnHandle>;
};

interface DfnGlobal {
  __kintoDeepFilter?: DfnModule;
  __kintoDeepFilterError?: string;
}

let modulePromise: Promise<DfnModule> | null = null;
/** Один DFN-узел на AudioContext: повторные вызовы при смене режима не пересоздают модель. */
const pending = new WeakMap<AudioContext, Promise<NeuralDenoiseHandle | null>>();

export const NEURAL_MODE_AVAILABLE = true;

function loadDfnModule(): Promise<DfnModule> {
  const g = globalThis as unknown as DfnGlobal;
  if (g.__kintoDeepFilter) return Promise.resolve(g.__kintoDeepFilter);
  if (modulePromise) return modulePromise;
  modulePromise = new Promise<DfnModule>((resolve, reject) => {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      reject(new Error('document is unavailable'));
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let script: HTMLScriptElement | null = null;
    const cleanup = () => {
      window.removeEventListener(READY_EVENT, onReady);
      window.removeEventListener(ERROR_EVENT, onError);
      if (timer !== undefined) clearTimeout(timer);
      script?.remove();
    };
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };
    const onReady = () => {
      const mod = g.__kintoDeepFilter;
      if (!mod || settled) return;
      settled = true;
      cleanup();
      resolve(mod);
    };
    const onError = () => fail(g.__kintoDeepFilterError || 'модуль DeepFilterNet не загрузился');
    timer = setTimeout(() => fail('таймаут загрузки модуля DeepFilterNet'), LOAD_TIMEOUT_MS);
    window.addEventListener(READY_EVENT, onReady);
    window.addEventListener(ERROR_EVENT, onError);
    script = document.createElement('script');
    script.type = 'module';
    script.textContent = [
      `import(${JSON.stringify(DFN_MODULE_URL)})`,
      `.then(function (m) { window.__kintoDeepFilter = m; window.dispatchEvent(new Event(${JSON.stringify(READY_EVENT)})); })`,
      `.catch(function (e) { window.__kintoDeepFilterError = String((e && e.message) || e); window.dispatchEvent(new Event(${JSON.stringify(ERROR_EVENT)})); });`,
    ].join('');
    (document.head ?? document.documentElement).appendChild(script);
  });
  modulePromise.catch(() => {
    modulePromise = null;
  });
  return modulePromise;
}

async function createNode(ctx: AudioContext): Promise<NeuralDenoiseHandle | null> {
  const status = useNeuralDenoise.getState();
  if (!ctx.audioWorklet) {
    status.set({ status: 'error', backend: null, detail: 'WebAudio без AudioWorklet' });
    return null;
  }
  if (ctx.sampleRate !== NEURAL_MODEL.sampleRate) {
    status.set({ status: 'error', backend: null, detail: `нужно ${NEURAL_MODEL.sampleRate} Гц, у контекста ${ctx.sampleRate}` });
    return null;
  }
  status.set({ status: 'loading', backend: 'deepfilternet', detail: '', loadMs: null });
  const startedAt = Date.now();
  let handle: DfnHandle | null = null;
  try {
    const mod = await loadDfnModule();
    handle = await mod.createDeepFilterNetAudioWorklet(ctx, {
      // 25 дБ во время речи не «выключают» фон в паузах между словами, паузный гейт добирает до 45 дБ.
      speechAttenuationDb: 25,
      pauseAttenuationDb: 45,
      // 2 кадра упреждения вместо 3: на 10 мс меньше задержки, гейт всё ещё успевает открыться.
      pauseGateLookaheadFrames: 2,
      bypassUntilReady: true,
      // Без postGain: усиление микрофона и насыщение остаются в нашей цепочке.
      postGain: false,
      maxLoad: 0.7,
      loadReportAfterMs: 0,
      readyTimeoutMs: 60_000,
      moduleUrl: DFN_WORKLET_URL,
      wasmUrl: DFN_WASM_URL,
      modelUrl: DFN_MODEL_URL,
      onOverload: (load: number) => {
        useNeuralDenoise.getState().set({ detail: `устройство не успевает: ${Math.round(load * 100)} % времени` });
      },
    });
    const created = handle;
    await created.ready;
    useNeuralDenoise.getState().set({ status: 'ready', backend: 'deepfilternet', detail: '', loadMs: Date.now() - startedAt });
    return {
      node: created.node,
      ready: Promise.resolve(),
      dispose: () => created.dispose(),
    };
  } catch (e) {
    try {
      handle?.dispose();
    } catch {
      /* узел мог не создаться */
    }
    const message = e instanceof Error ? e.message : String(e);
    useNeuralDenoise.getState().set({ status: 'error', backend: null, detail: message });
    throw e;
  }
}

/**
 * Создаёт узел DeepFilterNet3 для микрофона. Возвращает null, если платформа/контекст не подходят;
 * ошибки загрузки модели пробрасываются (вызывающий остаётся на RNNoise).
 */
export function createNeuralDenoiseNode(ctx: BaseAudioContext): Promise<NeuralDenoiseHandle | null> {
  const audio = ctx as AudioContext;
  if (typeof window === 'undefined' || typeof AudioWorkletNode === 'undefined') return Promise.resolve(null);
  const existing = pending.get(audio);
  if (existing) return existing;
  const task = createNode(audio).catch((e) => {
    pending.delete(audio);
    throw e;
  });
  pending.set(audio, task);
  return task;
}
