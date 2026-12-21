/**
 * Дисковые виды медиа-кэша: временные файлы стикеров и мини-приложений в
 * cacheDirectory. В отличие от индекса видео (он персистентный, syncKv), здесь
 * индекс пересобирается сканированием каталога: файлы создаёт не наш код
 * (Lottie-плеер, WebView мини-приложения), поэтому единственный надёжный
 * источник правды — сам каталог и mtime файла.
 *
 * Сканирование ограничено (плоский cacheDirectory, но тысячи файлов не
 * перебираем). Файлы вне известных префиксов не трогаются: сохранённые
 * пользователем документы и черновики под шаблон не попадают.
 */
import { Platform } from 'react-native';
import { registerMediaStore, type MediaCacheStore, type MediaKind } from '../components/chat/mediaBudget';

interface DiskFile {
  name: string;
  bytes: number;
  /** mtime в мс (unix) — порядок вытеснения. */
  lastUsed: number;
}

export interface DiskMediaStore extends MediaCacheStore {
  /** Пересобрать индекс по каталогу (перед статистикой/вытеснением). */
  refresh(): Promise<void>;
  /** Удалить все файлы вида с диска. */
  clearAsync(): Promise<void>;
}

/** Потолок сканирования на вид: больше файлов один экран всё равно не покажет. */
const DISK_SCAN_CAP = 800;

function createDiskStore(opts: { id: string; kind: MediaKind; prefixes: readonly string[] }): DiskMediaStore {
  const files = new Map<string, DiskFile>();
  const matches = (name: string) => opts.prefixes.some((p) => name.startsWith(p));

  async function fs(): Promise<any | null> {
    if (Platform.OS === 'web') return null;
    try {
      return await import('expo-file-system');
    } catch {
      return null;
    }
  }

  const store: DiskMediaStore = {
    id: opts.id,
    kind: opts.kind,
    bytes: () => {
      let sum = 0;
      files.forEach((f) => {
        sum += f.bytes;
      });
      return sum;
    },
    count: () => files.size,
    oldest: () => {
      let best: { key: string; lastUsed: number } | null = null;
      files.forEach((f, name) => {
        if (!best || f.lastUsed < best.lastUsed) best = { key: name, lastUsed: f.lastUsed };
      });
      return best;
    },
    evictOldest: () => {
      let oldestName: string | null = null;
      let oldestAt = Infinity;
      files.forEach((f, name) => {
        if (f.lastUsed < oldestAt) {
          oldestAt = f.lastUsed;
          oldestName = name;
        }
      });
      if (!oldestName) return 0;
      const entry = files.get(oldestName);
      files.delete(oldestName);
      void fs()
        .then((FS) => (FS?.cacheDirectory ? FS.deleteAsync(FS.cacheDirectory + oldestName, { idempotent: true }) : undefined))
        .catch(() => undefined);
      return entry?.bytes ?? 0;
    },
    clear: () => {
      const names = [...files.keys()];
      files.clear();
      void fs()
        .then(async (FS) => {
          const dir: string | undefined = FS?.cacheDirectory;
          if (!dir) return;
          for (const name of names) await FS.deleteAsync(dir + name, { idempotent: true }).catch(() => undefined);
        })
        .catch(() => undefined);
    },
    async clearAsync() {
      const FS = await fs();
      const dir: string | undefined = FS?.cacheDirectory;
      const names = [...files.keys()];
      files.clear();
      if (!dir) return;
      for (const name of names) await FS.deleteAsync(dir + name, { idempotent: true }).catch(() => undefined);
    },
    async refresh() {
      const FS = await fs();
      const dir: string | undefined = FS?.cacheDirectory;
      if (!FS || !dir) {
        files.clear();
        return;
      }
      let names: string[] = [];
      try {
        names = (await FS.readDirectoryAsync(dir)).filter(matches).slice(0, DISK_SCAN_CAP);
      } catch {
        return;
      }
      const seen = new Set(names);
      for (const name of [...files.keys()]) if (!seen.has(name)) files.delete(name);
      for (const name of names) {
        try {
          const info = await FS.getInfoAsync(dir + name);
          if (!info?.exists || info.isDirectory) {
            files.delete(name);
            continue;
          }
          files.set(name, {
            name,
            bytes: Math.max(0, Number(info.size ?? 0)),
            lastUsed: Math.max(0, Number(info.modificationTime ?? 0) * 1000),
          });
        } catch {
          /* файл занят/удалён — пропускаем */
        }
      }
    },
  };
  registerMediaStore(store);
  return store;
}

/** Временные файлы анимаций стикеров (StickerView: stk-<id>.lottie, редактор: sg-sticker-src-*). */
export const stickerDiskStore = createDiskStore({
  id: 'sticker-disk',
  kind: 'sticker',
  prefixes: ['stk-', 'sg-sticker-src-'],
});

/** Файлы мини-приложений: подготовка картинок (mini-src-) и скачанные ресурсы (mini-dl-). */
export const miniAppDiskStore = createDiskStore({
  id: 'miniapp-disk',
  kind: 'miniapp',
  prefixes: ['mini-src-', 'mini-dl-'],
});

/** Пересобрать индексы всех дисковых видов (экран «Хранилище», старт приложения). */
export async function refreshMediaDiskStores(): Promise<void> {
  await Promise.all([stickerDiskStore.refresh(), miniAppDiskStore.refresh()]);
}
