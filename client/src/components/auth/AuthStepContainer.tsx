/**
 * AuthStepContainer — общий анимированный контейнер шага.
 *
 * При смене stepKey:
 *   1) старый контент остаётся абсолютным слоем и растворяется (150 мс);
 *   2) новый контент монтируется с лёгким подъёмом и фейдом;
 *   3) высота контейнера плавно морфится к натуральной высоте нового контента
 *      (измеряется onLayout, поэтому ошибки/подсказки тоже меняют высоту мягко).
 *
 * Это даёт «перетекание» карточки между входом/регистрацией и шагами
 * восстановления пароля без прыжков и без layout-анимаций, которые на web
 * ведут себя по-разному. Всё уважает reduced-motion.
 */
import React from 'react';
import {
  StyleSheet,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Reanimated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { authMotion } from './authMotion';
import { AuthStaticContext } from './authContext';

function StepFade({
  reduced,
  children,
  onLayout,
}: {
  reduced: boolean;
  children: React.ReactNode;
  onLayout: (height: number) => void;
}) {
  const p = useSharedValue(reduced ? 1 : 0);
  React.useEffect(() => {
    p.value = reduced
      ? 1
      : withTiming(1, { duration: authMotion.stepInMs, easing: Easing.out(Easing.quad) });
  }, [p, reduced]);
  const anim = useAnimatedStyle(() => ({
    opacity: p.value,
    transform: [{ translateY: (1 - p.value) * 6 }],
  }));
  return (
    <Reanimated.View
      onLayout={(e) => onLayout(e.nativeEvent.layout.height)}
      style={anim}
    >
      {children}
    </Reanimated.View>
  );
}

export function AuthStepContainer({
  stepKey,
  children,
  style,
}: {
  stepKey: string;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const reduced = useEffectiveReduceMotion();
  const height = useSharedValue(0);
  const outP = useSharedValue(0);
  const [ready, setReady] = React.useState(false);
  const [outgoing, setOutgoing] = React.useState<{ key: string; node: React.ReactNode } | null>(null);
  const lastHeight = React.useRef(-1);
  const latest = React.useRef<{ key: string; node: React.ReactNode }>({ key: stepKey, node: children });

  // Переход между шагами: снимок старого контента для кроссфейда.
  React.useEffect(() => {
    if (latest.current.key === stepKey) return undefined;
    const old = latest.current;
    latest.current = { key: stepKey, node: children };
    if (reduced) {
      setOutgoing(null);
      return undefined;
    }
    setOutgoing(old);
    const timer = setTimeout(() => setOutgoing(null), authMotion.stepOutMs + 60);
    return () => clearTimeout(timer);
    // children намеренно не в зависимостях: эффект должен срабатывать только
    // на смену шага, иначе ввод в поле перезапускал бы таймер кроссфейда.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stepKey, reduced]);

  // Держим снимок свежим для следующего перехода.
  React.useEffect(() => {
    latest.current.node = children;
  });

  React.useEffect(() => {
    if (!outgoing) return;
    outP.value = 1;
    outP.value = withTiming(0, { duration: authMotion.stepOutMs, easing: Easing.in(Easing.quad) });
  }, [outgoing, outP]);

  const onLayout = (h: number) => {
    if (Math.abs(h - lastHeight.current) < 0.5) return;
    lastHeight.current = h;
    if (!ready) {
      height.value = h;
      setReady(true);
      return;
    }
    height.value = reduced
      ? h
      : withTiming(h, { duration: authMotion.heightMs, easing: Easing.out(Easing.cubic) });
  };

  const heightStyle = useAnimatedStyle(() => ({ height: height.value }));
  const outStyle = useAnimatedStyle(() => ({ opacity: outP.value }));

  return (
    <Reanimated.View style={[styles.clip, ready ? heightStyle : null, style]}>
      <StepFade key={stepKey} reduced={reduced} onLayout={onLayout}>
        {children}
      </StepFade>

      {outgoing ? (
        <Reanimated.View
          pointerEvents="none"
          style={[styles.outgoing, outStyle]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <AuthStaticContext.Provider value>{outgoing.node}</AuthStaticContext.Provider>
        </Reanimated.View>
      ) : null}
    </Reanimated.View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  outgoing: { position: 'absolute', top: 0, left: 0, right: 0 },
});
