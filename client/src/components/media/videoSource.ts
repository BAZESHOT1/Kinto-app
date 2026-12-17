/**
 * Подготовка локального источника видео для просмотрщика (native).
 * Расшифрованные байты пишем в кэш-файл: expo-av Video играет с file:// URI,
 * а повторное открытие того же видео не качает его заново.
 */
import { openMessageFile, type ViewMessage } from '../../data/messaging';

export async function prepareVideoSource(
  message: ViewMessage,
  file: NonNullable<ViewMessage['file']>,
  itemId: string,
  onProgress: (p: number) => void,
): Promise<string | null> {
  const opened = await openMessageFile(message, { onProgress });
  if (!opened) return null;

  // Новый файловый API умеет писать Uint8Array без base64-раздувания.
  // require + локальный тип: пакет отдаёт next.ts исходником, и прямой
  // import втянул бы его в проверку типов (ошибки внутри SDK).
  interface NextFile {
    uri: string;
    exists: boolean;
    size: number | null;
    write: (content: Uint8Array) => void;
  }
  interface NextFs {
    File: new (dir: unknown, name: string) => NextFile;
    Paths: { cache: unknown };
  }
  const rawName = file.name ?? 'video.mp4';
  const ext = rawName.includes('.') ? rawName.slice(rawName.lastIndexOf('.')) : '.mp4';
  const key = `${file.id ?? itemId}-${file.size ?? opened.bytes.length}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
  try {
    const { File, Paths } = require('expo-file-system/next') as NextFs;
    const next = new File(Paths.cache, `viewer-${key}${ext}`);
    if (!next.exists || next.size !== opened.bytes.length) next.write(opened.bytes);
    return next.uri;
  } catch {
    // Старый файловый API: base64-запись (как saveToDevice/voicePlayback).
    const FS = await import('expo-file-system');
    const dir = FS.cacheDirectory ?? '';
    if (!dir) return null;
    const path = `${dir}viewer-${key}${ext}`;
    const info = await FS.getInfoAsync(path).catch(() => null);
    if (!info?.exists || info.size !== opened.bytes.length) {
      const { toB64 } = await import('../../crypto/core');
      await FS.writeAsStringAsync(path, toB64(opened.bytes), { encoding: FS.EncodingType?.Base64 ?? 'base64' });
    }
    return path;
  }
}
