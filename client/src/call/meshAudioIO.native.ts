/**
 * Android/iOS: захват микрофона и воспроизведение сырого PCM 8 кГц для голоса через kMesh.
 * Нативный модуль react-native-audio-api (JSI): AudioRecorder отдаёт Float32-кадры,
 * AudioBufferQueueSourceNode проигрывает очередь буферов. Модуль подгружается лениво — только при mesh-звонке,
 * чтобы не влиять на запуск приложения.
 */
import type { MeshAudioIO } from './meshAudioIO';
export type { MeshAudioIO } from './meshAudioIO';

const RATE = 8000;
const CHUNK = 160; // 20 мс

/* eslint-disable @typescript-eslint/no-explicit-any */
export function createMeshAudioIO(): MeshAudioIO {
  let recorder: any = null;
  let ctx: any = null;
  let nextAt = 0;
  const stats = { played: 0, errors: 0 };
  let muted = false;
  let acc = new Int16Array(0);

  return {
    async start(onPcm) {
      const api = require('react-native-audio-api') as any;
      const { AudioContext, AudioRecorder } = api;
      // Системный аудиосеанс: запись + воспроизведение, громкая связь по умолчанию для голоса.
      try {
        if (api.AudioManager?.setSystemOptions) {
          api.AudioManager.setSystemOptions({ ios: { category: 'playAndRecord', mode: 'voiceChat', options: ['defaultToSpeaker', 'allowBluetooth'] } });
        } else {
          api.AudioManager?.setAudioSessionOptions?.({ iosCategory: 'playAndRecord', iosMode: 'voiceChat', iosOptions: ['defaultToSpeaker', 'allowBluetooth'] });
        }
        await api.AudioManager?.requestRecordingPermissions?.();
        await api.AudioManager?.setAudioSessionActivity?.(true);
      } catch {
        /* продолжаем: часть версий настраивает сеанс сама */
      }
      // Воспроизведение на родной частоте устройства: поток 8 кГц и «очередь буферов» на части Android молчат.
      ctx = new AudioContext();
      nextAt = 0;

      const onReady = (event: any) => {
        const input: Float32Array = event.buffer.getChannelData(0);
        const pcm = new Int16Array(input.length);
        if (!muted) {
          for (let i = 0; i < input.length; i += 1) {
            const s = Math.max(-1, Math.min(1, input[i]));
            pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
          }
        }
        const merged = new Int16Array(acc.length + pcm.length);
        merged.set(acc, 0);
        merged.set(pcm, acc.length);
        let off = 0;
        while (merged.length - off >= CHUNK) {
          onPcm(merged.slice(off, off + CHUNK));
          off += CHUNK;
        }
        acc = merged.slice(off);
      };
      // Старые версии библиотеки принимают параметры в конструкторе, новые — в onAudioReady.
      if (AudioRecorder.length === 0 && api.AudioManager?.setSystemOptions) {
        recorder = new AudioRecorder();
        recorder.onAudioReady({ sampleRate: RATE, bufferLength: CHUNK, channelCount: 1 }, onReady);
      } else {
        recorder = new AudioRecorder({ sampleRate: RATE, bufferLengthInSamples: CHUNK });
        recorder.onAudioReady(onReady);
      }
      const res = await recorder.start();
      if (res && res.status === 'error') throw new Error(`mesh_audio_native_failed:${res.message ?? 'record'}`);
    },
    play(pcm, gapMs = 0) {
      if (!ctx) return;
      // Пауза перед фразой (тишина говорящего) — буфер нулей нужной длины, чтобы сохранить ритм речи.
      const gapSamples = Math.min(RATE, Math.round((gapMs / 1000) * RATE));
      const total = gapSamples + pcm.length;
      try {
        const rate = Number(ctx.sampleRate) || 48000;
        const outLen = Math.max(1, Math.round((total * rate) / RATE));
        const f = new Float32Array(outLen);
        for (let i = 0; i < outLen; i += 1) {
          // линейная передискретизация 8 кГц -> частота устройства; пауза перед фразой — нули
          const pos = (i * RATE) / rate - gapSamples;
          if (pos < 0) continue;
          const k = Math.floor(pos);
          const a = k < pcm.length ? pcm[k] : 0;
          const b = k + 1 < pcm.length ? pcm[k + 1] : a;
          f[i] = (a + (b - a) * (pos - k)) / 32768;
        }
        const buf = ctx.createBuffer(1, outLen, rate);
        buf.copyToChannel(f, 0);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        // Фразы идут друг за другом; после паузы — небольшой запас от рывков доставки.
        nextAt = Math.max(nextAt, ctx.currentTime + 0.12);
        src.start(nextAt);
        nextAt += outLen / rate;
        stats.played += 1;
        if (stats.played % 10 === 1) console.log('[meshAudio] play', JSON.stringify({ ...stats, rate, t: Math.round(ctx.currentTime), state: ctx.state }));
      } catch (e) {
        stats.errors += 1;
        console.warn('[meshAudio] play failed', e instanceof Error ? e.message : String(e));
      }
    },
    setMuted(m) {
      muted = m;
    },
    stop() {
      try { recorder?.clearOnAudioReady?.(); void recorder?.stop?.(); } catch { /* уже остановлен */ }
      try { void ctx?.close?.(); } catch { /* уже закрыт */ }
      recorder = null; ctx = null; nextAt = 0; acc = new Int16Array(0);
    },
  };
}
