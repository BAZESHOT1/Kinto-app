/**
 * Панель «Тест связи» модуля (режимы A/B — см. connectionTest.ts).
 *
 * A: модуль подключён к клиенту напрямую (liveRawLink задан) — серия из 5
 *    PING/PONG по BLE/USB, RTT по каждому, мин/сред/макс и потери.
 * B: иначе — свежий снимок Hub (refreshRemote), вердикт по возрасту
 *    presence, RSSI и hops; отсутствующие поля перечислены как пробелы.
 *
 * Никаких пружинных анимаций: бары — статичные ширины, поэтому панель
 * безопасна при reduced motion по построению.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import { GlassCard } from '../settings/SettingsUI';
import { StatusBadge } from '../settings/SettingsWidgets';
import { Btn } from '../Btn';
import {
  assessRemote,
  LIVE_PING_COUNT,
  rttBarFraction,
  VERDICT_LABEL,
  type ConnectionVerdict,
  type RemoteAssessment,
  type RemoteModuleSnapshot,
} from './connectionTest';
import { useLivePingTest, type RawLinkLike } from './useConnectionTest';

type BadgeTone = 'success' | 'neutral' | 'danger' | 'warning' | 'accent';

const VERDICT_TONE: Record<ConnectionVerdict, BadgeTone> = {
  excellent: 'success',
  good: 'accent',
  weak: 'warning',
  none: 'danger',
  unknown: 'neutral',
};

export function ConnectionTestPanel({
  moduleName,
  liveRawLink,
  liveUnavailableNote,
  remoteSnapshot,
  refreshRemote,
  autoRun = false,
}: {
  /** Имя модуля для заголовка (необязательно). */
  moduleName?: string;
  /** Raw-канал напрямую подключённого модуля; null — прямой тест недоступен. */
  liveRawLink?: RawLinkLike | null;
  /** Почему прямой тест недоступен (например, USB в браузере без rawLink). */
  liveUnavailableNote?: string | null;
  /** Последний известный снимок Hub (запасной, если свежий запрос не удался). */
  remoteSnapshot?: RemoteModuleSnapshot | null;
  /** Свежий снимок Hub в момент нажатия (режим B). */
  refreshRemote?: () => Promise<RemoteModuleSnapshot | null>;
  /** Запустить тест сразу при появлении панели (режим «одной кнопкой» из карточки). */
  autoRun?: boolean;
}) {
  const theme = useTheme();
  const live = useLivePingTest();
  const [mode, setMode] = useState<'live' | 'remote' | null>(null);
  const [remoteRunning, setRemoteRunning] = useState(false);
  const [remote, setRemote] = useState<{ snapshot: RemoteModuleSnapshot | null; assessment: RemoteAssessment | null } | null>(null);
  const startedRef = useRef(false);

  const running = live.state.phase === 'running' || remoteRunning;
  const done = live.state.phase === 'done' || remote != null;

  const run = useCallback(async () => {
    if (liveRawLink) {
      setMode('live');
      setRemote(null);
      await live.run(liveRawLink);
      return;
    }
    setMode('remote');
    setRemoteRunning(true);
    try {
      const fresh = await refreshRemote?.().catch(() => null);
      const snapshot = fresh ?? remoteSnapshot ?? null;
      setRemote({
        snapshot,
        assessment: snapshot ? assessRemote(snapshot, Date.now()) : null,
      });
    } finally {
      setRemoteRunning(false);
    }
  }, [live, liveRawLink, refreshRemote, remoteSnapshot]);

  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (autoRun && !startedRef.current) {
      startedRef.current = true;
      void runRef.current();
    }
  }, [autoRun]);

  const liveSummary = live.state.summary;
  const liveScaleMs = Math.max(400, liveSummary?.maxMs ?? 0);
  const remoteFacts = remoteSnapshot ? assessRemote(remoteSnapshot, Date.now()).basis : [];

  return (
    <GlassCard>
      <View style={{ padding: 12, gap: 9 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="pulse-outline" size={17} color={theme.accent} />
          <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '800', flex: 1 }} numberOfLines={1}>
            Тест связи{moduleName ? ` · ${moduleName}` : ''}
          </Text>
          {mode === 'live' && live.state.verdict ? (
            <StatusBadge text={VERDICT_LABEL[live.state.verdict]} tone={VERDICT_TONE[live.state.verdict]} />
          ) : null}
          {mode === 'remote' && remote?.assessment ? (
            <StatusBadge text={VERDICT_LABEL[remote.assessment.verdict]} tone={VERDICT_TONE[remote.assessment.verdict]} />
          ) : null}
        </View>

        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
          {liveRawLink
            ? 'Напрямую: 5 PING/PONG по текущему подключению к модулю.'
            : 'Модуль не подключён напрямую: оценка по последним данным Hub (presence, RSSI, hops).'}
        </Text>
        {!liveRawLink && liveUnavailableNote ? (
          <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>{liveUnavailableNote}</Text>
        ) : null}

        {/* Живой тест: прогресс и полоса по каждому пингу. */}
        {mode === 'live' && live.state.attempts.length > 0 ? (
          <View style={{ gap: 5 }}>
            {live.state.phase === 'running' ? (
              <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
                Пинг {Math.min(LIVE_PING_COUNT, live.state.attempts.length + 1)} из {LIVE_PING_COUNT}…
              </Text>
            ) : null}
            <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.surfacePressed, overflow: 'hidden' }}>
              <View
                style={{
                  height: '100%',
                  width: `${Math.round((live.state.attempts.length / LIVE_PING_COUNT) * 100)}%`,
                  backgroundColor: theme.accent,
                }}
              />
            </View>
            {live.state.attempts.map((a) => (
              <View key={a.index} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ color: theme.textDisabled, fontSize: 11.5, width: 16, fontVariant: ['tabular-nums'] as never }}>
                  {a.index + 1}
                </Text>
                <View style={{ flex: 1, height: 8, borderRadius: 4, backgroundColor: theme.surfacePressed, overflow: 'hidden' }}>
                  <View
                    style={{
                      height: '100%',
                      width: `${Math.round((a.rttMs != null ? rttBarFraction(a.rttMs, liveScaleMs) : 1) * 100)}%`,
                      backgroundColor: a.rttMs == null
                        ? theme.danger
                        : a.rttMs <= 150
                          ? theme.success
                          : a.rttMs <= 400
                            ? theme.warning
                            : theme.danger,
                    }}
                  />
                </View>
                <Text
                  style={{
                    color: theme.textSecondary,
                    fontSize: 11.5,
                    width: 86,
                    textAlign: 'right',
                    fontVariant: ['tabular-nums'] as never,
                  }}
                  numberOfLines={1}
                >
                  {a.rttMs != null ? `${Math.round(a.rttMs)} мс` : a.outcome === 'send-failed' ? 'не отправился' : 'таймаут'}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {mode === 'live' && live.state.phase === 'done' && liveSummary ? (
          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700' }}>
              {liveSummary.received > 0
                ? `мин ${liveSummary.minMs} · сред ${liveSummary.avgMs} · макс ${liveSummary.maxMs} мс`
                : 'Ответов нет'}
              {` · потерь ${liveSummary.lost} из ${LIVE_PING_COUNT}`}
            </Text>
            {live.state.cancelled ? (
              <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Тест прерван пользователем.</Text>
            ) : null}
            {liveSummary.received === 0 && !live.state.cancelled ? (
              <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                Модуль не ответил на PING. У старых прошивок кадр PING может не поддерживаться —
                при этом INFO в карточке может быть свежим. Попробуйте обновить прошивку или переподключить модуль.
              </Text>
            ) : null}
            {remoteFacts.length ? (
              <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                Из Hub: {remoteFacts.join(' · ')}
              </Text>
            ) : null}
          </View>
        ) : null}

        {/* Серверный тест: вердикт с явной базой и пробелами данных. */}
        {mode === 'remote' && remote ? (
          remote.assessment ? (
            <View style={{ gap: 4 }}>
              {remote.assessment.basis.map((line, i) => (
                <Text key={`b-${i}`} style={{ color: theme.textPrimary, fontSize: 12.5, lineHeight: 17 }}>
                  {'· '}{line}
                </Text>
              ))}
              {remote.assessment.gaps.length ? (
                <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                  Нет данных: {remote.assessment.gaps.join('; ')}.
                </Text>
              ) : null}
            </View>
          ) : (
            <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17 }}>
              Hub не вернул данных по этому модулю: ни presence, ни телеметрии.
            </Text>
          )
        ) : null}

        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Btn
            title={running ? 'Выполняется…' : done ? 'Повторить тест' : 'Тест связи'}
            size="s"
            loading={running}
            disabled={running}
            onPress={() => void run()}
          />
          {mode === 'live' && live.state.phase === 'running' ? (
            <Btn title="Отменить" size="s" variant="ghost" onPress={() => live.cancel()} />
          ) : null}
        </View>
      </View>
    </GlassCard>
  );
}
