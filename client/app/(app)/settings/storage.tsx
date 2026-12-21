/**
 * «Хранилище»: размеры кэшей и локальных данных на этом устройстве + очистка.
 *
 * Медиа теперь один бюджет на все виды (mediaBudget):
 *  - Фото — LRU расшифрованных картинок в памяти;
 *  - Видео — индекс файлов (native: cacheDirectory, web: Cache Storage), он же
 *    переживает перезапуск (syncKv);
 *  - Голосовые — байтовый LRU voicePlayback;
 *  - Стикеры и GIF — расшифрованные байты/JSON в памяти + временные файлы анимаций;
 *  - Мини-приложения — временные файлы (подготовка картинок, скачанные ресурсы).
 *
 * Лимит один: 2/5/15/25 ГБ или «без лимита» (0), по умолчанию 15 ГБ на native.
 * На web действует та же настройка, но не выше ~80% квоты Cache Storage.
 * Уменьшение лимита сразу вытесняет старейшие записи всех видов.
 *
 * Срок хранения временных файлов (7/30/90 дней / всегда) чистит дисковые копии
 * всех видов при запуске и вручную.
 *
 * Источники размеров (только чтение, ошибки → «не удалось подсчитать» на строке):
 *  - Аватарки: постоянный кэш `sg:avatar:<objectId>` — web: localStorage, native: AsyncStorage.
 *  - Данные приложения: syncKv + служебная kv-таблица db.ts.
 *  - Черновики и очередь: persisted bytes (db.ts) + записи outbox.
 *
 * Очистка — только для кэшей: сообщения и данные аккаунта не трогаем.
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
  MEDIA_CACHE_LIMIT_OPTIONS_MB,
  applyMediaCacheBudget,
  cleanupMediaCacheByAge,
  effectiveMediaBudgetBytes,
  getMediaCacheKeepDays,
  getMediaCacheMaxMb,
  setMediaCacheKeepDays,
  setMediaCacheMaxMb,
  type MediaCacheLimitMb,
  type MediaKeepDays,
} from '../../../src/components/chat/mediaCache';
import { clearAllMediaStores, getMediaKindUsage, getMediaTotalBytes, type MediaKindUsage } from '../../../src/components/chat/mediaBudget';
import { refreshMediaDiskStores } from '../../../src/data/mediaDisk';
// Побочные импорты: эти модули регистрируют свои виды кэша в общем бюджете.
import '../../../src/components/chat/voicePlayback';
import '../../../src/data/stickers';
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

/** Подпись пресета лимита: 2048 → «2 ГБ», 0 → «Без лимита». */
function limitLabel(mb: number): string {
  if (!mb) return 'Без лимита';
  if (mb >= 1024) return `${Math.round(mb / 1024)} ГБ`;
  return `${mb} МБ`;
}

interface CatState {
  loading: boolean;
  error: boolean;
  bytes: number | null;
  detail?: string;
}

const LOADING: CatState = { loading: true, error: false, bytes: null };
const FAILED: CatState = { loading: false, error: true, bytes: null };

/* ------------------------------------------------------------------ типы --- */

type ClearKind = 'media' | 'avatars';

const CLEAR_COPY: Record<ClearKind, { title: string; message: string }> = {
  media: {
    title: 'Очистить весь кэш медиа?',
    message:
      'Будут выгружены фото, видео, голосовые, стикеры/GIF и ресурсы мини-приложений из кэша. Сами сообщения не удалятся — медиа скачается заново при следующем открытии.',
  },
  avatars: {
    title: 'Очистить кэш аватарок?',
    message:
      'Будут удалены сохранённые копии фотографий профиля. Они скачаются заново при следующем показе (нужна сеть), до этого видны инициалы.',
  },
};

/* ----------------------------------------------------------------- экран --- */

function StorageContent({ onRegisterReload }: { onRegisterReload: (fn: () => void) => void }) {
  const theme = useTheme();

  const [media, setMedia] = React.useState<CatState>(LOADING);
  const [mediaUsage, setMediaUsage] = React.useState<MediaKindUsage[]>(() => getMediaKindUsage());
  const [avatars, setAvatars] = React.useState<CatState>(LOADING);
  const [appData, setAppData] = React.useState<CatState>(LOADING);
  const [drafts, setDrafts] = React.useState<CatState>(LOADING);

  const [mediaMb, setMediaMb] = React.useState<MediaCacheLimitMb>(() => getMediaCacheMaxMb());
  const [effectiveBytes, setEffectiveBytes] = React.useState(0);
  const [keepDays, setKeepDays] = React.useState<MediaKeepDays>(() => getMediaCacheKeepDays());
  const [cleanupBusy, setCleanupBusy] = React.useState(false);
  const [cleanupInfo, setCleanupInfo] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<ClearKind | null>(null);
  const [confirmBusy, setConfirmBusy] = React.useState(false);

  /* -------------------------------------------------------------- загрузчики -- */

  const loadMedia = React.useCallback(async () => {
    try {
      // Дисковые индексы стикеров/мини-приложений пересобираются по каталогу.
      await refreshMediaDiskStores();
      const usage = getMediaKindUsage();
      const total = getMediaTotalBytes();
      const eff = await effectiveMediaBudgetBytes();
      const count = usage.reduce((sum, u) => sum + u.count, 0);
      setMediaUsage(usage);
      setEffectiveBytes(eff);
      setMediaMb(getMediaCacheMaxMb());
      setMedia({
        loading: false,
        error: false,
        bytes: total,
        detail: `${count} ${plural(count, ['файл', 'файла', 'файлов'])} · лимит ${limitLabel(getMediaCacheMaxMb())}${
          Platform.OS === 'web' && eff > 0 ? ` · фактически ${formatBytes(eff)}` : ''
        }`,
      });
    } catch {
      setMedia(FAILED);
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
    void loadMedia();
    void loadAvatars();
    void loadAppData();
    void loadDrafts();
  }, [loadAppData, loadAvatars, loadDrafts, loadMedia]);

  React.useEffect(() => {
    onRegisterReload(loadAll);
    loadAll();
  }, [loadAll, onRegisterReload]);

  /* -------------------------------------------------------------- очистка ---- */

  async function doClear(kind: ClearKind) {
    setConfirmBusy(true);
    try {
      if (kind === 'media') {
        // Все зарегистрированные виды: память + дисковые файлы стикеров/мини-приложений.
        clearAllMediaStores();
        await refreshMediaDiskStores();
        await loadMedia();
      } else {
        await clearAllCachedAvatars();
        invalidateAvatar();
        await loadAvatars();
      }
      useStore.getState().pushToast({ kind: 'success', message: 'Кэш очищен' });
    } catch {
      useStore.getState().pushToast({ kind: 'error', message: 'Не удалось очистить кэш' });
    } finally {
      setConfirmBusy(false);
      setConfirm(null);
    }
  }

  function changeMediaMb(mb: MediaCacheLimitMb) {
    if (mb === mediaMb) return;
    const applied = setMediaCacheMaxMb(mb);
    setMediaMb(applied);
    // Сначала вытеснение до нового лимита, потом свежие размеры.
    void applyMediaCacheBudget()
      .then(() => loadMedia())
      .catch(() => loadMedia());
    useStore.getState().pushToast({ kind: 'success', message: `Лимит кэша медиа: ${limitLabel(applied)}` });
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
        await loadMedia();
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

  const categories: CatState[] = [media, avatars, appData, drafts];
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
            icon="download-outline"
            title="Медиа"
            subtitle={subtitleOf(media)}
            right={clearButton('media', 'Медиа', media)}
          />
          <SettingsDivider />
          <SettingsRow
            icon="person-circle-outline"
            title="Аватарки"
            subtitle={subtitleOf(avatars)}
            right={clearButton('avatars', 'Аватарки', avatars)}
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

      {/* ----------------------------------------------------- кэш медиа ---- */}
      <SettingsSection title="Кэш медиа" delay={30}>
        <GlassCard>
          <View style={{ paddingHorizontal: 10, paddingVertical: 10, gap: 10 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
              Один лимит на всё медиа: фото, видео, голосовые, стикеры и GIF, ресурсы мини-приложений. По умолчанию
              15 ГБ на телефоне; при уменьшении старые файлы вытесняются сразу
              {Platform.OS === 'web' ? ', а на web действует ещё и квота браузера' : ''}.
            </Text>
            <View style={styles.segmentedRow} accessibilityRole="radiogroup" accessibilityLabel="Лимит кэша медиа">
              {MEDIA_CACHE_LIMIT_OPTIONS_MB.map((mb) => {
                const selected = mb === mediaMb;
                return (
                  <Pressable
                    key={mb}
                    onPress={() => changeMediaMb(mb)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={limitLabel(mb)}
                    style={({ pressed }) => [
                      styles.segment,
                      {
                        borderColor: selected ? theme.accent : theme.line,
                        backgroundColor: selected ? theme.accentSoft : 'transparent',
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Text style={{ color: selected ? theme.accent : theme.textSecondary, fontSize: 12.5, fontWeight: '700' }}>
                      {limitLabel(mb)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {Platform.OS === 'web' && effectiveBytes > 0 && mediaMb * 1024 * 1024 > effectiveBytes ? (
              <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16 }}>
                Браузер разрешает хранить примерно {formatBytes(effectiveBytes)}: лимит применяется в этих пределах.
              </Text>
            ) : null}
          </View>
          {mediaUsage.map((u, idx) => (
            <React.Fragment key={u.kind}>
              {idx === 0 ? <SettingsDivider /> : null}
              <SettingsRow
                icon={
                  u.kind === 'image'
                    ? 'image-outline'
                    : u.kind === 'video'
                      ? 'videocam-outline'
                      : u.kind === 'voice'
                        ? 'mic-outline'
                        : u.kind === 'sticker'
                          ? 'happy-outline'
                          : 'apps-outline'
                }
                title={u.label}
                subtitle={`${formatBytes(u.bytes)}${u.count ? ` · ${u.count} ${plural(u.count, ['запись', 'записи', 'записей'])}` : ''}`}
              />
              <SettingsDivider />
            </React.Fragment>
          ))}
          <View style={{ padding: 10 }}>
            <Pressable
              onPress={() => setConfirm('media')}
              accessibilityRole="button"
              accessibilityLabel="Очистить весь кэш медиа"
              style={({ pressed }) => [
                styles.cleanupBtn,
                { borderColor: theme.danger, backgroundColor: pressed ? theme.dangerSoft : 'transparent' },
              ]}
            >
              <Ionicons name="trash-outline" size={15} color={theme.danger} />
              <Text style={{ color: theme.danger, fontSize: 13, fontWeight: '700' }}>Очистить весь кэш медиа</Text>
            </Pressable>
          </View>
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Кэш хранится в открытом виде в песочнице приложения: фото и голосовые в памяти (data-URI), видео и файлы
          стикеров/мини-приложений — во временном каталоге. Система может очистить его сама, а приложение пересоздаст
          файлы при следующем показе.
        </Text>
      </SettingsSection>

      {/* ------------------------------------------- возраст файлового кэша ---- */}
      <SettingsSection title="Хранение медиа" delay={45}>
        <GlassCard>
          <View style={{ paddingHorizontal: 10, paddingVertical: 10, gap: 10 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
              Сколько дней хранить временные файлы медиа на устройстве (копии голосовых, анимации стикеров,
              просмотренные видео, ресурсы мини-приложений). Старше срока удаляются при запуске приложения и сразу
              при смене настройки. Черновики и сохранённые вами файлы не удаляются.
            </Text>
            <View style={styles.segmentedRow} accessibilityRole="radiogroup" accessibilityLabel="Хранить медиа">
              {([7, 30, 90, 0] as const).map((days) => {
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
