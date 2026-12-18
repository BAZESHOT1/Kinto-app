/**
 * Карточка модуля kMesh в трёхколоночной раскладке: слева иконка/имя/MAC и кнопки, посередине связь/кластер/прошивка/соседи,
 * справа сигналы и состояние радио. Цвет рамки иконки: оранжевый — модуль сети, синий — шлюз.
 */
import React from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';

export type KmeshRadio = {
  espnowRssi: number | null;
  loraRssi: number | null;
  /** Есть ли LoRa-радио: true/false известно, null — модуль не сообщил. */
  hasLora: boolean | null;
  /** 0 — нет, 1 — работает, 2 — ошибка инициализации (как в прошивке). */
  loraState: number | null;
  espnowOn: boolean | null;
  /** Есть ли ESP-NOW: radioCaps бит 0x10 или hw.i бит 0. */
  hasEspnow?: boolean | null;
};

type RadioTone = 'success' | 'danger' | 'neutral';

/**
 * Статус одного радиоканала: отсутствие канала не красим как ошибку.
 * Недоступен (нет радио) → Ошибка (радио есть, но не работает) → Работает.
 */
function radioStatus(present: boolean | null, enabled: boolean | null, failed = false): { text: string; tone: RadioTone } {
  if (present === false) return { text: 'Недоступен', tone: 'neutral' };
  if (failed) return { text: 'Ошибка', tone: 'danger' };
  if (enabled === true) return { text: 'Работает', tone: 'success' };
  if (present === true && enabled === false) return { text: 'Выключен', tone: 'neutral' };
  return { text: 'Нет данных', tone: 'neutral' };
}

/** relay — прежний ретранслятор: теперь это тот же модуль сети. */
export const ROLE_COLORS = { relay: '#F97316', wearable: '#F97316', gateway: '#3B82F6' } as const;

function Pill({ label, onPress, color, bg, strong }: { label: string; onPress: () => void; color?: string; bg?: string; strong?: boolean }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        paddingHorizontal: strong ? 12 : 9,
        paddingVertical: strong ? 6 : 4,
        borderRadius: 10,
        backgroundColor: bg ?? theme.surfacePressed,
        opacity: pressed ? 0.65 : 1,
      })}
    >
      <Text style={{ color: color ?? theme.textPrimary, fontSize: strong ? 14 : 10.5, fontWeight: strong ? '600' : '500', textAlign: 'center', lineHeight: strong ? 18 : 12 }}>{label}</Text>
    </Pressable>
  );
}

export function KmeshModuleCard({
  name,
  mac,
  role,
  linkText,
  cluster,
  firmware,
  neighbors,
  radio,
  hasUpdate,
  onManage,
  onCheck,
  onUpdate,
  onDelete,
  extra,
}: {
  name: string;
  mac: string;
  role: keyof typeof ROLE_COLORS;
  linkText: string;
  cluster: string;
  firmware: string;
  neighbors: number | null;
  radio: KmeshRadio;
  hasUpdate?: boolean;
  onManage: () => void;
  onCheck: () => void;
  onUpdate?: () => void;
  onDelete?: () => void;
  extra?: React.ReactNode;
}) {
  const theme = useTheme();
  const roleColor = ROLE_COLORS[role];
  const green = '#22C55E';
  const sig = (v: number | null) => (v != null && v !== 0 ? `${v}dBm` : '—');
  const lora = radioStatus(radio.hasLora, radio.loraState === 1 ? true : null, radio.loraState === 2);
  const espnow = radioStatus(radio.hasEspnow ?? null, radio.espnowOn);
  const toneColor = (tone: RadioTone) => (tone === 'success' ? theme.success : tone === 'danger' ? theme.danger : theme.textSecondary);
  const line = { color: theme.textPrimary, fontSize: 12.5, lineHeight: 18 } as const;
  const { width } = useWindowDimensions();
  if (width < 600) {
    // Телефон: шапка, две колонки сведений и ряд кнопок во всю ширину.
    return (
      <View style={{ borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, marginBottom: 10, padding: 10, gap: 8 }}>
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <View style={{ width: 40, height: 40, borderRadius: 11, borderWidth: 2, borderColor: roleColor, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="bluetooth" size={22} color={roleColor} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 16, fontWeight: '700' }} numberOfLines={1}>{name}</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 11 }} numberOfLines={1}>Mac: {mac || '—'}</Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <View style={{ flex: 1 }}>
            <Text style={line}>Связь: {linkText}</Text>
            <Text style={line}>Кластер: {cluster || '—'}</Text>
            <Text style={line}>Прошивка: {firmware || '—'}</Text>
            <Text style={line}>Соседей: {neighbors ?? 'Неизвестно'}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={line}>ESP-NOW: <Text style={{ color: toneColor(espnow.tone) }}>{espnow.text}</Text></Text>
            {radio.hasEspnow !== false ? <Text style={line}>Сигнал: <Text style={{ color: green }}>{sig(radio.espnowRssi)}</Text></Text> : null}
            <Text style={line}>LoRa: <Text style={{ color: toneColor(lora.tone) }}>{lora.text}</Text></Text>
            {radio.hasLora === true ? <Text style={line}>Сигнал: <Text style={{ color: green }}>{sig(radio.loraRssi)}</Text></Text> : null}
          </View>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Pill label="Управление" onPress={onManage} strong />
          <Pill label="Проверить связь" onPress={onCheck} strong />
          {hasUpdate && onUpdate ? <Pill label="Обновить" onPress={onUpdate} color="#E5E7EB" bg="#5B5B1E" strong /> : null}
          {onDelete ? <Pill label="Удалить" onPress={onDelete} color="#fff" bg="#B91C1C" strong /> : null}
        </View>
        {extra}
      </View>
    );
  }
  return (
    <View
      style={{
        flexDirection: 'row',
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.line,
        backgroundColor: theme.surface,
        marginBottom: 10,
        overflow: 'hidden',
      }}
    >
      {/* левая колонка */}
      <View style={{ width: '34%', padding: 8, gap: 5, justifyContent: 'space-between' }}>
        <View style={{ flexDirection: 'row', gap: 6, alignItems: 'flex-start' }}>
          <View style={{ width: 34, height: 34, borderRadius: 9, borderWidth: 2, borderColor: roleColor, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="bluetooth" size={20} color={roleColor} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '600' }} numberOfLines={2}>{name}</Text>
          </View>
        </View>
        <Text style={{ color: '#6366F1', fontSize: 9, lineHeight: 11 }} numberOfLines={3}>
          Mac: {mac || '—'} (неизменяемый идентификатор привязки к аккаунту)
        </Text>
        <View style={{ flexDirection: 'row', gap: 5 }}>
          <View style={{ flex: 1 }}><Pill label="управление" onPress={onManage} strong /></View>
          <View style={{ width: 54 }}><Pill label="проверить связь" onPress={onCheck} /></View>
        </View>
      </View>
      {/* средняя колонка */}
      <View style={{ flex: 1, padding: 8, borderLeftWidth: 1, borderLeftColor: theme.line, justifyContent: 'center' }}>
        <Text style={line}>Связь: {linkText}</Text>
        <Text style={line}>Кластер: {cluster || '—'}</Text>
        <Text style={line}>Прошивка: {firmware || '—'}</Text>
        <Text style={line}>Соседей: {neighbors ?? 'Неизвестно'}</Text>
      </View>
      {/* правая колонка */}
      <View style={{ flex: 1.25, padding: 8, borderLeftWidth: 1, borderLeftColor: theme.line, gap: 2 }}>
        {(hasUpdate && onUpdate) || onDelete ? (
          <View style={{ flexDirection: 'row', gap: 6, justifyContent: 'flex-end', marginBottom: 2 }}>
            {hasUpdate && onUpdate ? <Pill label="Обновить" onPress={onUpdate} color="#E5E7EB" bg="#5B5B1E" /> : null}
            {onDelete ? <Pill label="Удалить" onPress={onDelete} color="#fff" bg="#B91C1C" /> : null}
          </View>
        ) : null}
        {radio.hasEspnow !== false ? <Text style={line}>Сигнал до соседа ESP-NOW: <Text style={{ color: green }}>{sig(radio.espnowRssi)}</Text></Text> : null}
        {radio.hasLora === true ? <Text style={line}>Сигнал до соседа LORA: <Text style={{ color: green }}>{sig(radio.loraRssi)}</Text></Text> : null}
        <Text style={line}>
          ESP-NOW: <Text style={{ color: toneColor(espnow.tone) }}>{espnow.text}</Text>
          {'  |  '}LORA: <Text style={{ color: toneColor(lora.tone) }}>{lora.text}</Text>
        </Text>
        {extra}
      </View>
    </View>
  );
}
