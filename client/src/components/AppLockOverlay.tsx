/**
 * Экран блокировки приложения (PIN + биометрия) и переиспользуемый PIN-пад.
 *
 * Оверлей — чисто UI поверх AppShell: фоновая синхронизация и WS он не трогает
 * и не останавливает, просто закрывает контент от случайных взглядов и тапов.
 * Блокировка срабатывает на холодном старте и при возврате background → active
 * по истечении autoLockSec; переход active → inactive → active (iOS Control
 * Center и т.п.) блокировки не вызывает.
 */
import React from 'react';
import { AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { useTheme } from '../theme/useTheme';
import { useMotionScale } from '../theme/perf';
import { useReducedMotion } from './useReducedMotion';
import {
  authenticateWithBiometric,
  getAppLockConfig,
  getBiometricAvailability,
  getPinLockoutRemainingSec,
  isAppLocked,
  lockAppNow,
  registerFailedPinAttempt,
  unlockApp,
  useAppLockConfig,
  useAppLocked,
  verifyAppLockPin,
  type AppLockConfig,
} from '../security/appLock';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

/* ------------------------------------------------------------------ PIN-пад --- */

export interface PinPadProps {
  value: string;
  onChange: (v: string) => void;
  /** Сколько цифр ожидается: точки фиксированы, по достижении вызывается onComplete. */
  dotCount?: number;
  /** Потолок ввода, когда длина не фиксирована (установка нового PIN: 4–6). */
  maxLength?: number;
  disabled?: boolean;
  /** Увеличить, чтобы тряхнуть (неверный PIN) или мигнуть (reduced motion). */
  shakeKey?: number;
  onComplete?: (pin: string) => void;
  /** Слот в левом нижнем углу клавиатуры (кнопка биометрии на экране блокировки). */
  biometricSlot?: React.ReactNode;
}

export function PinPad({ value, onChange, dotCount, maxLength, disabled, shakeKey = 0, onComplete, biometricSlot }: PinPadProps) {
  const theme = useTheme();
  const motionScale = useMotionScale();
  const reducedMotion = useReducedMotion();
  const reduceAnim = motionScale === 0 || reducedMotion;
  const cap = dotCount ?? maxLength ?? 6;
  const dots = dotCount ?? 6;

  const shakeX = useSharedValue(0);
  const flashOpacity = useSharedValue(1);
  const prevShakeKey = React.useRef(0);
  React.useEffect(() => {
    if (!shakeKey || shakeKey === prevShakeKey.current) return;
    prevShakeKey.current = shakeKey;
    if (reduceAnim) {
      // Reduced motion: без тряски и пружин — короткая вспышка прозрачности.
      flashOpacity.value = withSequence(
        withTiming(0.3, { duration: 70 }),
        withTiming(1, { duration: 170 }),
      );
    } else {
      shakeX.value = withSequence(
        withTiming(-13, { duration: 55 }),
        withTiming(11, { duration: 60 }),
        withTiming(-7, { duration: 60 }),
        withTiming(0, { duration: 60 }),
      );
    }
  }, [shakeKey, reduceAnim, shakeX, flashOpacity]);

  const dotsStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: shakeX.value }],
    opacity: flashOpacity.value,
  }));

  // Фиксированная длина: как только набрано ровно dotCount — завершение ввода.
  const completedFor = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!dotCount || !onComplete) return;
    if (value.length === dotCount && completedFor.current !== value) {
      completedFor.current = value;
      onComplete(value);
    }
    if (value.length < dotCount) completedFor.current = null;
  }, [value, dotCount, onComplete]);

  const pressDigit = (d: string) => {
    if (disabled || value.length >= cap) return;
    onChange(value + d);
  };
  const pressBackspace = () => {
    if (disabled || !value.length) return;
    onChange(value.slice(0, -1));
  };

  const keyStyle = ({ pressed }: { pressed: boolean }) => [
    styles.key,
    { backgroundColor: theme.surfacePressed, opacity: disabled ? 0.45 : pressed ? 0.72 : 1 },
  ];

  return (
    <View style={styles.pad}>
      <Animated.View style={[styles.dots, dotsStyle]} accessibilityLabel={`Введено ${value.length} из ${dots} цифр`}>
        {Array.from({ length: dots }, (_, i) => (
          <View
            key={i}
            style={[
              styles.dot,
              { borderColor: theme.line, backgroundColor: i < value.length ? theme.accent : 'transparent' },
            ]}
          />
        ))}
      </Animated.View>
      <View style={styles.keypad}>
        {DIGITS.map((d) => (
          <Pressable
            key={d}
            onPress={() => pressDigit(d)}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={`Цифра ${d}`}
            style={keyStyle}
          >
            <Text style={[styles.keyText, { color: theme.textPrimary }]}>{d}</Text>
          </Pressable>
        ))}
        <View style={styles.key}>{biometricSlot}</View>
        <Pressable
          onPress={() => pressDigit('0')}
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel="Цифра 0"
          style={keyStyle}
        >
          <Text style={[styles.keyText, { color: theme.textPrimary }]}>0</Text>
        </Pressable>
        <Pressable
          onPress={pressBackspace}
          disabled={disabled || !value.length}
          accessibilityRole="button"
          accessibilityLabel="Стереть цифру"
          style={({ pressed }) => [styles.key, { opacity: disabled || !value.length ? 0.35 : pressed ? 0.72 : 1 }]}
        >
          <Ionicons name="backspace-outline" size={24} color={theme.textPrimary} />
        </Pressable>
      </View>
    </View>
  );
}

/* ----------------------------------------------------------- экран блокировки --- */

export function AppLockOverlay() {
  const theme = useTheme();
  const config = useAppLockConfig();
  const locked = useAppLocked();
  const [entry, setEntry] = React.useState('');
  const [shakeKey, setShakeKey] = React.useState(0);
  const [lockoutSec, setLockoutSec] = React.useState(() => getPinLockoutRemainingSec());
  const [bioAvailable, setBioAvailable] = React.useState(false);
  const [bioTypes, setBioTypes] = React.useState<number[]>([]);
  const backgroundAtRef = React.useRef<number | null>(null);
  const prevAppStateRef = React.useRef<string | null>(AppState.currentState);
  const submittingRef = React.useRef(false);

  // Холодный старт: если блокировка включена с заданным PIN — закрыты с первого кадра.
  // (Включение блокировки в настройках при уже живом AppShell этот эффект не перезапускает —
  //  открытый сеанс сразу не закрываем.)
  React.useEffect(() => {
    if (getAppLockConfig().enabled) lockAppNow();
    // только при монтировании
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Фон → передний план: время в фоне сверяем с autoLockSec. Только background → active;
  // транзиентный inactive (Control Center, шторка) метку фона не ставит и не блокирует.
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const prev = prevAppStateRef.current;
      prevAppStateRef.current = next;
      if (next === 'background') {
        backgroundAtRef.current = Date.now();
        return;
      }
      if (next === 'active' && prev === 'background') {
        const at = backgroundAtRef.current;
        backgroundAtRef.current = null;
        const cfg = getAppLockConfig();
        if (cfg.enabled && cfg.pinHash && at != null && Date.now() - at >= cfg.autoLockSec * 1000) lockAppNow();
      }
    });
    return () => sub.remove();
  }, []);

  // Доступность биометрии узнаём в момент блокировки (на web — всегда false, там только PIN).
  React.useEffect(() => {
    if (!locked) return;
    let alive = true;
    void getBiometricAvailability().then((r) => {
      if (!alive) return;
      setBioAvailable(r.available);
      setBioTypes(r.types as number[]);
    });
    return () => {
      alive = false;
    };
  }, [locked]);

  // Обратный отсчёт блокировки ввода после 5 неудач.
  React.useEffect(() => {
    if (!locked) return undefined;
    const tick = () => setLockoutSec(getPinLockoutRemainingSec());
    tick();
    const id = setInterval(tick, 400);
    return () => clearInterval(id);
  }, [locked]);

  React.useEffect(() => {
    if (!locked) {
      setEntry('');
      submittingRef.current = false;
    }
  }, [locked]);

  const submitPin = React.useCallback(async (pin: string) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      const cfg: AppLockConfig = getAppLockConfig();
      if (!cfg.enabled || !cfg.pinHash) return;
      const ok = await verifyAppLockPin(pin);
      if (ok) {
        unlockApp();
        return;
      }
      setEntry('');
      const res = registerFailedPinAttempt();
      setShakeKey((k) => k + 1);
      if (res.lockout) setLockoutSec(res.remainingSec);
    } finally {
      submittingRef.current = false;
    }
  }, []);

  const tryBiometric = React.useCallback(async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      const ok = await authenticateWithBiometric();
      if (ok) unlockApp();
      // Отмена/неуспех биометрии: остаёмся закрытыми, PIN ниже доступен. Без тряски — это не ошибка ввода.
    } finally {
      submittingRef.current = false;
    }
  }, []);

  // Физическая клавиатура на web: цифра — ввод, Backspace — стереть. Работает только на закрытом экране.
  React.useEffect(() => {
    if (!locked || Platform.OS !== 'web' || typeof document === 'undefined') return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (isAppLocked() === false) return;
      if (getPinLockoutRemainingSec() > 0) return;
      if (/^[0-9]$/.test(e.key)) {
        setEntry((v) => (v.length < (getAppLockConfig().pinLen || 4) ? v + e.key : v));
      } else if (e.key === 'Backspace') {
        setEntry((v) => v.slice(0, -1));
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [locked]);

  if (!locked || !config.enabled || !config.pinHash) return null;

  const faceOnly = bioTypes.includes(2) && !bioTypes.includes(1);
  const showBiometric = config.biometric && bioAvailable;
  const padDisabled = lockoutSec > 0;

  return (
    <View style={[StyleSheet.absoluteFill, styles.root, { backgroundColor: theme.background, zIndex: 2000, elevation: 2000 }]}>
      <View style={{ alignItems: 'center', gap: 10, paddingHorizontal: 24 }}>
        <View style={[styles.lockBadge, { backgroundColor: theme.accentSoft }]}>
          <Ionicons name="lock-closed" size={30} color={theme.accent} />
        </View>
        <Text style={{ color: theme.textPrimary, fontSize: 20, fontWeight: '800', textAlign: 'center' }}>Kinto заблокирован</Text>
        <Text style={{ color: lockoutSec > 0 ? theme.danger : theme.textSecondary, fontSize: 13.5, textAlign: 'center', lineHeight: 19 }}>
          {lockoutSec > 0
            ? `Слишком много неверных попыток. Попробуйте через ${lockoutSec} с.`
            : showBiometric
              ? 'Введите PIN-код или используйте биометрию'
              : 'Введите PIN-код'}
        </Text>
      </View>

      <PinPad
        value={entry}
        onChange={setEntry}
        dotCount={config.pinLen}
        disabled={padDisabled}
        shakeKey={shakeKey}
        onComplete={(pin) => void submitPin(pin)}
        biometricSlot={
          showBiometric && !padDisabled ? (
            <Pressable
              onPress={() => void tryBiometric()}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Разблокировать биометрией"
              style={({ pressed }) => [styles.bioBtn, { opacity: pressed ? 0.65 : 1 }]}
            >
              <Ionicons name={faceOnly ? 'scan-outline' : 'finger-print'} size={27} color={theme.accent} />
            </Pressable>
          ) : null
        }
      />

      <Text style={{ color: theme.textDisabled, fontSize: 11.5, paddingHorizontal: 32, textAlign: 'center', lineHeight: 16 }}>
        Блокировка приложения защищает только от случайного доступа к открытому приложению и не шифрует данные на
        устройстве.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { alignItems: 'center', justifyContent: 'center', gap: 22 },
  lockBadge: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  pad: { alignItems: 'center', gap: 22 },
  dots: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 16 },
  dot: { width: 13, height: 13, borderRadius: 7, borderWidth: 1.5 },
  keypad: { flexDirection: 'row', flexWrap: 'wrap', width: 248, justifyContent: 'space-between', rowGap: 12 },
  key: { width: 72, height: 64, minWidth: 48, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  keyText: { fontSize: 24, fontWeight: '600', fontVariant: ['tabular-nums'] as never },
  bioBtn: { width: 72, height: 64, alignItems: 'center', justifyContent: 'center' },
});
