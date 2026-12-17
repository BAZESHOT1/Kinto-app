/**
 * Активный KMesh_v1-клиент для UI.
 *
 * ModuleProvider создаёт клиент поверх BLE и регистрирует его здесь, чтобы
 * экран чатов мог запросить поиск/ленту через модуль, когда HTTP недоступен.
 */
import { ANY_GATEWAY_ID } from './protocol';
import type { KMeshV1Client } from './client';

let active: KMeshV1Client | null = null;
let reqSeq = 1;

export function setActiveKMeshV1(client: KMeshV1Client | null): void {
  active = client;
}

export function activeKMeshV1(): KMeshV1Client | null {
  return active;
}

function nextReqId(): number {
  const id = reqSeq;
  reqSeq = (reqSeq + 1) & 0xffff;
  return id || 1;
}

/**
 * Сервисный запрос с повтором: BLE-канал может быть занят или переподключаться
 * (клиент заменяется новым). Каждый раз берём актуальный активный клиент.
 */
async function withRetry(run: (client: KMeshV1Client) => Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const client = active;
    if (client) {
      const ok = await run(client).catch(() => false);
      if (ok) return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  return false;
}

export async function requestKmeshSearch(query: string, type = 0): Promise<boolean> {
  if (!active) return false;
  const reqId = nextReqId();
  // Без Hub отвечают соседние телефоны кластера; с Hub — сервер. Спрашиваем оба источника.
  void active.localSearch(reqId, query).catch(() => false);
  return withRetry((client) => client.search(reqId, query, type));
}

/** Старые служебные команды прошивка отбрасывает: лента и история идут обычными запросами через туннель DATA
 * (meshHttp). Ничего не отправляем, чтобы не занимать эфир. */
export async function requestKmeshFeed(lastSyncTs: number): Promise<boolean> {
  return false;
}

/**
 * Универсальный DATA_PAYLOAD (kMesh v2): непрозрачный конверт уходит через модуль и шлюз на Hub.
 * voice — приоритет голоса: прошивка вытесняет им остальные очереди, содержимое она не читает.
 */
export function sendKmeshDataPayload(envelope: Uint8Array, voice = false, iface: 'lora' | 'espnow' | null = null): boolean {
  const client = active;
  if (!client) return false;
  void client.sendDataPayload(envelope, ANY_GATEWAY_ID, { voice, toInternet: true, iface }).catch(() => false);
  return true;
}

/**
 * То же, но с ожиданием фактической записи в модуль: длинный ответ режется на
 * десятки сегментов, и отправлять их «пачкой» нельзя — очередь BLE на iOS
 * (запись с ответом) не успевает, а кадры, простоявшие 20 с, отбрасываются.
 * Возвращает false, если кадр не ушёл.
 */
export function sendKmeshDataPayloadAsync(envelope: Uint8Array, voice = false, iface: 'lora' | 'espnow' | null = null): Promise<boolean> {
  const client = active;
  if (!client) return Promise.resolve(false);
  return client.sendDataPayload(envelope, ANY_GATEWAY_ID, { voice, toInternet: true, iface }).catch(() => false);
}

/** Кадр переписки без Hub: всем телефонам кластера. */
export function sendKmeshPeerPayload(envelope: Uint8Array): boolean {
  const client = active;
  if (!client) return false;
  void client.sendDataPayload(envelope, 0xffffffff, { peer: true }).catch(() => false);
  return true;
}

/** То же с ожиданием записи в модуль (см. sendKmeshDataPayloadAsync). */
export function sendKmeshPeerPayloadAsync(envelope: Uint8Array): Promise<boolean> {
  const client = active;
  if (!client) return Promise.resolve(false);
  return client.sendDataPayload(envelope, 0xffffffff, { peer: true }).catch(() => false);
}

/** Opus-кадр звонка по E-kMesh (только при отсутствии интернета). */
export function sendKmeshAudio(roomId: string, seq: number, opus: Uint8Array): boolean {
  if (!active) return false;
  void active.sendAudioFrame(roomId, seq, opus).catch(() => false);
  return true;
}

/** Старые служебные команды прошивка отбрасывает: лента и история идут обычными запросами через туннель DATA
 * (meshHttp). Ничего не отправляем, чтобы не занимать эфир. */
export async function requestKmeshHistory(chatRef: number, limit = 8): Promise<boolean> {
  return false;
}

/** Квитанция о прочтении по kMesh (9 байт на сообщение, без ACK). */
export function sendKmeshReadReceipt(
  chatId: string,
  chatRef: number,
  entries: Array<{ msgUuid: string; read: boolean }>,
): boolean {
  /* Бинарную квитанцию прошивка отбрасывает; прочтение уходит обычным запросом (markRead) через туннель DATA. */
  return false;
}
