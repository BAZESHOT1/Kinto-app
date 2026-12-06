/** Замена заблокированного администрацией стикера/GIF: значок блокировки (в крупном размере — с подписью). */
import React from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { useStore } from '../../state/useStore';

export const BLOCKED_TEXT = 'Данный контент заблокирован администрацией Kinto за нарушение правил мессенджера';

/** hint=false — родитель сам показывает подпись по нажатию (чтобы не дублировать тост). */
export function BlockedMark({ size = 64, hint = true }: { size?: number; hint?: boolean }) {
  const theme = useTheme();
  const big = size >= 100;
  const showHint = () => useStore.getState().pushToast({ kind: 'error', message: BLOCKED_TEXT });
  const webTitle = Platform.OS === 'web' ? ({ title: BLOCKED_TEXT } as object) : {};
  const Wrap: any = !big && hint ? Pressable : View;
  return (
    <Wrap
      {...(!big && hint ? { onPress: showHint, hitSlop: 6 } : {})}
      {...webTitle}
      accessibilityRole="image"
      accessibilityLabel={BLOCKED_TEXT}
      style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', padding: big ? 8 : 0, gap: 6 }}
    >
      <Ionicons name="ban-outline" size={big ? Math.min(48, size * 0.3) : Math.max(12, size * 0.6)} color={theme.textSecondary} />
      {big ? <Text style={{ color: theme.textSecondary, fontSize: 11.5, textAlign: 'center' }} numberOfLines={5}>{BLOCKED_TEXT}</Text> : null}
    </Wrap>
  );
}
