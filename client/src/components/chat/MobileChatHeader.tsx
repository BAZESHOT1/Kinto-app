/**
 * Мобильная стеклянная шапка списка чатов — только узкий экран (<900px,
 * useIsWide() === false). Широкая раскладка в chats.tsx этой веткой не
 * затрагивается: компонент монтируется исключительно в narrow-ветке.
 *
 * Устройство:
 *  - ряд управления лежит на полупрозрачной стеклянной полосе (Glass, низкая
 *    заливка): это оверлей над списком, строки чатов видны и уезжают под неё;
 *    отдельные поверхности остаются у пилюли поиска, капсулы, чипсов и меню ⋯;
 *  - верхний ряд: [⋯ доп. действия] [центр flex-1] [лупа при капсуле] [+];
 *  - центр — якорь тура 'search' (ref/nativeID/onLayout приходят из chats.tsx):
 *    капсула соединения (ConnectionCapsule), поисковая пилюля или раскрытый
 *    SearchField; слои кроссфейдятся через Reanimated;
 *  - вторая строка — существующие ListFilterChips (узел приходит готовым из
 *    chats.tsx, вариант mobile), под ней — детали соединения;
 *  - меню ⋯ (ChatsHeaderMenu) открывает полный редактор папок чатов.
 *
 * Поисковая логика не дублируется: SearchField собирается в chats.tsx и
 * приходит готовым узлом (searchField); здесь только размещение/анимация.
 */
import React, { useEffect, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useMotionScale } from '../../theme/perf';
import { Glass, GLASS_FILL_BUTTON, GLASS_FILL_DOCK } from '../Glass';
import { HeaderCreateMenu } from '../HeaderCreateMenu';
import { useHaptics } from '../useHaptics';
import type { ConnectionPhase } from '../ConnectionStatus';
import {
  ConnectionCapsule,
  ConnectionDetails,
  useMobileConnectionCapsule,
} from './ConnectionCapsule';
import { ChatsHeaderMenu } from './ChatsHeaderMenu';

export interface MobileChatHeaderProps {
  /** Фаза соединения из chats.tsx (useConnectionPhase). */
  phase: ConnectionPhase;
  /** Поиск раскрыт: локальный запрос мобильной шапки или существующие фокус/текст. */
  searchOpen: boolean;
  /** Тап по поисковой пилюле или лупе: раскрыть поиск и сфокусировать ввод. */
  onOpenSearch: () => void;
  /** Выход из поиска (кнопка «назад» слева при открытом вводе): chats.tsx чистит запрос и закрывает поиск. */
  onCloseSearch?: () => void;
  /** Готовый существующий SearchField из chats.tsx (монтируется в слое ввода). */
  searchField: ReactNode;
  /** Якорь тура/замера области поиска: ref ставится на центральный контейнер. */
  searchHostRef: { current: View | null };
  onSearchHostLayout: (e: LayoutChangeEvent) => void;
  /** Готовые ListFilterChips (вариант mobile) из chats.tsx; null при мультивыборе. */
  chips: ReactNode;
  /** Открыть редактор папок чатов (тот же, что по удержанию пилюли); якорь — меню «⋯». */
  onOpenFolders: (anchor?: { x: number; y: number; width: number; height: number }) => void;
}

export function MobileChatHeader(props: MobileChatHeaderProps) {
  const theme = useTheme();
  const haptics = useHaptics();
  const motionScale = useMotionScale();
  const capsule = useMobileConnectionCapsule(props.phase);
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Кроссфейд центра: 0 — капсула/пилюля, 1 — раскрытый ввод поиска.
  const centerProgress = useSharedValue(props.searchOpen ? 1 : 0);
  useEffect(() => {
    centerProgress.value = withTiming(props.searchOpen ? 1 : 0, {
      duration: motionScale === 0 ? 0 : 240,
      easing: Easing.out(Easing.cubic),
    });
  }, [props.searchOpen, motionScale, centerProgress]);

  // Открытый поиск прячет капсулу: детали соединения сворачиваем.
  useEffect(() => {
    if (props.searchOpen) setDetailsOpen(false);
  }, [props.searchOpen]);

  // Модуль отключился и капсула исчезла: не оставляем панель «раскрытой» на будущее.
  const hasCapsule = Boolean(capsule);
  useEffect(() => {
    if (!hasCapsule) setDetailsOpen(false);
  }, [hasCapsule]);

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

  return (
    // Никакой заливки/размытия под всей шапкой: это прозрачный оверлей над
    // списком чатов (строки видны и уходят под него). Свои поверхности
    // остаются только у самих контролов: пилюля поиска, капсула соединения,
    // чипсы-папки и раскрытое меню ⋯.
    <View style={styles.container}>
      {/* Тап мимо раскрытой панели сворачивает её. Бэкдроп лежит ПОД контролами
          шапки (позже в дереве), поэтому пилюля, меню и панель получают касания
          первыми, а пустая область шапки закрывает детали. */}
      {detailsOpen ? (
        <Pressable
          onPress={() => setDetailsOpen(false)}
          accessibilityRole="button"
          accessibilityLabel="Свернуть сведения о соединении"
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      {/* Полупрозрачная стеклянная полоса на весь ряд управления: ⋯, поиск и «+»
          сгруппированы, а строки чатов видны под ней при скролле. Это не
          сплошная подложка шапки: чипсы и капсула соединения остаются снаружи. */}
      <Glass radius={24} fill={GLASS_FILL_DOCK} intensity={72} priority="high" style={styles.topRowGlass}>
      <View style={styles.topRow}>
        {props.searchOpen && props.onCloseSearch ? (
          <Pressable
            onPress={() => {
              haptics.tap();
              props.onCloseSearch?.();
            }}
            accessibilityRole="button"
            accessibilityLabel="Назад — закрыть поиск"
            hitSlop={4}
            style={({ pressed }) => [styles.iconButton, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Glass radius={20} fill={GLASS_FILL_BUTTON} priority="low" pointerEvents="none" style={StyleSheet.absoluteFill} />
            <Ionicons name="arrow-back" size={22} color={theme.textPrimary} />
          </Pressable>
        ) : (
          <ChatsHeaderMenu onOpenFolders={props.onOpenFolders} />
        )}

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
                    opacity: pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Glass radius={21} fill={GLASS_FILL_BUTTON} priority="low" pointerEvents="none" style={StyleSheet.absoluteFill} />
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
            <Glass radius={20} fill={GLASS_FILL_BUTTON} priority="low" pointerEvents="none" style={StyleSheet.absoluteFill} />
            <Ionicons name="search" size={20} color={theme.textPrimary} />
          </Pressable>
        ) : null}

        <HeaderCreateMenu />
      </View>
      </Glass>

      {capsule && !props.searchOpen ? (
        <ConnectionDetails state={capsule} expanded={detailsOpen} />
      ) : null}

      {props.chips}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 6,
    minWidth: 0,
  },
  topRowGlass: {
    paddingHorizontal: 4,
    paddingVertical: 4,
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
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 14,
    overflow: 'hidden',
  },
  searchPillLabel: { fontSize: 15, fontWeight: '500', flexShrink: 1, minWidth: 0 },
});
