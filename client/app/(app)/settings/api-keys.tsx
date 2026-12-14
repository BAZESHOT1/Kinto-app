/**
 * API-ключи аккаунта: для кастомных модулей, виджетов и своих клиентов. Секрет показывается один раз;
 * ключ можно отключить, перевыпустить, ограничить областями доступа, чатами, IP/Origin, лимитом и сроком.
 */
import React from 'react';
import { Pressable, Switch, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useTheme } from '../../../src/theme/useTheme';
import { GlassCard, SettingsPage, SettingsSection } from '../../../src/components/settings/SettingsUI';
import { Btn } from '../../../src/components/Btn';
import { DocButton } from '../../../src/components/DocView';
import { CLIENT_API_DOC } from '../../../src/docs/clientApi';
import * as api from '../../../src/data/api';

type KeyItem = api.ApiKeyItem;

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderWidth: 1, borderColor: on ? theme.accent : theme.line, backgroundColor: on ? theme.accent + '22' : 'transparent' }}
    >
      <Text style={{ color: on ? theme.accent : theme.textSecondary, fontSize: 12.5 }}>{label}</Text>
    </Pressable>
  );
}

export default function ApiKeysScreen() {
  const theme = useTheme();
  const [items, setItems] = React.useState<KeyItem[]>([]);
  const [scopes, setScopes] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState('');
  const [fresh, setFresh] = React.useState<{ id: string; key: string } | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [name, setName] = React.useState('');
  const [sel, setSel] = React.useState<string[]>([]);
  const [days, setDays] = React.useState('0');
  const [ips, setIps] = React.useState('');
  const [origins, setOrigins] = React.useState('');
  const [chatIds, setChatIds] = React.useState('');

  const load = React.useCallback(async () => {
    try {
      const r = await api.api.apiKeysList();
      setItems(r.keys);
      setScopes(r.scopes);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось загрузить ключи');
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  const split = (v: string) => v.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const create = async () => {
    try {
      const r = await api.api.apiKeysCreate({
        name: name.trim(),
        scopes: sel,
        expiresInDays: Number(days) || 0,
        allowedIps: split(ips),
        allowedOrigins: split(origins),
        chatIds: split(chatIds),
      });
      setFresh({ id: r.item.id, key: r.key });
      setCreating(false);
      setName(''); setSel([]); setIps(''); setOrigins(''); setChatIds(''); setDays('0');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось создать ключ');
    }
  };
  const toggleScope = (s: string) => setSel((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const patch = async (id: string, body: Parameters<typeof api.api.apiKeysPatch>[1]) => {
    try { await api.api.apiKeysPatch(id, body); await load(); } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка'); }
  };
  const rotate = async (id: string) => {
    try { const r = await api.api.apiKeysRotate(id); setFresh({ id, key: r.key }); await load(); } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка'); }
  };
  const remove = async (id: string) => {
    try { await api.api.apiKeysDelete(id); if (fresh?.id === id) setFresh(null); await load(); } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка'); }
  };

  const input = { color: theme.textPrimary, fontSize: 14, minHeight: 38, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: theme.line } as const;
  const small = { color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 } as const;

  return (
    <SettingsPage title="API-ключи" subtitle="Доступ к аккаунту для модулей, виджетов и своих клиентов">
      <SettingsSection title="Документация" delay={0}>
        <GlassCard>
          <View style={{ padding: 12, gap: 8 }}>
            <Text style={small}>Методы, права, примеры запросов и ответов, коды ошибок.</Text>
            <DocButton title="Читать документацию по API" source={CLIENT_API_DOC} />
          </View>
        </GlassCard>
      </SettingsSection>

      <SettingsSection title="О ключах" delay={0}>
        <GlassCard>
          <View style={{ padding: 12, gap: 6 }}>
            <Text style={small}>
              Ключ работает от вашего имени только в рамках выбранных прав. Он не даёт менять пароль, устройства и сами ключи.
              Передавайте его в заголовке Authorization: Bearer kpk_… Секрет виден один раз при создании или перевыпуске.
              Для чатов с серверным шифрованием ключ чата выдаёт запрос chats/:id/key; личные e2e-чаты ключу недоступны.
            </Text>
          </View>
        </GlassCard>
      </SettingsSection>

      {fresh ? (
        <SettingsSection title="Новый ключ — сохраните сейчас" delay={20}>
          <GlassCard>
            <View style={{ padding: 12, gap: 8 }}>
              <Text selectable style={{ color: theme.textPrimary, fontSize: 13, fontFamily: 'monospace' }}>{fresh.key}</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <Btn title="Скопировать" size="s" onPress={() => void Clipboard.setStringAsync(fresh.key)} />
                <Btn title="Готово" size="s" variant="ghost" onPress={() => setFresh(null)} />
              </View>
            </View>
          </GlassCard>
        </SettingsSection>
      ) : null}

      <SettingsSection title="Ключи" delay={40}>
        <GlassCard>
          <View style={{ padding: 12, gap: 12 }}>
            {error ? <Text style={{ color: theme.danger, fontSize: 12.5 }}>{error}</Text> : null}
            {items.length === 0 ? <Text style={small}>Ключей пока нет.</Text> : null}
            {items.map((k) => (
              <View key={k.id} style={{ gap: 6, borderBottomWidth: 1, borderBottomColor: theme.line, paddingBottom: 10 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.textPrimary, fontSize: 15, fontWeight: '600' }}>{k.name}</Text>
                    <Text style={small}>{k.prefix}… · {k.useCount} запросов{k.lastUsedAt ? ` · последний ${new Date(k.lastUsedAt).toLocaleString()}` : ''}</Text>
                  </View>
                  <Switch value={k.enabled} onValueChange={(v) => void patch(k.id, { enabled: v })} accessibilityLabel={`Ключ ${k.name}: ${k.enabled ? 'включён' : 'выключен'}`} accessibilityState={{ checked: k.enabled }} />
                </View>
                <Text style={small}>
                  Права: {k.scopes.map((s) => scopes[s] ?? s).join('; ') || '—'}
                  {k.expiresAt ? `\nСрок до ${new Date(k.expiresAt).toLocaleDateString()}` : ''}
                  {k.chatIds?.length ? `\nТолько чатов: ${k.chatIds.length}` : ''}
                  {k.allowedIps?.length ? `\nIP: ${k.allowedIps.join(', ')}` : ''}
                  {k.allowedOrigins?.length ? `\nOrigin: ${k.allowedOrigins.join(', ')}` : ''}
                  {`\nЛимит: ${k.ratePerMin} запросов/мин`}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Btn title="Перевыпустить" size="s" variant="ghost" onPress={() => void rotate(k.id)} />
                  <Btn title="Удалить" size="s" variant="ghost" onPress={() => void remove(k.id)} />
                </View>
              </View>
            ))}
            {creating ? (
              <View style={{ gap: 8 }}>
                <TextInput value={name} onChangeText={setName} placeholder="Название (например, Монитор модулей)" placeholderTextColor={theme.textDisabled} maxLength={60} style={input} />
                <Text style={small}>Права доступа</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {Object.entries(scopes).map(([id, label]) => (
                    <Chip key={id} label={label} on={sel.includes(id)} onPress={() => toggleScope(id)} />
                  ))}
                </View>
                <TextInput value={days} onChangeText={setDays} placeholder="Срок, дней (0 — бессрочно)" placeholderTextColor={theme.textDisabled} keyboardType="numeric" style={input} />
                <TextInput value={chatIds} onChangeText={setChatIds} placeholder="Только эти чаты (id через запятую), пусто — все" placeholderTextColor={theme.textDisabled} autoCapitalize="none" style={input} />
                <TextInput value={ips} onChangeText={setIps} placeholder="Разрешённые IP (через запятую), пусто — любые" placeholderTextColor={theme.textDisabled} autoCapitalize="none" style={input} />
                <TextInput value={origins} onChangeText={setOrigins} placeholder="Разрешённые Origin (https://my.site), пусто — любые" placeholderTextColor={theme.textDisabled} autoCapitalize="none" style={input} />
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Btn title="Создать" size="s" onPress={() => void create()} disabled={!name.trim() || sel.length === 0} />
                  <Btn title="Отмена" size="s" variant="ghost" onPress={() => setCreating(false)} />
                </View>
              </View>
            ) : (
              <Btn title="Создать ключ" size="s" onPress={() => setCreating(true)} />
            )}
          </View>
        </GlassCard>
      </SettingsSection>
    </SettingsPage>
  );
}
