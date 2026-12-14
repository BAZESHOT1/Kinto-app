import React from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';

const WebInput = 'input' as unknown as React.FC<
  React.DetailedHTMLProps<React.InputHTMLAttributes<HTMLInputElement>, HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }
>;

const webInputStyle: React.CSSProperties = {
  width: '100%',
  height: 46,
  borderRadius: 12,
  borderWidth: 1,
  borderColor: 'rgba(128,128,128,0.35)',
  paddingLeft: 12,
  paddingRight: 12,
  fontSize: 15,
  backgroundColor: 'transparent',
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_AHEAD_MS = 366 * DAY_MS;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** «HH:MM · DD.MM» — компактный бейдж отложенного сообщения. */
export function formatScheduledBadge(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())} · ${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`;
}

export function formatScheduledFull(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
}

interface Preset {
  label: string;
  date: Date;
  disabled?: boolean;
}

function buildPresets(now: Date): Preset[] {
  const plusHour = new Date(now.getTime() + 60 * 60 * 1000);
  const today20 = new Date(now);
  today20.setHours(20, 0, 0, 0);
  const tomorrow9 = new Date(now);
  tomorrow9.setDate(tomorrow9.getDate() + 1);
  tomorrow9.setHours(9, 0, 0, 0);
  const inWeek = new Date(now.getTime() + 7 * DAY_MS);
  return [
    { label: 'Через 1 час', date: plusHour },
    { label: 'Сегодня в 20:00', date: today20, disabled: today20.getTime() <= now.getTime() },
    { label: 'Завтра в 9:00', date: tomorrow9 },
    { label: 'Через неделю', date: inWeek },
  ];
}

function parseNative(dateStr: string, timeStr: string): Date | null {
  const dm = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(dateStr.trim());
  const tm = /^(\d{2}):(\d{2})$/.exec(timeStr.trim());
  if (!dm || !tm) return null;
  const d = new Date(Number(dm[3]), Number(dm[2]) - 1, Number(dm[1]), Number(tm[1]), Number(tm[2]), 0, 0);
  // Сверяем компоненты: 32.13.2026 и т.п. не должны «перетекать» в другую дату.
  if (
    d.getFullYear() !== Number(dm[3]) || d.getMonth() !== Number(dm[2]) - 1 || d.getDate() !== Number(dm[1]) ||
    d.getHours() !== Number(tm[1]) || d.getMinutes() !== Number(tm[2])
  ) {
    return null;
  }
  return d;
}

function toLocalInputValue(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function SchedulePicker({
  visible,
  onClose,
  onConfirm,
}: {
  visible: boolean;
  onClose: () => void;
  onConfirm: (date: Date) => void;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const web = Platform.OS === 'web';
  const [nowTs, setNowTs] = React.useState(() => Date.now());
  const [selected, setSelected] = React.useState<Date | null>(null);
  const [webValue, setWebValue] = React.useState('');
  const [dateStr, setDateStr] = React.useState('');
  const [timeStr, setTimeStr] = React.useState('');

  React.useEffect(() => {
    if (!visible) return;
    const now = new Date();
    setNowTs(now.getTime());
    setSelected(new Date(now.getTime() + 60 * 60 * 1000));
    setWebValue(toLocalInputValue(new Date(now.getTime() + 60 * 60 * 1000)));
    setDateStr('');
    setTimeStr('');
  }, [visible]);

  const now = new Date(nowTs);
  const presets = React.useMemo(() => buildPresets(now), [nowTs]); // eslint-disable-line react-hooks/exhaustive-deps

  const customDate = web ? null : parseNative(dateStr, timeStr);
  const effective = web ? selected : customDate ?? selected;
  const valid = Boolean(
    effective && effective.getTime() > Date.now() && effective.getTime() - Date.now() <= MAX_AHEAD_MS,
  );

  const pickPreset = (d: Date) => {
    setSelected(d);
    if (web) setWebValue(toLocalInputValue(d));
    else {
      setDateStr(`${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`);
      setTimeStr(`${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Закрыть выбор времени"
        />
        <MotiView
          from={reduced ? { opacity: 1 } : { opacity: 0, translateY: 18, scale: 0.97 }}
          animate={{ opacity: 1, translateY: 0, scale: 1 }}
          transition={reduced ? { type: 'timing', duration: 0 } : { type: 'spring', damping: 24, stiffness: 300 }}
          style={[styles.panel, { backgroundColor: theme.glassStrong, borderColor: theme.glassBorder, ...theme.shadow }]}
        >
          <View style={[styles.grabber, { backgroundColor: theme.line }]} />
          <View style={styles.headRow}>
            <Ionicons name="time-outline" size={20} color={theme.accent} />
            <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700', flex: 1 }}>Отправить позже</Text>
          </View>

          {presets.map((p) => {
            const active = effective?.getTime() === p.date.getTime();
            return (
              <Pressable
                key={p.label}
                disabled={p.disabled}
                onPress={() => pickPreset(p.date)}
                accessibilityRole="button"
                accessibilityState={{ selected: active, disabled: Boolean(p.disabled) }}
                accessibilityLabel={p.label}
                style={({ pressed }) => [
                  styles.preset,
                  { backgroundColor: active ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent', opacity: p.disabled ? 0.4 : 1 },
                ]}
              >
                <Text style={{ color: active ? theme.accent : theme.textPrimary, fontSize: 14.5, fontWeight: active ? '700' : '600', flex: 1 }}>
                  {p.label}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>
                  {p.disabled ? 'уже прошёл' : formatScheduledBadge(p.date.toISOString())}
                </Text>
              </Pressable>
            );
          })}

          <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600', marginTop: 8, marginBottom: 6 }}>
            Своё время
          </Text>
          {web ? (
            <WebInput
              type="datetime-local"
              value={webValue}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                setWebValue(e.target.value);
                const d = e.target.value ? new Date(e.target.value) : null;
                setSelected(d && !Number.isNaN(d.getTime()) ? d : null);
              }}
              style={{ ...webInputStyle, colorScheme: theme.dark ? 'dark' : 'light' }}
            />
          ) : (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                value={dateStr}
                onChangeText={setDateStr}
                placeholder="ДД.ММ.ГГГГ"
                placeholderTextColor={theme.textSecondary}
                keyboardType="numbers-and-punctuation"
                accessibilityLabel="Дата отправки, ДД.ММ.ГГГГ"
                style={[styles.nativeInput, { flex: 2, backgroundColor: theme.surfaceElevated, color: theme.textPrimary, borderColor: theme.line }]}
              />
              <TextInput
                value={timeStr}
                onChangeText={setTimeStr}
                placeholder="ЧЧ:ММ"
                placeholderTextColor={theme.textSecondary}
                keyboardType="numbers-and-punctuation"
                accessibilityLabel="Время отправки, ЧЧ:ММ"
                style={[styles.nativeInput, { flex: 1, backgroundColor: theme.surfaceElevated, color: theme.textPrimary, borderColor: theme.line }]}
              />
            </View>
          )}

          {effective ? (
            <Text style={{ color: theme.textSecondary, fontSize: 12.5, marginTop: 10 }}>
              {valid ? `Отправим ${formatScheduledFull(effective.toISOString())}` : 'Выберите время в будущем (не дальше чем через год)'}
            </Text>
          ) : null}

          <View style={{ flexDirection: 'row', gap: 8, marginTop: 14 }}>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Отмена"
              style={({ pressed }) => [styles.action, { backgroundColor: pressed ? theme.surfacePressed : theme.surfaceElevated }]}
            >
              <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '600' }}>Закрыть</Text>
            </Pressable>
            <Pressable
              disabled={!valid}
              onPress={() => effective && valid && onConfirm(effective)}
              accessibilityRole="button"
              accessibilityState={{ disabled: !valid }}
              accessibilityLabel="Запланировать отправку"
              style={({ pressed }) => [styles.action, { backgroundColor: theme.accent, opacity: !valid ? 0.45 : pressed ? 0.85 : 1 }]}
            >
              <Text style={{ color: theme.onAccent, fontSize: 14.5, fontWeight: '700' }}>Запланировать</Text>
            </Pressable>
          </View>
        </MotiView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  panel: {
    width: '100%',
    maxWidth: 520,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 22,
  },
  grabber: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginVertical: 6 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  preset: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 11, borderRadius: 12, minHeight: 46 },
  nativeInput: { height: 48, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, fontSize: 15 },
  action: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 13, borderRadius: 14 },
});
