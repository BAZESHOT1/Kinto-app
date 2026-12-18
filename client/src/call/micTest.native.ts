/**
 * «Прослушать себя» на iOS/Android. Живой монитор здесь честно невозможен: микрофон и
 * динамик в одном устройстве заводятся, а обработанный WebRTC-трек не отдаётся наружу.
 * Ближайший честный вариант: записать 3 секунды, прогнать через ту же PCM-цепочку,
 * что и kMesh-звонок (createVoiceChain), и проиграть результат в динамик.
 * Запись локальная: в комнату звонка ничего не отправляется.
 */
import type { MicTestHandle, MicTestOptions } from './micTest';
import { getAudioPrefs } from './audioPrefs';
import { createVoiceChain } from './noiseControl';
import { createDecimator, createVoiceLeveler } from './voiceDsp';

const RATE = 16000;
const CAPTURE_RATE = 48000;
const CAPTURE_CHUNK = 960; // 20 мс при 48 кГц
const SAMPLE_SECONDS = 3;

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function startMicTest(opts: MicTestOptions): Promise<MicTestHandle> {
  const api = require('react-native-audio-api') as any;
  const { AudioContext, AudioRecorder } = api;
  if (!AudioContext || !AudioRecorder) throw new Error('Аудиомодуль устройства недоступен');
  const perm = await api.AudioManager?.requestRecordingPermissions?.();
  if (perm === false || perm?.granted === false || perm?.status === 'denied' || perm?.result === 'denied') {
    throw new Error('Нет разрешения на микрофон');
  }
  const ctx = new AudioContext();
  try {
    await ctx.resume?.();
  } catch {
    /* сессия звонка уже активна */
  }
  const prefs = getAudioPrefs();
  const chain = createVoiceChain(() => getAudioPrefs().noiseMode, RATE, {
    compression: prefs.autoCompression,
    agc: !prefs.autoGainControl,
  });
  const decimate = createDecimator(CAPTURE_RATE / RATE, CAPTURE_RATE, 7200);
  // Тот же финальный выравниватель, что в meshVoice перед кодеком.
  const leveler = createVoiceLeveler();
  const parts: Int16Array[] = [];
  let samples = 0;
  let stopped = false;
  let finishing = false;
  let recorder: any = null;
  let source: any = null;
  let endTimer: ReturnType<typeof setTimeout> | null = null;
  let meterTimer: ReturnType<typeof setInterval> | null = null;
  let watchdog: ReturnType<typeof setTimeout> | null = null;

  const stop = async (reason?: string) => {
    if (stopped) return;
    stopped = true;
    if (endTimer) clearTimeout(endTimer);
    if (meterTimer) clearInterval(meterTimer);
    if (watchdog) clearTimeout(watchdog);
    endTimer = null;
    meterTimer = null;
    watchdog = null;
    try {
      recorder?.clearOnAudioReady?.();
      await recorder?.stop?.();
    } catch {
      /* уже остановлен */
    }
    try {
      source?.stop?.();
    } catch {
      /* уже доиграл */
    }
    try {
      await ctx.close?.();
    } catch {
      /* уже закрыт */
    }
    opts.onLevel(0);
    opts.onEnd?.(reason);
  };

  /** Проигрываем накопленный обработанный сигнал и двигаем индикатор по ходу воспроизведения. */
  const play = () => {
    if (!samples) {
      void stop('Микрофон не дал звука');
      return;
    }
    let channel: Float32Array;
    try {
      const buffer = ctx.createBuffer(1, samples, RATE);
      channel = buffer.getChannelData(0);
      let off = 0;
      for (const part of parts) {
        for (let i = 0; i < part.length; i += 1) channel[off + i] = part[i] / 32768;
        off += part.length;
      }
      source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.start();
    } catch {
      void stop('Не удалось воспроизвести запись');
      return;
    }
    const step = Math.round(RATE * 0.05);
    let at = 0;
    meterTimer = setInterval(() => {
      let sum = 0;
      let n = 0;
      for (let i = at; i < Math.min(samples, at + step); i += 1) {
        sum += channel[i] * channel[i];
        n += 1;
      }
      at += step;
      opts.onLevel(n ? Math.max(0, Math.min(1, Math.sqrt(sum / n) * 3)) : 0);
      if (at >= samples && meterTimer) {
        clearInterval(meterTimer);
        meterTimer = null;
      }
    }, 50);
    endTimer = setTimeout(() => {
      void stop('Запись 3 секунд проиграна: так ваш голос слышат в kMesh-звонке');
    }, (samples / RATE) * 1000 + 300);
  };

  const onReady = (event: any) => {
    if (stopped || finishing) return;
    const input = decimate(event.buffer.getChannelData(0) as Float32Array);
    const pcm = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    chain.process(pcm);
    leveler(pcm);
    let sum = 0;
    for (let i = 0; i < pcm.length; i += 1) sum += pcm[i] * pcm[i];
    opts.onLevel(Math.max(0, Math.min(1, (Math.sqrt(sum / Math.max(1, pcm.length)) / 32768) * 3)));
    parts.push(pcm.slice());
    samples += pcm.length;
    if (samples >= RATE * SAMPLE_SECONDS) {
      finishing = true;
      try {
        recorder?.clearOnAudioReady?.();
        void recorder?.stop?.();
      } catch {
        /* уже остановлен */
      }
      play();
    }
  };

  // Старые версии библиотеки принимают параметры в onAudioReady, новые — в конструкторе
  // (та же ветка, что в meshAudioIO.native.ts).
  if (AudioRecorder.length === 0 && api.AudioManager?.setSystemOptions) {
    recorder = new AudioRecorder();
    recorder.onAudioReady({ sampleRate: CAPTURE_RATE, bufferLength: CAPTURE_CHUNK, channelCount: 1 }, onReady);
  } else {
    recorder = new AudioRecorder({ sampleRate: CAPTURE_RATE, bufferLengthInSamples: CAPTURE_CHUNK });
    recorder.onAudioReady(onReady);
  }
  let res: any;
  try {
    res = await recorder.start();
  } catch (e) {
    await stop();
    throw e;
  }
  if (res && res.status === 'error') {
    await stop();
    throw new Error(`Не удалось записать: ${res.message ?? 'микрофон занят звонком'}`);
  }
  // Микрофон мог быть занят звонком: если за 4 секунды не пришло ни кадра, честно заканчиваем.
  watchdog = setTimeout(() => {
    if (!samples) void stop('Микрофон не дал звука: возможно, его занял звонок');
  }, 4000);
  return { stop: () => stop() };
}
