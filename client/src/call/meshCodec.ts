/**
 * Качество голоса через kMesh по пути до Hub:
 *   весь путь по ESP-NOW — Opus 12 кбит/с, при загруженной сети Opus 6;
 *   на пути есть LoRa — Codec2 1300, при свободном эфире 3200. Нагрузка LoRa неизвестна — считаем эфир занятым.
 */
import { getMeshLinkState, type MeshLinkState } from './meshLinkState';

export type CallRate = 12000 | 6000 | 3200 | 1300;

/** LoRa: ниже первого порога эфир свободен; включённое высокое качество снимается выше второго (свой голос тоже в эфире). */
export const LORA_FREE_LOAD = 20;
const LORA_BUSY_LOAD = 45;
/** ESP-NOW: выше первого порога сеть загружена; обратно — ниже второго. */
export const ESPNOW_BUSY_LOAD = 50;
const ESPNOW_FREE_LOAD = 30;
/** После снижения качества не повышаем его сразу снова. */
const UPGRADE_HOLD_MS = 60_000;

const espNowOnly = (s: MeshLinkState) => (s.gwIface === 0 && !s.loraPath) || s.gwIface === 254;

function freshRate(s: MeshLinkState): CallRate {
  if (espNowOnly(s)) return s.espnowLoad < ESPNOW_BUSY_LOAD ? 12000 : 6000;
  return s.loraKnown && s.loraLoad < LORA_FREE_LOAD ? 3200 : 1300;
}

/** Режим для начала звонка: канал уже выбран, нагрузка — из последних данных модуля. */
export function callBitrate(channel: 'e-kmesh' | 'l-kmesh'): CallRate {
  const s = getMeshLinkState();
  if (channel === 'e-kmesh') return s && s.espnowLoad >= ESPNOW_BUSY_LOAD ? 6000 : 12000;
  return s?.loraKnown && s.loraLoad < LORA_FREE_LOAD ? 3200 : 1300;
}

/** Голосовое сообщение: режим берётся в начале записи. Нет данных модуля — самый экономный. */
export function voiceBitrate(): 12000 | 3200 | 1300 {
  const s = getMeshLinkState();
  if (!s) return 1300;
  if (espNowOnly(s)) return 12000;
  const rate = freshRate(s);
  return rate === 3200 ? 3200 : 1300;
}

/**
 * Режим идущего звонка: пересчитывается по свежим данным модуля. Путь тоже может смениться во время разговора
 * (появилась или пропала связь по ESP-NOW). Нет свежих данных — режим не меняется.
 */
export function createCallMode(initial: CallRate): (now?: number) => CallRate {
  let current = initial;
  let loweredAt = 0;
  return (now = Date.now()) => {
    const s = getMeshLinkState();
    if (!s) return current;
    let next = freshRate(s);
    const sameFamily = espNowOnly(s) ? current >= 6000 : current < 6000;
    if (sameFamily) {
      // Гистерезис: уже включённое качество держится до «занято», повышение — после паузы.
      if (current === 12000) next = s.espnowLoad < ESPNOW_BUSY_LOAD ? 12000 : 6000;
      else if (current === 6000) next = s.espnowLoad < ESPNOW_FREE_LOAD && now - loweredAt >= UPGRADE_HOLD_MS ? 12000 : 6000;
      else if (current === 3200) next = s.loraKnown && s.loraLoad < LORA_BUSY_LOAD ? 3200 : 1300;
      else next = s.loraKnown && s.loraLoad < LORA_FREE_LOAD && now - loweredAt >= UPGRADE_HOLD_MS ? 3200 : 1300;
      if (next < current) loweredAt = now;
    }
    current = next;
    return current;
  };
}
