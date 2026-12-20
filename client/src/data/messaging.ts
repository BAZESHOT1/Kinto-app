/**
 * Механика сообщений: каждая отправка шифруется на устройстве, конверт кладётся
 * напрямую на 3 реплики узлов (init → PUT → commit) и регистрируется в Hub.
 * Если связь недоступна — сообщение остаётся в локальной очереди и будет
 * доставлено автоматически.
 */
import { stickerFallback } from './stickers';
import { getSendTopic } from './topicContext';
import * as api from './api';
import type { Chat, ChatEncryption, Envelope, InlineButton, MessageReaction, MessageTranscript, PollHeader } from './api';
import {
  decryptPayload,
  encryptForChat,
  getServerChatKey,
  loadChatKey,
  peekServerChatKey,
  topUpAllKeys,
  type ChatEnvelopeHeader,
  type MessagePayload,
} from './chatkit';
import { blurOfImage } from './blur';
import { uploadEnvelope, downloadObject } from './chatkit';
import {
  decryptFileBytes,
  encryptFileBytes,
  fromB64u,
  toB64u,
  toB64,
  storage,
  type DeviceKeys,
  decryptBytes,
} from '../crypto/core';
import {
  clearPersistedBytes,
  dbGet,
  dbSet,
  enqueueOutbox,
  hasPersistedBytes,
  listOutbox,
  loadPersistedBytes,
  persistBytes,
  removeOutbox,
  updateOutboxState,
  type OutboxItem,
} from './db';
import { compressImage, mediaKindOf, uploadBytesWithProgress, type CompressResult, type UploadStage } from './uploader';
import { sendViaMesh, sendTextViaMesh, canSendViaMesh, isMeshCongested } from '../modules/meshLink';
import { getCachedMessages, loadCachedMessages } from './cache';
import { indexMessages, matchesSearchFilters, searchIndexHasChat, searchIndexedMessages, type MessageSearchFilters } from './messageSearchIndex';
import { markNonce } from './seenNonces';
import {
  dropVoiceRecache,
  getSelfVoice,
  getSelfVoiceFor,
  isVoiceAttachment,
  listVoiceRecache,
  MESH_VOICE_MIME,
  meshVoiceText,
  meshVoiceToWav,
  queueVoiceRecache,
  rememberSelfVoice,
  selfVoiceKeys,
} from './voiceMesh';
import { ensureLong, LONG_PLACEHOLDER, readLong, type LongRef } from './longText';
import { useStore } from '../state/useStore';

/**
 * Политика трафика: без интернета медиа можно отправить только через mesh
 * и только если сеть модулей не перегружена.
 */
function assertMediaTransport(): void {
  const online = useStore.getState().transportOnline;
  if (online) return;
  if (!canSendViaMesh()) {
    throw new Error('Нет связи с сервером. Подключите носимый модуль или дождитесь сети.');
  }
  if (isMeshCongested()) {
    throw new Error('Сеть модулей сейчас загружена — медиа отправить нельзя. Текст и поиск работают.');
  }
}

export type { OutboxItem } from './db';

/**
 * Дополнительные метаданные вложения, которые Hub/клиент добавляют к file:
 * миниатюра отдельным объектом, реальные размеры после конвертации и признак
 * «сервер ещё должен обработать». Поля лежат внутри зашифрованного payload.
 */
export interface MediaProcessMeta {
  /** Hub перекодировал объект: id/mime/size в file уже указывают на сжатый вариант. */
  processed?: boolean;
  /** Клиент не смог сжать/перекодировать: Hub должен обработать после загрузки. */
  needsServerProcess?: boolean;
  /** MIME до конвертации (HEIC/AVIF/TIFF/MOV…). */
  originalMime?: string;
  /** Почему сервер не обработал (unsupported_format, video_too_long, ffmpeg_failed…). */
  serverReason?: string;
  /** Отдельный объект-миниатюра: тот же ключ файла, дешёвое превью для ленты и пузыря. */
  thumb?: { id: string; mime: string; width?: number; height?: number };
  width?: number;
  height?: number;
  duration?: number;
}

/** Вложение с метаданными обработки (runtime-поля поверх MessagePayload['file']). */
export type MediaFile = NonNullable<MessagePayload['file']> & MediaProcessMeta;

export interface ViewMessage {
  id: string;
  seq: number;
  senderUsername: string;
  mine: boolean;
  createdAt: string;
  kind: string;
  text?: string;
  file?: MessagePayload['file'];
  /** Несколько вложений в одном сообщении (до 10). */
  files?: MessagePayload['files'];
  /** Метаданные обработки первого вложения (миниатюра, размеры после сервера). */
  media?: MediaProcessMeta;
  /** Пересланное сообщение: исходный отправитель. */
  forward?: MessagePayload['forward'];
  /** Подпись пользователя к пересылке (показывается под контентом оригинала). */
  caption?: MessagePayload['caption'];
  imageUri?: string;
  replyTo?: string | null;
  edited?: boolean;
  reactions?: MessageReaction[];
  /** Опрос (kind='poll'): метаданные из header.poll + результаты с Hub. */
  poll?: PollHeader;
  /** Koin-чек (kind='koin_check'): состояние из header.check (accepted/status ведёт Hub). */
  check?: api.KoinCheckInfo;
  /** Инлайн-кнопки сообщения бота: строки из header.inlineButtons (нормализует Hub). */
  inlineButtons?: InlineButton[][];
  scheme?: 'server' | 'e2e';
  commentsCount?: number;
  delivered: boolean;
  /** Получатель открыл чат: две галочки. */
  read?: boolean;
  /** Голосовое прослушано получателем (свои сообщения): значок в карточке голосового. */
  played?: boolean;
  /** Расшифровка голосового с Hub (серверные чаты): текст+язык для показа и поиска. */
  transcript?: MessageTranscript;
  /** Состояние отправки через kMesh. */
  /** Длинное сообщение, тело которого ещё идёт по kMesh. */
  longRef?: LongRef;
  /** Получено по kMesh и ещё не перечитано с сервера. */
  viaMesh?: boolean;
  /** Передано напрямую по kMesh без Hub: сервер этого сообщения ещё не видел. */
  unsynced?: boolean;
  kmeshLabel?: string;
  /** KMesh msg_uuid: по нему приходят квитанции. */
  msgUuid?: string;
  failed: boolean;
  pending: boolean;
  /* ---- оптимистичная отправка (локальные данные, сервер их не присылает) ---- */
  /** Идентификатор сообщения, сгенерированный на клиенте до ответа сервера. */
  clientId?: string;
  /** Общий прогресс загрузки медиа 0..1. */
  uploadProgress?: number;
  /** Текущий этап загрузки; null — загрузка завершена/не медиа. */
  uploadStage?: UploadStage | null;
  /** Локальный data URI превью (web) до расшифровки серверного файла. */
  localPreview?: string;
  /** Пост опубликован от имени канала (композер канала). */
  asChannel?: boolean;
  /** Текстовый топик группы (header.topicId); нет значения — «Общий». */
  topicId?: string;
  /** Просмотры поста канала (приходит с конвертом). */
  viewsCount?: number;
  /* ---- системные сообщения о событиях группы (kind='system') ---- */
  /** Кто совершил действие (для акцента в тексте). */
  systemActor?: string;
  /** Второй участник события: пригласивший или исключённый. */
  systemTarget?: string;
  /** Тип события участника группы. */
  systemEvent?: string;
  /* ---- отложенное сообщение (только свои, до доставки) ---- */
  /** id строки scheduled_messages на Hub. */
  scheduledId?: string;
  /** ISO-время плановой отправки. */
  scheduledAt?: string;
}

/** Колбэки прогресса отправки медиа (экран держит их в своём состоянии). */
export interface AttachProgressCallbacks {
  onStage?: (stage: UploadStage) => void;
  onProgress?: (progress: number) => void;
  onPreview?: (dataUri: string) => void;
  onDone?: (message: ViewMessage) => void;
  onError?: (error: Error) => void;
}

export interface AttachSendOptions {
  replyTo?: string;
  clientId?: string;
  signal?: AbortSignal;
  /** Принудительно отправить файлы через kMesh (тест mesh-пути при живом интернете). */
  forceMeshFile?: boolean;
  /** Профиль транспорта mesh-файла: 'espnow' | 'lora' (без него — по INFO модуля). */
  meshFileTransport?: 'espnow' | 'lora';
  /** Сжать как аватар (меньше maxDim). */
  avatar?: boolean;
  /** Опубликовать от имени канала (для owner/admin/mod с правом publish). */
  asChannel?: boolean;
  /** ISO плановой отправки: вместо sendMessage конверт уходит в POST /scheduled (только онлайн). */
  scheduledAt?: string;
  /** Не сжимать и не перекодировать: отправить вложение как файл в исходном формате. */
  preserveOriginal?: boolean;
}

export type SendState = 'boxSending' | 'boxSent' | 'boxDelivered' | 'boxFailed';

/**
 * Дедупликация чтения ключей на время пачки: decryptMany расшифровывает
 * десятки конвертов одним Promise.all, и каждый вызов requireKeys/loadChatKey
 * иначе заново читал бы AsyncStorage и парсил весь словарь ключей чатов
 * (на native это десятки лишних round-trip'ов и JSON.parse при открытии
 * диалога). Временного кэша нет: как только чтение завершилось, следующий
 * вызов читает заново — ротация ключей подхватывается сразу.
 */
let deviceKeysInFlight: Promise<DeviceKeys | null> | null = null;
async function requireKeys(): Promise<DeviceKeys | null> {
  deviceKeysInFlight ??= storage.loadKeys().finally(() => {
    deviceKeysInFlight = null;
  });
  return deviceKeysInFlight;
}

const chatKeyInFlight = new Map<string, Promise<Uint8Array | null>>();
/** Тот же loadChatKey, но параллельные расшифровки одного чата делят одно чтение. */
function loadChatKeyShared(chatId: string, keys: DeviceKeys): Promise<Uint8Array | null> {
  const running = chatKeyInFlight.get(chatId);
  if (running) return running;
  const task = loadChatKey(chatId, keys)
    .catch(() => null)
    .finally(() => {
      chatKeyInFlight.delete(chatId);
    });
  chatKeyInFlight.set(chatId, task);
  return task;
}

function fromB64(b64: string): Uint8Array {
  const bin = atobCompat(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function atobCompat(s: string): string {
  if (typeof atob === 'function') return atob(s);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = s.replace(/[^A-Za-z0-9+/]/g, '');
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = alphabet.indexOf(clean[i]);
    const c1 = alphabet.indexOf(clean[i + 1]);
    const c2 = alphabet.indexOf(clean[i + 2]);
    const c3 = alphabet.indexOf(clean[i + 3]);
    out.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) out.push(((c1 & 15) << 4) | (c2 >> 2));
    if (c3 >= 0) out.push(((c2 & 3) << 6) | c3);
  }
  return out.map((n) => String.fromCharCode(n)).join('');
}

const MESH_UPLOAD_TIMEOUT_MS = 5_000;
/** Короткое окно HTTP на старте, пока WebSocket ещё не подтвердил статус. */
const STARTUP_HTTP_BUDGET_MS = 4_000;

function timeoutError(label: string): Error {
  const err = new Error(label);
  (err as Error & { name: string }).name = 'TimeoutError';
  return err;
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(timeoutError('http_timeout')), Math.max(250, ms));
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Загрузка конверта с жёстким лимитом времени. uploader уже умеет AbortSignal,
 * поэтому таймаут реально прерывает PUT, а не просто бросает гонку.
 * Пользовательская отмена (opts.signal) пробрасывается отдельно — её нельзя
 * путать с таймаутом и складывать сообщение в outbox.
 */
async function uploadEnvelopeBounded(
  bytes: Uint8Array,
  opts: { onProgress?: (progress: number) => void; signal?: AbortSignal },
  timeoutMs: number,
): Promise<{ objectId: string; size: number; replicas: number }> {
  if (opts.signal?.aborted) throw abortError();
  const controller = new AbortController();
  let timedOut = false;
  const onUserAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onUserAbort);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await uploadEnvelope(bytes, { ...opts, signal: controller.signal });
  } catch (error) {
    if (opts.signal?.aborted) throw abortError();
    if (timedOut) throw timeoutError('upload_timeout');
    throw error;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onUserAbort);
  }
}

/* ---------------------------------------------------------------- отправка */

export async function sendMessage(
  chatId: string,
  payload: MessagePayload,
  kind: string,
  myUsername: string,
  opts: {
    replyTo?: string;
    clientId?: string;
    onProgress?: (progress: number) => void;
    signal?: AbortSignal;
    /** Опубликовать от имени канала. */
    asChannel?: boolean;
    /** Схема чата: замок показываем только у секретных (E2E) чатов. */
    scheme?: 'e2e' | 'server';
    /** Только HTTP (досылка mesh-сообщений в Hub): без mesh-фолбэка и без повторов. */
    httpOnly?: boolean;
    /** Опрос (kind='poll'): метаданные уйдут в header.poll (hub-visible). */
    poll?: { question: string; options: string[]; multiple: boolean; anonymous: boolean };
    /** Пропустить HTTP и сразу отдать конверт в kMesh (mesh-файл: объект уже на Hub). */
    forceMeshEnvelope?: boolean;
  } = {},
): Promise<ViewMessage> {
  const clientId = opts.clientId ?? `loc-${Math.random().toString(16).slice(2, 10)}-${Date.now()}`;
  if (opts.signal?.aborted) throw abortError();
  const keys = await requireKeys();
  if (!keys) {
    return localFallback(chatId, payload, kind, myUsername, 'нет ключей устройства', clientId);
  }

  const transportState = useStore.getState();
  const online = transportState.transportOnline === true;
  const meshAvailable = canSendViaMesh();
  console.log('[msg]', 'send', { chatId, kind, online, meshAvailable, known: transportState.transportKnown, text: typeof payload.text === 'string' && payload.text.length });
  // Транспорт уже точно офлайн — HTTP не пробуем вовсе, сразу mesh/outbox.
  // Модуль на связи, а интернета у телефона нет (или он ещё не подтверждён): HTTP не ждём вовсе.
  // Раньше при known=false запрос ключа чата висел ~100 с, прежде чем сообщение уходило в mesh.
  const skipHttp = (transportState.transportKnown === true && !online) || (meshAvailable && !online);
  const httpStartedAt = Date.now();

  // Оффлайн через KMesh: текст уходит сразу через модуль, не дожидаясь
  // локального шифрования серверного чата (без сети ключа может не быть).
  if (skipHttp && meshAvailable && kind === 'text' && typeof payload.text === 'string' && payload.text) {
    const createdAt = new Date().toISOString();
    const sent = await sendTextViaMesh(chatId, payload.text, clientId);
    console.log('[msg]', 'offline fast path', { sent, chatId });
    if (sent) {
      return {
        id: clientId,
        clientId,
        seq: Number.MAX_SAFE_INTEGER,
        senderUsername: myUsername,
        mine: true,
        createdAt,
        kind,
        text: payload.text,
        file: payload.file,
        files: payload.files,
        replyTo: opts.replyTo ?? null,
        // Обычный чат остаётся серверным и через kMesh: замка у сообщения быть не должно.
        scheme: opts.scheme ?? 'server',
        reactions: [],
        delivered: false,
        failed: false,
        pending: true,
        // sendTextViaMesh=true означает лишь «взято в очередь»: модуль/пир/Hub ещё не приняли.
        kmeshLabel: 'В очереди kMesh',
        asChannel: opts.asChannel,
      };
    }
  }

  // режим чата определяет схему шифрования; без сети сохраняем прежний E2E-режим,
  // если для чата уже есть локальный ключ
  let chat: Chat | null = null;
  // Схему знает открытый экран (opts.scheme), а ключ уже локально: getChat не нужен,
  // это лишний сетевой roundtrip перед шифрованием/загрузкой.
  const schemeHint: ChatEncryption | null = opts.scheme ?? null;
  let needChat = !skipHttp && (online || !meshAvailable);
  if (needChat && schemeHint) {
    if (schemeHint === 'e2e') {
      if (!(await loadChatKey(chatId, keys).catch(() => null))) needChat = true;
    } else if (!(await peekServerChatKey(chatId).catch(() => null))) {
      needChat = true;
    }
  }
  // Если модуль доступен, а сеть ещё не подтверждена / уже потеряна — не ждём
  // 12-секундный HTTP-таймаут getChat: схему определим по локальному ключу.
  if (needChat) {
    try {
      const request = api.api.getChat(chatId);
      chat = online && !meshAvailable ? await request : await withDeadline(request, STARTUP_HTTP_BUDGET_MS).catch(() => null);
    } catch {
      chat = null;
    }
  }
  let encryption: ChatEncryption = chat?.encryption === 'e2e'
    ? 'e2e'
    : chat
      ? 'server'
      : schemeHint === 'e2e'
        ? 'e2e'
        : 'server';
  if (!chat && encryption !== 'e2e') {
    const local = await loadChatKey(chatId, keys).catch(() => null);
    if (local) encryption = 'e2e';
  }

  let encrypted: { ciphertext: string; nonce: string; header: ChatEnvelopeHeader };
  try {
    encrypted = await encryptForChat({ id: chatId, encryption }, payload, keys);
  } catch {
    // Ключа чата ещё нет (например, свежая установка на iOS без сети).
    // Не теряем сообщение: отправляем текст через KMesh, а outbox зашифрует
    // его постоянным ключом, когда Hub станет доступен.
    if (meshAvailable && kind === 'text' && typeof payload.text === 'string' && payload.text) {
      const sent = await sendTextViaMesh(chatId, payload.text, clientId);
      if (sent) {
        return {
          id: clientId,
          clientId,
          seq: Number.MAX_SAFE_INTEGER,
          senderUsername: myUsername,
          mine: true,
          createdAt: new Date().toISOString(),
          kind,
          text: payload.text,
          replyTo: opts.replyTo ?? null,
          scheme: encryption,
          reactions: [],
          delivered: false,
          failed: false,
          pending: true,
          kmeshLabel: 'В очереди kMesh',
          asChannel: opts.asChannel,
        };
      }
    }
    return localFallback(chatId, payload, kind, myUsername, 'ключ чата ещё не получен', clientId);
  }

  const { ciphertext, nonce, header } = encrypted;
  const bytes = fromB64u(ciphertext);
  const createdAt = new Date().toISOString();
  const headerObj: ChatEnvelopeHeader = {
    ...header,
    clientId,
    ...(opts.poll
      ? {
          poll: {
            question: opts.poll.question,
            options: opts.poll.options,
            multiple: opts.poll.multiple,
            anonymous: opts.poll.anonymous,
          },
        }
      : {}),
    ...(opts.asChannel ? ({ asChannel: true } as object) : {}),
    ...(getSendTopic(chatId) ? ({ topicId: getSendTopic(chatId) } as object) : {}),
  };

  const draft: ViewMessage = {
    id: clientId,
    seq: Number.MAX_SAFE_INTEGER,
    senderUsername: myUsername,
    mine: true,
    createdAt,
    kind,
    text: payload.text,
    file: payload.file,
    files: payload.files,
    forward: payload.forward,
    caption: payload.caption,
    replyTo: opts.replyTo ?? null,
    scheme: header.scheme,
    reactions: [],
    ...(opts.poll
      ? {
          poll: {
            ...opts.poll,
            closed: false,
            results: { counts: opts.poll.options.map(() => 0), voters: 0, myChoices: null, closed: false },
          } satisfies PollHeader,
        }
      : {}),
    delivered: false,
    failed: false,
    pending: true,
    clientId,
    asChannel: opts.asChannel,
    topicId: getSendTopic(chatId) ?? undefined,
  };

  const item: Omit<OutboxItem, 'state' | 'attempts'> & {
    senderUserId?: string;
    senderUsername?: string;
    text?: string;
    file?: unknown;
    files?: unknown;
    replyTo?: string;
  } = {
    id: clientId,
    chatId,
    objectId: '',
    nonce,
    header: JSON.stringify({ ...headerObj, ...(opts.replyTo ? { replyTo: opts.replyTo } : {}) }),
    kind,
    createdAt,
    clientId,
    envelopeB64: ciphertext,
    // Для mesh-получателя: без Hub он не знает автора иначе.
    senderUserId: api.getSession()?.userId,
    senderUsername: myUsername,
    text: payload.text,
    file: payload.file,
    files: payload.files,
    replyTo: opts.replyTo,
  };

  try {
    // Нет транспорта — не ждём HTTP-таймаут, сразу mesh/outbox.
    if (skipHttp) throw timeoutError('offline_transport');
    if (opts.forceMeshEnvelope) throw timeoutError('forced_mesh');
    const uploadBudget = online && !meshAvailable
      ? MESH_UPLOAD_TIMEOUT_MS
      : Math.max(1_500, Math.min(MESH_UPLOAD_TIMEOUT_MS, STARTUP_HTTP_BUDGET_MS - (Date.now() - httpStartedAt)));
    const uploaded = await uploadEnvelopeBounded(
      bytes,
      {
        onProgress: opts.onProgress ? (p) => opts.onProgress?.(Math.max(0, Math.min(1, p))) : undefined,
        signal: opts.signal,
      },
      uploadBudget,
    );
    item.objectId = uploaded.objectId;
    if (opts.signal?.aborted) throw abortError();
    const registerRequest = api.api.sendMessage(chatId, {
      objectId: uploaded.objectId,
      nonce,
      header: headerObj,
      kind,
      clientId,
      replyTo: opts.replyTo,
      // Поле контракта data-слоя: публикация от имени канала.
      ...(opts.asChannel ? { asChannel: true } : {}),
      // Короткий предпросмотр для push (только для текста, не для E2E-секретов).
      ...(kind === 'text' ? { pushText: stickerFallback(String(payload.text ?? '')).slice(0, 300) } : {}),
      ...(kind === 'poll' && opts.poll ? { pushText: `📊 Опрос: ${opts.poll.question}`.slice(0, 300) } : {}),
      // Шифротекст небольшого сообщения: получатели показывают его сразу, не скачивая с узлов.
      ...(ciphertext.length <= 8192 ? { inlineB64: ciphertext } : {}),
    } as never);
    const saved = online && !meshAvailable
      ? await registerRequest
      : await withDeadline(
          registerRequest,
          Math.max(1_500, STARTUP_HTTP_BUDGET_MS - (Date.now() - httpStartedAt)),
        );
    // Hub обязан вернуть сохранённое сообщение с id/seq. Иначе это не доставка.
    if (!saved || typeof (saved as { id?: unknown }).id !== 'string' || !Number.isFinite(Number((saved as { seq?: unknown }).seq))) {
      throw new Error('message_not_registered');
    }
    await removeOutbox(clientId);
    // Конверт ушёл в Hub: сохранённые байты медиа больше не нужны для повтора.
    await clearPersistedBytes(clientId).catch(() => undefined);
    return {
      ...draft,
      id: (saved as { id: string }).id,
      seq: Number((saved as { seq: number }).seq),
      createdAt: (saved as { createdAt?: string }).createdAt ?? createdAt,
      delivered: true,
      pending: false,
      clientId,
    };
  } catch (e) {
    // отмена пользователем не должна попадать в офлайн-очередь
    if (opts.signal?.aborted) throw abortError();
    // Досылка mesh-сообщения в Hub: только HTTP, без повторной отправки в mesh.
    if (opts.httpOnly) throw e;
    void e;
    // Нет интернета, но подключён модуль — отдаём шифротекст в USB/BLE mesh.
    // Голосовое kMesh: маркер уходит в mesh-очередь в обоих режимах чата; дальше решает
    // deliverMeshText — серверный чат уходит на Hub через шлюз (Hub превратит маркер в медиа),
    // E2E-чат — только напрямую пиру под ключом чата: открытую запись Hub получать не должен.
    const voice = payload.file?.mime === MESH_VOICE_MIME ? payload.file : undefined;
    // Mesh-файл: объект уже собран Hub'ом — конверт регистрируем через Hub (mesh-envelope),
    // чтобы получатель вне кластера отправителя нашёл сообщение и объект (куски — по открытию).
    let viaMesh = false;
    if (!voice?.data && opts.forceMeshEnvelope) {
      const { sendEnvelopeViaData } = await import('../modules/meshHttp');
      viaMesh = await sendEnvelopeViaData(chatId, {
        kind, nonce, ciphertext,
        scheme: header.scheme, keyVersion: header.keyVersion, clientId, replyTo: opts.replyTo,
      }).catch(() => false);
    }
    if (!viaMesh) {
      viaMesh = voice?.data
        ? await sendTextViaMesh(chatId, meshVoiceText(voice.data, voice.duration ?? 1, voice.name), clientId)
        : await sendViaMesh(chatId, item);
    }
    console.log('[msg]', 'http failed, via mesh', { viaMesh, chatId });
    if (viaMesh) {
      // Оставляем сообщение в очереди: получатель уже увидел его через mesh,
      // но Hub ещё не знает о нём. При появлении интернета оно уйдёт на сервер
      // (идемпотентно по clientId), и история не потеряется после перезапуска.
      const queued = await enqueueOutbox(item).then(() => true).catch(() => false);
      // Шифротекст надёжно в очереди: повтор по envelope, байты файла уже не нужны.
      if (queued) await clearPersistedBytes(clientId).catch(() => undefined);
      // Честно «в очереди»: true от sendTextViaMesh — постановка в очередь, не приём модулем/пиром/Hub.
      return { ...draft, delivered: false, pending: true, clientId, kmeshLabel: 'В очереди kMesh' };
    }
    // связь недоступна (нет интернета и модуля): держим шифротекст в очереди
    item.objectId = '';
    await enqueueOutbox(item);
    await clearPersistedBytes(clientId).catch(() => undefined);
    return { ...draft, delivered: false, pending: true, failed: false, clientId };
  }
}

async function localFallback(
  chatId: string,
  payload: MessagePayload,
  kind: string,
  myUsername: string,
  reason: string,
  clientId?: string,
): Promise<ViewMessage> {
  void chatId; void payload; void kind; void reason; void clientId;
  return {
    id: clientId ?? `local-${Date.now()}`,
    seq: 0,
    senderUsername: myUsername,
    mine: true,
    createdAt: new Date().toISOString(),
    kind,
    // Ключей устройства нет — сообщение остаётся в ленте без красной ошибки,
    // отправим после синхронизации ключей.
    text: payload.text,
    file: payload.file,
    files: payload.files,
    failed: false,
    delivered: false,
    pending: true,
    clientId,
  };
}

function abortError(): Error {
  const err = new Error('upload_aborted');
  (err as Error & { name: string }).name = 'AbortError';
  return err;
}

/** Ретрай накопленных сообщений — вызывается из транспорта при появлении связи. */
/** После стольких неудач элемент уходит в карантин (state='failed', только ручной повтор). */
export const OUTBOX_MAX_ATTEMPTS = 8;
/** Жёсткий дедлайн одной авто-попытки: зависший элемент не держит всю очередь. */
const OUTBOX_ITEM_DEADLINE_MS = 15_000;
/** Экспоненциальный backoff авто-повторов: 5с → 15с → 60с → 5мин (потолок). */
function outboxBackoffMs(attempts: number): number {
  const seq = [5_000, 15_000, 60_000, 300_000];
  return seq[Math.min(Math.max(attempts - 1, 0), seq.length - 1)]!;
}

/** Отправить один элемент очереди по HTTP. true — элемент ушёл и удалён из очереди. */
async function sendOutboxItem(item: OutboxItem, myUsername: string): Promise<boolean> {
  const ciphertext = item.objectId.startsWith('encrypted:') ? item.objectId.slice('encrypted:'.length) : item.envelopeB64;
  // Конверт уже разложен по узлам (objectId известен): байты повторно не грузим, только регистрируем.
  const knownObjectId = item.objectId && !item.objectId.startsWith('encrypted:') ? item.objectId : '';
  const controller = new AbortController();
  const run = async (): Promise<void> => {
    let objectId = knownObjectId;
    if (!objectId) {
      const uploaded = await uploadEnvelopeBounded(fromB64u(ciphertext), { signal: controller.signal }, OUTBOX_ITEM_DEADLINE_MS);
      objectId = uploaded.objectId;
    }
    // header из очереди уже содержит scheme/keyVersion/nonce/clientId
    const parsed = parseHeader(item.header);
    const queuedReplyTo = typeof parsed.replyTo === 'string' ? parsed.replyTo : undefined;
    const { replyTo: _queuedReplyTo, ...restHeader } = parsed;
    void _queuedReplyTo;
    const queuedPoll = parsePollHeader(restHeader);
    const header: ChatEnvelopeHeader = {
      scheme: restHeader.scheme === 'server' ? 'server' : 'e2e',
      ...(typeof restHeader.keyVersion === 'number' ? { keyVersion: restHeader.keyVersion } : {}),
      nonce: item.nonce,
      clientId: item.clientId,
      ...(queuedPoll
        ? { poll: { question: queuedPoll.question, options: queuedPoll.options, multiple: queuedPoll.multiple, anonymous: queuedPoll.anonymous } }
        : {}),
    };
    await api.api.sendMessage(item.chatId, {
      objectId,
      nonce: item.nonce,
      header,
      kind: item.kind,
      clientId: item.clientId,
      replyTo: queuedReplyTo,
      ...(parsed.asChannel === true ? { asChannel: true } : {}),
      ...(item.kind === 'text' && typeof (item as { text?: unknown }).text === 'string'
        ? { pushText: stickerFallback(String((item as { text?: string }).text)).slice(0, 300) }
        : {}),
      ...(ciphertext && ciphertext.length <= 8192 ? { inlineB64: ciphertext } : {}),
    } as never);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Гонка с дедлайном: upload прерывается по AbortController, регистрация — нет,
    // поэтому Hub-дедуп по clientId страхует от двойной доставки при позднем успехе.
    await Promise.race([
      run(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(timeoutError('outbox_item_timeout'));
        }, OUTBOX_ITEM_DEADLINE_MS);
      }),
    ]);
    await removeOutbox(item.id);
    await clearPersistedBytes(item.clientId).catch(() => undefined);
    void myUsername;
    return true;
  } catch (e) {
    const attempts = item.attempts + 1;
    const message = e instanceof Error ? e.message : String(e);
    try {
      if (attempts >= OUTBOX_MAX_ATTEMPTS) {
        // Карантин: больше авто-попыток каждые 45с не будет — только кнопка «Повторить» (retryOutboxItem сбрасывает счётчик).
        await updateOutboxState(item.id, 'failed', attempts, { nextAttemptAt: 0, lastError: message });
      } else {
        await updateOutboxState(item.id, 'pending', attempts, {
          nextAttemptAt: Date.now() + outboxBackoffMs(attempts),
          lastError: message,
        });
      }
    } catch {
      /* состояние сохранить не удалось — элемент останется с прежним счётчиком */
    }
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Повторить отправку одного сообщения (кнопка в меню/пузыре):
 * 1) элемент outbox — сброс backoff/карантина и досылка конверта (без повторной загрузки, если objectId известен);
 * 2) нет элемента — медиа, убитое во время загрузки файла: повтор с сохранёнными байтами (persistBytes).
 */
export async function retryOutboxItem(clientId: string): Promise<boolean> {
  const items = await listOutbox().catch(() => [] as OutboxItem[]);
  const item = items.find((i) => i.clientId === clientId || i.id === clientId);
  if (item) {
    await updateOutboxState(item.id, 'pending', 0, { nextAttemptAt: 0, lastError: '' }).catch(() => undefined);
    const me = useStore.getState().me?.username ?? '';
    return sendOutboxItem({ ...item, attempts: 0, state: 'pending', nextAttemptAt: 0 }, me);
  }
  const persisted = await loadPersistedBytes(clientId).catch(() => null);
  if (!persisted?.files.length) return false;
  const me = useStore.getState().me?.username ?? '';
  if (!me) return false;
  try {
    const vm = await attachManyAndSendWithProgress(persisted.chatId, persisted.files, persisted.text ?? '', me, {
      clientId,
      replyTo: persisted.replyTo,
      asChannel: persisted.asChannel,
    });
    return vm.delivered || Boolean(vm.scheduledId) || !vm.failed;
  } catch {
    return false;
  }
}

let flushOutboxInFlight: Promise<ViewMessage[]> | null = null;

/** Single-flight: параллельные триггеры (сеть/таймер/WS) делят один проход, а не гоняют очередь одновременно. */
export function flushOutbox(myUsername: string): Promise<ViewMessage[]> {
  if (flushOutboxInFlight) return flushOutboxInFlight;
  flushOutboxInFlight = (async () => {
    const keys = await requireKeys();
    if (!keys) return [];
    const items = await listOutbox();
    const out: ViewMessage[] = [];
    const now = Date.now();

    for (const item of items) {
      // Карантин и ещё не наступивший backoff авто-попыток пропускаем; ручной retry их сбрасывает.
      if (item.state === 'failed' || item.attempts >= OUTBOX_MAX_ATTEMPTS) continue;
      if (item.nextAttemptAt && item.nextAttemptAt > now) continue;
      const ok = await sendOutboxItem(item, myUsername);
      if (!ok) continue;
      const extra = item as OutboxItem & {
        text?: string;
        file?: ViewMessage['file'];
        files?: ViewMessage['files'];
      };
      out.push({
        id: item.clientId,
        seq: Number.MAX_SAFE_INTEGER,
        senderUsername: myUsername,
        mine: true,
        createdAt: item.createdAt,
        kind: item.kind,
        text: extra.text,
        ...(item.kind === 'poll' ? { poll: parsePollHeader(item.header) } : {}),
        file: extra.file,
        files: extra.files,
        delivered: true,
        failed: false,
        pending: false,
        clientId: item.clientId,
      });
    }
    return out;
  })().finally(() => {
    flushOutboxInFlight = null;
  });
  return flushOutboxInFlight;
}

export async function outboxCount(): Promise<number> {
  return (await listOutbox()).length;
}

/* --------------------------------------------------- отложенные сообщения -- */

/**
 * Планирование — ТОЛЬКО онлайн (v1): конверт шифруется и раскладывается по узлам
 * сейчас, Hub хранит objectId/nonce/header и доставит в sendAt через тот же
 * storeChatMessage, что и обычную отправку. Офлайн сообщение НЕ ставится в
 * локальную очередь — вызывающий экран показывает ошибку и возвращает черновик.
 */
export interface ScheduledServerRow {
  id: string;
  chatId: string;
  kind: string;
  objectId: string | null;
  nonce: string;
  header: unknown;
  envelopeB64?: string;
  replyTo: string | null;
  asChannel?: boolean;
  senderUserId?: string;
  senderUsername?: string;
  senderDeviceId?: string | null;
  clientId?: string | null;
  sendAt: string;
  status?: string;
  createdAt: string;
}

interface ScheduledError extends Error {
  status?: number;
  code?: string;
}

async function scheduledRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const run = async (force: boolean): Promise<Response> => {
    const token = await api.ensureAccessToken(force).catch(() => null);
    const headers = new Headers(init.headers ?? {});
    if (token) headers.set('authorization', `Bearer ${token}`);
    if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
    return fetch(`${api.apiBase}${path}`, { ...init, headers });
  };
  let res = await run(false);
  if (res.status === 401) res = await run(true);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; message?: string };
    const err = new Error(d.message || d.error || `scheduled_request_${res.status}`) as ScheduledError;
    err.status = res.status;
    err.code = d.error;
    throw err;
  }
  return data as T;
}

export interface ScheduleMessageOptions {
  sendAt: string;
  replyTo?: string;
  clientId?: string;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
  asChannel?: boolean;
}

export async function scheduleMessage(
  chatId: string,
  payload: MessagePayload,
  kind: string,
  myUsername: string,
  opts: ScheduleMessageOptions,
): Promise<ViewMessage> {
  if (kind === 'system' || kind === 'poll') throw new Error('unsupported_kind');
  if (!useStore.getState().transportOnline) {
    throw new Error('Отложенная отправка требует подключения к интернету. Сейчас сообщение не запланировано.');
  }
  if (opts.signal?.aborted) throw abortError();
  const keys = await requireKeys();
  if (!keys) throw new Error('Нет ключей устройства — запланировать сообщение нельзя.');
  const clientId = opts.clientId ?? `loc-${Math.random().toString(16).slice(2, 10)}-${Date.now()}`;

  // Те же шаги, что у обычной отправки: схема чата с Hub → шифрование → конверт на узлы.
  const chat = await api.api.getChat(chatId);
  const encrypted = await encryptForChat(
    { id: chat.id, encryption: chat.encryption === 'e2e' ? 'e2e' : 'server' },
    payload,
    keys,
  );
  const { ciphertext, nonce, header } = encrypted;
  const headerObj: ChatEnvelopeHeader = {
    ...header,
    clientId,
    ...(opts.asChannel ? ({ asChannel: true } as object) : {}),
    ...(getSendTopic(chatId) ? ({ topicId: getSendTopic(chatId) } as object) : {}),
  };
  const uploaded = await uploadEnvelopeBounded(
    fromB64u(ciphertext),
    { onProgress: opts.onProgress, signal: opts.signal },
    60_000,
  );
  if (opts.signal?.aborted) throw abortError();

  const saved = await scheduledRequest<ScheduledServerRow>(`/v1/chats/${chatId}/scheduled`, {
    method: 'POST',
    body: JSON.stringify({
      sendAt: opts.sendAt,
      objectId: uploaded.objectId,
      nonce,
      header: headerObj,
      kind,
      clientId,
      replyTo: opts.replyTo,
      ...(opts.asChannel ? { asChannel: true } : {}),
      ...(kind === 'text' ? { pushText: stickerFallback(String(payload.text ?? '')).slice(0, 300) } : {}),
      ...(ciphertext.length <= 8192 ? { inlineB64: ciphertext } : {}),
    }),
  });

  return {
    id: `sched:${saved.id}`,
    clientId,
    scheduledId: saved.id,
    scheduledAt: saved.sendAt,
    seq: Number.MAX_SAFE_INTEGER,
    senderUsername: myUsername,
    mine: true,
    createdAt: saved.createdAt ?? new Date().toISOString(),
    kind,
    text: payload.text,
    file: payload.file,
    files: payload.files,
    forward: payload.forward,
    caption: payload.caption,
    replyTo: opts.replyTo ?? null,
    scheme: header.scheme,
    reactions: [],
    delivered: false,
    failed: false,
    pending: true,
    asChannel: opts.asChannel,
    topicId: getSendTopic(chatId) ?? undefined,
  };
}

/** Свои отложенные сообщения чата с сервера, расшифрованные в пузыри (для сверки при входе в чат). */
export async function loadScheduledMessages(chat: Chat, myUsername: string): Promise<ViewMessage[]> {
  const all = await scheduledRequest<ScheduledServerRow[]>(`/v1/chats/${chat.id}/scheduled`);
  // В канале владелец/админ получает все отложенные строки (инструменты автора).
  // В ленте сообщений показываем только свои: чужие пузыри нельзя выдавать за mine.
  const rows = all.filter((r) => !r.senderUsername || r.senderUsername === myUsername);
  if (!rows.length) return [];
  const envs: Envelope[] = rows.map((r) => ({
    id: `sched:${r.id}`,
    seq: 0,
    chatId: chat.id,
    kind: r.kind,
    objectId: r.objectId,
    nonce: r.nonce,
    header: r.header,
    ...(r.envelopeB64 ? { envelopeB64: r.envelopeB64 } : {}),
    replyTo: r.replyTo ?? null,
    asChannel: r.asChannel ?? false,
    createdAt: r.createdAt,
    senderUserId: r.senderUserId ?? '',
    senderUsername: r.senderUsername || myUsername,
    senderDeviceId: r.senderDeviceId ?? '',
    clientId: r.clientId ?? undefined,
  }));
  const decrypted = await decryptMany(envs, chat, myUsername);
  return rows.map((r, i) => {
    const m = decrypted[i];
    return {
      ...(m ?? {
        id: `sched:${r.id}`,
        seq: 0,
        senderUsername: myUsername,
        mine: true,
        createdAt: r.createdAt,
        kind: r.kind,
        delivered: false,
        failed: true,
        pending: true,
      }),
      id: `sched:${r.id}`,
      clientId: r.clientId ?? undefined,
      scheduledId: r.id,
      scheduledAt: r.sendAt,
      pending: true,
      delivered: false,
    } as ViewMessage;
  });
}

export async function cancelScheduledMessage(scheduledId: string): Promise<void> {
  await scheduledRequest<{ ok: true }>(`/v1/scheduled/${encodeURIComponent(scheduledId)}`, { method: 'DELETE' });
}

/**
 * Отложенные публикации чата для экрана управления. В канале владелец и
 * администратор получают все pending-строки (Hub решает по роли), остальные —
 * только свои. Контент остаётся зашифрованным: показываем вид, время и автора.
 */
export async function listScheduledPosts(chatId: string): Promise<ScheduledServerRow[]> {
  const rows = await scheduledRequest<ScheduledServerRow[]>(`/v1/chats/${chatId}/scheduled`);
  return Array.isArray(rows) ? rows : [];
}

/** Перенести время отложенной публикации (автор или владелец/админ канала). */
export async function rescheduleScheduledMessage(scheduledId: string, sendAt: string): Promise<ScheduledServerRow> {
  return scheduledRequest<ScheduledServerRow>(`/v1/scheduled/${encodeURIComponent(scheduledId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ sendAt }),
  });
}

/* -------------------------------------------------------------- получение */

function parseHeader(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Шапка пересылки из header (опросы пересылает Hub: у них нет шифруемого payload). */
function parseForwardMeta(value: unknown): MessagePayload['forward'] | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const fromName = typeof raw.from_name === 'string' ? raw.from_name : '';
  if (!fromName) return undefined;
  return {
    from_name: fromName,
    ...(typeof raw.from_id === 'string' && raw.from_id ? { from_id: raw.from_id } : {}),
    ...(raw.hidden === true ? { hidden: true } : {}),
  };
}

/** Опрос из header.poll (или топ-левел poll конверта); битые варианты отбрасываем. */
export function parsePollHeader(header: unknown, topLevel?: unknown): PollHeader | undefined {
  const raw = (topLevel && typeof topLevel === 'object' && !Array.isArray(topLevel)
    ? topLevel
    : parseHeader(header).poll) as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const options = Array.isArray(raw.options) ? raw.options.filter((o): o is string => typeof o === 'string' && !!o.trim()).map((o) => o.trim()) : [];
  if (options.length < 2 || options.length > 10) return undefined;
  const question = typeof raw.question === 'string' ? raw.question : '';
  const resultsRaw = raw.results && typeof raw.results === 'object' ? (raw.results as Record<string, unknown>) : undefined;
  const countsRaw = Array.isArray(resultsRaw?.counts) ? resultsRaw.counts : [];
  const myChoicesRaw = resultsRaw?.myChoices;
  const originRaw = raw.origin && typeof raw.origin === 'object' && !Array.isArray(raw.origin)
    ? (raw.origin as Record<string, unknown>)
    : undefined;
  const origin =
    originRaw && typeof originRaw.chatId === 'string' && typeof originRaw.messageId === 'string'
      ? { chatId: originRaw.chatId, messageId: originRaw.messageId }
      : undefined;
  return {
    question,
    options,
    multiple: raw.multiple === true,
    anonymous: raw.anonymous === true,
    closed: raw.closed === true || resultsRaw?.closed === true,
    ...(origin ? { origin } : {}),
    ...(typeof raw.creatorId === 'string' ? { creatorId: raw.creatorId } : {}),
    ...(raw.canManage === true ? { canManage: true } : {}),
    ...(raw.canVote === true ? { canVote: true } : {}),
    results: {
      counts: options.map((_, i) => (typeof countsRaw[i] === 'number' ? Number(countsRaw[i]) : 0)),
      voters: typeof resultsRaw?.voters === 'number' ? Number(resultsRaw.voters) : 0,
      myChoices: Array.isArray(myChoicesRaw)
        ? myChoicesRaw.filter((c): c is number => typeof c === 'number' && Number.isInteger(c) && c >= 0 && c < options.length)
        : null,
      closed: raw.closed === true || resultsRaw?.closed === true,
    },
  };
}

/** Инлайн-кнопки бота из header.inlineButtons (или топ-левел конверта); битые строки/кнопки отбрасываем. */
export function parseInlineButtons(header: unknown, topLevel?: unknown): InlineButton[][] | undefined {
  const raw: unknown = topLevel !== undefined ? topLevel : parseHeader(header).inlineButtons;
  if (!Array.isArray(raw)) return undefined;
  const rows: InlineButton[][] = [];
  for (const rowRaw of raw) {
    if (!Array.isArray(rowRaw)) continue;
    const row: InlineButton[] = [];
    for (const btnRaw of rowRaw) {
      if (!btnRaw || typeof btnRaw !== 'object') continue;
      const b = btnRaw as Record<string, unknown>;
      const text = typeof b.text === 'string' ? b.text.trim() : '';
      if (!text) continue;
      const webAppRaw = b.webApp && typeof b.webApp === 'object' ? (b.webApp as Record<string, unknown>) : undefined;
      const webApp = webAppRaw
        ? {
            appId: typeof webAppRaw.appId === 'string' ? webAppRaw.appId : undefined,
            id: typeof webAppRaw.id === 'string' ? webAppRaw.id : undefined,
            miniAppId: typeof webAppRaw.miniAppId === 'string' ? webAppRaw.miniAppId : undefined,
            startParam: typeof webAppRaw.startParam === 'string' ? webAppRaw.startParam : undefined,
            start_param: typeof webAppRaw.start_param === 'string' ? webAppRaw.start_param : undefined,
            url: typeof webAppRaw.url === 'string' ? webAppRaw.url : undefined,
          }
        : undefined;
      const btn: InlineButton = {
        text,
        ...(typeof b.url === 'string' && b.url ? { url: b.url } : {}),
        ...(webApp && (webApp.appId || webApp.id || webApp.miniAppId || webApp.url) ? { webApp } : {}),
        ...(typeof b.callbackData === 'string' && b.callbackData ? { callbackData: b.callbackData } : {}),
      };
      if (btn.url || btn.webApp || btn.callbackData) row.push(btn);
    }
    if (row.length) rows.push(row);
  }
  return rows.length ? rows : undefined;
}

interface EnvelopeMeta {
  scheme: 'server' | 'e2e';
  keyVersion?: number;
  edited: boolean;
  replyTo: string | null;
  reactions: MessageReaction[];
}

/** Схема/версия/признак правки: старые конверты без scheme читаются как E2E. */
function envelopeMeta(env: Envelope): EnvelopeMeta {
  const h = parseHeader(env.header);
  // kMesh-сообщения из обычных чатов раньше синхронизировались без схемы: они под серверным ключом.
  const scheme: 'server' | 'e2e' =
    env.scheme ?? (h.scheme === 'server' ? 'server' : h.scheme === 'e2e' ? 'e2e' : h.kmeshV1 ? 'server' : 'e2e');
  let keyVersion = env.keyVersion;
  if (keyVersion === undefined && h.keyVersion !== undefined) {
    const n = Number(h.keyVersion);
    if (Number.isFinite(n)) keyVersion = n;
  }
  const replyTo = env.replyTo ?? (typeof h.replyTo === 'string' ? h.replyTo : null);
  return {
    scheme,
    keyVersion,
    edited: env.edited ?? h.edited === true,
    replyTo,
    reactions: env.reactions ?? [],
  };
}

/* ------------------------------------------------- кэш расшифровки (memo) --
 * Повторный refetch истории (каждые 60 c / фокус / реакция) раньше заново
 * скачивал 60 конвертов и расшифровывал их в НОВЫЕ объекты: структурное
 * равенство терялось, все пузыри перерисовывались. Теперь расшифрованный
 * ViewMessage кэшируется по идентичности конверта, и при совпадении ключа
 * возвращается ТОТ ЖЕ объект (structural sharing у источника).
 *
 * Ключ: chatId + myUsername + id сервера (clientId — fallback) + seq + kind +
 * sender + scheme/keyVersion + edited + nonce + objectId + fingerprint
 * inline-шифртекста (длина + голова/хвост) + replyTo/clientId. Правка
 * сообщения = новый nonce/objectId/edited → другой ключ. Long-сообщения
 * (env.long) не кэшируются: тело может догрузиться позже.
 *
 * Волатильная мета (reactions/viewsCount/commentsCount/poll-результаты)
 * НЕ входит в ключ: она меняется без перешифрования. При попадании в кэш
 * overlayFreshMeta сравнивает её по значению со свежим конвертом — если
 * совпала, возвращается кэшированный объект как есть; если изменилась
 * (новая реакция/голос), делается ОДИН дешёвый клон {...cached, ...meta}
 * без скачивания и крипты, и клон заменяет запись в кэше.
 *
 * Кэшированные объекты заморожены (shallow freeze): вызывающие, которым
 * нужны свои поля (read/pending/upload*), обязаны спредить {...m, ...patch},
 * а не мутировать — так кэш не загрязняется оверлеями экрана.
 * Неудачные расшифровки (failed: нет ключа/конверт не скачался) не кэшируем,
 * чтобы поздний успех не был заморожен ложным провалом.
 */
const DECRYPT_CACHE_MAX = 1000;
const decryptCache = new Map<string, ViewMessage>();

function reactionsValueEqual(a: MessageReaction[] | undefined, b: MessageReaction[] | undefined): boolean {
  const aa = a ?? [];
  const bb = b ?? [];
  if (aa === bb) return true;
  if (aa.length !== bb.length) return false;
  return aa.every((r, i) => {
    const s = bb[i];
    if (r === s) return true;
    const keys = new Set([...Object.keys(r), ...Object.keys(s as object)]);
    for (const k of keys) {
      if ((r as unknown as Record<string, unknown>)[k] !== (s as unknown as Record<string, unknown>)[k]) return false;
    }
    return true;
  });
}

function pollValueEqual(a: PollHeader | undefined, b: PollHeader | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.question !== b.question || a.multiple !== b.multiple || a.anonymous !== b.anonymous || a.closed !== b.closed) return false;
  if (a.options.length !== b.options.length || a.options.some((o, i) => o !== b.options[i])) return false;
  if (a.creatorId !== b.creatorId || a.canManage !== b.canManage || a.canVote !== b.canVote) return false;
  if (a.origin?.chatId !== b.origin?.chatId || a.origin?.messageId !== b.origin?.messageId) return false;
  const ra = a.results;
  const rb = b.results;
  if (!ra || !rb) return ra === rb;
  const ca = ra.myChoices;
  const cb = rb.myChoices;
  const choicesEq =
    (ca === null && cb === null) ||
    (ca !== null && cb !== null && ca.length === cb.length && ca.every((c, i) => c === cb[i]));
  return (
    ra.voters === rb.voters &&
    ra.closed === rb.closed &&
    ra.counts.length === rb.counts.length &&
    ra.counts.every((c, i) => c === rb.counts[i]) &&
    choicesEq
  );
}

function decryptCacheKey(env: Envelope, myUsername: string): string | null {
  if (env.long) return null;
  // Koin-чек меняет header.accepted/status на месте: кэш расшифровки отдал бы
  // устаревшую карточку после активаций — не кэшируем.
  if (env.kind === 'koin_check') return null;
  const meta = envelopeMeta(env);
  const h = parseHeader(env.header);
  const clientId = env.clientId ?? (typeof h.clientId === 'string' ? h.clientId : undefined);
  const idPart = env.id || clientId || '';
  if (!idPart) return null;
  const inlineSrc = env.envelopeB64 ?? (typeof h.ciphertextB64 === 'string' ? h.ciphertextB64 : '');
  const inlineFp = inlineSrc ? `${inlineSrc.length}:${inlineSrc.slice(0, 16)}:${inlineSrc.slice(-16)}` : '';
  const systemFp =
    env.kind === 'system'
      ? `${String(h.systemText ?? '')}|${String(h.actorUsername ?? '')}|${String(h.targetUsername ?? '')}|${String(h.event ?? '')}`
      : '';
  return [
    env.chatId ?? '',
    myUsername,
    env.senderUsername,
    idPart,
    env.seq,
    env.kind,
    meta.scheme,
    meta.keyVersion ?? '',
    meta.edited ? 1 : 0,
    env.nonce ?? '',
    env.objectId ?? '',
    inlineFp,
    systemFp,
    meta.replyTo ?? '',
    clientId ?? '',
  ].join('|');
}

/**
 * Свежая волатильная мета конверта поверх кэшированного базового объекта.
 * Совпала по значению — возвращаем cached как есть (тот же референс);
 * изменилась — один клон с новым poll/reactions (заморожен и положен в кэш
 * вызывающим), остальные поля кэша не трогаем.
 */
function overlayFreshMeta(cached: ViewMessage, env: Envelope): ViewMessage {
  const meta = envelopeMeta(env);
  const envHeader = parseHeader(env.header);
  const clientId = env.clientId ?? (typeof envHeader.clientId === 'string' ? envHeader.clientId : undefined);
  const envExt = env as Envelope & { asChannel?: boolean; viewsCount?: number };
  const poll = env.kind === 'poll' ? parsePollHeader(envHeader, env.poll) : undefined;
  const asChannel = envExt.asChannel === true || envHeader.asChannel === true;
  const topicId = typeof envHeader.topicId === 'string' ? envHeader.topicId : undefined;
  const sameReactions = reactionsValueEqual(cached.reactions, meta.reactions);
  const samePoll = pollValueEqual(cached.poll, poll);
  const sameTranscript =
    cached.transcript?.text === env.transcript?.text && cached.transcript?.lang === env.transcript?.lang;
  if (
    sameReactions &&
    samePoll &&
    sameTranscript &&
    cached.edited === meta.edited &&
    cached.replyTo === meta.replyTo &&
    cached.clientId === clientId &&
    cached.scheme === meta.scheme &&
    cached.commentsCount === env.commentsCount &&
    cached.viewsCount === envExt.viewsCount &&
    cached.asChannel === asChannel &&
    cached.topicId === topicId
  ) {
    return cached;
  }
  const next: ViewMessage = {
    ...cached,
    edited: meta.edited,
    replyTo: meta.replyTo,
    clientId,
    scheme: meta.scheme,
    commentsCount: env.commentsCount,
    viewsCount: envExt.viewsCount,
    asChannel,
    topicId,
    transcript: sameTranscript ? cached.transcript : env.transcript?.text ? env.transcript : undefined,
    reactions: sameReactions ? cached.reactions : meta.reactions,
    ...(env.kind === 'poll' ? { poll: samePoll ? cached.poll : poll } : {}),
  };
  return Object.freeze(next) as ViewMessage;
}

async function decryptWithKey(env: Envelope, rawKey: Uint8Array | null, myUsername: string): Promise<ViewMessage> {
  const key = decryptCacheKey(env, myUsername);
  if (key) {
    const cached = decryptCache.get(key);
    if (cached) {
      const overlaid = overlayFreshMeta(cached, env);
      // LRU-touch + (при изменившейся мете) заменить запись клоном.
      decryptCache.delete(key);
      decryptCache.set(key, overlaid);
      return overlaid;
    }
  }
  const result = await decryptWithKeyUncached(env, rawKey, myUsername);
  if (key && !result.failed && !result.longRef) {
    const frozen = Object.freeze(result) as ViewMessage;
    if (decryptCache.size >= DECRYPT_CACHE_MAX) {
      const oldest = decryptCache.keys().next().value;
      if (oldest !== undefined) decryptCache.delete(oldest);
    }
    decryptCache.set(key, frozen);
    return frozen;
  }
  return result;
}

async function decryptWithKeyUncached(env: Envelope, rawKey: Uint8Array | null, myUsername: string): Promise<ViewMessage> {
  const envHeader = parseHeader(env.header);
  // Сообщения, сохранённые через KMesh, держат шифртекст в header.
  if (!env.envelopeB64 && typeof envHeader.ciphertextB64 === 'string') {
    env = {
      ...env,
      envelopeB64: envHeader.ciphertextB64,
      nonce: env.nonce || (typeof envHeader.nonceB64 === 'string' ? envHeader.nonceB64 : env.nonce),
    };
  }
  const meta = envelopeMeta(env);
  // clientId может прийти полем конверта или из header — нужен для склейки
  // с оптимистичным сообщением без дублей.
  const clientId = env.clientId ?? (typeof envHeader.clientId === 'string' ? envHeader.clientId : undefined);
  const envExt = env as Envelope & { asChannel?: boolean; viewsCount?: number };
  const common = {
    id: env.id,
    seq: env.seq,
    clientId,
    senderUsername: env.senderUsername,
    mine: env.senderUsername === myUsername,
    createdAt: env.createdAt,
    kind: env.kind,
    replyTo: meta.replyTo,
    edited: meta.edited,
    reactions: meta.reactions,
    ...(env.kind === 'poll'
      ? { poll: parsePollHeader(envHeader, (env as Envelope).poll), forward: parseForwardMeta(envHeader.forward) }
      : {}),
    ...(env.kind === 'koin_check' ? { check: api.parseKoinCheckHeader(envHeader, (env as Envelope).check) } : {}),
    ...(env.transcript?.text ? { transcript: env.transcript } : {}),
    ...((() => { const ib = parseInlineButtons(envHeader, (env as Envelope).inlineButtons); return ib ? { inlineButtons: ib } : {}; })()),
    scheme: meta.scheme,
    commentsCount: env.commentsCount,
    asChannel: envExt.asChannel === true || envHeader.asChannel === true,
    topicId: typeof envHeader.topicId === 'string' ? envHeader.topicId : undefined,
    viewsCount: envExt.viewsCount,
  };
  // Системное сообщение нечего скачивать с узлов: текст лежит открытым в
  // header. Но KMesh-сообщения тоже приходят без objectId — у них шифртекст
  // лежит в header.ciphertextB64. Их обязательно расшифровываем, иначе в
  // ленте появляется «Зашифрованное сообщение» вместо текста.
  if (env.kind === 'koin_check') {
    // Koin-чек: карточка целиком из header.check (Hub ведёт accepted/status),
    // объекта на узлах нет и расшифровывать нечего. text оставляем для превью
    // списка чатов и цитат: сама карточка рисует подпись из check.text.
    const check = api.parseKoinCheckHeader(envHeader, (env as Envelope).check);
    return { ...common, text: check?.text ? `🎟 ${check.text}` : '🎟 Koin-чек', delivered: true, failed: false, pending: false };
  }
  if (env.kind === 'poll' && !env.objectId && !env.envelopeB64 && !env.long) {
    // Пересланный опрос: Hub создаёт копию-ссылку без шифротекста (вопрос и
    // варианты в header.poll). Не проваливаемся в system-ветку ниже.
    const question = (common as { poll?: Pick<PollHeader, 'question'> }).poll?.question ?? '';
    return { ...common, text: question, delivered: true, failed: false, pending: false };
  }
  if (env.kind === 'system' || (!env.objectId && !env.envelopeB64 && !env.long)) {
    const systemText = typeof envHeader.systemText === 'string' ? envHeader.systemText : '';
    return {
      ...common,
      kind: 'system',
      text: systemText,
      systemActor: typeof envHeader.actorUsername === 'string' ? envHeader.actorUsername : undefined,
      systemTarget: typeof envHeader.targetUsername === 'string' ? envHeader.targetUsername : undefined,
      systemEvent: typeof envHeader.event === 'string' ? envHeader.event : undefined,
      delivered: true,
      failed: false,
      pending: false,
    };
  }
  if (env.long && !env.envelopeB64) {
    // Длинное сообщение по kMesh: берём уже загруженное или показываем заглушку и забираем частями.
    const ref: LongRef = { chatId: env.chatId, id: env.id, nonce: env.nonce };
    const ready = await readLong(ref, rawKey);
    if (!ready) ensureLong(ref, rawKey);
    return {
      ...common,
      ...(ready ?? { text: LONG_PLACEHOLDER, longRef: ref }),
      delivered: true,
      failed: false,
      pending: false,
    };
  }
  if (!rawKey) {
    return { ...common, text: '', delivered: true, failed: true, pending: false };
  }
  const bytes = env.envelopeB64
    ? fromB64u(env.envelopeB64)
    : env.objectId
      ? await downloadObject(env.objectId)
      : null;
  // внимание: decryptPayload ожидает стандартный base64 (toB64), не base64url —
  // иначе fromB64 отбрасывает '-'/'_' и шифротекст повреждается.
  let payload = bytes ? await decryptPayload(rawKey, toB64(bytes), env.nonce) : null;
  if (!payload && bytes) {
    // Ранние KMesh-сообщения шифровали «голый» текст, а не JSON {text}.
    try {
      const plain = new TextDecoder().decode(decryptBytes(rawKey, toB64(bytes), env.nonce));
      if (plain) payload = { text: plain } as MessagePayload;
    } catch {
      /* не наш ключ */
    }
  }
  return {
    ...common,
    text: payload?.text ?? '',
    file: payload?.file,
    files: payload?.files,
    forward: payload?.forward,
    caption: payload?.caption,
    delivered: true,
    failed: !payload,
    pending: false,
  };
}

/** Старая сигнатура: расшифровка заранее полученным ключом (E2E). */
export async function decryptEnvelope(
  env: Envelope,
  rawKey: Uint8Array,
  myUsername: string,
): Promise<ViewMessage> {
  return decryptWithKey(env, rawKey, myUsername);
}

/**
 * Расшифровка с авто-выбором схемы: серверный ключ тянется с Hub (и кэшируется),
 * E2E-ключ — из локального хранилища устройства.
 */
export async function decryptEnvelopeAuto(env: Envelope, chat: Chat, myUsername: string): Promise<ViewMessage> {
  const meta = envelopeMeta(env);
  let rawKey: Uint8Array | null = null;
  try {
    if (meta.scheme === 'server') {
      rawKey = (await getServerChatKey(chat.id, meta.keyVersion)).key;
    } else {
      const keys = await requireKeys();
      rawKey = keys ? await loadChatKeyShared(chat.id, keys) : null;
    }
  } catch {
    rawKey = null;
  }
  // Запоминаем nonce: та же копия, пришедшая потом через kMesh, не станет дублем.
  markNonce(env.nonce);
  return decryptWithKey(env, rawKey, myUsername);
}

/**
 * Расшифровка пачки конвертов: первый — отдельно (прогревает кэш ключа чата), остальные —
 * параллельно. Раньше 60 сообщений расшифровывались строго по очереди.
 */
export async function decryptMany(envs: Envelope[], chat: Chat, myUsername: string): Promise<ViewMessage[]> {
  if (!envs.length) return [];
  const first = await decryptEnvelopeAuto(envs[0], chat, myUsername);
  const rest = await Promise.all(
    envs.slice(1).map((env) => decryptEnvelopeAuto(env, chat, myUsername).catch(() => null)),
  );
  return [first, ...rest.filter((m): m is ViewMessage => m !== null)];
}

/** Квитанции о доставке: один раз на сообщение и в фоне — лента не ждёт сеть. */
/*
 * Receipt-honesty gate (только этот хелпер, send pipeline не тронут): квитанцию шлём,
 * лишь когда экран подтвердил, что сообщение реально стало видимым (seq <= viewableSeq чата).
 * Сам fetch истории (loadChatMessages) квитанций больше не шлёт — иначе отправитель видел
 * «доставлено» у сообщений, которые получатель даже не открыл/не долистал.
 */
const receiptSent = new Set<string>();
const receiptViewableSeqByChat = new Map<string, number>();

/** Экран диалога сообщает максимальный seq, который пользователь фактически видел. */
export function noteReceiptViewableSeq(chatId: string, seq: number): void {
  if (!chatId || !(seq > 0)) return;
  receiptViewableSeqByChat.set(chatId, Math.max(receiptViewableSeqByChat.get(chatId) ?? 0, seq));
}

/** Сброс гейта при (пере)открытии чата: до нового viewability ничего не постим по старому seq. */
export function resetReceiptViewableSeq(chatId: string): void {
  if (chatId) receiptViewableSeqByChat.delete(chatId);
}

export function postReceiptsInBackground(chatId: string, envs: Envelope[], meId: string | null): void {
  const viewableSeq = receiptViewableSeqByChat.get(chatId) ?? 0;
  const todo = envs.filter(
    (env) =>
      env.senderUserId &&
      env.senderUserId !== meId &&
      !receiptSent.has(env.id) &&
      Number(env.seq) > 0 &&
      Number(env.seq) <= viewableSeq,
  );
  for (const env of todo) receiptSent.add(env.id);
  if (receiptSent.size > 20000) receiptSent.clear();
  void (async () => {
    for (const env of todo) {
      await api.api.postReceipt(chatId, env.id).catch(() => undefined);
    }
  })();
}

/** Первая страница истории: только последние сообщения одним indexed-запросом по (chat_id, seq). */
export const FIRST_PAGE_LIMIT = 50;

export async function loadChatMessages(chat: Chat, myUsername: string, limit = FIRST_PAGE_LIMIT): Promise<ViewMessage[]> {
  const keys = await requireKeys();
  // Ошибку сети не глотаем: вызывающий слой подставит сохранённую ленту,
  // а не затрёт кэш пустым массивом.
  const envs = await api.api.listMessages(chat.id, { limit });
  const meId = await currentUserId();
  const out: ViewMessage[] = await decryptMany(envs, chat, myUsername);
  postReceiptsInBackground(chat.id, envs, meId);

  // серверные ключи не требуют локального E2E-ключа; topUp делаем только для E2E
  const hasE2e = envs.some((env) => envelopeMeta(env).scheme === 'e2e');
  if (hasE2e && keys) {
    const rawKey = await loadChatKey(chat.id, keys);
    if (rawKey) await topUpAllKeys(chat.id, rawKey);
    else await dbSet('chatKey_missing:' + chat.id, '1');
  }

  // Локальные сообщения, которые ещё не подтверждены Hub (отправлены через
  // mesh, лежат в очереди или не успели уйти), обязаны оставаться в ленте
  // после повторного входа в чат. Раньше refetch затирал их кэшем сервера.
  const confirmedClients = new Set(out.map((m) => m.clientId).filter((v): v is string => Boolean(v)));
  const serverIds = new Set(out.map((m) => m.id));
  const pending: ViewMessage[] = [];
  try {
    for (const item of await listOutbox()) {
      if (item.chatId !== chat.id || !item.clientId || confirmedClients.has(item.clientId)) continue;
      const extra = item as OutboxItem & { text?: string; file?: ViewMessage['file']; files?: ViewMessage['files']; replyTo?: string };
      pending.push({
        id: item.clientId,
        clientId: item.clientId,
        seq: 0,
        senderUsername: myUsername,
        mine: true,
        createdAt: item.createdAt,
        kind: item.kind,
        text: extra.text,
        ...(item.kind === 'poll' ? { poll: parsePollHeader(item.header) } : {}),
        file: extra.file,
        files: extra.files,
        replyTo: extra.replyTo ?? null,
        scheme: 'server',
        reactions: [],
        delivered: false,
        pending: true,
        failed: item.state === 'failed',
      });
    }
  } catch {
    /* очередь недоступна — не мешаем истории */
  }
  // Плюс оптимистичные сообщения из локального кэша, которых уже нет в
  // очереди (например, отправленные через mesh и ожидающие синхронизации).
  const cached = (await loadCachedMessages(chat.id).catch(() => null)) as ViewMessage[] | null;
  // Без интернета Hub отдаёт по радио лишь несколько последних сообщений: более старые берём из сохранённых.
  if (!useStore.getState().transportOnline && Array.isArray(cached) && envs.length) {
    const oldestSeq = envs.reduce((min, env) => Math.min(min, env.seq || min), Number.MAX_SAFE_INTEGER);
    out.unshift(...cached.filter((m) => m && !m.pending && !m.failed && m.seq > 0 && m.seq < oldestSeq));
  }
  const newestSeq = envs.reduce((max, env) => Math.max(max, env.seq || 0), 0);
  if (Array.isArray(cached)) {
    for (const m of cached) {
      // Пришедшее по kMesh новее всего, что вернул сервер (ответ мог быть старым): не выбрасываем.
      const freshMesh = Boolean(m?.unsynced || (m?.viaMesh && m.seq > newestSeq));
      if (!m || (!freshMesh && !m.pending && !m.failed && m.seq > 0)) continue;
      if (m.clientId && confirmedClients.has(m.clientId)) continue;
      if (m.id && serverIds.has(m.id)) continue;
      if (pending.some((p) => p.clientId && p.clientId === m.clientId)) continue;
      // Медиа, убитое во время загрузки файла: конверта в outbox нет, но байты сохранены
      // (persistBytes) — показываем честный failed с кнопкой «Повторить» вместо вечного pending.
      if (!freshMesh && m.mine && m.clientId && m.kind === 'media' && (await hasPersistedBytes(m.clientId).catch(() => false))) {
        pending.push({ ...m, pending: false, failed: true, delivered: false, uploadStage: null, uploadProgress: 0 });
        continue;
      }
      pending.push(freshMesh ? m : { ...m, pending: true, delivered: false });
    }
  }
  if (!pending.length) return out;
  return [...out, ...pending].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
}

/* ------------------------------------------------------- поиск сообщений -- */

export interface MessageSearchHit {
  chatId: string;
  chatTitle: string;
  message: ViewMessage;
}

/**
 * Клиентский поиск по сообщениям без серверной индексации.
 *
 * Сначала — локальный индекс (`messageSearchIndex`): если чат уже проиндексирован
 * при сохранении ленты, поиск по нему не ходит в сеть и ничего не расшифровывает.
 * Только для чатов без индекса выполняется прежний путь: последние
 * `limitPerChat` сообщений расшифровываются на устройстве и складываются в индекс,
 * чтобы следующий запрос был локальным. Квитанции не отправляются, ключи не
 * доливаются. Ошибка одного чата не мешает остальным.
 */
export async function searchMessagesAcrossChats(
  chats: { id: string; title: string }[],
  query: string,
  myUsername: string,
  limitPerChat = 40,
  filters?: MessageSearchFilters,
): Promise<MessageSearchHit[]> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const maxResults = 50;
  const limit = Math.max(1, Math.min(200, Math.floor(limitPerChat)));
  const hits: MessageSearchHit[] = [];
  const scopedChats = filters?.chatId ? chats.filter((chat) => chat.id === filters.chatId) : chats;

  for (const chat of scopedChats) {
    if (hits.length >= maxResults) break;
    // 1) Индекс: быстрый локальный запрос без сети и без повторной расшифровки.
    try {
      if (await searchIndexHasChat(chat.id)) {
        const indexed = await searchIndexedMessages([chat.id], needle, maxResults - hits.length, filters);
        if (indexed.length) {
          const cached = ((await loadCachedMessages(chat.id).catch(() => null)) ??
            getCachedMessages(chat.id) ??
            []) as ViewMessage[];
          const byId = new Map<string, ViewMessage>();
          for (const message of cached) {
            if (message?.id) byId.set(message.id, message);
            if (message?.clientId) byId.set(message.clientId, message);
          }
          for (const row of indexed) {
            const message = byId.get(row.msgId);
            if (!message) continue;
            // Точная проверка: старые строки индекса не хранят автора/тип.
            if (!matchesSearchFilters(message, chat.id, filters)) continue;
            hits.push({ chatId: chat.id, chatTitle: chat.title, message });
            if (hits.length >= maxResults) break;
          }
        }
        // Чат покрыт индексом: сетевой путь не нужен даже при нуле совпадений.
        continue;
      }
    } catch {
      /* индекс недоступен — обычный путь ниже */
    }
    // 2) Чат ещё не индексирован: прежний путь по сети + пополнение индекса.
    try {
      const envs = await api.api.listMessages(chat.id, { limit });
      // decryptEnvelopeAuto использует только id чата (для ключей),
      // поэтому достаточно минимального объекта Chat.
      const chatStub = { id: chat.id, encryption: 'server' } as Chat;
      const decrypted: ViewMessage[] = [];
      for (const env of envs) {
        if (hits.length >= maxResults) break;
        try {
          const message = await decryptEnvelopeAuto(env, chatStub, myUsername);
          decrypted.push(message);
          if (!matchesSearchFilters(message, chat.id, filters)) continue;
          const textMatch = (message.text ?? '').toLowerCase().includes(needle);
          const fileMatch = (message.file?.name ?? '').toLowerCase().includes(needle);
          // Серверная расшифровка голосового заходит в тот же поиск (конверт её несёт).
          const transcriptMatch = (message.transcript?.text ?? '').toLowerCase().includes(needle);
          if (textMatch || fileMatch || transcriptMatch) {
            hits.push({ chatId: chat.id, chatTitle: chat.title, message });
          }
        } catch {
          // отдельное сообщение не расшифровалось — пропускаем
        }
      }
      // Следующий поиск по этому чату будет локальным.
      indexMessages(chat.id, decrypted);
    } catch {
      // чат недоступен/не расшифровался — продолжаем поиск по остальным
    }
  }

  // Свежие находки сверху.
  hits.sort((a, b) => new Date(b.message.createdAt).getTime() - new Date(a.message.createdAt).getTime());
  return hits;
}

/* ------------------------------------------------------- редактирование --- */

/** Отредактировать своё сообщение: новый конверт + тот же режим шифрования. */
export async function editMessage(
  chatId: string,
  messageId: string,
  payload: MessagePayload,
  myUsername: string,
): Promise<void> {
  void myUsername;
  const keys = await requireKeys();
  if (!keys) throw new Error('device_keys_missing');
  const chat = await api.api.getChat(chatId);
  const { ciphertext, nonce, header } = await encryptForChat(
    { id: chat.id, encryption: chat.encryption === 'e2e' ? 'e2e' : 'server' },
    payload,
    keys,
  );
  const uploaded = await uploadEnvelope(fromB64u(ciphertext));
  await api.api.editMessage(chatId, messageId, { objectId: uploaded.objectId, nonce, header });
}

export async function currentUserId(): Promise<string | null> {
  const s = api.getSession();
  return s?.userId ?? null;
}

export function envelopeToView(
  env: Envelope,
  payload: MessagePayload | null,
  myUsername: string,
): ViewMessage {
  return {
    id: env.id,
    seq: env.seq,
    senderUsername: env.senderUsername,
    mine: env.senderUsername === myUsername,
    createdAt: env.createdAt,
    kind: env.kind,
    text: payload?.text ?? '',
    ...(env.kind === 'poll' ? { poll: parsePollHeader(env.header, env.poll) } : {}),
    ...(env.kind === 'koin_check' ? { check: api.parseKoinCheckHeader(env.header, env.check) } : {}),
    ...(env.transcript?.text ? { transcript: env.transcript } : {}),
    ...((() => { const ib = parseInlineButtons(env.header, env.inlineButtons); return ib ? { inlineButtons: ib } : {}; })()),
    file: payload?.file,
    files: payload?.files,
    forward: payload?.forward ?? (env.kind === 'poll' ? parseForwardMeta(parseHeader(env.header).forward) : undefined),
    caption: payload?.caption,
    delivered: env.delivered ?? true,
    read: env.read ?? false,
    msgUuid: env.msgUuid,
    failed: !payload,
    pending: false,
    clientId: env.clientId ?? undefined,
  };
}

/* ------------------------------------------------------------------- файлы */

/** Небольшой data URI для мгновенного превью в web/нативном Image. */
function bytesToDataUri(bytes: Uint8Array, mime: string): string | undefined {
  if (!mime.toLowerCase().startsWith('image/')) return undefined;
  if (typeof btoa !== 'function') return undefined;
  try {
    const max = 1_200_000;
    const slice = bytes.length > max ? bytes.subarray(0, max) : bytes;
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < slice.length; i += chunk) {
      const part = slice.subarray(i, i + chunk);
      for (let j = 0; j < part.length; j += 1) binary += String.fromCharCode(part[j]);
    }
    return `data:${mime};base64,${btoa(binary)}`;
  } catch {
    return undefined;
  }
}

/* ------------------------------------------ серверная доводка медиа ------- */

interface ServerMediaResult {
  processed?: boolean;
  objectId?: string;
  originalObjectId?: string;
  mime?: string;
  size?: number;
  width?: number;
  height?: number;
  duration?: number;
  thumb?: { objectId?: string; mime?: string; width?: number; height?: number };
  reason?: string;
  detail?: string;
  originalDeleted?: boolean;
}

/**
 * Попросить Hub обработать уже загруженный объект (универсальный кодек +
 * миниатюра). Ключ файла идёт только в этом запросе по TLS и не сохраняется
 * ни в БД, ни в логах. null - офлайн/нет сессии/сервер отказал: вложение
 * уходит оригиналом.
 */
async function processUploadedMediaOnServer(
  objectId: string,
  fileKeyB64: string,
  file: { name: string; mime: string },
  timeoutMs: number,
  patch: { clientId?: string; chatId?: string } = {},
): Promise<ServerMediaResult | null> {
  if (!useStore.getState().transportOnline) return null;
  // ensureAccessToken обновит истекающий токен (иначе долгая загрузка видео
  // упёрлась бы в 401 и серверная обработка молча не случилась).
  const token = await api.ensureAccessToken().catch(() => null);
  if (!token || !fileKeyB64) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${api.apiBase}/v1/objects/${encodeURIComponent(objectId)}/process`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-sg-file-key': fileKeyB64,
      },
      body: JSON.stringify({ mime: file.mime, name: file.name, ...patch }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as ServerMediaResult;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Выбрать из вложения только реально заполненные метаданные обработки. */
function mediaMetaOf(file: MediaProcessMeta | undefined): MediaProcessMeta | undefined {
  if (!file) return undefined;
  const meta: MediaProcessMeta = {};
  const keys = ['processed', 'needsServerProcess', 'originalMime', 'serverReason', 'thumb', 'width', 'height', 'duration'] as const;
  for (const key of keys) {
    const value = file[key];
    if (value !== undefined) (meta as Record<string, unknown>)[key] = value;
  }
  return Object.keys(meta).length ? meta : undefined;
}

/**
 * Отправка медиа с оптимистичным превью и прогрессом:
 * сжатие → шифрование → раскладка по узлам → регистрация сообщения.
 * Сжатие всегда до шифрования, поэтому E2EE не страдает.
 */
export async function attachAndSendWithProgress(
  chatId: string,
  file: { bytes: Uint8Array; name: string; mime: string; duration?: number },
  myUsername: string,
  opts: AttachSendOptions = {},
  callbacks: AttachProgressCallbacks = {},
): Promise<ViewMessage> {
  return attachManyAndSendWithProgress(chatId, [file], '', myUsername, opts, callbacks);
}

/**
 * kMesh v2-совместимая отправка: до 10 вложений + текст в ОДНОМ сообщении.
 * Каждый файл шифруется и раскладывается по узлам отдельно, но в чате
 * получается одна запись с текстом и стопкой вложений.
 */
export async function attachManyAndSendWithProgress(
  chatId: string,
  files: Array<{ bytes: Uint8Array; name: string; mime: string; duration?: number; peaks?: number[]; gif?: boolean }>,
  text: string,
  myUsername: string,
  opts: AttachSendOptions = {},
  callbacks: AttachProgressCallbacks = {},
): Promise<ViewMessage> {
  try {
    if (!files.length) throw new Error('no_files');
    if (files.length > 10) throw new Error('too_many_files');
    const clientId = opts.clientId ?? `loc-${Math.random().toString(16).slice(2, 10)}-${Date.now()}`;
    // Байты — на диск ДО сжатия/шифрования/загрузки: убийство приложения во время
    // загрузки файла не теряет вложение, повтор пойдёт с сохранёнными байтами.
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i]!;
      await persistBytes(clientId, f.bytes, {
        index: i,
        name: f.name,
        mime: f.mime,
        duration: f.duration,
        gif: f.gif,
        peaks: f.peaks,
        chatId,
        text,
        replyTo: opts.replyTo,
        asChannel: opts.asChannel,
      }).catch((e) => console.warn('[msg] persistBytes failed', e));
    }
    // Транспорт проверяем после персиста: даже немедленный отказ (офлайн без mesh)
    // оставляет байты на диске — после перезапуска сообщение можно повторить.
    if (opts.scheduledAt) {
      // Планирование — только онлайн: mesh-only отложенной отправки в v1 нет.
      if (!useStore.getState().transportOnline) {
        throw new Error('Отложенная отправка требует подключения к интернету. Сейчас сообщение не запланировано.');
      }
    } else {
      assertMediaTransport();
    }
    // Дополнительные метаданные вложения (миниатюра, размеры, признак серверной
    // обработки) едут внутри шифруемого payload: базовый MessagePayload их не
    // знает, но JSON сохраняет поля, а получатель читает их как MediaFile.
    type PreparedFile = NonNullable<MessagePayload['files']>[number] & MediaProcessMeta;
    const prepared: PreparedFile[] = [];
    // Офлайн (или принудительно для теста): файлы уходят чанками по kMesh на Hub,
    // а не uploadBytesWithProgress (тот по HTTP не пройдёт без интернета).
    const wantMeshFile = !opts.scheduledAt && (opts.forceMeshFile === true || !useStore.getState().transportOnline);
    const meshEncIndexes: number[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]!;
      if (opts.signal?.aborted) throw abortError();
      // Вкладка «Файл»: фото/видео отправляются как файл - без сжатия и
      // перекодирования, в исходном формате (явное требование).
      const asFile = opts.preserveOriginal === true || (file as { asFile?: boolean }).asFile === true;
      callbacks.onStage?.('compress');
      callbacks.onProgress?.(i / files.length);
      const preview = bytesToDataUri(file.bytes, file.mime);
      if (preview && i === 0) callbacks.onPreview?.(preview);

      // compressImage: фото - сжатие (2048 px, JPEG/WebP), видео - passthrough с
      // needsServerProcess, GIF/файлы - без изменений. Никогда не бросает.
      let compressed = {
        bytes: file.bytes,
        mime: file.mime,
        savedBytes: 0,
        savedPct: 0,
      } as CompressResult;
      if (!asFile) {
        compressed = await compressImage(file.bytes, file.mime, {
          avatar: opts.avatar,
          name: file.name,
          signal: opts.signal,
        });
        if (compressed.bytes !== file.bytes && i === 0) {
          const p = bytesToDataUri(compressed.bytes, compressed.mime);
          if (p) callbacks.onPreview?.(p);
        }
      }
      if (file.mime === MESH_VOICE_MIME) {
        // Голосовое kMesh не загружается на узлы: оно целиком внутри сообщения.
        // Локальную копию держим под clientId: даже если тело сообщения позже
        // потеряет data, своё голосовое откроется с диска, а не по kMesh.
        rememberSelfVoice(`m:${clientId}`, { bytes: file.bytes, mime: file.mime, name: file.name, duration: file.duration });
        prepared.push({ id: 'inline', key: '', name: file.name, mime: file.mime, size: file.bytes.length, duration: file.duration, ...(file.peaks?.length ? { peaks: file.peaks } : {}), data: toB64u(file.bytes) });
        continue;
      }
      const sketch = await blurOfImage(compressed.bytes, compressed.mime);
      callbacks.onStage?.('encrypt');
      let uploaded: { objectId: string } | null = null;
      let fileKeyB64 = '';
      if (wantMeshFile) {
        // Шифртекст кэшируем под clientId: повтор после убийства приложения
        // продолжит ту же mesh-передачу с последнего ACK-чанка (resume).
        const { meshEncryptedCached, uploadEncryptedViaMesh } = await import('../modules/meshFile');
        callbacks.onStage?.('upload');
        const encCached = await meshEncryptedCached(clientId, i, compressed.bytes, {
          name: file.name, mime: compressed.mime, chatId,
        });
        fileKeyB64 = toB64u(encCached.rawKey);
        meshEncIndexes.push(i);
        uploaded = await uploadEncryptedViaMesh(encCached.bytes, chatId, {
          name: file.name,
          mime: compressed.mime,
          transport: opts.meshFileTransport,
          transferId: `${clientId}-${i}`,
          signal: opts.signal,
          onProgress: (p) => callbacks.onProgress?.((i + 0.25 + p.fraction * 0.65) / files.length),
        });
      } else {
        const encrypted = encryptFileBytes(compressed.bytes);
        fileKeyB64 = toB64u(encrypted.rawKey);
        uploaded = await uploadBytesWithProgress(encrypted.bytes, {
          onStage: (stage) => callbacks.onStage?.(stage),
          onProgress: (progress) => callbacks.onProgress?.((i + progress) / files.length),
          signal: opts.signal,
        });
      }

      // Серверная дожимка: клиент не умеет формат (HEIC на Android/web, AVIF,
      // TIFF) или это видео. Hub перекодирует объект, сделает миниатюру и
      // вернёт новые id/размеры; исходник он удалит. Если сервер не смог -
      // отправляем оригинал, честно пометив needsServerProcess.
      let finalId = uploaded.objectId;
      let finalMime = compressed.mime;
      let finalSize = compressed.bytes.length;
      let finalDuration = file.duration;
      const media: MediaProcessMeta = {};
      if (compressed.needsServerProcess && !asFile) {
        callbacks.onStage?.('compress');
        const processed = await processUploadedMediaOnServer(
          uploaded.objectId,
          fileKeyB64,
          { name: file.name, mime: compressed.mime },
          // Видео: миниатюра + до двух попыток перекодирования на сервере.
          mediaKindOf(compressed.mime, file.name) === 'video' ? 210_000 : 45_000,
          { clientId, chatId },
        );
        if (processed?.processed && processed.objectId) {
          finalId = processed.objectId;
          finalMime = processed.mime ?? finalMime;
          finalSize = processed.size ?? finalSize;
          finalDuration = processed.duration ?? finalDuration;
          media.processed = true;
          media.originalMime = compressed.originalMime;
        } else {
          media.needsServerProcess = true;
          media.originalMime = compressed.originalMime;
          if (processed?.reason) media.serverReason = processed.reason;
        }
        if (processed?.thumb?.objectId) {
          media.thumb = {
            id: processed.thumb.objectId,
            mime: processed.thumb.mime ?? 'image/jpeg',
            ...(processed.thumb.width ? { width: processed.thumb.width } : {}),
            ...(processed.thumb.height ? { height: processed.thumb.height } : {}),
          };
        }
        if (processed?.width) media.width = processed.width;
        if (processed?.height) media.height = processed.height;
        if (processed?.duration) media.duration = processed.duration;
      }
      prepared.push({
        id: finalId,
        key: fileKeyB64,
        name: file.name,
        mime: finalMime,
        size: finalSize,
        duration: finalDuration,
        ...(file.peaks?.length ? { peaks: file.peaks } : {}),
        ...(file.gif ? { gif: true } : {}),
        ...sketch,
        ...media,
      });
      // Своё голосовое: байты записи остаются локально под id объекта, чтобы
      // проигрывание/расшифровка не тянули его у себя же по kMesh.
      if (isVoiceAttachment(file)) {
        rememberSelfVoice(`f:${uploaded.objectId}`, {
          bytes: compressed.bytes,
          mime: compressed.mime,
          name: file.name,
          duration: file.duration,
        });
      }
    }
    const payload: MessagePayload = { text, file: prepared[0], files: prepared };
    const message = opts.scheduledAt
      ? await scheduleMessage(chatId, payload, 'media', myUsername, {
          sendAt: opts.scheduledAt,
          replyTo: opts.replyTo,
          clientId,
          asChannel: opts.asChannel,
        })
      : await sendMessage(chatId, payload, 'media', myUsername, {
          replyTo: opts.replyTo,
          clientId,
          signal: opts.signal,
          asChannel: opts.asChannel,
          ...(wantMeshFile ? { forceMeshEnvelope: true } : {}),
        });
    // Конверт доставлен / запланирован / надёжно в outbox — байты больше не нужны.
    // localFallback (нет ключей) ничего durable не создаёт: байты тогда оставляем для повтора.
    const durable =
      message.delivered ||
      Boolean(message.scheduledId) ||
      (await listOutbox().catch(() => [] as OutboxItem[])).some((i) => i.clientId === clientId || i.id === clientId);
    if (durable) {
      await clearPersistedBytes(clientId).catch(() => undefined);
      // Кэш шифртекста mesh-пути: чистим и когда повтор ушёл обычным HTTP-путём
      // (предыдущая офлайн-попытка с тем же clientId могла его создать).
      const { clearMeshEncryptedCached } = await import('../modules/meshFile');
      for (const idx of meshEncIndexes.length ? meshEncIndexes : files.map((_, i2) => i2)) {
        await clearMeshEncryptedCached(clientId, idx).catch(() => undefined);
      }
    }
    // Метаданные обработки первого вложения - и на верхнем уровне ViewMessage,
    // чтобы пузырю не нужно было доставать их из file через cast.
    const media = mediaMetaOf(prepared[0]);
    const enriched: ViewMessage = media ? { ...message, media } : message;
    callbacks.onDone?.(enriched);
    return enriched;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    callbacks.onError?.(err);
    throw err;
  }
}

/** Старый путь одного файла (используется VoiceRecorder и запасными вызовами). */
export async function attachAndSendWithProgressLegacy(
  chatId: string,
  file: { bytes: Uint8Array; name: string; mime: string; duration?: number },
  myUsername: string,
  opts: AttachSendOptions = {},
  callbacks: AttachProgressCallbacks = {},
): Promise<ViewMessage> {
  try {
    assertMediaTransport();
    if (opts.signal?.aborted) throw abortError();
    const clientId = opts.clientId ?? `loc-${Math.random().toString(16).slice(2, 10)}-${Date.now()}`;
    await persistBytes(clientId, file.bytes, {
      index: 0,
      name: file.name,
      mime: file.mime,
      duration: file.duration,
      chatId,
      replyTo: opts.replyTo,
      asChannel: opts.asChannel,
    }).catch((e) => console.warn('[msg] persistBytes failed', e));
    callbacks.onStage?.('compress');
    callbacks.onProgress?.(0);
    const originalPreview = bytesToDataUri(file.bytes, file.mime);
    if (originalPreview) callbacks.onPreview?.(originalPreview);

    let compressed = {
      bytes: file.bytes,
      mime: file.mime,
      savedBytes: 0,
      savedPct: 0,
    } as CompressResult;
    if (!opts.preserveOriginal) {
      compressed = await compressImage(file.bytes, file.mime, {
        avatar: opts.avatar,
        name: file.name,
        signal: opts.signal,
      });
      // Превью из сжатых байтов меньше по размеру — обновляем, если получилось.
      if (compressed.bytes !== file.bytes) {
        const preview = bytesToDataUri(compressed.bytes, compressed.mime);
        if (preview) callbacks.onPreview?.(preview);
      }
    }
    if (opts.signal?.aborted) throw abortError();
    callbacks.onProgress?.(0.15);

    callbacks.onStage?.('encrypt');
    const encrypted = encryptFileBytes(compressed.bytes);
    if (opts.signal?.aborted) throw abortError();
    callbacks.onProgress?.(0.25);

    const uploaded = await uploadBytesWithProgress(encrypted.bytes, {
      onStage: (stage) => callbacks.onStage?.(stage),
      onProgress: (progress) => callbacks.onProgress?.(progress),
      signal: opts.signal,
    });

    // Серверная доводка - та же, что в пакетной отправке (см. выше).
    let finalId = uploaded.objectId;
    let finalMime = compressed.mime;
    let finalSize = compressed.bytes.length;
    let finalDuration = file.duration;
    const media: MediaProcessMeta = {};
    if (compressed.needsServerProcess && !opts.preserveOriginal) {
      callbacks.onStage?.('compress');
      const processed = await processUploadedMediaOnServer(
        uploaded.objectId,
        toB64u(encrypted.rawKey),
        { name: file.name, mime: compressed.mime },
        mediaKindOf(compressed.mime, file.name) === 'video' ? 210_000 : 45_000,
        { clientId, chatId },
      );
      if (processed?.processed && processed.objectId) {
        finalId = processed.objectId;
        finalMime = processed.mime ?? finalMime;
        finalSize = processed.size ?? finalSize;
        finalDuration = processed.duration ?? finalDuration;
        media.processed = true;
        media.originalMime = compressed.originalMime;
      } else {
        media.needsServerProcess = true;
        media.originalMime = compressed.originalMime;
        if (processed?.reason) media.serverReason = processed.reason;
      }
      if (processed?.thumb?.objectId) {
        media.thumb = {
          id: processed.thumb.objectId,
          mime: processed.thumb.mime ?? 'image/jpeg',
          ...(processed.thumb.width ? { width: processed.thumb.width } : {}),
          ...(processed.thumb.height ? { height: processed.thumb.height } : {}),
        };
      }
      if (processed?.width) media.width = processed.width;
      if (processed?.height) media.height = processed.height;
      if (processed?.duration) media.duration = processed.duration;
    }

    // payload с размерами уже сжатого файла; конверт сообщения грузится
    // существующим путём sendMessage — повторной загрузки файла нет.
    const fileMeta: MediaFile = {
      id: finalId,
      key: toB64u(encrypted.rawKey),
      name: file.name,
      mime: finalMime,
      size: finalSize,
      duration: finalDuration,
      ...media,
    };
    const payload: MessagePayload = { text: '', file: fileMeta };
    // Своё голосовое остаётся локально под id объекта (см. rememberSelfVoice).
    if (isVoiceAttachment(file)) {
      rememberSelfVoice(`f:${uploaded.objectId}`, {
        bytes: compressed.bytes,
        mime: compressed.mime,
        name: file.name,
        duration: file.duration,
      });
    }
    const message = await sendMessage(chatId, payload, 'media', myUsername, {
      replyTo: opts.replyTo,
      clientId,
      signal: opts.signal,
      asChannel: opts.asChannel,
    });
    const durable =
      message.delivered ||
      (await listOutbox().catch(() => [] as OutboxItem[])).some((i) => i.clientId === clientId || i.id === clientId);
    if (durable) await clearPersistedBytes(clientId).catch(() => undefined);
    const legacyMedia = mediaMetaOf(media);
    const enriched: ViewMessage = legacyMedia ? { ...message, media: legacyMedia } : message;
    callbacks.onDone?.(enriched);
    return enriched;
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    callbacks.onError?.(err);
    throw err;
  }
}

export async function attachAndSend(
  chatId: string,
  fileBytes: Uint8Array,
  fileName: string,
  mime: string,
  myUsername: string,
): Promise<ViewMessage> {
  assertMediaTransport();
  const clientId = `loc-${Math.random().toString(16).slice(2, 10)}-${Date.now()}`;
  await persistBytes(clientId, fileBytes, { index: 0, name: fileName, mime, chatId }).catch((e) =>
    console.warn('[msg] persistBytes failed', e),
  );
  const encrypted = encryptFileBytes(fileBytes);
  const uploaded = await uploadEnvelope(encrypted.bytes);
  const message = await sendMessage(
    chatId,
    {
      text: '',
      file: { id: uploaded.objectId, key: toB64u(encrypted.rawKey), name: fileName, mime, size: encrypted.size },
    },
    'media',
    myUsername,
    { clientId },
  );
  const durable =
    message.delivered ||
    (await listOutbox().catch(() => [] as OutboxItem[])).some((i) => i.clientId === clientId || i.id === clientId);
  if (durable) await clearPersistedBytes(clientId).catch(() => undefined);
  return message;
}

/**
 * GET с прогрессом и настоящей отменой через XHR.
 * fetch не отдаёт прогресс скачивания на native, а AbortSignal без него не
 * позволяет честно поставить загрузку на паузу. null — сеть/сервер не отдали файл.
 */
function xhrGetBytes(
  url: string,
  headers: Record<string, string>,
  opts: { onProgress?: (progress: number) => void; signal?: AbortSignal } = {},
): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(abortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    // XHR шлёт события десятки раз в секунду: наружу отдаём только смену целого процента.
    let lastPct = -1;
    const emitProgress = (value: number) => {
      const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
      if (pct === lastPct) return;
      lastPct = pct;
      opts.onProgress?.(pct / 100);
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => {
      try {
        xhr.abort();
      } catch {
        /* уже отменён */
      }
      finish(() => reject(abortError()));
    };
    try {
      xhr.open('GET', url);
      for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
      xhr.responseType = 'arraybuffer';
      xhr.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          emitProgress(event.loaded / event.total);
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response) {
          finish(() => {
            opts.onProgress?.(1);
            resolve(new Uint8Array(xhr.response as ArrayBuffer));
          });
        } else {
          finish(() => resolve(null));
        }
      };
      xhr.onerror = () => finish(() => resolve(null));
      xhr.onabort = () => finish(() => reject(abortError()));
      opts.signal?.addEventListener('abort', onAbort);
      if (opts.signal?.aborted) {
        onAbort();
        return;
      }
      xhr.send();
    } catch {
      finish(() => resolve(null));
    }
  });
}

/**
 * Скачивание объекта с прогрессом и отменой (тот же порядок, что у
 * chatkit.downloadObject: прямые фрагменты узлов → Hub-прокси), но на XHR.
 * Нужен только путям, которым важны прогресс/пауза: без signal/прогресса
 * остаётся канонический downloadObject. Отмена не сохраняет частичные байты:
 * у транспорта нет диапазонного докачивания, повтор начнётся с нуля.
 */
async function downloadObjectAbortable(
  objectId: string,
  opts: { onProgress?: (progress: number) => void; signal?: AbortSignal } = {},
): Promise<Uint8Array | null> {
  const { onProgress, signal } = opts;
  if (signal?.aborted) throw abortError();
  const canXhr = typeof XMLHttpRequest !== 'undefined';
  if (!canXhr) return downloadObject(objectId, onProgress ? { onProgress } : {});
  const routes = await api.api.objectRoutes(objectId).catch(() => null);
  for (const frag of routes?.fragments ?? []) {
    if (!frag.nodeOnline) continue;
    if (signal?.aborted) throw abortError();
    try {
      const bytes = await xhrGetBytes(api.nodeUrl(frag.url), { 'x-sg-ticket': frag.ticket }, { onProgress, signal });
      if (bytes) return bytes;
    } catch {
      if (signal?.aborted) throw abortError();
    }
  }
  if (signal?.aborted) throw abortError();
  const token = api.getSession()?.accessToken ?? '';
  try {
    const bytes = await xhrGetBytes(
      `${api.apiBase}/v1/objects/${objectId}/proxy`,
      { authorization: `Bearer ${token}` },
      { onProgress, signal },
    );
    if (bytes) return bytes;
  } catch {
    if (signal?.aborted) throw abortError();
  }
  return null;
}

export async function openMessageFile(
  vm: ViewMessage,
  opts: { onProgress?: (progress: number) => void; signal?: AbortSignal } = {},
): Promise<{ bytes: Uint8Array; mime: string; name: string } | null> {
  if (!vm.file) return null;
  const mime = (vm.file.mime ?? '').toLowerCase();
  const isVoice = isVoiceAttachment(vm.file) || mime.startsWith('audio/');

  // Своё голосовое: сначала локальная копия отправленной записи (kv под id объекта/
  // clientId). Она есть, пока устройство её не вытеснило, и тогда никакой сети.
  if (vm.mine && isVoice) {
    const local = getSelfVoiceFor(selfVoiceKeys(vm));
    if (local) {
      const objectId = vm.file.id;
      const universalId = objectId && objectId !== 'inline' && objectId !== 'pending' ? objectId : '';
      // Универсальная версия (не Codec2) есть на Hub, но локально лежит только mesh-копия:
      // откладываем её сохранение до интернета (никогда по kMesh) и играем mesh-копию.
      if (
        universalId &&
        vm.file.key &&
        mime !== MESH_VOICE_MIME &&
        !getSelfVoice(`f:${universalId}`) &&
        useStore.getState().transportOnline
      ) {
        queueVoiceRecache({ objectId: universalId, key: vm.file.key, mime: vm.file.mime, name: vm.file.name });
        ensureVoiceRecacheWorker();
      }
      if (local.mime === MESH_VOICE_MIME) {
        // Локально хранится закодированная mesh-запись: плееру и распознавателю нужен WAV.
        const bytes = await meshVoiceToWav(toB64u(local.bytes), local.name);
        opts.onProgress?.(1);
        return { bytes, mime: 'audio/wav', name: local.name };
      }
      opts.onProgress?.(1);
      return { bytes: local.bytes, mime: local.mime, name: local.name };
    }
  }

  if (vm.file.mime === MESH_VOICE_MIME) {
    // Голосовое ещё докачивается по kMesh (заглушка без data) или data потеряна:
    // честный null. Раньше отсюда уходил сетевой запрос за несуществующим объектом
    // 'pending' и карточка становилась «битой» ещё до прихода тела.
    if (!vm.file.data) {
      if (!vm.file.id || vm.file.id === 'pending' || vm.file.id === 'inline') return null;
      // Объектное вложение с mesh-mime (старые записи): идём обычным сетевым путём ниже.
    } else {
      const bytes = await meshVoiceToWav(vm.file.data, vm.file.name);
      opts.onProgress?.(1);
      return { bytes, mime: 'audio/wav', name: vm.file.name };
    }
  } else if (vm.file.data && mime.startsWith('audio/')) {
    // Inline-аудио в самом сообщении (живые WAV-чанки расшифровки, бот-голосовые):
    // data и есть файл, сеть не нужна.
    const bytes = fromB64u(vm.file.data);
    if (!bytes.length) return null;
    opts.onProgress?.(1);
    return { bytes, mime: vm.file.mime, name: vm.file.name };
  }

  const objectId = vm.file.id;
  if (!objectId || objectId === 'inline' || objectId === 'pending') return null;

  // Своё голосовое без локальной копии: офлайн НЕ качаем его у самого себя по kMesh.
  // Универсальную версию сохранит фоновый воркер, когда появится интернет.
  if (vm.mine && isVoice && !useStore.getState().transportOnline) {
    queueVoiceRecache({ objectId, key: vm.file.key, mime: vm.file.mime, name: vm.file.name });
    ensureVoiceRecacheWorker();
    return null;
  }

  const report = opts.onProgress;
  // Сетевой путь даёт 0…0.9, расшифровка и mesh-докачка добирают остаток.
  // С signal идём через XHR-путь: он умеет прогресс и настоящую отмену.
  let bytes = opts.signal
    ? await downloadObjectAbortable(objectId, { onProgress: report ? (p) => report(p * 0.9) : undefined, signal: opts.signal })
    : await downloadObject(objectId, { onProgress: report ? (p) => report(p * 0.9) : undefined });
  if (!bytes && !opts.signal?.aborted && !(vm.mine && isVoice)) {
    // Офлайн-получатель: объект на Hub, телефон дотягивается только по kMesh —
    // тянем кусками mesh-part (resume по кускам в kv, сверка sha256 в конце).
    try {
      const { downloadObjectViaMesh } = await import('../modules/meshFile');
      bytes = await downloadObjectViaMesh(objectId, {
        onProgress: report ? (p) => report(0.9 + Math.max(0, Math.min(1, p.fraction)) * 0.1) : undefined,
      });
    } catch {
      bytes = null;
    }
  }
  if (!bytes) return null;
  if (opts.signal?.aborted) throw abortError();
  const plain = decryptFileBytes(fromB64u(vm.file.key), bytes);
  // Своё голосовое, дотянутое при интернете: кладём в локальный кэш, чтобы
  // следующее офлайн-открытие не ходило в сеть вообще.
  if (vm.mine && isVoice) {
    for (const key of selfVoiceKeys(vm)) rememberSelfVoice(key, { bytes: plain, mime: vm.file.mime, name: vm.file.name, duration: vm.file.duration });
  }
  report?.(1);
  return { bytes: plain, mime: vm.file.mime, name: vm.file.name };
}

/* ---------------- фоновая докладка универсальной версии своих голосовых --- */

let voiceRecacheBusy = false;
let voiceRecacheWorkerInstalled = false;

/**
 * Сохранить отложенные универсальные версии голосовых, когда есть интернет.
 * Только HTTP-загрузка объекта (downloadObject): по kMesh этот воркер не ходит
 * никогда. Одна запись за раз, максимум 4 за проход; ошибка оставляет запись
 * в очереди до следующего появления связи.
 */
async function flushVoiceRecache(): Promise<void> {
  if (voiceRecacheBusy || !useStore.getState().transportOnline) return;
  voiceRecacheBusy = true;
  try {
    for (const entry of listVoiceRecache().slice(0, 4)) {
      if (!useStore.getState().transportOnline) break;
      const raw = await downloadObject(entry.objectId).catch(() => null);
      if (!raw) break;
      try {
        const plain = decryptFileBytes(fromB64u(entry.key), raw);
        rememberSelfVoice(`f:${entry.objectId}`, { bytes: plain, mime: entry.mime, name: entry.name ?? 'voice' });
      } catch {
        /* битый объект/чужой ключ: запись бесполезна, не держим очередь вечно */
      }
      dropVoiceRecache(entry.objectId);
    }
  } finally {
    voiceRecacheBusy = false;
  }
}

/** Ленивая подписка на появление интернета для очереди пере-кэша (один раз за сессию). */
function ensureVoiceRecacheWorker(): void {
  if (voiceRecacheWorkerInstalled) return;
  voiceRecacheWorkerInstalled = true;
  try {
    useStore.subscribe((s, prev) => {
      if (s.transportOnline && !prev.transportOnline) void flushVoiceRecache();
    });
  } catch {
    /* подписка недоступна — сработает проверка ниже */
  }
  if (useStore.getState().transportOnline) void flushVoiceRecache();
}

export const dbHelpers = { dbGet, dbSet };
