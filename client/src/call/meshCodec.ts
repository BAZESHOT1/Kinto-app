/**
 * Качество звонка через kMesh по пути до Hub:
 *   весь путь по ESP-NOW — Opus 6;
 *   на пути есть прыжок LoRa — Codec2 3200;
 *   канал сильно загружен или клиент видит большую задержку — Codec2 1400 (самый экономный режим).
 * Голосовые сообщения: весь путь по ESP-NOW — Opus 12, есть LoRa — Opus 6.
 */
import { getMeshLinkState, type MeshLinkState } from './meshLinkState';

export type CallRate = 6000 | 3200 | 1400;

/** Загрузка канала, после которой звонок переходит на самый экономный режим. */
export const LORA_CONGESTED_LOAD = 60;
export const ESPNOW_CONGESTED_LOAD = 75;
/** Задержка воспроизведения, при которой считаем, что канал не успевает (сек). */
export const DELAY_CONGESTED_SEC = 1.2;
/** Вернуться на обычный режим можно, когда перегруз не виден столько времени. */
const RECOVER_MS = 45_000;

const espNowOnly = (s: MeshLinkState) => (s.gwIface === 0 && !s.loraPath) || s.gwIface === 254;

/** Обычный режим по пути: без LoRa — Opus 6, с LoRa — Codec2 3200. */
const normalRate = (s: MeshLinkState | null, channel?: 'e-kmesh' | 'l-kmesh'): 6000 | 3200 =>
  s ? (espNowOnly(s) ? 6000 : 3200) : channel === 'e-kmesh' ? 6000 : 3200;

const congestedByLoad = (s: MeshLinkState | null) =>
  Boolean(s && (espNowOnly(s) ? s.espnowLoad >= ESPNOW_CONGESTED_LOAD : s.loraKnown && s.loraLoad >= LORA_CONGESTED_LOAD));

/** Режим для начала звонка. */
export function callBitrate(channel: 'e-kmesh' | 'l-kmesh'): CallRate {
  const s = getMeshLinkState();
  return congestedByLoad(s) ? 1400 : normalRate(s, channel);
}

/** Голосовое сообщение: режим берётся в начале записи. Нет данных модуля — самый экономный (Opus 6). */
export function voiceBitrate(): 12000 | 6000 {
  const s = getMeshLinkState();
  return s && espNowOnly(s) ? 12000 : 6000;
}

/**
 * Режим идущего звонка. Пересчитывается по свежим данным модуля и по задержке, которую видит сам клиент
 * (delay — текущий запас воспроизведения, сек). Путь тоже может смениться во время разговора.
 * Нет свежих данных модуля — путь не меняем.
 */
export function createCallMode(initial: CallRate): (delay: number, now?: number) => CallRate {
  let current = initial;
  let lastCongested = initial === 1400 ? Date.now() : 0;
  return (delay, now = Date.now()) => {
    const s = getMeshLinkState();
    if (delay >= DELAY_CONGESTED_SEC || congestedByLoad(s)) lastCongested = now;
    if (lastCongested && now - lastCongested < RECOVER_MS) {
      current = 1400;
    } else {
      lastCongested = 0;
      current = s ? normalRate(s) : current === 1400 ? 3200 : current;
    }
    return current;
  };
}
