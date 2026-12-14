/**
 * Реакции под сообщением (эмодзи и стикеры).
 * Новая/добавленная реакция появляется пружиной и коротко мерцает оранжевым фоном; стикер-реакция с анимацией
 * проигрывается один раз. Если у реакции несколько отметок, фон моей чуть светлее, чем у чужих.
 * Единственная реакция при снятии просто исчезает.
 *
 * Тап по плашке открывает лист «кто отреагировал» (ReactorsSheet), а НЕ
 * переключает реакцию: свою реакцию ставят/снимают пиккером по долгому
 * нажатию и двойным тапом (❤️) — так тап больше не снимает случайно свою
 * отметку при попытке посмотреть, кто ещё отреагировал.
 */
import React from 'react';
import { Animated, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { REACTION_STICKER_PREFIX, type StickerInfo } from '../../data/api';
import { loadStickerInfo, useStickerEpoch } from '../../data/stickers';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { StickerView } from '../stickers/StickerView';

export interface ReactionItem { emoji: string; count: number; mine: boolean }

const FLASH = '#FF8A00';

export function ReactionGlyph({ emoji, playOnce }: { emoji: string; playOnce: boolean }) {
  const theme = useTheme();
  const [st, setSt] = React.useState<StickerInfo | null>(null);
  const [failed, setFailed] = React.useState(false);
  const isSticker = emoji.startsWith(REACTION_STICKER_PREFIX);
  const epoch = useStickerEpoch();
  React.useEffect(() => {
    if (!isSticker) return;
    let alive = true;
    void loadStickerInfo(emoji.slice(REACTION_STICKER_PREFIX.length)).then((s) => alive && setSt(s)).catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [emoji, isSticker, epoch]);
  if (!isSticker) return <Text style={{ fontSize: 12.5 }}>{emoji}</Text>;
  if (st) return <StickerView sticker={st} size={20} playOnce={playOnce} />;
  return failed ? <Ionicons name="ban-outline" size={14} color={theme.textSecondary} /> : <View style={{ width: 20, height: 20 }} />;
}

function ReactionChip({ r, pulse, onPress, style }: { r: ReactionItem; pulse: number; onPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const scale = React.useRef(new Animated.Value(1)).current;
  const flash = React.useRef(new Animated.Value(0)).current;
  const mineAnim = React.useRef(new Animated.Value(r.mine ? 1 : 0)).current;
  const first = React.useRef(true);

  React.useEffect(() => {
    Animated.timing(mineAnim, { toValue: r.mine ? 1 : 0, duration: reduced ? 0 : 220, useNativeDriver: false }).start();
  }, [r.mine, mineAnim, reduced]);

  React.useEffect(() => {
    if (!pulse) return;
    if (reduced) return;
    scale.setValue(0.6);
    flash.setValue(0.7);
    Animated.parallel([
      Animated.spring(scale, { toValue: 1, damping: 9, stiffness: 320, mass: 0.7, useNativeDriver: true }),
      Animated.timing(flash, { toValue: 0, duration: 750, useNativeDriver: true }),
    ]).start();
    first.current = false;
  }, [pulse, reduced, scale, flash]);

  const bg = mineAnim.interpolate({ inputRange: [0, 1], outputRange: [theme.surface, theme.accentSoft] });
  const lighter = r.mine && r.count > 1;
  return (
    <Animated.View style={{ transform: [{ scale }] }}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole="button"
        accessibilityLabel={`Реакция ${r.emoji.startsWith(REACTION_STICKER_PREFIX) ? 'стикер' : r.emoji}, ${r.count}`}
        accessibilityHint="Показать, кто отреагировал"
      >
        <Animated.View style={[styles.reaction, style, { backgroundColor: bg, borderColor: r.mine ? theme.accent : theme.line }]}>
          {lighter ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: 9, backgroundColor: theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.55)' }]} /> : null}
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: 9, backgroundColor: FLASH, opacity: flash }]} />
          <ReactionGlyph emoji={r.emoji} playOnce={pulse > 0} />
          <Text style={{ fontSize: 11.5, fontWeight: '700', color: r.mine ? theme.accent : theme.textSecondary }}>{r.count}</Text>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

export function ReactionRow({ reactions, align, onPress }: { reactions: ReactionItem[]; align: 'flex-start' | 'flex-end'; onPress?: (emoji: string) => void }) {
  const prev = React.useRef<Map<string, ReactionItem> | null>(null);
  const [pulses, setPulses] = React.useState<Record<string, number>>({});
  const tick = React.useRef(0);
  React.useEffect(() => {
    const before = prev.current;
    if (before) {
      const add: Record<string, number> = {};
      for (const r of reactions) {
        const o = before.get(r.emoji);
        if (!o || r.count > o.count || (r.mine && !o.mine)) add[r.emoji] = ++tick.current;
      }
      if (Object.keys(add).length) setPulses((p) => ({ ...p, ...add }));
    }
    prev.current = new Map(reactions.map((r) => [r.emoji, r]));
  }, [reactions]);
  return (
    <View style={[styles.row, { justifyContent: align }]}>
      {reactions.map((r) => <ReactionChip key={r.emoji} r={r} pulse={pulses[r.emoji] ?? 0} onPress={onPress ? () => onPress(r.emoji) : undefined} />)}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 3, paddingHorizontal: 2 },
  reaction: { flexDirection: 'row', alignItems: 'center', gap: 3, borderWidth: 1, borderRadius: 10, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden', minHeight: 24 },
});
