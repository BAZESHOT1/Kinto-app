/**
 * Хелперы окна вложений: выбор файлов на web/native и подписи по MIME.
 * Все библиотеки берутся динамически и только из уже установленных зависимостей.
 */
import { fromB64 } from '../../../crypto/core';
import type { PickedFile } from '../../file';
import { MAX_ATTACH_FILES } from './attachTypes';
import { attachMimeGroup, normalizePickedMime, type AttachMimeGroup } from './mediaSupport';

export type MimeGroup = AttachMimeGroup;

/** Группа файла по MIME: от неё зависят иконка, плитка и подпись. */
export function mimeGroup(mime: string | undefined | null, name?: string): MimeGroup {
  return attachMimeGroup(mime, name);
}

/** Иконка Ionicons для группы файла (имя приводится к glyphMap на месте использования). */
export function mimeIcon(mime: string | undefined | null, name?: string): string {
  switch (mimeGroup(mime, name)) {
    case 'image':
      return 'image-outline';
    case 'video':
      return 'videocam-outline';
    case 'audio':
      return 'musical-notes-outline';
    default:
      return 'document-outline';
  }
}

/** Короткая подпись группы для строк списка. */
export function mimeLabel(mime: string | undefined | null, name?: string): string {
  switch (mimeGroup(mime, name)) {
    case 'image':
      return 'Изображение';
    case 'video':
      return 'Видео';
    case 'audio':
      return 'Аудио';
    default:
      return 'Документ';
  }
}

/** Размер файла в человеческом виде (Б/КБ/МБ). */
export function formatFileSize(bytes: number | undefined): string {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

/** Длительность видео/голосового: 0:07, 3:42, 1:02:03. */
export function formatDuration(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

/**
 * Файлы из web-инпута: читаем до 10 штук, значение инпута сбрасываем,
 * чтобы повторный выбор того же файла снова сработал.
 */
export async function readWebInput(
  input: HTMLInputElement | null,
  limit = MAX_ATTACH_FILES,
): Promise<PickedFile[]> {
  if (!input) return [];
  const list = Array.from(input.files ?? []).slice(0, limit);
  const out: PickedFile[] = [];
  for (const f of list) {
    out.push({
      name: f.name || 'file',
      // type у части форматов пустой/octet-stream: уточняем по расширению.
      mime: normalizePickedMime(f.name, f.type),
      bytes: new Uint8Array(await f.arrayBuffer()),
    });
  }
  input.value = '';
  return out;
}

/** Системный выбор файлов на native (любой формат или audio/* и т.п.). */
export async function pickNativeDocuments(
  accept?: string,
  limit = MAX_ATTACH_FILES,
): Promise<PickedFile[]> {
  const DocumentPicker = await import('expo-document-picker');
  const FS = await import('expo-file-system');
  const res = await DocumentPicker.getDocumentAsync({
    copyToCacheDirectory: true,
    type: accept ?? '*/*',
    multiple: true,
  } as never);
  if (res.canceled || !res.assets?.length) return [];
  const out: PickedFile[] = [];
  for (const asset of res.assets.slice(0, limit)) {
    const b64 = await FS.readAsStringAsync(asset.uri, { encoding: FS.EncodingType.Base64 });
    out.push({
      name: asset.name,
      mime: normalizePickedMime(asset.name, asset.mimeType),
      bytes: fromB64(b64),
    });
  }
  return out;
}

/** data-URI (canvas/камера) → байты + mime. */
export function bytesFromDataUrl(dataUrl: string): { mime: string; bytes: Uint8Array } {
  const comma = dataUrl.indexOf(',');
  const head = comma >= 0 ? dataUrl.slice(0, comma) : '';
  const body = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const mime = /data:([^;]+)/.exec(head)?.[1] ?? 'image/jpeg';
  return { mime, bytes: fromB64(body) };
}

/** Уникальный id для элемента очереди вложений. */
export function queueId(): string {
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}
