/**
 * Меню «⋯» шапки списка чатов (одинаковое на телефоне и на ПК).
 *
 * Открывается плавающей карточкой у кнопки: фон страницы размывается, как в
 * меню долгого нажатия сообщения (FloatingActionOverlay), тап по пустому месту
 * закрывает. Пункты: «Папки чатов» (полный редактор папок) и «Модули».
 * «Прочитать все» и «Настройки» из меню убраны: чтение всех чатов дублирует
 * массовые операции, настройки есть в доке.
 */
import React, { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useTheme } from '../../theme/useTheme';
import { useHaptics } from '../useHaptics';
import { FloatingActionOverlay, type OverlayFrame } from './FloatingActionOverlay';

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
    const go = (frame?: OverlayFrame) => {
      setOpen(false);
      onOpenFolders(frame);
    };
    if (foldersRef.current) {
      foldersRef.current.measureInWindow((x, y, width, height) =>
        go({ x, y, width, height }),
      );
    } else {
      go();
    }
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
        <Ionicons name="ellipsis-horizontal" size={22} color={theme.textPrimary} />
      </Pressable>
      <FloatingActionOverlay
        visible={open}
        anchor={anchor}
        onClose={() => setOpen(false)}
        label="Дополнительные действия"
        backdropLabel="Закрыть дополнительные действия"
        maxWidth={260}
      >
        <View
          style={[
            styles.panel,
            { backgroundColor: theme.surface, borderColor: theme.line, ...(theme.shadow as object) },
          ]}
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
        </View>
      </FloatingActionOverlay>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexShrink: 0, zIndex: 90 },
  trigger: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  panel: {
    borderWidth: 1,
    borderRadius: 18,
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12 },
  label: { fontSize: 14, fontWeight: '600' },
});
