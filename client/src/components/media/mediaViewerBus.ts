/**
 * Шина «открыть медиа-просмотрщик чата»: пузыри и альбомы (MediaMessage/MediaAlbum)
 * не знают весь список сообщений, а экран чата знает. Хост на экране чата
 * регистрирует разрешение и открытие по id; если хоста нет (инфо-экран,
 * SharedMedia, галерея вложений), вызывающий откатывается на локальный просмотр.
 */

/** Кадр миниатюры в координатах окна: из него просмотрщик раскрывается и в него возвращается. */
export interface MediaViewerRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MediaViewerOpen {
  id: string;
  /** Уже расшифрованный URI, если он есть у вызывающего: просмотр откроется без ожидания. */
  uri?: string;
  /** Кадр пузыря-источника на момент открытия (measureInWindow); без него закрытие просто гаснет. */
  rect?: MediaViewerRect;
}

interface MediaViewerHost {
  canOpen: (id: string) => boolean;
  open: (req: MediaViewerOpen) => void;
}

let host: MediaViewerHost | null = null;

/** Экран чата регистрирует хост на время жизни; null — снять. */
export function registerMediaViewerHost(next: MediaViewerHost | null): void {
  host = next;
}

/** Истина, если хост принял запрос: просмотр откроется поверх чата. */
export function openMediaViewer(req: MediaViewerOpen): boolean {
  if (!host || !req.id || !host.canOpen(req.id)) return false;
  host.open(req);
  return true;
}

/** id элемента просмотра: для сообщения из нескольких файлов `messageId#fileIndex`. */
export function mediaViewerItemId(messageId: string, fileIndex?: number): string {
  return fileIndex == null || fileIndex < 0 ? messageId : `${messageId}#${fileIndex}`;
}
