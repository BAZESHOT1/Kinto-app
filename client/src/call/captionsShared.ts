/**
 * Общие типы и состояние субтитров звонка (одинаковы для web и native).
 * Реализации: captions.web.ts (локальный Whisper по кускам микрофона) и captions.ts (iOS/Android — честно недоступно).
 */
import { create } from 'zustand';

export type CaptionLine = { id: number; text: string; at: number };

export type CallCaptionsOptions = {
  /** Язык распознавания ('ru', 'en'…); пусто — по локали приложения. */
  lang?: string;
  onLine?: (line: CaptionLine) => void;
  /** Готовый трек микрофона звонка; пусто — субтитры сами откроют микрофон. */
  source?: MediaStreamTrack | null;
};

export type CallCaptionsHandle = {
  supported: boolean;
  reason?: string;
  stop(): void;
};

export const MAX_CAPTION_LINES = 50;

type CaptionState = {
  active: boolean;
  lines: CaptionLine[];
  setActive: (active: boolean) => void;
  addLine: (line: CaptionLine) => void;
  clear: () => void;
};

export const useCallCaptions = create<CaptionState>((set) => ({
  active: false,
  lines: [],
  setActive: (active) => set({ active }),
  addLine: (line) => set((s) => ({ lines: [...s.lines, line].slice(-MAX_CAPTION_LINES) })),
  clear: () => set({ lines: [] }),
}));

let nextId = 1;

export function captionLine(text: string): CaptionLine {
  return { id: nextId++, text, at: Date.now() };
}

/**
 * Склейка соседних кусков с перекрытием: начало нового текста часто повторяет хвост прошлого.
 * Убираем до 4 общих слов, иначе субтитр дублировал бы фразу.
 */
export function mergeCaption(prev: string, next: string): string {
  if (!prev) return next.trim();
  if (!next) return '';
  const p = prev.trim().split(/\s+/).filter(Boolean);
  const n = next.trim().split(/\s+/).filter(Boolean);
  for (let k = Math.min(4, p.length, n.length); k > 0; k -= 1) {
    const tail = p.slice(-k).join(' ').toLowerCase();
    const head = n.slice(0, k).join(' ').toLowerCase();
    if (tail === head) return n.slice(k).join(' ');
  }
  return n.join(' ');
}
