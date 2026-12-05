/**
 * «Нагрузка сети»: насколько занят эфир вокруг подключённого модуля. Данные модуль присылает сам по BLE
 * каждые 15 с (занятость за последние 10 с), по радио для этого ничего не отправляется.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { getMeshLinkState, onMeshLinkState } from '../../call/meshLinkState';
import type { ModuleInfo } from '../../modules/types';
import { useTheme } from '../../theme/useTheme';
import { GlassCard } from '../settings/SettingsUI';

type Level = { word: string; tone: 'success' | 'warning' | 'danger' };

/* LoRa медленная: уже треть занятого эфира — это очередь из сообщений. ESP-NOW выдерживает куда больше. */
function levelOf(percent: number, busy: number, full: number): Level {
  if (percent >= full) return { word: 'перегружен', tone: 'danger' };
  if (percent >= busy) return { word: 'загружен', tone: 'warning' };
  return { word: 'свободен', tone: 'success' };
}

function Bar({ title, percent, level, note }: { title: string; percent: number; level: Level; note: string }) {
  const theme = useTheme();
  const color = theme[level.tone];
  return (
    <View
      accessible
      accessibilityLabel={`${title}: ${level.word}, занято ${percent} процентов эфира`}
      style={{ gap: 6 }}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 10 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '700' }}>{title}</Text>
        <Text style={{ color, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
          {level.word} · {percent}%
        </Text>
      </View>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: theme.surfacePressed, overflow: 'hidden' }}>
        <View
          style={{
            height: 8,
            borderRadius: 4,
            width: `${Math.max(2, Math.min(100, percent))}%`,
            backgroundColor: color,
          }}
        />
      </View>
      <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17 }}>{note}</Text>
    </View>
  );
}

export function NetworkLoadCard({ info }: { info: ModuleInfo }) {
  const theme = useTheme();
  const [, refresh] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    const unsubscribe = onMeshLinkState(refresh);
    const timer = setInterval(refresh, 15_000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, []);
  const state = getMeshLinkState();
  if (!state) return null;

  const ownLora = info.lora ? info.lora[0] === 1 : state.loraLoad > 0;
  const hasLora = ownLora || Boolean(state.loraKnown);
  const espnow = levelOf(state.espnowLoad, 40, 70);
  const lora = levelOf(state.loraLoad, 10, 30);
  const queue = info.queue + (info.clientQueue ?? 0);
  const rank = { success: 0, warning: 1, danger: 2 } as const;
  const worst = Math.max(rank[espnow.tone], hasLora ? rank[lora.tone] : 0, queue > 150 ? 2 : queue > 20 ? 1 : 0);
  const summary = [
    'Сеть свободна: сообщения уходят сразу.',
    'Сеть заметно занята: сообщения могут идти с задержкой.',
    'Сеть перегружена: сообщения ждут в очереди, большие лучше отложить.',
  ][worst];
  const neighbors = info.nb?.length;

  return (
    <GlassCard style={{ marginBottom: 14 }}>
      <View style={{ padding: 16, gap: 14 }}>
        <View style={{ gap: 3 }}>
          <Text style={{ color: theme.textSecondary, fontSize: 13.5 }}>Нагрузка сети на пути до шлюза</Text>
          <Text accessibilityLiveRegion="polite" style={{ color: theme.textPrimary, fontSize: 15, lineHeight: 21 }}>
            {summary}
          </Text>
        </View>
        <Bar
          title="Кластер (ESP-NOW)"
          percent={state.espnowLoad}
          level={espnow}
          note="Быстрый канал между ближними модулями."
        />
        {hasLora ? (
          <Bar
            title="Дальняя связь (LoRa)"
            percent={state.loraLoad}
            level={lora}
            note={ownLora
              ? 'Медленный общий канал: каждому модулю разрешено передавать не больше 10% времени.'
              : 'На этом модуле LoRa нет: нагрузку сообщают соседние модули по пути до шлюза.'}
          />
        ) : (
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Нагрузка LoRa пока неизвестна: на пути до шлюза её никто не сообщил.</Text>
        )}
        <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>
          В очереди модуля: {queue} пак.{neighbors != null ? ` · соседних модулей: ${neighbors}` : ''}
          {info.maxClients ? ` · телефонов: ${info.clients ?? 0} из ${info.maxClients}` : ''}
        </Text>
      </View>
    </GlassCard>
  );
}
