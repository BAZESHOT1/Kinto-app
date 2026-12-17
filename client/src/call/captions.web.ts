/**
 * Субтитры звонка для web и Windows: локальный Whisper по кускам микрофона.
 *
 * Микрофон звонка (или готовый трек) режется на куски по 6 секунд с перекрытием 0.75 с; каждый кусок
 * распознаётся тем же браузерным движком @huggingface/transformers, что и голосовые сообщения
 * (transcribe.web.ts), только моделью whisper-tiny — субтитрам важна скорость, а не максимум точности.
 * Всё считается на устройстве: звук никуда не уходит. Куски, накопившиеся во время распознавания,
 * не растут в очередь: старый выбрасывается, новый субтитр важнее.
 *
 * Модуль transformers грузится с CDN инлайн-скриптом (CSP без unsafe-eval) и только при первом
 * включении субтитров: в основной бандл мегабайты WASM-обвязки не попадают.
 */
import { useStore } from '../state/useStore';
import { captionLine, mergeCaption, useCallCaptions, type CallCaptionsHandle, type CallCaptionsOptions } from './captionsShared';

export type { CallCaptionsHandle, CallCaptionsOptions, CaptionLine } from './captionsShared';
export { useCallCaptions } from './captionsShared';

const TARGET_RATE = 16000;
const CHUNK_SEC = 6;
const OVERLAP_SEC = 0.75;
/** tiny вместо base: примерно втрое быстрее на WASM, для бегущей строки это важнее. */
const MODEL_ID = 'Xenova/whisper-tiny';
const TRANSFORMERS_CDN_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/+esm';
const READY_EVENT = 'kinto-transformers-ready';
const ERROR_EVENT = 'kinto-transformers-error';
const LOAD_TIMEOUT_MS = 60_000;

type AsrPipeline = (audio: Float32Array, options?: Record<string, unknown>) => Promise<unknown>;
type TransformersModule = typeof import('@huggingface/transformers');

interface TransformersGlobal {
  __kintoTransformers?: TransformersModule;
  __kintoTransformersError?: string;
}

let pipelinePromise: Promise<AsrPipeline> | null = null;

function loadTransformersModule(): Promise<TransformersModule> {
  const g = globalThis as unknown as TransformersGlobal;
  if (g.__kintoTransformers) return Promise.resolve(g.__kintoTransformers);
  return new Promise<TransformersModule>((resolve, reject) => {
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
      const mod = g.__kintoTransformers;
      if (!mod || settled) return;
      settled = true;
      cleanup();
      resolve(mod);
    };
    const onError = () => fail(g.__kintoTransformersError || 'transformers module failed to load');
    timer = setTimeout(() => fail('transformers module load timed out'), LOAD_TIMEOUT_MS);
    window.addEventListener(READY_EVENT, onReady);
    window.addEventListener(ERROR_EVENT, onError);
    script = document.createElement('script');
    script.type = 'module';
    script.textContent = [
      `import(${JSON.stringify(TRANSFORMERS_CDN_URL)})`,
      `.then(function (m) { window.__kintoTransformers = m; window.dispatchEvent(new Event(${JSON.stringify(READY_EVENT)})); })`,
      `.catch(function (e) { window.__kintoTransformersError = String((e && e.message) || e); window.dispatchEvent(new Event(${JSON.stringify(ERROR_EVENT)})); });`,
    ].join('');
    (document.head ?? document.documentElement).appendChild(script);
  });
}

function loadPipeline(): Promise<AsrPipeline> {
  if (pipelinePromise) return pipelinePromise;
  pipelinePromise = (async () => {
    const mod = await loadTransformersModule();
    mod.env.allowLocalModels = false;
    mod.env.allowRemoteModels = true;
    mod.env.useBrowserCache = typeof caches !== 'undefined';
    try {
      const wasm = mod.env.backends.onnx.wasm;
      if (wasm) {
        wasm.numThreads = 1;
        wasm.proxy = false;
      }
    } catch {
      /* дефолты transformers.js */
    }
    const pipe = await mod.pipeline('automatic-speech-recognition', MODEL_ID, { device: 'wasm', dtype: 'q8' });
    return pipe as unknown as AsrPipeline;
  })();
  pipelinePromise.catch(() => {
    pipelinePromise = null;
  });
  return pipelinePromise;
}

function extractText(output: unknown): string {
  if (Array.isArray(output)) {
    return output
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : ''))
      .join(' ')
      .trim();
  }
  if (output && typeof output === 'object' && 'text' in output) return String((output as { text?: unknown }).text ?? '').trim();
  return '';
}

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

const unsupported = (reason: string): CallCaptionsHandle => ({ supported: false, reason, stop: () => undefined });

export async function startCallCaptions(opts: CallCaptionsOptions = {}): Promise<CallCaptionsHandle> {
  if (typeof window === 'undefined' || typeof AudioContext === 'undefined' || typeof navigator === 'undefined') {
    return unsupported('Субтитры недоступны в этом окружении');
  }
  const ownStream = !opts.source;
  let stream: MediaStream;
  try {
    if (opts.source) stream = new MediaStream([opts.source]);
    else {
      if (!navigator.mediaDevices?.getUserMedia) return unsupported('Браузер не даёт доступ к микрофону');
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    }
  } catch {
    return unsupported('Нет доступа к микрофону для субтитров');
  }

  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ sampleRate: TARGET_RATE });
  } catch {
    return unsupported('Браузер не даёт аудиоконтекст для субтитров');
  }
  await ctx.resume().catch(() => undefined);
  if (typeof ctx.createScriptProcessor !== 'function') {
    void ctx.close().catch(() => undefined);
    return unsupported('Браузер не поддерживает захват звука для субтитров');
  }
  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  // Тихий узел: ScriptProcessor работает только подключённым к destination, но голос в динамики не пишем.
  const silent = ctx.createGain();
  silent.gain.value = 0;

  const chunkLen = Math.round(CHUNK_SEC * ctx.sampleRate);
  const overlapLen = Math.round(OVERLAP_SEC * TARGET_RATE);
  let acc: Float32Array[] = [];
  let accLen = 0;
  let tail = new Float32Array(0);
  let stopped = false;
  let busy = false;
  let lastText = '';
  const queue: Float32Array[] = [];
  const lang = opts.lang ?? (useStore.getState().locale?.toLowerCase().startsWith('ru') ? 'ru' : undefined);
  useCallCaptions.getState().setActive(true);

  const transcribe = async (samples: Float32Array): Promise<string> => {
    const pipe = await loadPipeline();
    const out = await pipe(samples, { ...(lang ? { language: lang, task: 'transcribe' } : {}), return_timestamps: false });
    return extractText(out);
  };

  const pump = async () => {
    if (busy) return;
    busy = true;
    try {
      while (!stopped && queue.length) {
        const chunk = queue.shift()!;
        let text = '';
        try {
          text = await transcribe(chunk);
        } catch (e) {
          console.warn('[captions] whisper failed', e instanceof Error ? e.message : String(e));
          continue;
        }
        if (!text) continue;
        const merged = mergeCaption(lastText, text);
        if (!merged) continue;
        lastText = text;
        const line = captionLine(merged);
        useCallCaptions.getState().addLine(line);
        opts.onLine?.(line);
      }
    } finally {
      busy = false;
    }
  };

  processor.onaudioprocess = (e) => {
    if (stopped) return;
    const input = e.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    copy.set(input);
    acc.push(copy);
    accLen += copy.length;
    if (accLen < chunkLen) return;
    const merged = new Float32Array(accLen);
    let at = 0;
    for (const part of acc) {
      merged.set(part, at);
      at += part.length;
    }
    acc = [];
    accLen = 0;
    const resampled = resampleLinear(merged, ctx.sampleRate, TARGET_RATE);
    const withTail = new Float32Array(tail.length + resampled.length);
    withTail.set(tail, 0);
    withTail.set(resampled, tail.length);
    tail = withTail.slice(Math.max(0, withTail.length - overlapLen));
    if (queue.length >= 1) queue.shift();
    queue.push(withTail);
    void pump();
  };
  source.connect(processor);
  processor.connect(silent).connect(ctx.destination);

  return {
    supported: true,
    stop: () => {
      if (stopped) return;
      stopped = true;
      queue.length = 0;
      try {
        processor.disconnect();
        source.disconnect();
        silent.disconnect();
      } catch {
        /* уже отключено */
      }
      if (ownStream) stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => undefined);
      useCallCaptions.getState().setActive(false);
    },
  };
}
