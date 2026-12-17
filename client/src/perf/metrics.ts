/**
 * Лёгкие счётчики производительности для скрытой dev-панели (settings → версия).
 *
 * Никаких слушателей и таймеров здесь нет: счётчики — обычные числа, которые
 * растут на горячем пути (WS-событие, GATT-запись). Панель открыта — сама
 * опрашивает их раз в секунду; закрыта — никто ничего не читает, стоимость
 * равна одному инкременту.
 *
 * Время открытия чата (chatReveal) хранится кольцевым буфером в syncKv,
 * чтобы переживать перезапуск: последние MAX_CHAT_REVEAL_SAMPLES записей.
 */
import { syncKv } from '../storage/kv';

export interface PerfCounters {
  /** Принятых WebSocket-сообщений (любых событий) с запуска. */
  wsEvents: number;
  /** GATT-записей (кусков кадра) с запуска. */
  bleWrites: number;
  /** Байт, записанных в BLE с запуска. */
  bleBytes: number;
}

const counters: PerfCounters = { wsEvents: 0, bleWrites: 0, bleBytes: 0 };

/** Одно WS-сообщение пришло (счётчик для панели). */
export function noteWsEvent(): void {
  counters.wsEvents += 1;
}

/** Одна BLE-запись ушла (счётчик для панели). */
export function noteBleWrite(bytes: number): void {
  counters.bleWrites += 1;
  counters.bleBytes += Math.max(0, bytes | 0);
}

/** Монотонный снимок счётчиков; панель сама считает дельту за интервал. */
export function readPerfCounters(): PerfCounters {
  return { ...counters };
}

/* ------------------------------------------------ chatReveal ring buffer -- */

export interface ChatRevealSample {
  chatId: string;
  /** Миллисекунды от открытия экрана до показа ленты. */
  ms: number;
  /** Когда сэмпл записан (Date.now). */
  at: number;
}

const CHAT_REVEAL_KEY = 'sg:perf-chat-reveal';
export const MAX_CHAT_REVEAL_SAMPLES = 20;

function sanitizeSamples(raw: unknown): ChatRevealSample[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is ChatRevealSample =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as ChatRevealSample).ms === 'number' &&
        Number.isFinite((item as ChatRevealSample).ms),
    )
    .map((item) => ({
      chatId: String(item.chatId ?? ''),
      ms: Math.max(0, Math.round(item.ms)),
      at: Number(item.at) || 0,
    }))
    .slice(-MAX_CHAT_REVEAL_SAMPLES);
}

function loadSamples(): ChatRevealSample[] {
  try {
    return sanitizeSamples(syncKv.getJSON<unknown>(CHAT_REVEAL_KEY));
  } catch {
    return [];
  }
}

let chatRevealSamples: ChatRevealSample[] = loadSamples();

/** Записать время показа ленты чата: ring buffer + немедленная запись в kv. */
export function recordChatReveal(chatId: string, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  chatRevealSamples = [
    ...chatRevealSamples,
    { chatId, ms: Math.round(ms), at: Date.now() },
  ].slice(-MAX_CHAT_REVEAL_SAMPLES);
  try {
    syncKv.setJSON(CHAT_REVEAL_KEY, chatRevealSamples);
  } catch {
    /* хранилище недоступно — сэмплы живут до перезапуска */
  }
}

export function getChatRevealSamples(): readonly ChatRevealSample[] {
  return chatRevealSamples;
}

export function clearChatRevealSamples(): void {
  chatRevealSamples = [];
  try {
    syncKv.delete(CHAT_REVEAL_KEY);
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------- unlock dev panel -- */

const PERF_UNLOCK_KEY = 'sg:perf-unlocked';

/** Открыта ли панель хоть раз (7 тапов по версии): после этого строка видна. */
export function isPerfPanelUnlocked(): boolean {
  try {
    return syncKv.getBool(PERF_UNLOCK_KEY, false);
  } catch {
    return false;
  }
}

export function unlockPerfPanel(): void {
  try {
    syncKv.setBool(PERF_UNLOCK_KEY, true);
  } catch {
    /* ignore */
  }
}
