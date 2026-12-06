/** Просмотр стикера / GIF / эмодзи по центру экрана: шина между пузырями сообщений и окном просмотра. */
import React from 'react';
import type { StickerInfo } from '../data/api';

export type PreviewItem =
  | { kind: 'sticker'; sticker: StickerInfo }
  | { kind: 'emoji'; emoji: string; sender?: string }
  | { kind: 'gif'; uri: string; mime: string; sender?: string; objectId?: string; key?: string };

let current: PreviewItem | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openPreview(item: PreviewItem): void {
  current = item;
  emit();
}
export function closePreview(): void {
  current = null;
  emit();
}
export function usePreview(): PreviewItem | null {
  return React.useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => null,
  );
}
