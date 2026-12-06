/** Общее для StickerView: лимит одновременно играющих анимаций и скелетон загрузки. */
import React from 'react';
import { Animated, View } from 'react-native';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';

const MAX_PLAYING = 6;
const playing = new Set<number>();
const waiters = new Set<() => void>();
let seq = 0;

/** Просит «слот» воспроизведения. Пока слотов нет (играет MAX_PLAYING) — false: показываем статичный кадр. */
export function usePlaySlot(wanted: boolean): boolean {
  const idRef = React.useRef(0);
  if (!idRef.current) idRef.current = ++seq;
  const [granted, setGranted] = React.useState(false);
  React.useEffect(() => {
    const id = idRef.current;
    const tryAcquire = () => {
      if (!wanted) return;
      if (playing.has(id)) return setGranted(true);
      if (playing.size < MAX_PLAYING) {
        playing.add(id);
        setGranted(true);
      }
    };
    if (!wanted) {
      setGranted(false);
      return undefined;
    }
    tryAcquire();
    waiters.add(tryAcquire);
    return () => {
      waiters.delete(tryAcquire);
      if (playing.delete(id)) waiters.forEach((w) => w());
      setGranted(false);
    };
  }, [wanted]);
  return wanted && granted;
}

/** Мягкая пульсирующая плашка нужного размера (без анимации при reduced motion). */
export function StickerSkeleton({ size }: { size: number }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const v = React.useRef(new Animated.Value(0.35)).current;
  React.useEffect(() => {
    if (reduced) return undefined;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 0.7, duration: 800, useNativeDriver: true }),
        Animated.timing(v, { toValue: 0.35, duration: 800, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduced, v]);
  const pad = Math.max(2, Math.round(size * 0.08));
  return (
    <View style={{ width: size, height: size, padding: pad }} accessibilityElementsHidden>
      <Animated.View style={{ flex: 1, borderRadius: Math.round(size * 0.22), backgroundColor: theme.textDisabled, opacity: reduced ? 0.3 : v }} />
    </View>
  );
}
