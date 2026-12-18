/** Сведения о пользователе: одни и те же в информации о личном чате и на странице профиля. */
import React from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '../../theme/useTheme';
import { GlassCard } from '../profile/Glass';
import { openProfileLink } from '../profile/ProfileLinks';
import { buildProfileBadges, type ProfileBadgeFacts } from '../profile/ProfileBadges';
import { copyText } from '../profile/ProfileQrModal';
import { useStore } from '../../state/useStore';
import { isBotFlag, type UserProfile } from '../../data/api';
import { InfoRow, InfoSection } from './InfoKit';

export type EditField = 'displayName' | 'status' | 'bio' | 'location' | 'birthday';

/** «был(а) недавно» / точная дата последнего визита. */
export function lastSeenLabel(iso: string | null): string {
  if (!iso) return 'был(а) недавно';
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60_000) return 'был(а) только что';
  if (diff < 3_600_000) return `был(а) ${Math.max(1, Math.round(diff / 60_000))} мин назад`;
  if (diff < 86_400_000) return `был(а) ${Math.max(1, Math.round(diff / 3_600_000))} ч назад`;
  if (diff < 7 * 86_400_000) return `был(а) ${Math.max(1, Math.round(diff / 86_400_000))} дн назад`;
  return `был(а) ${new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}`;
}

/** Дата рождения хранится как YYYY-MM-DD; показываем день и месяц. */
export function birthdayLabel(value?: string | null): string {
  if (!value) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

/** Публичная ссылка на профиль — та же, что уходит в QR и шеринг. */
export function profileUrl(username: string): string {
  const origin = Platform.OS === 'web' && typeof window !== 'undefined' ? window.location.origin : 'https://klinto.app';
  return `${origin}/user/${encodeURIComponent(username)}`;
}

export function PeerDetails({
  profile,
  username,
  badgeFacts,
  onEdit,
}: {
  /** Может отсутствовать без связи с сервером — тогда виден только username. */
  profile?: UserProfile;
  username: string;
  badgeFacts?: ProfileBadgeFacts;
  /** Задан только для своего профиля: строки становятся редактируемыми. */
  onEdit?: (field: EditField, value: string) => void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const pushToast = useStore((s) => s.pushToast);
  const [badgesOpen, setBadgesOpen] = React.useState(false);

  const isBot = isBotFlag(profile);
  const bio = profile?.bio ?? '';
  const status = String(profile?.status ?? '').trim();
  const location = profile?.location ?? '';
  const birthday = profile?.birthday ?? null;
  const links = (profile?.links ?? []).filter((link) => Boolean(link?.url));
  const badges = badgeFacts ? buildProfileBadges(badgeFacts, theme) : [];
  const roles = profile?.modulesByRole;
  const featured = profile?.featuredChat ?? null;

  const field = (key: EditField, label: string, value: string, shown: string, empty: string, withLinks = false) =>
    shown || onEdit ? (
      <InfoRow
        key={key}
        value={shown || empty}
        label={label}
        trailing={onEdit ? 'pencil-outline' : undefined}
        onPress={onEdit ? () => onEdit(key, value) : undefined}
        lines={12}
        linkify={withLinks}
      />
    ) : null;

  async function copyUsername() {
    try {
      await copyText(username);
      pushToast({ kind: 'success', message: 'Username скопирован' });
    } catch {
      pushToast({ kind: 'error', message: 'Не удалось скопировать username' });
    }
  }

  return (
    <>
      <InfoSection>
        <InfoRow
          value={`@${username}`}
          label="Имя пользователя"
          accent
          trailing="copy-outline"
          onPress={() => void copyUsername()}
        />
        {onEdit
          ? field('displayName', 'Имя', profile?.displayName ?? '', profile?.displayName ?? '', 'Не указано')
          : null}
        {field('bio', 'О себе', bio, bio, 'Добавьте пару слов о себе', true)}
        {field('status', 'Статус', status, status, 'Короткий статус')}
        {/* У бота нет человеческих полей: день рождения и адрес не показываем. */}
        {isBot ? null : field('birthday', 'День рождения', birthday ?? '', birthday ? birthdayLabel(birthday) : '', 'Не указан')}
        {isBot ? null : field('location', 'Страна, регион, город', location, location, 'Не указано')}
        {links.map((link) => (
          <InfoRow
            key={link.url}
            value={link.label || link.url}
            label="Ссылка"
            accent
            trailing="open-outline"
            onPress={() => openProfileLink(link.url)}
          />
        ))}
      </InfoSection>

      {featured ? (
        <InfoSection title={featured.type === 'channel' ? 'Канал' : 'Группа'}>
          <InfoRow
            icon={featured.type === 'channel' ? 'megaphone-outline' : 'people-outline'}
            value={featured.title}
            label={featured.description || undefined}
            trailing="chevron-forward"
            onPress={() => router.push(`/chat/${featured.id}` as never)}
          />
        </InfoSection>
      ) : null}

      {isBot ? null : (
      <InfoSection>
        {profile?.modulesTotal && roles ? (
          <InfoRow
            icon="hardware-chip-outline"
            value={`Носимые: ${roles.wearable} · ретрансляторы: ${roles.repeater} · шлюзы: ${roles.gateway}`}
            label={`Модули kMesh · покрытие около ${profile.coverageKm2 ?? 0} км²`}
          />
        ) : null}
        {badges.length ? (
          <InfoRow
            icon="ribbon-outline"
            value="Достижения"
            trailingText={String(badges.length)}
            trailing={badgesOpen ? 'chevron-up' : 'chevron-down'}
            onPress={() => setBadgesOpen((open) => !open)}
          />
        ) : null}
        {badgesOpen
          ? badges.map((badge) => (
              <InfoRow key={badge.key} icon={badge.icon} value={badge.title} label={badge.description} />
            ))
          : null}
      </InfoSection>
      )}
    </>
  );
}

/** Вкладка «Модули» в профиле. */
export function ModulesList({ profile }: { profile?: UserProfile }) {
  const theme = useTheme();
  const modules = profile?.modulesList ?? [];
  if (!modules.length) {
    return (
      <GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center' }}>Модулей пока нет</Text>
      </GlassCard>
    );
  }
  return (
    <GlassCard padding={4}>
      {modules.map((m) => (
        <View key={m.id} style={styles.module}>
          <Ionicons
            name={
              m.role === 'wearable' ? 'watch-outline' : m.role === 'repeater' ? 'git-network-outline' : 'wifi-outline'
            }
            size={22}
            color={m.online ? theme.success : theme.textSecondary}
          />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.textPrimary, fontSize: 14.5, fontWeight: '600' }} numberOfLines={1}>
              {m.name}
            </Text>
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
              {m.role === 'wearable' ? 'Носимый' : m.role === 'repeater' ? 'Ретранслятор' : 'Шлюз'} ·{' '}
              {m.online ? 'онлайн' : 'офлайн'}
            </Text>
          </View>
        </View>
      ))}
    </GlassCard>
  );
}

const styles = StyleSheet.create({
  module: { flexDirection: 'row', alignItems: 'center', gap: 13, paddingHorizontal: 12, paddingVertical: 10 },
});
