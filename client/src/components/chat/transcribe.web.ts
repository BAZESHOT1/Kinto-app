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

function loadPipeline(onProgress?: TranscribeProgressFn): Promise<AsrPipeline> {
  if (pipelinePromise) return pipelinePromise;
  pipelinePromise = (async () => {
    let mod: typeof import('@huggingface/transformers');
    try {
      // Metro переписывает даже import(переменная) в свой загрузчик модулей (URL в выходной бандл
      // вообще не попадает), а import('@huggingface/transformers') не собирает из-за onnxruntime-web.
      // Поэтому нативный ESM-import браузеру отдаём через Function: строку Metro не трансформирует,
      // а браузер в момент первого нажатия сам грузит +esm-сборку с CDN (см. шапку файла).
      const nativeImport = new Function('u', 'return import(u)') as (u: string) => Promise<unknown>;
      mod = (await nativeImport(TRANSFORMERS_CDN_URL)) as typeof import('@huggingface/transformers');
    } catch {
      throw new TranscribeError(
        'model',
        'Не удалось загрузить движок расшифровки. Проверьте соединение и попробуйте ещё раз.',
      );
    }
    // Модели — только с CDN Hugging Face (локальных файлов в сборке нет), кэш — Cache API браузера.
    mod.env.allowLocalModels = false;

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
      const transcriber = await mod.pipeline('automatic-speech-recognition', MODEL_ID, {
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
