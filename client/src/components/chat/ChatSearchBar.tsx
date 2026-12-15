import React from 'react';
import { BackHandler, Platform, StyleSheet, Text, TextInput } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Reanimated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { PressableScale } from './PressableScale';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';
import { motion, useMotionScale } from '../../theme/motion';

/**
 * Плавающая пилюля поиска по чату под шапкой: счётчик совпадений и переход ↑/↓.
 * Оверлей (хост ставит её абсолютно под шапкой) — список не двигается.
 * Компонент остаётся смонтированным и при закрытом поиске (`open=false`):
 * так закрытие успевает проиграть выходную анимацию, а фокус/клавиатура
 * снимаются эффектом по `open`, а не размонтированием поля.
 */
export function ChatSearchBar({
  value,
  onChange,
  count,
  currentIndex,
  searchingOlder = false,
  onPrev,
  onNext,
  onClose,
  open = true,
}: {
  value: string;
  onChange: (t: string) => void;
  count: number;
  /** 0-based индекс текущего совпадения, -1 если нет. */
  currentIndex: number;
  /** Экран ещё догружает старые страницы — «ничего не найдено» рано. */
  searchingOlder?: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  /** Поиск открыт. Закрытый слой невидим, не принимает касания и недоступен AT. */
  open?: boolean;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const motionScale = useMotionScale();
  const inputRef = React.useRef<TextInput>(null);

  // Slide-down + fade на пружине; reduced-motion/облегчённый режим — мгновенно.
  const progress = useSharedValue(open ? 1 : 0);
  React.useEffect(() => {
    if (reduced || motionScale === 0) {
      progress.value = open ? 1 : 0;
      return;
    }
    progress.value = withSpring(open ? 1 : 0, {
      damping: motion.softSpring.damping,
      stiffness: motion.softSpring.stiffness,
      mass: motion.softSpring.mass,
      overshootClamping: true,
    });
  }, [open, reduced, motionScale, progress]);
  const enterStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * -14 },
      { scale: 0.97 + progress.value * 0.03 },
    ],
  }));

  // Открытие — фокус в поле (как раньше, с короткой задержкой под анимацию);
  // закрытие — blur, иначе клавиатура остаётся висеть над закрытой пилюлей.
  React.useEffect(() => {
    if (!open) {
      inputRef.current?.blur();
      return undefined;
    }
    const t = setTimeout(() => inputRef.current?.focus(), reduced ? 0 : 180);
    return () => clearTimeout(t);
  }, [open, reduced]);

  // Аппаратный «назад» при открытом поиске закрывает поиск (с восстановлением
  // позиции ленты — это решает onClose вызывающего), а не выходит из чата.
  React.useEffect(() => {
    if (!open || Platform.OS === 'web') return undefined;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [open, onClose]);

  // Web-клавиатура: Enter — следующее совпадение, Shift+Enter/↑ — предыдущее,
  // ↓ — следующее, Esc — закрыть. На нативе Enter обрабатывает onSubmitEditing.
  const handleKeyPress = (e: { nativeEvent: unknown; preventDefault?: () => void }) => {
    if (Platform.OS !== 'web') return;
    const ne = e.nativeEvent as { key?: string; shiftKey?: boolean };
    if (ne.key === 'Enter') {
      e.preventDefault?.();
      if (ne.shiftKey) onPrev();
      else onNext();
    } else if (ne.key === 'ArrowUp') {
      e.preventDefault?.();
      onPrev();
    } else if (ne.key === 'ArrowDown') {
      e.preventDefault?.();
      onNext();
    } else if (ne.key === 'Escape') {
      onClose();
    }
  };

  // Одна кнопка × в два шага (как очистка в iOS-поле поиска): с текстом —
  // очистить запрос, с пустым — закрыть поиск прежним путём (onClose).
  const trailingPress = () => {
    if (value) onChange('');
    else onClose();
  };

  return (
    <Reanimated.View
      style={[styles.wrap, enterStyle]}
      pointerEvents={open ? 'auto' : 'none'}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
    >
      <Glass radius={24} fill={GLASS_FILL_BUTTON} intensity={72} style={styles.bar}>
        <Ionicons name="search" size={17} color={theme.textSecondary} />
        <TextInput
          ref={inputRef}
          value={value}
          onChangeText={onChange}
          placeholder="Поиск по сообщениям"
          placeholderTextColor={theme.textDisabled}
          accessibilityLabel="Поиск по чату"
          style={[styles.input, { color: theme.textPrimary }]}
          returnKeyType="search"
          blurOnSubmit={false}
          onSubmitEditing={() => onNext()}
          onKeyPress={handleKeyPress}
        />
        {value.trim() ? (
          <Text style={{ color: count ? theme.accent : theme.textDisabled, fontSize: 12, fontWeight: '600' }}>
            {count ? `${Math.max(0, currentIndex) + 1} из ${count}` : '0 из 0'}
          </Text>
        ) : null}
        <PressableScale pressedScale={0.88} onPress={onPrev} disabled={count === 0} accessibilityRole="button" accessibilityLabel="Предыдущее совпадение" hitSlop={6} style={styles.navBtn}>
          <Ionicons name="chevron-up" size={18} color={count ? theme.textSecondary : theme.textDisabled} />
        </PressableScale>
        <PressableScale pressedScale={0.88} onPress={onNext} disabled={count === 0} accessibilityRole="button" accessibilityLabel="Следующее совпадение" hitSlop={6} style={styles.navBtn}>
          <Ionicons name="chevron-down" size={18} color={count ? theme.textSecondary : theme.textDisabled} />
        </PressableScale>
        <PressableScale
          pressedScale={0.88}
          onPress={trailingPress}
          accessibilityRole="button"
          accessibilityLabel={value ? 'Очистить поиск' : 'Закрыть поиск'}
          hitSlop={6}
          style={styles.navBtn}
        >
          <Ionicons name="close" size={18} color={theme.textSecondary} />
        </PressableScale>
      </Glass>
      {value.trim() ? (
        <Text style={{ color: count || searchingOlder ? theme.textSecondary : theme.warning, fontSize: 11.5, paddingHorizontal: 4, marginTop: 4 }}>
          {count ? `${count} найдено` : searchingOlder ? 'Ищем в более старых сообщениях…' : 'Ничего не найдено'}
        </Text>
      ) : null}
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 10 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, minHeight: 48 },
  input: { flex: 1, fontSize: 14.5, paddingVertical: 8 },
  navBtn: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
});
