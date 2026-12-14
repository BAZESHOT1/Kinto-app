/**
 * Глобальная аудиокапсула: закреплённая плашка текущего голосового под шапкой
 * (диалог) и под шапкой списка чатов. Живёт поверх глобального плеера
 * (voicePlayback): видна, пока загружено голосовое (играет, грузится или на
 * паузе с элементом), исчезает на stop/ended без следующего в очереди.
 *
 * Раскладка: аватар отправителя (тап — play/pause) · заголовок + тонкая
 * перематываемая полоса прогресса · скорость (цикл как в карточке голосового) ·
 * шеврон разворачивания · ✕ (stopVoice). Развёрнутое состояние — расшифровка:
 * слова подсвечиваются по мере воспроизведения (чанки с таймингами движка,
 * если есть; иначе пропорционально позиции).
 *
 * Родители (экраны) не подписаны на тики позиции: видимость они берут из
 * useVoiceCapsuleVisible (boolean), а высоту слота — из onHeightChange
 * (целевой рост при разворачивании, без покадровых setState).
 */
import React from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { MotiView } from 'moti';
import Reanimated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useReducedMotion } from '../useReducedMotion';
import { Glass, GLASS_FILL_BUTTON } from '../Glass';
import { Avatar } from '../Avatar';
import type { ViewMessage } from '../../data/messaging';
import {
  cycleVoiceSpeed,
  seekVoice,
  stopVoice,
  toggleVoice,
  useGlobalVoiceState,
  useVoiceSpeed,
} from './voicePlayback';
import {
  getCachedTranscript,
  getTranscriptionModelStatus,
  getTranscriptionSupport,
  TranscribeError,
  transcribeVoice,
  transcriptCacheKey,
  type TranscribeProgress,
  type TranscribeResult,
  type TranscriptionSupport,
} from './transcribe';

/** Вертикальные отступы капсулы внутри слота родителя (marginTop 6 + marginBottom 6). */
const SLOT_MARGIN_V = 12;
/** paddingVertical стекла ×2 + borders — надбавка к высоте строки свёрнутой капсулы. */
const GLASS_EXTRA_V = 18;
/**
 * Нижняя граница слота свёрнутой капсулы (строка ~38 + стекло + отступы):
 * резерв на первом рендере до первого замера onHeightChange.
 */
export const AUDIO_CAPSULE_COLLAPSED_H = 38 + GLASS_EXTRA_V + SLOT_MARGIN_V;

const fmtSec = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

interface TimedWord {
  w: string;
  /** Секунда начала слова (из чанков движка) или null — пропорциональный режим. */
  t: number | null;
}

/** Слова расшифровки с таймингами из чанков движка; без чанков — голый текст. */
function timedWordsOf(transcript: TranscribeResult | null): TimedWord[] {
  if (!transcript) return [];
  const chunks = transcript.chunks;
  if (chunks && chunks.length) {
    const out: TimedWord[] = [];
    for (const c of chunks) {
      const ws = c.text.split(/\s+/).filter(Boolean);
      ws.forEach((w, i) => {
        out.push({ w, t: c.start + ((Math.max(0, c.end - c.start) * i) / Math.max(1, ws.length)) });
      });
    }
    if (out.length) return out;
  }
  return transcript.text.split(/\s+/).filter(Boolean).map((w) => ({ w, t: null }));
}

export function AudioCapsule({ onHeightChange }: { onHeightChange?: (slotH: number) => void }) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const g = useGlobalVoiceState();
  const speed = useVoiceSpeed();
  const item: ViewMessage | null = g.item;
  const itemKey = g.key;

  const [expanded, setExpanded] = React.useState(false);
  const [transcript, setTranscript] = React.useState<TranscribeResult | null>(null);
  const [busy, setBusy] = React.useState<TranscribeProgress['stage'] | null>(null);
  const [downloadPct, setDownloadPct] = React.useState<number | undefined>(undefined);
  const [error, setError] = React.useState<string | null>(null);
  const [errorRetry, setErrorRetry] = React.useState(true);
  const [support, setSupport] = React.useState<TranscriptionSupport | null>(null);
  const [modelReady, setModelReady] = React.useState<boolean | null>(null);

  const [rowH, setRowH] = React.useState(0);
  const [blockH, setBlockH] = React.useState(0);

  const heightSV = useSharedValue(56);
  const heightStyle = useAnimatedStyle(() => ({ height: heightSV.value }));

  const itemRef = React.useRef<ViewMessage | null>(item);
  itemRef.current = item;
  const keyRef = React.useRef<string | null>(itemKey);
  keyRef.current = itemKey;
  const runRef = React.useRef(false);
  const probeKeyRef = React.useRef<string | null>(null);
  const transcriptRef = React.useRef<TranscribeResult | null>(null);
  transcriptRef.current = transcript;
  const errorRef = React.useRef<string | null>(null);
  errorRef.current = error;
  const onHeightRef = React.useRef(onHeightChange);
  onHeightRef.current = onHeightChange;

  /* Смена голосового: всё развёрнуто-расшифровочное сбрасывается под новый элемент. */
  const prevKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (prevKeyRef.current === itemKey) return;
    prevKeyRef.current = itemKey;
    setExpanded(false);
    setBlockH(0);
    const it = itemRef.current;
    setTranscript(it ? getCachedTranscript(transcriptCacheKey(it)) : null);
    setBusy(null);
    setDownloadPct(undefined);
    setError(null);
    setErrorRetry(true);
    setSupport(null);
    setModelReady(null);
    runRef.current = false;
    probeKeyRef.current = null;
    heightSV.value = 56;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemKey]);

  /* Целевая высота стекла: свёрнутая всегда, развёрнутая — по замеру блока.
     Родитель получает слот (стекло+отступы) один раз на смену цели. */
  React.useEffect(() => {
    if (!item) return;
    const collapsed = (rowH || 38) + GLASS_EXTRA_V;
    const target = expanded ? collapsed + blockH : collapsed;
    heightSV.value = withTiming(target, { duration: reduced ? 0 : 180 });
    onHeightRef.current?.(target + SLOT_MARGIN_V);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemKey, expanded, blockH, rowH, reduced]);

  const runTranscribe = React.useCallback(() => {
    const it = itemRef.current;
    if (!it || runRef.current) return;
    runRef.current = true;
    const myKey = keyRef.current;
    setError(null);
    setDownloadPct(undefined);
    setBusy('decode');
    void (async () => {
      try {
        const result = await transcribeVoice(it, (p) => {
          if (keyRef.current !== myKey) return;
          setBusy(p.stage);
          if (typeof p.pct === 'number') setDownloadPct(p.pct);
        });
        if (keyRef.current !== myKey) return;
        setTranscript(result);
      } catch (e) {
        if (keyRef.current !== myKey) return;
        setErrorRetry(!(e instanceof TranscribeError && e.code === 'unavailable'));
        setError(e instanceof TranscribeError ? e.message : 'Расшифровка не удалась. Попробуйте ещё раз.');
      } finally {
        runRef.current = false;
        if (keyRef.current === myKey) setBusy(null);
      }
    })();
  }, []);

  /* Первое разворачивание по элементу: проба движка+модели; модель готова и
     расшифровки нет — запускаем сами (кнопка остаётся путём отката/повтора). */
  React.useEffect(() => {
    if (!expanded || !item || probeKeyRef.current === itemKey) return;
    probeKeyRef.current = itemKey;
    let alive = true;
    void (async () => {
      try {
        const [sup, status] = await Promise.all([
          getTranscriptionSupport().catch(() => ({ available: false }) as TranscriptionSupport),
          getTranscriptionModelStatus().catch(() => 'unavailable' as const),
        ]);
        if (!alive) return;
        setSupport(sup);
        const ready = status === 'ready';
        setModelReady(ready);
        if (ready && sup.available && !transcriptRef.current && !errorRef.current) runTranscribe();
      } catch {
        if (alive) {
          setSupport({ available: false });
          setModelReady(false);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [expanded, item, itemKey, runTranscribe]);

  /* Перемотка по полосе: как волна в MediaMessage (тап — Pressable, драг — RNGH Pan). */
  const durRef = React.useRef<number | null>(null);
  const barWidthRef = React.useRef(0);
  const lastSeekSecRef = React.useRef(0);
  const seekActiveRef = React.useRef(false);
  const lastBarXRef = React.useRef(0);
  const seekToX = React.useCallback((x: number, commit: boolean) => {
    lastBarXRef.current = x;
    const w = barWidthRef.current;
    const it = itemRef.current;
    if (!w || !it) return;
    const dur = durRef.current ?? it.file?.duration ?? null;
    if (!dur) {
      if (commit) toggleVoice(it);
      return;
    }
    const sec = Math.max(0, Math.min(1, x / w)) * dur;
    if (!commit && Math.abs(sec - lastSeekSecRef.current) < 0.25) return;
    lastSeekSecRef.current = sec;
    seekVoice(it, sec, { commit });
  }, []);
  const startSeek = React.useCallback((x: number) => {
    seekActiveRef.current = true;
    seekToX(x, false);
  }, [seekToX]);
  const endSeek = React.useCallback((x: number) => {
    seekActiveRef.current = false;
    seekToX(x, true);
  }, [seekToX]);
  const finalizeSeek = React.useCallback(() => {
    if (!seekActiveRef.current) return;
    seekActiveRef.current = false;
    seekToX(lastBarXRef.current, true);
  }, [seekToX]);
  const seekGesture = React.useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-8, 8])
        .failOffsetY([-12, 12])
        .onStart((e) => runOnJS(startSeek)(e.x))
        .onUpdate((e) => runOnJS(seekToX)(e.x, false))
        .onEnd((e, success) => {
          if (success) runOnJS(endSeek)(e.x);
        })
        .onFinalize(() => runOnJS(finalizeSeek)()),
    [seekToX, startSeek, endSeek, finalizeSeek],
  );

  if (!item || g.broken) return null;

  const duration: number | null = g.duration ?? item.file?.duration ?? null;
  durRef.current = duration;
  const position = g.position;
  const frac = duration && duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  const words = timedWordsOf(transcript);
  const title =
    item.forward?.from_name || (item.mine ? 'Вы' : '') || item.senderUsername || 'Голосовое сообщение';
  const avatarName = item.forward?.from_name || item.senderUsername || 'Голосовое сообщение';
  const busyLabel =
    busy === 'download'
      ? typeof downloadPct === 'number'
        ? `Загрузка модели… ${Math.round(downloadPct * 100)}%`
        : 'Загрузка модели…'
      : busy === 'decode'
        ? 'Читаем аудио…'
        : 'Расшифровываем…';
  const showTranscribeBtn = !transcript && !busy && !error && !(support && !support.available);

  return (
    <MotiView
      from={{ opacity: 0, translateY: -6 }}
      animate={{ opacity: 1, translateY: 0 }}
      transition={reduced ? { type: 'timing', duration: 0 } : { type: 'spring', damping: 24, stiffness: 300 }}
      style={styles.wrap}
    >
      <Reanimated.View style={[styles.clip, heightStyle]}>
        <Glass radius={20} fill={GLASS_FILL_BUTTON} intensity={72} borderColor={theme.line} style={styles.glass}>
          <View style={styles.row} onLayout={(e) => setRowH(e.nativeEvent.layout.height)}>
            <Pressable
              onPress={() => toggleVoice(item)}
              accessibilityRole="button"
              accessibilityLabel={g.loading ? 'Остановить загрузку голосового сообщения' : g.playing ? 'Пауза голосового сообщения' : 'Воспроизвести голосовое сообщение'}
              style={({ pressed }) => [styles.avatarBtn, { opacity: pressed ? 0.8 : 1 }]}
            >
              <Avatar name={avatarName} size={38} />
              <View style={[styles.badge, { backgroundColor: theme.accent, borderColor: theme.surface }]}>
                {g.loading ? (
                  <ActivityIndicator size="small" color={theme.onAccent} />
                ) : (
                  <Ionicons name={g.playing ? 'pause' : 'play'} size={9} color={theme.onAccent} style={g.playing ? undefined : { marginLeft: 1 }} />
                )}
              </View>
            </Pressable>

            <View style={styles.middle}>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }} numberOfLines={1}>
                {title}
              </Text>
              <GestureDetector gesture={seekGesture}>
                <Pressable
                  onPress={(e) => seekToX(e.nativeEvent.locationX, true)}
                  onLayout={(e) => {
                    barWidthRef.current = e.nativeEvent.layout.width;
                  }}
                  accessibilityRole="button"
                  accessibilityLabel="Перемотка голосового сообщения"
                  accessibilityHint="Проведите по полосе, чтобы перемотать"
                  style={styles.barHit}
                >
                  <View style={[styles.barTrack, { backgroundColor: theme.surfacePressed }]}>
                    <View style={[styles.barFill, { width: `${Math.round(frac * 1000) / 10}%`, backgroundColor: theme.accent }]} />
                  </View>
                </Pressable>
              </GestureDetector>
              <Text style={{ color: theme.textSecondary, fontSize: 11, fontVariant: ['tabular-nums'] }} numberOfLines={1}>
                {duration ? `${fmtSec(position)} / ${fmtSec(duration)}` : fmtSec(position)}
                {speed > 1 ? ` · ${speed}×` : ''}
              </Text>
            </View>

            <Pressable
              onPress={() => cycleVoiceSpeed()}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={`Скорость голосового ${speed}×, нажмите чтобы изменить`}
              style={({ pressed }) => [
                styles.speedBtn,
                { backgroundColor: speed > 1 ? theme.accentSoft : theme.surfacePressed, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <Text style={{ color: speed > 1 ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                {speed}×
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setExpanded((v) => !v)}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={expanded ? 'Свернуть расшифровку' : 'Показать расшифровку'}
              accessibilityState={{ expanded }}
              style={({ pressed }) => [styles.iconBtn, { opacity: pressed ? 0.6 : 1 }]}
            >
              <MotiView
                animate={{ rotate: expanded ? '180deg' : '0deg' }}
                transition={reduced ? { type: 'timing', duration: 0 } : { type: 'timing', duration: 160 }}
              >
                <Ionicons name="chevron-down" size={19} color={theme.textSecondary} />
              </MotiView>
            </Pressable>

            <Pressable
              onPress={() => {
                setExpanded(false);
                stopVoice();
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Остановить и закрыть голосовое"
              style={({ pressed }) => [styles.iconBtn, { opacity: pressed ? 0.6 : 1 }]}
            >
              <Ionicons name="close" size={18} color={theme.textSecondary} />
            </Pressable>
          </View>

          <View style={styles.block} onLayout={(e) => setBlockH(e.nativeEvent.layout.height)}>
            <View style={[styles.divider, { backgroundColor: theme.line }]} />
            {busy ? (
              <View style={styles.transcriptRow}>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>{busyLabel}</Text>
              </View>
            ) : transcript ? (
              <ScrollView style={styles.transcriptScroll} nestedScrollEnabled showsVerticalScrollIndicator={false}>
                <Text selectable style={styles.transcriptText}>
                  {words.map((wd, i) => {
                    const active = wd.t != null ? position >= wd.t : i < Math.floor(frac * words.length);
                    return (
                      <Text key={i} style={{ color: active ? theme.textPrimary : theme.textDisabled }}>
                        {wd.w}{' '}
                      </Text>
                    );
                  })}
                </Text>
                {transcript.truncated ? (
                  <Text style={{ color: theme.textDisabled, fontSize: 11.5, marginTop: 4 }}>· первые 10 минут</Text>
                ) : null}
              </ScrollView>
            ) : error ? (
              <View style={{ gap: 4 }}>
                <Text selectable style={{ color: theme.danger, fontSize: 12.5, lineHeight: 17 }}>
                  {error}
                </Text>
                {errorRetry ? (
                  <Pressable
                    onPress={runTranscribe}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="Повторить расшифровку"
                    style={({ pressed }) => [styles.transcriptRow, { opacity: pressed ? 0.7 : 1 }]}
                  >
                    <Ionicons name="refresh" size={14} color={theme.accent} />
                    <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>Повторить</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : support && !support.available ? (
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 17 }}>
                {support.reason ?? 'Локальная расшифровка недоступна на этом устройстве'}
              </Text>
            ) : showTranscribeBtn ? (
              <Pressable
                onPress={runTranscribe}
                accessibilityRole="button"
                accessibilityLabel="Расшифровать голосовое сообщение"
                disabled={modelReady === false && support === null}
                style={({ pressed }) => [styles.transcribeBtn, { backgroundColor: theme.accentSoft, opacity: pressed ? 0.75 : 1 }]}
              >
                <Ionicons name="document-text-outline" size={16} color={theme.accent} />
                <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }}>Расшифровать</Text>
              </Pressable>
            ) : null}
          </View>
        </Glass>
      </Reanimated.View>
    </MotiView>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: 12, marginTop: 6, marginBottom: 6 },
  clip: { overflow: 'hidden' },
  glass: { paddingHorizontal: 10, paddingVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 38 },
  avatarBtn: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  badge: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 17,
    height: 17,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  middle: { flex: 1, minWidth: 0, justifyContent: 'center' },
  barHit: { height: 18, justifyContent: 'center', marginTop: 1 },
  barTrack: { height: 4, borderRadius: 2, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 2 },
  speedBtn: {
    minWidth: 34,
    height: 30,
    borderRadius: 15,
    paddingHorizontal: 7,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  iconBtn: { width: 32, height: 38, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  block: { paddingTop: 10, paddingBottom: 2 },
  divider: { height: StyleSheet.hairlineWidth, marginBottom: 8 },
  transcriptRow: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24 },
  transcriptScroll: { maxHeight: 120 },
  transcriptText: { fontSize: 13, lineHeight: 18 },
  transcribeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 36,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
});

