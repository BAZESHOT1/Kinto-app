import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';

import { PressableScale } from './PressableScale';
import { useReducedMotion } from '../useReducedMotion';
import { motion } from '../../theme/motion';

/**
 * Кнопка «вниз» с бейджем новых сообщений; видна, когда пользователь не внизу.
 * Остаётся смонтированной и анимируется в обе стороны (появление и исчезновение),
 * в скрытом виде не принимает касания и недоступна скринридерам.
 */
export function ScrollToBottom({ visible, count, onPress, bottomOffset = 0 }: { visible: boolean; count: number; onPress: () => void; bottomOffset?: number }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  return (
    <MotiView
      animate={{
        opacity: visible ? 1 : 0,
        scale: visible || reduced ? 1 : 0.7,
        translateY: visible || reduced ? 0 : 8,
      }}
      transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
      pointerEvents={visible ? 'auto' : 'none'}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!visible}
      style={[styles.wrap, { bottom: 14 + bottomOffset }]}
    >
      <PressableScale
        pressedScale={0.9}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={count > 0 ? `Вниз, новых сообщений: ${count}` : 'Вниз'}
        style={({ pressed }) => [styles.btn, { backgroundColor: theme.surfaceElevated, borderColor: theme.line, opacity: pressed ? 0.8 : 1 }]}
      >
        <Ionicons name="chevron-down" size={20} color={theme.accent} />
        {count > 0 ? (
          <View style={[styles.badge, { backgroundColor: theme.accent }]}>
            <Text style={{ color: theme.onAccent, fontSize: 10.5, fontWeight: '800' }}>{count > 99 ? '99+' : count}</Text>
          </View>
        ) : null}
      </PressableScale>
    </MotiView>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', right: 14, bottom: 14, zIndex: 20 },
  btn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  badge: {
    position: 'absolute',
    top: -3,
    right: -4,
    minWidth: 19,
    height: 19,
    borderRadius: 10,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
