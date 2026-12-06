import { requireOptionalNativeModule } from 'expo-modules-core';
import { createCodec2With, type Codec2Bitrate, type Codec2Instance } from './core';
export type { Codec2Bitrate, Codec2Instance } from './core';

/** Нативный модуль modules/klinto-codec2 (Android и iOS). */
type NativeCodec2 = {
  create(mode: number): number;
  samplesPerFrame(handle: number): number;
  bytesPerFrame(handle: number): number;
  encode(handle: number, pcm: Int16Array, out: Uint8Array): number;
  decode(handle: number, bits: Uint8Array, out: Int16Array): number;
  destroy(handle: number): void;
};

const MODES: Record<Codec2Bitrate, number> = { 3200: 0, 1400: 3, 1300: 4, 1200: 5, 700: 8 };
const native = requireOptionalNativeModule<NativeCodec2>('KlintoCodec2');

function createNative(mod: NativeCodec2, bitrate: Codec2Bitrate): Codec2Instance {
  const handle = mod.create(MODES[bitrate]);
  if (!handle) throw new Error('codec2_create_failed');
  const samplesPerFrame = mod.samplesPerFrame(handle);
  const bytesPerFrame = mod.bytesPerFrame(handle);
  return {
    bitrate,
    samplesPerFrame,
    bytesPerFrame,
    encode(pcm) {
      // Нативной стороне нужен буфер с нулевым смещением ровно в один кадр.
      const input = pcm.byteOffset === 0 && pcm.length === samplesPerFrame ? pcm : new Int16Array(pcm.subarray(0, samplesPerFrame));
      const out = new Uint8Array(bytesPerFrame);
      mod.encode(handle, input, out);
      return out;
    },
    decode(bits) {
      const input = bits.byteOffset === 0 && bits.length === bytesPerFrame ? bits : new Uint8Array(bits.subarray(0, bytesPerFrame));
      const out = new Int16Array(samplesPerFrame);
      mod.decode(handle, input, out);
      return out;
    },
    destroy() {
      mod.destroy(handle);
    },
  };
}

// Запасной вариант (сборка без модуля): Codec2 на чистом JS — заметно медленнее реального времени.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const factory = () => require('./codec2.native.js')();

export const createCodec2 = async (bitrate: Codec2Bitrate = 3200): Promise<Codec2Instance> => {
  console.log('[codec2]', native ? 'native' : 'js fallback');
  return native ? createNative(native, bitrate) : createCodec2With(factory, bitrate);
};
