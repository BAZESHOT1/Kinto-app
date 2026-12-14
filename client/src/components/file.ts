export interface PickedFile {
  name: string;
  mime: string;
  bytes: Uint8Array;
  /** Длительность голосового сообщения в секундах. */
  duration?: number;
  /** Пики волны голосового (RMS по бакетам, 0..1, до ~80 значений) — едут в payload файла. */
  peaks?: number[];
  /** Поддержка нескольких вложений в одном сообщении (до 10). */
  id?: string;
  /** Файл из панели GIF: не сжимается и показывается как GIF. */
  gif?: boolean;
}
