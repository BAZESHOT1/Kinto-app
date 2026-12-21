/**
 * Шапка «Ленты» в визуальном языке списка чатов:
 *
 *  - прозрачная поверх списка: строки постов уезжают под неё при скролле;
 *  - крупный заголовок «Лента» и подпись;
 *  - стеклянная поисковая пилюля (поиск по постам каналов и самим каналам);
 *  - круглые стеклянные кнопки действий: аватар (профиль), обновление,
 *    настройки ленты со счётчиком скрытых каналов.
 *
 * Логика поиска живёт на экране (feed.tsx): компонент только рисует поле и
 * отдаёт текст наверх, поэтому он дешёвый и не тянет состояние ленты.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { AvatarInfo } from '../../data/api';
import { useTheme } from '../../theme/useTheme';
import { Avatar } from '../Avatar';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';

export interface FeedHeaderProps {
  search: string;
  onSearchChange: (text: string) => void;
  onSearchClear: () => void;
  /** Enter в поле поиска: экран запоминает запрос в «Недавних поисках». */
  onSearchSubmit?: (text: string) => void;
  /** Фокус поля: экран держит шапку открытой, пока ввод активен. */
  onSearchFocus?: () => void;
  onSearchBlur?: () => void;
  refreshing: boolean;
  onRefresh: () => void;
  prefsCount: number;
  onOpenPrefs: () => void;
  username: string;
  avatar?: AvatarInfo | null;
  onOpenProfile: () => void;
  wide: boolean;
}

export function FeedHeader({
  search,
  onSearchChange,
  onSearchClear,
  onSearchSubmit,
  onSearchFocus,
  onSearchBlur,
  refreshing,
  onRefresh,
  prefsCount,
  onOpenPrefs,
  username,
  avatar,
  onOpenProfile,
  wide,
}: FeedHeaderProps) {
  const theme = useTheme();
  return (
    // Прозрачная шапка: никакой подложки/скрима, список уезжает под неё.
    // На ПК добавляем боковой отступ, чтобы заголовок и поиск не липли к краю колонки.
    // Нижний отступ на телефоне вдвое меньше: верх страницы плотнее, а список
    // начинается сразу под шапкой.
    <View style={[styles.wrap, { paddingBottom: wide ? 10 : 5 }, wide && styles.wrapWide]}>
      <View style={styles.titleRow}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            numberOfLines={1}
            style={{ color: theme.textPrimary, fontSize: wide ? 34 : 30, fontWeight: '800', letterSpacing: -0.8 }}
          >
            Лента
          </Text>
          <Text numberOfLines={1} style={{ color: theme.textSecondary, fontSize: 13, marginTop: 1 }}>
            Посты каналов
          </Text>
        </View>
        <Pressable
          onPress={onOpenProfile}
          accessibilityRole="button"
          accessibilityLabel={`Профиль ${username || 'пользователя'}`}
          hitSlop={4}
          style={({ pressed }) => [styles.action, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Glass radius={21} fill={GLASS_FILL_BUTTON} pointerEvents="none" style={StyleSheet.absoluteFill} />
          <Avatar name={username || 'Я'} avatar={avatar ?? null} size={30} hasModule={false} />
        </Pressable>
        {prefsCount ? (
          <Pressable
            onPress={onOpenPrefs}
            accessibilityRole="button"
            accessibilityLabel={`Скрытые каналы: ${prefsCount}. Настроить ленту`}
            hitSlop={4}
            style={({ pressed }) => [styles.action, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Glass radius={21} fill={GLASS_FILL_BUTTON} pointerEvents="none" style={StyleSheet.absoluteFill} />
            <Ionicons name="eye-off-outline" size={19} color={theme.textPrimary} />
            <View style={[styles.badge, { backgroundColor: theme.accent }]}>
              <Text style={{ color: theme.onAccent, fontSize: 9.5, fontWeight: '800' }}>
                {prefsCount > 99 ? '99+' : prefsCount}
              </Text>
            </View>
          </Pressable>
        ) : null}
        <Pressable
          onPress={onRefresh}
          disabled={refreshing}
          accessibilityRole="button"
          accessibilityLabel="Обновить ленту"
          // Пока идёт обновление, кнопка не запускает второй запрос, а
          // скринридер слышит «занято». Единственный индикатор обновления —
          // фирменная Lottie поверх списка (в шапке второй анимации нет).
          accessibilityState={{ busy: refreshing, disabled: refreshing }}
          hitSlop={4}
          style={({ pressed }) => [styles.action, { opacity: refreshing ? 0.45 : pressed ? 0.6 : 1 }]}
        >
          <Glass radius={21} fill={GLASS_FILL_BUTTON} pointerEvents="none" style={StyleSheet.absoluteFill} />
          <Ionicons name="refresh-outline" size={19} color={theme.textPrimary} />
        </Pressable>
      </View>

      {/* Поисковая пилюля: тот же стеклянный язык, что у поиска в «Чатах».
          На ПК поле не растягивается на всю панель: длинная строка ввода
          читается хуже короткой, а свободное место занимает рельс. */}
      <Glass radius={21} fill={GLASS_FILL_BUTTON} style={[styles.searchPill, wide && styles.searchPillWide]}>
        <Ionicons name="search" size={18} color={theme.textSecondary} />
        <TextInput
          value={search}
          onChangeText={onSearchChange}
          onSubmitEditing={() => onSearchSubmit?.(search)}
          onFocus={onSearchFocus}
          onBlur={onSearchBlur}
          placeholder="Поиск по постам и каналам"
          placeholderTextColor={theme.textDisabled}
          accessibilityLabel="Поиск по постам каналов и каналам"
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          style={[styles.searchInput, { color: theme.textPrimary }]}
        />
        {search ? (
          <Pressable
            onPress={onSearchClear}
            accessibilityRole="button"
            accessibilityLabel="Очистить поиск"
            hitSlop={8}
            style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
          >
            <Ionicons name="close-circle" size={18} color={theme.textDisabled} />
          </Pressable>
        ) : null}
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  // paddingBottom задаётся по месту (на телефоне вдвое меньше), paddingTop общий.
  wrap: { paddingTop: 2, gap: 10, backgroundColor: 'transparent' },
  // Тот же боковой отступ, что у списка постов: шапка и карточки на одной оси.
  wrapWide: { paddingHorizontal: 16 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  action: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: 5,
    right: 5,
    minWidth: 15,
    height: 15,
    borderRadius: 999,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchPill: {
    height: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 14,
  },
  // ПК: комфортная длина строки ввода вместо пилюли на всю ширину панели.
  searchPillWide: { width: '100%', maxWidth: 560 },
  searchInput: { flex: 1, paddingVertical: 0, fontSize: 15 },
});
