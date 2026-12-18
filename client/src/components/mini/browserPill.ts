/**
 * Свёрнутый встроенный браузер: одна пилюля в доке «Окон Mini».
 *
 * Кадр браузера живёт в маршруте /browser, а маршрут при сворачивании
 * размонтируется (router.back возвращает на экран под ним) — WebView/iframe
 * этого не переживает. Поэтому пилюля хранит только адрес и домен: разворот
 * открывает браузер заново по последнему адресу. Это честное ограничение
 * архитектуры маршрута; мини-приложения сохраняют кадр, потому что их пул
 * живёт в MiniAppHost вне маршрута.
 */
import React from 'react';

export type BrowserPill = { url: string; host: string };

let pill: BrowserPill | null = null;
const listeners = new Set<() => void>();

export function setBrowserPill(next: BrowserPill | null): void {
  if (pill === next) return;
  if (pill && next && pill.url === next.url && pill.host === next.host) return;
  pill = next;
  listeners.forEach((l) => l());
}

export function getBrowserPill(): BrowserPill | null {
  return pill;
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

/** Пилюля свёрнутого браузера: для дока и для экрана браузера при развороте. */
export function useBrowserPill(): BrowserPill | null {
  return React.useSyncExternalStore(subscribe, getBrowserPill, getBrowserPill);
}
