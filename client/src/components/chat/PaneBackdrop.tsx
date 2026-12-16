/**
 * Подложка под панелью списка чатов на широком экране.
 *
 * Фон диалога (обои чата) через full-bleed уходит и под список чатов; без
 * подложки строки читаются поверх фотографии. Здесь — размытие и затемнение
 * ровно на площади панели списка (левее диалога), с мягким краем у границы
 * с диалогом: у самого диалога фон остаётся нетронутым.
 *
 * Рисуется внутри экрана диалога ПОВЕРХ Wallpaper и ПОД контентом списка
 * (панель AppShell лежит выше по z-index). В облегчённом режиме качества
 * остаётся только затемнение, без размытия.
 */
import React from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme } from '../../theme/useTheme';
import { usePerfReduced } from '../../theme/perf';
import { LiquidGlass, useLiquidGlass } from '../liquidGlass';
import { BlurView } from '../AppBlur';
import { NATIVE_BLUR_OK } from '../blurSupport';

/** Мягкий край у границы с диалогом (px). */
const EDGE_FADE = 12;

export function PaneBackdrop() {
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  const liquid = useLiquidGlass();
  const dark = theme.dark;
  // Скрим продолжает затемнение обоев (Wallpaper dim) и добавляет плотности
  // под списком; к правому краю слабеет, чтобы граница с диалогом была мягкой.
  const scrim: [string, string] = dark
    ? ['rgba(0,0,0,0.42)', 'rgba(0,0,0,0.20)']
    : ['rgba(0,0,0,0.12)', 'rgba(0,0,0,0.05)'];

  if (Platform.OS === 'web') {
    const mask = `linear-gradient(to right, #000 0%, #000 calc(100% - ${EDGE_FADE}px), transparent 100%)`;
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {React.createElement('div', {
          style: {
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            backdropFilter: perfReduced ? undefined : 'blur(24px) saturate(1.4)',
            WebkitBackdropFilter: perfReduced ? undefined : 'blur(24px) saturate(1.4)',
            background: `linear-gradient(to right, ${scrim[0]}, ${scrim[1]})`,
            maskImage: mask,
            WebkitMaskImage: mask,
            pointerEvents: 'none',
          },
        })}
      </View>
    );
  }

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      {!perfReduced && NATIVE_BLUR_OK ? (
        liquid ? (
          <LiquidGlass
            style={StyleSheet.absoluteFill}
            material="glass"
            scheme={dark ? 'dark' : 'light'}
            fade="left"
            pointerEvents="none"
          />
        ) : (
          <BlurView intensity={40} tint={dark ? 'dark' : 'light'} style={StyleSheet.absoluteFill} />
        )
      ) : null}
      <LinearGradient colors={scrim} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
    </View>
  );
}
