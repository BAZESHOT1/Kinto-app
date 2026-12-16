/**
 * Мобильная стеклянная шапка списка чатов — только узкий экран (<900px,
 * useIsWide() === false). Широкая раскладка в chats.tsx этой веткой не
 * затрагивается: компонент монтируется исключительно в narrow-ветке.
 *
 * Устройство:
 *  - шапка прозрачна (без Glass/заливки): это оверлей над списком, строки чатов
 *    видны и уезжают под неё; собственные поверхности есть только у контролов
 *    (пилюля поиска, капсула, чипсы, раскрытое меню ⋯);
 *  - верхний ряд: [⋯ доп. действия] [центр flex-1] [лупа при капсуле] [+];
 *  - центр — якорь тура 'search' (ref/nativeID/onLayout приходят из chats.tsx):
 *    капсула соединения (ConnectionCapsule), поисковая пилюля или раскрытый
 *    SearchField; слои кроссфейдятся через Reanimated;
 *  - вторая строка — существующие ListFilterChips (узел приходит готовым из
 *    chats.tsx, вариант mobile), под ней — детали соединения и меню ⋯;
 *  - в меню ⋯ — редактор «Папки чатов»: мастер-тоггл строки фильтров и
 *    по-папочные переключатели («Все» скрыть нельзя). Состояние приходит
 *    из chats.tsx (chatFolders) и пишется там же в syncKv — настройка
 *    локальная для устройства, на сервер не уходит.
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
import { HeaderCreateMenu } from '../HeaderCreateMenu';
import { useHaptics } from '../useHaptics';
import type { ConnectionPhase } from '../ConnectionStatus';
import {
  ConnectionCapsule,
  ConnectionDetails,
  useCollapsibleHeight,
  useMobileConnectionCapsule,
} from './ConnectionCapsule';

/**
 * Скрываемые папки строки фильтров. «Все» (`all`) сюда намеренно не входит:
 * она обязательна и при включённых папках не скрывается.
 */
export type ChatFolderKey = 'unread' | 'groups' | 'channels';

export interface ChatFoldersConfig {
  /** Мастер-тоггл «Показывать папки»: false — строка фильтров скрыта целиком. */
  enabled: boolean;
  /** Папки, скрытые по отдельности (при выключенном мастере сохраняются). */
  hidden: ChatFolderKey[];
}

/** Свежий пользователь: все папки показаны (прежнее поведение). */
export const DEFAULT_CHAT_FOLDERS: ChatFoldersConfig = { enabled: true, hidden: [] };

const CHAT_FOLDER_OPTIONS: { key: ChatFolderKey; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'unread', label: 'Непрочитанные', icon: 'mail-unread-outline' },
  { key: 'groups', label: 'Группы', icon: 'people-outline' },
  { key: 'channels', label: 'Каналы', icon: 'megaphone-outline' },
];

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
  /** Непрочитанных — для пункта «Прочитать все» меню ⋯. */
  unreadCount: number;
  /** Существующее действие readAll из chats.tsx. */
  onReadAll: () => void;
  /** Редактор папок из меню ⋯: текущая конфигурация из chats.tsx. */
  chatFolders?: ChatFoldersConfig;
  /** Изменение папок: chats.tsx персистит в syncKv и применяет сразу. */
  onChatFoldersChange?: (next: ChatFoldersConfig) => void;
}

export function MobileChatHeader(props: MobileChatHeaderProps) {
  const theme = useTheme();
  const haptics = useHaptics();
  const motionScale = useMotionScale();
  const capsule = useMobileConnectionCapsule(props.phase);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [extraOpen, setExtraOpen] = useState(false);
  const [foldersOpen, setFoldersOpen] = useState(false);
  const extraCollapsible = useCollapsibleHeight(extraOpen);

  // Закрытое меню ⋯ сворачивает и редактор папок (следующее открытие — с заголовка).
  useEffect(() => {
    if (!extraOpen) setFoldersOpen(false);
  }, [extraOpen]);

  const folders = props.chatFolders ?? DEFAULT_CHAT_FOLDERS;
  const setFoldersEnabled = (enabled: boolean) => props.onChatFoldersChange?.({ ...folders, enabled });
  const setFolderVisible = (key: ChatFolderKey, visible: boolean) =>
    props.onChatFoldersChange?.({
      ...folders,
      hidden: visible ? folders.hidden.filter((k) => k !== key) : [...folders.hidden, key],
    });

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
    // Никакой заливки/размытия под всей шапкой: это прозрачный оверлей над
    // списком чатов (строки видны и уходят под него). Свои поверхности
    // остаются только у самих контролов: пилюля поиска, капсула соединения,
    // чипсы-папки и раскрытое меню ⋯.
    <View style={styles.container}>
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
            <Ionicons name="arrow-back" size={22} color={theme.textPrimary} />
          </Pressable>
        ) : (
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
        <View
          onLayout={extraCollapsible.onContentLayout}
          style={[styles.extraInner, { backgroundColor: theme.surface, borderColor: theme.line }]}
        >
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
          {props.onChatFoldersChange ? (
            <>
              <Pressable
                onPress={() => {
                  haptics.tap();
                  setFoldersOpen((v) => !v);
                }}
                accessibilityRole="button"
                accessibilityLabel="Папки чатов"
                accessibilityState={{ expanded: foldersOpen }}
                style={({ pressed }) => [styles.extraRow, { opacity: pressed ? 0.7 : 1 }]}
              >
                <Ionicons name="folder-outline" size={18} color={theme.accent} />
                <Text style={[styles.extraLabel, { color: theme.textPrimary }]}>Папки чатов</Text>
                <Text style={[styles.extraHint, { color: theme.textSecondary }]}>
                  {!folders.enabled ? 'скрыты' : folders.hidden.length ? `скрыто: ${folders.hidden.length}` : 'все видны'}
                </Text>
                <Ionicons name={foldersOpen ? 'chevron-up' : 'chevron-down'} size={15} color={theme.textDisabled} />
              </Pressable>
              {foldersOpen ? (
                <View style={[styles.foldersEditor, { backgroundColor: theme.surfacePressed }]}>
                  <FolderToggle
                    icon="folder-open-outline"
                    label="Показывать папки"
                    hint="Строка фильтров над списком чатов"
                    value={folders.enabled}
                    onValueChange={(v) => {
                      haptics.tap();
                      setFoldersEnabled(v);
                    }}
                  />
                  <FolderToggle
                    icon="chatbubbles-outline"
                    label="Все"
                    hint="скрыть нельзя"
                    value
                    disabled
                  />
                  {CHAT_FOLDER_OPTIONS.map((option) => (
                    <FolderToggle
                      key={option.key}
                      icon={option.icon}
                      label={option.label}
                      value={!folders.hidden.includes(option.key)}
                      disabled={!folders.enabled}
                      onValueChange={(v) => {
                        haptics.tap();
                        setFolderVisible(option.key, v);
                      }}
                    />
                  ))}
                  <Text style={[styles.foldersNote, { color: theme.textSecondary }]}>
                    Если скрыть все папки по отдельности, строка фильтров свернётся. Настройка хранится на этом
                    устройстве и применяется сразу.
                  </Text>
                </View>
              ) : null}
            </>
          ) : null}
        </View>
      </Reanimated.View>

      {props.chips}
    </View>
  );
}

/** Строка редактора папок: иконка, подпись и круглый переключатель (как SettingsToggle). */
function FolderToggle({
  icon,
  label,
  hint,
  value,
  disabled,
  onValueChange,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  hint?: string;
  value: boolean;
  disabled?: boolean;
  onValueChange?: (v: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={disabled || !onValueChange ? undefined : () => onValueChange(!value)}
      disabled={disabled || !onValueChange}
      accessibilityRole="switch"
      accessibilityState={{ checked: value, disabled: Boolean(disabled || !onValueChange) }}
      accessibilityLabel={`${label}: ${value ? 'включено' : 'выключено'}`}
      style={({ pressed }) => [styles.folderToggleRow, { opacity: disabled ? 0.45 : pressed ? 0.7 : 1 }]}
    >
      <Ionicons name={icon} size={17} color={theme.accent} />
      <View style={styles.folderToggleText}>
        <Text numberOfLines={1} style={[styles.folderToggleLabel, { color: theme.textPrimary }]}>
          {label}
        </Text>
        {hint ? (
          <Text numberOfLines={1} style={[styles.folderToggleHint, { color: theme.textSecondary }]}>
            {hint}
          </Text>
        ) : null}
      </View>
      <View
        style={[
          styles.folderSwitch,
          {
            backgroundColor: value ? theme.accent : theme.surfacePressed,
            borderColor: value ? theme.accent : theme.line,
          },
        ]}
      >
        <View
          style={[
            styles.folderKnob,
            { backgroundColor: value ? theme.onAccent : theme.textSecondary, alignSelf: value ? 'flex-end' : 'flex-start' },
          ]}
        />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 6,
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
  // Раскрытое меню ⋯ — собственная поверхность (не фон шапки): строки меню
  // читаются поверх уезжающих под шапку чатов.
  extraInner: {
    paddingVertical: 4,
    borderWidth: 1,
    borderRadius: 16,
    overflow: 'hidden',
  },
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
  foldersEditor: { marginHorizontal: 8, marginBottom: 6, paddingHorizontal: 10, paddingTop: 4, paddingBottom: 8, borderRadius: 14 },
  folderToggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42, paddingVertical: 4 },
  folderToggleText: { flex: 1, minWidth: 0 },
  folderToggleLabel: { fontSize: 14, fontWeight: '600', flexShrink: 1, minWidth: 0 },
  folderToggleHint: { fontSize: 11.5, marginTop: 1, flexShrink: 1, minWidth: 0 },
  folderSwitch: { width: 38, height: 22, borderRadius: 999, borderWidth: 1, padding: 2, justifyContent: 'center', flexShrink: 0 },
  folderKnob: { width: 16, height: 16, borderRadius: 9 },
  foldersNote: { fontSize: 11.5, lineHeight: 16, marginTop: 4 },
});
