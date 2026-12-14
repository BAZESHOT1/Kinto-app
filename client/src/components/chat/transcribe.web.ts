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
 * Модель Xenova/whisper-base (мультиязычная, q8) качается с CDN Hugging Face
 * в Cache API браузера при первой расшифровке, дальше — из кэша. Размеры q8
 * сверены HEAD-запросами к resolve/CDN HF (2026-12): encoder 22.13 МиБ +
 * decoder_merged 51.22 МиБ + токенизатор/конфиги ~2.65 МиБ ≈ 76 МиБ первая
 * загрузка; whisper-tiny q8 — ~42 МиБ, whisper-small q8 — ~240 МиБ (слишком
 * велико для WASM/Safari первой загрузки — small отклонён). Base — точка
 * качества/размера для русского; tiny остаётся автозапасом: если base не
 * загрузилась (сеть/отсутствующие файлы), пайплайн повторяется с tiny.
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
import { useStore } from '../../state/useStore';
import {
  cacheTranscript,
  TranscribeError,
  transcriptCacheKey,
  type TranscribeChunk,
  type TranscribeProgressFn,
  type TranscribeResult,
  type TranscriptionModelStatus,
  type TranscriptionSupport,
} from './transcribeShared';

export {
  cacheServerTranscript,
  getCachedTranscript,
  transcriptCacheKey,
  transcriptLangLabel,
  TranscribeError,
  TRANSCRIBE_UNAVAILABLE_MSG,
} from './transcribeShared';
export type {
  TranscribeChunk,
  TranscribeProgress,
  TranscribeResult,
  TranscriptionModelStatus,
  TranscriptionSupport,
} from './transcribeShared';

/** Основная модель: whisper-base q8 (мультиязычная, заметно лучше tiny на русском). */
const MODEL_ID = 'Xenova/whisper-base';
/** Автозапас, если основная не загрузилась: прежний whisper-tiny q8 (~42 МиБ). */
const FALLBACK_MODEL_ID = 'Xenova/whisper-tiny';
/** Размер первой загрузки основной модели, МиБ (для UX-текстов; сверено по HF CDN). */
export const TRANSCRIBE_MODEL_SIZE_MB = 76;
/** ESM-сборка той же версии, что в package.json (Metro не умеет собирать пакет сам, см. шапку). */
const TRANSFORMERS_CDN_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/+esm';
/** Лимит длины расшифровки, с: дольше — берём первые 10 минут и честно помечаем. */
const MAX_SECONDS = 600;
const TARGET_RATE = 16000;

type AsrPipeline = (audio: Float32Array, options?: Record<string, unknown>) => Promise<unknown>;
type ProgressInfo = { status?: string; file?: string; progress?: number; loaded?: number; total?: number };

let pipelinePromise: Promise<AsrPipeline> | null = null;
/** Состояние модели для getTranscriptionModelStatus (UI без загрузки пайплайна). */
let modelStatus: TranscriptionModelStatus = 'not-downloaded';
/** Пайплайн уже успешно загружен в этой сессии (modelStatus='ready' может дать и проба кэша). */
let pipelineReady = false;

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
  modelStatus = 'downloading';
  pipelinePromise = (async () => {
    let mod: TransformersModule;
    try {
      mod = await loadTransformersModule();
    } catch {
      modelStatus = 'unavailable';
      throw new TranscribeError(
        'model',
        'Не удалось загрузить движок расшифровки. Проверьте соединение и попробуйте ещё раз.',
      );
    }
    // Модели — только с CDN Hugging Face (локальных файлов в сборке нет), кэш — Cache API
    // браузера. В v3 useBrowserCache по умолчанию true, если Cache API доступен (env.d.ts:
    // «By default, it is true if available»; кэш — caches.open('transformers-cache'), ключи —
    // remoteURL файлов модели); ставим явно, чтобы Safari/политики не могли молча отключить.
    // env.cacheDir на web не используется (это FS-кэш Node) — персист даёт именно Cache API.
    mod.env.allowLocalModels = false;
    mod.env.allowRemoteModels = true;
    // Явно включаем Cache API, но только когда он реально доступен: в не-secure
    // окружении transformers.js с useBrowserCache=true бросает вместо загрузки без кэша.
    mod.env.useBrowserCache = typeof caches !== 'undefined';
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

    // device: 'wasm' — явный WASM-провайдер ort (не WebGPU/WebGL и не cpu-JS fallback);
    // dtype 'q8' — квантованные ONNX как в репозиториях Xenova (для wasm это и дефолт
    // transformers.js: DEFAULT_DEVICE_DTYPE_MAPPING wasm→q8; проставлено явно).
    const create = (modelId: string) =>
      mod.pipeline('automatic-speech-recognition', modelId, {
        device: 'wasm',
        dtype: 'q8',
        progress_callback: aggregate,
      });
    try {
      const transcriber = await create(MODEL_ID);
      pipelineReady = true;
      modelStatus = 'ready';
      return transcriber as unknown as AsrPipeline;
    } catch {
      // Основная модель не загрузилась (сеть/файлы/память) — автомат-повтор меньшей tiny.
      try {
        const transcriber = await create(FALLBACK_MODEL_ID);
        pipelineReady = true;
        modelStatus = 'ready';
        return transcriber as unknown as AsrPipeline;
      } catch {
        modelStatus = 'unavailable';
        throw new TranscribeError(
          'model',
          'Не удалось загрузить модель расшифровки. Для первой загрузки нужен интернет (~76 МБ), дальше она берётся из кэша браузера. Попробуйте ещё раз.',
        );
      }
    }
  })();
  // Неудачная загрузка не должна навсегда отравлять синглтон: следующее нажатие повторит попытку.
  pipelinePromise.catch(() => {
    pipelinePromise = null;
    if (!pipelineReady) modelStatus = 'unavailable';
  });
  return pipelinePromise;
}

/**
 * Статус модели без загрузки пайплайна (для kMesh-подсказок/UI): сессионное
 * состояние загрузки → проба Cache Storage ('transformers-cache', ключи —
 * remoteURL вида …/Xenova/whisper-base/resolve/main/onnx/…_quantized.onnx).
 * Лучшая попытка: нет Cache API — 'unavailable', файлов в кэше нет — 'not-downloaded'.
 */
export async function getTranscriptionModelStatus(): Promise<TranscriptionModelStatus> {
  if (pipelineReady || modelStatus === 'ready') return 'ready';
  if (modelStatus === 'downloading') return 'downloading';
  if (typeof caches === 'undefined') return 'unavailable';
  try {
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    const urls = keys.map((k) => k.url);
    const has = (model: string, file: string) => urls.some((u) => u.includes(`${model}/`) && u.includes(file));
    const ready =
      (has(MODEL_ID, 'encoder_model_quantized.onnx') && has(MODEL_ID, 'decoder_model_merged_quantized.onnx')) ||
      (has(FALLBACK_MODEL_ID, 'encoder_model_quantized.onnx') &&
        has(FALLBACK_MODEL_ID, 'decoder_model_merged_quantized.onnx'));
    if (ready) {
      modelStatus = 'ready';
      return 'ready';
    }
    if (modelStatus !== 'unavailable') modelStatus = 'not-downloaded';
    return modelStatus;
  } catch {
    return 'unavailable';
  }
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
  // Язык: локаль приложения ru → явно 'ru' (Whisper не гадает); иначе язык не задаём —
  // модель определяет сама, а распознанный язык выводим эвристикой по тексту ниже
  // (пайплайн transformers.js язык в выходе не отдаёт).
  const appLocale = useStore.getState().locale ?? '';
  const forcedLang = appLocale.toLowerCase().startsWith('ru') ? 'ru' : undefined;
  const langOption = forcedLang ? { language: forcedLang, task: 'transcribe' } : {};
  let output: unknown;
  try {
    // return_timestamps: true всегда — чанки для progressive reveal; длинным записям
    // дополнительно чанкинг по 30 с с перекрытием (стандартный приём transformers.js).
    output =
      durationSec > 32
        ? await transcriber(samples, { ...langOption, chunk_length_s: 30, stride_length_s: 5, return_timestamps: true })
        : await transcriber(samples, { ...langOption, return_timestamps: true });
  } catch {
    throw new TranscribeError('failed', 'Расшифровка не удалась. Попробуйте ещё раз чуть позже.');
  }

  const text = extractText(output);
  if (!text) throw new TranscribeError('failed', 'В голосовом не удалось распознать речь.');
  const chunks = extractChunks(output);
  const lang = forcedLang ?? (/[а-яё]/i.test(text) ? 'ru' : undefined);

  const result: TranscribeResult = { text, truncated, lang, chunks: chunks.length ? chunks : undefined };
  cacheTranscript(key, result);
  return result;
}

/** Чанки Whisper ({timestamp:[start,end], text}) → {text,start,end}; мусор отбрасываем. */
function extractChunks(output: unknown): TranscribeChunk[] {
  const parts: unknown[] = Array.isArray(output) ? output : [output];
  const out: TranscribeChunk[] = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object' || !('chunks' in part)) continue;
    const raw = (part as { chunks?: unknown }).chunks;
    if (!Array.isArray(raw)) continue;
    for (const c of raw) {
      if (!c || typeof c !== 'object') continue;
      const text = String((c as { text?: unknown }).text ?? '').trim();
      const ts = (c as { timestamp?: unknown }).timestamp;
      if (!text || !Array.isArray(ts)) continue;
      const start = Number(ts[0]);
      const end = Number(ts[1]);
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      out.push({ text, start, end });
    }
  }
  return out;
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
