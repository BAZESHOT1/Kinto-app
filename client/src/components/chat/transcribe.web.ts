/**
 * Веб-движок расшифровки голосовых: Whisper в браузере (@huggingface/transformers, WASM/ONNX),
 * полностью локально после первой загрузки модели.
 *
 * Библиотека грузится ДИНАМИЧЕСКИ и только по первому нажатию «Расшифровать»:
 * в статическом виде она притянула бы в основной бандл мегабайты JS/WASM-обвязки.
 * Этот файл существует отдельно от transcribe.ts именно для того, чтобы native-бандл
 * transformers.js вообще не видел (Metro выбирает .web.ts только для web-цели).
 *
 * ПОЧЕМУ ЗАГРУЗКА С CDN, А НЕ import('@huggingface/transformers'):
 * Metro физически не собирает этот пакет — babel-трансформер Metro падает на
 * onnxruntime-web/dist/ort.min.js (внутри — динамический import переменной
 * ресурса с webpackIgnore-комментарием), а зависимости тянутся ещё и в sharp.
 * Поэтому web-сборка грузит ту же версию
 * с jsDelivr (+esm собирает внешние onnxruntime-* в один ESM-модуль; WASM-файлы
 * transformers.js по умолчанию берёт тоже с jsDelivr-Дистрибутива пакета).
 * Версия в URL обязана совпадать с @huggingface/transformers в package.json
 * (пакет оставлен в зависимостях как источник типов и пина версии).
 * Модель Xenova/whisper-tiny (мультиязычная, ~40 МБ q8) качается с CDN Hugging Face
 * в Cache API браузера при первой расшифровке, дальше — из кэша.
 *
 * КАК ИМЕННО грузится модуль (CSP!): раньше тут был `new Function('u','return import(u)')`
 * — Function-конструктор требует 'unsafe-eval' в CSP, которого в проде нет (nginx отдаёт
 * только 'wasm-unsafe-eval'), и загрузка падала EvalError'ом. Теперь модуль грузит
 * инлайн-<script type="module">: он делает import(CDN-url), кладёт модуль в
 * window.__kintoTransformers и дёргает CustomEvent; промис загрузчика ждёт событие/флаг
 * с таймаутом. Инлайн-скрипты разрешены действующим CSP ('unsafe-inline' уже там есть),
 * а eval/Function не нужны. <script src=...> без инлайн-обёртки не годится: экспорты
 * модульного скрипта снаружи недоступны. Origin CDN должен быть в script-src (nginx.conf).
 * Проверка бандлов с CDN (grep по +esm transformers/onnxruntime-common/onnxruntime-web и
 * ort-wasm-simd-threaded.jsep.mjs): eval( — 0, new Function — 0; единственный
 * Function("return this") в ort-glue недостижим при живом globalThis (тернарник).
 */
import { openMessageFile, type ViewMessage } from '../../data/messaging';
import {
  cacheTranscript,
  TranscribeError,
  transcriptCacheKey,
  type TranscribeProgressFn,
  type TranscribeResult,
  type TranscriptionSupport,
} from './transcribeShared';

export { getCachedTranscript, transcriptCacheKey, TranscribeError, TRANSCRIBE_UNAVAILABLE_MSG } from './transcribeShared';
export type { TranscribeProgress, TranscribeResult, TranscriptionSupport } from './transcribeShared';

const MODEL_ID = 'Xenova/whisper-tiny';
/** ESM-сборка той же версии, что в package.json (Metro не умеет собирать пакет сам, см. шапку). */
const TRANSFORMERS_CDN_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/+esm';
/** Лимит длины расшифровки, с: дольше — берём первые 10 минут и честно помечаем. */
const MAX_SECONDS = 600;
const TARGET_RATE = 16000;

type AsrPipeline = (audio: Float32Array, options?: Record<string, unknown>) => Promise<unknown>;
type ProgressInfo = { status?: string; file?: string; progress?: number; loaded?: number; total?: number };

let pipelinePromise: Promise<AsrPipeline> | null = null;

/* ------------------------------------- CSP-дружелюбная загрузка +esm-модуля --- */

type TransformersModule = typeof import('@huggingface/transformers');

interface TransformersGlobal {
  __kintoTransformers?: TransformersModule;
  __kintoTransformersError?: string;
}

const TRANSFORMERS_READY_EVENT = 'kinto-transformers-ready';
const TRANSFORMERS_ERROR_EVENT = 'kinto-transformers-error';
const TRANSFORMERS_LOAD_TIMEOUT_MS = 60_000;

let modulePromise: Promise<TransformersModule> | null = null;

/**
 * Грузит +esm-модуль с CDN через инлайн <script type="module"> (см. шапку файла):
 * модуль делает import(url), кладёт результат в window.__kintoTransformers и
 * диспатчит событие; здесь ждём событие/флаг с таймаутом. Никакого eval/Function —
 * работает под продовым CSP без 'unsafe-eval'. Повторные вызовы — тот же промис
 * (успех кэшируется окном, провал сбрасывает промис для следующей попытки по тапу).
 */
function loadTransformersModule(): Promise<TransformersModule> {
  if (modulePromise) return modulePromise;
  modulePromise = new Promise<TransformersModule>((resolve, reject) => {
    const g = globalThis as unknown as TransformersGlobal;
    if (g.__kintoTransformers) {
      resolve(g.__kintoTransformers);
      return;
    }
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      reject(new Error('document is unavailable'));
      return;
    }
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let script: HTMLScriptElement | null = null;
    const cleanup = () => {
      window.removeEventListener(TRANSFORMERS_READY_EVENT, onReady);
      window.removeEventListener(TRANSFORMERS_ERROR_EVENT, onError);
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
      const mod = g.__kintoTransformers;
      if (!mod || settled) return;
      settled = true;
      cleanup();
      resolve(mod);
    };
    const onError = () => fail(g.__kintoTransformersError || 'transformers module failed to load');
    timer = setTimeout(() => fail('transformers module load timed out'), TRANSFORMERS_LOAD_TIMEOUT_MS);
    window.addEventListener(TRANSFORMERS_READY_EVENT, onReady);
    window.addEventListener(TRANSFORMERS_ERROR_EVENT, onError);
    script = document.createElement('script');
    script.type = 'module';
    script.textContent = [
      `import(${JSON.stringify(TRANSFORMERS_CDN_URL)})`,
      `.then(function (m) { window.__kintoTransformers = m; window.dispatchEvent(new Event(${JSON.stringify(TRANSFORMERS_READY_EVENT)})); })`,
      `.catch(function (e) { window.__kintoTransformersError = String((e && e.message) || e); window.dispatchEvent(new Event(${JSON.stringify(TRANSFORMERS_ERROR_EVENT)})); });`,
    ].join('');
    (document.head ?? document.documentElement).appendChild(script);
  });
  // Неудачная загрузка не отравляет синглтон: следующее нажатие повторит попытку
  // (успешная — window.__kintoTransformers, её подхватит проверка флага выше).
  modulePromise.catch(() => {
    modulePromise = null;
  });
  return modulePromise;
}

function loadPipeline(onProgress?: TranscribeProgressFn): Promise<AsrPipeline> {
  if (pipelinePromise) return pipelinePromise;
  pipelinePromise = (async () => {
    let mod: TransformersModule;
    try {
      mod = await loadTransformersModule();
    } catch {
      throw new TranscribeError(
        'model',
        'Не удалось загрузить движок расшифровки. Проверьте соединение и попробуйте ещё раз.',
      );
    }
    // Модели — только с CDN Hugging Face (локальных файлов в сборке нет), кэш — Cache API браузера.
    mod.env.allowLocalModels = false;
    // Только WASM-бэкенд и один поток: без воркеров/SharedArrayBuffer (Safari, CSP worker-src)
    // и без JS-fallback путей ort, которым нужен eval. wasmPaths/proxy=false transformers.js
    // выставляет сам (jsDelivr-дистрибутив пакета) — их не трогаем.
    try {
      const wasm = mod.env.backends.onnx.wasm;
      if (wasm) {
        wasm.numThreads = 1;
        wasm.proxy = false;
      }
    } catch {
      /* конфигурация не применилась — остаются дефолты transformers.js (proxy уже false) */
    }

    const files = new Map<string, { loaded: number; total: number }>();
    const aggregate = (info: ProgressInfo) => {
      if (!onProgress || !info.file) return;
      if (info.status === 'downloading' || info.status === 'progress') {
        const loaded = typeof info.loaded === 'number' ? info.loaded : 0;
        const total = typeof info.total === 'number' && info.total > 0 ? info.total : loaded;
        files.set(info.file, { loaded, total });
        let sumLoaded = 0;
        let sumTotal = 0;
        files.forEach((f) => {
          sumLoaded += f.loaded;
          sumTotal += f.total;
        });
        if (sumTotal > 0) onProgress({ stage: 'download', pct: Math.min(1, sumLoaded / sumTotal) });
      }
    };

    try {
      // device: 'wasm' — явный WASM-провайдер ort (не WebGPU/WebGL и не cpu-JS fallback).
      const transcriber = await mod.pipeline('automatic-speech-recognition', MODEL_ID, {
        device: 'wasm',
        progress_callback: aggregate,
      });
      return transcriber as unknown as AsrPipeline;
    } catch {
      throw new TranscribeError(
        'model',
        'Не удалось загрузить модель расшифровки. Для первой загрузки нужен интернет (~40 МБ), дальше она берётся из кэша браузера. Попробуйте ещё раз.',
      );
    }
  })();
  // Неудачная загрузка не должна навсегда отравлять синглтон: следующее нажатие повторит попытку.
  pipelinePromise.catch(() => {
    pipelinePromise = null;
  });
  return pipelinePromise;
}

/** Линейный ресемпл в 16 кГц, если OfflineAudioContext это не сделал (старые Safari). */
function resampleLinear(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(samples.length - 1, lo + 1);
    const frac = pos - lo;
    out[i] = samples[lo] * (1 - frac) + samples[hi] * frac;
  }
  return out;
}

/** Декодирование любых байтов голосового (webm/m4a/ogg/wav, включая mesh-WAV) в моно 16 кГц Float32. */
async function decodeTo16kMono(bytes: Uint8Array): Promise<{ samples: Float32Array; durationSec: number }> {
  const g = globalThis as unknown as {
    OfflineAudioContext?: typeof OfflineAudioContext;
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
  };
  const Ctx = g.OfflineAudioContext ?? g.webkitOfflineAudioContext;
  if (!Ctx) {
    throw new TranscribeError('decode', 'Браузер не умеет декодировать аудио для расшифровки. Попробуйте в другом браузере.');
  }
  const ctx = new Ctx(1, 1, TARGET_RATE);
  let decoded: AudioBuffer;
  try {
    // decodeAudioData отсоединяет буфер — отдаём ему копию.
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    decoded = await ctx.decodeAudioData(copy);
  } catch {
    throw new TranscribeError('decode', 'Не удалось прочитать звуковой файл голосового сообщения.');
  }
  const durationSec = decoded.duration;
  const maxSamples = Math.floor(MAX_SECONDS * decoded.sampleRate);
  const take = Math.min(decoded.length, maxSamples);
  const mono = new Float32Array(take);
  const channels = Math.max(1, decoded.numberOfChannels);
  for (let ch = 0; ch < channels; ch += 1) {
    const data = decoded.getChannelData(ch);
    for (let i = 0; i < take; i += 1) mono[i] += data[i] / channels;
  }
  return { samples: resampleLinear(mono, decoded.sampleRate, TARGET_RATE), durationSec };
}

export async function getTranscriptionSupport(): Promise<TranscriptionSupport> {
  if (typeof WebAssembly === 'undefined') {
    return { available: false, reason: 'Этот браузер не поддерживает WebAssembly — локальная расшифровка недоступна.' };
  }
  return { available: true };
}

export async function transcribeVoice(
  item: ViewMessage,
  onProgress?: TranscribeProgressFn,
): Promise<TranscribeResult> {
  const key = transcriptCacheKey(item);
  onProgress?.({ stage: 'decode' });
  const opened = await openMessageFile(item).catch(() => null);
  if (!opened) throw new TranscribeError('failed', 'Не удалось открыть голосовое сообщение для расшифровки.');

  const { samples, durationSec } = await decodeTo16kMono(opened.bytes);
  const truncated = durationSec > MAX_SECONDS;

  onProgress?.({ stage: 'download' });
  const transcriber = await loadPipeline(onProgress);

  onProgress?.({ stage: 'transcribe' });
  let output: unknown;
  try {
    // Длинным записям — чанкинг по 30 с с перекрытием (стандартный приём transformers.js для Whisper).
    output =
      durationSec > 32
        ? await transcriber(samples, { chunk_length_s: 30, stride_length_s: 5, return_timestamps: false })
        : await transcriber(samples, { return_timestamps: false });
  } catch {
    throw new TranscribeError('failed', 'Расшифровка не удалась. Попробуйте ещё раз чуть позже.');
  }

  const text = extractText(output);
  if (!text) throw new TranscribeError('failed', 'В голосовом не удалось распознать речь.');

  const result: TranscribeResult = { text, truncated };
  cacheTranscript(key, result);
  return result;
}

function extractText(output: unknown): string {
  if (Array.isArray(output)) {
    return output
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : ''))
      .join(' ')
      .trim();
  }
  if (output && typeof output === 'object' && 'text' in output) {
    return String((output as { text?: unknown }).text ?? '').trim();
  }
  return '';
}
