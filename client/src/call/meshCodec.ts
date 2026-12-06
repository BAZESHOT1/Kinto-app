/**
 * Выбор режима Codec2 по тому, каким путём идёт связь. 3200 бит/с заметно естественнее, но занимает в 2,5 раза больше
 * эфира, чем 1300: по LoRa он берётся только при свободном канале, а если нагрузка неизвестна — не берётся.
 */
import { getMeshLinkState } from './meshLinkState';

/** Нагрузка LoRa кластера в процентах, ниже которой эфир считается свободным. */
export const LORA_FREE_LOAD = 20;

export type MeshBitrate = 3200 | 1300;

function loraBitrate(): MeshBitrate {
  const s = getMeshLinkState();
  return s?.loraKnown && s.loraLoad < LORA_FREE_LOAD ? 3200 : 1300;
}

export const callBitrate = (channel: 'e-kmesh' | 'l-kmesh'): MeshBitrate => (channel === 'e-kmesh' ? 3200 : loraBitrate());

/** Для голосового сообщения путь берётся из состояния модуля в момент начала записи. */
export function voiceBitrate(): MeshBitrate {
  const s = getMeshLinkState();
  if (!s) return 1300;
  const espNowOnly = (s.gwIface === 0 && !s.loraPath) || s.gwIface === 254;
  return espNowOnly ? 3200 : loraBitrate();
}
