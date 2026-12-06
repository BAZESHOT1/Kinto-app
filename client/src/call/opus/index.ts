/** Web / Windows: libopus на asm.js. Телефоны — index.native.ts. */
import { OPUS_SAMPLES, opusBytes, type OpusBitrate, type OpusInstance } from './types';
export * from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
let lib: any = null;

export async function createOpus(bitrate: OpusBitrate): Promise<OpusInstance> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  lib ??= require('./opus.web.js')();
  if (lib.ready) await lib.ready;
  const M = lib;
  const handler = new M.OpusScriptHandler(16000, 1, 2048 /* VOIP */);
  handler._encoder_ctl(4002 /* битрейт */, bitrate);
  handler._encoder_ctl(4006 /* VBR */, 0);
  handler._encoder_ctl(4010 /* сложность */, 5);
  handler._encoder_ctl(4024 /* сигнал */, 3001 /* речь */);
  const pcmPtr: number = M._malloc(5760 * 2);
  const bitsPtr: number = M._malloc(4000);
  const outPtr: number = M._malloc(4000);
  const bytes = opusBytes(bitrate);
  return {
    encode(pcm) {
      M.HEAP16.set(pcm.subarray(0, OPUS_SAMPLES), pcmPtr >> 1);
      const n: number = handler._encode(pcmPtr, OPUS_SAMPLES * 2, outPtr, OPUS_SAMPLES);
      if (n !== bytes) throw new Error(`opus_encode_${n}`);
      return M.HEAPU8.slice(outPtr, outPtr + n);
    },
    decode(bits) {
      M.HEAPU8.set(bits, bitsPtr);
      const n: number = handler._decode(bitsPtr, bits.length, pcmPtr);
      if (n <= 0) return new Int16Array(OPUS_SAMPLES);
      return M.HEAP16.slice(pcmPtr >> 1, (pcmPtr >> 1) + n);
    },
    destroy() {
      M.OpusScriptHandler.destroy_handler(handler);
      M._free(pcmPtr);
      M._free(bitsPtr);
      M._free(outPtr);
    },
  };
}
