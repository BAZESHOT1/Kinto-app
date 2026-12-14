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
