/**
 * Главный экран настроек: только карточка профиля, поиск и строки-разделы.
 * Порядок: Профиль → Модули → Уведомления и звук → Внешний вид → Приватность →
 * Безопасность → Сеть → О приложении → Выйти из аккаунта.
 */
import { TabSlide } from '../../src/components/transitions/TabSlide';
import React from 'react';
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '../../src/theme/useTheme';
import { motion } from '../../src/theme/motion';
import { Avatar } from '../../src/components/Avatar';
import {
  GlassCard,
  SettingsRow,
  SettingsSection,
  SettingsToggle,
} from '../../src/components/settings/SettingsUI';
import {
  setAutoTranslate,
  translateLanguageLabel,
  useTranslationPrefs,
} from '../../src/data/translation';
import { SettingsDivider } from '../../src/components/settings/SettingsWidgets';
import { HoldToConfirm } from '../../src/components/settings/HoldToConfirm';
import { SettingsDashboardSkeleton } from '../../src/components/skeletons/PageSkeletons';
import { PressableScale } from '../../src/components/profile/PressableScale';
import { useMe, useModules } from '../../src/data/queries';
import { hasNetworkAccess } from '../../src/data/access';
import { logout } from '../../src/data/auth';
import { useStore } from '../../src/state/useStore';
import { CONTENT_BOTTOM_PAD } from '../../src/theme/layout';
import { replayTour } from '../../src/components/tour/tourStore';
import { openShortcutsHelp } from '../../src/components/GlobalHotkeys';

/** Описание одной строки-раздела на главной странице настроек. */
interface SectionRow {
  key: string;
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle: string;
  route: string;
  /** Слова, по которым строка находится через поиск. */
  keywords: string[];
}

const MODULES_ROW: SectionRow = {
  key: 'modules',
  icon: 'hardware-chip-outline',
  title: 'Модули',
  subtitle: 'Карта сети, подключение, прошивка',
  route: '/modules',
  keywords: ['модули', 'esp32', 'ble', 'bluetooth', 'usb', 'прошивка', 'карта', 'mesh', 'носимый', 'шлюз'],
};

const SECTION_ROWS: SectionRow[] = [
  {
    key: 'notifications',
    icon: 'notifications-outline',
    title: 'Уведомления и звук',
    subtitle: 'Звуки, вибрация, приглушённые чаты, заявки',
    route: '/settings/notifications',
    keywords: ['уведомления', 'звук', 'звуки', 'вибрация', 'haptics', 'приглушённые', 'заявки', 'приглашения'],
  },
  {
    key: 'appearance',
    icon: 'color-palette-outline',
    title: 'Внешний вид',
    subtitle: 'Тема, акцентный цвет, язык',
    route: '/settings/appearance',
    keywords: ['внешний вид', 'оформление', 'тема', 'тёмная', 'светлая', 'акцент', 'цвет', 'язык'],
  },
  {
    key: 'privacy',
    icon: 'lock-closed-outline',
    title: 'Приватность',
    subtitle: 'Приглашения в группы, блокировки',
    route: '/settings/privacy',
    keywords: ['приватность', 'приглашения', 'блокировки', 'заблокированные', 'blacklist'],
  },
  {
    key: 'security',
    icon: 'shield-checkmark-outline',
    title: 'Безопасность',
    subtitle: 'Пароль, устройства и сессии, удаление аккаунта',
    route: '/settings/security',
    keywords: ['безопасность', 'пароль', 'сессии', 'устройства', 'удаление', 'аккаунт'],
  },
  {
    key: 'api-keys',
    icon: 'key-outline',
    title: 'API-ключи',
    subtitle: 'Доступ к аккаунту для модулей и своих приложений',
    route: '/settings/api-keys',
    keywords: ['api', 'ключ', 'ключи', 'токен', 'разработчик', 'виджет', 'интеграция'],
  },
  {
    key: 'knowledge',
    icon: 'book-outline',
    title: 'База знаний',
    subtitle: 'kMesh, Mini Apps, боты, API и как всё устроено',
    route: '/kb',
    keywords: ['база знаний', 'документация', 'docs', 'kb', 'api', 'kmesh', 'mini', 'боты', 'разработчикам', 'справка', 'помощь'],
  },
  {
    key: 'storage',
    icon: 'archive-outline',
    title: 'Хранилище',
    subtitle: 'Кэш медиа, голосовых, аватарок и стикеров',
    route: '/settings/storage',
    keywords: ['хранилище', 'кэш', 'кеш', 'память', 'размер', 'очистить', 'медиа', 'storage', 'cache'],
  },
  {
    key: 'cluster',
    icon: 'server-outline',
    title: 'Сервер и сеть',
    subtitle: 'Статус Hub, версия, задержка, режим связи',
    route: '/settings/cluster',
    keywords: ['сервер', 'сеть', 'hub', 'кластер', 'статус', 'здоровье', 'версия', 'пинг', 'задержка', 'latency', 'подключение'],
  },
  {
    key: 'about',
    icon: 'information-circle-outline',
    title: 'О приложении',
    subtitle: 'Версия, лицензии, политика, журнал',
    route: '/settings/about',
    keywords: ['о приложении', 'версия', 'лицензии', 'политика', 'конфиденциальность', 'о проекте', 'журнал', 'логи', 'лог'],
  },
];

function SettingsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const me = useMe();
  const modules = useModules();
  const session = useStore((s) => s.session);
  const moduleLink = useStore((s) => s.transportModule);
  const translatePrefs = useTranslationPrefs();
  const [query, setQuery] = React.useState('');

  React.useEffect(() => {
    if (me.data) useStore.getState().setMe(me.data);
  }, [me.data?.id]);

  const username = me.data?.username ?? session?.username ?? '';
  const displayName = me.data?.displayName || username || '—';
  const isAdmin = me.data?.role === 'admin';

  const q = query.trim().toLowerCase();
  /** Совпадение строки с поисковым запросом (пустой запрос — показываем всё). */
  const match = React.useCallback(
    (...values: Array<string | undefined | null>) =>
      !q || values.some((v) => Boolean(v) && String(v).toLowerCase().includes(q)),
    [q],
  );

  const go = (to: string) => router.push(to as never);

  const profileVisible = match('профиль', displayName, username, 'аккаунт', '@');
  const adminVisible = isAdmin && match('админка', 'админ', 'управление', 'аккаунты', 'сеть');
  const logoutVisible = match('выйти', 'выход', 'аккаунт', 'logout');
  const tourVisible = match('обучение', 'тур', 'инструкция', 'подсказки', 'первый запуск');
  // Горячие клавиши — только web (на native физической клавиатуры нет).
  const shortcutsVisible =
    Platform.OS === 'web' && match('горячие клавиши', 'клавиатура', 'клавиши', 'shortcut', 'hotkey', 'ctrl');

  const visibleRows = SECTION_ROWS.filter(
    (row) => match(row.title, row.subtitle, ...row.keywords) && (row.key !== 'network' || hasNetworkAccess(me.data)),
  );

  const modulesVisible = match(MODULES_ROW.title, MODULES_ROW.subtitle, ...MODULES_ROW.keywords);
  const koinVisible = match('koin', 'кошелёк', 'кошелек', 'баланс', 'деньги', 'перевод', 'эскроу');
  // Автоперевод: переключатель здесь, целевой язык - на странице «Язык интерфейса».
  const translateVisible = match(
    'перевод',
    'автоперевод',
    'переводить',
    'язык',
    'translate',
    'translation',
  );

  const anyVisible =
    profileVisible ||
    modulesVisible ||
    koinVisible ||
    translateVisible ||
    adminVisible ||
    tourVisible ||
    shortcutsVisible ||
    logoutVisible ||
    visibleRows.length > 0;

  async function doLogout() {
    await logout();
    router.replace('/login' as never);
  }

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: CONTENT_BOTTOM_PAD }} showsVerticalScrollIndicator={false}>
      <View style={styles.wrap}>
        <View style={styles.head}>
          <Text style={{ color: theme.textPrimary, fontSize: 26, fontWeight: '800' }}>Настройки</Text>
        </View>

        {/* Поиск по названиям разделов */}
        <View style={[styles.search, { backgroundColor: theme.glass, borderColor: theme.glassBorder }]}>
          <Ionicons name="search" size={17} color={theme.textSecondary} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Поиск по настройкам"
            placeholderTextColor={theme.textDisabled}
            accessibilityLabel="Поиск по настройкам"
            autoCapitalize="none"
            style={[styles.searchInput, { color: theme.textPrimary }]}
          />
          {query ? (
            <PressableScale
              onPress={() => setQuery('')}
              accessibilityRole="button"
              accessibilityLabel="Очистить поиск"
              scaleTo={0.86}
            >
              <Ionicons name="close-circle" size={17} color={theme.textDisabled} />
            </PressableScale>
          ) : null}
        </View>

        {me.isLoading && !session ? (
          <SettingsDashboardSkeleton />
        ) : (
          <View key={q ? 'search' : 'all'}>
            {!anyVisible ? (
              <GlassCard style={{ marginTop: 8 }}>
                <View style={{ alignItems: 'center', paddingVertical: 26, gap: 8 }}>
                  <Ionicons name="search-outline" size={26} color={theme.textDisabled} />
                  <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '600' }}>Ничего не найдено</Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5, textAlign: 'center' }}>
                    Попробуйте другой запрос, например «пароль», «тема» или «кошелёк».
                  </Text>
                </View>
              </GlassCard>
            ) : null}

            {/* ------------------------------------------------ профиль ---- */}
            {profileVisible ? (
              <SettingsSection title="Профиль" delay={0}>
                <GlassCard>
                  <PressableScale
                    onPress={() =>
                      username
                        ? go(`/user/${encodeURIComponent(username)}`)
                        : useStore.getState().pushToast({ kind: 'error', message: 'Профиль ещё не загружен' })
                    }
                    accessibilityRole="button"
                    accessibilityLabel={`Открыть профиль @${username}`}
                    style={styles.profileRow}
                  >
                    <Avatar
                      name={displayName}
                      avatar={me.data?.avatar}
                      hasModule={moduleLink !== null}
                      size={52}
                    />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: theme.textPrimary, fontSize: 15.5, fontWeight: '700' }} numberOfLines={1}>
                        {displayName}
                      </Text>
                      <Text style={{ color: theme.textSecondary, fontSize: 13, marginTop: 1 }} numberOfLines={1}>
                        @{username || '—'}
                      </Text>
                      <Text style={{ color: theme.textDisabled, fontSize: 11.5, marginTop: 2 }}>
                        План {me.data?.plan === 'pro' ? 'Pro' : 'Free'} · редактирование в профиле
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={16} color={theme.textDisabled} />
                  </PressableScale>
                </GlassCard>
              </SettingsSection>
            ) : null}

            {/* ----------------------------------- модули под профилем ---- */}
            {modulesVisible ? (
              <SettingsSection title="Модули" delay={20}>
                <GlassCard>
                  <SettingsRow
                    icon={MODULES_ROW.icon}
                    title={MODULES_ROW.title}
                    subtitle={MODULES_ROW.subtitle}
                    onPress={() => go(MODULES_ROW.route)}
                  />
                </GlassCard>
              </SettingsSection>
            ) : null}

            {/* ----------------------------------------- koin-кошелёк ---- */}
            {koinVisible ? (
              <SettingsSection title="Финансы" delay={30}>
                <GlassCard>
                  <SettingsRow
                    icon="wallet-outline"
                    title="Koin-кошелёк"
                    subtitle="Баланс, переводы и покупка модулей"
                    onPress={() => go('/wallet')}
                  />
                </GlassCard>
              </SettingsSection>
            ) : null}

            {/* --------------------------------------- перевод сообщений ---- */}
            {translateVisible ? (
              <SettingsSection title="Перевод" delay={35}>
                <GlassCard>
                  <SettingsToggle
                    icon="language-outline"
                    title="Автоперевод входящих"
                    subtitle={`Переводить чужие сообщения на ${translateLanguageLabel(translatePrefs.target)}. Язык перевода меняется в «Внешний вид → Язык интерфейса».`}
                    value={translatePrefs.auto}
                    onValueChange={setAutoTranslate}
                  />
                </GlassCard>
              </SettingsSection>
            ) : null}

            {/* ------------------------------------------ основные строки --- */}
            {visibleRows.length > 0 ? (
              <SettingsSection title="Разделы" delay={40}>
                <GlassCard>
                  {visibleRows.map((row, index) => (
                    <React.Fragment key={row.key}>
                      {index > 0 ? <SettingsDivider /> : null}
                      <SettingsRow
                        icon={row.icon}
                        title={row.title}
                        subtitle={row.subtitle}
                        onPress={() => go(row.route)}
                        delay={index * motion.staggerStepMs}
                      />
                    </React.Fragment>
                  ))}
                </GlassCard>
              </SettingsSection>
            ) : null}

            {/* --------------------------------------- админка (если админ) -- */}
            {adminVisible ? (
              <SettingsSection title="Управление" delay={80}>
                <GlassCard>
                  <SettingsRow
                    icon="construct-outline"
                    title="Админка"
                    subtitle="Аккаунты, узлы, модули, чаты"
                    onPress={() => go('/admin-web')}
                  />
                </GlassCard>
              </SettingsSection>
            ) : null}

            {/* -------------------------------------------- обучение --- */}
            {tourVisible ? (
              <SettingsSection title="Обучение" delay={100}>
                <GlassCard>
                  <SettingsRow
                    icon="school-outline"
                    title="Обучение приложению"
                    subtitle="Короткий тур по основным функциям"
                    onPress={() => replayTour()}
                  />
                </GlassCard>
              </SettingsSection>
            ) : null}

            {/* --------------------------------------- горячие клавиши --- */}
            {shortcutsVisible ? (
              <SettingsSection title="Клавиатура" delay={110}>
                <GlassCard>
                  <SettingsRow
                    icon="keypad-outline"
                    title="Горячие клавиши"
                    subtitle="Ctrl/⌘+K, 1–3, N и справка по клавише «?»"
                    onPress={() => openShortcutsHelp()}
                  />
                </GlassCard>
              </SettingsSection>
            ) : null}

            {/* -------------------------------------------------- выход ----- */}
            {logoutVisible ? (
              <SettingsSection title="Аккаунт" delay={120}>
                <HoldToConfirm
                  title="Выйти из аккаунта"
                  subtitle="Удерживайте 1 секунду для выхода"
                  onConfirmed={() => void doLogout()}
                />
              </SettingsSection>
            ) : null}
          </View>
        )}

      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 10 },
  head: { marginBottom: 14 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 18,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 0 },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 14,
  },
});


export default function SettingsScreenScreen() {
  return (
    <TabSlide>
      <SettingsScreen />
    </TabSlide>
  );
}
