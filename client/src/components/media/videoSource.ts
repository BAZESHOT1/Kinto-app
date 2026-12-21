/**
 * Подготовка локального источника видео для просмотрщика (native).
 * Кэш общий с пузырём и альбомом (mediaCache: `video-*` в cacheDirectory):
 * повторное открытие того же ролика не качает его заново, а лимит и
 * вытеснение ведёт LRU-индекс.
 */
import type { ViewMessage } from '../../data/messaging';
import { loadVideoSource } from '../chat/mediaCache';

export function prepareVideoSource(
  message: ViewMessage,
  _file: NonNullable<ViewMessage['file']>,
  _itemId: string,
  onProgress: (p: number) => void,
): Promise<string | null> {
  return loadVideoSource(message, { onProgress });
}
