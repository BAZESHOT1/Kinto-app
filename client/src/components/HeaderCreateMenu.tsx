/**
 * Компактная кнопка «+» в шапке списка чатов.
 * Тап раскрывает стеклянное меню: личный чат, группа, канал.
 * Работает одинаково на ПК и смартфонах, не перекрывает контент снизу.
 */
import React from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { router } from 'expo-router';
import { useTheme } from '../theme/useTheme';
import { useHaptics } from './useHaptics';
import { useReducedMotion } from './useReducedMotion';
import { PressableScale } from './chat/PressableScale';
import { motion } from '../theme/motion';
import { Glass, GLASS_FILL_BUTTON, GLASS_FILL_DOCK } from './Glass';
import { useIsWide } from '../theme/useIsWide';

/** Ширина карточки меню и минимальный отступ от краёв окна. */
const MENU_W = 268;
const EDGE = 12;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

const ACTIONS = [
  { key: 'direct', label: 'Личный чат', hint: 'Написать человеку', icon: 'chatbubbles-outline' as const, href: '/compose?mode=direct' },
  { key: 'group', label: 'Группа', hint: 'Несколько участников', icon: 'people-outline' as const, href: '/compose?mode=group' },
  { key: 'channel', label: 'Канал', hint: 'Публикации для подписчиков', icon: 'megaphone-outline' as const, href: '/compose?mode=channel' },
];

export function HeaderCreateMenu() {
  const theme = useTheme();
  const haptics = useHaptics();
  const reduced = useReducedMotion();
  const [open, setOpen] = React.useState(false);
  const wide = useIsWide();
  const size = wide ? 48 : 38;
  const rad = 14;
  const fabRef = React.useRef<View>(null);
  // Прямоугольник кнопки «+» в координатах окна: меню выравнивается по нему, а
  // не по краю экрана (на ПК «+» живёт в левой панели списка, далеко от края).
  const [anchor, setAnchor] = React.useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const { width: windowW, height: windowH } = useWindowDimensions();

  const menuW = Math.min(MENU_W, Math.max(0, windowW - EDGE * 2));
  // Правый край карточки совпадает с правым краем кнопки, затем зажимается в окно.
  const menuLeft = anchor
    ? clamp(anchor.x + anchor.width - menuW, EDGE, Math.max(EDGE, windowW - EDGE - menuW))
    : Math.max(EDGE, windowW - 16 - menuW);
  const menuTop = anchor ? Math.max(EDGE, anchor.y + anchor.height + 8) : 64;
  // Высота ограничена окном: на низком экране пункты прокручиваются, а не уезжают за край.
  const menuMaxH = Math.max(0, windowH - EDGE - menuTop);

  return (
    <>
      <View
        ref={fabRef}
        collapsable={false}
        style={{ marginLeft: wide ? 10 : 0 }}
      >
      <PressableScale
        pressedScale={0.92}
        onPress={() => {
          haptics.tap();
          // Замер только при открытии: при закрытии прямоугольник уже не нужен.
          if (!open) {
            fabRef.current?.measureInWindow((x, y, width, height) => {
              setAnchor({ x, y, width, height });
            });
          }
          setOpen((v) => !v);
        }}
        accessibilityRole="button"
        accessibilityLabel={open ? 'Закрыть меню создания' : 'Создать чат, группу или канал'}
        style={({ pressed }) => [
          styles.fab,
          { width: size, height: size, borderRadius: rad },
          {
            backgroundColor: 'transparent',
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <Glass
          radius={rad}
          fill={GLASS_FILL_BUTTON}
          priority="low"
          pointerEvents="none"
          style={StyleSheet.absoluteFill}
        />
        <MotiView
          animate={{ rotate: open ? '135deg' : '0deg' }}
          transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
        >
          <Ionicons name="add" size={wide ? 28 : 22} color={theme.dark ? '#FFFFFF' : theme.textPrimary} />
        </MotiView>
      </PressableScale>
      </View>

      <Modal visible={open} transparent animationType="none" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel="Закрыть меню создания">
          <MotiView
            from={{ opacity: 0, translateY: reduced ? 0 : -10, scale: reduced ? 1 : 0.96 }}
            animate={{ opacity: 1, translateY: 0, scale: 1 }}
            transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
            style={[
              styles.menu,
              {
                borderColor: theme.glassBorder,
                left: menuLeft,
                top: menuTop,
                maxHeight: menuMaxH,
                width: menuW,
              },
              theme.shadow,
            ]}
          >
            <Glass radius={18} fill={GLASS_FILL_DOCK} priority="high" pointerEvents="none" style={StyleSheet.absoluteFill} />
            <ScrollView
              bounces={false}
              showsVerticalScrollIndicator={false}
              style={{ flexGrow: 0, flexShrink: 1 }}
              contentContainerStyle={{ gap: 2 }}
            >
            {ACTIONS.map((action, index) => (
              <MotiView
                key={action.key}
                from={{ opacity: 0, translateX: reduced ? 0 : 12 }}
                animate={{ opacity: 1, translateX: 0 }}
                transition={
                  reduced
                    ? { type: 'timing', duration: 0 }
                    : {
                        damping: motion.spring.damping,
                        stiffness: motion.spring.stiffness,
                        mass: motion.spring.mass,
                        delay: index * motion.staggerStepMs,
                      }
                }
              >
                <Pressable
                  onPress={() => {
                    haptics.tap();
                    setOpen(false);
                    router.push(action.href as never);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Создать: ${action.label}`}
                  style={({ pressed }) => [styles.item, { backgroundColor: pressed ? theme.surfacePressed : 'transparent' }]}
                >
                  <View style={[styles.iconWrap, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name={action.icon} size={18} color={theme.accent} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }}>{action.label}</Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }}>{action.hint}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={14} color={theme.textDisabled} />
                </Pressable>
              </MotiView>
            ))}
            </ScrollView>
          </MotiView>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  fab: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.16)' },
  menu: {
    position: 'absolute',
    borderRadius: 18,
    borderWidth: 1,
    padding: 6,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 8,
    paddingVertical: 9,
    borderRadius: 12,
  },
  iconWrap: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
});
