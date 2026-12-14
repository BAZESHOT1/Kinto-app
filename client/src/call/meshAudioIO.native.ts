/**
 * Android/iOS: захват микрофона и воспроизведение сырого PCM 16 кГц для голоса через kMesh.
 * Нативный модуль react-native-audio-api (JSI): AudioRecorder отдаёт Float32-кадры,
 * AudioBufferQueueSourceNode проигрывает очередь буферов. Модуль подгружается лениво — только при mesh-звонке,
 * чтобы не влиять на запуск приложения.
 */
import type { MeshAudioIO } from './meshAudioIO';
import { createDecimator } from './voiceDsp';
export type { MeshAudioIO } from './meshAudioIO';

const RATE = 16000;
const CHUNK = 320; // 20 мс
/** Микрофон берём на родной частоте и понижаем сами: пересчёт внутри системы на части телефонов искажает звук. */
const CAPTURE_RATE = 48000;
const CAPTURE_CHUNK = 960; // 20 мс

/* eslint-disable @typescript-eslint/no-explicit-any */
export function createMeshAudioIO(): MeshAudioIO {
  let recorder: any = null;
  let ctx: any = null;
  const stats = { played: 0, errors: 0 };
  let muted = false;
  let acc = new Int16Array(0);

  return {
    async start(onPcm, _onInterrupted) {
      const api = require('react-native-audio-api') as any;
      const { AudioContext, AudioRecorder } = api;
      // Прерывания на native здесь не приходят через трэки: их ловит верхний уровень (AppState/звонок у рекордера).
      void _onInterrupted;
      let permDenied = false;
      // Системный аудиосеанс: запись + воспроизведение, громкая связь по умолчанию для голоса.
      try {
        if (api.AudioManager?.setSystemOptions) {
          api.AudioManager.setSystemOptions({ ios: { category: 'playAndRecord', mode: 'voiceChat', options: ['defaultToSpeaker', 'allowBluetooth'] } });
        } else {
          api.AudioManager?.setAudioSessionOptions?.({ iosCategory: 'playAndRecord', iosMode: 'voiceChat', iosOptions: ['defaultToSpeaker', 'allowBluetooth'] });
        }
        const permRes = await api.AudioManager?.requestRecordingPermissions?.();
        // Отказ в доступе к микрофону раньше игнорировался: запись «шла», но звука не было.
        if (permRes === false || permRes?.granted === false || permRes?.status === 'denied' || permRes?.result === 'denied') permDenied = true;
        await api.AudioManager?.setAudioSessionActivity?.(true);
      } catch {
        /* продолжаем: часть версий настраивает сеанс сама */
      }
      if (permDenied) throw new Error('mesh_audio_permission_denied');
      // Воспроизведение на родной частоте устройства: поток 16 кГц и «очередь буферов» на части Android молчат.
      ctx = new AudioContext();

      const decimate = createDecimator(CAPTURE_RATE / RATE, CAPTURE_RATE, 7200);
      const onReady = (event: any) => {
        const input = decimate(event.buffer.getChannelData(0) as Float32Array);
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
        recorder.onAudioReady({ sampleRate: CAPTURE_RATE, bufferLength: CAPTURE_CHUNK, channelCount: 1 }, onReady);
      } else {
        recorder = new AudioRecorder({ sampleRate: CAPTURE_RATE, bufferLengthInSamples: CAPTURE_CHUNK });
        recorder.onAudioReady(onReady);
      }
      const res = await recorder.start();
      if (res && res.status === 'error') throw new Error(`mesh_audio_native_failed:${res.message ?? 'record'}`);
    },
    now: () => Number(ctx?.currentTime) || 0,
    play(pcm, at) {
      if (!ctx) return;
      try {
        const rate = Number(ctx.sampleRate) || 48000;
        const outLen = Math.max(1, Math.round((pcm.length * rate) / RATE));
        const f = new Float32Array(outLen);
        for (let i = 0; i < outLen; i += 1) {
          // линейная передискретизация 16 кГц -> частота устройства
          const pos = (i * RATE) / rate;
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
        src.start(Math.max(at, ctx.currentTime + 0.01));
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
      recorder = null; ctx = null; acc = new Int16Array(0);
    },
  };
}
