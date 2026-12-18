/**
 * Безопасность: смена пароля, активные устройства/сессии и удаление аккаунта.
 * Все операции идут через реальные API; выход из аккаунта — на главной настройке.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../../../src/theme/useTheme';
import {
  GlassCard,
  SettingsPage,
  SettingsRow,
  SettingsSection,
  SettingsToggle,
} from '../../../src/components/settings/SettingsUI';
import { PinPad } from '../../../src/components/AppLockOverlay';
import {
  AUTO_LOCK_OPTIONS,
  MAX_PIN_ATTEMPTS,
  disableAppLock,
  getBiometricAvailability,
  getPinLockoutRemainingSec,
  registerFailedPinAttempt,
  resetPinAttempts,
  saveAppLockConfig,
  setAppLockAutoLockSec,
  setAppLockBiometric,
  setAppLockPin,
  useAppLockConfig,
  verifyAppLockPin,
} from '../../../src/security/appLock';
import { SettingsInput, SettingsModal } from '../../../src/components/settings/SettingsWidgets';
import { SettingsRowsSkeleton } from '../../../src/components/skeletons/PageSkeletons';
import { ConfirmModal } from '../../../src/components/profile/ConfirmModal';
import { Btn } from '../../../src/components/Btn';
import { useChangePassword, humanError } from '../../../src/data/queries';
import { getSession } from '../../../src/data/api';
import * as api from '../../../src/data/api';
import { logout } from '../../../src/data/auth';
import { useStore } from '../../../src/state/useStore';

type AppLockFlow = 'setNew' | 'setConfirm' | 'verifyDisable' | 'verifyChange' | 'changeNew' | null;

/**
 * «Блокировка приложения»: PIN (4–6 цифр, с подтверждением), биометрия и задержка автоблокировки.
 * Включение без заданного PIN сразу открывает ввод нового; выключение и смена — только после
 * проверки текущего PIN. Неверные текущие PIN в этих диалогах идут в общий счётчик попыток
 * с 30-секундной блокировкой ввода после пяти неудач (как на экране разблокировки).
 */
function AppLockSection() {
  const theme = useTheme();
  const pushToast = useStore((s) => s.pushToast);
  const config = useAppLockConfig();
  const [bioAvailable, setBioAvailable] = React.useState(false);
  const [flow, setFlow] = React.useState<AppLockFlow>(null);
  const [confirmFor, setConfirmFor] = React.useState<'enable' | 'change'>('enable');
  const [entry, setEntry] = React.useState('');
  const [pendingPin, setPendingPin] = React.useState<string | null>(null);
  const [flowError, setFlowError] = React.useState('');
  const [shakeKey, setShakeKey] = React.useState(0);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    void getBiometricAvailability().then((r) => {
      if (alive) setBioAvailable(r.available);
    });
    return () => {
      alive = false;
    };
  }, []);

  function closeFlowInternal() {
    setFlow(null);
    setEntry('');
    setPendingPin(null);
    setFlowError('');
  }

  function openFlow(next: Exclude<AppLockFlow, null>) {
    const remain = getPinLockoutRemainingSec();
    if (remain > 0) {
      pushToast({ kind: 'error', message: `Ввод PIN временно заблокирован: попробуйте через ${remain} с.` });
      return;
    }
    setEntry('');
    setPendingPin(null);
    setFlowError('');
    setFlow(next);
  }

  function onToggleEnabled(v: boolean) {
    if (v) {
      if (config.pinHash) {
        saveAppLockConfig({ enabled: true });
        pushToast({ kind: 'success', message: 'Блокировка приложения включена' });
      } else {
        setConfirmFor('enable');
        openFlow('setNew');
      }
    } else {
      openFlow('verifyDisable');
    }
  }

  function failCurrentPin() {
    const res = registerFailedPinAttempt();
    setShakeKey((k) => k + 1);
    setEntry('');
    setFlowError(
      res.lockout
        ? `Неверный PIN. Ввод заблокирован на ${res.remainingSec} с.`
        : `Неверный PIN. Осталось попыток: ${Math.max(0, MAX_PIN_ATTEMPTS - res.fails)}.`,
    );
  }

  async function completeEntry(pin: string) {
    if (busy || !flow) return;
    if (flow === 'setNew' || flow === 'changeNew') {
      setPendingPin(pin);
      setEntry('');
      setFlowError('');
      setFlow('setConfirm');
      return;
    }
    setBusy(true);
    try {
      if (flow === 'setConfirm') {
        if (pendingPin && pin === pendingPin) {
          await setAppLockPin(pin);
          resetPinAttempts();
          pushToast({
            kind: 'success',
            message: confirmFor === 'change' ? 'PIN-код изменён' : 'Блокировка приложения включена',
          });
          closeFlowInternal();
        } else {
          setShakeKey((k) => k + 1);
          setEntry('');
          setPendingPin(null);
          setFlowError('Не совпадает с первым вводом. Введите PIN заново.');
          setFlow(confirmFor === 'change' ? 'changeNew' : 'setNew');
        }
      } else if (flow === 'verifyDisable') {
        const ok = await disableAppLock(pin);
        if (ok) {
          pushToast({ kind: 'success', message: 'Блокировка приложения отключена' });
          closeFlowInternal();
        } else {
          failCurrentPin();
        }
      } else if (flow === 'verifyChange') {
        const ok = await verifyAppLockPin(pin);
        if (ok) {
          resetPinAttempts();
          setEntry('');
          setFlowError('');
          setFlow('changeNew');
        } else {
          failCurrentPin();
        }
      }
    } catch {
      setFlowError('Не удалось сохранить PIN. Попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  }

  const isNewPinStep = flow === 'setNew' || flow === 'changeNew';
  const confirmLen = flow === 'setConfirm' ? (pendingPin?.length ?? config.pinLen) : undefined;
  const verifyLen =
    flow === 'verifyDisable' || flow === 'verifyChange' ? config.pinLen : undefined;
  const fixedLen = confirmLen ?? verifyLen;
  const canSubmitFixed = fixedLen !== undefined && entry.length === fixedLen;
  const modalTitle =
    flow === 'setConfirm'
      ? 'Повторите PIN-код'
      : flow === 'verifyDisable'
        ? 'Отключить блокировку?'
        : flow === 'verifyChange'
          ? 'Смена PIN-кода'
          : flow === 'changeNew'
            ? 'Новый PIN-код'
            : 'Задайте PIN-код';
  const modalSubtitle =
    flow === 'setConfirm'
      ? 'Введите тот же PIN ещё раз.'
      : flow === 'verifyDisable'
        ? 'Введите текущий PIN-код, чтобы отключить блокировку приложения.'
        : flow === 'verifyChange'
          ? 'Введите текущий PIN-код.'
          : flow === 'changeNew'
            ? 'Придумайте новый PIN из 4–6 цифр.'
            : '4–6 цифр. Он понадобится при открытии Kinto и после сворачивания приложения.';

  return (
    <SettingsSection title="Блокировка приложения" delay={20}>
      <GlassCard>
        <SettingsToggle
          icon="lock-closed-outline"
          title="Блокировка приложения"
          subtitle={config.enabled ? `PIN из ${config.pinLen} цифр` : 'Защитить приложение PIN-кодом'}
          value={config.enabled}
          onValueChange={onToggleEnabled}
        />
        {config.enabled ? (
          <>
            <SettingsRow
              icon="keypad-outline"
              title="Сменить PIN-код"
              subtitle="Сначала текущий, затем новый"
              onPress={() => {
                setConfirmFor('change');
                openFlow('verifyChange');
              }}
            />
            {bioAvailable ? (
              <SettingsToggle
                icon="finger-print"
                title="Биометрия"
                subtitle="Разблокировка отпечатком или лицом"
                value={config.biometric}
                onValueChange={(v) => {
                  setAppLockBiometric(v);
                  pushToast({ kind: 'success', message: v ? 'Биометрия включена' : 'Биометрия отключена' });
                }}
              />
            ) : null}
            <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 10, gap: 2 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600', marginBottom: 4 }}>
                Автоблокировка после сворачивания
              </Text>
              {AUTO_LOCK_OPTIONS.map((o) => {
                const selected = config.autoLockSec === o.sec;
                return (
                  <Pressable
                    key={o.sec}
                    onPress={() => setAppLockAutoLockSec(o.sec)}
                    accessibilityRole="button"
                    accessibilityLabel={o.label}
                    accessibilityState={{ selected }}
                    style={({ pressed }) => [styles.autoLockRow, { opacity: pressed ? 0.7 : 1 }]}
                  >
                    <Text style={{ color: selected ? theme.accent : theme.textPrimary, fontSize: 13.5, fontWeight: selected ? '700' : '500' }}>
                      {o.label}
                    </Text>
                    {selected ? <Ionicons name="checkmark" size={17} color={theme.accent} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </>
        ) : null}
      </GlassCard>
      <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 8, paddingHorizontal: 4, lineHeight: 17 }}>
        Блокировка защищает только от случайного доступа к уже открытому приложению. PIN хранится на этом устройстве в
        виде хэша, данные устройства блокировка не шифрует: если устройство скомпрометировано, защиты от него нет.
      </Text>

      <SettingsModal
        visible={flow !== null}
        title={modalTitle}
        subtitle={modalSubtitle}
        onClose={() => {
          if (!busy) closeFlowInternal();
        }}
        maxWidth={420}
      >
        <View style={{ alignItems: 'center', paddingVertical: 4 }}>
          <PinPad
            value={entry}
            onChange={setEntry}
            dotCount={fixedLen}
            maxLength={6}
            disabled={busy}
            shakeKey={shakeKey}
            onComplete={(pin) => void completeEntry(pin)}
          />
        </View>
        {flowError ? (
          <Text style={{ color: theme.danger, fontSize: 12.5, marginBottom: 4, textAlign: 'center' }}>{flowError}</Text>
        ) : null}
        <View style={styles.modalButtons}>
          <View style={{ flex: 1 }}>
            <Btn title="Отмена" variant="ghost" disabled={busy} onPress={closeFlowInternal} />
          </View>
          <View style={{ flex: 1 }}>
            {isNewPinStep ? (
              <Btn
                title="Далее"
                size="s"
                disabled={entry.length < 4 || busy}
                onPress={() => void completeEntry(entry)}
              />
            ) : (
              <Btn
                title={flow === 'verifyDisable' ? 'Отключить' : 'Готово'}
                variant={flow === 'verifyDisable' ? 'danger' : undefined}
                size="s"
                loading={busy}
                disabled={!canSubmitFixed}
                onPress={() => void completeEntry(entry)}
              />
            )}
          </View>
        </View>
      </SettingsModal>
    </SettingsSection>
  );
}

/** Маска IP: 185.231.244.7 → 185.231.•.•, IPv6 → первые две группы. */
function maskIp(raw: string): string {
  const ip = (raw || '').trim();
  if (!ip) return 'IP неизвестен';
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) return `${v4[1]}.${v4[2]}.•.•`;
  if (ip.includes(':')) {
    const parts = ip.split(':').filter(Boolean);
    return parts.length >= 2 ? `${parts[0]}:${parts[1]}:••••` : '••••';
  }
  return '••••';
}

/** Иконка и подпись по платформе устройства (значение из devices.platform). */
function platformMeta(platform: string): { icon: keyof typeof Ionicons.glyphMap; label: string } {
  const p = (platform || '').toLowerCase();
  if (p.includes('ios') || p.includes('iphone') || p.includes('ipad')) {
    return { icon: 'phone-portrait-outline', label: 'iOS' };
  }
  if (p.includes('android')) return { icon: 'phone-portrait-outline', label: 'Android' };
  if (p.includes('windows')) return { icon: 'desktop-outline', label: 'Windows' };
  if (p.includes('mac')) return { icon: 'laptop-outline', label: 'macOS' };
  if (p.includes('linux')) return { icon: 'terminal-outline', label: 'Linux' };
  return { icon: 'globe-outline', label: 'Веб' };
}

/** Дата и время в локальном поясе: 12.05.2026, 14:03. */
function formatWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Короткая подпись устройства из User-Agent (когда devices.name уже нет). */
function browserLabel(ua: string): string {
  const s = (ua || '').toLowerCase();
  const os = s.includes('iphone')
    ? 'iPhone'
    : s.includes('ipad')
      ? 'iPad'
      : s.includes('android')
        ? 'Android'
        : s.includes('windows')
          ? 'Windows'
          : s.includes('mac os') || s.includes('macintosh')
            ? 'macOS'
            : s.includes('linux')
              ? 'Linux'
              : '';
  const browser = s.includes('edg/')
    ? 'Edge'
    : s.includes('chrome') || s.includes('crios')
      ? 'Chrome'
      : s.includes('firefox') || s.includes('fxios')
        ? 'Firefox'
        : s.includes('safari')
          ? 'Safari'
          : '';
  return [os, browser].filter(Boolean).join(' · ');
}

/**
 * «Устройства и сеансы»: список активных сеансов аккаунта (устройство с живым
 * refresh-токеном), отзыв одного или всех остальных. Текущее устройство
 * подсвечено; после отзыва текущего локальная сессия сразу завершается.
 */
function SessionsSection() {
  const theme = useTheme();
  const qc = useQueryClient();
  const router = useRouter();
  const pushToast = useStore((s) => s.pushToast);
  const storeDeviceId = useStore((s) => s.session?.deviceId ?? '');
  const myDeviceId = getSession()?.deviceId ?? storeDeviceId;

  const sessions = useQuery({ queryKey: ['me-sessions'], queryFn: () => api.api.listSessions() });
  const [target, setTarget] = React.useState<api.AccountSession | null>(null);
  const [allOpen, setAllOpen] = React.useState(false);

  const revoke = useMutation({
    mutationFn: (id: string) => api.api.revokeSession(id),
    onSuccess: (_res, id) => {
      const wasCurrent = id === myDeviceId;
      setTarget(null);
      pushToast({ kind: 'success', message: wasCurrent ? 'Вы вышли на этом устройстве' : 'Сеанс завершён' });
      void qc.invalidateQueries({ queryKey: ['me-sessions'] });
      void qc.invalidateQueries({ queryKey: ['devices'] });
      void qc.invalidateQueries({ queryKey: ['me-login-history'] });
      // Событие с сервера тоже разлогинит, но при обрыве WS это единственный
      // надёжный способ не оставить пользователя в отозванной сессии.
      if (wasCurrent) void logout().finally(() => router.replace('/login' as never));
    },
    onError: (e) => {
      setTarget(null);
      pushToast({ kind: 'error', message: humanError(e) });
    },
  });

  const revokeAll = useMutation({
    mutationFn: () => api.api.revokeOtherSessions(true),
    onSuccess: (res) => {
      setAllOpen(false);
      pushToast({
        kind: 'success',
        message: res.revoked > 0 ? `Завершено сеансов: ${res.revoked}` : 'Других активных сеансов нет',
      });
      void qc.invalidateQueries({ queryKey: ['me-sessions'] });
      void qc.invalidateQueries({ queryKey: ['me-login-history'] });
    },
    onError: (e) => {
      setAllOpen(false);
      pushToast({ kind: 'error', message: humanError(e) });
    },
  });

  const rows = sessions.data?.sessions ?? [];
  const otherCount = rows.filter((s) => !s.current).length;

  return (
    <>
      <SettingsSection
        title="Устройства и сеансы"
        right={<Text style={{ color: theme.textDisabled, fontSize: 12 }}>{rows.length}</Text>}
      >
        <GlassCard>
          <View style={{ padding: 8, gap: 8 }}>
            {sessions.isLoading ? (
              <SettingsRowsSkeleton rows={4} />
            ) : sessions.isError ? (
              <Text style={{ color: theme.danger, fontSize: 13 }}>{humanError(sessions.error)}</Text>
            ) : rows.length === 0 ? (
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Нет активных сеансов.</Text>
            ) : (
              rows.map((s) => {
                const meta = platformMeta(s.platform);
                return (
                  <View
                    key={s.id}
                    style={[
                      styles.device,
                      {
                        borderColor: s.current ? theme.accent : theme.line,
                        backgroundColor: theme.surfacePressed,
                      },
                    ]}
                  >
                    <View style={[styles.deviceIcon, { backgroundColor: theme.accentSoft }]}>
                      <Ionicons name={meta.icon} size={17} color={theme.accent} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text
                          style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '600', flexShrink: 1 }}
                          numberOfLines={1}
                        >
                          {s.deviceName || 'Устройство'}
                        </Text>
                        {s.current ? (
                          <View style={[styles.badge, { backgroundColor: theme.accentSoft }]}>
                            <Text style={{ color: theme.accent, fontSize: 9.5, fontWeight: '700' }}>
                              ЭТО УСТРОЙСТВО
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }} numberOfLines={1}>
                        {meta.label} · {maskIp(s.ip)} · активность {formatWhen(s.lastUsedAt)}
                      </Text>
                    </View>
                    <Btn
                      title={s.current ? 'Выйти' : 'Завершить'}
                      variant={s.current ? 'danger' : 'ghost'}
                      size="s"
                      onPress={() => setTarget(s)}
                      accessibilityLabel={`Завершить сеанс ${s.deviceName || 'устройства'}`}
                    />
                  </View>
                );
              })
            )}
            {otherCount > 0 ? (
              <View style={{ marginTop: 2 }}>
                <Btn
                  title="Выйти на всех остальных устройствах"
                  variant="danger"
                  size="s"
                  onPress={() => setAllOpen(true)}
                />
              </View>
            ) : null}
          </View>
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 8, paddingHorizontal: 4, lineHeight: 17 }}>
          Завершение сеанса отзывает токены устройства: на нём потребуется повторный вход. Текущий сеанс остаётся, если
          вы выходите «на всех остальных».
        </Text>
      </SettingsSection>

      <ConfirmModal
        visible={target !== null}
        title={target?.current ? 'Выйти на этом устройстве?' : 'Завершить сеанс?'}
        message={
          target?.current
            ? 'Текущее устройство будет отозвано, и приложение попросит войти заново.'
            : `Устройство «${target?.deviceName ?? 'Устройство'}» будет отозвано, и на нём потребуется повторный вход.`
        }
        confirmLabel={target?.current ? 'Выйти' : 'Завершить'}
        loading={revoke.isPending}
        onClose={() => {
          if (!revoke.isPending) setTarget(null);
        }}
        onConfirm={() => {
          if (target) revoke.mutate(target.id);
        }}
      />

      <ConfirmModal
        visible={allOpen}
        title="Выйти на всех остальных устройствах?"
        message="Все сеансы, кроме текущего, будут завершены. На этих устройствах потребуется повторный вход."
        confirmLabel="Выйти везде"
        loading={revokeAll.isPending}
        onClose={() => {
          if (!revokeAll.isPending) setAllOpen(false);
        }}
        onConfirm={() => revokeAll.mutate()}
      />
    </>
  );
}

/** «Журнал входов»: сворачиваемый список последних успешных входов и продлений сеанса. */
function LoginJournalSection() {
  const theme = useTheme();
  const [open, setOpen] = React.useState(false);
  const history = useQuery({
    queryKey: ['me-login-history', 20],
    queryFn: () => api.api.loginHistory(20),
    enabled: open,
  });
  const events = history.data?.events ?? [];

  return (
    <SettingsSection
      title="Журнал входов"
      right={
        <Pressable
          onPress={() => setOpen((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel={open ? 'Скрыть журнал входов' : 'Показать журнал входов'}
          hitSlop={8}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
              {open ? 'Скрыть' : 'Показать'}
            </Text>
            <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={14} color={theme.accent} />
          </View>
        </Pressable>
      }
    >
      {open ? (
        <GlassCard>
          <View style={{ padding: 8, gap: 2 }}>
            {history.isLoading ? (
              <SettingsRowsSkeleton rows={4} />
            ) : history.isError ? (
              <Text style={{ color: theme.danger, fontSize: 13 }}>{humanError(history.error)}</Text>
            ) : events.length === 0 ? (
              <Text style={{ color: theme.textSecondary, fontSize: 13 }}>Пока нет записей.</Text>
            ) : (
              events.map((e) => (
                <View key={e.id} style={[styles.journalRow, { borderColor: theme.line }]}>
                  <Ionicons
                    name={e.method === 'token' ? 'refresh-outline' : 'key-outline'}
                    size={15}
                    color={e.method === 'token' ? theme.textSecondary : theme.accent}
                  />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }} numberOfLines={1}>
                      {e.method === 'token' ? 'Продление сеанса' : 'Вход по паролю'}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1 }} numberOfLines={1}>
                      {formatWhen(e.at)} · {e.deviceName || browserLabel(e.userAgent) || 'Устройство'} ·{' '}
                      {maskIp(e.ip)}
                    </Text>
                  </View>
                </View>
              ))
            )}
          </View>
        </GlassCard>
      ) : null}
      <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 8, paddingHorizontal: 4, lineHeight: 17 }}>
        Хранятся последние 50 успешных входов. Неудачные попытки не записываются.
      </Text>
    </SettingsSection>
  );
}

export default function SecurityScreen() {
  const theme = useTheme();
  const router = useRouter();
  const pushToast = useStore((s) => s.pushToast);

  const changePassword = useChangePassword();

  const [oldPass, setOldPass] = React.useState('');
  const [newPass, setNewPass] = React.useState('');
  const [confirmPass, setConfirmPass] = React.useState('');
  const [passError, setPassError] = React.useState('');
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deletePass, setDeletePass] = React.useState('');
  const [deleteError, setDeleteError] = React.useState('');
  const [deleting, setDeleting] = React.useState(false);

  const mismatch = confirmPass.length > 0 && confirmPass !== newPass;
  const tooShort = newPass.length > 0 && newPass.length < 8;
  const canSubmit = Boolean(oldPass) && newPass.length >= 8 && newPass === confirmPass;

  const inputStyle = {
    backgroundColor: theme.dark ? 'rgba(10,14,20,0.45)' : 'rgba(255,255,255,0.85)',
    borderColor: theme.line,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: theme.textPrimary,
    fontSize: 14.5,
  } as const;

  async function submitPassword() {
    setPassError('');
    if (newPass.length < 8) {
      setPassError('Новый пароль должен содержать минимум 8 символов.');
      return;
    }
    if (newPass !== confirmPass) {
      setPassError('Пароли не совпадают.');
      return;
    }
    try {
      await changePassword.mutateAsync({ oldPassword: oldPass, newPassword: newPass });
      pushToast({ kind: 'success', message: 'Пароль обновлён' });
      setOldPass('');
      setNewPass('');
      setConfirmPass('');
    } catch (e: unknown) {
      setPassError(humanError(e));
    }
  }

  /** Удаление аккаунта: пароль подтверждает владельца, затем сессия завершается. */
  async function confirmDeleteAccount() {
    if (!deletePass) {
      setDeleteError('Введите пароль для подтверждения.');
      return;
    }
    setDeleteError('');
    setDeleting(true);
    try {
      // api.deleteAccount появится в контракте параллельного агента — приводим тип локально.
      await (api.api as any).deleteAccount(deletePass);
      await logout();
      router.replace('/login' as never);
    } catch (e: unknown) {
      setDeleteError(humanError(e));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <SettingsPage title="Безопасность" subtitle="Пароль, устройства и сеансы, журнал входов, удаление аккаунта">
      {/* ------------------------------------------------------- пароль --- */}
      <SettingsSection title="Смена пароля" delay={0}>
        <GlassCard>
          <View style={{ padding: 8, gap: 8 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Старый пароль</Text>
            <TextInput
              value={oldPass}
              onChangeText={setOldPass}
              secureTextEntry
              autoCapitalize="none"
              accessibilityLabel="Старый пароль"
              placeholder="Текущий пароль"
              placeholderTextColor={theme.textDisabled}
              style={inputStyle}
            />
            <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 4 }}>Новый пароль</Text>
            <TextInput
              value={newPass}
              onChangeText={setNewPass}
              secureTextEntry
              autoCapitalize="none"
              accessibilityLabel="Новый пароль"
              placeholder="Минимум 8 символов"
              placeholderTextColor={theme.textDisabled}
              style={inputStyle}
            />
            <Text style={{ color: theme.textSecondary, fontSize: 12, marginTop: 4 }}>Подтверждение</Text>
            <TextInput
              value={confirmPass}
              onChangeText={setConfirmPass}
              secureTextEntry
              autoCapitalize="none"
              accessibilityLabel="Подтверждение нового пароля"
              placeholder="Повторите новый пароль"
              placeholderTextColor={theme.textDisabled}
              style={inputStyle}
            />
            {tooShort ? (
              <Text style={{ color: theme.warning, fontSize: 12 }}>Минимум 8 символов.</Text>
            ) : null}
            {mismatch ? <Text style={{ color: theme.danger, fontSize: 12 }}>Пароли не совпадают.</Text> : null}
            {passError ? <Text style={{ color: theme.danger, fontSize: 12.5 }}>{passError}</Text> : null}
            <View style={{ marginTop: 6 }}>
              <Btn
                title="Сменить пароль"
                size="s"
                disabled={!canSubmit}
                loading={changePassword.isPending}
                onPress={() => void submitPassword()}
              />
            </View>
            <Text style={{ color: theme.textDisabled, fontSize: 11 }}>
              Пароль используется для локального шифрования резерва ключей и не хранится на сервере в открытом виде.
            </Text>
          </View>
        </GlassCard>
      </SettingsSection>

      {/* ------------------------------------------------ блокировка приложения -- */}
      <AppLockSection />

      {/* ------------------------------------------- устройства и сеансы -- */}
      <SessionsSection />

      {/* ---------------------------------------------------- журнал входов -- */}
      <LoginJournalSection />

      {/* ---------------------------------------------------- опасная зона -- */}
      <SettingsSection title="Опасная зона" delay={80}>
        <GlassCard>
          <SettingsRow
            icon="trash-outline"
            title="Удалить аккаунт"
            subtitle="Безвозвратно удалить аккаунт и все данные"
            danger
            onPress={() => {
              setDeleteError('');
              setDeletePass('');
              setDeleteOpen(true);
            }}
          />
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 8, paddingHorizontal: 4, lineHeight: 17 }}>
          Удаление аккаунта необратимо: профиль, чаты и резерв ключей будут удалены. Локальные ключи шифрования на этом
          устройстве останутся, но восстановить аккаунт не получится.
        </Text>
      </SettingsSection>

      <SettingsModal
        visible={deleteOpen}
        title="Удалить аккаунт навсегда?"
        subtitle="Действие необратимо. Введите пароль, чтобы подтвердить удаление аккаунта и всех связанных данных."
        onClose={() => {
          if (!deleting) setDeleteOpen(false);
        }}
        maxWidth={420}
      >
        <SettingsInput
          label="Пароль"
          value={deletePass}
          onChangeText={setDeletePass}
          secureTextEntry
          autoCapitalize="none"
          placeholder="Текущий пароль"
          accessibilityLabel="Пароль для удаления аккаунта"
          editable={!deleting}
        />
        {deleteError ? (
          <Text style={{ color: theme.danger, fontSize: 12.5, marginBottom: 4 }}>{deleteError}</Text>
        ) : null}
        <View style={styles.modalButtons}>
          <View style={{ flex: 1 }}>
            <Btn
              title="Отмена"
              variant="ghost"
              disabled={deleting}
              onPress={() => setDeleteOpen(false)}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Btn
              title="Удалить навсегда"
              variant="danger"
              loading={deleting}
              disabled={!deletePass}
              onPress={() => void confirmDeleteAccount()}
            />
          </View>
        </View>
      </SettingsModal>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  device: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  deviceIcon: { width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  badge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  journalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 6,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalButtons: { flexDirection: 'row', gap: 10, marginTop: 6 },
  autoLockRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 7, paddingHorizontal: 2 },
});
