import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { PressableScale } from './PressableScale';

/**
 * Плашка над композером: превью пересылаемого сообщения с отменой.
 * Долгое нажатие открывает настройку отображения отправителя.
 */
export function ForwardBar({
  fromName,
  preview,
  hidden,
  onSetHidden,
  onClose,
}: {
  fromName: string;
  preview: string;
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
        style={[styles.wrap, { borderColor: theme.line }]}
      >
        <View style={{ width: 3, alignSelf: 'stretch', borderRadius: 2, backgroundColor: theme.accent }} />
        <Ionicons name="arrow-redo-outline" size={16} color={theme.accent} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }} numberOfLines={1}>
            {hidden ? 'Пересылка · отправитель скрыт' : `Пересылка от ${fromName}`}
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5 }} numberOfLines={1}>
            {preview}
          </Text>
        </View>
        <PressableScale
          onPress={onClose}
          pressedScale={0.85}
          accessibilityRole="button"
          accessibilityLabel="Отменить пересылку"
          hitSlop={8}
          style={styles.close}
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
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  close: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
});
