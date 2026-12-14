/**
 * Тема: dark | light | system. Выбор хранится в useStore (default 'system'),
 * персистится локально в kv «sg:theme» и синхронизируется с Hub через
 * PATCH /v1/me (preferences.ts) — мультидевайс.
 *
 * «system» следует useColorScheme() вживую: переключение ОС при открытом
 * приложении перерисовывает тему без перезапуска. На native это требует
 * userInterfaceStyle:"automatic" в app.json — с "dark" ОС-трэйт закрыт
 * принудительно, и useColorScheme() навсегда отдаёт 'dark'. Splash при
 * этом остаётся тёмным (в конфиге только dark-вариант и тёмный фон) —
 * принятое ограничение.
 */
import React from 'react';
import { Platform, useColorScheme } from 'react-native';
import { setStatusBarStyle } from 'expo-status-bar';
import { useStore } from '../state/useStore';
import { makeTheme, type Theme, type ThemeName } from './theme';

/** Выбор пользователя: тема из theme.ts плюс «следовать за системой». */
export type ThemePreference = ThemeName | 'system';

/** Чистое разрешение выбора в фактическую тему (fallback как раньше — dark). */
export function resolveThemeName(preference: ThemePreference, osScheme: string | null | undefined): ThemeName {
  return preference === 'system' ? (osScheme === 'light' ? 'light' : 'dark') : preference;
}

/**
 * Гидратация темы из kv. На web тема читается синхронно из localStorage при
 * создании стора (readStoredTheme) — флаг поднят сразу. На native kv — async
 * AsyncStorage: RootLayout вызывает markThemeHydrated() после чтения
 * sg:theme/sg:accent/sg:ui-variant/sg:locale, и только потом стартовый гейт и
 * нативный splash отпускают первый кадр — иначе сохранённая тёмная тема
 * мелькает светлой (fallback 'system').
 */
let themeHydratedFlag = Platform.OS === 'web';
const themeHydratedListeners = new Set<() => void>();

export function markThemeHydrated(): void {
  if (themeHydratedFlag) return;
  themeHydratedFlag = true;
  themeHydratedListeners.forEach((listener) => listener());
}

export function isThemeHydrated(): boolean {
  return themeHydratedFlag;
}

/** Подписка на гидратацию темы — для стартовых гейтов (splash/skeleton). */
export function useThemeHydrated(): boolean {
  const [hydrated, setHydrated] = React.useState(themeHydratedFlag);
  React.useEffect(() => {
    if (themeHydratedFlag) {
      setHydrated(true);
      return undefined;
    }
    const onHydrated = () => setHydrated(true);
    themeHydratedListeners.add(onHydrated);
    if (themeHydratedFlag) setHydrated(true);
    return () => {
      themeHydratedListeners.delete(onHydrated);
    };
  }, []);
  return hydrated || themeHydratedFlag;
}

/** Тема с учётом «следовать за системой»: system → colorScheme ОС, fallback dark. */
export function useTheme(): Theme {
  const preference = useStore((s) => s.themeName);
  const accentName = useStore((s) => s.accentName);
  const osScheme = useColorScheme();
  const resolved = resolveThemeName(preference, osScheme);
  return React.useMemo(() => makeTheme(resolved, accentName), [resolved, accentName]);
}

/** Фактически выбранная тёмная/светлая тема (для StatusBar и т. п.). */
export function useResolvedThemeName(): 'dark' | 'light' {
  const theme = useTheme();
  return theme.dark ? 'dark' : 'light';
}

/**
 * Стиль нативного статус-бара по разрешённой теме. На web системные панели
 * уже красятся через useBodyBackground (theme-color/color-scheme), здесь no-op.
 * Android-навбар отдельным API в expo-status-bar v2 не настраивается.
 */
export function useNativeBarStyle(): void {
  const theme = useTheme();
  const dark = theme.dark;
  React.useEffect(() => {
    if (Platform.OS === 'web') return;
    setStatusBarStyle(dark ? 'light' : 'dark', true);
  }, [dark]);
}
