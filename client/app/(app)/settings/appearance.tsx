/**
 * «Внешний вид»: тема (системная/тёмная/светлая), качество графики
 * (красота/скорость — сегментами), акцентный цвет и язык.
 * Акцент меняется мгновенно через store; выбор анимируется spring-эффектом.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useRouter } from 'expo-router';
import { useTheme } from '../../../src/theme/useTheme';
import { motion } from '../../../src/theme/motion';
import { ACCENTS, ACCENT_ORDER } from '../../../src/theme/theme';
import {
  GlassCard,
  SettingsPage,
  SettingsRow,
  SettingsSection,
} from '../../../src/components/settings/SettingsUI';
import { PressableScale } from '../../../src/components/profile/PressableScale';
import { useEffectiveReduceMotion } from '../../../src/theme/perf';
import { LIQUID_GLASS_SUPPORTED } from '../../../src/components/liquidGlass';
import { useStore, type ThemeName } from '../../../src/state/useStore';
import { useOsReduceMotion, useQualityMode, usePerfStore, type QualityMode } from '../../../src/theme/perf';

/** Варианты темы в порядке отображения. */
const THEME_OPTIONS: Array<{
  value: ThemeName;
  label: string;
  hint: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  { value: 'system', label: 'Системная', hint: 'Как в операционной системе', icon: 'phone-portrait-outline' },
  { value: 'dark', label: 'Тёмная', hint: 'Тёмный фон, мягкие акценты', icon: 'moon-outline' },
  { value: 'light', label: 'Светлая', hint: 'Светлый фон для дневного света', icon: 'sunny-outline' },
];

/** Варианты качества графики: ровно два жёстких режима, без автобаланса. */
const QUALITY_OPTIONS: Array<{
  value: QualityMode;
  label: string;
  hint: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  { value: 'beauty', label: 'Красота', hint: 'Все эффекты всегда включены', icon: 'sparkles-outline' },
  { value: 'speed', label: 'Скорость', hint: 'Без размытия и тяжёлых анимаций', icon: 'flash-outline' },
];

export default function AppearanceScreen() {
  const theme = useTheme();
  const router = useRouter();
  const reduced = useEffectiveReduceMotion();
  const themeName = useStore((s) => s.themeName);
  const setThemeName = useStore((s) => s.setThemeName);
  const accentName = useStore((s) => s.accentName);
  const setAccent = useStore((s) => s.setAccent);
  const uiVariant = useStore((s) => s.uiVariant);
  const setUiVariant = useStore((s) => s.setUiVariant);
  const qualityMode = useQualityMode();
  const setQualityMode = usePerfStore((s) => s.setQualityMode);
  const osReduceMotion = useOsReduceMotion();
  // «Жидкое стекло» всегда рисуется полностью: пресет «Скорость» в нём не
  // применяется и только портит вид, поэтому селектор качества скрыт.
  const liquidActive = uiVariant === 'liquid' && LIQUID_GLASS_SUPPORTED;

  return (
    <SettingsPage title="Внешний вид" subtitle="Тема, акцентный цвет и язык интерфейса">
      {/* -------------------------------------------------------- тема ---- */}
      <SettingsSection title="Тема" delay={0}>
        <GlassCard>
          {THEME_OPTIONS.map((option, index) => {
            const selected = themeName === option.value;
            return (
              <SettingsRow
                key={option.value}
                icon={option.icon}
                title={option.label}
                subtitle={
                  option.value === 'system'
                    ? `Как в операционной системе · сейчас ${theme.dark ? 'тёмная' : 'светлая'}`
                    : option.hint
                }
                delay={index * motion.staggerStepMs}
                onPress={() => setThemeName(option.value)}
                right={
                  selected ? (
                    <Ionicons name="checkmark-circle" size={21} color={theme.accent} />
                  ) : (
                    <View style={[styles.radio, { borderColor: theme.line }]} />
                  )
                }
              />
            );
          })}
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Системная тема автоматически следует настройке устройства. Переключение применяется сразу.
        </Text>
      </SettingsSection>

      {/* -------------------------------------------------------- качество ---- */}
      <SettingsSection title="Качество графики" delay={15}>
        <GlassCard>
          {liquidActive ? (
            <View style={styles.qualityWrap}>
              <Text style={{ color: theme.textPrimary, fontSize: 13.5, fontWeight: '700' }}>
                Все эффекты включены
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 4 }}>
                В «Жидком стекле» пресет «Скорость» не применяется: стекло всегда полное.
              </Text>
            </View>
          ) : (
            <View style={styles.qualityWrap}>
              <View style={[styles.segment, { borderColor: theme.line, backgroundColor: theme.dark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)' }]}>
                {QUALITY_OPTIONS.map((option) => {
                  const selected = qualityMode === option.value;
                  return (
                    <View key={option.value} style={{ flex: 1 }}>
                      <PressableScale
                        onPress={() => setQualityMode(option.value)}
                        scaleTo={0.97}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        accessibilityLabel={`Качество графики: ${option.label}`}
                        style={[
                          styles.segmentItem,
                          selected
                            ? { backgroundColor: theme.accentSoft, borderColor: theme.accent }
                            : { borderColor: 'transparent' },
                        ]}
                      >
                        <Ionicons name={option.icon} size={16} color={selected ? theme.accent : theme.textSecondary} />
                        <Text
                          style={{
                            color: selected ? theme.accent : theme.textSecondary,
                            fontSize: 13.5,
                            fontWeight: selected ? '700' : '500',
                          }}
                        >
                          {option.label}
                        </Text>
                      </PressableScale>
                    </View>
                  );
                })}
              </View>
              <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 10, paddingHorizontal: 4 }}>
                {QUALITY_OPTIONS.find((o) => o.value === qualityMode)?.hint ?? ''}
              </Text>
            </View>
          )}
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          {liquidActive
            ? 'Пресеты качества относятся только к классическому виду. Переключитесь на «Классический», чтобы выбрать «Красоту» или «Скорость».'
            : osReduceMotion
              ? 'Анимации сокращены из-за системной настройки «Уменьшить движение».'
              : '«Скорость» отключает размытие и тяжёлые анимации; «Красота» включает все эффекты. Автобаланса по FPS больше нет.'}
        </Text>
      </SettingsSection>

      {/* «Жидкое стекло» есть только на iOS 26+ (нативная вью); на остальных
          платформах единственный вид - классический, выбор не показываем. */}
      {LIQUID_GLASS_SUPPORTED ? (
        <SettingsSection title="Вариант интерфейса" delay={30}>
          <GlassCard>
            {([['liquid', 'Жидкое стекло', 'water-outline'], ['brand', 'Классический', 'square-outline']] as const).map(([value, label, icon]) => {
              const selected = uiVariant === value;
              return (
                <SettingsRow
                  key={value}
                  icon={icon}
                  title={label}
                  subtitle={value === 'liquid' ? 'Нативный материал iOS 26 с бликами' : 'Плоское матовое стекло Kinto'}
                  onPress={() => {
                    setUiVariant(value);
                    // «Скорость» несовместима с жидким стеклом: сразу включаем «Красоту».
                    if (value === 'liquid' && qualityMode === 'speed') setQualityMode('beauty');
                  }}
                  right={selected ? <Ionicons name="checkmark-circle" size={21} color={theme.accent} /> : <View style={[styles.radio, { borderColor: theme.line }]} />}
                />
              );
            })}
          </GlassCard>
          <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
            Жидкое стекло доступно только на iOS 26 и новее; на остальных устройствах используется классическое.
          </Text>
        </SettingsSection>
      ) : null}

      {/* ------------------------------------------------------ акцент ---- */}
      <SettingsSection title="Акцентный цвет" delay={60}>
        <GlassCard>
          <View style={styles.accentGrid}>
            {ACCENT_ORDER.map((name) => {
              const accent = ACCENTS[name];
              const selected = accentName === name;
              return (
                <PressableScale
                  key={name}
                  onPress={() => setAccent(name)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`Акцент: ${accent.label}`}
                  scaleTo={0.94}
                  style={styles.accentCell}
                >
                  <MotiView
                    animate={
                      reduced
                        ? { scale: 1 }
                        : { scale: selected ? 1.06 : 1, translateY: selected ? -1 : 0 }
                    }
                    transition={reduced ? { type: 'timing', duration: 0 } : motion.softSpring}
                    style={[
                      styles.swatch,
                      {
                        backgroundColor: accent.color,
                        borderColor: selected ? theme.textPrimary : 'transparent',
                      },
                    ]}
                  >
                    {selected ? <Ionicons name="checkmark" size={20} color={accent.on} /> : null}
                  </MotiView>
                  <Text
                    style={{
                      color: selected ? theme.textPrimary : theme.textSecondary,
                      fontSize: 11.5,
                      fontWeight: selected ? '700' : '500',
                      marginTop: 6,
                      textAlign: 'center',
                    }}
                    numberOfLines={1}
                  >
                    {accent.label}
                  </Text>
                </PressableScale>
              );
            })}
          </View>
        </GlassCard>
        <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17, marginTop: 8, paddingHorizontal: 4 }}>
          Акцент используется для кнопок, ссылок и активных элементов интерфейса.
        </Text>
      </SettingsSection>

      {/* -------------------------------------------------------- язык ---- */}
      <SettingsSection title="Язык" delay={120}>
        <GlassCard>
          <SettingsRow
            icon="language-outline"
            title="Язык интерфейса"
            subtitle="Русский"
            onPress={() => router.push('/language' as never)}
          />
        </GlassCard>
      </SettingsSection>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  radio: { width: 19, height: 19, borderRadius: 10, borderWidth: 1.5 },
  qualityWrap: { paddingHorizontal: 12, paddingVertical: 12 },
  // Сегмент-контрол: два равных варианта, выбранный подсвечен акцентом.
  segment: {
    flexDirection: 'row',
    gap: 6,
    padding: 5,
    borderRadius: 14,
    borderWidth: 1,
  },
  segmentItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
  },
  accentGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingVertical: 12,
    gap: 10,
  },
  accentCell: { alignItems: 'center', width: 58, paddingVertical: 2 },
  swatch: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
