/**
 * Меню «⋯» шапки списка чатов (одинаковое на телефоне и на ПК).
 *
 * Открывается плавающей карточкой у кнопки: фон страницы затемняется
 * (без размытия), тап по пустому месту закрывает. Пункты: «Папки чатов»
 * (полный редактор папок) и «Модули».
 * «Прочитать все» и «Настройки» из меню убраны: чтение всех чатов дублирует
 * массовые операции, настройки есть в доке.
 */
import React, { useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useTheme } from '../../theme/useTheme';
import { useHaptics } from '../useHaptics';
import { FloatingActionOverlay, OVERLAY_CARD, type OverlayFrame } from './FloatingActionOverlay';
import { Glass, GLASS_FILL_BUTTON, GLASS_FILL_DOCK } from '../Glass';

export function ChatsHeaderMenu({
  onOpenFolders,
}: {
  /** Открыть редактор папок; якорь — строка «Папки чатов», чтобы карточка выросла рядом с ней. */
  onOpenFolders: (anchor?: OverlayFrame) => void;
}) {
  const theme = useTheme();
  const haptics = useHaptics();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<OverlayFrame | null>(null);
  const triggerRef = useRef<View>(null);
  const foldersRef = useRef<View>(null);

  // Отложенное открытие папок: на iOS нельзя показывать второй Modal, пока
  // первый ещё уезжает (два UIKit-презента подряд → зависание). Копим якорь в
  // pendingRef и открываем после onDismiss меню; таймер страхует, если
  // onDismiss/measureInWindow не придут (Platform без onDismiss — Android/web).
  const pendingRef = useRef<OverlayFrame | null | undefined>(undefined);
  const dismissedRef = useRef(true);
  const openedRef = useRef(false);
  const fallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushPending = () => {
    const pending = pendingRef.current;
    if (pending === undefined || openedRef.current) return;
    openedRef.current = true;
    pendingRef.current = undefined;
    if (fallbackTimer.current) {
      clearTimeout(fallbackTimer.current);
      fallbackTimer.current = null;
    }
    onOpenFolders(pending ?? undefined);
  };

  const toggle = () => {
    haptics.tap();
    if (!open) {
      triggerRef.current?.measureInWindow((x, y, width, height) =>
        setAnchor({ x, y, width, height }),
      );
    }
    setOpen((v) => !v);
  };

  const openFolders = () => {
    haptics.tap();
    // Клавиатура поиска под меню не должна висеть над новой Modal: на iOS
    // смена первого респондера во время презентации даёт зависание.
    Keyboard.dismiss();
    dismissedRef.current = false;
    openedRef.current = false;
    const request = (frame?: OverlayFrame) => {
      if (pendingRef.current !== undefined || openedRef.current) return;
      pendingRef.current = frame ?? null;
      // iOS ждёт onDismiss; если меню уже снято (или платформа без onDismiss),
      // открываем сразу.
      if (dismissedRef.current || Platform.OS !== 'ios') flushPending();
    };
    if (foldersRef.current) {
      foldersRef.current.measureInWindow((x, y, width, height) =>
        request({ x, y, width, height }),
      );
    } else {
      request();
    }
    setOpen(false);
    // measureInWindow мог не вызвать колбэк (вью внутри скрываемого Modal):
    // тогда через короткую паузу открываем без якоря, а не молчим навсегда.
    if (fallbackTimer.current) clearTimeout(fallbackTimer.current);
    fallbackTimer.current = setTimeout(() => {
      fallbackTimer.current = null;
      if (pendingRef.current === undefined) request();
      if (dismissedRef.current || Platform.OS !== 'ios') flushPending();
    }, 450);
    // iOS: onDismiss не пришёл (сломанный презентационный цикл) — не держим
    // пользователя в неведении, открываем к этому времени в любом случае.
    setTimeout(() => {
      if (Platform.OS !== 'ios') return;
      request();
      flushPending();
    }, 1200);
  };

  const handleDismiss = () => {
    dismissedRef.current = true;
    flushPending();
  };

  return (
    <View style={styles.wrap}>
      <Pressable
        ref={triggerRef}
        onPress={toggle}
        accessibilityRole="button"
        accessibilityLabel={open ? 'Закрыть дополнительные действия' : 'Дополнительные действия'}
        accessibilityState={{ expanded: open }}
        hitSlop={4}
        style={({ pressed }) => [styles.trigger, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Glass radius={20} fill={GLASS_FILL_BUTTON} pointerEvents="none" style={StyleSheet.absoluteFill} />
        <Ionicons name="ellipsis-horizontal" size={22} color={theme.textPrimary} />
      </Pressable>
      <FloatingActionOverlay
        visible={open}
        anchor={anchor}
        onClose={() => setOpen(false)}
        onDismiss={handleDismiss}
        label="Дополнительные действия"
        backdropLabel="Закрыть дополнительные действия"
        maxWidth={260}
        // Без размытия фона: под меню остаётся только затемняющий скрим,
        // карточка меню по-прежнему всплывает пружиной.
        backdropBlur={false}
      >
        {/* Карточка меню — та же стеклянная поверхность, что у дока: на iOS 26
            это нативный UIGlassEffect (KlintoGlass), ниже — обычное размытие.
            Появление анимирует FloatingActionOverlay пружиной. */}
        {/* Тень снаружи Glass: у стеклянной поверхности overflow hidden,
            и собственная тень на ней не рисовалась бы на iOS. */}
        <View style={[styles.panelShadow, theme.shadow]}>
        <Glass
          radius={OVERLAY_CARD.radius}
          fill={GLASS_FILL_DOCK}
          style={[styles.panel, { padding: OVERLAY_CARD.padding }]}
        >
          <Pressable
            ref={foldersRef}
            onPress={openFolders}
            accessibilityRole="button"
            accessibilityLabel="Папки чатов"
            style={({ pressed }) => [styles.row, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons name="folder-outline" size={18} color={theme.accent} />
            <Text style={[styles.label, { color: theme.textPrimary }]}>Папки чатов</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              haptics.tap();
              setOpen(false);
              router.push('/modules' as never);
            }}
            accessibilityRole="button"
            accessibilityLabel="Модули"
            style={({ pressed }) => [styles.row, { opacity: pressed ? 0.7 : 1 }]}
          >
            <Ionicons name="hardware-chip-outline" size={18} color={theme.accent} />
            <Text style={[styles.label, { color: theme.textPrimary }]}>Модули</Text>
          </Pressable>
        </Glass>
        </View>
      </FloatingActionOverlay>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexShrink: 0, zIndex: 90 },
  trigger: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  panelShadow: { borderRadius: OVERLAY_CARD.radius },
  panel: {
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12 },
  label: { fontSize: 14, fontWeight: '600' },
});
