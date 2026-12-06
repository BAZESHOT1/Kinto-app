/** Связь боковой панели эмодзи/стикеров (ПК) с полем ввода открытого диалога. */
import type { GifInfo, StickerInfo } from '../data/api';

export interface ComposerHandlers {
  emoji: (e: string) => void;
  sticker: (s: StickerInfo) => void;
  gif: (g: GifInfo, bytes: Uint8Array) => void;
}

let current: ComposerHandlers | null = null;

export function setComposerHandlers(h: ComposerHandlers | null): void {
  current = h;
}

export function getComposerHandlers(): ComposerHandlers | null {
  return current;
}
