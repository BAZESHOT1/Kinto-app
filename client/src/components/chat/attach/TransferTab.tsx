/**
 * Вкладка «Перевод»: создание Koin-чека в чате.
 * Сумма вводится в KOIN (десятичная) и уходит в милиях; для групп/каналов
 * доступен шаг активаций 1..50. Отправка — api.koinCreateCheck, ошибки
 * переводятся в понятный текст через koinErrorText.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../../theme/useTheme';
import { useReducedMotion } from '../../useReducedMotion';
import { motion } from '../../../theme/motion';
import { useStore } from '../../../state/useStore';
import { api, formatKoin, koinErrorText, parseKoinToMilli } from '../../../data/api';
import type { AttachChatType } from './attachTypes';
import { LottieLoader } from '../../lottie/LottieLoader';

const MAX_ACTIVATIONS = 10; // = MAX_CHECK_ACTIVATIONS �� Hub

export function TransferTab({
  chatType,
  onClose,
}: {
  chatType: AttachChatType;
  onClose: () => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const multi = chatType === 'group' || chatType === 'channel';

  const [amount, setAmount] = React.useState('');
  const [text, setText] = React.useState('');
  const [activations, setActivations] = React.useState(1);
  const [balance, setBalance] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    let alive = true;
    api
      .koinMe()
      .then((me) => {
        if (alive) setBalance(me.balanceMilli ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const milli = parseKoinToMilli(amount);
  const effectiveActivations = multi ? activations : 1;
  const totalMilli = milli != null ? milli * effectiveActivations : null;
  const tooMuch =
    totalMilli != null && balance != null && (!Number.isSafeInteger(totalMilli) || totalMilli > balance);
  const valid = milli != null && milli > 0 && !tooMuch && !busy;

  const submit = async () => {
    if (!valid || milli == null) return;
    setBusy(true);
    setError('');
    try {
      await api.koinCreateCheck({
        amountMilli: milli,
        text: text.trim() || undefined,
        ...(multi ? { activations } : {}),
      });
      useStore.getState().pushToast({ kind: 'success', message: 'Чек отправлен' });
      onClose();
    } catch (e) {
      const message = koinErrorText(e);
      setError(message);
      useStore.getState().pushToast({ kind: 'error', message });
    } finally {
      setBusy(false);
    }
  };

  const hint = multi
    ? activations <= 1
      ? 'Чек активирует один участник — кто первый, тот и получит.'
      : `Чек смогут активировать до ${activations} участников.`
    : 'Получатель сможет активировать чек в этом чате.';

  const step = (delta: number) =>
    setActivations((v) => Math.min(MAX_ACTIVATIONS, Math.max(1, v + delta)));

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingVertical: 4, gap: 10 }}
        keyboardShouldPersistTaps="handled"
      >
        <MotiView
          from={reduced ? { opacity: 1 } : { opacity: 0, translateY: 8 }}
          animate={{ opacity: 1, translateY: 0 }}
          transition={reduced ? { type: 'timing', duration: 0 } : motion.quick}
          style={[styles.amountCard, { backgroundColor: theme.surface, borderColor: theme.line }]}
        >
          <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700', letterSpacing: 0.3 }}>
            СУММА ЧЕКА
          </Text>
          <View style={styles.amountRow}>
            <TextInput
              value={amount}
              onChangeText={(v) => setAmount(v.replace(',', '.'))}
              placeholder="0"
              placeholderTextColor={theme.textDisabled}
              keyboardType="decimal-pad"
              inputMode="decimal"
              maxLength={16}
              accessibilityLabel="Сумма чека в KOIN"
              style={[styles.amountInput, { color: theme.textPrimary }]}
            />
            <Text style={{ color: theme.accent, fontSize: 19, fontWeight: '800' }}>KOIN</Text>
          </View>
          <View style={styles.amountMeta}>
            <Text style={{ color: tooMuch ? theme.danger : theme.textSecondary, fontSize: 11.5 }}>
              {milli != null && milli > 0
                ? multi && activations > 1
                  ? `${formatKoin(milli)} × ${activations} = ${totalMilli != null ? formatKoin(totalMilli) : '…'}`
                  : `= ${formatKoin(milli)}`
                : 'Введите сумму'}
            </Text>
            <Text style={{ color: tooMuch ? theme.danger : theme.textSecondary, fontSize: 11.5 }}>
              {balance != null ? `Доступно ${formatKoin(balance)}` : 'Баланс загружается…'}
            </Text>
          </View>
          <View style={styles.chips}>
            {[5, 10].map((v) => (
              <Pressable
                key={v}
                onPress={() => setAmount(String(v))}
                accessibilityRole="button"
                accessibilityLabel={`Сумма ${v} KOIN`}
                style={({ pressed }) => [
                  styles.chip,
                  { backgroundColor: pressed ? theme.accentSoft : theme.surfaceElevated, borderColor: theme.line },
                ]}
              >
                <Text style={{ color: theme.textPrimary, fontSize: 12, fontWeight: '600' }}>{v}</Text>
              </Pressable>
            ))}
          </View>
        </MotiView>

        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Подпись к чеку (необязательно)"
          placeholderTextColor={theme.textDisabled}
          maxLength={140}
          multiline
          accessibilityLabel="Подпись к чеку"
          style={[
            styles.input,
            { color: theme.textPrimary, borderColor: theme.line, backgroundColor: theme.surface, minHeight: 46 },
          ]}
        />

        {multi ? (
          <View style={[styles.row, { backgroundColor: theme.surface, borderColor: theme.line }]}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>Активаций</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 11 }}>Сколько участников смогут забрать чек</Text>
            </View>
            <View style={styles.stepper}>
              <StepBtn icon="remove" label="Меньше активаций" disabled={activations <= 1} onPress={() => step(-1)} />
              <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '800', minWidth: 28, textAlign: 'center' }}>
                {activations}
              </Text>
              <StepBtn icon="add" label="Больше активаций" disabled={activations >= MAX_ACTIVATIONS} onPress={() => step(1)} />
            </View>
          </View>
        ) : null}

        <View style={[styles.hintBox, { backgroundColor: theme.accentSoft }]}>
          <Ionicons name="people-outline" size={16} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontSize: 11.5, lineHeight: 16, flex: 1 }}>{hint}</Text>
        </View>

        {error ? (
          <Text style={{ color: theme.danger, fontSize: 11.5, textAlign: 'center' }}>{error}</Text>
        ) : null}
      </ScrollView>

      <Pressable
        onPress={() => void submit()}
        disabled={!valid}
        accessibilityRole="button"
        accessibilityLabel="Отправить чек"
        accessibilityState={{ disabled: !valid }}
        style={({ pressed }) => [
          styles.submit,
          { backgroundColor: theme.accent, opacity: !valid ? 0.45 : pressed ? 0.85 : 1 },
        ]}
      >
        {busy ? (
          <LottieLoader size={22} color={theme.onAccent} mutedColor={theme.onAccent} />
        ) : (
          <Ionicons name="gift-outline" size={17} color={theme.onAccent} />
        )}
        <Text style={{ color: theme.onAccent, fontSize: 14.5, fontWeight: '700' }}>
          {busy ? 'Отправляем…' : 'Отправить чек'}
        </Text>
      </Pressable>
    </View>
  );
}

function StepBtn({
  icon,
  label,
  onPress,
  disabled,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={({ pressed }) => [
        styles.stepBtn,
        { backgroundColor: pressed ? theme.surfacePressed : theme.surfaceElevated, opacity: disabled ? 0.4 : 1 },
      ]}
    >
      <Ionicons name={icon} size={17} color={theme.textPrimary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  amountCard: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 4 },
  amountRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  amountInput: { flex: 1, fontSize: 26, fontWeight: '800', paddingVertical: 2 },
  amountMeta: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  chips: { flexDirection: 'row', gap: 6, marginTop: 6 },
  chip: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: 9, borderWidth: 1, minHeight: 30, justifyContent: 'center' },
  input: { borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 13, padding: 10 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  stepBtn: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  hintBox: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 11, padding: 9 },
  submit: {
    marginTop: 8,
    minHeight: 46,
    borderRadius: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
});
