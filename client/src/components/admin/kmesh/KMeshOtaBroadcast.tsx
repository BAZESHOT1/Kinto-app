/**
 * Админ → OTA: сетевой анонс kMesh-раскатки (релиз, чипы, кластеры, транспорт),
 * готовые дельта-патчи, активные раскатки и прямой OTA на весь флот модулей
 * через очередь module_ota_jobs.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../data/api';
import { humanError } from '../../../data/queries';
import { useStore } from '../../../state/useStore';
import { useTheme } from '../../../theme/useTheme';
import { Btn } from '../../Btn';
import { GlassCard, SettingsSection } from '../../settings/SettingsUI';
import { SettingsInput, StatusBadge, formatDateTime, formatRelative } from '../../settings/SettingsWidgets';

function kb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  return bytes < 1024 ? `${bytes} Б` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} КБ` : `${(bytes / 1024 / 1024).toFixed(2)} МБ`;
}

export function KMeshOtaBroadcast() {
  const theme = useTheme();
  const qc = useQueryClient();
  const toast = (kind: 'success' | 'error', message: string) => useStore.getState().pushToast({ kind, message });
  const releases = useQuery({ queryKey: ['admin-fw-ota-releases'], queryFn: () => api.adminFirmwareOtaReleases(), refetchInterval: 15_000 });
  const builds = useQuery({ queryKey: ['admin-kmesh-ota-builds'], queryFn: () => api.adminKmeshOtaBuilds() });
  const [targetBuild, setTargetBuild] = useState('');
  const [chips, setChips] = useState<string[]>([]);
  const [gateways, setGateways] = useState('');
  const [moduleId, setModuleId] = useState('');
  const [ifcMask, setIfcMask] = useState(1);
  const [buildId, setBuildId] = useState('');
  const [confirm, setConfirm] = useState<null | 'announce' | 'pushAll'>(null);
  const [busy, setBusy] = useState(false);

  const data = releases.data;
  const latest = useMemo(
    () => (data?.releases ?? []).reduce((max, r) => Math.max(max, r.buildNumber), 0),
    [data],
  );
  const knownChips = useMemo(
    () => [...new Set((data?.releases ?? []).map((r) => r.chip))].sort(),
    [data],
  );

  useEffect(() => {
    if (!targetBuild && latest) setTargetBuild(String(latest));
  }, [latest, targetBuild]);

  const toggleChip = (chip: string) =>
    setChips((prev) => (prev.includes(chip) ? prev.filter((c) => c !== chip) : [...prev, chip]));

  const runAnnounce = async () => {
    setBusy(true);
    try {
      const gatewayList = gateways
        .split(',')
        .map((g) => Number(g.trim()))
        .filter((g) => Number.isInteger(g) && g > 1);
      const r = await api.adminFirmwareOtaAnnounce({
        targetBuild: Number(targetBuild) || undefined,
        chips: chips.length ? chips : undefined,
        gateways: gatewayList.length ? gatewayList : undefined,
        moduleId: moduleId.trim() || undefined,
        ifcMask,
        reason: 'admin OTA broadcast',
      });
      toast('success', `Анонс OTA #${r.targetBuild} запущен`);
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ['admin-fw-ota-releases'] });
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
    }
  };

  const runPushAll = async () => {
    setBusy(true);
    try {
      const r = await api.adminKmeshOtaPush({ all: true, buildId: buildId || undefined, reason: 'admin OTA all modules' });
      toast('success', `OTA поставлена: ${r.queued} из ${r.requested}`);
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ['admin-kmesh-ota-builds'] });
    } catch (e) {
      toast('error', humanError(e));
    } finally {
      setBusy(false);
    }
  };

  const stop = async (id: string) => {
    try {
      await api.adminFirmwareOtaStop(id);
      toast('success', 'Раскатка остановлена');
      void qc.invalidateQueries({ queryKey: ['admin-fw-ota-releases'] });
    } catch (e) {
      toast('error', humanError(e));
    }
  };

  return (
    <View>
      <SettingsSection
        title="Сетевой анонс OTA"
        right={<Text style={{ color: theme.textDisabled, fontSize: 11.5 }}>подпись {data?.signingAvailable ? 'доступна' : 'нет ключа'}</Text>}
      >
        <GlassCard>
          <View style={{ padding: 12, gap: 9 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 18 }}>
              Раскатка раздаётся шлюзам кластеров: шлюз обновляется сам и передаёт образ/патч узлам. Пустой список
              чипов/шлюзов = все.
            </Text>
            <SettingsInput
              value={targetBuild}
              onChangeText={setTargetBuild}
              placeholder={`Целевая сборка (последняя ${latest || '—'})`}
              accessibilityLabel="Целевая сборка OTA"
              keyboardType="number-pad"
            />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {knownChips.map((chip) => {
                const on = chips.includes(chip);
                return (
                  <Pressable
                    key={chip}
                    onPress={() => toggleChip(chip)}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    style={({ pressed }) => ({
                      paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                      borderColor: on ? theme.accent : theme.line,
                      backgroundColor: on ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
                    })}
                  >
                    <Text style={{ color: on ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '600' }}>{chip}</Text>
                  </Pressable>
                );
              })}
            </View>
            <SettingsInput
              value={gateways}
              onChangeText={setGateways}
              placeholder="Шлюзы через запятую: 123, 456 (пусто = все)"
              accessibilityLabel="Шлюзы для раскатки"
              keyboardType="numbers-and-punctuation"
            />
            <SettingsInput
              value={moduleId}
              onChangeText={setModuleId}
              placeholder="ID модуля (сузит до его шлюза, необязательно)"
              accessibilityLabel="ID модуля для точечной OTA"
              autoCapitalize="none"
            />
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {[
                { mask: 1, label: 'ESP-NOW' },
                { mask: 2, label: 'LoRa' },
                { mask: 3, label: 'ESP-NOW + LoRa' },
              ].map((t) => {
                const on = ifcMask === t.mask;
                return (
                  <Pressable
                    key={t.mask}
                    onPress={() => setIfcMask(t.mask)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    style={({ pressed }) => ({
                      flex: 1, alignItems: 'center', paddingVertical: 8, borderRadius: 10, borderWidth: 1,
                      borderColor: on ? theme.accent : theme.line,
                      backgroundColor: on ? theme.accentSoft : pressed ? theme.surfacePressed : 'transparent',
                    })}
                  >
                    <Text style={{ color: on ? theme.accent : theme.textSecondary, fontSize: 11.5, fontWeight: '700' }}>{t.label}</Text>
                  </Pressable>
                );
              })}
            </View>

            {confirm === 'announce' ? (
              <View style={{ gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.warning, backgroundColor: theme.warningSoft }}>
                <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700' }}>Запустить анонс?</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                  Цель #{targetBuild || latest}. Активные раскатки будут остановлены. Чипы: {chips.join(', ') || 'все'}.
                  Шлюзы: {gateways.trim() || 'все'}. Транспорт: {ifcMask === 1 ? 'ESP-NOW' : ifcMask === 2 ? 'LoRa' : 'ESP-NOW + LoRa'}.
                </Text>
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                  <Btn title="Отмена" size="s" variant="ghost" onPress={() => setConfirm(null)} />
                  <Btn title="Запустить" size="s" variant="primary" loading={busy} onPress={() => void runAnnounce()} />
                </View>
              </View>
            ) : (
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                <Btn title="Анонсировать OTA" size="s" variant="primary" onPress={() => setConfirm('announce')} />
              </View>
            )}
          </View>
        </GlassCard>
      </SettingsSection>

      <SettingsSection title="Активные раскатки">
        {(data?.rollouts ?? []).length === 0 ? (
          <GlassCard><View style={{ padding: 14 }}><Text style={{ color: theme.textSecondary, fontSize: 13 }}>Раскаток ещё не было.</Text></View></GlassCard>
        ) : (
          (data?.rollouts ?? []).map((r) => (
            <GlassCard key={r.id} style={{ marginBottom: 8 }}>
              <View style={{ padding: 12, gap: 6 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons name="cloud-download-outline" size={16} color={r.status === 'active' ? theme.success : theme.textSecondary} />
                  <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
                    Раскатка #{r.targetBuild}
                  </Text>
                  <StatusBadge text={r.status} tone={r.status === 'active' ? 'success' : 'neutral'} />
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  <StatusBadge text={`шлюзы ${r.gateways ? r.gateways.join(', ') : 'все'}`} tone="neutral" />
                  <StatusBadge text={`чипы ${r.chips?.join(', ') || 'все'}`} tone="neutral" />
                  <StatusBadge text={`транспорт ${r.ifcMask}`} tone="neutral" />
                  <StatusBadge text={formatDateTime(r.createdAt)} tone="neutral" />
                </View>
                {r.status === 'active' ? (
                  <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                    <Btn title="Остановить" size="s" variant="danger" onPress={() => void stop(r.id)} />
                  </View>
                ) : null}
              </View>
            </GlassCard>
          ))
        )}
      </SettingsSection>

      <SettingsSection title="Дельта-патчи">
        {(data?.patches ?? []).length === 0 ? (
          <GlassCard><View style={{ padding: 14 }}><Text style={{ color: theme.textSecondary, fontSize: 13 }}>Патчей пока нет: они строятся по мере запросов шлюзов.</Text></View></GlassCard>
        ) : (
          <GlassCard>
            <View style={{ padding: 12, gap: 5 }}>
              {(data?.patches ?? []).slice(0, 30).map((p) => (
                <View key={`${p.chip}-${p.variant}-${p.baseBuild}-${p.targetBuild}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <StatusBadge text={p.chip} tone="accent" />
                  <Text style={{ flex: 1, color: theme.textPrimary, fontSize: 12 }} numberOfLines={1}>
                    {p.baseBuild} → {p.targetBuild}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>{kb(p.patchSize)}</Text>
                  <Text style={{ color: theme.textDisabled, fontSize: 10.5 }}>{formatRelative(p.createdAt)}</Text>
                </View>
              ))}
            </View>
          </GlassCard>
        )}
      </SettingsSection>

      <SettingsSection title="Прямой OTA на модули (весь флот)">
        <GlassCard>
          <View style={{ padding: 12, gap: 8 }}>
            <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 18 }}>
              Ставит app-образ из очереди module_ota_jobs всем незаблокированным модулям (до 1000). Модуль заберёт
              образ при следующем check-in; владельцы получат уведомление.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Btn title="Последняя сборка" size="s" variant={buildId ? 'ghost' : 'primary'} onPress={() => setBuildId('')} />
              {(builds.data?.builds ?? []).slice(0, 10).map((b) => (
                <Btn
                  key={b.id}
                  title={`${b.version || b.id.slice(0, 6)} · ${Math.round(b.appSizeBytes / 1024)} КБ`}
                  size="s"
                  variant={buildId === b.id ? 'primary' : 'ghost'}
                  onPress={() => setBuildId(b.id)}
                />
              ))}
            </View>
            {confirm === 'pushAll' ? (
              <View style={{ gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.warning, backgroundColor: theme.warningSoft }}>
                <Text style={{ color: theme.textPrimary, fontSize: 12.5, fontWeight: '700' }}>Разослать OTA всем?</Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                  Это поставит задание каждому незаблокированному модулю. Владельцы получат push-уведомление.
                </Text>
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                  <Btn title="Отмена" size="s" variant="ghost" onPress={() => setConfirm(null)} />
                  <Btn title="Разослать" size="s" variant="danger" loading={busy} onPress={() => void runPushAll()} />
                </View>
              </View>
            ) : (
              <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                <Btn title="Разослать всем" size="s" variant="danger" onPress={() => setConfirm('pushAll')} />
              </View>
            )}
          </View>
        </GlassCard>
      </SettingsSection>
    </View>
  );
}
