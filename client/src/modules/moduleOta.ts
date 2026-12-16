/**
 * Обновление прошивки модуля по Bluetooth. Доступно только владельцу: модуль проверяет и права, и подпись Hub.
 * После обрыва загрузка продолжается с того же места.
 */
import { fromB64 } from '../crypto/core';
import { api } from '../data/api';
import { ClientFrameDecoder, ClientFrameType, encodeClientFrame } from '../kmesh/v1/protocol';
import type { ModuleConnection, ModuleInfo } from './types';

const CHUNK = 180;
/** Кусков за один раз: модуль принимает до 17 кадров, пока пишет во флеш. */
const WINDOW = 12;
const REJECT: Record<number, string> = {
  1: 'Эта прошивка не подходит модулю.', 2: 'Эта версия уже не запустилась на модуле.', 3: 'На модуле уже стоит эта или более новая версия.',
  5: 'Модуль не принял подпись прошивки.', 6: 'Заряд модуля меньше 40%. Поставьте его на зарядку.', 7: 'Не удалось подготовить память модуля.',
};

export type OtaProgress = { percent: number; text: string };
type State = { state: number; reject: number; next: number; total: number };

export async function updateModule(link: ModuleConnection, mac: string, info: ModuleInfo, onProgress: (p: OtaProgress) => void): Promise<string> {
  const raw = link.rawLink;
  if (!raw || !info.chip || info.access !== 'owner') throw new Error('Подключитесь к модулю по Bluetooth как владелец.');
  if (info.custom) throw new Error('На модуле своя прошивка. Обновляйте её вручную.');
  const fw = await api.kmeshModuleFirmware(mac, info.chip, info.build ?? 0);
  if (fw.upToDate) return 'На модуле последняя версия прошивки.';

  const image = new Uint8Array(fw.size);
  for (let at = 0; at < fw.size;) {
    onProgress({ percent: Math.round((at / fw.size) * 15), text: `Скачиваем прошивку ${fw.version}` });
    const part = fromB64((await api.kmeshModuleFirmwarePart(mac, fw.chip, fw.build, at)).data);
    if (!part.length) throw new Error('Прошивка скачалась не полностью. Повторите.');
    image.set(part, at);
    at += part.length;
  }

  const decoder = new ClientFrameDecoder();
  let got: ((s: State) => void) | null = null;
  const off = raw.onData((data) => {
    for (const f of decoder.push(data)) {
      if (f.type !== ClientFrameType.OTA_STATE || f.payload.length < 6) continue;
      const v = new DataView(f.payload.buffer, f.payload.byteOffset);
      got?.({ state: f.payload[0], reject: f.payload[1], next: v.getUint16(2, true), total: v.getUint16(4, true) });
    }
  });
  let seq = 0;
  const send = (type: number, payload: Uint8Array): Promise<boolean> => {
    const body = new Uint8Array(1 + payload.length);
    body[0] = type;
    body.set(payload, 1);
    return raw.send(encodeClientFrame(ClientFrameType.OTA, body, seq++ & 0xffff));
  };
  const ask = async (ms: number): Promise<State | null> => {
    const answer = new Promise<State | null>((resolve) => {
      const timer = setTimeout(() => { got = null; resolve(null); }, ms);
      got = (s) => { clearTimeout(timer); got = null; resolve(s); };
    });
    await send(3, new Uint8Array(0));
    return answer;
  };

  try {
    onProgress({ percent: 15, text: 'Готовим память модуля' });
    await send(1, fromB64(fw.announce));
    let st = await ask(40_000);
    if (!st) throw new Error('Модуль не ответил. Подойдите ближе и повторите.');
    if (st.state !== 1 && st.state !== 2) throw new Error(REJECT[st.reject] ?? 'Модуль отклонил обновление.');
    for (let idle = 0; st.state === 1 && st.next < fw.chunks;) {
      const from = st.next;
      for (let i = from; i < Math.min(fw.chunks, from + WINDOW); i += 1) {
        const data = image.subarray(i * CHUNK, (i + 1) * CHUNK);
        const body = new Uint8Array(5 + data.length);
        const v = new DataView(body.buffer);
        v.setUint16(0, fw.id, true);
        v.setUint16(2, i, true);
        body[4] = data.length;
        body.set(data, 5);
        await send(2, body);
      }
      const next = await ask(8000);
      idle = next && next.next > from ? 0 : idle + 1;
      if (idle > 8 || !link.isOpen) throw new Error('Связь с модулем прервалась. Повторите — загрузка продолжится с того же места.');
      st = next ?? st;
      onProgress({ percent: 15 + Math.round((st.next / fw.chunks) * 83), text: 'Передаём прошивку на модуль' });
    }
    onProgress({ percent: 99, text: 'Модуль проверяет прошивку' });
    for (let i = 0; i < 15 && link.isOpen; i += 1) {
      const s = await ask(3000);
      if (s && (s.state === 0 || s.state === 4)) throw new Error('Прошивка не прошла проверку. Повторите обновление.');
      if (s?.state === 3) break;
    }
    return `Прошивка ${fw.version} записана. Модуль перезагружается.`;
  } finally {
    off();
  }
}
