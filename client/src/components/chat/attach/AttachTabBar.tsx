/** Нижний навбар окна вложений: стеклянный док с анимированной активной вкладкой. */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { Glass, GLASS_FILL_DOCK } from '../../Glass';
import { useTheme } from '../../../theme/useTheme';
import { useReducedMotion } from '../../useReducedMotion';
import { motion } from '../../../theme/motion';
import type { AttachTabId } from './attachTypes';

export interface AttachTabDef {
  id: AttachTabId;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
}

export function AttachTabBar({
  tabs,
  active,
  onSelect,
  listCount,
}: {
  tabs: AttachTabDef[];
  active: AttachTabId;
  onSelect: (id: AttachTabId) => void;
  /** Сколько файлов в очереди — бейдж на вкладке «Список». */
  listCount: number;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  return (
    <Glass radius={20} fill={GLASS_FILL_DOCK} intensity={72} style={styles.dock}>
      {tabs.map((tab) => {
        const selected = tab.id === active;
        return (
          <Pressable
            key={tab.id}
            onPress={() => onSelect(tab.id)}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected }}
            style={styles.tab}
          >
            <MotiView
              animate={{ opacity: selected ? 1 : 0 }}
              transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
              style={[StyleSheet.absoluteFill, styles.pill, { backgroundColor: theme.accentSoft }]}
              pointerEvents="none"
            />
            <MotiView
              animate={{ scale: selected ? 1.08 : 0.96, translateY: selected ? -1 : 0 }}
              transition={reduced ? { type: 'timing', duration: 0 } : motion.pressSpring}
            >
              <Ionicons name={tab.icon} size={20} color={selected ? theme.accent : theme.textSecondary} />
            </MotiView>
            <Text
              numberOfLines={1}
              style={{
                color: selected ? theme.accent : theme.textSecondary,
                fontSize: 9.5,
                fontWeight: selected ? '700' : '500',
                marginTop: 1,
              }}
            >
              {tab.label}
            </Text>
            {tab.id === 'list' && listCount > 0 ? (
              <View style={[styles.badge, { backgroundColor: theme.accent }]}>
                <Text style={{ color: theme.onAccent, fontSize: 8.5, fontWeight: '800' }}>{listCount}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </Glass>
  );
}

const styles = StyleSheet.create({
  dock: {
    flexDirection: 'row',
    alignItems: 'stretch',
    padding: 5,
    marginHorizontal: 10,
    marginBottom: 10,
    minHeight: 58,
  },
  tab: { flex: 1, minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 13, gap: 1 },
  pill: { borderRadius: 13 },
  badge: {
    position: 'absolute',
    top: 3,
    right: '24%',
    minWidth: 15,
    height: 15,
    borderRadius: 8,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
