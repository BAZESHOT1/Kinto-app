/**
 * Все кодеки голоса kMesh за одним интерфейсом. Звук внутри приложения — 16 кГц: Opus берёт его как есть,
 * для Codec2 (8 кГц) он понижается здесь же, а после распаковки повышается обратно.
 */
import { createCodec2, type Codec2Bitrate } from './codec2';
import { createOpus, OPUS_SAMPLES, opusBytes, type OpusBitrate } from './opus';
import { createDecimator } from './voiceDsp';

export const MESH_RATE = 16000;
export type MeshRate = OpusBitrate | Codec2Bitrate;
export const isOpus = (rate: number): rate is OpusBitrate => rate === 12000 || rate === 6000;

export interface MeshCodec {
  readonly rate: MeshRate;
  /** Отсчётов 16 кГц в одном кадре. */
  readonly samplesPerFrame: number;
  readonly bytesPerFrame: number;
  encode(pcm: Int16Array): Uint8Array;
  decode(bits: Uint8Array): Int16Array;
  destroy(): void;
}

export async function createMeshCodec(rate: MeshRate): Promise<MeshCodec> {
  if (isOpus(rate)) {
    const o = await createOpus(rate);
    return { rate, samplesPerFrame: OPUS_SAMPLES, bytesPerFrame: opusBytes(rate), encode: o.encode, decode: o.decode, destroy: o.destroy };
  }
  const c = await createCodec2(rate);
  const down = createDecimator(2, MESH_RATE, 3600);
  let last = 0;
  return {
    rate,
    samplesPerFrame: c.samplesPerFrame * 2,
    bytesPerFrame: c.bytesPerFrame,
    encode(pcm) {
      const low = down(pcm);
      const out = new Int16Array(c.samplesPerFrame);
      for (let i = 0; i < out.length && i < low.length; i += 1) out[i] = Math.max(-32768, Math.min(32767, Math.round(low[i])));
      return c.encode(out);
    },
    decode(bits) {
      const low = c.decode(bits);
      const out = new Int16Array(low.length * 2);
      for (let i = 0; i < low.length; i += 1) {
        out[2 * i] = (last + low[i]) >> 1;
        out[2 * i + 1] = low[i];
        last = low[i];
      }
      return out;
    },
    destroy: () => c.destroy(),
  };
}
