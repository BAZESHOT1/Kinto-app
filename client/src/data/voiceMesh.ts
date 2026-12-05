/**
 * Голосовые сообщения для kMesh: Codec2 700 бит/с (минута ≈ 5 КБ), не длиннее 60 секунд.
 * Звук лежит прямо в сообщении (file.data), без загрузки на узлы хранения.
 */
import { createCodec2 } from '../call/codec2';
import { createMeshAudioIO } from '../call/meshAudioIO';
import type { PickedFile } from '../components/file';
import { fromB64u } from '../crypto/core';

export const MESH_VOICE_SECONDS = 60;
export const MESH_VOICE_MIME = 'audio/codec2';
/** Метка в очереди kMesh: Hub делает из такой строки голосовое сообщение. */
export const MESH_VOICE_MARK = '\u0001c2v1:';

export const meshVoiceText = (data: string, seconds: number): string => `${MESH_VOICE_MARK}${seconds}:${data}`;

/** Движок записи с тем же интерфейсом, что у обычного: PCM 8 кГц с микрофона сразу кодируется. */
export function meshVoiceEngine(): { start(): Promise<void>; stop(cancel: boolean): Promise<PickedFile | null> } {
  const io = createMeshAudioIO();
  const frames: Uint8Array[] = [];
  let codec: Awaited<ReturnType<typeof createCodec2>> | null = null;
  let tail = new Int16Array(0);
  let samples = 0;
  return {
    async start() {
      codec = await createCodec2(700);
      await io.start((chunk) => {
        const c = codec;
        if (!c || samples >= MESH_VOICE_SECONDS * 8000) return;
        const merged = new Int16Array(tail.length + chunk.length);
        merged.set(tail, 0);
        merged.set(chunk, tail.length);
        let off = 0;
        while (merged.length - off >= c.samplesPerFrame && samples < MESH_VOICE_SECONDS * 8000) {
          frames.push(c.encode(merged.slice(off, off + c.samplesPerFrame)));
          off += c.samplesPerFrame;
          samples += c.samplesPerFrame;
        }
        tail = merged.slice(off);
      });
    },
    async stop(cancel) {
      io.stop();
      codec?.destroy();
      codec = null;
      if (cancel || !frames.length) return null;
      const bytes = new Uint8Array(frames.reduce((n, f) => n + f.length, 0));
      frames.reduce((off, f) => {
        bytes.set(f, off);
        return off + f.length;
      }, 0);
      return {
        name: `voice-${Date.now()}.c2`,
        mime: MESH_VOICE_MIME,
        bytes,
        duration: Math.max(1, Math.round(samples / 8000)),
      };
    },
  };
}

/** Codec2 700 → WAV 8 кГц: такой файл играет любой плеер. */
export async function meshVoiceToWav(data: string): Promise<Uint8Array> {
  const bits = fromB64u(data);
  const codec = await createCodec2(700);
  try {
    const count = Math.floor(bits.length / codec.bytesPerFrame);
    const pcm = new Int16Array(count * codec.samplesPerFrame);
    for (let i = 0; i < count; i += 1) {
      pcm.set(
        codec.decode(bits.slice(i * codec.bytesPerFrame, (i + 1) * codec.bytesPerFrame)),
        i * codec.samplesPerFrame,
      );
    }
    const wav = new Uint8Array(44 + pcm.length * 2);
    const view = new DataView(wav.buffer);
    const tag = (at: number, text: string) => {
      for (let i = 0; i < text.length; i += 1) wav[at + i] = text.charCodeAt(i);
    };
    tag(0, 'RIFF');
    view.setUint32(4, 36 + pcm.length * 2, true);
    tag(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true);
    view.setUint32(28, 16000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i += 1) view.setInt16(44 + i * 2, pcm[i], true);
    return wav;
  } finally {
    codec.destroy();
  }
}
