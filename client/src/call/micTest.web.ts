/**
 * «Прослушать себя» на web и Windows: живой монитор микрофона через ТУ ЖЕ цепочку,
 * что слышат собеседники. createNoiseProcessor из noiseSuppression.web.ts строит
 * ФВЧ → нотчи гула → RNNoise/DeepFilterNet3 → гейт → компрессор → де-эссер → лимитер → AGC,
 * а мы забираем уже обработанный трек и играем его в колонки с задержкой 120 мс.
 * Захват отдельный от звонка: в комнату ничего не публикуется.
 */
import { createNoiseProcessor } from './noiseSuppression';
import { effectiveAgc, effectiveNoiseSuppression, getAudioPrefs } from './audioPrefs';
import type { MicTestHandle, MicTestOptions } from './micTest';

/** Небольшая задержка монитора: голос не сливается с собой, обратная связь слабее. */
const MONITOR_DELAY_SEC = 0.12;
/** Громкость монитора ниже 100 %: меньше шанс завестись без наушников. */
const MONITOR_GAIN = 0.8;

export async function startMicTest(opts: MicTestOptions): Promise<MicTestHandle> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) throw new Error('Микрофон недоступен в этом окружении');
  if (typeof AudioContext === 'undefined') throw new Error('WebAudio недоступен: тест микрофона невозможен');
  const prefs = getAudioPrefs();
  // Те же ограничения захвата, что у звонка (room.ts): в «Шуме» и «Нейросети» шумодав браузера
  // выключен, потому что работает наша цепочка.
  const ourDenoiser = prefs.noiseSuppression && (prefs.noiseMode === 'noise' || prefs.noiseMode === 'neural');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: prefs.echoCancellation,
      noiseSuppression: effectiveNoiseSuppression(prefs) && !ourDenoiser,
      autoGainControl: effectiveAgc(prefs, false),
      ...(prefs.micDeviceId ? { deviceId: prefs.micDeviceId } : null),
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 },
    },
  });
  // Заглушка noiseSuppression.ts для typecheck не знает про monitor: в сборке web сюда приходит
  // noiseSuppression.web.ts с этим параметром.
  const makeProcessor = createNoiseProcessor as (opts?: { monitor?: boolean }) => ReturnType<typeof createNoiseProcessor>;
  const processor = makeProcessor({ monitor: true });
  if (!processor) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('Обработка микрофона недоступна в этом браузере');
  }
  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ sampleRate: 48000 });
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    throw e;
  }
  try {
    await ctx.resume();
  } catch {
    /* уже активно */
  }
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const cleanup = async () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
    try {
      await processor.destroy();
    } catch {
      /* уже остановлено */
    }
    stream.getTracks().forEach((t) => t.stop());
    try {
      await ctx.close();
    } catch {
      /* уже закрыт */
    }
    opts.onLevel(0);
  };
  try {
    // createNoiseProcessor ждёт ProcessorOptions с kind; значение совпадает с Track.Kind.Audio ('audio'),
    // а сам livekit-client здесь не импортируем, чтобы не тянуть его в стартовый бандл.
    await processor.init({ track: stream.getAudioTracks()[0], kind: 'audio' } as Parameters<typeof processor.init>[0]);
    const processed = processor.processedTrack;
    if (!processed) throw new Error('Не удалось получить обработанный микрофон');
    // Обработанный трек из MediaStreamDestination цепочки: играем его, а не сырой микрофон.
    const source = ctx.createMediaStreamSource(new MediaStream([processed]));
    const delay = ctx.createDelay(1);
    delay.delayTime.value = MONITOR_DELAY_SEC;
    const gain = ctx.createGain();
    gain.gain.value = MONITOR_GAIN;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    source.connect(delay).connect(gain).connect(ctx.destination);
    const buf = new Float32Array(analyser.fftSize);
    timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i] * buf[i];
      // RMS 0…1 с запасом для полосы: речь обычно 0.05–0.3.
      opts.onLevel(Math.max(0, Math.min(1, Math.sqrt(sum / buf.length) * 3)));
    }, 50);
    // Микрофон выдернули/забрала система — заканчиваем тест, а не показываем нули.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      void cleanup().then(() => opts.onEnd?.('Микрофон отключился'));
    });
    return { stop: cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
