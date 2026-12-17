/**
 * Качество звонка: потери, задержка, джиттер → уровень (excellent/good/poor/critical) для индикатора сети.
 * Живёт отдельно от комнаты: web-звонок читает RTCStatsReport треков LiveKit, kMesh-звонок считает
 * потери по номерам кадров и джиттер по времени прихода пакетов (ACK на голос по радио не летит).
 * Чистые функции проверяются в node.
 */
import { create } from 'zustand';

export type CallQualityLevel = 'excellent' | 'good' | 'poor' | 'critical';

export type CallQuality = {
  level: CallQualityLevel;
  /** Доля потерянных пакетов 0..1. */
  loss: number;
  /** Круговое время отклика, мс; null — сеть его не измеряет (kMesh). */
  rtt: number | null;
  /** Джиттер, мс. */
  jitter: number;
  reason: string;
  /** Голос идёт через kMesh: качество ограничено узкополосным кодеком. */
  meshCall: boolean;
  /** Название кодека голоса, если известен. */
  codec: string | null;
  bitrate: number | null;
  updatedAt: number;
};

export const QUALITY_RANK: Record<CallQualityLevel, number> = { excellent: 0, good: 1, poor: 2, critical: 3 };

export function worstLevel(a: CallQualityLevel, b: CallQualityLevel): CallQualityLevel {
  return QUALITY_RANK[a] >= QUALITY_RANK[b] ? a : b;
}

export type QualityInput = { loss?: number; rtt?: number | null; jitter?: number };

/**
 * Классификация для голосового звонка. Берётся худший из трёх показателей, причина называет его.
 * Пороги: потери 1/3/8 %, задержка 80/180/400 мс, джиттер 15/30/60 мс.
 */
export function classifyQuality(input: QualityInput): { level: CallQualityLevel; reason: string } {
  const loss = Math.max(0, Math.min(1, input.loss ?? 0));
  const rtt = input.rtt ?? null;
  const jitter = Math.max(0, input.jitter ?? 0);
  let level: CallQualityLevel = 'excellent';
  let reason = 'Связь стабильна';
  const bump = (next: CallQualityLevel, why: string) => {
    if (QUALITY_RANK[next] > QUALITY_RANK[level]) {
      level = next;
      reason = why;
    }
  };
  const pct = (v: number) => Math.round(v * 1000) / 10;
  if (loss >= 0.08) bump('critical', `Потери пакетов ${pct(loss)} %`);
  else if (loss >= 0.03) bump('poor', `Потери пакетов ${pct(loss)} %`);
  else if (loss >= 0.01) bump('good', `Потери пакетов ${pct(loss)} %`);
  if (rtt !== null) {
    const ms = Math.round(rtt);
    if (rtt >= 400) bump('critical', `Задержка ${ms} мс`);
    else if (rtt >= 180) bump('poor', `Задержка ${ms} мс`);
    else if (rtt >= 80) bump('good', `Задержка ${ms} мс`);
  }
  const j = Math.round(jitter);
  if (jitter >= 60) bump('critical', `Джиттер ${j} мс`);
  else if (jitter >= 30) bump('poor', `Джиттер ${j} мс`);
  else if (jitter >= 15) bump('good', `Джиттер ${j} мс`);
  return { level, reason };
}

export type AudioStatsReading = {
  /** Накопленные потери (входящие + то, что видит собеседник на приёме). */
  lost: number;
  received: number;
  sent: number;
  /** Круговое время, мс. */
  rtt: number | null;
  /** Джиттер, мс. */
  jitter: number;
  /** Мгновенная доля потерь от приёмника, если отчёт её отдаёт. */
  fractionLost: number | null;
};

type RawStat = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Разбор RTCStatsReport: только аудио, без видео и служебных записей. */
export function readAudioStats(report: RTCStatsReport | null | undefined): AudioStatsReading | null {
  if (!report) return null;
  let lost = 0;
  let received = 0;
  let sent = 0;
  let rtt: number | null = null;
  let jitter = 0;
  let fractionLost: number | null = null;
  let found = false;
  const visit = (s: RawStat) => {
    if (!s || (s.kind !== 'audio' && s.mediaType !== 'audio')) return;
    found = true;
    const type = String(s.type ?? '');
    if (type === 'inbound-rtp') {
      lost += Math.max(0, num(s.packetsLost) ?? 0);
      received += Math.max(0, num(s.packetsReceived) ?? 0);
      jitter = Math.max(jitter, (num(s.jitter) ?? 0) * 1000);
    } else if (type === 'remote-inbound-rtp') {
      lost += Math.max(0, num(s.packetsLost) ?? 0);
      const r = num(s.roundTripTime);
      if (r !== null) rtt = Math.max(rtt ?? 0, r * 1000);
      jitter = Math.max(jitter, (num(s.jitter) ?? 0) * 1000);
      const f = num(s.fractionLost);
      if (f !== null) fractionLost = Math.max(fractionLost ?? 0, f);
    } else if (type === 'outbound-rtp') {
      sent += Math.max(0, num(s.packetsSent) ?? 0);
    }
  };
  const anyReport = report as unknown as { forEach?: (cb: (v: unknown) => void) => void };
  if (typeof anyReport.forEach === 'function') anyReport.forEach((v) => visit(v as RawStat));
  else for (const v of report as unknown as Iterable<unknown>) visit(v as RawStat);
  if (!found) return null;
  return { lost, received, sent, rtt, jitter, fractionLost };
}

const IDLE_QUALITY: CallQuality = {
  level: 'excellent',
  loss: 0,
  rtt: null,
  jitter: 0,
  reason: '',
  meshCall: false,
  codec: null,
  bitrate: null,
  updatedAt: 0,
};

/**
 * Состояние канала звонка для индикатора: обычный интернет-канал, переподключение после смены
 * сети/обрыва или голос через kMesh (запасной путь).
 */
export type CallLinkState = 'online' | 'reconnecting' | 'mesh';

type QualityState = {
  quality: CallQuality;
  link: CallLinkState;
  setQuality: (patch: Partial<CallQuality>) => void;
  setLink: (link: CallLinkState) => void;
  reset: () => void;
};

export const useCallQuality = create<QualityState>((set) => ({
  quality: IDLE_QUALITY,
  link: 'online',
  setQuality: (patch) => set((s) => ({ quality: { ...s.quality, ...patch } })),
  setLink: (link) => set({ link }),
  reset: () => set({ quality: IDLE_QUALITY, link: 'online' }),
}));

export function codecLabel(bitrate: number | null): string | null {
  if (!bitrate) return null;
  if (bitrate >= 6000) return `Opus ${Math.round(bitrate / 1000)} кбит/с`;
  if (bitrate >= 3200) return `Codec2 ${bitrate}`;
  return `Codec2 ${bitrate} (узкополосный)`;
}

export type MeshMeterInput = {
  frameIdx: number;
  frames: number;
  /** Часы вывода, секунды. */
  at: number;
  /** Длительность кадра кодека, секунды. */
  frameSec: number;
  /** Текущий запас воспроизведения, секунды. */
  cushion: number;
  bitrate: number;
};

export type MeshQualitySample = { loss: number; jitter: number; cushion: number; bitrate: number };

/**
 * Счётчик качества для kMesh: потери — по разрывам номеров кадров (номер у отправителя сквозной),
 * джиттер — отклонение интервала прихода от идеального по числу кадров. Раз в emitEverySec отдаёт срез.
 */
export function createMeshQualityMeter(emitEverySec = 2) {
  let lastEnd = -1;
  let lastAt = 0;
  let missing = 0;
  let received = 0;
  let jitter = 0;
  let windowAt = 0;
  return {
    push(i: MeshMeterInput): MeshQualitySample | null {
      if (lastEnd < 0) {
        lastEnd = i.frameIdx + i.frames;
        lastAt = i.at;
        windowAt = i.at;
        return null;
      }
      // Перезапуск отправителя (номера начались заново) или очень старый пакет.
      if (i.frameIdx + 1500 < lastEnd) {
        lastEnd = i.frameIdx + i.frames;
        lastAt = i.at;
      } else if (i.frameIdx >= lastEnd) {
        const gap = i.frameIdx - lastEnd;
        if (gap > 0 && gap < 1500) missing += gap;
        received += i.frames;
        const ideal = (i.frameIdx + i.frames - lastEnd) * i.frameSec;
        const actual = i.at - lastAt;
        if (ideal > 0 && actual >= 0) {
          const dev = Math.abs(actual - ideal);
          jitter = jitter ? jitter * 0.9 + dev * 0.1 : dev;
        }
        lastEnd = i.frameIdx + i.frames;
        lastAt = i.at;
      }
      if (i.at - windowAt < emitEverySec) return null;
      windowAt = i.at;
      const total = missing + received;
      const sample = { loss: total ? missing / total : 0, jitter: jitter * 1000, cushion: i.cushion, bitrate: i.bitrate };
      missing = 0;
      received = 0;
      return sample;
    },
    reset(): void {
      lastEnd = -1;
      lastAt = 0;
      missing = 0;
      received = 0;
      jitter = 0;
      windowAt = 0;
    },
  };
}

/** Качество mesh-звонка: сеть + честный потолок узкополосного кодека. */
export function meshQuality(sample: MeshQualitySample, channel?: 'e-kmesh' | 'l-kmesh'): { level: CallQualityLevel; reason: string } {
  const base = classifyQuality({ loss: sample.loss, jitter: sample.jitter, rtt: null });
  let level = base.level;
  let reason = base.reason;
  const cap: CallQualityLevel = sample.bitrate >= 3200 ? 'good' : 'poor';
  if (QUALITY_RANK[level] < QUALITY_RANK[cap]) {
    level = cap;
    reason = `${channel === 'l-kmesh' ? 'LoRa' : 'kMesh'}: ${codecLabel(sample.bitrate) ?? 'узкополосный кодек'}`;
  }
  if (sample.cushion >= 1.2 && QUALITY_RANK[level] < QUALITY_RANK.poor) {
    level = 'poor';
    reason = `Задержка в эфире ${sample.cushion.toFixed(1)} с`;
  }
  return { level, reason };
}

/** Начало mesh-звонка: индикатор сразу честно показывает потолок канала, а не «excellent». */
export function beginMeshCall(opts: { channel?: 'e-kmesh' | 'l-kmesh'; bitrate: number }): void {
  const cap: CallQualityLevel = opts.bitrate >= 3200 ? 'good' : 'poor';
  useCallQuality.getState().setQuality({
    level: cap,
    loss: 0,
    rtt: null,
    jitter: 0,
    meshCall: true,
    codec: codecLabel(opts.bitrate),
    bitrate: opts.bitrate,
    reason: `${opts.channel === 'l-kmesh' ? 'LoRa' : 'kMesh'}: ${codecLabel(opts.bitrate) ?? 'голос'}`,
    updatedAt: Date.now(),
  });
}

export function reportMeshQuality(sample: MeshQualitySample, channel?: 'e-kmesh' | 'l-kmesh'): void {
  const { level, reason } = meshQuality(sample, channel);
  useCallQuality.getState().setQuality({
    level,
    loss: sample.loss,
    rtt: null,
    jitter: sample.jitter,
    meshCall: true,
    codec: codecLabel(sample.bitrate),
    bitrate: sample.bitrate,
    reason,
    updatedAt: Date.now(),
  });
}

export function endMeshCall(): void {
  if (useCallQuality.getState().quality.meshCall) useCallQuality.getState().reset();
}

/**
 * Слежение за качеством интернет-звонка по RTCStatsReport треков LiveKit.
 * Раз в intervalMs читает отчёты, считает прирост потерь за интервал и обновляет общий индикатор.
 * Возвращает остановку.
 */
export function startCallQualityMonitor(
  getTracks: () => Array<{ getRTCStatsReport(): Promise<RTCStatsReport | undefined> }>,
  opts: { meshCall?: boolean; intervalMs?: number; onSample?: (q: CallQuality) => void } = {},
): () => void {
  const prev = new Map<object, { lost: number; received: number; sent: number }>();
  let stopped = false;
  let running = false;
  const sample = async () => {
    if (stopped || running) return;
    running = true;
    try {
      let dLost = 0;
      let dReceived = 0;
      let dSent = 0;
      let rtt: number | null = null;
      let jitter = 0;
      let fractionLost: number | null = null;
      let any = false;
      for (const track of getTracks()) {
        let report: RTCStatsReport | undefined;
        try {
          report = await track.getRTCStatsReport();
        } catch {
          continue;
        }
        const stats = readAudioStats(report);
        if (!stats) continue;
        any = true;
        const before = prev.get(track);
        if (before) {
          dLost += Math.max(0, stats.lost - before.lost);
          dReceived += Math.max(0, stats.received - before.received);
          dSent += Math.max(0, stats.sent - before.sent);
        }
        prev.set(track, { lost: stats.lost, received: stats.received, sent: stats.sent });
        if (stats.rtt !== null) rtt = Math.max(rtt ?? 0, stats.rtt);
        jitter = Math.max(jitter, stats.jitter);
        if (stats.fractionLost !== null) fractionLost = Math.max(fractionLost ?? 0, stats.fractionLost);
      }
      if (!any) return;
      const total = dLost + dReceived + dSent;
      const loss = total > 0 ? Math.min(1, dLost / total) : (fractionLost ?? 0);
      const c = classifyQuality({ loss, rtt, jitter });
      const q: CallQuality = {
        level: c.level,
        loss,
        rtt,
        jitter,
        reason: c.reason,
        meshCall: opts.meshCall ?? false,
        codec: null,
        bitrate: null,
        updatedAt: Date.now(),
      };
      useCallQuality.getState().setQuality(q);
      opts.onSample?.(q);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void sample(), opts.intervalMs ?? 2500);
  void sample();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
