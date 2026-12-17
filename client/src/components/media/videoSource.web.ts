/**
 * Подготовка источника видео для просмотрщика (web): расшифрованные байты →
 * blob URL для <video>. URL живёт до закрытия просмотрщика (revoke в MediaViewer).
 */
import { openMessageFile, type ViewMessage } from '../../data/messaging';

export async function prepareVideoSource(
  message: ViewMessage,
  _file: NonNullable<ViewMessage['file']>,
  _itemId: string,
  onProgress: (p: number) => void,
): Promise<string | null> {
  const opened = await openMessageFile(message, { onProgress });
  if (!opened) return null;
  const blob = new Blob([opened.bytes as unknown as BlobPart], { type: opened.mime || 'video/mp4' });
  return URL.createObjectURL(blob);
}
