/**
 * Переписка по kMesh без Hub: телефоны обмениваются сообщениями напрямую через модули.
 *
 * Сообщение чата шифруется его ключом (серверным, сохранённым на телефоне, или ключом секретного чата), расходится
 * по кластеру широковещательно и читается теми, у кого этот ключ есть. Получатель отвечает подтверждением. Как только
 * у любого из участников появляется Hub, сообщение досылается на сервер (там оно шифруется серверным ключом чата),
 * а пометка «не на сервере» снимается. Поиск людей без Hub — открытый опрос телефонов кластера.
 */
import { gcm } from '@noble/ciphers/aes';
import { sha256 } from '@noble/hashes/sha2';
import { deflateSync, inflateSync } from 'fflate';
import { fromB64u, storage, utf8Decode, utf8Encode } from '../crypto/core';
import { randomBytes } from '../crypto/random';
import { kv } from '../crypto/storage';
import { getSession, type Chat, type SearchUser } from '../data/api';
import { getCachedChats, getCachedMe } from '../data/cache';
import { loadChatKey, peekServerChatKey, type MessagePayload } from '../data/chatkit';
import {
  MESH_VOICE_MIME,
  MESH_VOICE_PEER_MAX_SEGMENTS,
  meshVoicePeerFits,
  meshVoiceText,
  parseMeshVoiceText,
} from '../data/voiceMesh';
import { queueRelay, signRelay } from '../kmesh/v1/relay';
import { encodeEnvelope, type DataEnvelope } from '../kmesh/v2/envelope';
import { sendKmeshPeerPayloadAsync } from '../kmesh/v1/runtime';
import { ensureMeshEvents, meshHttpAvailable, sendTextViaData, splitSegments } from './meshHttp';

export const SCHEME_PEER = 4;
export const SCHEME_PEER_OPEN = 5;
const ACK_WAIT_MS = 25_000;
/* Пауза между сегментами одного кадра. Запись и так ждёт подтверждения BLE
 * (transmit → sendKmeshPeerPayloadAsync), поэтому 150 мс были чистой задержкой:
 * голосовое на 58 сегментов стояло 8,7 с только в этих паузах. 40 мс даёт модулю
 * разгрузить очередь ESP-NOW, не растягивая длинный кадр втрое. */
const SEGMENT_PAUSE_MS = 40;
const PENDING_KEY = 'sg:kmesh:peer-pending';

type Frame =
  | {
      t: 'msg';
      c: string;
      m: string;
      u: string;
      n: string;
      ts: number;
      p: MessagePayload;
      r?: string;
      x?: string;
      s?: string;
    }
  | { t: 'ack'; c: string; m: string; u: string }
  | { t: 'who'; i: number; q: string }
  | { t: 'iam'; i: number; user: SearchUser };

export interface PeerMessage {
  chatId: string;
  clientId: string;
  senderUserId: string;
  senderUsername: string;
  createdAt: string;
  payload: MessagePayload;
  replyTo: string | null;
  scheme: 'server' | 'e2e';
}
export type PeerEvent =
  | { type: 'message'; message: PeerMessage }
  | { type: 'delivered'; chatId: string; clientId: string }
  | { type: 'saved'; chatId: string; clientId: string }
  | { type: 'failed'; chatId: string; clientId: string; label: string };

export const VOICE_TOO_LONG_LABEL =
  'Голосовое слишком длинное для прямой передачи без шлюза — отправьте когда появится сеть';
export const TEXT_TOO_LONG_LABEL =
  'Сообщение слишком длинное для прямой передачи без шлюза — отправьте когда появится сеть';

/**
 * Постоянная (ядовитая для mesh-очереди) ошибка: кадр физически не влезает в сегменты KS.
 * meshLink по permanent=true снимает элемент с очереди и идёт дальше; outbox сообщение хранит,
 * пузырь получает честный статус через событие failed. Повторять тем же путём бессмысленно.
 */
export class MeshTooLongError extends Error {
  readonly permanent = true;
  constructor(label: string) {
    super(label);
    this.name = 'MeshTooLongError';
  }
}

function failTooLong(chatId: string, clientId: string | undefined, label: string): never {
  if (clientId) emit({ type: 'failed', chatId, clientId, label });
  throw new MeshTooLongError(label);
}

const listeners = new Set<(e: PeerEvent) => void>();
export function onPeerEvent(fn: (e: PeerEvent) => void): () => void {
  ensureMeshEvents();
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = (e: PeerEvent) => listeners.forEach((fn) => fn(e));

const keyIdOf = (text: string): number => {
  const h = sha256(utf8Encode(text));
  return (h[0] | (h[1] << 8) | (h[2] << 16) | (h[3] << 24)) >>> 0;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function myChats(): Chat[] {
  return getCachedChats(getCachedMe()?.username ?? getSession()?.username) ?? [];
}

async function chatKeyFor(chat: Chat): Promise<{ key: Uint8Array; scheme: 'server' | 'e2e' } | null> {
  if (chat.encryption === 'e2e') {
    const keys = await storage.loadKeys();
    const key = keys ? await loadChatKey(chat.id, keys).catch(() => null) : null;
    return key ? { key, scheme: 'e2e' } : null;
  }
  const key = await peekServerChatKey(chat.id).catch(() => null);
  return key ? { key, scheme: 'server' } : null;
}

/** Кадр → тела DATA. Повтор отправляет те же куски: получатель добирает только недостающие. */
function pack(frame: Frame, scheme: number, keyId: number, key: Uint8Array | null): Uint8Array[] {
  const plain = deflateSync(utf8Encode(JSON.stringify(frame)), { level: 9 });
  const nonce = randomBytes(12);
  const ciphertext = key ? gcm(key, nonce).encrypt(plain) : plain;
  const envelope = encodeEnvelope({ scheme, flags: 0, keyId, nonce, ciphertext });
  return splitSegments(envelope, ((nonce[0] << 8) | nonce[1]) & 0xffff);
}

async function transmit(parts: Uint8Array[]): Promise<boolean> {
  for (let i = 0; i < parts.length; i += 1) {
    // Ждём фактической записи кадра в модуль: иначе десятки сегментов
    // копятся в очереди BLE и часть кадров отбрасывается по старости.
    if (!(await sendKmeshPeerPayloadAsync(parts[i]))) return false;
    if (i + 1 < parts.length) await wait(SEGMENT_PAUSE_MS);
  }
  return true;
}

/* ---------------------------------------------------------------- отправка --- */

interface Pending {
  chatId: string;
  clientId: string;
  text: string;
}
const acked = new Map<string, () => void>();
const packedMessages = new Map<string, Uint8Array[]>();

function textToPayload(text: string): MessagePayload {
  const voice = parseMeshVoiceText(text);
  if (!voice) return { text };
  const { data } = voice;
  const file = {
    id: 'inline',
    key: '',
    name: voice.name,
    mime: MESH_VOICE_MIME,
    size: fromB64u(data).length,
    duration: voice.seconds,
    data,
  };
  return { text: '', file, files: [file] };
}

async function readPending(): Promise<Pending[]> {
  try {
    return JSON.parse((await kv.get(PENDING_KEY)) ?? '[]') as Pending[];
  } catch {
    return [];
  }
}
const writePending = (list: Pending[]) => kv.set(PENDING_KEY, JSON.stringify(list.slice(-200)));

/** Отправить сообщение телефонам кластера. true — хотя бы один участник подтвердил приём. */
export async function sendPeerMessage(chatId: string, text: string, clientId: string): Promise<boolean> {
  ensureMeshEvents();
  const session = getSession();
  const chat = myChats().find((c) => c.id === chatId);
  const sealed = chat ? await chatKeyFor(chat) : null;
  if (!session || !sealed) return false;
  let parts = packedMessages.get(clientId);
  if (!parts) {
    const ts = Date.now();
    const voice = parseMeshVoiceText(text);
    // Оценка ДО сборки кадра: минутное голосовое Codec2 1300 — ~58 сегментов (влезает), старые
    // Opus12-записи — ~471 при потолке total=255. Кадр не собираем и в радио не отдаём:
    // вызывающий решает (шлюз), а без него — честный отказ.
    if (voice && !meshVoicePeerFits(voice.data.length)) {
      failTooLong(chatId, clientId, VOICE_TOO_LONG_LABEL);
    }
    const frame: Frame = {
      t: 'msg',
      c: chatId,
      m: clientId,
      u: session.userId,
      n: session.username,
      ts,
      p: textToPayload(text),
    };
    // Подпись автора: по ней Hub примет копию от любого участника, даже если автор в сеть так и не вышел.
    // Голосовое подписываем той же строкой: canonical хэширует текст целиком, для маркера это
    // строка «\u0001c2v…:секунды:base64url» — подменить аудио под подписью нельзя.
    const keys = await storage.loadKeys();
    if (keys && sealed.scheme === 'server') {
      frame.x = Array.from(randomBytes(8), (b) => b.toString(16).padStart(2, '0')).join('');
      frame.s = signRelay(keys.identityPriv, frame.x, chatId, ts, text);
    }
    try {
      parts = pack(frame, SCHEME_PEER, keyIdOf(chatId), sealed.key);
    } catch {
      // splitSegments отказался резать (>255): байт total обернулся бы — это та же стена.
      failTooLong(chatId, clientId, voice ? VOICE_TOO_LONG_LABEL : TEXT_TOO_LONG_LABEL);
    }
    // Точная проверка по факту (оценка — только отсечка дешёвой): peer-пути держим ≤240 сегментов.
    if (parts!.length > MESH_VOICE_PEER_MAX_SEGMENTS) {
      failTooLong(chatId, clientId, voice ? VOICE_TOO_LONG_LABEL : TEXT_TOO_LONG_LABEL);
    }
    packedMessages.set(clientId, parts!);
  }
  const answer = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), ACK_WAIT_MS + parts!.length * SEGMENT_PAUSE_MS);
    acked.set(clientId, () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  if (!(await transmit(parts))) return false;
  const ok = await answer;
  acked.delete(clientId);
  if (!ok) return false;
  packedMessages.delete(clientId);
  // И голосовое тоже — в список досылки на Hub: по нему flushPeerPending отправит медиа на сервер.
  const list = await readPending();
  await writePending([...list.filter((p) => p.clientId !== clientId), { chatId, clientId, text }]);
  emit({ type: 'delivered', chatId, clientId });
  return true;
}

/** Появился Hub: свои сообщения, доставленные напрямую, досылаются на сервер. */
export async function flushPeerPending(send: (item: Pending) => Promise<boolean>): Promise<void> {
  const list = await readPending();
  if (!list.length) return;
  const done = new Set<string>();
  for (const item of list) if (await send(item).catch(() => false)) done.add(item.clientId);
  if (done.size) await writePending((await readPending()).filter((p) => !done.has(p.clientId)));
}

/* ------------------------------------------------------------------ поиск --- */

const searches = new Map<number, Map<string, SearchUser>>();

/** Кто из телефонов кластера подходит под запрос. */
export async function peerSearch(query: string, waitMs = 9_000): Promise<SearchUser[]> {
  ensureMeshEvents();
  const q = query.trim().replace(/^@+/, '').toLowerCase();
  if (q.length < 3) return [];
  const id = ((randomBytes(2)[0] << 8) | randomBytes(2)[1]) >>> 0;
  const found = new Map<string, SearchUser>();
  searches.set(id, found);
  const parts = pack({ t: 'who', i: id, q }, SCHEME_PEER_OPEN, 0, null);
  const sent = await transmit(parts);
  if (sent) await wait(waitMs);
  searches.delete(id);
  return [...found.values()];
}

/* ------------------------------------------------------------------ приём --- */

const seen = new Set<string>();
let answeredSearchAt = 0;

export async function handlePeerEnvelope(env: DataEnvelope): Promise<void> {
  const session = getSession();
  if (!session) return;
  try {
    if (env.scheme === SCHEME_PEER_OPEN) {
      const frame = JSON.parse(utf8Decode(inflateSync(env.ciphertext))) as Frame;
      if (frame.t === 'iam') {
        if (frame.user?.id && frame.user.id !== session.userId) searches.get(frame.i)?.set(frame.user.id, frame.user);
        return;
      }
      if (frame.t !== 'who' || searches.has(frame.i) || Date.now() - answeredSearchAt < 3_000) return;
      const me = getCachedMe();
      const q = String(frame.q ?? '').toLowerCase();
      if (!me || q.length < 3 || !`${me.username} ${me.displayName ?? ''}`.toLowerCase().includes(q)) return;
      answeredSearchAt = Date.now();
      // Только то, что и так видно в поиске: имя и логин, без картинки.
      const user = {
        id: session.userId,
        username: me.username,
        displayName: me.displayName ?? me.username,
      } as SearchUser;
      await wait(200 + Math.floor(Math.random() * 1500));
      await transmit(pack({ t: 'iam', i: frame.i, user }, SCHEME_PEER_OPEN, 0, null));
      return;
    }
    if (env.scheme !== SCHEME_PEER) return;
    for (const chat of myChats()) {
      if (keyIdOf(chat.id) !== env.keyId) continue;
      const sealed = await chatKeyFor(chat);
      if (!sealed) return;
      const frame = JSON.parse(utf8Decode(inflateSync(gcm(sealed.key, env.nonce).decrypt(env.ciphertext)))) as Frame;
      if ((frame.t !== 'msg' && frame.t !== 'ack') || frame.c !== chat.id || frame.u === session.userId) return;
      if (frame.t === 'ack') {
        acked.get(frame.m)?.();
        return;
      }
      // Подтверждаем каждый приём: прошлое подтверждение могло потеряться.
      void transmit(pack({ t: 'ack', c: chat.id, m: frame.m, u: session.userId }, SCHEME_PEER, env.keyId, sealed.key));
      if (seen.has(frame.m)) return;
      seen.add(frame.m);
      if (frame.x && frame.s) {
        // Подписанная копия для Hub: текст как есть, голосовое — той же строкой-маркером,
        // что подписал автор (relay-sync на Hub превратит маркер в медиа как mesh-text путь).
        const file = frame.p.file;
        const relayText = frame.p.text
          ? frame.p.text
          : file?.mime === MESH_VOICE_MIME && file.data
            ? meshVoiceText(file.data, file.duration ?? 1, file.name)
            : '';
        if (relayText) {
          void queueRelay({
            msgUuid: frame.x,
            chatId: chat.id,
            text: relayText,
            ts: frame.ts,
            sig: frame.s,
            clientId: frame.m,
          }).catch(() => undefined);
        }
      }
      emit({
        type: 'message',
        message: {
          chatId: chat.id,
          clientId: frame.m,
          senderUserId: frame.u,
          senderUsername: String(frame.n ?? ''),
          createdAt: new Date(frame.ts).toISOString(),
          payload: frame.p,
          replyTo: frame.r ?? null,
          scheme: sealed.scheme,
        },
      });
      return;
    }
  } catch {
    /* чужой или повреждённый кадр */
  }
}

/**
 * Отправка из очереди kMesh. Дерево решений (голос/текст × сервер/E2E × шлюз/пир):
 *
 * Текст, серверный чат: шлюз (mesh-text, Hub шифрует сам) → пир. Как раньше.
 * Текст, E2E-чат: шлюз пробуется mesh-text'ом (Hub отвечает 409 e2e_chat — шифровать нечем),
 *   дальше пир кадром под ключом чата. Поведение не меняем.
 * Голосовое, серверный чат: шлюз (маркер → mesh-part частями, Hub превращает в медиа) → пир,
 *   ЕСЛИ голосовое влезает в peer-бюджет сегментов. Не влезает и шлюз недоступен/отказал —
 *   MeshTooLongError (постоянная): очередь снимает элемент, пузырь показывает причину, outbox хранит.
 * Голосовое, E2E-чат: ТОЛЬКО пир. Маркер с открытым аудио в Hub не идёт никогда: mesh-text
 *   зашифровал бы его серверным ключом (у E2E его нет), а конверт mesh-envelope голосовое
 *   не несёт. Кадр пира сеется ключом чата (scheme 4 умеет E2E-ключ) — получатель расшифровывает сам.
 *   Нет подтверждения пира → false (очередь повторит), переполнение сегментов → постоянная ошибка.
 */
export async function deliverMeshText(chatId: string, text: string, clientId?: string): Promise<boolean> {
  const chat = myChats().find((c) => c.id === chatId);
  const e2e = chat?.encryption === 'e2e';
  const voice = parseMeshVoiceText(text);
  const gateway = meshHttpAvailable();
  const hubFirst = gateway && Date.now() >= hubDownUntil;

  if (voice && e2e) {
    if (!clientId) return false;
    return sendPeerMessage(chatId, text, clientId);
  }
  if (hubFirst) {
    if (await sendTextViaData(chatId, text, clientId)) return saved(chatId, clientId);
    if (!e2e) hubDownUntil = Date.now() + 120_000;
  }
  const peerFits = !voice || meshVoicePeerFits(voice.data.length);
  if (clientId && peerFits && (await sendPeerMessage(chatId, text, clientId))) return true;
  if (hubFirst) {
    // Шлюз уже пробовали в этой попытке. Голосовому, не влезшему в peer-сегменты, идти некуда —
    // постоянная ошибка сейчас честнее, чем шесть повторов по полторы минуты в очереди.
    // Влезающее голосовое без подтверждения пира — обычный временный отказ (false, повторит очередь).
    if (voice && !peerFits) failTooLong(chatId, clientId, VOICE_TOO_LONG_LABEL);
    return false;
  }
  if (voice && !meshVoicePeerFits(voice.data.length)) {
    // Шлюз в этой попытке ещё не пробовали (пауза hubDownUntil): попробуем его один раз,
    // а если пути на Hub нет вообще — постоянная ошибка с честным текстом.
    if (gateway && (await sendTextViaData(chatId, text, clientId))) {
      hubDownUntil = 0;
      return saved(chatId, clientId);
    }
    failTooLong(chatId, clientId, VOICE_TOO_LONG_LABEL);
  }
  // Напрямую никто не принял, а Hub в этой попытке ещё не пробовали: пауза после его отказа не должна копить очередь.
  const sent = await sendTextViaData(chatId, text, clientId);
  if (!sent) return false;
  hubDownUntil = 0;
  return saved(chatId, clientId);
}
let hubDownUntil = 0;

/** Hub подтвердил сохранение: пузырь получает «доставлено», из очереди досылки сообщение убирается. */
function saved(chatId: string, clientId?: string): true {
  if (clientId) {
    void import('../data/db').then((m) => m.removeOutbox(clientId)).catch(() => undefined);
    emit({ type: 'saved', chatId, clientId });
  }
  return true;
}
