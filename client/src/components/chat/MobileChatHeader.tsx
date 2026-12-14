/**
 * Мобильная стеклянная шапка списка чатов — только узкий экран (<900px,
 * useIsWide() === false). Широкая раскладка в chats.tsx этой веткой не
 * затрагивается: компонент монтируется исключительно в narrow-ветке.
 *
 * Устройство:
 *  - один стеклянный контейнер (Glass, радиус 26): в облегчённом режиме
 *    Glass сам даёт плотную theme.glassStrong без BlurView;
 *  - верхний ряд: [⋯ доп. действия] [центр flex-1] [лупа при капсуле] [+];
 *  - центр — якорь тура 'search' (ref/nativeID/onLayout приходят из chats.tsx):
 *    капсула соединения (ConnectionCapsule), поисковая пилюля или раскрытый
 *    SearchField; слои кроссфейдятся через Reanimated;
 *  - вторая строка — существующие ListFilterChips (узел приходит готовым из
 *    chats.tsx, вариант mobile), под ней — детали соединения и меню ⋯.
 *
 * Поисковая логика не дублируется: SearchField собирается в chats.tsx и
 * приходит готовым узлом (searchField); здесь только размещение/анимация.
 */
import React, { useEffect, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import Reanimated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useMotionScale } from '../../theme/perf';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';
import { HeaderCreateMenu } from '../HeaderCreateMenu';
import { useHaptics } from '../useHaptics';
import type { ConnectionPhase } from '../ConnectionStatus';
import {
  ConnectionCapsule,
  ConnectionDetails,
  useCollapsibleHeight,
  useMobileConnectionCapsule,
} from './ConnectionCapsule';

export interface MobileChatHeaderProps {
  /** Фаза соединения из chats.tsx (useConnectionPhase). */
  phase: ConnectionPhase;
  /** Поиск раскрыт: локальный запрос мобильной шапки или существующие фокус/текст. */
  searchOpen: boolean;
  /** Тап по поисковой пилюле или лупе: раскрыть поиск и сфокусировать ввод. */
  onOpenSearch: () => void;
  /** Готовый существующий SearchField из chats.tsx (монтируется в слое ввода). */
  searchField: ReactNode;
  /** Якорь тура/замера области поиска: ref ставится на центральный контейнер. */
  searchHostRef: { current: View | null };
  onSearchHostLayout: (e: LayoutChangeEvent) => void;
  /** Готовые ListFilterChips (вариант mobile) из chats.tsx; null при мультивыборе. */
  chips: ReactNode;
  /** Непрочитанных — для пункта «Прочитать все» меню ⋯. */
  unreadCount: number;
  /** Существующее действие readAll из chats.tsx. */
  onReadAll: () => void;
}

export function MobileChatHeader(props: MobileChatHeaderProps) {
  const theme = useTheme();
  const haptics = useHaptics();
  const motionScale = useMotionScale();
  const capsule = useMobileConnectionCapsule(props.phase);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [extraOpen, setExtraOpen] = useState(false);
  const extraCollapsible = useCollapsibleHeight(extraOpen);

  // Кроссфейд центра: 0 — капсула/пилюля, 1 — раскрытый ввод поиска.
  const centerProgress = useSharedValue(props.searchOpen ? 1 : 0);
  useEffect(() => {
    centerProgress.value = withTiming(props.searchOpen ? 1 : 0, {
      duration: motionScale === 0 ? 0 : 240,
      easing: Easing.out(Easing.cubic),
    });
  }, [props.searchOpen, motionScale, centerProgress]);

  // Открытый поиск прячет капсулу: детали и меню ⋯ сворачиваем.
  useEffect(() => {
    if (props.searchOpen) {
      setDetailsOpen(false);
      setExtraOpen(false);
    }
  }, [props.searchOpen]);

  // Ctrl/Cmd+K на узком web: chats.tsx фокусирует смонтированный ввод через DOM,
  // здесь дополнительно раскрываем состояние шапки на то же событие.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;
    const open = () => props.onOpenSearch();
    window.addEventListener('sg-focus-search', open);
    return () => window.removeEventListener('sg-focus-search', open);
  }, [props.onOpenSearch]);

  const baseLayerStyle = useAnimatedStyle(() => ({
    opacity: 1 - centerProgress.value,
    transform: [{ scale: interpolate(centerProgress.value, [0, 1], [1, 0.97]) }],
  }));
  const inputLayerStyle = useAnimatedStyle(() => ({
    opacity: centerProgress.value,
    transform: [{ scale: interpolate(centerProgress.value, [0, 1], [0.97, 1]) }],
  }));

  const showMagnifier = Boolean(capsule) && !props.searchOpen;

  const runExtra = (fn: () => void) => {
    haptics.tap();
    setExtraOpen(false);
    fn();
  };

  return (
    <Glass
      radius={26}
      fill={GLASS_FILL_BUTTON}
      style={[styles.container, theme.shadow]}
    >
      <View style={styles.topRow}>
        <Pressable
          onPress={() => {
            haptics.tap();
            setExtraOpen((v) => !v);
          }}
          accessibilityRole="button"
          accessibilityLabel={extraOpen ? 'Закрыть дополнительные действия' : 'Дополнительные действия'}
          accessibilityState={{ expanded: extraOpen }}
          hitSlop={4}
          style={({ pressed }) => [styles.iconButton, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="ellipsis-horizontal" size={22} color={theme.textPrimary} />
        </Pressable>

        <View
          ref={props.searchHostRef}
          nativeID="sg-chats-search"
          style={styles.center}
          onLayout={props.onSearchHostLayout}
        >
          <Reanimated.View
            style={[styles.centerLayer, baseLayerStyle]}
            pointerEvents={props.searchOpen ? 'none' : 'auto'}
            accessibilityElementsHidden={props.searchOpen}
            importantForAccessibility={props.searchOpen ? 'no-hide-descendants' : 'auto'}
          >
            {capsule ? (
              <ConnectionCapsule
                label={capsule.label}
                dotColor={capsule.dotColor}
                expanded={detailsOpen}
                onToggle={() => {
                  haptics.tap();
                  setDetailsOpen((v) => !v);
                }}
              />
            ) : (
              <Pressable
                onPress={props.onOpenSearch}
                accessibilityRole="button"
                accessibilityLabel="Поиск"
                accessibilityHint="Открыть поиск людей, чатов, групп, каналов и сообщений"
                style={({ pressed }) => [
                  styles.searchPill,
                  {
                    backgroundColor: theme.surfacePressed,
                    borderColor: theme.glassBorder,
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Ionicons name="search" size={18} color={theme.textSecondary} />
                <Text numberOfLines={1} style={[styles.searchPillLabel, { color: theme.textSecondary }]}>
                  Поиск
                </Text>
              </Pressable>
            )}
          </Reanimated.View>

          <Reanimated.View
            style={[styles.centerLayer, inputLayerStyle]}
            pointerEvents={props.searchOpen ? 'auto' : 'none'}
            accessibilityElementsHidden={!props.searchOpen}
            importantForAccessibility={props.searchOpen ? 'auto' : 'no-hide-descendants'}
          >
            {props.searchField}
          </Reanimated.View>
        </View>

        {showMagnifier ? (
          <Pressable
            onPress={props.onOpenSearch}
            accessibilityRole="button"
            accessibilityLabel="Поиск"
            hitSlop={4}
            style={({ pressed }) => [styles.iconButton, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Ionicons name="search" size={20} color={theme.textPrimary} />
          </Pressable>
        ) : null}

        <HeaderCreateMenu />
      </View>

      {capsule && !props.searchOpen ? (
        <ConnectionDetails rows={capsule.rows} expanded={detailsOpen} />
      ) : null}

      <Reanimated.View
        style={[styles.extraClip, extraCollapsible.style]}
        pointerEvents={extraOpen ? 'auto' : 'none'}
      >
        <View onLayout={extraCollapsible.onContentLayout} style={styles.extraInner}>
          <Pressable
            onPress={() => runExtra(props.onReadAll)}
            disabled={!props.unreadCount}
            accessibilityRole="button"
            accessibilityLabel={
              props.unreadCount ? `Прочитать все, непрочитанных ${props.unreadCount}` : 'Нет непрочитанных сообщений'
            }
            style={({ pressed }) => [
              styles.extraRow,
              { opacity: !props.unreadCount ? 0.45 : pressed ? 0.7 : 1 },
            ]}
          >
            <Ionicons name="checkmark-done" size={18} color={theme.accent} />
            <Text style={[styles.extraLabel, { color: theme.textPrimary }]}>Прочитать все</Text>
            {props.unreadCount > 0 ? (
              <Text style={[styles.extraHint, { color: theme.textSecondary }]}>
                {props.unreadCount} непрочитанных
              </Text>
            ) : null}
          </Pressable>
          <Pressable
            onPress={() => runExtra(() => router.push('/modules' as never))}
            accessibilityRole="button"
            accessibilityLabel="Модули"
            style={({ pressed }) => [styles.extraRow, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons name="hardware-chip-outline" size={18} color={theme.accent} />
            <Text style={[styles.extraLabel, { color: theme.textPrimary }]}>Модули</Text>
          </Pressable>
          <Pressable
            onPress={() => runExtra(() => router.push('/settings' as never))}
            accessibilityRole="button"
            accessibilityLabel="Настройки"
            style={({ pressed }) => [styles.extraRow, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons name="settings-outline" size={18} color={theme.accent} />
            <Text style={[styles.extraLabel, { color: theme.textPrimary }]}>Настройки</Text>
          </Pressable>
        </View>
      </Reanimated.View>

      {props.chips}
    </Glass>
  );
}

const styles = StyleSheet.create({
  container: {
    borderRadius: 26,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 10,
    minWidth: 0,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  center: {
    flex: 1,
    minWidth: 0,
    height: 42,
    position: 'relative',
  },
  centerLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
  },
  searchPill: {
    width: '100%',
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 14,
  },
  searchPillLabel: { fontSize: 15, fontWeight: '500', flexShrink: 1, minWidth: 0 },
  extraClip: { overflow: 'hidden' },
  extraInner: { paddingTop: 8 },
  extraRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 40,
    paddingHorizontal: 8,
    paddingVertical: 8,
    minWidth: 0,
  },
  extraLabel: { fontSize: 14, fontWeight: '600', flexShrink: 1, minWidth: 0 },
  extraHint: { fontSize: 12, marginLeft: 'auto', flexShrink: 1, minWidth: 0 },
});
