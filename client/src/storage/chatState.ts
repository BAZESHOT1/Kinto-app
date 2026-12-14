/**
 * Синхронное состояние чатов для мгновенного первого кадра:
 * last_read_msg_id, позиции скролла, черновики и кэш метаданных.
 *
 * Черновики: локальный слой (syncKv, plaintext на устройстве) — кэш и офлайн-
 * фолбэк; поверх него кросс-девайсная синхронизация (нижняя часть файла):
 * текст шифруется ключом чата (как сообщения), Hub хранит только шифротекст.
 */
import { syncKv } from './kv';
import * as api from '../data/api';
import { decryptJson, encryptJson, storage } from '../crypto/core';
import { getServerChatKey, loadChatKey } from '../data/chatkit';
import { useStore } from '../state/useStore';

const READ_PREFIX = 'chat:read:';
const SCROLL_PREFIX = 'chat:scroll:';
const DRAFT_PREFIX = 'chat:draft:';
const DRAFT_META_PREFIX = 'chat:draft-meta:';
const DRAFT_SYNC_PREFIX = 'chat:draft-sync:';
const DRAFT_REMOTE_PREFIX = 'chat:draft-remote:';
const META_PREFIX = 'chat:meta:';
const PINNED_PREFIX = 'chat:pinned:';

export function getLastReadMessageId(chatId: string): string | null {
  return syncKv.getString(READ_PREFIX + chatId);
}

export function setLastReadMessageId(chatId: string, messageId: string): void {
  syncKv.setString(READ_PREFIX + chatId, messageId);
}

/** Сохранённая позиция ленты: абсолютный offset + якорное сообщение (верхний видимый) + время. */
export interface SavedScroll {
  offset: number;
  anchorId: string | null;
  ts: number;
}

/**
 * Читает новую JSON-форму ({offset, anchorId, ts}) и легаси-форму (простое число offset):
 * старые записи встречаются после обновления и у пользователей с долгой сессией.
 */
export function getSavedScroll(chatId: string): SavedScroll | null {
  const raw = syncKv.getString(SCROLL_PREFIX + chatId);
  if (raw === null) return null;
  if (raw.trimStart().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Partial<SavedScroll>;
      const offset = Number(parsed.offset);
      if (!Number.isFinite(offset)) return null;
      return {
        offset: Math.max(0, offset),
        anchorId: typeof parsed.anchorId === 'string' && parsed.anchorId ? parsed.anchorId : null,
        ts: Number(parsed.ts) || 0,
      };
    } catch {
      return null;
    }
  }
  const value = Number(raw);
  return Number.isFinite(value) ? { offset: Math.max(0, value), anchorId: null, ts: 0 } : null;
}

export function getSavedScrollOffset(chatId: string): number | null {
  return getSavedScroll(chatId)?.offset ?? null;
}

export function setSavedScroll(chatId: string, entry: { offset: number; anchorId?: string | null; ts?: number }): void {
  syncKv.setString(
    SCROLL_PREFIX + chatId,
    JSON.stringify({ offset: Math.max(0, entry.offset), anchorId: entry.anchorId ?? null, ts: entry.ts ?? Date.now() }),
  );
}

export function setSavedScrollOffset(chatId: string, offset: number): void {
  setSavedScroll(chatId, { offset });
}

export function getDraft(chatId: string): string {
  return syncKv.getString(DRAFT_PREFIX + chatId) ?? '';
}

/** Локальный черновик вместе с меткой времени и целью ответа (мета — отдельно от текста). */
export interface LocalDraft {
  text: string;
  /** мс эпохи: устройство пишется при локальной правке, Hub — при применении remote. */
  updatedAt: number;
  replyToId: string | null;
}

export function getLocalDraft(chatId: string): LocalDraft {
  const meta = syncKv.getJSON<{ updatedAt?: number; replyToId?: string | null }>(DRAFT_META_PREFIX + chatId);
  return {
    text: getDraft(chatId),
    updatedAt: typeof meta?.updatedAt === 'number' && Number.isFinite(meta.updatedAt) ? meta.updatedAt : 0,
    replyToId: typeof meta?.replyToId === 'string' ? meta.replyToId : null,
  };
}

/**
 * Сохранить локальный черновик. `replyToId` аддитивен (старые вызовы без него
 * работают как раньше). updatedAt обновляется только при фактическом изменении
 * текста/цели ответа — повторный setDraft того же текста при монтировании экрана
 * метку не двигает. Пустой текст удаляет ключ текста (как раньше), мета
 * (updatedAt/replyToId) остаётся для pending-удаления на Hub.
 */
export function setDraft(
  chatId: string,
  text: string,
  replyToId: string | null = null,
  opts?: { updatedAt?: number },
): void {
  const prev = getLocalDraft(chatId);
  if (text === prev.text && replyToId === prev.replyToId) return;
  if (text) syncKv.setString(DRAFT_PREFIX + chatId, text);
  else syncKv.delete(DRAFT_PREFIX + chatId);
  syncKv.setJSON(DRAFT_META_PREFIX + chatId, {
    updatedAt: opts?.updatedAt ?? Date.now(),
    replyToId,
  });
  notifyDrafts();
}

export function getChatMeta<T>(chatId: string): T | null {
  return syncKv.getJSON<T>(META_PREFIX + chatId);
}

export function setChatMeta<T>(chatId: string, meta: T): void {
  syncKv.setJSON(META_PREFIX + chatId, meta);
}

export function isChatPinned(chatId: string): boolean {
  return syncKv.getBool(PINNED_PREFIX + chatId, false);
}

export function setChatPinned(chatId: string, pinned: boolean): void {
  syncKv.setBool(PINNED_PREFIX + chatId, pinned);
}

/* ============================================================================
 * Кросс-девайсная синхронизация черновиков («Черновик:» в списке чатов).
 *
 * Крипто (тот же путь, что у сообщений, см. chatkit.encryptForChat):
 * payload = {text} шифруется encryptJson ключом чата — для server-чатов
 * ключом нужной версии (getServerChatKey, версии на Hub не прунятся и старые
 * остаются доступны по ?version=), для e2e-чатов локальным ключом устройства
 * (loadChatKey: локальный кэш → ключ аккаунта → обёртка устройства). На Hub
 * уходит непрозрачный конверт {ciphertextB64, nonce, keyVersion?, scheme?,
 * replyToId?} — plaintext на сервере никогда не появляется; replyToId лежит
 * открытым полем конверта (метаданные, как replyTo в заголовке сообщения).
 * Расшифровка на другом устройстве владельца — тем же ключом чата.
 * Вложения (pendingFiles) НЕ синхронизируются (файлы устройства); remote-
 * черновик применяется как текст (+replyTo), файлы других устройств не нужны.
 * Состояние «правка сообщения» (editing) в v1 не синхронизируется — только текст+reply.
 *
 * Конфликты (last-write-wins по времени сохранения):
 * - Сохранение: debounce ~800 мс после изменения композера → PUT только если
 *   локальный черновик отличается от последней синхронизированной пары
 *   (text, replyToId) в sync-записи; офлайн/нет ключа — остаётся pending
 *   (выводится из сравнения с sync-записью) и заливается при reconnect.
 * - Пустой композер → pending-удаление, но DELETE шлём только если ЭТО
 *   устройство раньше заливала текст (sync-запись есть): пустой композер на
 *   устройстве, которое черновик не создавало, чужой черновик не удаляет.
 * - Загрузка при открытии чата применяется ТОЛЬКО в пустой композер и только
 *   если нет pending-локальных правок; иначе локальный ввод следующим
 *   debounce перезапишет remote. Если remote новее sync-записи, а локальный
 *   текст равен синхронизированному — применяем (другое устройство печатало).
 * - Отправка с любого устройства удаляет черновик: отправившее устройство
 *   шлёт DELETE при очистке композера, остальные при следующем refreshMyDrafts
 *   видят отсутствие на Hub и сбрасывают synced-равный локальный черновик.
 * - Часы устройств могут расходиться: при применении remote локальный
 *   updatedAt := hub-время черновика, а сравнение «новее» опирается ещё и на
 *   remoteUpdatedAt из sync-записи (hub-часы), не только на device-часы.
 * ========================================================================== */

export type DraftEncryption = 'server' | 'e2e';

/** Непрозрачный конверт черновика — зеркало payload_json на Hub. */
export interface SyncedDraftPayload {
  ciphertextB64: string;
  nonce: string;
  keyVersion?: number;
  scheme?: DraftEncryption;
  replyToId?: string | null;
}

/** Что показываем в превью строки списка: text=null — «голое» «Черновик» (ключа нет). */
export interface DraftPreview {
  text: string | null;
}

export interface FetchedSyncedDraft {
  text: string;
  replyToId: string | null;
  /** Hub-время черновика, мс эпохи. */
  updatedAt: number;
}

interface DraftSyncRecord {
  syncedText: string;
  syncedReplyToId: string | null;
  /** Hub-время последней успешной заливки/применения, мс эпохи. */
  remoteUpdatedAt: number;
  scheme?: DraftEncryption;
}

interface RemoteDraftRecord {
  payload: SyncedDraftPayload;
  updatedAt: number;
}

export const DRAFT_SYNC_DEBOUNCE_MS = 800;

/* ------------------------------------------------------- подписки превью -- */

const draftListeners = new Set<() => void>();
let draftVersion = 0;

function notifyDrafts(): void {
  draftVersion += 1;
  for (const l of draftListeners) {
    try {
      l();
    } catch {
      /* слушатель не критичен */
    }
  }
}

export function subscribeDraftPreviews(listener: () => void): () => void {
  draftListeners.add(listener);
  return () => {
    draftListeners.delete(listener);
  };
}

export function getDraftPreviewVersion(): number {
  return draftVersion;
}

/* ------------------------------------------------------------ хранилище -- */

/** Расшифрованное remote-превью — только в памяти (plaintext в syncKv не дублируем). */
const remotePreviewCache = new Map<string, string>();
/** Известные режимы шифрования чатов (для flush/расшифровки без открытого чата). */
const knownEncryption = new Map<string, DraftEncryption>();

function normalizeEncryption(e: string | null | undefined): DraftEncryption | undefined {
  return e === 'e2e' ? 'e2e' : e === 'server' ? 'server' : undefined;
}

function noteEncryption(chatId: string, encryption?: string | null): void {
  const n = normalizeEncryption(encryption);
  if (n) knownEncryption.set(chatId, n);
}

function getSyncRecord(chatId: string): DraftSyncRecord | null {
  return syncKv.getJSON<DraftSyncRecord>(DRAFT_SYNC_PREFIX + chatId);
}

function setSyncRecord(chatId: string, rec: DraftSyncRecord | null): void {
  if (rec) syncKv.setJSON(DRAFT_SYNC_PREFIX + chatId, rec);
  else syncKv.delete(DRAFT_SYNC_PREFIX + chatId);
}

function getRemoteRecord(chatId: string): RemoteDraftRecord | null {
  return syncKv.getJSON<RemoteDraftRecord>(DRAFT_REMOTE_PREFIX + chatId);
}

function setRemoteRecord(chatId: string, rec: RemoteDraftRecord | null): void {
  if (rec) syncKv.setJSON(DRAFT_REMOTE_PREFIX + chatId, rec);
  else syncKv.delete(DRAFT_REMOTE_PREFIX + chatId);
}

/**
 * Есть ли незалитое локальное изменение: локальный (text, replyToId) не равен
 * последней синхронизированной паре, либо локально пусто, а мы заливали текст
 * (pending-удаление). Выводится сравнением, отдельного флага не надо.
 */
export function hasPendingDraftSync(chatId: string): boolean {
  const local = getLocalDraft(chatId);
  const sync = getSyncRecord(chatId);
  if (local.text) {
    return local.text !== (sync?.syncedText ?? '') || local.replyToId !== (sync?.syncedReplyToId ?? null);
  }
  return Boolean(sync?.syncedText);
}

/* ------------------------------------------------------------------ HTTP -- */

async function draftApi<T>(path: string, init?: { method?: string; body?: string }): Promise<T> {
  const res = await fetch(`${api.apiBase}${path}`, {
    method: init?.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${api.getSession()?.accessToken ?? ''}`,
    },
    ...(init?.body ? { body: init.body } : {}),
  });
  if (!res.ok) throw new Error(`draft_http_${res.status}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}

/* ------------------------------------------------------------------ крипто -- */

async function resolveDraftKey(
  chatId: string,
  encryption: DraftEncryption,
  keyVersion?: number,
): Promise<{ key: Uint8Array; keyVersion?: number; scheme: DraftEncryption } | null> {
  try {
    if (encryption === 'e2e') {
      const device = await storage.loadKeys().catch(() => null);
      if (!device) return null;
      const raw = await loadChatKey(chatId, device).catch(() => null);
      return raw ? { key: raw, scheme: 'e2e' } : null;
    }
    const { key, version } = await getServerChatKey(chatId, keyVersion);
    return { key, keyVersion: version, scheme: 'server' };
  } catch {
    return null;
  }
}

async function encryptDraftPayload(
  chatId: string,
  encryption: DraftEncryption,
  text: string,
  replyToId: string | null,
): Promise<SyncedDraftPayload> {
  const resolved = await resolveDraftKey(chatId, encryption);
  if (!resolved) throw new Error('chat_key_missing');
  const { ciphertext, nonce } = await encryptJson(resolved.key, { text });
  return {
    ciphertextB64: ciphertext,
    nonce,
    ...(resolved.scheme === 'server' && resolved.keyVersion !== undefined
      ? { keyVersion: resolved.keyVersion }
      : {}),
    scheme: resolved.scheme,
    ...(replyToId ? { replyToId } : {}),
  };
}

/** Режим ключа по конверту: явная scheme/версия важнее локального encryption чата. */
async function decryptDraftPayload(
  chatId: string,
  encryption: DraftEncryption | undefined,
  payload: SyncedDraftPayload,
): Promise<string | null> {
  try {
    const scheme: DraftEncryption =
      payload.scheme ?? (payload.keyVersion !== undefined ? 'server' : encryption ?? 'server');
    const resolved = await resolveDraftKey(chatId, scheme, payload.keyVersion);
    if (!resolved) return null;
    const parsed = await decryptJson<{ text?: unknown }>(resolved.key, payload.ciphertextB64, payload.nonce);
    return typeof parsed?.text === 'string' ? parsed.text : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------- сохранение -- */

const draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
const draftInflight = new Map<string, Promise<void>>();

/** Debounce-сохранение: вызывать из эффекта композера на каждое изменение текста. */
export function queueSyncedDraft(chatId: string, encryption?: string | null): void {
  if (!chatId) return;
  noteEncryption(chatId, encryption);
  ensureReconnectSubscription();
  const prev = draftTimers.get(chatId);
  if (prev) clearTimeout(prev);
  draftTimers.set(
    chatId,
    setTimeout(() => {
      draftTimers.delete(chatId);
      void flushSyncedDraft(chatId).catch(() => undefined);
    }, DRAFT_SYNC_DEBOUNCE_MS),
  );
}

/**
 * Немедленно залить pending-черновик чата (reconnect/открытие). Идемпотентно:
 * уже синхронизированное не шлём, офлайн — no-op (pending останется до reconnect).
 * Ошибка сети/429 ключа не фатальна: следующая правка текста или reconnect повторит.
 */
export function flushSyncedDraft(chatId: string, encryption?: string | null): Promise<void> {
  noteEncryption(chatId, encryption);
  ensureReconnectSubscription();
  const existing = draftInflight.get(chatId);
  if (existing) return existing;
  const p = flushSyncedDraftOnce(chatId).finally(() => {
    if (draftInflight.get(chatId) === p) draftInflight.delete(chatId);
  });
  draftInflight.set(chatId, p);
  return p;
}

async function flushSyncedDraftOnce(chatId: string): Promise<void> {
  if (!useStore.getState().transportOnline) return;
  const local = getLocalDraft(chatId);
  const sync = getSyncRecord(chatId);

  if (!local.text) {
    // Pending-удаление: только если это устройство ранее заливало текст.
    if (sync?.syncedText) {
      await draftApi(`/v1/chats/${chatId}/draft`, { method: 'DELETE' });
      setSyncRecord(chatId, null);
      setRemoteRecord(chatId, null);
      remotePreviewCache.delete(chatId);
      notifyDrafts();
    }
    return;
  }
  if (sync && sync.syncedText === local.text && sync.syncedReplyToId === local.replyToId) return;

  const encryption = knownEncryption.get(chatId) ?? normalizeEncryption(sync?.scheme);
  if (!encryption) return; // режим чата неизвестен — отложим до открытия чата/списка
  const payload = await encryptDraftPayload(chatId, encryption, local.text, local.replyToId);
  const res = await draftApi<{ draft: SyncedDraftPayload | null; updatedAt: string | null }>(
    `/v1/chats/${chatId}/draft`,
    { method: 'PUT', body: JSON.stringify({ payload }) },
  );
  // Текст мог измениться, пока шёл PUT: синхронизированным считаем только то, что залили.
  const current = getLocalDraft(chatId);
  if (current.text === local.text && current.replyToId === local.replyToId) {
    const remoteTs = res.updatedAt ? Date.parse(res.updatedAt) : NaN;
    const updatedAt = Number.isFinite(remoteTs) ? remoteTs : Date.now();
    setSyncRecord(chatId, {
      syncedText: local.text,
      syncedReplyToId: local.replyToId,
      remoteUpdatedAt: updatedAt,
      scheme: encryption,
    });
    setRemoteRecord(chatId, { payload, updatedAt });
    remotePreviewCache.set(chatId, local.text);
    notifyDrafts();
  }
}

/** Явное удаление remote-черновика (например после успешной отправки). */
export async function deleteSyncedDraft(chatId: string): Promise<void> {
  const timer = draftTimers.get(chatId);
  if (timer) {
    clearTimeout(timer);
    draftTimers.delete(chatId);
  }
  if (useStore.getState().transportOnline) {
    await draftApi(`/v1/chats/${chatId}/draft`, { method: 'DELETE' }).catch(() => undefined);
  }
  setSyncRecord(chatId, null);
  setRemoteRecord(chatId, null);
  remotePreviewCache.delete(chatId);
  notifyDrafts();
}

/** Залить все pending-черновики (reconnect): известные режимы — из списка/кэша. */
export async function flushAllPendingDrafts(
  chats?: Array<{ id: string; encryption?: string }>,
): Promise<void> {
  if (chats) for (const c of chats) noteEncryption(c.id, c.encryption);
  ensureReconnectSubscription();
  if (!useStore.getState().transportOnline) return;
  const ids = new Set<string>();
  for (const key of syncKv.keys()) {
    if (key.startsWith(DRAFT_META_PREFIX)) ids.add(key.slice(DRAFT_META_PREFIX.length));
    else if (key.startsWith(DRAFT_SYNC_PREFIX)) ids.add(key.slice(DRAFT_SYNC_PREFIX.length));
  }
  await Promise.allSettled(
    [...ids].filter((id) => hasPendingDraftSync(id)).map((id) => flushSyncedDraft(id)),
  );
}

/* -------------------------------------------------------------- загрузка -- */

/**
 * Забрать черновик чата с Hub и расшифровать. Кэш remote-конверта обновляется
 * всегда (для «голого» превью в списке), расшифрованный текст — только в память.
 * Нет ключа/черновика → null: композер не трогаем.
 */
export async function fetchSyncedDraft(
  chatId: string,
  encryption?: string | null,
): Promise<FetchedSyncedDraft | null> {
  noteEncryption(chatId, encryption);
  ensureReconnectSubscription();
  if (!useStore.getState().transportOnline) return null;
  const res = await draftApi<{ draft: SyncedDraftPayload | null; updatedAt: string | null }>(
    `/v1/chats/${chatId}/draft`,
  );
  const remoteTs = res.updatedAt ? Date.parse(res.updatedAt) : 0;
  if (!res.draft) {
    setRemoteRecord(chatId, null);
    remotePreviewCache.delete(chatId);
    notifyDrafts();
    return null;
  }
  setRemoteRecord(chatId, { payload: res.draft, updatedAt: Number.isFinite(remoteTs) ? remoteTs : 0 });
  const text = await decryptDraftPayload(chatId, knownEncryption.get(chatId), res.draft);
  if (text === null) {
    notifyDrafts();
    return null;
  }
  remotePreviewCache.set(chatId, text);
  notifyDrafts();
  if (!text) return null;
  return { text, replyToId: res.draft.replyToId ?? null, updatedAt: Number.isFinite(remoteTs) ? remoteTs : 0 };
}

/**
 * Применить загруженный черновик к локальному состоянию. Возвращает true, если
 * вызывающий экран должен подставить text/replyTo в композер. Правила: композер
 * пуст (проверяет экран актуальным значением textRef), локальный текст пуст,
 * нет pending-правок и remote свежее sync-записи — иначе не трогаем ничего.
 */
export function applyFetchedDraft(chatId: string, fetched: FetchedSyncedDraft, composerEmpty: boolean): boolean {
  if (!composerEmpty) return false;
  const local = getLocalDraft(chatId);
  if (local.text) return false;
  if (hasPendingDraftSync(chatId)) return false;
  const sync = getSyncRecord(chatId);
  if (sync && fetched.text === sync.syncedText && fetched.updatedAt <= sync.remoteUpdatedAt) return false;
  setDraft(chatId, fetched.text, fetched.replyToId, { updatedAt: fetched.updatedAt });
  setSyncRecord(chatId, {
    syncedText: fetched.text,
    syncedReplyToId: fetched.replyToId,
    remoteUpdatedAt: fetched.updatedAt,
    scheme: knownEncryption.get(chatId),
  });
  remotePreviewCache.set(chatId, fetched.text);
  notifyDrafts();
  return true;
}

/* ----------------------------------------------------- bulk для списка -- */

let lastRefreshAt = 0;
let refreshInflight: Promise<void> | null = null;

/**
 * Все мои черновики одним запросом (GET /v1/me/drafts) → кэш конвертов +
 * расшифрованные превью (ключи server-чатов обычно уже в кэше после
 * prefetchChatKeys; e2e — локальный ключ устройства, без ключа остаётся
 * «голый» «Черновик»). Троттлинг 15 с: список чатов рефрешится часто.
 * Чаты из списка, отсутствующие на Hub, сбрасывают remote-кэш; synced-равный
 * локальный черновик такого чата считается отправленным с другого устройства
 * и очищается (pending-локальный при этом не трогаем).
 */
export function refreshMyDrafts(chats: Array<{ id: string; encryption?: string }>): Promise<void> {
  ensureReconnectSubscription();
  for (const c of chats) noteEncryption(c.id, c.encryption);
  if (refreshInflight) return refreshInflight;
  if (lastRefreshAt > 0 && Date.now() - lastRefreshAt < 15_000) return Promise.resolve();
  refreshInflight = (async () => {
    try {
      if (!useStore.getState().transportOnline) return;
      const rows = await draftApi<Array<{ chatId: string; payload: SyncedDraftPayload; updatedAt: string }>>(
        '/v1/me/drafts',
      );
      lastRefreshAt = Date.now();
      const onHub = new Set(rows.map((r) => r.chatId));
      for (const c of chats) {
        if (onHub.has(c.id)) continue;
        const hadRemote = getRemoteRecord(c.id) !== null;
        setRemoteRecord(c.id, null);
        remotePreviewCache.delete(c.id);
        const local = getLocalDraft(c.id);
        const sync = getSyncRecord(c.id);
        if (hadRemote && local.text && sync && sync.syncedText === local.text && !hasPendingDraftSync(c.id)) {
          setDraft(c.id, '', null);
          setSyncRecord(c.id, null);
        }
      }
      await Promise.all(
        rows.map(async (r) => {
          const ts = Date.parse(r.updatedAt);
          setRemoteRecord(r.chatId, { payload: r.payload, updatedAt: Number.isFinite(ts) ? ts : 0 });
          const text = await decryptDraftPayload(r.chatId, knownEncryption.get(r.chatId), r.payload);
          if (text !== null) remotePreviewCache.set(r.chatId, text);
          else remotePreviewCache.delete(r.chatId);
        }),
      );
      notifyDrafts();
    } catch {
      /* черновики для списка не критичны: остаются локальные превью */
    } finally {
      refreshInflight = null;
    }
  })();
  return refreshInflight;
}

/* --------------------------------------------------------------- превью -- */

/**
 * Превью черновика для строки списка. Приоритет:
 * 1) pending-локальный текст этого устройства (ещё не залит — самый свежий);
 * 2) расшифрованный remote (другое устройство новее синхронизированного локального);
 * 3) любой локальный текст (офлайн/нет ключа для remote — лучше, чем ничего);
 * 4) remote-конверт есть, но ключ недоступен → {text: null} («голое» «Черновик»).
 * Нет черновика вовсе → null (показываем последнее сообщение).
 */
export function getDraftPreview(chatId: string): DraftPreview | null {
  const local = getLocalDraft(chatId);
  if (local.text && hasPendingDraftSync(chatId)) return { text: local.text };
  const remoteText = remotePreviewCache.get(chatId);
  if (remoteText) return { text: remoteText };
  if (local.text) return { text: local.text };
  if (getRemoteRecord(chatId)) return { text: null };
  return null;
}

/* ------------------------------------------------------------- reconnect -- */

let reconnectSubscribed = false;

/** При переходе transportOnline false→true заливаем накопленные pending-черновики. */
function ensureReconnectSubscription(): void {
  if (reconnectSubscribed) return;
  reconnectSubscribed = true;
  try {
    useStore.subscribe((state, prev) => {
      if (!prev.transportOnline && state.transportOnline) {
        void flushAllPendingDrafts().catch(() => undefined);
      }
    });
  } catch {
    /* стор без subscribe — flush дёрнут эффекты экранов */
  }
}
