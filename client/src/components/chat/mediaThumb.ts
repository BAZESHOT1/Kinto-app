/**
 * Обложка медиа из серверной миниатюры (Hub делает её для фото и видео при
 * обработке: `file.thumb = { id, mime }`). Отдельного кэша нет: миниатюра
 * качается и расшифровывается через общий mediaCache, поэтому один и тот же
 * thumb в пузыре, альбоме и просмотрщике берётся один раз.
 */
import React from 'react';
import type { ViewMessage } from '../../data/messaging';
import { getCachedMediaUri, loadMediaUri } from './mediaCache';

export interface MediaThumbInfo {
  id: string;
  mime: string;
  width?: number;
  height?: number;
}

/**
 * Миниатюра вложения: `file.thumb` (история и отправленные) или
 * `message.media.thumb` (свежее своё сообщение). null — сервер её не сделал.
 */
export function mediaThumbOf(item: ViewMessage): MediaThumbInfo | null {
  const file = item.file as (NonNullable<ViewMessage['file']> & { thumb?: MediaThumbInfo }) | undefined;
  const thumb = file?.thumb ?? item.media?.thumb;
  if (!thumb?.id) return null;
  return { ...thumb, mime: thumb.mime || 'image/jpeg' };
}

/**
 * Сообщение-двойник для загрузчика: миниатюра это отдельный объект на узлах,
 * но с тем же ключом файла. id/pending сохраняем, чтобы транспорт и кэш
 * работали как с обычным вложением.
 */
export function mediaThumbMessage(item: ViewMessage): ViewMessage | null {
  const thumb = mediaThumbOf(item);
  if (!thumb || !item.file?.key) return null;
  return {
    ...item,
    id: `${item.id}#thumb`,
    file: {
      ...item.file,
      id: thumb.id,
      mime: thumb.mime,
      size: 0,
      ...(thumb.width ? { width: thumb.width } : {}),
      ...(thumb.height ? { height: thumb.height } : {}),
    },
  };
}

/** Синхронный хит: обложка рисуется сразу, без спиннера. */
export function getCachedMediaThumbUri(item: ViewMessage): string | null {
  const message = mediaThumbMessage(item);
  return message ? getCachedMediaUri(message) : null;
}

/** Загрузка обложки через общий LRU (маленький JPEG, не полный ролик). */
export function loadMediaThumbUri(
  item: ViewMessage,
  opts: { onProgress?: (progress: number) => void } = {},
): Promise<string | null> {
  const message = mediaThumbMessage(item);
  return message ? loadMediaUri(message, opts) : Promise.resolve(null);
}

/**
 * Хук обложки: сбрасывается при смене файла, не качает без enabled
 * (экономия трафика/невидимый пузырь), ошибки тихо оставляют blurhash-заглушку.
 */
export function useMediaThumbUri(item: ViewMessage, enabled: boolean): string | null {
  const thumbId = mediaThumbOf(item)?.id ?? null;
  const [state, setState] = React.useState<{ id: string | null; uri: string | null }>(() => ({
    id: thumbId,
    uri: getCachedMediaThumbUri(item),
  }));
  React.useEffect(() => {
    if (!thumbId) {
      setState({ id: null, uri: null });
      return undefined;
    }
    const hit = getCachedMediaThumbUri(item);
    if (hit) {
      setState({ id: thumbId, uri: hit });
      return undefined;
    }
    if (!enabled) return undefined;
    let alive = true;
    void loadMediaThumbUri(item)
      .then((uri) => {
        if (alive && uri) setState({ id: thumbId, uri });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // item целиком не в зависимостях: обложка перезапрашивается только при смене файла/ключа.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbId, enabled, item.id, item.file?.key]);
  return state.id === thumbId ? state.uri : null;
}
