import { applyPresence } from './presence';
import * as React from 'react';
/**
 * Серверные данные (react-query). Все вызовы — реальные, без кеширования моков.
 */
import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import * as api from './api';
import type { Chat, Envelope, MiniApp, MiniStore, UserProfile } from './api';
import { syncKv } from '../storage/kv';
import { runAfterFirstFrame } from '../utils/deferStartup';
import { loadChatMessages, type ViewMessage } from './messaging';
import { kmeshV1List } from './db';
import { storage } from '../crypto/core';
import { useStore } from '../state/useStore';
import {
  enqueueQueuedSend,
  flushSendQueue,
  insertQueuedOptimistic,
  mergeQueuedSends,
  pruneQueuedSends,
  takeQueuedSendError,
  useSendQueuePump,
} from '../state/sendQueue';
import { getServerChatKey, loadChatKey, peekServerChatKey } from './chatkit';
import {
  getCachedArchivedChats,
  getCachedChats,
  getCachedChannelSubs,
  getCachedMe,
  getCachedProfile,
  loadCachedProfile,
  getCachedMessages,
  loadCachedMessages,
  saveArchivedChats,
  saveChannelSubs,
  saveMessages,
  saveChats,
  saveMe,
  saveProfile,
} from './cache';
import { prefetchFeedFirstPage } from '../components/feed/feedQuery';

export const CHATS_KEY = 'chats';
export const CHANNELS_KEY = 'channels';
export const MODULES_KEY = 'modules';
export const MODULE_TRANSFERS_KEY = 'module-transfers';
export const STATS_KEY = 'stats';
export const BLOCKED_KEY = 'blocked';

/** Разумные окна свежести: список чатов меняется часто, справочники — редко. */
export const STALE = {
  chats: 12_000,
  messages: 4_000,
  profile: 30_000,
  me: 30_000,
  directory: 60_000,
  search: 30_000,
} as const;

export function useMe(enabled = true) {
  const query = useQuery({
    enabled,
    queryKey: ['me'],
    queryFn: () => api.api.me(),
    // Одна неудача (сеть, блокировка CSP, перезапуск Hub) раньше оставляла профиль пустым навсегда:
    // без него не грузятся чаты и не появляется «Дашборд». Повторяем с нарастающей паузой.
    retry: 5,
    retryDelay: (n) => Math.min(1000 * 2 ** n, 15_000),
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: STALE.me,
    gcTime: 10 * 60_000,
    // Кэш из storage — как initialData: при ошибке сети данные не пропадают,
    // а isLoading остаётся false (status уже success).
    initialData: () => getCachedMe() ?? undefined,
    // Кэш всегда считается устаревшим, чтобы сеть обновила его в фоне.
    initialDataUpdatedAt: 0,
    placeholderData: (prev) => prev ?? getCachedMe() ?? undefined,
  });

  // Каждый успешный ответ (и placeholder) обновляет постоянный кэш в фоне.
  const data = query.data;
  useEffect(() => {
    if (data) saveMe(data);
  }, [data]);

  return query;
}

/**
 * Секретный чат существует ТОЛЬКО на устройствах, где сохранён его ключ.
 * Hub возвращает e2e-чаты всем участникам — скрываем те, ключа которых нет
 * в локальном хранилище. Иначе чат «призрак» нельзя прочитать.
 */
async function onlyChatsWithLocalKeys<T extends { id: string; encryption?: string }>(
  list: T[],
): Promise<T[]> {
  if (!list.some((c) => c.encryption === 'e2e')) return list;
  let keys: Record<string, unknown> = {};
  try { keys = (await storage.loadChatKeys()) ?? {}; } catch { keys = {}; }
  const allowed = new Set(Object.keys(keys).filter((k) => Boolean(keys[k])));
  // Ключа нет на этом устройстве (вход с нового браузера): пробуем достать его ключом аккаунта, а не прячем чат —
  // иначе список пустой, хотя диалог открывается из поиска.
  const missing = list.filter((c) => c.encryption === 'e2e' && !allowed.has(c.id));
  if (missing.length && useStore.getState().transportOnline) {
    const device = await storage.loadKeys().catch(() => null);
    if (device) {
      await Promise.all(missing.slice(0, 40).map(async (c) => {
        if (await loadChatKey(c.id, device).catch(() => null)) allowed.add(c.id);
      }));
    }
  }
  return list.filter((c) => c.encryption !== 'e2e' || allowed.has(c.id) || useStore.getState().transportOnline);
}

/** Пока есть интернет, ключи чатов сохраняются на телефоне: без них сообщение по kMesh не прочитать и не отправить. */
const keysFetched = new Set<string>();
async function prefetchChatKeys(chats: Array<{ id: string; encryption?: string }>): Promise<void> {
  if (!useStore.getState().transportOnline) return;
  for (const chat of chats.slice(0, 60)) {
    if (chat.encryption === 'e2e' || keysFetched.has(chat.id)) continue;
    keysFetched.add(chat.id);
    if (await peekServerChatKey(chat.id).catch(() => null)) continue;
    await getServerChatKey(chat.id).catch(() => keysFetched.delete(chat.id));
  }
}

export function useChats() {
  const qc = useQueryClient();
  const me = useStore((s) => s.me);
  const username = me?.username;
  // Фоновый слив очереди отправки живёт, пока смонтирован список чатов
  // (старт приложения/возврат в сеть) — намерения из прошлой сессии уходят сами.
  useSendQueuePump();
  const query = useQuery({
    queryKey: [CHATS_KEY, username],
    queryFn: async () => {
      try {
        const fresh = await api.api.listChats();
        // Без интернета ответ идёт по kMesh и содержит только последние чаты: остальные берём сохранённые.
        const saved = !useStore.getState().transportOnline && username ? getCachedChats(username) : null;
        const known = new Set(fresh.map((c) => c.id));
        return await onlyChatsWithLocalKeys(saved ? [...fresh, ...saved.filter((c) => !known.has(c.id))] : fresh);
      } catch (error) {
        const cached = username ? getCachedChats(username) : null;
        if (cached) return onlyChatsWithLocalKeys(cached);
        // Без сервера и без кэша показываем пустой список, а не ошибку.
        if (!useStore.getState().transportOnline) return [];
        throw error;
      }
    },
    enabled: Boolean(me),
    staleTime: STALE.chats,
    gcTime: 30 * 60_000,
    // Страховка от потерянных WS-событий: список чатов обновляется сам.
    refetchInterval: 30_000,
    initialData: () => (username ? getCachedChats(username) ?? undefined : undefined),
    initialDataUpdatedAt: 0,
    placeholderData: (prev) => prev ?? (username ? getCachedChats(username) ?? undefined : undefined),
  });

  const data = query.data;
  useEffect(() => {
    if (username && data) saveChats(username, data);
  }, [username, data]);
  // Ключи не нужны первому кадру списка: прогреваем после перехода, чтобы
  // сетевые ответы chatKey не конкурировали с монтированием строк и анимацией.
  // Планируем один раз на появление данных (список читаем из ref), иначе
  // поток WS-обновлений бесконечно отменял бы отложенную задачу.
  const dataRef = useRef(data);
  dataRef.current = data;
  const hasChats = Boolean(data?.length);
  useEffect(() => {
    if (!hasChats) return undefined;
    return runAfterFirstFrame(() => {
      const list = dataRef.current;
      if (list?.length) void prefetchChatKeys(list);
      // Первые 5 постов ленты — в фоне следом за чатами: открытие /feed затем
      // мгновенно из кэша. Хелпер сам дедуплицирует за сессию, пропускает
      // LoRa-путь и глотает ошибки; старт чатов он не блокирует.
      void prefetchFeedFirstPage(qc, { transportOnline: useStore.getState().transportOnline });
    }, 800);
  }, [hasChats]);

  return query;
}

/**
 * Архивные чаты текущего пользователя.
 * Холодный старт: снимок из cache.ts — initialData сразу (секция «Архив» не
 * появляется скачком после сети), `initialDataUpdatedAt: 0` заставляет
 * react-query в фоне перечитать сеть. Инвалидации по префиксу
 * `[CHATS_KEY, 'archived']` продолжают матчиться на ключ с username.
 */
export function useArchivedChats() {
  const me = useStore((s) => s.me);
  const username = me?.username;
  const query = useQuery({
    queryKey: [CHATS_KEY, 'archived', username],
    queryFn: async () => {
      try {
        return await onlyChatsWithLocalKeys(await api.api.listChats(true));
      } catch (error) {
        const cached = username ? getCachedArchivedChats(username) : null;
        if (cached) return onlyChatsWithLocalKeys(cached);
        if (!useStore.getState().transportOnline) return [];
        throw error;
      }
    },
    enabled: Boolean(me),
    staleTime: STALE.chats,
    gcTime: 30 * 60_000,
    initialData: () => (username ? getCachedArchivedChats(username) ?? undefined : undefined),
    initialDataUpdatedAt: 0,
    placeholderData: (prev) => prev ?? (username ? getCachedArchivedChats(username) ?? undefined : undefined),
  });

  const data = query.data;
  useEffect(() => {
    if (username && data) saveArchivedChats(username, data);
  }, [username, data]);

  return query;
}

/**
 * Первая страница ленты чата с теми же побочными эффектами, что у экрана
 * диалога: снятие подтверждённых намерений очереди, возврат неотправленных
 * пузырей и запись в кэш. Общий путь для useChatMessages и prefetchChat —
 * префетч не должен оставлять кэш/очередь в состоянии, отличном от открытия.
 */
async function fetchChatMessagesPage(chat: Chat): Promise<ViewMessage[]> {
  const me = useStore.getState().me;
  const messages = await loadChatMessages(chat, me?.username ?? api.getSession()?.username ?? '');
  // «Часики» снимает только подтверждение: копия того же сообщения от Hub. Отсутствие в какой-либо очереди
  // доставкой не является — так неотправленное по kMesh показывалось как дошедшее.
  const confirmed = new Set(messages.filter((m) => !m.pending && m.clientId).map((m) => m.clientId));
  const reconciled = messages.filter((m) => !(m.pending && m.clientId && confirmed.has(m.clientId)));
  // Сервер уже знает эти сообщения: снимаем их намерения с очереди отправки.
  pruneQueuedSends(chat.id, reconciled);
  // Ещё не отправленные намерения возвращаем в ленту: рефетч не должен
  // выкидывать оптимистичный пузырь, пока сеть досылает.
  const withQueued = mergeQueuedSends(chat.id, reconciled);
  saveMessages(chat.id, withQueued);
  return withQueued;
}

/**
 * Тёплый старт чата: пока пользователь ведёт курсор/палец к строке,
 * заранее подтягиваем метаданные, ключ и историю сообщений. Уже загруженное
 * не трогаем. Вызывается ДО router.push: к моменту монтирования экрана
 * запросы уже в полёте (react-query их дедуплицирует), а не стартуют после
 * первого рендера диалога.
 */
export async function prefetchChat(qc: QueryClient, chat: Chat): Promise<void> {
  if (!chat?.id) return;
  const jobs: Promise<unknown>[] = [];
  if (qc.getQueryData(['chat', chat.id]) === undefined) {
    jobs.push(
      qc.prefetchQuery({
        queryKey: ['chat', chat.id],
        queryFn: () => api.api.getChat(chat.id),
        staleTime: STALE.profile,
      }),
    );
  }
  // Ключ серверного чата: без него первая расшифровка/отправка ждёт сеть.
  // Сначала локальный кэш (peek), сеть — только если ключа нет.
  if (chat.encryption !== 'e2e') {
    jobs.push(
      (async () => {
        if (await peekServerChatKey(chat.id).catch(() => null)) return;
        await getServerChatKey(chat.id);
      })(),
    );
  }
  if (qc.getQueryData(['messages', chat.id]) === undefined) {
    jobs.push(
      qc.prefetchQuery<ViewMessage[]>({
        queryKey: ['messages', chat.id],
        queryFn: () => fetchChatMessagesPage(chat),
        staleTime: STALE.messages,
      }),
    );
  }
  if (jobs.length) await Promise.allSettled(jobs);
}

/** Архивировать/вернуть чат из архива. */
export function useSetChatArchived() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; archived: boolean }) =>
      api.api.setChatArchived(input.id, input.archived),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [CHATS_KEY] });
      void qc.invalidateQueries({ queryKey: [CHATS_KEY, 'archived'] });
    },
  });
}

export function useChatMessages(chat: Chat | null) {
  const qc = useQueryClient();
  const chatId = chat?.id;
  // Насос очереди отправки живёт и на экране диалога: повтор после ошибки/перезапуска.
  useSendQueuePump();
  React.useEffect(() => {
    // Cache-first всегда, не только офлайн: на web синхронный слой может быть
    // холодным для этого чата, но IndexedDB-снимок ленты всё равно быстрее сети.
    // Уже загруженную ленту не трогаем; updatedAt: 0 оставляет фоновый рефетч.
    if (!chatId || qc.getQueryData<ViewMessage[]>(['messages', chatId])?.length) return;
    void loadCachedMessages(chatId).then((cached) => {
      if (cached?.length && !qc.getQueryData<ViewMessage[]>(['messages', chatId])?.length) {
        qc.setQueryData(['messages', chatId], cached as ViewMessage[], { updatedAt: 0 });
      }
    });
  }, [chatId, qc]);
  return useQuery<ViewMessage[]>({
    queryKey: ['messages', chat?.id],
    enabled: Boolean(chat),
    queryFn: async () => {
      if (!chat) return [];
      // Уступаем кадр: reveal ленты (rAF из settle) должен отработать раньше
      // расшифровки/сохранения первой страницы, иначе открытие замечает паузу.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      try {
        return await fetchChatMessagesPage(chat);
      } catch (error) {
        // Без интернета показываем последние сохранённые сообщения чата.
        const cached = await loadCachedMessages(chat.id);
        if (cached) {
          return cached as ViewMessage[];
        }
        if (!useStore.getState().transportOnline) return [];
        throw error;
      }
    },
    initialData: () => (chat ? (getCachedMessages(chat.id) as ViewMessage[] | undefined) : undefined),
    initialDataUpdatedAt: 0,
    // Лента всегда перечитывается при входе в чат и при возврате приложения:
    // иначе подтверждённое сообщение может «пропасть» из устаревшего кэша.
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnReconnect: true,
    // Фокус приложения не перечитывает открытую ленту: живые события идут по WS,
    // а лишний полный fetch (listMessages+decrypt+save ~1с) откладывал первый layout
    // композера и показ диалога. Пропущенное восстановит catchUp/refetchInterval.
    refetchOnWindowFocus: false,
    gcTime: 30 * 60_000,
    // Новые сообщения приходят по сокету и вставляются сразу (см. onEnvelope); полная
    // перезагрузка ленты — только страховка на случай потерянного события.
    refetchInterval: 60_000,
    placeholderData: (prev) => prev ?? (chat ? (getCachedMessages(chat.id) as ViewMessage[] | undefined) : undefined),
  });
}

/**
 * Отправка сообщения через useMutation: optimistic update + персистентная очередь.
 * onMutate синхронно вставляет пузырь в ленту и пишет намерение в syncKv; сетевой
 * путь (шифрование → раскладка конверта → POST) ведёт flushSendQueue в фоне, она же
 * меняет статус пузыря: sending → sent / failed (ручной повтор).
 * Транспорт выбирает sendMessage: интернет → HTTP, иначе KMT/mesh/outbox.
 */
export function useSendChatMessage(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      body: string;
      clientId: string;
      myUsername: string;
      replyId?: string;
      asChannel?: boolean;
      scheme?: 'e2e' | 'server';
    }) => {
      // Слив идемпотентен и дедуплицирует по clientId; ждём именно свою запись.
      await flushSendQueue();
      const error = takeQueuedSendError(input.clientId);
      if (error) throw error;
      return qc
        .getQueryData<ViewMessage[]>(['messages', chatId])
        ?.find((m) => (m.clientId ?? m.id) === input.clientId) ?? null;
    },
    onMutate: (input) => {
      // Синхронно: намерение на диск, пузырь в ленту. Летящий рефетч не отменяем:
      // его ответ проходит через mergeQueuedSends и пузырь не выкидывает.
      const queued = enqueueQueuedSend({
        clientId: input.clientId,
        chatId,
        text: input.body,
        myUsername: input.myUsername,
        replyTo: input.replyId,
        asChannel: input.asChannel,
        scheme: input.scheme,
      });
      insertQueuedOptimistic(qc, queued);
      return { clientId: input.clientId };
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [CHATS_KEY] });
    },
  });
}

export function useChannels(search: string) {
  const me = useStore((s) => s.me);
  return useQuery({
    queryKey: [CHANNELS_KEY, search, me?.username],
    queryFn: () => api.api.listChannels(search),
    enabled: Boolean(me),
    staleTime: STALE.directory,
    gcTime: 15 * 60_000,
    placeholderData: (prev) => prev,
  });
}

/** Глобальный поиск каналов для вкладки «Каналы» (GET /v1/channels/search). */
export function useChannelSearch(search: string) {
  const me = useStore((s) => s.me);
  const needle = search.replace(/^@+/, '').trim();
  return useQuery({
    queryKey: [CHANNELS_KEY, 'search', needle, me?.username],
    queryFn: () => api.api.searchChannels(needle),
    enabled: Boolean(me) && needle.length >= 2,
    staleTime: STALE.directory,
    gcTime: 15 * 60_000,
    placeholderData: (prev) => prev,
  });
}

export function useMySubscriptions() {
  const me = useStore((s) => s.me);
  const username = me?.username;
  const query = useQuery({
    queryKey: [CHANNELS_KEY, 'subs', username],
    queryFn: async () => {
      try {
        return await api.api.mySubscriptions();
      } catch (error) {
        const cached = getCachedChannelSubs(username);
        if (cached) return cached;
        if (!useStore.getState().transportOnline) return [];
        throw error;
      }
    },
    enabled: Boolean(me),
    staleTime: STALE.directory,
    gcTime: 15 * 60_000,
    initialData: () => getCachedChannelSubs(username) ?? undefined,
    initialDataUpdatedAt: 0,
    placeholderData: (prev) => prev ?? getCachedChannelSubs(username) ?? undefined,
  });

  // Каналы кэшируем отдельно: серверный /v1/chats их не возвращает.
  const data = query.data;
  useEffect(() => {
    if (username && data) saveChannelSubs(username, data);
  }, [username, data]);

  return query;
}

export function useModules() {
  const me = useStore((s) => s.me);
  return useQuery({
    queryKey: [MODULES_KEY, me?.username],
    queryFn: () => api.api.listModules(),
    enabled: Boolean(me),
    staleTime: STALE.directory,
    gcTime: 15 * 60_000,
    placeholderData: (prev) => prev,
  });
}

export function useStats() {
  return useQuery({
    queryKey: [STATS_KEY],
    queryFn: () => api.api.stats(),
    staleTime: STALE.directory,
    gcTime: 15 * 60_000,
    placeholderData: (prev) => prev,
  });
}

export function useCreateChat() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: Parameters<typeof api.api.createChat>[0]) => api.api.createChat(input),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [CHATS_KEY] }),
  });
}

export function useSubscribe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.subscribe(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [CHANNELS_KEY] }),
  });
}

export function useUnsubscribe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.unsubscribe(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [CHANNELS_KEY] }),
  });
}

export function useCreateChannel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (title: string) => api.api.createChannel(title),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [CHANNELS_KEY] }),
  });
}


export function useUnbindModule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.unbindModule(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [MODULES_KEY] }),
  });
}

/** Подключить wearable к клиенту по BLE/USB. */
export function useAttachModule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; transport: 'ble' | 'usb' }) =>
      api.api.attachModule(input.id, input.transport),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [MODULES_KEY] }),
  });
}

/** Отключить wearable от клиента. */
export function useDetachModule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.detachModule(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [MODULES_KEY] }),
  });
}

/** Аппаратная блокировка по hardware_id (не снимается перепрошивкой). */
export function useBlockModule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; reason?: string }) => api.api.blockModule(input.id, input.reason),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [MODULES_KEY] }),
  });
}

/** Снять аппаратную блокировку. */
export function useUnblockModule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.unblockModule(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [MODULES_KEY] }),
  });
}

/** Добавить подготовленный модуль по 8-значному публичному ID. */
export function useClaimModule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (publicId: string) => api.api.claimModule(publicId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [MODULES_KEY] }),
  });
}

/** Параметры глобальной mesh-сети (read-only для UI). */
export function useModuleMesh() {
  return useQuery({
    queryKey: [MODULES_KEY, 'mesh'],
    queryFn: () => api.api.getModuleMesh(),
    staleTime: STALE.directory,
    gcTime: 30 * 60_000,
  });
}

/** Убрать shadow-запись «привязан на другом устройстве». */
export function useDismissModuleShadow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (shadowId: string) => api.api.dismissModuleShadow(shadowId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [MODULES_KEY] }),
  });
}

/** «Это не я»: отправить shadow-запись в поддержку. */
export function useReportModuleShadow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (shadowId: string) => api.api.reportModuleShadow(shadowId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [MODULES_KEY] }),
  });
}

/** Входящие/исходящие заявки на перенос модулей. */
export function useModuleTransfers() {
  const me = useStore((s) => s.me);
  return useQuery({
    queryKey: [MODULE_TRANSFERS_KEY, me?.username],
    queryFn: () => api.api.listModuleTransfers(),
    enabled: Boolean(me),
    staleTime: STALE.directory,
    gcTime: 10 * 60_000,
    placeholderData: (prev) => prev,
  });
}

function invalidateTransfers(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: [MODULE_TRANSFERS_KEY] });
  void qc.invalidateQueries({ queryKey: [MODULES_KEY] });
}

/** Попросить другого пользователя принять модуль. */
export function useRequestModuleTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; username?: string; userId?: string }) =>
      api.api.requestModuleTransfer(input.id, {
        username: input.username,
        userId: input.userId,
      }),
    onSuccess: () => invalidateTransfers(qc),
  });
}

/** Принять входящую заявку на перенос. */
export function useAcceptModuleTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.acceptModuleTransfer(id),
    onSuccess: () => invalidateTransfers(qc),
  });
}

/** Отклонить входящую заявку на перенос. */
export function useDeclineModuleTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.declineModuleTransfer(id),
    onSuccess: () => invalidateTransfers(qc),
  });
}

/** Отменить исходящую заявку на перенос. */
export function useCancelModuleTransfer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.cancelModuleTransfer(id),
    onSuccess: () => invalidateTransfers(qc),
  });
}

export function usePatchUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { displayName: string }) => api.api.patchMe(input.displayName),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['me'] }),
  });
}

export function useUserProfile(username: string | null) {
  const query = useQuery({
    queryKey: ['profile', username],
    queryFn: async () => {
      try {
        return await api.api.userProfile(username as string);
      } catch (error) {
        const cached = await loadCachedProfile(username);
        if (cached) return cached;
        const me = getCachedMe();
        if (me && username && me.username.toLowerCase() === username.toLowerCase()) {
          return {
            userId: me.id,
            username: me.username,
            displayName: me.displayName || me.username,
            avatar: me.avatar ?? null,
            banner: me.banner,
            status: me.status,
            bio: (me as unknown as { bio?: string }).bio ?? '',
            links: me.links ?? [],
            location: me.location ?? '',
            birthday: me.birthday ?? null,
            createdAt: me.createdAt ?? new Date().toISOString(),
            online: true,
            moduleOnline: false,
            lastSeenAt: new Date().toISOString(),
            isSelf: true,
            blockedByMe: false,
            blockedMe: false,
            sharedChats: [],
            role: me.role,
            modulesTotal: 0,
            modulesOnline: 0,
          } as UserProfile;
        }
        throw error;
      }
    },
    enabled: Boolean(username),
    select: applyPresence,
    retry: false,
    staleTime: STALE.profile,
    gcTime: 10 * 60_000,
    // initialData сохраняет кэш даже после сетевой ошибки (offline).
    initialData: () => (username ? getCachedProfile(username) ?? undefined : undefined),
    initialDataUpdatedAt: 0,
    placeholderData: (prev) => prev ?? (username ? getCachedProfile(username) ?? undefined : undefined),
  });

  const data = query.data;
  useEffect(() => {
    if (username && data) saveProfile(data);
  }, [username, data]);

  return query;
}

export function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      displayName?: string;
      bio?: string;
      status?: string;
      location?: string;
      birthday?: string | null;
    }) => api.api.patchMe(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
    },
  });
}

/** Сохранить аватар (объект уже загружен на узлы). */
export function usePutAvatar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { objectId: string; key: string; mime: string }) => api.api.putAvatar(input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
      // Аватар показывается и в списке чатов (участники) — освежаем превью.
      void qc.invalidateQueries({ queryKey: [CHATS_KEY] });
    },
  });
}

/** Убрать аватар из профиля. */
export function useDeleteAvatar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.api.deleteAvatar(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
      void qc.invalidateQueries({ queryKey: [CHATS_KEY] });
    },
  });
}

export function useSetBlock() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { username: string; blocked: boolean }) => api.api.setBlock(input.username, input.blocked),
    onSuccess: (_data, input) => {
      void qc.invalidateQueries({ queryKey: ['profile', input.username] });
      void qc.invalidateQueries({ queryKey: [BLOCKED_KEY] });
      void qc.invalidateQueries({ queryKey: [CHATS_KEY] });
    },
  });
}

export function useBlockedUsers() {
  const me = useStore((s) => s.me);
  return useQuery({
    queryKey: [BLOCKED_KEY, me?.username],
    queryFn: () => api.api.myBlocked(),
    enabled: Boolean(me),
  });
}

export function useReportUser() {
  return useMutation({
    mutationFn: (input: { username: string; reason: string; note?: string }) =>
      api.api.reportUser(input.username, input.reason, input.note),
  });
}

export function useLeaveChat() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.leaveChat(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [CHATS_KEY] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
    },
  });
}

export function useDeleteChat() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: string | { id: string; scope: 'all' | 'me' }) =>
      typeof input === 'string' ? api.api.deleteChat(input) : api.api.deleteChat(input.id, input.scope),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [CHATS_KEY] });
      void qc.invalidateQueries({ queryKey: ['profile'] });
    },
  });
}

export function useChangeUsername() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (username: string) => api.api.changeUsername(username),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['me'] }),
  });
}

export function useChangePassword() {
  return useMutation({
    mutationFn: (input: { oldPassword: string; newPassword: string }) => api.api.changePassword(input.oldPassword, input.newPassword),
  });
}

/** Удаление аккаунта пользователем (с подтверждением пароля). */
export function useDeleteAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (password: string) => api.api.deleteAccount(password),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
    },
  });
}

export function useSearchUsers(q: string) {
  return useQuery({
    queryKey: ['users', q],
    queryFn: () => api.api.searchUsers(q),
    enabled: q.length >= 2,
    staleTime: STALE.search,
    gcTime: 5 * 60_000,
    placeholderData: (prev) => prev,
  });
}

export function useDevices(token: string) {
  return useQuery({
    queryKey: ['devices'],
    queryFn: () => api.api.listDevices(token),
  });
}

export function useRevokeDevice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.api.revokeDevice(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['devices'] }),
  });
}

export function useDeleteMessage(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { messageId: string; scope?: 'me' | 'all' }) =>
      api.api.deleteMessage(chatId, input.messageId, input.scope ?? 'all'),
    onMutate: async ({ messageId }) => {
      await qc.cancelQueries({ queryKey: ['messages', chatId] });
      const previous = qc.getQueryData<ViewMessage[]>(['messages', chatId]);
      qc.setQueryData<ViewMessage[]>(['messages', chatId], (prev) =>
        Array.isArray(prev)
          ? prev.filter((m) => m.id !== messageId && m.clientId !== messageId)
          : prev,
      );
      return { previous };
    },
    onError: (_error, _messageId, context) => {
      if (context?.previous) qc.setQueryData(['messages', chatId], context.previous);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['messages', chatId] });
    },
  });
}

/**
 * Отметить сообщение просмотренным. Кеш специально не инвалидируем:
 * счётчик просмотров не критичен, а лишний рефетч истории не нужен.
 */
export function useMarkMessageView() {
  return useMutation({
    mutationFn: (input: { chatId: string; messageId: string }) =>
      api.api.markMessageView(input.chatId, input.messageId),
  });
}

/* ------------------------------------------------------- админ: жалобы ---- */

export function useAdminReports(status: 'open' | 'all') {
  return useQuery({
    queryKey: ['admin', 'reports', status],
    queryFn: () => api.api.adminReports(status),
    staleTime: 10_000,
  });
}

export function useResolveReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: number; status: 'open' | 'resolved' | 'dismissed'; note?: string }) =>
      api.api.adminResolveReport(input.id, input.status, input.note),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'reports'] }),
  });
}

export function useAdminDeleteMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { chatId: string; messageId: string }) => api.api.adminDeleteMessage(input.messageId),
    onSuccess: (_data, input) => {
      void qc.invalidateQueries({ queryKey: ['admin', 'chatView', input.chatId] });
      void qc.invalidateQueries({ queryKey: ['admin', 'userChats'] });
    },
  });
}

export function useWarnUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; note: string }) => api.api.adminWarnUser(input.userId, input.note),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'reports'] }),
  });
}

/* ------------------------------------- группы/каналы: права и приглашения -- */

export function useInvites(chatId: string | null) {
  return useQuery({
    queryKey: ['invites', chatId],
    queryFn: () => api.api.chatInvites(chatId as string),
    enabled: Boolean(chatId),
    staleTime: 10_000,
  });
}

export function useCreateInvite(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      input: { role?: 'member' | 'moderator' | 'admin'; expiresInHours?: number | null; maxUses?: number | null } = {},
    ) => api.api.createInvite(chatId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['invites', chatId] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useRevokeInvite(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: string) => api.api.revokeInvite(chatId, inviteId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['invites', chatId] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useInvitePreview(token: string | null) {
  return useQuery({
    queryKey: ['invite', token],
    queryFn: () => api.api.invitePreview(token as string),
    enabled: Boolean(token),
    retry: false,
  });
}

export function useJoinInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => api.api.joinInvite(token),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['chat', data.chatId] });
      void qc.invalidateQueries({ queryKey: ['invites', data.chatId] });
    },
  });
}

export function useJoinRequests(chatId: string | null) {
  return useQuery({
    queryKey: ['requests', chatId],
    queryFn: () => api.api.joinRequests(chatId as string),
    enabled: Boolean(chatId),
    staleTime: 10_000,
  });
}

export function useApproveRequest(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.api.approveRequest(chatId, userId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['requests', chatId] });
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useRejectRequest(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.api.rejectRequest(chatId, userId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['requests', chatId] });
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useChatBans(chatId: string | null) {
  return useQuery({
    queryKey: ['bans', chatId],
    queryFn: () => api.api.chatBans(chatId as string),
    enabled: Boolean(chatId),
    staleTime: 10_000,
  });
}

export function useBanMember(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; reason?: string; durationHours?: number }) =>
      api.api.banMember(chatId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['bans', chatId] });
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useUnbanMember(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.api.unbanMember(chatId, userId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['bans', chatId] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useChatAudit(chatId: string | null) {
  return useQuery({
    queryKey: ['audit', chatId],
    queryFn: () => api.api.chatAudit(chatId as string),
    enabled: Boolean(chatId),
    staleTime: 10_000,
  });
}

export function useSetMemberRole(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { userId: string; role: 'admin' | 'moderator' | 'member' }) =>
      api.api.setMemberRole(chatId, input.userId, input.role),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useRemoveMember(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.api.removeMember(chatId, userId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['messages', chatId] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useTransferOwnership(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => api.api.transferOwnership(chatId, userId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function usePatchChat(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { title?: string; description?: string; visibility?: api.ChatVisibility }) =>
      api.api.patchChat(chatId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

/** Сменить аватар группы/канала (объект уже загружен и зашифрован клиентом). */
export function useSetChatAvatar(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { objectId: string; key: string; mime: string }) =>
      api.api.setChatAvatar(chatId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: [CHANNELS_KEY] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

/** Удалить аватар группы/канала. */
export function useDeleteChatAvatar(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.api.deleteChatAvatar(chatId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: [CHANNELS_KEY] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useChatPermissionsQuery(chatId: string | null) {
  return useQuery({
    queryKey: ['permissions', chatId],
    queryFn: () => api.api.getChatPermissions(chatId as string),
    enabled: Boolean(chatId),
    staleTime: 10_000,
  });
}

export function useSetChatPermissions(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      admin?: Partial<api.ChatPermissionSet>;
      moderator?: Partial<api.ChatPermissionSet>;
    }) => api.api.setChatPermissions(chatId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['permissions', chatId] });
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

export function useDirectInvite(chatId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (username: string) => api.api.directInvite(chatId, username),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['chats'] });
      void qc.invalidateQueries({ queryKey: ['requests', chatId] });
      void qc.invalidateQueries({ queryKey: ['audit', chatId] });
    },
  });
}

/* ------------------------------------ комментарии под постами каналов ----- */

export function useChannelComments(chatId: string, messageId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['comments', messageId],
    queryFn: () => api.api.channelComments(chatId, messageId as string),
    enabled: Boolean(chatId && messageId && enabled),
    staleTime: 10_000,
  });
}

export function useAddChannelComment(chatId: string, messageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { objectId: string; nonce: string; header?: unknown }) =>
      api.api.createChannelComment(chatId, messageId, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['comments', messageId] });
      void qc.invalidateQueries({ queryKey: ['messages', chatId] });
    },
  });
}

export function useDeleteChannelComment(chatId: string, messageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) => api.api.deleteChannelComment(chatId, messageId, commentId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['comments', messageId] });
      void qc.invalidateQueries({ queryKey: ['messages', chatId] });
    },
  });
}

export function useSearchGroups(search: string) {
  return useQuery({
    queryKey: ['groups', search],
    queryFn: () => api.api.searchGroups(search),
    staleTime: 20_000,
  });
}

export const usePendingEnvelope = (envelope: Envelope | null) => envelope;

/* --------------------------------- магазин Mini: холодный снимок (SWR) ----
 * React-query кэш внутри сессии и так отдаёт stale-данные при ремаунте,
 * но после перезапуска приложения он пуст — экран магазина показывал
 * «Загрузка…». Снимки последнего успешного ответа живут в syncKv
 * (синхронное чтение: web — hydrated Map, native — MMKV), поэтому
 * initialData срабатывает в первом кадре, а сеть в фоне перезаписывает
 * снимок. Капы: витрина ~500 КБ (хвосты полок режутся с конца), поиск —
 * карта на 20 ключей «запрос/категория/сортировка», тоже ~500 КБ
 * суммарно (вытеснение по at, старейшие первыми). Снимок никогда не
 * «протухает» молча: initialDataUpdatedAt: 0 у вызывающего запроса
 * всегда заставляет фоновый рефетч.
 */
export const MINI_STORE_SNAPSHOT_KEY = 'sg:mini-store-v1';
export const MINI_SEARCH_CACHE_KEY = 'sg:mini-search-v1';
const MINI_SNAPSHOT_MAX_CHARS = 500_000;
const MINI_SEARCH_CACHE_MAX = 20;

interface MiniStoreSnapshot {
  at: number;
  store: MiniStore;
}

interface MiniSearchSnapshotEntry {
  at: number;
  apps: MiniApp[];
}

type MiniSearchSnapshotMap = Record<string, MiniSearchSnapshotEntry>;

const isMiniAppLike = (v: unknown): v is MiniApp =>
  typeof v === 'object' && v !== null &&
  typeof (v as { id?: unknown }).id === 'string' && Boolean((v as { id?: unknown }).id) &&
  typeof (v as { name?: unknown }).name === 'string';

/** Очистка витрины до валидной формы; null — форма не та (битый/старый снимок). */
function sanitizeMiniStore(raw: unknown): MiniStore | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (!Array.isArray(s.banners) || !Array.isArray(s.top) || !Array.isArray(s.fresh) || !Array.isArray(s.categories) || !Array.isArray(s.collections)) {
    return null;
  }
  const apps = (list: unknown[]): MiniApp[] => list.filter(isMiniAppLike);
  const collections: MiniStore['collections'] = [];
  for (const c of s.collections) {
    if (typeof c !== 'object' || c === null || !Array.isArray((c as { apps?: unknown }).apps)) continue;
    const col = c as { id?: unknown; title?: unknown; subtitle?: unknown; apps: unknown[] };
    collections.push({
      id: typeof col.id === 'string' ? col.id : '',
      title: typeof col.title === 'string' ? col.title : '',
      subtitle: typeof col.subtitle === 'string' ? col.subtitle : '',
      apps: apps(col.apps),
    });
  }
  return {
    banners: apps(s.banners),
    collections,
    categories: s.categories.filter((c): c is MiniStore['categories'][number] =>
      typeof c === 'object' && c !== null && typeof (c as { id?: unknown }).id === 'string'),
    top: apps(s.top),
    fresh: apps(s.fresh),
  };
}

/** Последний успешный ответ /mini/store из syncKv (синхронно, для initialData). */
export function getCachedMiniStore(): MiniStore | null {
  try {
    const raw = syncKv.getJSON<MiniStoreSnapshot>(MINI_STORE_SNAPSHOT_KEY);
    if (!raw || typeof raw !== 'object') return null;
    return sanitizeMiniStore((raw as MiniStoreSnapshot).store);
  } catch {
    return null;
  }
}

/** Сохранить витрину в syncKv; при >~500 КБ хвосты полок/подборок режутся с конца. */
export function saveMiniStore(store: MiniStore | null | undefined): void {
  try {
    const clean = sanitizeMiniStore(store);
    if (!clean) return;
    const at = Date.now();
    let payload = JSON.stringify({ at, store: clean } satisfies MiniStoreSnapshot);
    while (payload.length > MINI_SNAPSHOT_MAX_CHARS) {
      const biggest = clean.collections.reduce<MiniStore['collections'][number] | undefined>(
        (acc, c) => (!acc || c.apps.length > acc.apps.length ? c : acc),
        undefined,
      );
      if (biggest && biggest.apps.length) biggest.apps.pop();
      else if (clean.top.length) clean.top.pop();
      else if (clean.fresh.length) clean.fresh.pop();
      else if (clean.banners.length) clean.banners.pop();
      else if (clean.collections.length) clean.collections.pop();
      else return; // даже пустая форма не влезает — снимок не пишем
      payload = JSON.stringify({ at, store: clean } satisfies MiniStoreSnapshot);
    }
    syncKv.setString(MINI_STORE_SNAPSHOT_KEY, payload);
  } catch {
    /* хранилище недоступно — снимок просто не обновится */
  }
}

const MINI_KEY_SEP = String.fromCharCode(31);
export const miniSearchCacheKey = (q: string, category: string, sort: string): string =>
  [q, category, sort].join(MINI_KEY_SEP);

function readMiniSearchMap(): MiniSearchSnapshotMap {
  try {
    const raw = syncKv.getJSON<MiniSearchSnapshotMap>(MINI_SEARCH_CACHE_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: MiniSearchSnapshotMap = {};
    for (const [key, entry] of Object.entries(raw)) {
      if (!entry || typeof entry !== 'object' || !Array.isArray(entry.apps)) continue;
      out[key] = {
        at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0,
        apps: entry.apps.filter(isMiniAppLike),
      };
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Первая страница поиска магазина из syncKv по ключу запроса.
 * null — снимка нет; [] — снимок есть, результатов не было (валидный ответ).
 */
export function getCachedMiniSearchApps(key: string): MiniApp[] | null {
  if (!key) return null;
  const entry = readMiniSearchMap()[key];
  return entry ? entry.apps : null;
}

/** Сохранить первую страницу поиска: карта ≤20 ключей (LRU по at), суммарно ≤~500 КБ. */
export function saveMiniSearchApps(key: string, apps: MiniApp[] | null | undefined): void {
  try {
    if (!key || !Array.isArray(apps)) return;
    const map = readMiniSearchMap();
    map[key] = { at: Date.now(), apps: apps.filter(isMiniAppLike) };
    const keep = Object.entries(map)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MINI_SEARCH_CACHE_MAX);
    const out: MiniSearchSnapshotMap = Object.fromEntries(keep);
    let payload = JSON.stringify(out);
    while (payload.length > MINI_SNAPSHOT_MAX_CHARS) {
      const keys = Object.keys(out);
      if (!keys.length) return;
      if (keys.length === 1) {
        const only = out[keys[0]!];
        if (!only!.apps.length) return;
        only!.apps.pop();
      } else {
        // Вытесняем самую старую запись целиком.
        let oldest = keys[0]!;
        for (const k of keys) if (out[k]!.at < out[oldest]!.at) oldest = k;
        delete out[oldest];
      }
      payload = JSON.stringify(out);
    }
    syncKv.setString(MINI_SEARCH_CACHE_KEY, payload);
  } catch {
    /* хранилище недоступно — снимок просто не обновится */
  }
}

/** Русский перевод типовых ошибок бэкенда. */
export function humanError(err: unknown): string {
  if (err instanceof api.ApiError) {
    switch (err.code) {
      case 'quota_exceeded': return 'Закончилось место. Освободите файлы или обратитесь в поддержку.';
      case 'username_taken': return 'Этот username уже занят другим пользователем.';
      case 'username_reserved': return 'Имя зарезервировано системой. Попробуйте другое.';
      case 'username_cooldown': return 'Сменить имя можно не чаще, чем раз в 90 дней.';
      case 'invalid_username': return 'Имя должно быть 3–32 символа: a-z, 0-9 и «_».';
      case 'email_taken': return 'Email уже используется.';
      case 'invalid_email': return 'Некорректный email.';
      case 'invalid_code': return 'Неверный код подтверждения.';
      case 'claim_token_required': case 'invalid_claim_token': return 'Сравните токен привязки. Создайте его на вкладке «Сеть».';
      case 'module_paired_to_other_user': return 'Модуль уже привязан к другому аккаунту.';
      case 'hardware_blocked': return 'Плата в блок-листе. Обратитесь в поддержку.';
      case 'no_nodes_available': case 'no_healthy_nodes': return 'Нет доступных узлов сети. Попробуйте позже.';
      case 'node_error': return 'Узел хранения не ответил.';
      case 'unavailable': return 'Сеть недоступна.';
      case 'channel_private': return 'Это приватный канал.';
      case 'user_blocked': return 'Пользователь заблокирован. Разблокируйте его в настройках приватности.';
      case 'invalid_password': return 'Неверный пароль.';
      case 'channel_limit_reached': return 'Достигнут лимит каналов (10).';
      default: return err.message || 'Ошибка сети.';
    }
  }
  if (err instanceof Error && err.name === 'ModuleTransportError') return err.message;
  return 'Что-то пошло не так. Попробуйте ещё раз.';
}
