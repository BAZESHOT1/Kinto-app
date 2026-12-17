/**
 * Карточка одного модуля kMesh: телеметрия и админ-действия (OTA, повторный
 * ключ, drain/restore, блокировка, уведомление владельцу). Все действия
 * подтверждаются inline и пишутся в audit_log на Hub.
 */
import React, { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../../data/api';
import type { AdminFleetModule } from '../../../data/api';
import { humanError } from '../../../data/queries';
import { useStore } from '../../../state/useStore';
import { useTheme } from '../../../theme/useTheme';
import { Btn } from '../../Btn';
import { GlassCard } from '../../settings/SettingsUI';
import {
  ProgressBar,
  SettingsInput,
  SettingsModal,
  StatusBadge,
  formatDateTime,
  formatRelative,
} from '../../settings/SettingsWidgets';

type ConfirmKind = 'ota' | 'rekey' | 'drain' | 'restore' | 'block' | 'unblock';

export function KMeshModuleSheet({
  module: mod,
  onClose,
  onChanged,
}: {
  module: AdminFleetModule | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const theme = useTheme();
  const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast({ kind, message });
  const builds = useQuery({
    queryKey: ['admin-kmesh-ota-builds'],
    queryFn: () => api.adminKmeshOtaBuilds(),
    enabled: mod !== null,
  });
  const [buildId, setBuildId] = useState('');
  const [notifyTitle, setNotifyTitle] = useState('Сообщение администратора');
  const [notifyText, setNotifyText] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setBuildId('');
    setNotifyTitle('Сообщение администратора');
    setNotifyText('');
    setReason('');
    setConfirm(null);
  }, [mod?.moduleId]);

  if (!mod) return null;

  const id = mod.moduleId;
  const run = async () => {
    if (!id || !confirm) return;
    setBusy(true);
    try {
      if (confirm === 'ota') {
        const r = await api.adminKmeshOtaPush({ moduleIds: [id], buildId: buildId || undefined, reason: reason.trim() });
        toast('success', `OTA поставлена: ${r.version || r.buildId}`);
      } else if (confirm === 'rekey') {
        const r = await api.adminKmeshModuleRekey(id);
        toast('success', `Ключ перевыпущен, шлюзы: ${r.gatewayIds.join(', ') || r.nodeId}`);
      } else if (confirm === 'drain') {
        await api.adminKmeshModuleDrain(id, reason.trim());
        toast('success', 'Модуль выведен из работы');
      } else if (confirm === 'restore') {
        await api.adminKmeshModuleRestore(id);
        toast('success', 'Модуль возвращён в работу');
      } else if (confirm === 'block') {
        await api.adminModuleBlock(id, reason.trim() || 'admin panel');
        toast('success', 'Модуль заблокирован');
      } else if (confirm === 'unblock') {
        await api.adminModuleUnblock(id, reason.trim() || undefined);
        toast('success', 'Модуль разблокирован');
      }
      setConfirm(null);
      onChanged();
      onClose();
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
    }
  };

  const sendNotify = async () => {
    if (!id || !notifyTitle.trim() || !notifyText.trim()) return;
    setBusy(true);
    try {
      await api.adminKmeshModuleNotify(id, notifyTitle.trim(), notifyText.trim());
      toast('success', 'Сообщение отправлено в чат «Поддержка» владельца');
      setNotifyText('');
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmText: Record<ConfirmKind, string> = {
    ota: `Поставить OTA${buildId ? ' выбранной сборки' : ' последней app-сборки'} модулю ${mod.mod6}?`,
    rekey: `Перевыпустить личный ключ модуля ${mod.mod6}? Старый ключ перестанет действовать после доставки нового через шлюз.`,
    drain: `Вывести модуль ${mod.mod6} из работы? Он перестанет принимать конверты до восстановления.`,
    restore: `Вернуть модуль ${mod.mod6} в работу? Аппаратный бан это не снимает.`,
    block: `Заблокировать модуль ${mod.mod6} по hardware_id? Обойти перепрошивкой нельзя.`,
    unblock: `Снять блокировку с модуля ${mod.mod6}?`,
  };

  return (
    <SettingsModal
      visible
      title={`${mod.mod6} · ${mod.customName || mod.moduleMac}`}
      subtitle={`Владелец @${mod.ownerUsername} · ${mod.ownerStatus}`}
      onClose={onClose}
      maxWidth={560}
    >
      <ScrollView style={{ maxHeight: 560 }} contentContainerStyle={{ paddingBottom: 10 }} showsVerticalScrollIndicator={false}>
        <GlassCard>
          <View style={{ padding: 12, gap: 8 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <StatusBadge
                text={mod.blocked ? 'заблокирован' : mod.online ? 'онлайн' : 'офлайн'}
                tone={mod.blocked ? 'danger' : mod.online ? 'success' : 'neutral'}
              />
              <StatusBadge text={`чип ${mod.chip}`} tone={mod.chip === 'unknown' ? 'neutral' : 'accent'} />
              <StatusBadge text={`роль ${mod.role || '—'}`} tone="neutral" />
              {mod.gatewayId ? <StatusBadge text={`шлюз ${mod.gatewayId}`} tone="success" /> : null}
              {mod.publicId ? <StatusBadge text={`id ${mod.publicId}`} tone="neutral" /> : null}
            </View>
            <Text style={{ color: theme.textPrimary, fontSize: 13, fontWeight: '600' }}>MAC {mod.moduleMac}</Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
              Прошивка {mod.firmwareVersion || '—'} · build {mod.firmwareBuild ?? '—'} · OTA state {mod.otaState}
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
              Связь {formatRelative(mod.lastSeenAt)} · {formatDateTime(mod.lastSeenAt)}
              {mod.hopsToGw !== null ? ` · прыжков ${mod.hopsToGw}` : ''}
              {mod.rssi !== null ? ` · RSSI ${mod.rssi}` : ''}
            </Text>
            {mod.blockReason ? (
              <Text style={{ color: theme.danger, fontSize: 12 }}>Причина блокировки: {mod.blockReason}</Text>
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>Заряд</Text>
              <Text style={{ color: theme.textPrimary, fontSize: 11.5, fontWeight: '700' }}>{mod.batteryPct === null ? '—' : `${mod.batteryPct}%`}</Text>
            </View>
            <ProgressBar
              pct={mod.batteryPct ?? 0}
              tone={(mod.batteryPct ?? 100) <= 20 ? 'danger' : (mod.batteryPct ?? 100) <= 50 ? 'warning' : 'success'}
            />
          </View>
        </GlassCard>

        {!id ? (
          <GlassCard>
            <View style={{ padding: 12 }}>
              <Text style={{ color: theme.warning, fontSize: 12.5, lineHeight: 18 }}>
                Для этого MAC нет записи в реестре modules: действия Hub недоступны. Модуль мог быть отвязан или ещё не
                регистрировался.
              </Text>
            </View>
          </GlassCard>
        ) : confirm ? (
          <GlassCard>
            <View style={{ padding: 12, gap: 8 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Подтвердить действие?</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>{confirmText[confirm]}</Text>
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                <Btn title="Отмена" size="s" variant="ghost" onPress={() => setConfirm(null)} />
                <Btn
                  title="Подтвердить"
                  size="s"
                  variant={confirm === 'rekey' || confirm === 'drain' || confirm === 'block' ? 'danger' : 'primary'}
                  loading={busy}
                  onPress={() => void run()}
                />
              </View>
            </View>
          </GlassCard>
        ) : (
          <GlassCard>
            <View style={{ padding: 12, gap: 8 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>Действия</Text>
              <SettingsInput
                value={reason}
                onChangeText={setReason}
                placeholder="Причина для drain/блокировки/OTA (в журнал)"
                accessibilityLabel="Причина действия"
                maxLength={300}
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Btn title="OTA" size="s" variant="primary" onPress={() => setConfirm('ota')} />
                <Btn title="Перевыпустить ключ" size="s" variant="ghost" onPress={() => setConfirm('rekey')} />
                {mod.blocked ? (
                  <Btn title="Восстановить" size="s" variant="ghost" onPress={() => setConfirm('restore')} />
                ) : (
                  <Btn title="Drain" size="s" variant="danger" onPress={() => setConfirm('drain')} />
                )}
                <Btn
                  title={mod.blocked ? 'Разблокировать' : 'Заблокировать'}
                  size="s"
                  variant={mod.blocked ? 'ghost' : 'danger'}
                  onPress={() => setConfirm(mod.blocked ? 'unblock' : 'block')}
                />
              </View>
            </View>
          </GlassCard>
        )}

        {id ? (
          <GlassCard>
            <View style={{ padding: 12, gap: 8 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>OTA-образ</Text>
              <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>
                Пусто — последняя готовая app-сборка. Список: {builds.data?.builds.length ?? 0}.
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                <Btn
                  title="Последняя"
                  size="s"
                  variant={buildId ? 'ghost' : 'primary'}
                  onPress={() => setBuildId('')}
                />
                {(builds.data?.builds ?? []).slice(0, 12).map((b) => (
                  <Btn
                    key={b.id}
                    title={`${b.version || b.id.slice(0, 6)} · ${Math.round(b.appSizeBytes / 1024)} КБ`}
                    size="s"
                    variant={buildId === b.id ? 'primary' : 'ghost'}
                    onPress={() => setBuildId(b.id)}
                  />
                ))}
              </ScrollView>
            </View>
          </GlassCard>
        ) : null}

        {id ? (
          <GlassCard>
            <View style={{ padding: 12, gap: 8 }}>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
                Сообщение владельцу · чат «Поддержка»
              </Text>
              <SettingsInput value={notifyTitle} onChangeText={setNotifyTitle} placeholder="Заголовок" accessibilityLabel="Заголовок уведомления" maxLength={80} />
              <SettingsInput value={notifyText} onChangeText={setNotifyText} placeholder="Текст уведомления" accessibilityLabel="Текст уведомления" maxLength={500} multiline />
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                <Btn title="Отправить" size="s" variant="primary" loading={busy} disabled={!notifyTitle.trim() || !notifyText.trim()} onPress={() => void sendNotify()} />
              </View>
            </View>
          </GlassCard>
        ) : null}
      </ScrollView>
    </SettingsModal>
  );
}
