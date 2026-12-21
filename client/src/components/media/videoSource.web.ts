/**
 * Подготовка источника видео для просмотрщика (web): расшифрованные байты →
 * blob URL для <video>. Байты лежат в Cache Storage (mediaCache), поэтому
 * повторное открытие не скачивает файл заново; URL живёт до закрытия
 * просмотрщика (revoke в MediaViewer).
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
