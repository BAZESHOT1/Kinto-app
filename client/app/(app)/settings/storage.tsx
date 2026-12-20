/**
 * «Хранилище»: размеры кэшей и локальных данных на этом устройстве + очистка.
 *
 * Источники размеров (все — только чтение, ошибки → «не удалось подсчитать» на строке):
 *  - Медиа: in-memory LRU mediaCache (исходные байты; data-URI в памяти длиннее) + настраиваемый лимит 32/128/512 МБ.
 *    Плюс срок хранения временных файлов на диске (7/30/90 дней / всегда) и их очистка по возрасту.
 *  - Голосовые: in-memory байтовый кэш voicePlayback (+ его native temp-файлы по записям).
 *  - Аватарки: постоянный кэш `sg:avatar:<objectId>` — web: localStorage, native: AsyncStorage.
 *  - Стикеры: in-memory расшифрованные байты + native временные dotLottie-файлы (stk-*) в cacheDirectory.
 *  - Данные приложения: syncKv (ключи перечисляются на обеих платформах) + служебная kv-таблица db.ts.
 *  - Черновики и очередь: persisted bytes (db.ts: файлы/IndexedDB) + записи outbox (только показ, без очистки).
 *
 * Очистка — только для кэшей (медиа/голос/аватарки/стикеры): сообщения и данные аккаунта не трогаем.
 */
import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../../src/theme/useTheme';
import { SkeletonBlock } from '../../../src/components/skeletons/Skeleton';
import { LottieLoader } from '../../../src/components/lottie/LottieLoader';
import {
  GlassCard,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from '../../../src/components/settings/SettingsUI';
import { HeaderIconButton, SettingsDivider, formatBytes } from '../../../src/components/settings/SettingsWidgets';
import { ConfirmDialog } from '../../../src/components/chat/ConfirmDialog';
import { ErrorBoundary } from '../../../src/components/ErrorBoundary';
import {
  MEDIA_CACHE_MB_OPTIONS,
  MEDIA_KEEP_DAYS_OPTIONS,
  cleanupMediaCacheByAge,
  clearMediaCache,
  getMediaCacheKeepDays,
  getMediaCacheMaxMb,
  getMediaCacheStats,
  setMediaCacheKeepDays,
  setMediaCacheMaxMb,
  type MediaCacheMb,
  type MediaKeepDays,
} from '../../../src/components/chat/mediaCache';
import { clearVoiceCache, getVoiceCacheStats } from '../../../src/components/chat/voicePlayback';
import { clearStickerCache, getStickerCacheStats } from '../../../src/data/stickers';
import { clearAllCachedAvatars, getAvatarCacheStats } from '../../../src/data/cache';
import { invalidateAvatar } from '../../../src/components/Avatar';
import { getDbKvStats, getDraftsAndOutboxStats } from '../../../src/data/db';
import { syncKv } from '../../../src/storage/kv';
import { useStore } from '../../../src/state/useStore';

/* ------------------------------------------------------------- helpers --- */

function plural(n: number, forms: [string, string, string]): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

interface CatState {
  loading: boolean;
  error: boolean;
  bytes: number | null;
  detail?: string;
}

const LOADING: CatState = { loading: true, error: false, bytes: null };
const FAILED: CatState = { loading: false, error: true, bytes: null };

/** Префиксы временных файлов стикеров в native cacheDirectory (StickerView: stk-<id>.lottie; редактор: sg-sticker-src-*). */
const STICKER_FILE_PREFIXES = ['stk-', 'sg-sticker-src-'];
/** Потолок сканирования каталога: cache-каталоги плоские, но тысячи файлов не перебираем. */
const CACHE_SCAN_CAP = 500;

interface DiskScan {
  bytes: number;
  count: number;
  truncated: boolean;
}

function stickerFileNames(names: string[]): string[] {
  return names.filter((n) => STICKER_FILE_PREFIXES.some((p) => n.startsWith(p)));
}

/** Ограниченный (только верхний уровень cacheDirectory, ≤500 файлов) подсчёт размера файлов стикеров. Web: пусто. */
async function scanStickerDiskFiles(): Promise<DiskScan> {
  if (Platform.OS === 'web') return { bytes: 0, count: 0, truncated: false };
  const FS: any = await import('expo-file-system');
  const dir: string | null = FS.cacheDirectory ?? null;
  if (!dir) return { bytes: 0, count: 0, truncated: false };
  const matched = stickerFileNames(await FS.readDirectoryAsync(dir));
  const names = matched.slice(0, CACHE_SCAN_CAP);
  let bytes = 0;
  let count = 0;
  for (const name of names) {
    try {
      const info = await FS.getInfoAsync(dir + name);
      if (info?.exists && !info.isDirectory) {
        bytes += info.size ?? 0;
        count += 1;
      }
    } catch {
      /* пропускаем недоступный файл */
    }
  }
  return { bytes, count, truncated: matched.length > CACHE_SCAN_CAP };
}

async function deleteStickerDiskFiles(): Promise<void> {
  if (Platform.OS === 'web') return;
  const FS: any = await import('expo-file-system');
  const dir: string | null = FS.cacheDirectory ?? null;
  if (!dir) return;
  const matched = stickerFileNames(await FS.readDirectoryAsync(dir)).slice(0, CACHE_SCAN_CAP);
  for (const name of matched) {
    try {
      await FS.deleteAsync(dir + name, { idempotent: true });
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ типы --- */

type ClearKind = 'media' | 'voice' | 'avatars' | 'stickers';

const CLEAR_COPY: Record<ClearKind, { title: string; message: string }> = {
  media: {
    title: 'Очистить кэш медиа?',
    message:
      'Будут выгружены все картинки из кэша. Сами сообщения не удалятся — картинки скачаются заново при следующем открытии.',
  },
  voice: {
    title: 'Очистить кэш голосовых?',
    message:
      'Будут удалены расшифрованные копии голосовых. Сейчас играющее голосовое не остановится; остальные подгрузятся заново при прослушивании.',
  },
  avatars: {
    title: 'Очистить кэш аватарок?',
    message:
      'Будут удалены сохранённые копии фотографий профиля. Они скачаются заново при следующем показе (нужна сеть), до этого видны инициалы.',
  },
  stickers: {
    title: 'Очистить кэш стикеров?',
    message:
      'Будет очищен кэш стикеров в памяти и временные файлы анимаций на устройстве. Стикеры скачаются заново при следующем показе.',
  },
};

/* ----------------------------------------------------------------- экран --- */

function StorageContent({ onRegisterReload }: { onRegisterReload: (fn: () => void) => void }) {
  const theme = useTheme();

  const [media, setMedia] = React.useState<CatState>(LOADING);
  const [voice, setVoice] = React.useState<CatState>(LOADING);
  const [avatars, setAvatars] = React.useState<CatState>(LOADING);
  const [stickers, setStickers] = React.useState<CatState>(LOADING);
  const [appData, setAppData] = React.useState<CatState>(LOADING);
  const [drafts, setDrafts] = React.useState<CatState>(LOADING);

  const [mediaMb, setMediaMb] = React.useState<MediaCacheMb>(() => getMediaCacheMaxMb());
  const [keepDays, setKeepDays] = React.useState<MediaKeepDays>(() => getMediaCacheKeepDays());
  const [cleanupBusy, setCleanupBusy] = React.useState(false);
  const [cleanupInfo, setCleanupInfo] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<ClearKind | null>(null);
  const [confirmBusy, setConfirmBusy] = React.useState(false);

  /* -------------------------------------------------------------- загрузчики -- */

  const loadMedia = React.useCallback(() => {
    try {
      const s = getMediaCacheStats();
      setMediaMb(s.maxMb);
      setMedia({
        loading: false,
        error: false,
        bytes: s.bytes,
        detail: `${s.count} ${plural(s.count, ['картинка', 'картинки', 'картинок'])} · лимит ${s.maxMb} МБ`,
      });
    } catch {
      setMedia(FAILED);
    }
  }, []);

  const loadVoice = React.useCallback(() => {
    try {
      const s = getVoiceCacheStats();
      setVoice({
        loading: false,
        error: false,
        bytes: s.bytes,
        detail: `${s.count} ${plural(s.count, ['голосовое', 'голосовых', 'голосовых'])} в кэше`,
      });
    } catch {
      setVoice(FAILED);
    }
  }, []);

  const loadAvatars = React.useCallback(async () => {
    try {
      const s = await getAvatarCacheStats();
      setAvatars({
        loading: false,
        error: false,
        bytes: s.bytes,
        detail: `${s.count} фото${s.source === 'memory' ? ' (оценка в памяти)' : ''}`,
      });
    } catch {
      setAvatars(FAILED);
    }
  }, []);

  const loadStickers = React.useCallback(async () => {
    try {
      const mem = getStickerCacheStats();
      let disk: DiskScan = { bytes: 0, count: 0, truncated: false };
      let diskFailed = false;
      try {
        disk = await scanStickerDiskFiles();
      } catch {
        diskFailed = true;
      }
      const parts: string[] = [`в памяти ${mem.count} ${plural(mem.count, ['стикер', 'стикера', 'стикеров'])}`];
      if (Platform.OS !== 'web') {
        parts.push(
          diskFailed
            ? 'на диске не удалось подсчитать'
            : `на диске ${disk.count} ${plural(disk.count, ['файл', 'файла', 'файлов'])}${disk.truncated ? ' (первые 500)' : ''}`,
        );
      }
      setStickers({ loading: false, error: false, bytes: mem.bytes + disk.bytes, detail: parts.join(' · ') });
    } catch {
      setStickers(FAILED);
    }
  }, []);

  const loadAppData = React.useCallback(async () => {
    try {
      // syncKv перечисляется на обеих платформах (web — Map, native — MMKV getAllKeys).
      const keys = syncKv.keys();
      let bytes = 0;
      for (const key of keys) bytes += key.length + (syncKv.getString(key)?.length ?? 0);
      const dbKv = await getDbKvStats();
      bytes += dbKv.bytes;
      setAppData({
        loading: false,
        error: false,
        bytes,
        detail: `${keys.length + dbKv.keys} ${plural(keys.length + dbKv.keys, ['ключ настроек', 'ключа настроек', 'ключей настроек'])}`,
      });
    } catch {
      setAppData(FAILED);
    }
  }, []);

  const loadDrafts = React.useCallback(async () => {
    try {
      const s = await getDraftsAndOutboxStats();
      setDrafts({
        loading: false,
        error: false,
        bytes: s.persistedBytes + s.outboxBytes,
        detail:
          `${s.persistedGroups} ${plural(s.persistedGroups, ['черновик с вложениями', 'черновика с вложениями', 'черновиков с вложениями'])}` +
          ` · ${s.outboxCount} ${plural(s.outboxCount, ['сообщение', 'сообщения', 'сообщений'])} в очереди отправки`,
      });
    } catch {
      setDrafts(FAILED);
    }
  }, []);

  const loadAll = React.useCallback(() => {
    loadMedia();
    loadVoice();
    void loadAvatars();
    void loadStickers();
    void loadAppData();
    void loadDrafts();
  }, [loadAppData, loadAvatars, loadDrafts, loadMedia, loadStickers, loadVoice]);

  React.useEffect(() => {
    onRegisterReload(loadAll);
    loadAll();
  }, [loadAll, onRegisterReload]);

  /* -------------------------------------------------------------- очистка ---- */

  async function doClear(kind: ClearKind) {
    setConfirmBusy(true);
    try {
      if (kind === 'media') {
        clearMediaCache();
        loadMedia();
      } else if (kind === 'voice') {
        clearVoiceCache();
        loadVoice();
      } else if (kind === 'avatars') {
        await clearAllCachedAvatars();
        invalidateAvatar();
        await loadAvatars();
      } else {
        clearStickerCache();
        await deleteStickerDiskFiles();
        await loadStickers();
      }
      useStore.getState().pushToast({ kind: 'success', message: 'Кэш очищен' });
    } catch {
      useStore.getState().pushToast({ kind: 'error', message: 'Не удалось очистить кэш' });
    } finally {
      setConfirmBusy(false);
      setConfirm(null);
    }
  }

  function changeMediaMb(mb: MediaCacheMb) {
    if (mb === mediaMb) return;
    const applied = setMediaCacheMaxMb(mb);
    setMediaMb(applied);
    loadMedia();
    useStore.getState().pushToast({ kind: 'success', message: `Лимит кэша медиа: ${applied} МБ` });
  }

  /** Прогон возрастной очистки: удаляет только пересоздаваемые файлы кэша. */
  async function runAgeCleanup(days: MediaKeepDays) {
    if (days <= 0 || cleanupBusy) {
      if (days <= 0) setCleanupInfo(null);
      return;
    }
    setCleanupBusy(true);
    try {
      const res = await cleanupMediaCacheByAge({ maxAgeDays: days });
      setCleanupInfo(
        res.removed
          ? `Освобождено ${formatBytes(res.bytes)} · удалено ${res.removed} ${plural(res.removed, ['файл', 'файла', 'файлов'])}`
          : 'Старых файлов не найдено',
      );
      if (res.removed) {
        useStore.getState().pushToast({ kind: 'success', message: `Освобождено ${formatBytes(res.bytes)}` });
        // Голосовые и стикеры держали временные файлы на диске — обновляем их размеры.
        loadVoice();
        void loadStickers();
      }
    } catch {
      useStore.getState().pushToast({ kind: 'error', message: 'Не удалось очистить старые файлы' });
    } finally {
      setCleanupBusy(false);
    }
  }

  function changeKeepDays(days: MediaKeepDays) {
    if (days === keepDays) return;
    const applied = setMediaCacheKeepDays(days);
    setKeepDays(applied);
    setCleanupInfo(null);
    if (applied > 0) {
      useStore.getState().pushToast({ kind: 'info', message: `Хранить медиа: ${applied} дн.` });
      void runAgeCleanup(applied);
    } else {
      useStore.getState().pushToast({ kind: 'info', message: 'Медиа хранится всегда' });
    }
  }

  /* ------------------------------------------------------------- производное -- */

  const categories: CatState[] = [media, voice, avatars, stickers, appData, drafts];
  const anyLoading = categories.some((c) => c.loading);
  const anyError = categories.some((c) => c.error);
  const totalBytes = categories.reduce((sum, c) => sum + (!c.error && c.bytes != null ? c.bytes : 0), 0);

  function subtitleOf(state: CatState): string {
    if (state.loading) return 'Подсчёт…';
    if (state.error) return 'Не удалось подсчитать';
    return `${formatBytes(state.bytes ?? 0)}${state.detail ? `\n${state.detail}` : ''}`;
  }

  function clearButton(kind: ClearKind, label: string, state: CatState): React.ReactNode {
    if (state.loading) return <SkeletonBlock width={56} height={14} radius={7} />;
    if (state.error || !state.bytes) return undefined;
    return (
      <Pressable
        onPress={() => setConfirm(kind)}
        accessibilityRole="button"
        accessibilityLabel={`Очистить: ${label}`}
        hitSlop={6}
        style={({ pressed }) => [
          styles.clearBtn,
          { borderColor: theme.danger, backgroundColor: pressed ? theme.dangerSoft : 'transparent' },
        ]}
      >
        <Ionicons name="trash-outline" size={14} color={theme.danger} />
        <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>Очистить</Text>
      </Pressable>
    );
  }

  const copy = confirm ? CLEAR_COPY[confirm] : null;

  return (
    <>
      {/* ---------------------------------------------------------- итого ---- */}
      <GlassCard style={{ marginBottom: 18 }}>
        <View style={{ padding: 14, gap: 4 }}>
          <Text style={{ color: theme.textSecondary, fontSize: 11, fontWeight: '700', letterSpacing: 0.6 }}>
            ВСЕГО НА УСТРОЙСТВЕ (ОЦЕНКА)
          </Text>
          <Text style={{ color: theme.textPrimary, fontSize: 28, fontWeight: '800', fontVariant: ['tabular-nums'] as never }}>
            {anyLoading ? '…' : `${anyError ? '≈ ' : ''}${formatBytes(totalBytes)}`}
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
            Сумма кэшей и локальных данных ниже. Файлы самой программы и системные данные сюда не входят
            {anyError ? '; часть категорий не удалось подсчитать' : ''}.
          </Text>
        </View>
      </GlassCard>

      {/* ------------------------------------------------------- категории ---- */}
      <SettingsSection title="Категории" delay={0}>
        <GlassCard>
          <SettingsRow
            icon="image-outline"
            title="Медиа"
            subtitle={subtitleOf(media)}
            right={clearButton('media', 'Медиа', media)}
          />
          <SettingsDivider />
          <SettingsRow
            icon="mic-outline"
            title="Голосовые"
            subtitle={subtitleOf(voice)}
            right={clearButton('voice', 'Голосовые', voice)}
          />
          <SettingsDivider />
          <SettingsRow
            icon="person-circle-outline"
            title="Аватарки"
            subtitle={subtitleOf(avatars)}
            right={clearButton('avatars', 'Аватарки', avatars)}
          />
          <SettingsDivider />
          <SettingsRow
            icon="happy-outline"
            title="Стикеры"
            subtitle={subtitleOf(stickers)}
            right={clearButton('stickers', 'Стикеры', stickers)}
          />
          <SettingsDivider />
          <SettingsRow icon="server-outline" title="Данные приложения" subtitle={subtitleOf(appData)} />
          <SettingsDivider />
          <SettingsRow icon="send-outline" title="Черновики и очередь отправки" subtitle={subtitleOf(drafts)} />
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Очистка доступна только кэшам: сообщения, черновики и очередь отправки не удаляются. «Данные приложения» —
          настройки и служебные записи (настройки устройства + локальная KV-таблица); на веб это оценка по
          localStorage, на native — по MMKV и SQLite.
        </Text>
      </SettingsSection>

      {/* ------------------------------------------------- лимит медиа-кэша ---- */}
      <SettingsSection title="Лимит кэша медиа" delay={30}>
        <GlassCard>
          <View style={{ paddingHorizontal: 10, paddingVertical: 10, gap: 10 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
              Максимум картинок сообщений в памяти устройства. При уменьшении лимита старые картинки выгружаются
              сразу; уже открытые на экране не пострадают.
            </Text>
            <View style={styles.segmentedRow} accessibilityRole="radiogroup" accessibilityLabel="Лимит кэша медиа">
              {MEDIA_CACHE_MB_OPTIONS.map((mb) => {
                const selected = mb === mediaMb;
                return (
                  <Pressable
                    key={mb}
                    onPress={() => changeMediaMb(mb)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`${mb} мегабайт`}
                    style={({ pressed }) => [
                      styles.segment,
                      {
                        borderColor: selected ? theme.accent : theme.line,
                        backgroundColor: selected ? theme.accentSoft : 'transparent',
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Text style={{ color: selected ? theme.accent : theme.textSecondary, fontSize: 13.5, fontWeight: '700' }}>
                      {mb} МБ
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Размер медиа выше считается по исходным байтам файлов; data-URI в памяти занимают примерно на треть больше.
        </Text>
      </SettingsSection>

      {/* ------------------------------------------- возраст файлового кэша ---- */}
      <SettingsSection title="Хранение медиа" delay={45}>
        <GlassCard>
          <View style={{ paddingHorizontal: 10, paddingVertical: 10, gap: 10 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
              Сколько дней хранить временные файлы медиа на устройстве (копии голосовых, анимации стикеров,
              просмотренные видео). Старше срока удаляются при запуске приложения и сразу при смене настройки.
              Черновики и сохранённые вами файлы не удаляются.
            </Text>
            <View style={styles.segmentedRow} accessibilityRole="radiogroup" accessibilityLabel="Хранить медиа">
              {MEDIA_KEEP_DAYS_OPTIONS.map((days) => {
                const selected = days === keepDays;
                return (
                  <Pressable
                    key={days}
                    onPress={() => changeKeepDays(days)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={days === 0 ? 'Хранить всегда' : `${days} дней`}
                    style={({ pressed }) => [
                      styles.segment,
                      {
                        borderColor: selected ? theme.accent : theme.line,
                        backgroundColor: selected ? theme.accentSoft : 'transparent',
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Text style={{ color: selected ? theme.accent : theme.textSecondary, fontSize: 13.5, fontWeight: '700' }}>
                      {days === 0 ? 'Всегда' : `${days} дн.`}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {keepDays > 0 ? (
              <Pressable
                onPress={() => void runAgeCleanup(keepDays)}
                disabled={cleanupBusy}
                accessibilityRole="button"
                accessibilityLabel="Очистить старые файлы медиа"
                style={({ pressed }) => [
                  styles.cleanupBtn,
                  {
                    borderColor: theme.line,
                    backgroundColor: pressed ? theme.surfacePressed : 'transparent',
                    opacity: cleanupBusy ? 0.6 : 1,
                  },
                ]}
              >
                {cleanupBusy ? (
                  <LottieLoader size={20} />
                ) : (
                  <Ionicons name="trash-outline" size={15} color={theme.accent} />
                )}
                <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>
                  {cleanupBusy ? 'Сканирую…' : 'Очистить старые файлы'}
                </Text>
              </Pressable>
            ) : null}
            {cleanupInfo ? (
              <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>{cleanupInfo}</Text>
            ) : null}
          </View>
        </GlassCard>
      </SettingsSection>

      {/* ------------------------------------------------ подтверждение очистки -- */}
      {copy ? (
        <ConfirmDialog
          visible={confirm !== null}
          title={copy.title}
          message={copy.message}
          confirmLabel="Очистить"
          busy={confirmBusy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            if (confirm) void doClear(confirm);
          }}
        />
      ) : null}
    </>
  );
}

export default function StorageScreen() {
  const reloadRef = React.useRef<(() => void) | null>(null);
  const registerReload = React.useCallback((fn: () => void) => {
    reloadRef.current = fn;
  }, []);
  return (
    <SettingsPage
      title="Хранилище"
      subtitle="Размеры кэша и локальных данных на этом устройстве"
      right={
        <HeaderIconButton
          icon="refresh-outline"
          label="Обновить размеры"
          onPress={() => reloadRef.current?.()}
        />
      }
    >
      <ErrorBoundary>
        <StorageContent onRegisterReload={registerReload} />
      </ErrorBoundary>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  clearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  segmentedRow: { flexDirection: 'row', gap: 8 },
  segment: {
    flex: 1,
    minHeight: 40,
    borderWidth: 1,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cleanupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 38,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
  },
});
