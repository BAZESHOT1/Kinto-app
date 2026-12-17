/**
 * Скрытая панель производительности (dev): открывается 7 тапами по версии
 * в «О приложении». Показывается только по запросу — все измерения (rAF-цикл,
 * опрос счётчиков, таймеры) живут в этом компоненте и монтируются вместе с ним:
 * закрыта панель — нет ни одного слушателя.
 *
 * Метрики:
 *  - FPS и доля «тяжёлых» кадров (rAF, окно 500 мс);
 *  - память: web — performance.memory, native — process.memoryUsage/Hermes stats
 *    (что доступно платформе; иначе честное «н/д»);
 *  - chatReveal: кольцевой буфер последних открытий чата из kv;
 *  - WS-события/с и BLE-записи/с (+ КБ/с) из горячих счётчиков metrics.ts.
 */
import React from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../theme/useTheme';
import {
  clearChatRevealSamples,
  getChatRevealSamples,
  readPerfCounters,
  type ChatRevealSample,
} from '../../perf/metrics';

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

/** Память процесса: используем то, что реально отдаёт платформа, без фейковых чисел. */
function readMemory(): { label: string; value: string } {
  const perf = (globalThis as { performance?: { memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number } } }).performance;
  const mem = perf?.memory;
  if (mem?.usedJSHeapSize) {
    return {
      label: 'JS heap',
      value: mem.jsHeapSizeLimit ? `${formatMb(mem.usedJSHeapSize)} / ${formatMb(mem.jsHeapSizeLimit)}` : formatMb(mem.usedJSHeapSize),
    };
  }
  const proc = (globalThis as { process?: { memoryUsage?: () => { heapUsed?: number; rss?: number } } }).process;
  if (proc?.memoryUsage) {
    try {
      const usage = proc.memoryUsage();
      if (usage?.heapUsed) return { label: 'Heap', value: formatMb(usage.heapUsed) };
      if (usage?.rss) return { label: 'RSS', value: formatMb(usage.rss) };
    } catch {
      /* платформа не поддерживает */
    }
  }
  const hermes = (globalThis as { HermesInternal?: { getInstrumentedStats?: () => Record<string, number> } }).HermesInternal;
  if (hermes?.getInstrumentedStats) {
    try {
      const stats = hermes.getInstrumentedStats();
      const heap = stats.js_heapSize ?? stats.heapSize ?? stats.js_allocatedBytes;
      if (heap) return { label: 'Hermes heap', value: formatMb(heap) };
    } catch {
      /* старый Hermes без статистики */
    }
  }
  return { label: 'Память', value: Platform.OS === 'web' ? 'н/д в браузере' : 'н/д (Hermes)' };
}

function summarize(samples: readonly ChatRevealSample[]): { avg: number; min: number; max: number } | null {
  if (!samples.length) return null;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = 0;
  for (const s of samples) {
    sum += s.ms;
    min = Math.min(min, s.ms);
    max = Math.max(max, s.ms);
  }
  return { avg: Math.round(sum / samples.length), min, max };
}

function MetricRow({ label, value, accent }: { label: string; value: string; accent?: string }) {
  const theme = useTheme();
  return (
    <View style={styles.metricRow}>
      <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{label}</Text>
      <Text
        style={{
          color: accent ?? theme.textPrimary,
          fontSize: 13,
          fontWeight: '700',
          fontVariant: ['tabular-nums'] as never,
        }}
      >
        {value}
      </Text>
    </View>
  );
}

function PerfPanelBody() {
  const theme = useTheme();
  const [fps, setFps] = React.useState(0);
  const [dropPct, setDropPct] = React.useState(0);
  const [memory, setMemory] = React.useState(readMemory);
  const [rates, setRates] = React.useState({ ws: 0, ble: 0, bleKb: 0 });
  const [samples, setSamples] = React.useState<readonly ChatRevealSample[]>(() => getChatRevealSamples());
  const prevRef = React.useRef({ at: Date.now(), counters: readPerfCounters() });

  // FPS: кадры считаем на rAF, обновляем цифры дважды в секунду (без ре-рендера на кадр).
  React.useEffect(() => {
    let raf = 0;
    let frames = 0;
    let drops = 0;
    let elapsed = 0;
    let last = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tick = (now: number) => {
      const dt = now - last;
      last = now;
      frames += 1;
      elapsed += dt;
      // Пропущен хотя бы один кадр 60 Гц (или кадр дольше 34 мс).
      if (dt > 34) drops += 1;
      if (elapsed >= 500) {
        setFps(Math.round((frames * 1000) / elapsed));
        setDropPct(Math.round((drops / frames) * 100));
        frames = 0;
        drops = 0;
        elapsed = 0;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // Раз в секунду: память, скорость событий и свежие chatReveal-сэмплы.
  React.useEffect(() => {
    prevRef.current = { at: Date.now(), counters: readPerfCounters() };
    const id = setInterval(() => {
      const now = Date.now();
      const current = readPerfCounters();
      const prev = prevRef.current;
      const seconds = Math.max(0.2, (now - prev.at) / 1000);
      setRates({
        ws: Math.round((current.wsEvents - prev.counters.wsEvents) / seconds),
        ble: Math.round((current.bleWrites - prev.counters.bleWrites) / seconds),
        bleKb: Math.round(((current.bleBytes - prev.counters.bleBytes) / seconds / 1024) * 10) / 10,
      });
      prevRef.current = { at: now, counters: current };
      setMemory(readMemory());
      setSamples(getChatRevealSamples());
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const reveal = summarize(samples);
  const fpsColor = fps >= 55 ? theme.success : fps >= 40 ? theme.warning : theme.danger;

  return (
    <View style={[styles.card, { backgroundColor: theme.surfaceElevated, borderColor: theme.line }]}>
      <View style={styles.head}>
        <Ionicons name="speedometer-outline" size={17} color={theme.accent} />
        <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '800', flex: 1 }}>Производительность</Text>
        <Text style={{ color: theme.textDisabled, fontSize: 10.5 }}>{Platform.OS}</Text>
      </View>

      <MetricRow label="FPS (rAF)" value={String(fps)} accent={fpsColor} />
      <MetricRow
        label="Тяжёлые кадры"
        value={`${dropPct}%`}
        accent={dropPct > 20 ? theme.danger : dropPct > 8 ? theme.warning : theme.success}
      />
      <MetricRow label={memory.label} value={memory.value} />
      <MetricRow label="WS-события/с" value={String(rates.ws)} />
      <MetricRow label="BLE-записи/с" value={`${rates.ble} · ${rates.bleKb} КБ/с`} />

      <View style={[styles.divider, { backgroundColor: theme.line }]} />

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text style={{ color: theme.textSecondary, fontSize: 12, flex: 1 }}>Открытие чата (chatReveal)</Text>
        {samples.length ? (
          <Pressable
            onPress={() => {
              clearChatRevealSamples();
              setSamples([]);
            }}
            accessibilityRole="button"
            accessibilityLabel="Очистить замеры открытия чата"
            hitSlop={6}
          >
            <Text style={{ color: theme.danger, fontSize: 11.5, fontWeight: '600' }}>Очистить</Text>
          </Pressable>
        ) : null}
      </View>
      {reveal ? (
        <Text style={{ color: theme.textPrimary, fontSize: 12.5, marginTop: 4, fontVariant: ['tabular-nums'] as never }}>
          avg {reveal.avg} мс · min {reveal.min} · max {reveal.max} · n={samples.length}
        </Text>
      ) : (
        <Text style={{ color: theme.textDisabled, fontSize: 12, marginTop: 4 }}>Пока нет замеров</Text>
      )}
      {samples.slice(-5).reverse().map((sample) => (
        <Text
          key={`${sample.at}-${sample.ms}`}
          style={{ color: theme.textSecondary, fontSize: 11, marginTop: 2, fontVariant: ['tabular-nums'] as never }}
          numberOfLines={1}
        >
          {sample.ms} мс · {sample.chatId.slice(0, 14) || 'чат'} · {new Date(sample.at).toLocaleTimeString('ru-RU')}
        </Text>
      ))}
    </View>
  );
}

/** Модальная панель: тело монтируется только когда visible — нулевая стоимость в закрытом виде. */
export function PerfPanel({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Закрыть панель производительности">
        <Pressable onPress={(event) => event.stopPropagation?.()} style={{ width: '100%', maxWidth: 460, alignSelf: 'center' }}>
          {visible ? <PerfPanelBody /> : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'center', padding: 16 },
  card: { borderWidth: 1, borderRadius: 18, padding: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 10 },
  metricRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 8 },
});
