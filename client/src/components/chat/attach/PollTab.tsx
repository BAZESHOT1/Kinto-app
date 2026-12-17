/**
 * Вкладка «Опрос»: вопрос, 2–10 вариантов, анонимность (и несколько ответов).
 * Отправка идёт через существующий hub-эндпоинт опросов (sendMessage kind='poll'),
 * который пробрасывает шелл: здесь только форма.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../../theme/useTheme';
import type { PollDraft } from '../PollMessage';

export function PollTab({
  disabled = false,
  disabledHint,
  onSubmit,
}: {
  disabled?: boolean;
  disabledHint?: string;
  onSubmit: (draft: PollDraft) => void | Promise<void>;
}) {
  const theme = useTheme();
  const [question, setQuestion] = React.useState('');
  const [options, setOptions] = React.useState<string[]>(['', '']);
  const [multiple, setMultiple] = React.useState(false);
  const [anonymous, setAnonymous] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const filled = options.map((o) => o.trim()).filter(Boolean);
  const valid = question.trim().length > 0 && filled.length >= 2 && filled.length <= 10 && !disabled;

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    try {
      await onSubmit({ question: question.trim(), options: filled, multiple, anonymous });
    } finally {
      setBusy(false);
    }
  };

  const setOption = (idx: number, value: string) => setOptions((prev) => prev.map((o, i) => (i === idx ? value : o)));
  const removeOption = (idx: number) => setOptions((prev) => (prev.length > 2 ? prev.filter((_, i) => i !== idx) : prev));
  const addOption = () => setOptions((prev) => (prev.length < 10 ? [...prev, ''] : prev));

  const inputStyle = [styles.input, { color: theme.textPrimary, borderColor: theme.line, backgroundColor: theme.surface }];

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingVertical: 4, gap: 8 }}
        keyboardShouldPersistTaps="handled"
      >
        <TextInput
          value={question}
          onChangeText={setQuestion}
          placeholder="Вопрос"
          placeholderTextColor={theme.textDisabled}
          multiline
          maxLength={500}
          accessibilityLabel="Вопрос опроса"
          style={[...inputStyle, { minHeight: 46 }]}
        />
        {options.map((option, idx) => (
          <View key={idx} style={styles.optionRow}>
            <TextInput
              value={option}
              onChangeText={(v) => setOption(idx, v)}
              placeholder={`Вариант ${idx + 1}`}
              placeholderTextColor={theme.textDisabled}
              maxLength={200}
              accessibilityLabel={`Вариант ${idx + 1}`}
              style={[...inputStyle, styles.optionInput]}
            />
            {options.length > 2 ? (
              <Pressable
                onPress={() => removeOption(idx)}
                accessibilityRole="button"
                accessibilityLabel={`Убрать вариант ${idx + 1}`}
                hitSlop={8}
                style={styles.removeBtn}
              >
                <Ionicons name="close-circle-outline" size={20} color={theme.textSecondary} />
              </Pressable>
            ) : null}
          </View>
        ))}
        {options.length < 10 ? (
          <Pressable onPress={addOption} accessibilityRole="button" accessibilityLabel="Добавить вариант" style={styles.addRow}>
            <Ionicons name="add-circle-outline" size={18} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 13.5, fontWeight: '600' }}>Добавить вариант</Text>
          </Pressable>
        ) : null}
        <ToggleRow label="Анонимный опрос" hint="Голоса участников не показываются" value={anonymous} onValueChange={setAnonymous} />
        <ToggleRow label="Несколько ответов" hint="Можно выбрать больше одного варианта" value={multiple} onValueChange={setMultiple} />
        {disabled ? (
          <View style={[styles.note, { backgroundColor: theme.warningSoft }]}>
            <Ionicons name="information-circle-outline" size={15} color={theme.warning} />
            <Text style={{ color: theme.warning, fontSize: 11.5, flex: 1 }}>
              {disabledHint ?? 'Опросы недоступны в этом чате'}
            </Text>
          </View>
        ) : null}
      </ScrollView>
      <Pressable
        onPress={() => void submit()}
        disabled={!valid || busy}
        accessibilityRole="button"
        accessibilityLabel="Создать опрос"
        accessibilityState={{ disabled: !valid || busy }}
        style={({ pressed }) => [
          styles.submit,
          { backgroundColor: theme.accent, opacity: !valid || busy ? 0.45 : pressed ? 0.85 : 1 },
        ]}
      >
        <Ionicons name="stats-chart" size={16} color={theme.onAccent} />
        <Text style={{ color: theme.onAccent, fontSize: 14.5, fontWeight: '700' }}>{busy ? 'Создаём…' : 'Создать опрос'}</Text>
      </Pressable>
    </View>
  );
}

function ToggleRow({
  label,
  hint,
  value,
  onValueChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onValueChange: (v: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.toggleRow}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600' }}>{label}</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 11 }}>{hint}</Text>
      </View>
      <Switch
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: theme.surfacePressed, true: theme.accent }}
        thumbColor={theme.onAccent}
        accessibilityLabel={label}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  input: { borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, paddingVertical: 9, fontSize: 14 },
  optionRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  optionInput: { flex: 1 },
  removeBtn: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  addRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: 2 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 8, borderRadius: 10 },
  submit: {
    marginTop: 8,
    minHeight: 44,
    borderRadius: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
});
