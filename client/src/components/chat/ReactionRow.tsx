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
 *
 * Все анимации плашки (цвет «моей» реакции, мерцание, пружина) — Reanimated
 * на UI-потоке: раньше интерполяция цвета шла через RN Animated с
 * useNativeDriver:false, то есть на JS-потоке на каждую смену реакции.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { REACTION_STICKER_PREFIX, type StickerInfo } from '../../data/api';
import { loadStickerInfo, useStickerEpoch } from '../../data/stickers';
import { useTheme } from '../../theme/useTheme';
import { useEffectiveReduceMotion } from '../../theme/perf';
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

function ReactionChip({
  r,
  pulse,
  onPress,
  style,
  exiting = false,
}: {
  r: ReactionItem;
  pulse: number;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  /** Плашка убрана: коротко гаснет вместо мгновенного исчезновения (откат ошибки или снятие). */
  exiting?: boolean;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const scale = useSharedValue(1);
  const opacity = useSharedValue(1);
  const flash = useSharedValue(0);
  const mine = useSharedValue(r.mine ? 1 : 0);

  React.useEffect(() => {
    // Цвет фона интерполируется в ворклете: смена «моя/чужая» не трогает JS-поток.
    mine.value = reduced ? (r.mine ? 1 : 0) : withTiming(r.mine ? 1 : 0, { duration: 220 });
  }, [r.mine, mine, reduced]);

  React.useEffect(() => {
    if (reduced) {
      // Настройка могла включиться посреди пульса: гасим остатки без анимации.
      scale.value = 1;
      flash.value = 0;
      return;
    }
    if (!pulse) return;
    scale.value = 0.6;
    flash.value = 0.7;
    scale.value = withSpring(1, { damping: 9, stiffness: 320, mass: 0.7 });
    flash.value = withTiming(0, { duration: 750 });
  }, [pulse, reduced, scale, flash]);

  React.useEffect(() => {
    if (!exiting) {
      // Откат вернул реакцию раньше таймера удаления: плавно возвращаем плашку.
      opacity.value = reduced ? 1 : withTiming(1, { duration: 120 });
      return;
    }
    if (reduced) {
      opacity.value = 0;
      scale.value = 0.6;
      return;
    }
    scale.value = withTiming(0.55, { duration: 160 });
    opacity.value = withTiming(0, { duration: 160 });
  }, [exiting, reduced, opacity, scale]);

  const wrapStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }], opacity: opacity.value }));
  const chipStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(mine.value, [0, 1], [theme.surface, theme.accentSoft]),
  }));
  const flashStyle = useAnimatedStyle(() => ({ opacity: flash.value }));

  const lighter = r.mine && r.count > 1;
  return (
    // Без layout-перехода соседних плашек: он вешал layout-анимацию на каждую
    // реакцию в списке сообщений. Пульс новой реакции остаётся (UI-поток).
    <Reanimated.View style={wrapStyle}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole="button"
        accessibilityLabel={`Реакция ${r.emoji.startsWith(REACTION_STICKER_PREFIX) ? 'стикер' : r.emoji}, ${r.count}`}
        accessibilityHint="Показать, кто отреагировал"
      >
        <Reanimated.View style={[styles.reaction, style, chipStyle, { borderColor: r.mine ? theme.accent : theme.line }]}>
          {lighter ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: 9, backgroundColor: theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.55)' }]} /> : null}
          <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: 9, backgroundColor: FLASH }, flashStyle]} />
          <ReactionGlyph emoji={r.emoji} playOnce={pulse > 0} />
          <Text style={{ fontSize: 11.5, fontWeight: '700', color: r.mine ? theme.accent : theme.textSecondary }}>{r.count}</Text>
        </Reanimated.View>
      </Pressable>
    </Reanimated.View>
  );
}

export function ReactionRow({ reactions, align, onPress }: { reactions: ReactionItem[]; align: 'flex-start' | 'flex-end'; onPress?: (emoji: string) => void }) {
  // Одна реакция на пользователя (правило Hub): у легаси-данных «моих» чипсов
  // могло быть несколько — подсвечиваем только первый, чтобы ряд не врал.
  const items = React.useMemo(() => {
    let mineSeen = false;
    return reactions.map((r) => {
      if (!r.mine) return r;
      if (mineSeen) return { ...r, mine: false };
      mineSeen = true;
      return r;
    });
  }, [reactions]);
  const reduced = useEffectiveReduceMotion();
  const prev = React.useRef<Map<string, ReactionItem> | null>(null);
  const [pulses, setPulses] = React.useState<Record<string, number>>({});
  const tick = React.useRef(0);
  React.useEffect(() => {
    const before = prev.current;
    if (before) {
      const add: Record<string, number> = {};
      for (const r of items) {
        const o = before.get(r.emoji);
        if (!o || r.count > o.count || (r.mine && !o.mine)) add[r.emoji] = ++tick.current;
      }
      if (Object.keys(add).length) setPulses((p) => ({ ...p, ...add }));
    }
    prev.current = new Map(items.map((r) => [r.emoji, r]));
  }, [items]);

  // Исчезающие плашки доживают 220 мс с анимацией затухания: оптимистичная
  // реакция, откатившаяся по ошибке, не пропадает рывком.
  const [exiting, setExiting] = React.useState<ReactionItem[]>([]);
  const exitTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevItems = React.useRef<ReactionItem[]>(items);
  React.useEffect(() => {
    const before = prevItems.current;
    prevItems.current = items;
    if (reduced) {
      setExiting([]);
      return;
    }
    const currentKeys = new Set(items.map((r) => r.emoji));
    const gone = before.filter((r) => !currentKeys.has(r.emoji));
    if (!gone.length) return;
    const goneKeys = new Set(gone.map((r) => r.emoji));
    setExiting((prevList) => [...prevList.filter((r) => !goneKeys.has(r.emoji) && !currentKeys.has(r.emoji)), ...gone]);
    if (exitTimer.current) clearTimeout(exitTimer.current);
    exitTimer.current = setTimeout(() => {
      exitTimer.current = null;
      setExiting([]);
    }, 220);
  }, [items, reduced]);
  React.useEffect(
    () => () => {
      if (exitTimer.current) clearTimeout(exitTimer.current);
    },
    [],
  );
  const shown = [...items, ...exiting.filter((e) => !items.some((r) => r.emoji === e.emoji))];
  return (
    <View style={[styles.row, { justifyContent: align }]}>
      {shown.map((r) => {
        const isExiting = !items.some((i) => i.emoji === r.emoji);
        return (
          <ReactionChip
            key={r.emoji}
            r={r}
            pulse={pulses[r.emoji] ?? 0}
            exiting={isExiting}
            onPress={onPress && !isExiting ? () => onPress(r.emoji) : undefined}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 3, paddingHorizontal: 2 },
  reaction: { flexDirection: 'row', alignItems: 'center', gap: 3, borderWidth: 1, borderRadius: 10, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden', minHeight: 24 },
});
