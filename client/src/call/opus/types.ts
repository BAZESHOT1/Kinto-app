/**
 * Opus для голоса через kMesh: 16 кГц, моно, кадр 40 мс, жёсткий постоянный битрейт — поэтому кадр всегда
 * ровно 60 байт (12 кбит/с) или 30 (6 кбит/с), и формат пакета тот же, что у Codec2.
 */
export type OpusBitrate = 12000 | 6000;
export const OPUS_SAMPLES = 640;
export const opusBytes = (bitrate: OpusBitrate): number => bitrate / 200;

export interface OpusInstance {
  encode(pcm: Int16Array): Uint8Array;
  decode(bits: Uint8Array): Int16Array;
  destroy(): void;
}
