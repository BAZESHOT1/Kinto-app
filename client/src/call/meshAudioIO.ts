/**
 * Платформенный ввод-вывод PCM 16 кГц для голоса через E-kMesh.
 * Web и Windows (браузерная оболочка): Web Audio. iOS/Android: см. meshAudioIO.native.ts.
 */
import { getAudioPrefs } from './audioPrefs';

export interface MeshAudioIO {
  /** Начать захват микрофона: onPcm получает куски по 320 отсчётов (20 мс, 16 кГц, Int16). */
  start(onPcm: (pcm: Int16Array) => void, onInterrupted?: () => void): Promise<void>;
  /** Часы вывода, секунды. */
  now(): number;
  /** Воспроизвести кусок PCM начиная с момента at по часам вывода. */
  play(pcm: Int16Array, at: number): void;
  setMuted(muted: boolean): void;
  stop(): void;
}

const CHUNK = 320;

export function createMeshAudioIO(): MeshAudioIO {
  let ctx: AudioContext | null = null;
  let stream: MediaStream | null = null;
  let processor: ScriptProcessorNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let muted = false;
  let acc = new Int16Array(0);

  return {
    async start(onPcm, onInterrupted) {
      const AC = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) throw new Error('mesh_audio_unsupported');
      // Контекст на 16 кГц: браузер сам ресемплирует микрофон и вывод.
      ctx = new AC({ sampleRate: 16000 });
      // Эхо и автоусиление берём из «Звука звонка», а шумодав браузера здесь выключен:
      // PCM-путь уже чистит своя цепочка (meshVoice → createVoiceChain), двойное
      // подавление делает голос глуше. Моно обязательно для голосового кодека.
      const prefs = getAudioPrefs();
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: prefs.echoCancellation,
          noiseSuppression: false,
          autoGainControl: prefs.autoGainControl,
          channelCount: { ideal: 1 },
        },
      });
      // Захват умер сам (трэк завершён ОС/браузером, отключён микрофон): вызывающий решает, что это прерывание.
      if (onInterrupted) {
        let fired = false;
        const fire = () => {
          if (!fired) {
            fired = true;
            onInterrupted();
          }
        };
        stream.getAudioTracks().forEach((t) => t.addEventListener('ended', fire));
      }
      source = ctx.createMediaStreamSource(stream);
      processor = ctx.createScriptProcessor(1024, 1, 1);
      processor.onaudioprocess = (e) => {
        const input = e.inputBuffer.getChannelData(0);
        const pcm = new Int16Array(input.length);
        for (let i = 0; i < input.length; i += 1) {
          const s = muted ? 0 : Math.max(-1, Math.min(1, input[i]));
          pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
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
      source.connect(processor);
      processor.connect(ctx.destination); // без подключения к destination ScriptProcessor не работает; вход в выход не пишем
    },
    now: () => ctx?.currentTime ?? 0,
    play(pcm, at) {
      if (!ctx) return;
      const buf = ctx.createBuffer(1, pcm.length, 16000);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < pcm.length; i += 1) ch[i] = pcm[i] / 32768;
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.connect(ctx.destination);
      node.start(Math.max(at, ctx.currentTime + 0.01));
    },
    setMuted(m) {
      muted = m;
    },
    stop() {
      try { processor?.disconnect(); source?.disconnect(); } catch { /* уже отключено */ }
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => undefined);
      ctx = null; stream = null; processor = null; source = null;
    },
  };
}
