/** Окно выбора эмодзи (любого из набора): категории + поиск. Используется для ассоциации стикера. */
import React from 'react';
import { Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { MotiView } from 'moti';
import { EMOJI_CATEGORIES, searchEmoji } from '../../data/emoji';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { motion } from '../../theme/motion';

export function EmojiPickerModal({ visible, current, onPick, onClose }: { visible: boolean; current?: string; onPick: (emoji: string) => void; onClose: () => void }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [cat, setCat] = React.useState(EMOJI_CATEGORIES[0].id);
  const [q, setQ] = React.useState('');
  const found = q.trim() ? searchEmoji(q) : null;
  const items = found ?? EMOJI_CATEGORIES.find((c) => c.id === cat)?.items ?? [];
  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: theme.overlay, alignItems: 'center', justifyContent: 'center', padding: 20 }} onPress={onClose}>
        <MotiView
          from={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, translateY: 10 }}
          animate={{ opacity: 1, scale: 1, translateY: 0 }}
          transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
          style={{ width: '100%', maxWidth: 400, maxHeight: '80%', borderRadius: 22, borderWidth: 1, borderColor: theme.glassBorder, backgroundColor: theme.dark ? 'rgba(20,28,42,0.97)' : 'rgba(255,255,255,0.99)', padding: 14, gap: 10 }}
        >
          <Pressable onPress={() => undefined} style={{ gap: 10 }}>
            <Text style={{ color: theme.textPrimary, fontWeight: '800', fontSize: 16 }}>Эмодзи-ассоциация{current ? `  ${current}` : ''}</Text>
            <TextInput value={q} onChangeText={setQ} placeholder="Поиск: кот, love, огонь…" placeholderTextColor={theme.textDisabled} style={{ height: 40, borderRadius: 12, borderWidth: 1, borderColor: theme.line, paddingHorizontal: 12, color: theme.textPrimary, backgroundColor: theme.surface }} />
            {!found ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {EMOJI_CATEGORIES.map((c) => (
                  <Pressable key={c.id} onPress={() => setCat(c.id)} accessibilityLabel={c.label} style={{ width: 38, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: c.id === cat ? theme.accentSoft : 'transparent' }}>
                    <Text style={{ fontSize: 20 }}>{c.icon}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}
            <ScrollView style={{ maxHeight: 280 }} contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {items.map((e) => (
                <Pressable key={e} onPress={() => { onPick(e); onClose(); }} style={({ pressed }) => ({ width: '12.5%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: pressed || e === current ? theme.accentSoft : 'transparent' })}>
                  <Text style={{ fontSize: 24 }}>{e}</Text>
                </Pressable>
              ))}
              {!items.length ? <Text style={{ color: theme.textDisabled, padding: 8 }}>Ничего не найдено</Text> : null}
            </ScrollView>
          </Pressable>
        </MotiView>
      </Pressable>
    </Modal>
  );
}
