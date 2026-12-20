/**
 * Koin-кошелёк (нативный, маршрут /wallet): баланс, переводы, получение,
 * история, сделки по эскроу, рынок модулей и продажа своих модулей.
 * Вход: строка «Koin-кошелёк» в настройках; чат с ботом @koin_bot — иконка
 * в шапке. Mini-app services/hub/wallet-app зеркалит этот экран секция в секцию.
 */
import React from 'react';
import {
  Image,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { MotiView } from 'moti';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import * as api from '../../src/data/api';
import type { KoinEscrow, KoinMarketModule, KoinMe, ModuleRow } from '../../src/data/api';
import { MODULES_KEY, useMe } from '../../src/data/queries';
import { useTheme } from '../../src/theme/useTheme';
import { motion } from '../../src/theme/motion';
import { CONTENT_BOTTOM_PAD, contentWidth } from '../../src/theme/layout';
import { GlassCard, SettingsSection } from '../../src/components/settings/SettingsUI';
import { SettingsDivider } from '../../src/components/settings/SettingsWidgets';
import { Btn } from '../../src/components/Btn';
import { PressableScale } from '../../src/components/profile/PressableScale';
import { ModalButtons, ProfileModal } from '../../src/components/profile/ProfileModal';
import { ConfirmModal } from '../../src/components/profile/ConfirmModal';
import { LottieLoader } from '../../src/components/lottie/LottieLoader';
import { LottieRefreshControl, RefreshLottieOverlay } from '../../src/components/lottie/LottieRefreshControl';
import { useReducedMotion } from '../../src/components/useReducedMotion';
import { copyText } from '../../src/utils/clipboard';
import { syncKv } from '../../src/storage/kv';
import { useStore } from '../../src/state/useStore';
import { safeBack } from '../../src/navigation/safeBack';

const HISTORY_PAGE = 30;
const USERNAME_RE = /^[a-z0-9_]{3,32}$/;

/* --------------------------------------------------------------- helpers -- */

function pendingMilliOf(me: KoinMe | undefined): number {
  return me?.pendingEscrowMilli ?? me?.pendingMilli ?? me?.escrowMilli ?? 0;
}

function plainMilli(milli: number): string {
  return api.formatKoin(milli).replace(/KOIN$/, '').trim().replace(/\s/g, '').replace(',', '.');
}

function dateKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string | undefined): string {
  if (!iso) return 'Ранее';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Ранее';
  const now = new Date();
  const yday = new Date(now);
  yday.setDate(now.getDate() - 1);
  if (dateKey(d) === dateKey(now)) return 'Сегодня';
  if (dateKey(d) === dateKey(yday)) return 'Вчера';
  return d.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}),
  });
}

function fmtTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/** «релиз через 1 дн. 4 ч» для handed_over-сделок; null — релиза нет/неизвестен. */
function releaseCountdown(releaseAt: string | null | undefined, nowMs: number): string | null {
  if (!releaseAt) return null;
  const at = new Date(releaseAt).getTime();
  if (!Number.isFinite(at)) return null;
  const diff = at - nowMs;
  if (diff <= 0) return 'срок освобождения наступил';
  const mins = Math.ceil(diff / 60_000);
  const h = Math.floor(mins / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d} дн. ${h - d * 24} ч`;
  if (h > 0) return `${h} ч ${mins - h * 60} мин`;
  return `${mins} мин`;
}

const KIND_LABELS: Record<string, string> = {
  welcome_bonus: 'Приветственный бонус',
  install_bonus: 'Бонус за установку модуля',
  uptime_reward: 'Аптайм модуля',
  uptime_bonus: 'Аптайм модуля',
  traffic_payment: 'Оплата трафика',
  traffic_earning: 'Доход за трафик',
  traffic: 'Трафик',
  settlement: 'Расчёт за трафик',
  transfer_in: 'Входящий перевод',
  transfer_out: 'Исходящий перевод',
  escrow_hold: 'Покупка — деньги в эскроу',
  purchase_hold: 'Покупка — деньги в эскроу',
  sale_proceeds: 'Выплата по продаже',
  escrow_released: 'Выплата по продаже',
  escrow_refund: 'Возврат из эскроу',
  purchase: 'Покупка модуля',
  buy: 'Покупка модуля',
  sale: 'Продажа модуля',
  admin_adjust: 'Корректировка администратора',
  admin_adjustment: 'Корректировка администратора',
  bonus: 'Начисление',
  reward: 'Начисление',
};

function kindLabel(kind: string, deltaMilli: number): string {
  const k = (kind ?? '').trim().toLowerCase();
  if (k === 'transfer') return deltaMilli > 0 ? 'Входящий перевод' : 'Исходящий перевод';
  if (KIND_LABELS[k]) return KIND_LABELS[k];
  if (k.includes('escrow') && k.includes('refund')) return 'Возврат из эскроу';
  if (k.includes('escrow') && (k.includes('release') || k.includes('proceed'))) return 'Выплата по продаже';
  if (k.includes('escrow')) return 'Эскроу по сделке';
  if (/(^|_)(in|credit|income|receive)($|_)/.test(k)) return 'Входящий перевод';
  if (/(^|_)(out|debit|expense|send)($|_)/.test(k)) return 'Исходящий перевод';
  if (!k) return 'Операция';
  const human = k.replace(/[_-]+/g, ' ');
  return human.charAt(0).toUpperCase() + human.slice(1);
}

type KindTone = 'in' | 'out' | 'escrow' | 'bonus';
function kindVisual(kind: string, deltaMilli: number): { icon: keyof typeof Ionicons.glyphMap; tone: KindTone } {
  const k = (kind ?? '').toLowerCase();
  if (k.includes('escrow') && k.includes('refund')) return { icon: 'arrow-undo-outline', tone: 'escrow' };
  if (k.includes('escrow') && (k.includes('release') || k.includes('proceed'))) return { icon: 'checkmark-circle-outline', tone: 'in' };
  if (k.includes('escrow') || k.includes('hold')) return { icon: 'lock-closed-outline', tone: 'escrow' };
  if (k.includes('bonus') || k.includes('reward') || k.includes('welcome') || k.includes('install') || k.includes('uptime') || k.includes('admin')) {
    return { icon: 'gift-outline', tone: deltaMilli >= 0 ? 'bonus' : 'out' };
  }
  if (k.includes('traffic') || k.includes('settlement')) {
    return { icon: 'swap-horizontal-outline', tone: deltaMilli >= 0 ? 'in' : 'out' };
  }
  if (deltaMilli > 0) return { icon: 'arrow-down-outline', tone: 'in' };
  if (deltaMilli < 0) return { icon: 'arrow-up-outline', tone: 'out' };
  return { icon: 'receipt-outline', tone: 'out' };
}

function entryDelta(e: api.KoinLedgerEntry): number {
  return Math.round(e.deltaMilli ?? e.amountMilli ?? 0);
}
function entryCounterparty(e: api.KoinLedgerEntry): string {
  if (e.counterpartyUsername) return e.counterpartyUsername.replace(/^@/, '');
  const fromNote = /@([A-Za-z0-9_]{3,32})/.exec(e.note ?? '')?.[1];
  return fromNote ?? '';
}
function entryDate(e: api.KoinLedgerEntry): string | undefined {
  return e.createdAt ?? e.date;
}

const STATUS_LABELS: Record<string, string> = {
  held: 'Ожидает передачи',
  handed_over: 'Передано',
  appealed: 'Спор',
  released: 'Завершено',
  refunded: 'Возвращено',
  cancelled: 'Отменено',
  completed: 'Завершено',
};
type ChipTone = 'warn' | 'accent' | 'danger' | 'ok' | 'neutral';
const STATUS_TONES: Record<string, ChipTone> = {
  held: 'warn',
  handed_over: 'accent',
  appealed: 'danger',
  released: 'ok',
  refunded: 'neutral',
};

function moduleMacOf(row: ModuleRow): string {
  const parts = api.koinMacParts(row.hardwareId ?? row.boardUuid ?? row.board_uuid ?? row.id);
  return parts?.mac ?? row.hardwareId ?? row.boardUuid ?? row.board_uuid ?? row.id;
}
function moduleMod6Of(row: ModuleRow): string | undefined {
  return api.koinMacParts(row.hardwareId ?? row.boardUuid ?? row.board_uuid ?? row.id)?.mod6;
}
function moduleTitleOf(row: ModuleRow): string {
  const name = (row.name ?? '').trim();
  if (name) return name;
  const mod6 = moduleMod6Of(row);
  return mod6 ? `Модуль ${mod6}` : 'Модуль';
}
function escrowTitleOf(e: KoinEscrow): string {
  const name = (e.moduleName ?? e.name ?? '').trim();
  if (name) return name;
  const mod6 = e.mod6 ?? api.koinMacParts(e.moduleMac ?? e.mac)?.mod6;
  return mod6 ? `Модуль ${mod6}` : 'Модуль';
}
function macShortOf(mac: string | null | undefined): string {
  const parts = api.koinMacParts(mac);
  return parts ? `…${parts.mod6}` : String(mac ?? '');
}
function marketTitleOf(m: KoinMarketModule): string {
  const name = (m.customName ?? m.name ?? '').trim();
  if (name) return name;
  return m.mod6 ? `Модуль ${m.mod6}` : 'Модуль';
}
function marketSellerOf(m: KoinMarketModule): string {
  return (m.sellerUsername ?? m.seller?.username ?? '').replace(/^@/, '');
}
function marketPriceOf(m: KoinMarketModule): number {
  return Math.round(m.salePriceMilli ?? m.priceMilli ?? 0);
}

/* ------------------------------------------------------------ offline cache -- */

const cacheKey = (kind: string, username: string) => `sg:koin-${kind}:${username || 'me'}`;

function readCachedMe(username: string): KoinMe | undefined {
  try {
    const raw = syncKv.getJSON<KoinMe>(cacheKey('me', username));
    return raw && typeof raw.balanceMilli === 'number' && Number.isFinite(raw.balanceMilli) ? raw : undefined;
  } catch {
    return undefined;
  }
}
function readCachedHistory(username: string): { ok: true; entries: api.KoinLedgerEntry[] } | undefined {
  try {
    const raw = syncKv.getJSON<{ ok?: boolean; entries?: unknown }>(cacheKey('history', username));
    if (!raw || !Array.isArray(raw.entries)) return undefined;
    const entries = raw.entries.filter((e): e is api.KoinLedgerEntry => !!e && typeof e === 'object');
    return entries.length ? { ok: true, entries } : undefined;
  } catch {
    return undefined;
  }
}

type KoinEscrowsData = Awaited<ReturnType<typeof api.api.koinMyEscrows>>;

/** Последний удачный список сделок: офлайн важно видеть эскроу, даже если сеть не ответила. */
function readCachedEscrows(username: string): KoinEscrowsData | undefined {
  try {
    const raw = syncKv.getJSON<Partial<KoinEscrowsData>>(cacheKey('escrows', username));
    if (!raw) return undefined;
    if (!Array.isArray(raw.asBuyer) && !Array.isArray(raw.asSeller) && !Array.isArray(raw.escrows)) return undefined;
    return raw as KoinEscrowsData;
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ мелочь -- */

function StatusChip({ status }: { status: string }) {
  const theme = useTheme();
  const tone = STATUS_TONES[status] ?? 'neutral';
  const palette: Record<ChipTone, { bg: string; fg: string }> = {
    warn: { bg: theme.warningSoft, fg: theme.warning },
    accent: { bg: theme.accentSoft, fg: theme.accent },
    danger: { bg: theme.dangerSoft, fg: theme.danger },
    ok: { bg: theme.successSoft, fg: theme.success },
    neutral: { bg: theme.surfacePressed, fg: theme.textSecondary },
  };
  const p = palette[tone];
  return (
    <View style={{ backgroundColor: p.bg, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
      <Text style={{ color: p.fg, fontSize: 11, fontWeight: '700' }}>{STATUS_LABELS[status] ?? status ?? '—'}</Text>
    </View>
  );
}

function SkeletonRows({ rows = 3 }: { rows?: number }) {
  const theme = useTheme();
  return (
    <View accessibilityLabel="Загрузка" style={{ gap: 10, paddingVertical: 4 }}>
      {Array.from({ length: rows }).map((_, i) => (
        <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: theme.surfacePressed }} />
          <View style={{ flex: 1, gap: 6 }}>
            <View style={{ height: 13, width: i % 2 ? '55%' : '72%', borderRadius: 6, backgroundColor: theme.surfacePressed }} />
            <View style={{ height: 11, width: '38%', borderRadius: 6, backgroundColor: theme.surfacePressed }} />
          </View>
          <View style={{ height: 13, width: 64, borderRadius: 6, backgroundColor: theme.surfacePressed }} />
        </View>
      ))}
    </View>
  );
}

function ModalRow({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingVertical: 6 }}>
      <Text style={{ color: theme.textSecondary, fontSize: 13 }}>{label}</Text>
      <Text style={{ color: accent ? theme.accent : theme.textPrimary, fontSize: 14.5, fontWeight: '700', flexShrink: 1, textAlign: 'right' }} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

type WalletModal =
  | { kind: 'send' }
  | { kind: 'buy'; item: KoinMarketModule }
  | { kind: 'buyDone'; chatId: string | null; seller: string | null; priceMilli: number; name: string }
  | { kind: 'appeal'; escrow: KoinEscrow }
  | { kind: 'handover'; escrow: KoinEscrow }
  | { kind: 'unsale'; mac: string; name: string }
  | null;

/* ------------------------------------------------------------------- экран -- */

export default function WalletScreen() {
  const theme = useTheme();
  const router = useRouter();
  const qc = useQueryClient();
  const reduced = useReducedMotion();
  const pushToast = useStore((s) => s.pushToast);
  const session = useStore((s) => s.session);
  const storedMe = useStore((s) => s.me);
  const transportOnline = useStore((s) => s.transportOnline);
  const transportGateway = useStore((s) => s.transportGateway);
  const transportModule = useStore((s) => s.transportModule);

  // Профиль нужен только ради username: если он уже есть в сессии/кэше, лишний /v1/me не шлём.
  const knownUsername = storedMe?.username ?? session?.username ?? '';
  const meProfile = useMe(!knownUsername);
  const username = knownUsername || meProfile.data?.username || '';

  const meshReady = transportGateway || Boolean(transportModule?.gateway);
  const webOffline = Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.onLine === false;
  /** Нет интернета, но kMesh может донести запрос: читаем по kMesh, деньги не двигаем. */
  const meshMode = !transportOnline && meshReady;
  const offlineLike = meshMode || (!transportOnline && webOffline);

  /* --- кэш на диске: показываем сразу, сеть обновляет в фоне --- */
  const cachedMe = React.useMemo(() => (username ? readCachedMe(username) : undefined), [username]);
  const cachedHistory = React.useMemo(() => (username ? readCachedHistory(username) : undefined), [username]);
  const cachedEscrows = React.useMemo(() => (username ? readCachedEscrows(username) : undefined), [username]);

  /**
   * Секции грузятся ступенями: баланс и история сразу, сделки/рынок/модули — когда
   * пользователь до них долистал (или через паузу, если интернет есть). По kMesh это
   * ещё и экономия эфира: одновременно в туннеле не больше двух запросов.
   */
  const [stage, setStage] = React.useState(0);
  const advanceStage = React.useCallback((n: number) => setStage((s) => (s >= n ? s : n)), []);
  React.useEffect(() => {
    if (!transportOnline) return;
    const t = setTimeout(() => advanceStage(2), 900);
    return () => clearTimeout(t);
  }, [transportOnline, advanceStage]);

  const historyLimit = meshMode ? api.KOIN_MESH_HISTORY_LIMIT : HISTORY_PAGE;

  /* --- запросы --- */
  const meQ = useQuery({
    queryKey: ['koin', 'me', username],
    queryFn: () => api.api.koinMe(),
    enabled: Boolean(username),
    staleTime: 30_000,
    retry: 1,
    initialData: cachedMe,
    initialDataUpdatedAt: 0,
    placeholderData: (prev) => prev,
  });
  const historyQ = useInfiniteQuery({
    queryKey: ['koin', 'history', username],
    enabled: Boolean(username),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => api.api.koinHistory(historyLimit, pageParam ?? null),
    // Страница помнит свой limit (по kMesh он меньше): иначе после смены связи
    // «Показать ещё» решал бы по чужому размеру страницы.
    getNextPageParam: (last) =>
      last.entries.length < (last.limit ?? historyLimit) ? undefined : String(last.entries[last.entries.length - 1]!.id),
    staleTime: 30_000,
    retry: 1,
    initialData: () => (cachedHistory ? { pages: [cachedHistory], pageParams: [undefined] } : undefined),
    initialDataUpdatedAt: 0,
  });
  const escrowsQ = useQuery({
    queryKey: ['koin', 'escrows', username],
    queryFn: () => api.api.koinMyEscrows(),
    enabled: Boolean(username) && stage >= 1,
    staleTime: 60_000,
    retry: 1,
    initialData: cachedEscrows,
    initialDataUpdatedAt: 0,
  });
  const marketQ = useQuery({
    queryKey: ['koin', 'market', username],
    queryFn: () => api.api.koinMarket(),
    enabled: Boolean(username) && stage >= 2,
    staleTime: 60_000,
    retry: 1,
    placeholderData: (prev) => prev,
  });
  // Тот же ключ, что у useModules(): общий кэш, но запрос не стартует до stage 2.
  const modulesQ = useQuery({
    queryKey: [MODULES_KEY, username],
    queryFn: () => api.api.listModules(),
    enabled: Boolean(username) && stage >= 2,
    staleTime: 60_000,
    placeholderData: (prev) => prev,
  });

  const me = meQ.data;
  const balanceMilli = me?.balanceMilli;
  const pendingMilli = pendingMilliOf(me);
  const creditLimitMilli = me?.creditLimitMilli ?? 0;
  const entries = React.useMemo(
    () => (historyQ.data?.pages ?? []).flatMap((p) => p.entries),
    [historyQ.data],
  );

  /* --- офлайн-снимки (последний успешный баланс/история/сделки) --- */
  React.useEffect(() => {
    if (meQ.data && username) syncKv.setJSON(cacheKey('me', username), meQ.data);
  }, [meQ.data, username]);
  React.useEffect(() => {
    const first = historyQ.data?.pages?.[0];
    if (first && username) syncKv.setJSON(cacheKey('history', username), { ok: true, entries: first.entries });
  }, [historyQ.data, username]);
  React.useEffect(() => {
    if (escrowsQ.data && username) syncKv.setJSON(cacheKey('escrows', username), escrowsQ.data);
  }, [escrowsQ.data, username]);

  /* --- count-up баланса при первом показе (пропуск при reduced motion) --- */
  // Тёплый кэш не анимируем с нуля: анимация стартует с уже показанного значения.
  const [dispMilli, setDispMilli] = React.useState(() => cachedMe?.balanceMilli ?? 0);
  const shownMilli = React.useRef(dispMilli);
  const countUpDone = React.useRef(false);
  React.useEffect(() => {
    if (balanceMilli == null) return;
    if (countUpDone.current || reduced) {
      countUpDone.current = true;
      shownMilli.current = balanceMilli;
      setDispMilli(balanceMilli);
      return;
    }
    countUpDone.current = true;
    const from = shownMilli.current;
    if (from === balanceMilli) return;
    const start = Date.now();
    const dur = 700;
    let raf = 0;
    const tick = () => {
      const p = Math.min(1, (Date.now() - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const v = Math.round(from + (balanceMilli - from) * eased);
      shownMilli.current = v;
      setDispMilli(v);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [balanceMilli, reduced]);

  /* --- тик для обратных отсчётов релиза эскроу --- */
  const [nowTick, setNowTick] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  /* --- QR получения: веб — настоящий QR (qrcode уже в зависимостях, паттерн
         ProfileQrModal); натив — только копируемая карточка username. --- */
  const [qrUrl, setQrUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (Platform.OS !== 'web' || !username) {
      setQrUrl(null);
      return;
    }
    let alive = true;
    void (async () => {
      try {
        const mod: any = await import('qrcode');
        const toDataURL = mod?.default?.toDataURL ?? mod?.toDataURL;
        if (typeof toDataURL !== 'function') throw new Error('qrcode_unavailable');
        const dataUrl = await toDataURL(`@${username}`, {
          errorCorrectionLevel: 'M',
          margin: 1,
          width: 260,
          color: { dark: '#0A0E14', light: '#FFFFFF' },
        });
        if (alive) setQrUrl(String(dataUrl));
      } catch {
        if (alive) setQrUrl(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [username]);

  /* --- локальное состояние действий --- */
  const scrollRef = React.useRef<ScrollView>(null);
  const sectionY = React.useRef<Record<string, number>>({});
  const viewportY = React.useRef(0);
  const viewportH = React.useRef(0);
  /** Включить секцию, если её начало уже близко к видимой области (скролл, layout, старт). */
  const syncStage = React.useCallback(() => {
    const bottom = viewportY.current + viewportH.current;
    const escrowsY = sectionY.current['escrows'];
    const marketY = sectionY.current['market'];
    if (escrowsY != null && bottom >= escrowsY - 400) advanceStage(1);
    if (marketY != null && bottom >= marketY - 600) advanceStage(2);
  }, [advanceStage]);
  const scrollToSection = (id: string) => {
    const y = sectionY.current[id];
    if (y == null || !scrollRef.current) return;
    scrollRef.current.scrollTo({ y: Math.max(0, y - 8), animated: !reduced });
  };
  const onSectionLayout = (id: string) => (e: { nativeEvent: { layout: { y: number } } }) => {
    sectionY.current[id] = e.nativeEvent.layout.y;
    syncStage();
  };

  const [sendUser, setSendUser] = React.useState('');
  const [sendAmount, setSendAmount] = React.useState('');
  const [sendError, setSendError] = React.useState('');
  const [sendSuccess, setSendSuccess] = React.useState<{ username: string; milli: number; balanceMilli: number | null } | null>(null);

  const [modal, setModal] = React.useState<WalletModal>(null);
  const [modalError, setModalError] = React.useState('');
  const [busyKind, setBusyKind] = React.useState<string | null>(null);
  const [appealReason, setAppealReason] = React.useState('');
  const [botBusy, setBotBusy] = React.useState(false);

  const closeModal = React.useCallback(() => {
    if (busyKind) return;
    setModal(null);
    setModalError('');
  }, [busyKind]);

  function invalidateKoin(marketToo = false) {
    void qc.invalidateQueries({ queryKey: ['koin', 'me'] });
    void qc.invalidateQueries({ queryKey: ['koin', 'history'] });
    void qc.invalidateQueries({ queryKey: ['koin', 'escrows'] });
    if (marketToo) void qc.invalidateQueries({ queryKey: ['koin', 'market'] });
  }

  /**
   * Деньги по kMesh не двигаем: туннель не заменяет интернет-канал по доверию и не защищает
   * от повторной доставки, поэтому переводы/покупки/сделки требуют обычного интернета.
   * Чтение (баланс, история, рынок, сделки) по kMesh разрешено.
   */
  const blockMoneyOffline = React.useCallback((): boolean => {
    if (!meshMode && !webOffline) return false;
    pushToast({ kind: 'error', message: 'Переводы и сделки требуют интернет-соединения' });
    return true;
  }, [meshMode, webOffline, pushToast]);

  /** Честный текст ошибки чтения: 413 от туннеля и офлайн не должны выглядеть как «сломалось». */
  const readErrorText = (err: unknown, fallback: string): string => {
    if (err instanceof api.ApiError && err.code === 'response_too_large') return api.koinErrorText(err);
    if (meshMode) return 'Нет ответа по kMesh. Данные обновятся, когда появится связь.';
    return fallback;
  };

  async function openChatById(chatId: string) {
    router.push(`/chat/${chatId}` as never);
  }
  async function openDealChat(chatId: string | null | undefined, seller: string | null | undefined) {
    setModal(null);
    if (chatId) {
      await openChatById(chatId);
      return;
    }
    if (seller) {
      try {
        const created = await api.api.createChat({ type: 'direct', username: seller });
        router.push(`/chat/${created.id}` as never);
      } catch (e) {
        pushToast({ kind: 'error', message: api.koinErrorText(e) });
      }
      return;
    }
    pushToast({ kind: 'error', message: 'Чат сделки пока не появился в списке — обновите кошелёк чуть позже' });
  }

  /** Чат с ботом-кошельком @koin_bot (прежняя логика строки в настройках). */
  async function openBotChat() {
    if (botBusy) return;
    setBotBusy(true);
    try {
      const chats = await api.api.listChats().catch(() => [] as Awaited<ReturnType<typeof api.api.listChats>>);
      const existing = chats.find(
        (c) => c.type === 'direct' && c.members.some((m) => m.username.toLowerCase() === 'koin_bot'),
      );
      const chatId = existing?.id ?? (await api.api.createChat({ type: 'direct', username: 'koin_bot' })).id;
      router.push(`/chat/${chatId}` as never);
    } catch {
      pushToast({ kind: 'error', message: 'Чат с ботом-кошельком пока недоступен' });
    } finally {
      setBotBusy(false);
    }
  }

  async function copyUsername() {
    if (!username) return;
    const ok = await copyText(`@${username}`);
    pushToast(ok ? { kind: 'success', message: 'Username скопирован' } : { kind: 'error', message: 'Не удалось скопировать' });
  }
  async function shareUsername() {
    if (!username) return;
    try {
      await Share.share({ message: `Отправьте мне KOIN в Kinto: @${username}` });
    } catch {
      /* пользователь отменил шаринг */
    }
  }

  /* --- перевод --- */
  const sendMilli = api.parseKoinToMilli(sendAmount);
  function askSendConfirm() {
    if (blockMoneyOffline()) return;
    setSendError('');
    setSendSuccess(null);
    const user = sendUser.trim().replace(/^@/, '').toLowerCase();
    if (!USERNAME_RE.test(user)) {
      setSendError('Укажите username получателя: 3–32 символа, только a–z, 0–9 и «_».');
      return;
    }
    if (sendMilli == null || sendMilli <= 0) {
      setSendError('Укажите сумму в KOIN, например 12,5.');
      return;
    }
    if (balanceMilli != null && sendMilli > balanceMilli) {
      setSendError(`Недостаточно KOIN: доступно ${api.formatKoin(balanceMilli)}.`);
      return;
    }
    setModalError('');
    setModal({ kind: 'send' });
  }
  async function doTransfer() {
    if (busyKind || blockMoneyOffline()) return;
    const user = sendUser.trim().replace(/^@/, '').toLowerCase();
    const milli = sendMilli;
    if (milli == null || milli <= 0) return;
    setBusyKind('transfer');
    setModalError('');
    try {
      const res = await api.api.koinTransfer(user, milli);
      setSendSuccess({ username: user, milli, balanceMilli: res.balanceMilli ?? (balanceMilli != null ? balanceMilli - milli : null) });
      setSendUser('');
      setSendAmount('');
      setModal(null);
      invalidateKoin();
      pushToast({ kind: 'success', message: 'Перевод выполнен' });
    } catch (e) {
      setModalError(api.koinErrorText(e));
    } finally {
      setBusyKind(null);
    }
  }

  /* --- покупка --- */
  async function doBuy(item: KoinMarketModule) {
    if (busyKind || blockMoneyOffline()) return;
    setBusyKind('buy');
    setModalError('');
    try {
      const res = await api.api.koinBuyModule(item.moduleMac);
      const chatId = res.chatId ?? res.dealChatId ?? res.escrow?.chatId ?? res.escrow?.dealChatId ?? null;
      const seller = res.sellerUsername ?? res.escrow?.sellerUsername ?? marketSellerOf(item) ?? null;
      const price = marketPriceOf(item) || res.escrow?.amountMilli || 0;
      setModal({ kind: 'buyDone', chatId, seller: seller || null, priceMilli: price, name: marketTitleOf(item) });
      setModalError('');
      invalidateKoin(true);
    } catch (e) {
      setModalError(api.koinErrorText(e));
      invalidateKoin(true);
    } finally {
      setBusyKind(null);
    }
  }

  /* --- сделки --- */
  async function doHandover(escrow: KoinEscrow) {
    if (busyKind || blockMoneyOffline()) return;
    setBusyKind('handover');
    setModalError('');
    try {
      await api.api.koinConfirmHandover(escrow.id);
      setModal(null);
      invalidateKoin();
      pushToast({ kind: 'success', message: 'Передача подтверждена' });
    } catch (e) {
      setModalError(api.koinErrorText(e));
      invalidateKoin();
    } finally {
      setBusyKind(null);
    }
  }
  async function doAppeal(escrow: KoinEscrow) {
    if (busyKind || blockMoneyOffline()) return;
    const reason = appealReason.trim();
    if (!reason) {
      setModalError('Опишите причину спора.');
      return;
    }
    setBusyKind('appeal');
    setModalError('');
    try {
      await api.api.koinAppealEscrow(escrow.id, reason);
      setAppealReason('');
      setModal(null);
      invalidateKoin();
      pushToast({ kind: 'success', message: 'Спор открыт' });
    } catch (e) {
      setModalError(api.koinErrorText(e));
    } finally {
      setBusyKind(null);
    }
  }

  /* --- продажа своего модуля (снятие — из карточки модуля) --- */
  async function doUnsale(mac: string) {
    if (busyKind || blockMoneyOffline()) return;
    setBusyKind('unsale');
    try {
      await api.api.koinSetModuleSale(mac, 0);
      setModal(null);
      void qc.invalidateQueries({ queryKey: [MODULES_KEY] });
      void qc.invalidateQueries({ queryKey: ['koin', 'market'] });
      pushToast({ kind: 'success', message: 'Модуль снят с продажи' });
    } catch (e) {
      pushToast({ kind: 'error', message: api.koinErrorText(e) });
    } finally {
      setBusyKind(null);
    }
  }

  const refreshing = meQ.isRefetching || historyQ.isRefetching || escrowsQ.isRefetching || marketQ.isRefetching || modulesQ.isRefetching;
  const onRefresh = () => {
    // Жест обновления догружает и отложенные секции: инвалидация разбудит их при включении.
    // По kMesh секции не форсируем: эфир узкий, лишние запросы вытеснят то, что открыто.
    if (!meshMode) advanceStage(2);
    void qc.invalidateQueries({ queryKey: ['koin'] });
    void qc.invalidateQueries({ queryKey: [MODULES_KEY] });
  };
  const loadMoreHistory = React.useCallback(() => {
    if (historyQ.hasNextPage && !historyQ.isFetchingNextPage && !historyQ.isLoading) {
      void historyQ.fetchNextPage();
    }
  }, [historyQ]);

  const historyGroups = React.useMemo(() => {
    const groups: Array<{ key: string; label: string; items: api.KoinLedgerEntry[] }> = [];
    for (const e of entries) {
      const iso = entryDate(e);
      const d = iso ? new Date(iso) : null;
      const key = d && !Number.isNaN(d.getTime()) ? dateKey(d) : 'other';
      const last = groups[groups.length - 1];
      if (!last || last.key !== key) groups.push({ key, label: dayLabel(iso), items: [e] });
      else last.items.push(e);
    }
    return groups;
  }, [entries]);

  const escrowsData = escrowsQ.data;
  const asBuyer: KoinEscrow[] = escrowsData?.asBuyer ?? (escrowsData?.escrows ?? []).filter((e) => e.role === 'buyer' || (username !== '' && e.buyerUsername === username));
  const asSeller: KoinEscrow[] = escrowsData?.asSeller ?? (escrowsData?.escrows ?? []).filter((e) => e.role === 'seller' || (username !== '' && e.sellerUsername === username));
  const market = marketQ.data?.modules ?? [];
  const myModules = React.useMemo(
    () => (modulesQ.data ?? []).filter((m) => !!m && !m.shadow),
    [modulesQ.data],
  );

  const inputStyle = {
    backgroundColor: theme.surfaceElevated,
    borderColor: theme.line,
    color: theme.textPrimary,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    minHeight: 48,
    fontSize: 15,
  } as const;

  const updatedAt = meQ.dataUpdatedAt ? new Date(meQ.dataUpdatedAt) : null;

  return (
    <View style={{ flex: 1 }}>
      {/* ------------------------------------------------------------- шапка -- */}
      <View style={[styles.pageHead, { borderBottomColor: theme.line }]}>
        <Pressable
          onPress={() => safeBack(router, '/settings')}
          accessibilityRole="button"
          accessibilityLabel="Назад"
          hitSlop={8}
          style={({ pressed }) => [styles.backBtn, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Ionicons name="chevron-back" size={22} color={theme.textSecondary} />
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: theme.textPrimary, fontSize: 21, fontWeight: '800' }} numberOfLines={1}>
            Koin-кошелёк
          </Text>
          <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
            {username ? `@${username} · баланс в KOIN` : 'Баланс, переводы и сделки'}
          </Text>
        </View>
        <PressableScale
          onPress={() => void shareUsername()}
          disabled={!username}
          accessibilityRole="button"
          accessibilityLabel="Поделиться своим username для получения KOIN"
          accessibilityState={{ disabled: !username }}
          style={[styles.iconBtn, { borderColor: theme.glassBorder, opacity: username ? 1 : 0.45 }]}
        >
          <Ionicons name="share-outline" size={19} color={theme.textPrimary} />
        </PressableScale>
        <PressableScale
          onPress={() => void openBotChat()}
          disabled={botBusy}
          accessibilityRole="button"
          accessibilityLabel="Чат с ботом-кошельком @koin_bot"
          accessibilityState={{ disabled: botBusy, busy: botBusy }}
          style={[styles.iconBtn, { borderColor: theme.glassBorder }]}
        >
          {botBusy ? (
            <LottieLoader size={20} accessibilityLabel="Открываем чат с ботом" />
          ) : (
            <Ionicons name="chatbubble-ellipses-outline" size={19} color={theme.textPrimary} />
          )}
        </PressableScale>
      </View>

      <View style={{ flex: 1 }}>
      <ScrollView
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={200}
        onLayout={(e) => {
          viewportH.current = e.nativeEvent.layout.height;
          syncStage();
        }}
        onScroll={(e) => {
          const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
          viewportY.current = contentOffset.y;
          viewportH.current = layoutMeasurement.height;
          // Догрузка секций по мере прокрутки: по kMesh не тратим эфир на то, что не открыто.
          syncStage();
          if (contentOffset.y + layoutMeasurement.height >= contentSize.height - 500) loadMoreHistory();
        }}
        refreshControl={<LottieRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        contentContainerStyle={{ paddingBottom: CONTENT_BOTTOM_PAD + 12 }}
      >
        <View style={{ width: '100%', maxWidth: contentWidth.settings, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 14 }}>
          {/* --------------------------------------------------------- баланс -- */}
          <View onLayout={onSectionLayout('balance')}>
            <MotiView
              from={reduced ? { opacity: 0 } : { opacity: 0, translateY: 10, scale: 0.995 }}
              animate={{ opacity: 1, translateY: 0, scale: 1 }}
              transition={reduced ? { type: 'timing', duration: 0 } : motion.spring}
            >
              <View style={{ borderRadius: 22, overflow: 'hidden', borderWidth: 1, borderColor: theme.glassBorder, marginBottom: 18 }}>
                <LinearGradient
                  colors={[theme.accentSoft, theme.surfaceElevated]}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={{ padding: 20, alignItems: 'center', gap: 4 }}
                >
                  <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '700', letterSpacing: 0.6 }}>
                    ВАШ БАЛАНС{username ? ` · @${username}` : ''}
                  </Text>
                  {meQ.isError && !me ? (
                    <View style={{ alignItems: 'center', gap: 10, paddingVertical: 8 }}>
                      <Ionicons name="cloud-offline-outline" size={26} color={theme.textDisabled} />
                      <Text style={{ color: theme.textSecondary, fontSize: 13.5, textAlign: 'center' }}>
                        {meshMode
                          ? 'Нет ответа по kMesh. Баланс появится, когда связь восстановится.'
                          : 'Не удалось загрузить баланс. Данные могли устареть.'}
                      </Text>
                      <Btn title="Повторить" size="m" onPress={() => void meQ.refetch()} />
                    </View>
                  ) : me ? (
                    <>
                      <Text
                        style={{ color: theme.textPrimary, fontSize: 36, fontWeight: '800', lineHeight: 42 }}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        accessibilityLabel={`Ваш баланс ${api.formatKoin(balanceMilli ?? 0)}`}
                      >
                        {api.formatKoin(Math.round(dispMilli))}
                      </Text>
                      {pendingMilli > 0 ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
                          <Ionicons name="lock-closed-outline" size={13} color={theme.warning} />
                          <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '600' }}>
                            · в сделках {api.formatKoin(pendingMilli)}
                          </Text>
                        </View>
                      ) : null}
                      {(balanceMilli ?? 0) < 0 ? (
                        <View style={{ backgroundColor: theme.warningSoft, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, marginTop: 8, maxWidth: 420 }}>
                          <Text style={{ color: theme.warning, fontSize: 12.5, fontWeight: '600', textAlign: 'center', lineHeight: 17 }}>
                            Баланс ниже нуля — использован кредит на трафик. Лимит кредита: {api.formatKoin(creditLimitMilli)}
                            {creditLimitMilli + (balanceMilli ?? 0) > 0 ? `, доступно ещё ${api.formatKoin(creditLimitMilli + (balanceMilli ?? 0))}` : ''}
                          </Text>
                        </View>
                      ) : null}
                      {updatedAt ? (
                        <Text style={{ color: theme.textDisabled, fontSize: 11.5, marginTop: 6 }}>
                          Обновлено {updatedAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}
                        </Text>
                      ) : null}
                      {offlineLike ? (
                        <View
                          accessibilityLabel={meshMode ? 'Данные получены по kMesh в офлайне' : 'Нет сети, показаны сохранённые данные'}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 6,
                            marginTop: 6,
                            paddingHorizontal: 10,
                            paddingVertical: 4,
                            borderRadius: 999,
                            backgroundColor: theme.surfacePressed,
                          }}
                        >
                          <Ionicons
                            name={meshMode ? 'radio-outline' : 'cloud-offline-outline'}
                            size={13}
                            color={meshMode ? theme.accent : theme.textSecondary}
                          />
                          <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '600' }}>
                            {meshMode
                              ? meQ.isFetching || historyQ.isFetching
                                ? 'kMesh · обновление…'
                                : 'kMesh · офлайн-данные'
                              : 'Офлайн · сохранённые данные'}
                          </Text>
                        </View>
                      ) : null}
                    </>
                  ) : (
                    <View accessibilityLabel="Загрузка баланса" style={{ paddingVertical: 10, alignItems: 'center', gap: 8 }}>
                      <LottieLoader size={56} />
                      {meshMode ? (
                        <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '600' }}>kMesh · загрузка…</Text>
                      ) : null}
                    </View>
                  )}
                </LinearGradient>
              </View>
            </MotiView>

            {/* быстрые действия */}
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginBottom: 18 }}>
              <PressableScale
                onPress={() => scrollToSection('transfer')}
                accessibilityRole="button"
                accessibilityLabel="Отправить KOIN"
                style={[styles.quickPrimary, { backgroundColor: theme.accent }]}
              >
                <Ionicons name="paper-plane-outline" size={17} color={theme.onAccent} />
                <Text style={{ color: theme.onAccent, fontSize: 13.5, fontWeight: '700' }}>Отправить</Text>
              </PressableScale>
              <PressableScale
                onPress={() => scrollToSection('history')}
                accessibilityRole="button"
                accessibilityLabel="История операций"
                style={[styles.quick, { backgroundColor: theme.glass, borderColor: theme.glassBorder }]}
              >
                <Ionicons name="receipt-outline" size={17} color={theme.accent} />
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>История</Text>
              </PressableScale>
              <PressableScale
                onPress={() => {
                  advanceStage(2);
                  scrollToSection('market');
                }}
                accessibilityRole="button"
                accessibilityLabel="Рынок модулей"
                style={[styles.quick, { backgroundColor: theme.glass, borderColor: theme.glassBorder }]}
              >
                <Ionicons name="storefront-outline" size={17} color={theme.accent} />
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Рынок</Text>
              </PressableScale>
              <PressableScale
                onPress={() => {
                  advanceStage(1);
                  scrollToSection('escrows');
                }}
                accessibilityRole="button"
                accessibilityLabel="Мои сделки"
                style={[styles.quick, { backgroundColor: theme.glass, borderColor: theme.glassBorder }]}
              >
                <Ionicons name="swap-horizontal-outline" size={17} color={theme.accent} />
                <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Сделки</Text>
              </PressableScale>
            </View>
          </View>

          {/* --------------------------------------------------------- перевод -- */}
          <View onLayout={onSectionLayout('transfer')}>
            <SettingsSection title="Перевод KOIN" delay={20}>
              <GlassCard>
                <View style={{ padding: 12, gap: 10 }}>
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>Кому (username)</Text>
                  <TextInput
                    value={sendUser}
                    onChangeText={(v) => {
                      setSendUser(v);
                      if (sendError) setSendError('');
                      if (sendSuccess) setSendSuccess(null);
                    }}
                    placeholder="@username"
                    placeholderTextColor={theme.textDisabled}
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={34}
                    accessibilityLabel="Кому отправить KOIN, username получателя"
                    style={inputStyle}
                  />
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>Сумма, KOIN</Text>
                  <TextInput
                    value={sendAmount}
                    onChangeText={(v) => {
                      setSendAmount(v);
                      if (sendError) setSendError('');
                      if (sendSuccess) setSendSuccess(null);
                    }}
                    placeholder="0,00"
                    placeholderTextColor={theme.textDisabled}
                    keyboardType="decimal-pad"
                    accessibilityLabel="Сумма перевода в KOIN"
                    style={inputStyle}
                  />
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>
                    Комиссия: 0 KOIN{balanceMilli != null ? ` · Доступно: ${api.formatKoin(balanceMilli)}` : ''}
                  </Text>
                  {sendError ? (
                    <Text accessibilityLiveRegion="polite" style={{ color: theme.danger, fontSize: 13 }}>
                      {sendError}
                    </Text>
                  ) : null}
                  <Btn title="Отправить" size="m" disabled={balanceMilli == null} onPress={askSendConfirm} accessibilityLabel="Отправить KOIN" />
                  {sendSuccess ? (
                    <MotiView
                      from={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.94 }}
                      animate={{ opacity: 1, scale: 1 }}
                      transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: theme.successSoft, borderRadius: 14, padding: 12 }}
                    >
                      <Ionicons name="checkmark-circle" size={24} color={theme.success} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Перевод выполнен</Text>
                        <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>
                          {api.formatKoin(sendSuccess.milli)} пользователю @{sendSuccess.username}
                          {sendSuccess.balanceMilli != null ? ` · новый баланс ${api.formatKoin(sendSuccess.balanceMilli)}` : ''}
                        </Text>
                      </View>
                    </MotiView>
                  ) : null}
                </View>
              </GlassCard>
            </SettingsSection>
          </View>

          {/* ------------------------------------------------------- получить -- */}
          <View onLayout={onSectionLayout('receive')}>
            <SettingsSection title="Получить KOIN" delay={40}>
              <GlassCard>
                <View style={{ padding: 16, alignItems: 'center', gap: 10 }}>
                  <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center' }}>
                    Ваш username для переводов — отправьте его человеку:
                  </Text>
                  <Text
                    selectable
                    style={{ color: theme.textPrimary, fontSize: 22, fontWeight: '800' }}
                    accessibilityLabel={`Ваш username ${username ? `@${username}` : 'не загружен'}`}
                  >
                    {username ? `@${username}` : '—'}
                  </Text>
                  {qrUrl ? (
                    <View style={{ backgroundColor: '#FFFFFF', borderRadius: 18, padding: 12, borderWidth: 1, borderColor: theme.line }}>
                      <Image source={{ uri: qrUrl }} style={{ width: 176, height: 176 }} resizeMode="contain" accessibilityLabel={`QR-код с username @${username}`} />
                    </View>
                  ) : Platform.OS === 'web' ? null : (
                    <Text style={{ color: theme.textDisabled, fontSize: 11.5, textAlign: 'center' }}>
                      QR-код доступен в веб-версии кошелька
                    </Text>
                  )}
                  <View style={{ flexDirection: 'row', gap: 10, width: '100%' }}>
                    <View style={{ flex: 1 }}>
                      <Btn title="Копировать" size="m" variant="ghost" disabled={!username} onPress={() => void copyUsername()} accessibilityLabel="Скопировать мой username" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Btn title="Поделиться" size="m" disabled={!username} onPress={() => void shareUsername()} accessibilityLabel="Поделиться моим username" />
                    </View>
                  </View>
                </View>
              </GlassCard>
            </SettingsSection>
          </View>

          {/* --------------------------------------------------------- история -- */}
          <View onLayout={onSectionLayout('history')}>
            <SettingsSection title="История" delay={60}>
              {historyQ.isLoading && !entries.length ? (
                <GlassCard>
                  <View style={{ padding: 12 }}>
                    <SkeletonRows rows={4} />
                  </View>
                </GlassCard>
              ) : historyQ.isError && !entries.length ? (
                <GlassCard>
                  <View style={{ padding: 18, alignItems: 'center', gap: 10 }}>
                    <Ionicons name="cloud-offline-outline" size={24} color={theme.textDisabled} />
                    <Text style={{ color: theme.textSecondary, fontSize: 13.5, textAlign: 'center' }}>{readErrorText(historyQ.error, 'Не удалось загрузить историю.')}</Text>
                    <Btn title="Повторить" size="m" onPress={() => void historyQ.refetch()} />
                  </View>
                </GlassCard>
              ) : !entries.length ? (
                <GlassCard>
                  <View style={{ padding: 22, alignItems: 'center', gap: 8 }}>
                    <Ionicons name="receipt-outline" size={26} color={theme.textDisabled} />
                    <Text style={{ color: theme.textSecondary, fontSize: 13.5 }}>Операций пока нет.</Text>
                  </View>
                </GlassCard>
              ) : (
                <GlassCard>
                  {historyGroups.map((group, gi) => (
                    <View key={group.key}>
                      {gi > 0 ? <SettingsDivider /> : null}
                      <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '700', letterSpacing: 0.6, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 2 }}>
                        {group.label.toUpperCase()}
                      </Text>
                      {group.items.map((e, i) => {
                        const delta = entryDelta(e);
                        const visual = kindVisual(e.kind, delta);
                        const cp = entryCounterparty(e);
                        const tonePalette: Record<KindTone, { bg: string; fg: string }> = {
                          in: { bg: theme.successSoft, fg: theme.success },
                          out: { bg: theme.surfacePressed, fg: theme.textSecondary },
                          escrow: { bg: theme.warningSoft, fg: theme.warning },
                          bonus: { bg: theme.accentSoft, fg: theme.accent },
                        };
                        const tone = tonePalette[visual.tone];
                        const balanceAfter = e.balanceAfterMilli ?? e.balanceAfter ?? null;
                        return (
                          <View key={`${String(e.id)}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 12, paddingVertical: 10, minHeight: 52 }}>
                            <View style={{ width: 36, height: 36, borderRadius: 12, backgroundColor: tone.bg, alignItems: 'center', justifyContent: 'center' }}>
                              <Ionicons name={visual.icon} size={17} color={tone.fg} />
                            </View>
                            <View style={{ flex: 1, minWidth: 0 }}>
                              <Text style={{ color: theme.textPrimary, fontSize: 14, fontWeight: '600' }} numberOfLines={1}>
                                {kindLabel(e.kind, delta)}
                                {cp ? <Text style={{ color: theme.textSecondary, fontWeight: '500' }}>{` @${cp}`}</Text> : null}
                              </Text>
                              <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                                {[fmtTime(entryDate(e)), e.note && !cp ? e.note : null, balanceAfter != null ? `баланс ${api.formatKoin(balanceAfter)}` : null]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </Text>
                            </View>
                            <Text style={{ color: delta > 0 ? theme.success : theme.textPrimary, fontSize: 14, fontWeight: '700' }}>
                              {delta > 0 ? `+${api.formatKoin(delta)}` : api.formatKoin(delta)}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  ))}
                  {historyQ.hasNextPage ? (
                    <View style={{ padding: 12 }}>
                      <Btn
                        title="Показать ещё"
                        size="m"
                        variant="ghost"
                        loading={historyQ.isFetchingNextPage}
                        onPress={loadMoreHistory}
                        accessibilityLabel="Загрузить ещё операции истории"
                      />
                    </View>
                  ) : null}
                </GlassCard>
              )}
            </SettingsSection>
          </View>

          {/* ---------------------------------------------------------- сделки -- */}
          <View onLayout={onSectionLayout('escrows')}>
            <SettingsSection title="Сделки" delay={80}>
              {escrowsQ.isPending && !escrowsData ? (
                <GlassCard>
                  <View style={{ padding: 12 }}>
                    <SkeletonRows rows={3} />
                  </View>
                </GlassCard>
              ) : escrowsQ.isError && !escrowsData ? (
                <GlassCard>
                  <View style={{ padding: 18, alignItems: 'center', gap: 10 }}>
                    <Ionicons name="cloud-offline-outline" size={24} color={theme.textDisabled} />
                    <Text style={{ color: theme.textSecondary, fontSize: 13.5 }}>{readErrorText(escrowsQ.error, 'Не удалось загрузить сделки.')}</Text>
                    <Btn title="Повторить" size="m" onPress={() => void escrowsQ.refetch()} />
                  </View>
                </GlassCard>
              ) : (
                <>
                  <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '700', marginBottom: 8, marginTop: 2 }}>Покупки</Text>
                  {asBuyer.length ? (
                    asBuyer.map((e) => renderEscrowCard(e, 'buyer'))
                  ) : (
                    <GlassCard style={{ marginBottom: 12 }}>
                      <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center', padding: 16 }}>Покупок пока нет.</Text>
                    </GlassCard>
                  )}
                  <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '700', marginBottom: 8, marginTop: 6 }}>Продажи</Text>
                  {asSeller.length ? (
                    asSeller.map((e) => renderEscrowCard(e, 'seller'))
                  ) : (
                    <GlassCard style={{ marginBottom: 12 }}>
                      <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center', padding: 16 }}>Продаж пока нет.</Text>
                    </GlassCard>
                  )}
                </>
              )}
            </SettingsSection>
          </View>

          {/* ------------------------------------------------------------ рынок -- */}
          <View onLayout={onSectionLayout('market')}>
            <SettingsSection title="Рынок" delay={100}>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18, marginBottom: 10, paddingHorizontal: 2 }}>
                Модули, выставленные на продажу. Оплата уходит в эскроу: продавец получит деньги после подтверждения передачи модуля.
              </Text>
              {marketQ.isPending && !marketQ.data ? (
                <GlassCard>
                  <View style={{ padding: 12 }}>
                    <SkeletonRows rows={3} />
                  </View>
                </GlassCard>
              ) : marketQ.isError && !marketQ.data ? (
                <GlassCard>
                  <View style={{ padding: 18, alignItems: 'center', gap: 10 }}>
                    <Ionicons name="cloud-offline-outline" size={24} color={theme.textDisabled} />
                    <Text style={{ color: theme.textSecondary, fontSize: 13.5 }}>{readErrorText(marketQ.error, 'Не удалось загрузить рынок.')}</Text>
                    <Btn title="Повторить" size="m" onPress={() => void marketQ.refetch()} />
                  </View>
                </GlassCard>
              ) : !market.length ? (
                <GlassCard>
                  <View style={{ padding: 22, alignItems: 'center', gap: 8 }}>
                    <Ionicons name="storefront-outline" size={26} color={theme.textDisabled} />
                    <Text style={{ color: theme.textSecondary, fontSize: 13.5 }}>Сейчас ничего не продаётся.</Text>
                  </View>
                </GlassCard>
              ) : (
                market.map((m) => {
                  const seller = marketSellerOf(m);
                  const price = marketPriceOf(m);
                  const dist = typeof m.distanceKm === 'number' && Number.isFinite(m.distanceKm)
                    ? ` · ≈ ${String(m.distanceKm).replace('.', ',')} км`
                    : '';
                  return (
                    <GlassCard key={m.moduleMac} style={{ marginBottom: 12 }}>
                      <View style={{ padding: 12, gap: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                          <View style={{ width: 40, height: 40, borderRadius: 13, backgroundColor: theme.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
                            <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '800' }}>
                              {marketTitleOf(m).trim().charAt(0).toUpperCase() || '?'}
                            </Text>
                          </View>
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '700' }} numberOfLines={1}>
                              {marketTitleOf(m)}
                            </Text>
                            <Text style={{ color: theme.textSecondary, fontSize: 12.5 }} numberOfLines={1}>
                              {[seller ? `@${seller}` : null, m.mod6 ? `…${m.mod6}` : macShortOf(m.moduleMac), dist.trim() || null]
                                .filter(Boolean)
                                .join(' · ')}
                            </Text>
                          </View>
                          <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '800' }}>{api.formatKoin(price)}</Text>
                        </View>
                        <Btn
                          title="Купить"
                          size="m"
                          onPress={() => {
                            if (blockMoneyOffline()) return;
                            setModalError('');
                            setModal({ kind: 'buy', item: m });
                          }}
                          accessibilityLabel={`Купить ${marketTitleOf(m)} за ${api.formatKoin(price)}`}
                        />
                      </View>
                    </GlassCard>
                  );
                })
              )}
            </SettingsSection>
          </View>

          {/* ----------------------------------------------------- мои модули -- */}
          <View onLayout={onSectionLayout('modules')}>
            <SettingsSection title="Мои модули" delay={120}>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18, marginBottom: 10, paddingHorizontal: 2 }}>
                Укажите цену в KOIN, чтобы выставить модуль на продажу. «Снять» — убрать с рынка.
              </Text>
              {modulesQ.isPending && !modulesQ.data ? (
                <GlassCard>
                  <View style={{ padding: 12 }}>
                    <SkeletonRows rows={3} />
                  </View>
                </GlassCard>
              ) : modulesQ.isError && !modulesQ.data ? (
                <GlassCard>
                  <View style={{ padding: 18, alignItems: 'center', gap: 10 }}>
                    <Ionicons name="cloud-offline-outline" size={24} color={theme.textDisabled} />
                    <Text style={{ color: theme.textSecondary, fontSize: 13.5 }}>{readErrorText(modulesQ.error, 'Не удалось загрузить модули.')}</Text>
                    <Btn title="Повторить" size="m" onPress={() => void modulesQ.refetch()} />
                  </View>
                </GlassCard>
              ) : !myModules.length ? (
                <GlassCard>
                  <View style={{ padding: 22, alignItems: 'center', gap: 8 }}>
                    <Ionicons name="hardware-chip-outline" size={26} color={theme.textDisabled} />
                    <Text style={{ color: theme.textSecondary, fontSize: 13.5, textAlign: 'center' }}>
                      Модулей не найдено. Подключите модуль в разделе «Модули».
                    </Text>
                  </View>
                </GlassCard>
              ) : (
                myModules.map((row) => (
                  <MyModuleSaleCard
                    key={`${moduleMacOf(row)}-${row.salePriceMilli ?? 0}`}
                    row={row}
                    moneyOffline={meshMode || webOffline}
                    onUnsaleRequest={(mac, name) => {
                      if (blockMoneyOffline()) return;
                      setModalError('');
                      setModal({ kind: 'unsale', mac, name });
                    }}
                  />
                ))
              )}
            </SettingsSection>
          </View>

          {/* ---------------------------------------------------------- эскроу -- */}
          <SettingsSection title="Как работает эскроу" delay={140}>
            <GlassCard>
              <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 19, padding: 12 }}>
                При покупке модуля KOIN замораживаются в эскроу: продавец получит их после подтверждения передачи
                модуля, а ещё через 48 часов после передачи деньги уйдут продавцу автоматически, если покупатель
                не откроет спор. Если что-то пойшло не так — покупатель открывает спор, и сделка встаёт на паузу
                до решения.
              </Text>
            </GlassCard>
            <PressableScale
              onPress={() => void openBotChat()}
              disabled={botBusy}
              accessibilityRole="button"
              accessibilityLabel="Открыть чат с ботом-кошельком @koin_bot"
              style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 48, marginTop: 6 }}
            >
              <Ionicons name="chatbubble-ellipses-outline" size={17} color={theme.accent} />
              <Text style={{ color: theme.accent, fontSize: 13.5, fontWeight: '700' }}>Чат с ботом-кошельком @koin_bot</Text>
            </PressableScale>
          </SettingsSection>
        </View>
      </ScrollView>
      <RefreshLottieOverlay visible={refreshing} top={6} />
      </View>

      {/* ----------------------------------------------------------- модалки -- */}
      <ProfileModal
        visible={modal?.kind === 'send'}
        title="Подтвердите перевод"
        subtitle="Проверьте данные перед отправкой"
        onClose={closeModal}
      >
        <ModalRow label="Получатель" value={`@${sendUser.trim().replace(/^@/, '').toLowerCase()}`} />
        <ModalRow label="Сумма" value={sendMilli != null ? api.formatKoin(sendMilli) : '—'} accent />
        <ModalRow label="Комиссия" value="0 KOIN" />
        <ModalRow
          label="Новый баланс"
          value={balanceMilli != null && sendMilli != null ? api.formatKoin(balanceMilli - sendMilli) : '—'}
        />
        {modalError ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.danger, fontSize: 13, marginTop: 8 }}>
            {modalError}
          </Text>
        ) : null}
        <ModalButtons
          onCancel={closeModal}
          onConfirm={() => void doTransfer()}
          confirmLabel="Отправить"
          loading={busyKind === 'transfer'}
          disabled={busyKind != null}
        />
      </ProfileModal>

      <ProfileModal
        visible={modal?.kind === 'buy'}
        title="Купить модуль?"
        subtitle="Оплата уйдёт в эскроу"
        onClose={closeModal}
      >
        {modal?.kind === 'buy' ? (
          <>
            <ModalRow label="Модуль" value={marketTitleOf(modal.item)} />
            {marketSellerOf(modal.item) ? <ModalRow label="Продавец" value={`@${marketSellerOf(modal.item)}`} /> : null}
            <ModalRow label="Цена" value={api.formatKoin(marketPriceOf(modal.item))} accent />
            {balanceMilli != null ? (
              <ModalRow label="Останется на балансе" value={api.formatKoin(balanceMilli - marketPriceOf(modal.item))} />
            ) : null}
            <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18, marginTop: 8 }}>
              Деньги уйдут в эскроу: продавец получит их после подтверждения передачи модуля, а ещё через 48 часов
              после передачи — автоматически, если вы не откроете спор.
            </Text>
            {balanceMilli != null && marketPriceOf(modal.item) > balanceMilli ? (
              <Text accessibilityLiveRegion="polite" style={{ color: theme.danger, fontSize: 13, marginTop: 8 }}>
                Недостаточно KOIN: не хватает {api.formatKoin(marketPriceOf(modal.item) - balanceMilli)}.
              </Text>
            ) : null}
          </>
        ) : null}
        {modalError ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.danger, fontSize: 13, marginTop: 8 }}>
            {modalError}
          </Text>
        ) : null}
        <ModalButtons
          onCancel={closeModal}
          onConfirm={() => {
            if (modal?.kind === 'buy') void doBuy(modal.item);
          }}
          confirmLabel={modal?.kind === 'buy' ? `Купить за ${api.formatKoin(marketPriceOf(modal.item))}` : 'Купить'}
          loading={busyKind === 'buy'}
          disabled={
            busyKind != null ||
            (modal?.kind === 'buy' && balanceMilli != null && marketPriceOf(modal.item) > balanceMilli)
          }
        />
      </ProfileModal>

      <ProfileModal
        visible={modal?.kind === 'buyDone'}
        title="Сделка создана"
        onClose={closeModal}
      >
        <View style={{ alignItems: 'center', gap: 10, paddingVertical: 4 }}>
          <MotiView
            from={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.8 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
            style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: theme.successSoft, alignItems: 'center', justifyContent: 'center' }}
          >
            <Ionicons name="checkmark" size={30} color={theme.success} />
          </MotiView>
          {modal?.kind === 'buyDone' ? (
            <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 19, textAlign: 'center' }}>
              {api.formatKoin(modal.priceMilli)} за «{modal.name}» в эскроу. Продавец получит деньги после
              подтверждения передачи модуля — напишите ему в чат сделки.
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 10, width: '100%', marginTop: 6 }}>
            {modal?.kind === 'buyDone' && (modal.chatId || modal.seller) ? (
              <View style={{ flex: 1 }}>
                <Btn
                  title="Открыть чат"
                  size="m"
                  onPress={() => {
                    const m = modal;
                    setModal(null);
                    if (m?.kind === 'buyDone') void openDealChat(m.chatId, m.seller);
                  }}
                  accessibilityLabel="Открыть чат сделки с продавцом"
                />
              </View>
            ) : null}
            <View style={{ flex: 1 }}>
              <Btn title="Хорошо" size="m" variant={modal?.kind === 'buyDone' && (modal.chatId || modal.seller) ? 'ghost' : 'primary'} onPress={closeModal} />
            </View>
          </View>
        </View>
      </ProfileModal>

      <ProfileModal
        visible={modal?.kind === 'handover'}
        title="Подтвердить передачу?"
        subtitle="Модуль сразу перейдёт покупателю"
        onClose={closeModal}
      >
        <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 19 }}>
          Вы подтверждаете, что передали модуль покупателю: право собственности перейдёт ему сейчас, а KOIN из
          эскроу придут вам автоматически через 48 часов, если покупатель не откроет спор.
        </Text>
        {modalError ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.danger, fontSize: 13, marginTop: 8 }}>
            {modalError}
          </Text>
        ) : null}
        <ModalButtons
          onCancel={closeModal}
          onConfirm={() => {
            if (modal?.kind === 'handover') void doHandover(modal.escrow);
          }}
          confirmLabel="Подтвердить передачу"
          loading={busyKind === 'handover'}
          disabled={busyKind != null}
        />
      </ProfileModal>

      <ProfileModal
        visible={modal?.kind === 'appeal'}
        title="Открыть спор"
        subtitle="Сделка встанет на паузу до решения"
        onClose={closeModal}
      >
        <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 18 }}>
          Опишите, что произошло. Деньги пока не уйдут продавцу.
        </Text>
        <TextInput
          value={appealReason}
          onChangeText={(v) => {
            setAppealReason(v);
            if (modalError) setModalError('');
          }}
          placeholder="Причина спора"
          placeholderTextColor={theme.textDisabled}
          multiline
          maxLength={500}
          accessibilityLabel="Причина спора"
          style={[inputStyle, { minHeight: 84, textAlignVertical: 'top', paddingTop: 12, marginTop: 10 }]}
        />
        {modalError ? (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.danger, fontSize: 13, marginTop: 8 }}>
            {modalError}
          </Text>
        ) : null}
        <ModalButtons
          onCancel={closeModal}
          onConfirm={() => {
            if (modal?.kind === 'appeal') void doAppeal(modal.escrow);
          }}
          confirmLabel="Открыть спор"
          danger
          loading={busyKind === 'appeal'}
          disabled={busyKind != null}
        />
      </ProfileModal>

      <ConfirmModal
        visible={modal?.kind === 'unsale'}
        title="Снять с продажи?"
        message={modal?.kind === 'unsale' ? `«${modal.name}» исчезнет с рынка и карты.` : ''}
        confirmLabel="Снять"
        loading={busyKind === 'unsale'}
        onClose={closeModal}
        onConfirm={() => {
          if (modal?.kind === 'unsale') void doUnsale(modal.mac);
        }}
      />
    </View>
  );

  /* --- карточка сделки (sections Покупки/Продажи выше) --- */
  function renderEscrowCard(e: KoinEscrow, role: 'buyer' | 'seller') {
    const status = String(e.status ?? '');
    const cp = role === 'buyer'
      ? (e.sellerUsername ?? e.counterpartyUsername ?? '')
      : (e.buyerUsername ?? e.counterpartyUsername ?? '');
    const canConfirm = role === 'seller' && status === 'held';
    const canAppeal = role === 'buyer' && (status === 'held' || status === 'handed_over');
    const countdown = status === 'handed_over' ? releaseCountdown(e.releaseAt, nowTick) : null;
    const chatId = e.chatId ?? e.dealChatId ?? null;
    const amount = Math.round(e.amountMilli ?? e.priceMilli ?? 0);
    return (
      <GlassCard key={e.id} style={{ marginBottom: 12 }}>
        <View style={{ padding: 12, gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' }} numberOfLines={1}>
                  {escrowTitleOf(e)}
                </Text>
                <StatusChip status={status} />
              </View>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, marginTop: 3 }} numberOfLines={1}>
                {[macShortOf(e.moduleMac ?? e.mac), cp ? `@${cp}` : null, fmtTime(e.createdAt) ? `${dayLabel(e.createdAt)}, ${fmtTime(e.createdAt)}` : null]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              {countdown ? (
                <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '600', marginTop: 3 }}>
                  Релиз через {countdown}
                </Text>
              ) : null}
              {status === 'appealed' && e.appealReason ? (
                <Text style={{ color: theme.textSecondary, fontSize: 12.5, marginTop: 3 }} numberOfLines={2}>
                  Причина спора: {e.appealReason}
                </Text>
              ) : null}
            </View>
            <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '800' }}>{api.formatKoin(amount)}</Text>
          </View>
          {canConfirm || canAppeal || chatId ? (
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              {canConfirm ? (
                <Btn
                  title="Подтвердить передачу"
                  size="m"
                  onPress={() => {
                    if (blockMoneyOffline()) return;
                    setModalError('');
                    setModal({ kind: 'handover', escrow: e });
                  }}
                  accessibilityLabel="Подтвердить передачу модуля покупателю"
                />
              ) : null}
              {canAppeal ? (
                <Btn
                  title="Открыть спор"
                  size="m"
                  variant="danger"
                  onPress={() => {
                    if (blockMoneyOffline()) return;
                    setAppealReason('');
                    setModalError('');
                    setModal({ kind: 'appeal', escrow: e });
                  }}
                  accessibilityLabel="Открыть спор по сделке"
                />
              ) : null}
              {chatId ? (
                <Btn
                  title="Чат сделки"
                  size="m"
                  variant="ghost"
                  onPress={() => void openChatById(chatId)}
                  accessibilityLabel="Открыть чат сделки"
                />
              ) : null}
            </View>
          ) : null}
        </View>
      </GlassCard>
    );
  }
}

/** Карточка своего модуля: имя/mod6, текущая цена продажи, ввод цены и действия. */
function MyModuleSaleCard({
  row,
  moneyOffline,
  onUnsaleRequest,
}: {
  row: ModuleRow;
  moneyOffline: boolean;
  onUnsaleRequest: (mac: string, name: string) => void;
}) {
  const theme = useTheme();
  const qc = useQueryClient();
  const pushToast = useStore((s) => s.pushToast);
  const mac = moduleMacOf(row);
  const mod6 = moduleMod6Of(row);
  const salePriceMilli = row.salePriceMilli ?? null;
  const onSale = salePriceMilli != null && salePriceMilli > 0;
  const [priceText, setPriceText] = React.useState(onSale ? plainMilli(salePriceMilli!) : '');
  const [msg, setMsg] = React.useState('');
  const [msgError, setMsgError] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  async function applyPrice() {
    if (busy) return;
    if (moneyOffline) {
      pushToast({ kind: 'error', message: 'Изменение цены требует интернет-соединения' });
      return;
    }
    const milli = api.parseKoinToMilli(priceText);
    if (milli == null || milli <= 0) {
      setMsgError(true);
      setMsg('Укажите цену в KOIN больше нуля, например 12,5.');
      return;
    }
    setBusy(true);
    setMsg('');
    try {
      await api.api.koinSetModuleSale(mac, milli);
      setMsgError(false);
      setMsg('Модуль выставлен на продажу');
      pushToast({ kind: 'success', message: 'Модуль выставлен на продажу' });
      void qc.invalidateQueries({ queryKey: [MODULES_KEY] });
      void qc.invalidateQueries({ queryKey: ['koin', 'market'] });
    } catch (e) {
      setMsgError(true);
      setMsg(api.koinErrorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <GlassCard style={{ marginBottom: 12 }}>
      <View style={{ padding: 12, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <View style={{ width: 40, height: 40, borderRadius: 13, backgroundColor: theme.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="hardware-chip-outline" size={19} color={theme.accent} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '700' }} numberOfLines={1}>
                {moduleTitleOf(row)}
              </Text>
              {onSale ? (
                <View style={{ backgroundColor: theme.warningSoft, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 }}>
                  <Text style={{ color: theme.warning, fontSize: 11, fontWeight: '700' }}>на продаже · {api.formatKoin(salePriceMilli!)}</Text>
                </View>
              ) : null}
            </View>
            <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>
              {mod6 ? `…${mod6}` : mac}
            </Text>
          </View>
        </View>
        <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>Цена продажи, KOIN</Text>
        <TextInput
          value={priceText}
          onChangeText={(v) => {
            setPriceText(v);
            if (msg) setMsg('');
          }}
          placeholder="Например 12,5"
          placeholderTextColor={theme.textDisabled}
          keyboardType="decimal-pad"
          accessibilityLabel={`Цена продажи модуля ${moduleTitleOf(row)} в KOIN`}
          style={{
            backgroundColor: theme.surfaceElevated,
            borderColor: theme.line,
            color: theme.textPrimary,
            borderWidth: 1,
            borderRadius: 12,
            paddingHorizontal: 12,
            minHeight: 48,
            fontSize: 15,
          }}
        />
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Btn
            title={onSale ? 'Обновить цену' : 'Выставить на продажу'}
            size="m"
            loading={busy}
            disabled={busy}
            onPress={() => void applyPrice()}
            accessibilityLabel={onSale ? 'Обновить цену продажи' : 'Выставить модуль на продажу'}
          />
          {onSale ? (
            <Btn
              title="Снять с продажи"
              size="m"
              variant="danger"
              disabled={busy}
              onPress={() => onUnsaleRequest(mac, moduleTitleOf(row))}
              accessibilityLabel="Снять модуль с продажи"
            />
          ) : null}
        </View>
        {msg ? (
          <Text accessibilityLiveRegion="polite" style={{ color: msgError ? theme.danger : theme.textSecondary, fontSize: 12.5 }}>
            {msg}
          </Text>
        ) : null}
      </View>
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  pageHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingTop: 10,
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  backBtn: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
  quickPrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 16,
    flexGrow: 1,
    flexBasis: '22%',
  },
  quick: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1,
    flexGrow: 1,
    flexBasis: '22%',
  },
});
