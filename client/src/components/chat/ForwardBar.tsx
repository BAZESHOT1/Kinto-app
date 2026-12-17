import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { PressableScale } from './PressableScale';

/**
 * Плашка над композером: превью пересылаемого сообщения с отменой.
 * Иконка глаза переключает показ отправителя, долгое нажатие открывает
 * тот же выбор отдельным меню (как раньше).
 */
export function ForwardBar({
  fromName,
  preview,
  kind = 'text',
  hidden,
  onSetHidden,
  onClose,
}: {
  fromName: string;
  preview: string;
  /** Тип содержимого: медиа-пересылка получает иконку вложения. */
  kind?: 'text' | 'media';
  hidden: boolean;
  onSetHidden: (hidden: boolean) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const [menu, setMenu] = React.useState(false);
  return (
    <>
      <Pressable
        onLongPress={() => setMenu(true)}
        delayLongPress={350}
        accessibilityRole="button"
        accessibilityLabel="Пересылаемое сообщение, долгое нажатие — настройки отправителя"
        style={[styles.wrap, { borderColor: theme.line, backgroundColor: theme.surfaceElevated }]}
      >
        <View style={[styles.stripe, { backgroundColor: theme.accent }]} />
        <View style={[styles.iconChip, { backgroundColor: theme.accentSoft }]}>
          <Ionicons name={kind === 'media' ? 'image-outline' : 'arrow-redo-outline'} size={15} color={theme.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }} numberOfLines={1}>
            {hidden ? 'Пересылка · отправитель скрыт' : `Пересылка от ${fromName}`}
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5 }} numberOfLines={1}>
            {preview}
          </Text>
        </View>
        <PressableScale
          onPress={() => onSetHidden(!hidden)}
          pressedScale={0.85}
          accessibilityRole="button"
          accessibilityLabel={hidden ? 'Показывать отправителя' : 'Скрыть отправителя'}
          hitSlop={6}
          style={styles.action}
        >
          <Ionicons name={hidden ? 'eye-off-outline' : 'eye-outline'} size={17} color={theme.textSecondary} />
        </PressableScale>
        <PressableScale
          onPress={onClose}
          pressedScale={0.85}
          accessibilityRole="button"
          accessibilityLabel="Отменить пересылку"
          hitSlop={8}
          style={styles.action}
        >
          <Ionicons name="close" size={18} color={theme.textSecondary} />
        </PressableScale>
      </Pressable>
      <Modal visible={menu} transparent animationType="fade" onRequestClose={() => setMenu(false)}>
        <Pressable style={styles.backdrop} onPress={() => setMenu(false)}>
          <Pressable
            onPress={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 340,
              borderRadius: 20,
              padding: 14,
              gap: 8,
              backgroundColor: theme.surfaceElevated,
              borderWidth: 1,
              borderColor: theme.line,
            }}
          >
            <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '800' }}>Отправитель</Text>
            {([false, true] as const).map((h) => (
              <Pressable
                key={String(h)}
                accessibilityRole="button"
                onPress={() => {
                  onSetHidden(h);
                  setMenu(false);
                }}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingVertical: 12,
                  paddingHorizontal: 10,
                  borderRadius: 12,
                  backgroundColor: pressed ? theme.surfacePressed : 'transparent',
                })}
              >
                <Ionicons name={h ? 'eye-off-outline' : 'eye-outline'} size={20} color={theme.textPrimary} />
                <Text style={{ color: theme.textPrimary, fontSize: 15, flex: 1 }}>
                  {h ? 'Скрыть отправителя' : 'Показывать отправителя'}
                </Text>
                {hidden === h ? <Ionicons name="checkmark" size={18} color={theme.accent} /> : null}
              </Pressable>
            ))}
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  wrap: {
    marginHorizontal: 10,
    marginBottom: 6,
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stripe: { width: 3, alignSelf: 'stretch', borderRadius: 2 },
  iconChip: { width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  action: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
});
