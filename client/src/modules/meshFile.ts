/**
 * Большие файлы по kMesh: отправитель и получатель поверх meshHttp-туннеля.
 *
 * Путь байтов: телефон →(BLE)→ носимый модуль →(ESP-NOW/LoRa)→ шлюз → Hub
 * (POST /chats/:id/mesh-file-part, см. routes/kmeshV1.ts) → сборка+sha256 →
 * обычный objects-flow (реплики). Получатель в офлайне тянет объект кусками
 * GET /objects/:id/mesh-part (как длинное сообщение mesh-part) по открытию.
 *
 * Надёжность: end-to-end selective repeat (meshFileCore): окно чанков,
 * ACK-битокна Hub в каждом ответе, повтор только недостающих, resume по
 * kv-состоянию + сверка с Hub (init/status возвращают ту же биткарту).
 * Файл шифруется существующим encryptFileBytes (случайный ключ на файл,
 * ключ уезжает в payload сообщения) — на хопах только шифртекст, как у
 * обычных DATA_PAYLOAD (прошивка внутрь не смотрит).
 */
import { meshHttpFetch } from './meshHttp';
import { getMeshLinkState } from '../call/meshLinkState';
import { kv } from '../crypto/storage';
import {
  encryptFileBytes, fromB64, fromB64u, sha256Of, toB64, toB64u,
  type EncryptedFile,
} from '../crypto/core';
import {
  clearPersistedBytes, loadPersistedBytes, persistBytes,
} from '../data/db';
import {
  MeshFileWindowSender, meshFileChunkLength, meshFileProfileFromLink,
  meshFileResumeMatches, meshFileTotalChunks,
  type MeshFileProfile, type MeshFileResumeState, type MeshFileTransport,
} from './meshFileCore';

export { MESH_FILE_LORA_MAX_BYTES, MESH_FILE_MAX_BYTES } from './meshFileCore';
export type { MeshFileTransport } from './meshFileCore';

export interface MeshFileProgress {
  /** Доля подтверждённых байт шифртекста 0..1. */
  fraction: number;
  receivedChunks: number;
  totalChunks: number;
  transport: MeshFileTransport;
}

export interface MeshFileUploadOpts {
  name?: string;
  mime?: string;
  /** Принудительный профиль (тест/ручной выбор). Без него — по INFO модуля. */
  transport?: MeshFileTransport;
  /** Стабильный id передачи (messaging: clientId) — ключ resume. */
  transferId?: string;
  /** Не подхватывать kv-состояние (по умолчанию подхватываем и сверяемся с Hub). */
  noResume?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: MeshFileProgress) => void;
}

export interface MeshFileUploadResult {
  objectId: string;
  /** Размер шифртекста = размер объекта на Hub. */
  sizeBytes: number;
  sha256: string;
  transferId: string;
  chunks: number;
  replicas?: number;
  transport: MeshFileTransport;
}

function abortError(): Error {
  const err = new Error('mesh_file_aborted');
  err.name = 'AbortError';
  return err;
}

function permanentError(message: string): Error {
  const err = new Error(message) as Error & { permanent?: boolean };
  err.permanent = true;
  return err;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function sanitizeTransferId(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80) || 'meshfile';
}

interface MeshFileBody {
  done?: boolean;
  objectId?: string;
  sizeBytes?: number;
  sha256?: string;
  replicas?: number;
  received?: number;
  totalChunks?: number;
  total?: number;
  windowStart?: number;
  bitmap?: string;
  maxBytes?: number;
  error?: string;
}

const sendStateKey = (transferId: string) => `sg:meshfile:send:${transferId}`;

async function loadSendState(transferId: string): Promise<MeshFileResumeState | null> {
  try {
    const raw = await kv.get(sendStateKey(transferId));
    return raw ? (JSON.parse(raw) as MeshFileResumeState) : null;
  } catch {
    return null;
  }
}

async function saveSendState(state: MeshFileResumeState): Promise<void> {
  await kv.set(sendStateKey(state.transferId), JSON.stringify(state)).catch(() => undefined);
}

/**
 * Загрузить уже зашифрованные байты по mesh чанками. Возвращает objectId,
 * который кладётся в payload сообщения как file.id (дальше — обычный путь).
 */
export async function uploadEncryptedViaMesh(
  encBytes: Uint8Array,
  chatId: string,
  opts: MeshFileUploadOpts = {},
): Promise<MeshFileUploadResult> {
  const profile: MeshFileProfile = meshFileProfileFromLink(getMeshLinkState(), opts.transport);
  if (opts.signal?.aborted) throw abortError();
  if (encBytes.length > profile.maxBytes) {
    throw permanentError(
      profile.transport === 'lora'
        ? `mesh_file_too_large_for_lora:${encBytes.length}>${profile.maxBytes}`
        : `mesh_file_too_large:${encBytes.length}>${profile.maxBytes}`,
    );
  }
  const sha256 = sha256Of(encBytes);
  let transferId = sanitizeTransferId(opts.transferId ?? sha256.slice(0, 32));
  const totalChunks = meshFileTotalChunks(encBytes.length, profile.chunkSize);
  const name = opts.name ?? 'file';
  const mime = opts.mime ?? 'application/octet-stream';

  const saved = opts.noResume ? null : await loadSendState(transferId);
  const identity = {
    transferId, chatId, sha256, sizeBytes: encBytes.length,
    chunkSize: profile.chunkSize, totalChunks,
  };
  let sender = meshFileResumeMatches(saved, identity) && saved
    ? MeshFileWindowSender.restore({ totalChunks, window: profile.window, ackedHex: saved.ackedHex }) ?? new MeshFileWindowSender(totalChunks, profile.window)
    : new MeshFileWindowSender(totalChunks, profile.window);

  const persist = async () => {
    await saveSendState({
      ...identity, transferId,
      ackedHex: sender.serialize().ackedHex,
      updatedAt: Date.now(),
    });
  };
  const progress = () => opts.onProgress?.({
    fraction: totalChunks ? sender.received() / totalChunks : 0,
    receivedChunks: sender.received(),
    totalChunks,
    transport: profile.transport,
  });

  const initPath = `/v1/chats/${encodeURIComponent(chatId)}/mesh-file/init`;
  const partPath = `/v1/chats/${encodeURIComponent(chatId)}/mesh-file-part`;
  const statusPath = () => `/v1/chats/${encodeURIComponent(chatId)}/mesh-file/${encodeURIComponent(transferId)}`;

  const applyBody = (body: MeshFileBody | null): MeshFileBody | null => {
    if (!body) return null;
    if (typeof body.windowStart === 'number' && body.bitmap) sender.ackWindow(body.windowStart, body.bitmap);
    return body;
  };

  // Init: манифест + сверка биткарты (resume). transfer_conflict/failed — новый id с суффиксом sha.
  let inited = false;
  for (let attempt = 0; attempt < 3 && !inited; attempt += 1) {
    if (opts.signal?.aborted) throw abortError();
    const res = await meshHttpFetch(initPath, {
      method: 'POST',
      body: JSON.stringify({
        transferId, name, mime, sizeBytes: encBytes.length, sha256,
        chunkSize: profile.chunkSize, totalChunks, transport: profile.transport,
      }),
    }).catch(() => null);
    if (!res) {
      await sleep(Math.min(30_000, 2000 * (attempt + 1)));
      continue;
    }
    const body = (res.body ?? {}) as MeshFileBody;
    if (res.status >= 200 && res.status < 300) {
      applyBody(body);
      if (body.done && body.objectId) {
        return { objectId: body.objectId, sizeBytes: encBytes.length, sha256, transferId, chunks: totalChunks, transport: profile.transport };
      }
      inited = true;
      break;
    }
    if (body.error === 'file_too_large' || body.error === 'file_too_large_for_lora') {
      throw permanentError(`${body.error}:${encBytes.length}>${body.maxBytes ?? profile.maxBytes}`);
    }
    if (body.error === 'transfer_conflict' || body.error === 'transfer_failed') {
      transferId = sanitizeTransferId(`${transferId}-${sha256.slice(0, 6)}`);
      sender = new MeshFileWindowSender(totalChunks, profile.window);
      continue;
    }
    throw permanentError(`mesh_file_init_failed:${res.status}:${body.error ?? 'unknown'}`);
  }
  if (!inited) throw new Error('mesh_file_unreachable');

  await persist();
  progress();

  const sendPart = async (seq: number): Promise<MeshFileBody | null> => {
    const start = seq * profile.chunkSize;
    const chunk = encBytes.subarray(start, start + meshFileChunkLength(encBytes.length, profile.chunkSize, totalChunks, seq));
    const res = await meshHttpFetch(partPath, {
      method: 'POST',
      body: JSON.stringify({ transferId, seq, data: toB64(chunk) }),
    }).catch(() => null);
    if (!res) {
      sender.fail(seq);
      return null;
    }
    const body = (res.body ?? {}) as MeshFileBody;
    if (res.status >= 200 && res.status < 300) {
      sender.ackSeq(seq);
      applyBody(body);
      return body;
    }
    sender.fail(seq);
    if (body.error === 'sha256_mismatch') throw permanentError('mesh_file_sha256_mismatch');
    if (body.error === 'transfer_failed') throw permanentError('mesh_file_transfer_failed');
    return null;
  };

  for (;;) {
    if (opts.signal?.aborted) throw abortError();
    if (sender.done) break;
    const exhausted = sender.exhausted(profile.maxAttemptsPerChunk);
    if (exhausted !== null) {
      await persist();
      throw new Error(`mesh_file_chunk_exhausted:${exhausted}`);
    }
    const now = Date.now();
    sender.expire(now, profile.ackTimeoutMs);
    const batch = sender.takeBatch(now);
    if (!batch.length) {
      // Окно заполнено неподтверждёнными: ждём ACK или истечения, иногда сверяемся со статусом.
      await sleep(1000);
      continue;
    }
    const results = await Promise.all(batch.map((seq) => sendPart(seq)));
    await persist();
    progress();
    for (const body of results) {
      if (body?.done && body.objectId) {
        return {
          objectId: body.objectId, sizeBytes: body.sizeBytes ?? encBytes.length,
          sha256: body.sha256 ?? sha256, transferId, chunks: totalChunks,
          replicas: body.replicas, transport: profile.transport,
        };
      }
    }
    // Были таймауты: Hub мог принять чанк после нашего receive-timeout — сверяем биткарту,
    // чтобы не досылать принятое (selective repeat, а не стоп-и-повтори-всё).
    if (results.some((r) => !r)) {
      const st = await meshHttpFetch(statusPath()).catch(() => null);
      const body = st && st.status >= 200 && st.status < 300 ? (st.body as MeshFileBody) : null;
      if (body) {
        applyBody(body);
        if (body.done && body.objectId) {
          return { objectId: body.objectId, sizeBytes: body.sizeBytes ?? encBytes.length, sha256: body.sha256 ?? sha256, transferId, chunks: totalChunks, replicas: body.replicas, transport: profile.transport };
        }
        await persist();
        progress();
      }
    }
    if (profile.transport === 'lora') await sleep(200);
  }

  // Все чанки подтверждены, но финальный done не пришёл (потерян ответ): статус забирает objectId.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (opts.signal?.aborted) throw abortError();
    const st = await meshHttpFetch(statusPath()).catch(() => null);
    const body = st && st.status >= 200 && st.status < 300 ? (st.body as MeshFileBody) : null;
    if (body?.done && body.objectId) {
      return { objectId: body.objectId, sizeBytes: body.sizeBytes ?? encBytes.length, sha256: body.sha256 ?? sha256, transferId, chunks: totalChunks, replicas: body.replicas, transport: profile.transport };
    }
    if (body?.error === 'sha256_mismatch' || st?.status === 422) throw permanentError('mesh_file_sha256_mismatch');
    await sleep(2000);
  }
  throw new Error('mesh_file_commit_timeout');
}

/**
 * Отправить файл целиком по mesh (открытый текст): шифрование существующим
 * encryptFileBytes + чанки выше. Возвращает objectId и ключ для payload.
 */
export async function sendFileViaMesh(
  bytes: Uint8Array,
  name: string,
  mime: string,
  chatId: string,
  opts: MeshFileUploadOpts = {},
): Promise<MeshFileUploadResult & { key: string; rawKey: Uint8Array; plainSize: number }> {
  const enc = encryptFileBytes(bytes);
  const up = await uploadEncryptedViaMesh(enc.bytes, chatId, { ...opts, name, mime });
  return { ...up, key: toB64u(enc.rawKey), rawKey: enc.rawKey, plainSize: bytes.length };
}

/* ------------------------------------------------- стабильный шифрокусок --
 * Повтор из outbox перешифровывает файл каждый раз (encryptFileBytes со
 * случайным ключом): без кэша resume по mesh обрывался на новом шифртексте.
 * Кэшируем шифртекст+ключ под clientId сообщения: повтор после убийства
 * приложения продолжит ту же передачу с последнего подтверждённого чанка. */

const encKeyKey = (clientId: string, index: number) => `sg:meshfile:enckey:${clientId}:${index}`;
const encClientId = (clientId: string, index: number) => `${clientId}-enc${index}`;

export async function meshEncryptedCached(
  clientId: string,
  index: number,
  plainBytes: Uint8Array,
  meta: { name: string; mime: string; chatId: string },
): Promise<EncryptedFile> {
  try {
    const keyB64 = await kv.get(encKeyKey(clientId, index));
    const loaded = await loadPersistedBytes(encClientId(clientId, index)).catch(() => null);
    const cached = loaded?.files[0]?.bytes;
    if (keyB64 && cached?.length) {
      return { bytes: cached, rawKey: fromB64u(keyB64), size: cached.length };
    }
  } catch {
    /* нет кэша — шифруем заново */
  }
  const enc = encryptFileBytes(plainBytes);
  await persistBytes(encClientId(clientId, index), enc.bytes, {
    index: 0, name: meta.name, mime: meta.mime, chatId: meta.chatId,
  }).catch(() => undefined);
  await kv.set(encKeyKey(clientId, index), toB64u(enc.rawKey)).catch(() => undefined);
  return enc;
}

export async function clearMeshEncryptedCached(clientId: string, index: number): Promise<void> {
  await clearPersistedBytes(encClientId(clientId, index)).catch(() => undefined);
  await kv.remove(encKeyKey(clientId, index)).catch(() => undefined);
}

/* ------------------------------------------------------------ получение -- */

export interface MeshFileDownloadOpts {
  transport?: MeshFileTransport;
  signal?: AbortSignal;
  onProgress?: (p: MeshFileProgress) => void;
}

interface MeshPartBody {
  total?: number;
  totalChunks?: number;
  sizeBytes?: number;
  sha256?: string;
  data?: string;
}

interface RecvMeta {
  chunkSize: number;
  totalChunks: number;
  sizeBytes: number;
  sha256: string;
}

const recvMetaKey = (objectId: string) => `sg:meshfile:recv:${objectId}`;
const recvChunkKey = (objectId: string, i: number) => `sg:meshfile:recv:${objectId}:${i}`;

/**
 * Скачать объект кусками по mesh (офлайн-получатель): последовательно, как
 * длинное сообщение. Каждый кусок сразу в kv — убийство приложения посреди
 * докачки продолжает со следующего куска; в конце — сверка sha256 целиком.
 * На native kv — AsyncStorage (по ключу на кусок); на web localStorage-квота
 * может не удержать большой файл — resume там деградирует до RAM-доставки.
 */
export async function downloadObjectViaMesh(
  objectId: string,
  opts: MeshFileDownloadOpts = {},
): Promise<Uint8Array | null> {
  const profile: MeshFileProfile = meshFileProfileFromLink(getMeshLinkState(), opts.transport);
  const chunkSize = Math.min(8192, Math.max(160, opts.transport === 'lora' || (!opts.transport && profile.transport === 'lora') ? 192 : 3072));
  let meta: RecvMeta | null = null;
  try {
    const raw = await kv.get(recvMetaKey(objectId));
    meta = raw ? (JSON.parse(raw) as RecvMeta) : null;
    if (meta && meta.chunkSize !== chunkSize) meta = null;
  } catch {
    meta = null;
  }
  const parts: Uint8Array[] = [];
  if (meta) {
    for (let i = 0; i < meta.totalChunks; i += 1) {
      const raw = await kv.get(recvChunkKey(objectId, i)).catch(() => null);
      if (!raw) break;
      try {
        parts.push(fromB64(raw));
      } catch {
        break;
      }
    }
    if (parts.length === meta.totalChunks) {
      // Всё уже лежит: собираем минуя сеть.
      const whole = joinParts(parts);
      if (sha256Of(whole) === meta.sha256) {
        await clearRecv(objectId, meta.totalChunks);
        return whole;
      }
      parts.length = 0;
      meta = null;
    }
  }

  let total = meta?.totalChunks ?? 0;
  let sizeBytes = meta?.sizeBytes ?? 0;
  let sha256 = meta?.sha256 ?? '';
  for (let i = parts.length; ; i += 1) {
    if (opts.signal?.aborted) throw abortError();
    if (total && i >= total) break;
    const path = `/v1/objects/${encodeURIComponent(objectId)}/mesh-part?i=${i}&chunkSize=${chunkSize}`;
    let body: MeshPartBody | null = null;
    for (let attempt = 0; attempt < 3 && !body; attempt += 1) {
      const res = await meshHttpFetch(path).catch(() => null);
      if (res && res.status === 200) body = res.body as MeshPartBody;
      else if (res && (res.status === 403 || res.status === 404)) return null;
      else await sleep(800);
    }
    const bodyTotal = body?.total ?? body?.totalChunks;
    if (!body?.data || typeof bodyTotal !== 'number' || !body.sizeBytes || !body.sha256) return null;
    if (!total) {
      total = bodyTotal;
      sizeBytes = body.sizeBytes;
      sha256 = body.sha256;
      meta = { chunkSize, totalChunks: total, sizeBytes, sha256 };
      await kv.set(recvMetaKey(objectId), JSON.stringify(meta)).catch(() => undefined);
    }
    const bytes = fromB64(body.data);
    if (bytes.length !== meshFileChunkLength(sizeBytes, chunkSize, total, i)) return null;
    parts[i] = bytes;
    await kv.set(recvChunkKey(objectId, i), body.data).catch(() => undefined);
    opts.onProgress?.({ fraction: total ? (i + 1) / total : 0, receivedChunks: i + 1, totalChunks: total, transport: profile.transport });
  }
  const whole = joinParts(parts);
  if (whole.length !== sizeBytes || sha256Of(whole) !== sha256) {
    await clearRecv(objectId, total).catch(() => undefined);
    return null;
  }
  await clearRecv(objectId, total).catch(() => undefined);
  return whole;
}

function joinParts(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of parts) {
    whole.set(c, off);
    off += c.length;
  }
  return whole;
}

async function clearRecv(objectId: string, totalChunks: number): Promise<void> {
  await kv.remove(recvMetaKey(objectId)).catch(() => undefined);
  for (let base = 0; base < totalChunks; base += 500) {
    await Promise.all(
      Array.from({ length: Math.min(500, totalChunks - base) }, (_, k) =>
        kv.remove(recvChunkKey(objectId, base + k)).catch(() => undefined)),
    );
  }
}
