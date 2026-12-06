/** Android и iOS: нативный libopus в модуле modules/klinto-codec2. */
import { requireOptionalNativeModule } from 'expo-modules-core';
import { OPUS_SAMPLES, opusBytes, type OpusBitrate, type OpusInstance } from './types';
export * from './types';

type NativeOpus = {
  opusCreate(bitrate: number): number;
  opusEncode(handle: number, pcm: Int16Array, out: Uint8Array): number;
  opusDecode(handle: number, bits: Uint8Array, out: Int16Array): number;
  opusDestroy(handle: number): void;
};

const native = requireOptionalNativeModule<NativeOpus>('KlintoCodec2');

export async function createOpus(bitrate: OpusBitrate): Promise<OpusInstance> {
  const mod = native;
  const handle = mod?.opusCreate?.(bitrate) ?? 0;
  if (!mod || !handle) throw new Error('opus_create_failed');
  const bytes = opusBytes(bitrate);
  return {
    encode(pcm) {
      const input = pcm.byteOffset === 0 && pcm.length === OPUS_SAMPLES ? pcm : new Int16Array(pcm.subarray(0, OPUS_SAMPLES));
      const out = new Uint8Array(bytes);
      if (mod.opusEncode(handle, input, out) !== bytes) throw new Error('opus_encode_failed');
      return out;
    },
    decode(bits) {
      const input = bits.byteOffset === 0 ? bits : new Uint8Array(bits);
      const out = new Int16Array(OPUS_SAMPLES);
      mod.opusDecode(handle, input, out);
      return out;
    },
    destroy() {
      mod.opusDestroy(handle);
    },
  };
}
