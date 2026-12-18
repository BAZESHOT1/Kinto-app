/**
 * Звук звонка — всё в одном листе на экране звонка: что реально применяется сейчас,
 * прослушивание себя, громкость и выбор микрофона (где платформа это умеет),
 * шумо- и эхоподавление, автоусиление, обработка голоса и вывод звука.
 * Изменения применяются сразу и запоминаются на устройстве.
 *
 * Честность подписей: на телефоне в интернет-звонке работает системный WebRTC APM,
 * а режимы шумодава и автокомпрессия имеют смысл только на веб/ПК и в kMesh-звонках.
 * В kMesh-звонке часть настроек WebRTC (устройство, усиление, эхо) не применяется.
 */
import React from 'react';
import { Modal, Platform, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/useTheme';
import { describeAudioChain, effectiveNoiseSuppression, useAudioPrefs } from './audioPrefs';
import { NEURAL_MODE_AVAILABLE, NEURAL_MODE_HINT, neuralStatusText, useNeuralDenoise } from './neuralDenoise';
import { useNoiseControl, type NoiseMode } from './noiseControl';
import { useCallQuality } from './callQuality';
import { getAudioRoute, listAudioRoutes, setAudioRoute, supportsAudioRouteSwitch, type AudioRoute } from './audioSession';
import { startMicTest, type MicTestHandle } from './micTest';
import { VolumeSlider } from './ParticipantSheet';

/** Режимы шумоподавления: «Нейросеть» доступна не на каждой платформе (см. neuralDenoise.*). */
const NOISE_MODES: Array<{ id: NoiseMode; label: string }> = [
  { id: 'auto', label: 'Авто' },
  { id: 'noise', label: 'Шум' },
  { id: 'voice', label: 'Голос' },
  { id: 'neural', label: 'Нейросеть' },
  { id: 'off', label: 'Выкл' },
];

function Row({
  icon,
  title,
  hint,
  value,
  onChange,
  disabled,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  hint: string;
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 9, opacity: disabled ? 0.45 : 1 }}>
      <Ionicons name={icon} size={20} color={theme.accent} />
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '700' }}>{title}</Text>
        <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 1, lineHeight: 16 }}>{hint}</Text>
      </View>
      <Switch disabled={disabled} value={value} onValueChange={onChange} trackColor={{ true: theme.accent, false: theme.line }} />
    </View>
  );
}

function Chip({ label, selected, disabled, onPress }: { label: string; selected: boolean; disabled?: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected, disabled: Boolean(disabled) }}
      style={{
        paddingHorizontal: 13,
        paddingVertical: 8,
        borderRadius: 13,
        borderWidth: 1,
        borderColor: selected ? theme.accent : theme.line,
        backgroundColor: selected ? theme.accentSoft : 'transparent',
        opacity: disabled && !selected ? 0.45 : 1,
      }}
    >
      <Text style={{ color: selected ? theme.accent : theme.textPrimary, fontWeight: '700', fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

/** Список микрофонов (web/Windows). Названия устройств браузер показывает только после разрешения на микрофон. */
function useMicDevices() {
  const [devices, setDevices] = React.useState<{ id: string; label: string }[]>([]);
  const supported = Platform.OS === 'web' && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.enumerateDevices);
  const refresh = React.useCallback(async () => {
    if (!supported) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices(list.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications').map((d, i) => ({ id: d.deviceId, label: d.label || `Микрофон ${i + 1}` })));
    } catch {
      /* нет доступа */
    }
  }, [supported]);
  React.useEffect(() => {
    void refresh();
    if (!supported) return undefined;
    navigator.mediaDevices.addEventListener?.('devicechange', refresh);
    return () => navigator.mediaDevices.removeEventListener?.('devicechange', refresh);
  }, [refresh, supported]);
  return { devices, supported };
}

export function CallAudioSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  const prefs = useAudioPrefs();
  const neural = useNeuralDenoise();
  const { devices, supported } = useMicDevices();
  const noiseSource = useNoiseControl((s) => s.source);
  const qualityMesh = useCallQuality((s) => s.quality.meshCall);
  const web = Platform.OS === 'web';
  // kMesh-путь: индикатор качества помечает mesh-звонок, а шумодав сообщает источник замеров.
  const mesh = qualityMesh || noiseSource === 'mesh';
  // Интернет-звонок на телефоне: шумодав и AGC системные, наши режимы там не различаются.
  const nativeInternet = !web && !mesh;
  const chain = describeAudioChain(prefs, web ? 'web' : 'native', mesh ? 'mesh' : 'internet');

  // ---- «Прослушать себя»: живой монитор на web, запись 3 с на телефоне ----
  const [testing, setTesting] = React.useState(false);
  const [level, setLevel] = React.useState(0);
  const [testNote, setTestNote] = React.useState<string | null>(null);
  const testRef = React.useRef<MicTestHandle | null>(null);
  const autoStopRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Поколение теста: поздний ответ startMicTest после закрытия листа не оставляет микрофон включённым. */
  const testGenRef = React.useRef(0);
  const testBusyRef = React.useRef(false);

  const stopTest = React.useCallback(async (note?: string) => {
    testGenRef.current += 1;
    if (autoStopRef.current) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    const handle = testRef.current;
    testRef.current = null;
    setTesting(false);
    setLevel(0);
    if (note) setTestNote(note);
    if (handle) await handle.stop().catch(() => undefined);
  }, []);

  const toggleTest = React.useCallback(async () => {
    if (testBusyRef.current) return;
    if (testRef.current) {
      await stopTest();
      return;
    }
    testBusyRef.current = true;
    const gen = ++testGenRef.current;
    setTestNote(null);
    setLevel(0);
    setTesting(true);
    try {
      const handle = await startMicTest({
        onLevel: (v) => {
          if (gen === testGenRef.current) setLevel(v);
        },
        onEnd: (reason) => {
          if (gen !== testGenRef.current) return;
          // Нативный тест завершился сам (3 с записи + воспроизведение): снимаем авто-стоп,
          // чтобы он позже не перебил итоговую подпись.
          if (autoStopRef.current) {
            clearTimeout(autoStopRef.current);
            autoStopRef.current = null;
          }
          testRef.current = null;
          setTesting(false);
          setLevel(0);
          if (reason) setTestNote(reason);
        },
      });
      // Пока шёл старт, лист могли закрыть: тогда сразу освобождаем микрофон.
      if (gen !== testGenRef.current) {
        await handle.stop().catch(() => undefined);
        return;
      }
      testRef.current = handle;
      // Авто-стоп: тест не должен держать микрофон дольше 15 секунд.
      autoStopRef.current = setTimeout(() => {
        void stopTest('Тест остановлен через 15 секунд: микрофон освобождён.');
      }, 15000);
    } catch (e) {
      if (gen === testGenRef.current) {
        setTesting(false);
        setTestNote(e instanceof Error ? e.message : 'Не удалось запустить тест микрофона.');
      }
    } finally {
      testBusyRef.current = false;
    }
  }, [stopTest]);

  React.useEffect(() => {
    if (!visible) void stopTest();
  }, [visible, stopTest]);
  React.useEffect(
    () => () => {
      void stopTest();
    },
    [stopTest],
  );

  // ---- Вывод звука: тот же маршрут, что у кнопки на экране звонка ----
  const [routes, setRoutes] = React.useState<AudioRoute[]>([]);
  const [routeId, setRouteId] = React.useState('');
  const [routeNote, setRouteNote] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!visible) return;
    setRouteId(getAudioRoute());
    setRouteNote(null);
    void listAudioRoutes()
      .then(setRoutes)
      .catch(() => setRoutes([]));
  }, [visible]);
  const pickRoute = async (id: string) => {
    const ok = await setAudioRoute(id);
    if (ok) {
      setRouteId(id);
      setRouteNote(null);
    } else {
      setRouteNote('Не удалось переключить вывод: браузер не умеет выбирать устройство.');
    }
  };

  const gainHint = web
    ? 'Множитель громкости вашего голоса для собеседников'
    : 'На телефоне усиление выполняет системное автоусиление: выше 125 % оно включается';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end', padding: 14 }} onPress={onClose}>
        <Pressable
          onPress={() => undefined}
          style={{ alignSelf: 'center', width: '100%', maxWidth: 460, maxHeight: '88%', borderRadius: 26, backgroundColor: theme.surfaceElevated, borderWidth: 1, borderColor: theme.line }}
        >
          <ScrollView contentContainerStyle={{ padding: 18, gap: 14 }} showsVerticalScrollIndicator={false}>
            <Text style={{ color: theme.textPrimary, fontSize: 19, fontWeight: '800' }}>Звук звонка</Text>

            {/* Что реально применяется: сводка по текущей платформе и пути звонка. */}
            <View style={{ borderRadius: 14, borderWidth: 1, borderColor: theme.line, backgroundColor: theme.surface, padding: 11, gap: 3 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '800' }}>Что применяется сейчас</Text>
              <Text style={{ color: theme.textPrimary, fontSize: 12.5, lineHeight: 17 }}>{chain}</Text>
              <Text style={{ color: theme.textDisabled, fontSize: 11 }}>{mesh ? 'Путь kMesh · PCM 16 кГц' : web ? 'Web/ПК · WebAudio' : 'Телефон · WebRTC APM'}</Text>
            </View>

            {web && !mesh ? (
              <View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '700' }}>Громкость вашего микрофона</Text>
                  <Text style={{ color: prefs.micGain > 1 ? theme.warning : theme.textPrimary, fontSize: 13, fontWeight: '800' }}>{Math.round(prefs.micGain * 100)}%</Text>
                </View>
                <VolumeSlider value={prefs.micGain} onChange={(v) => prefs.set({ micGain: v })} />
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ color: theme.textDisabled, fontSize: 11 }}>0%</Text>
                  <Text style={{ color: theme.textDisabled, fontSize: 11 }}>100%</Text>
                  <Text style={{ color: theme.textDisabled, fontSize: 11 }}>200%</Text>
                </View>
                <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 4 }}>{gainHint}</Text>
              </View>
            ) : (
              <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                {mesh
                  ? 'В kMesh-звонке уровень выравнивает цепочка приложения (AGC приложения ниже); ползунок громкости микрофона 0–200 % доступен на веб/ПК в интернет-звонке.'
                  : 'Усиление микрофона на телефоне выполняет система (WebRTC AGC); ползунок 0–200 % доступен на веб/ПК.'}
              </Text>
            )}

            <View>
              <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '700', marginBottom: 8 }}>Микрофон</Text>
              {web && !mesh ? (
                supported ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {[{ id: '', label: 'По умолчанию' }, ...devices].map((d) => {
                      const sel = prefs.micDeviceId === d.id;
                      return (
                        <Pressable
                          key={d.id || 'default'}
                          onPress={() => prefs.set({ micDeviceId: d.id })}
                          accessibilityRole="button"
                          style={{ paddingHorizontal: 14, paddingVertical: 9, borderRadius: 14, borderWidth: 1, borderColor: sel ? theme.accent : theme.line, backgroundColor: sel ? theme.accentSoft : 'transparent' }}
                        >
                          <Text style={{ color: sel ? theme.accent : theme.textPrimary, fontWeight: '700', fontSize: 13.5 }} numberOfLines={1}>{d.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>Этот браузер не отдаёт список микрофонов: используется устройство по умолчанию.</Text>
                )
              ) : (
                <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
                  {mesh
                    ? 'В kMesh-звонке микрофон выбирает система: гарнитура или Bluetooth подключаются автоматически.'
                    : 'На iOS и Android микрофон выбирает система: гарнитура или Bluetooth подключаются автоматически, а вывод звука переключается кнопкой громкой связи.'}
                </Text>
              )}
            </View>

            {/* Прослушивание себя: тот же обработанный сигнал, что у собеседников. */}
            <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: theme.line, paddingVertical: 4 }}>
              <Row
                icon="ear-outline"
                title="Прослушать себя"
                hint={
                  web
                    ? mesh
                      ? 'Живой монитор веб-цепочки: точную PCM-цепочку kMesh слушает приложение на телефоне'
                      : 'Живой монитор: тот же звук, что у собеседников, с задержкой ~120 мс'
                    : '3 секунды записи через цепочку kMesh, затем воспроизведение'
                }
                value={testing}
                onChange={() => void toggleTest()}
              />
              {testing ? (
                <View style={{ paddingBottom: 10, gap: 6 }}>
                  <View style={{ height: 8, borderRadius: 4, backgroundColor: theme.line, overflow: 'hidden' }}>
                    <View
                      style={{
                        height: 8,
                        borderRadius: 4,
                        width: `${Math.round(Math.max(0, Math.min(1, level)) * 100)}%`,
                        backgroundColor: level > 0.85 ? theme.warning : theme.accent,
                      }}
                    />
                  </View>
                  <Text style={{ color: theme.textSecondary, fontSize: 11.5 }}>
                    {web ? 'Говорите обычным голосом. Тест остановится через 15 секунд.' : 'Говорите обычным голосом: идёт запись 3 секунд…'}
                  </Text>
                </View>
              ) : null}
              <Text style={{ color: theme.warning, fontSize: 11.5, lineHeight: 16, marginBottom: 8 }}>
                Используйте наушники: без них динамик попадёт в микрофон и будет обратная связь. Тест слышите только вы, собеседникам он не передаётся.
              </Text>
              {web && prefs.noiseMode === 'neural' ? (
                <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16, marginBottom: 8 }}>
                  В тесте «Нейросеть» звучит RNNoise: второй экземпляр DeepFilterNet3 не загружается.
                </Text>
              ) : null}
              {testNote ? <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16, marginBottom: 8 }}>{testNote}</Text> : null}
            </View>

            <View>
              {/* На телефоне в интернет-звонке режимы скрыты: выключатель честно показывает фактическое
                  состояние и при включении поднимает режим из «Выкл». */}
              <Row
                icon="sparkles-outline"
                title="Шумоподавление"
                hint={web ? 'Убирает фон: наша цепочка поверх микрофона' : mesh ? 'Убирает фон в PCM-цепочке kMesh' : 'Системный шумодав WebRTC APM'}
                value={nativeInternet ? effectiveNoiseSuppression(prefs) : prefs.noiseSuppression}
                onChange={(v) =>
                  prefs.set(nativeInternet && v && prefs.noiseMode === 'off' ? { noiseSuppression: true, noiseMode: 'auto' } : { noiseSuppression: v })
                }
              />
              {web || mesh ? (
                <View style={{ marginTop: 2, marginBottom: 8 }}>
                  <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '700', marginBottom: 8 }}>Режим шумоподавления</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {NOISE_MODES.map((m) => (
                      <Chip
                        key={m.id}
                        label={m.label}
                        selected={prefs.noiseMode === m.id}
                        disabled={m.id === 'neural' && !NEURAL_MODE_AVAILABLE && !mesh}
                        onPress={() => prefs.set({ noiseMode: m.id })}
                      />
                    ))}
                  </View>
                  {prefs.noiseMode === 'neural' ? (
                    <Text style={{ color: neural.status === 'error' ? theme.warning : theme.textSecondary, fontSize: 11.5, marginTop: 6, lineHeight: 16 }}>
                      {mesh && !web ? 'В kMesh «Нейросеть» = лучший доступный спектральный шумодав приложения (не нейросеть).' : NEURAL_MODE_AVAILABLE ? neuralStatusText(neural.status, neural.detail, neural.loadMs) : NEURAL_MODE_HINT}
                    </Text>
                  ) : prefs.noiseMode === 'auto' ? (
                    <Text style={{ color: theme.textSecondary, fontSize: 11.5, marginTop: 6 }}>«Авто» переключается между «Шумом» и «Голосом» по уровню фона.</Text>
                  ) : null}
                  {!prefs.noiseSuppression ? (
                    <Text style={{ color: theme.warning, fontSize: 11.5, marginTop: 6 }}>Выключатель «Шумоподавление» снят: режим не применяется.</Text>
                  ) : null}
                </View>
              ) : (
                <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16, marginTop: 6, marginBottom: 8 }}>
                  В интернет-звонке на телефоне шумодав системный (WebRTC APM): режимы «Авто/Шум/Голос/Нейросеть» действуют на веб/ПК и в kMesh-звонках. Здесь работает только выключатель выше.
                </Text>
              )}
              <Row
                icon="options-outline"
                title="Автокомпрессия"
                hint={nativeInternet ? 'Доступна на веб/ПК и в kMesh-звонках; в системном APM телефона её нет' : 'Выравнивает громкость, срезает гул и басы, защищает высокие от перегруза'}
                value={prefs.autoCompression}
                onChange={(v) => prefs.set({ autoCompression: v })}
                disabled={nativeInternet}
              />
              <Row
                icon="ear-outline"
                title="Эхоподавление"
                hint={mesh ? 'В kMesh-звонке не применяется: там нет WebRTC-эха' : 'Убирает эхо динамика в микрофоне'}
                value={prefs.echoCancellation}
                onChange={(v) => prefs.set({ echoCancellation: v })}
                disabled={mesh}
              />
              <Row
                icon="trending-up-outline"
                title={mesh ? 'AGC приложения' : 'Автоусиление (AGC)'}
                hint={mesh ? 'Выравнивает громкость в цепочке kMesh; системного AGC в PCM-пути нет' : 'Выравнивает громкость; голос может звучать «плоско»'}
                value={mesh ? !prefs.autoGainControl : prefs.autoGainControl}
                onChange={(v) => prefs.set({ autoGainControl: mesh ? !v : v })}
              />
              {web && !mesh ? (
                <Row icon="musical-notes-outline" title="Обработка голоса" hint="Фильтр гула, чёткость и присутствие" value={prefs.voiceChain} onChange={(v) => prefs.set({ voiceChain: v })} />
              ) : null}
            </View>

            <View style={{ borderTopWidth: 1, borderColor: theme.line, paddingTop: 12 }}>
              <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '700', marginBottom: 8 }}>Вывод звука</Text>
              {supportsAudioRouteSwitch ? (
                routes.length ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {routes.map((r) => (
                      <Chip key={r.id || 'default'} label={r.label} selected={routeId === r.id} onPress={() => void pickRoute(r.id)} />
                    ))}
                  </View>
                ) : (
                  <Text style={{ color: theme.textSecondary, fontSize: 12 }}>Список устройств вывода появится после начала звонка.</Text>
                )
              ) : (
                <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>Этот браузер не умеет переключать вывод звука: выберите устройство в системе.</Text>
              )}
              {routeNote ? <Text style={{ color: theme.warning, fontSize: 11.5, marginTop: 6 }}>{routeNote}</Text> : null}
            </View>

            <Pressable onPress={onClose} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 10 }}>
              <Text style={{ color: theme.accent, fontWeight: '800', fontSize: 15 }}>Готово</Text>
            </Pressable>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
