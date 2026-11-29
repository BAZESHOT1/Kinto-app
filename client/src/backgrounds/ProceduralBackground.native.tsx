/**
 * iOS / Android: тот же GLSL через expo-gl (WebGL2). Статичный кадр по умолчанию, анимация — по настройке (~30 кадров/с).
 */
import React from 'react';
import { PixelRatio, StyleSheet, View, useWindowDimensions } from 'react-native';
import { baseCss, createRunner, type Runner } from './runner';
import type { ProceduralSettings } from './catalog';

export function ProceduralBackground({ settings, dark = true, dim = 0 }: { settings: ProceduralSettings; dark?: boolean; dim?: number }) {
  // expo-gl подключается лениво — только когда реально показывается процедурный фон.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { GLView } = require('expo-gl') as typeof import('expo-gl');
  const stopRef = React.useRef<(() => void) | null>(null);
  // Размер фона = размер окна (на iOS он не меняется при открытии клавиатуры): родитель сжимается из-за KeyboardAvoidingView,
  // а перерасчёт буфера GLView на ходу оставлял чёрный/пустой кадр.
  const win = useWindowDimensions();
  React.useEffect(() => () => stopRef.current?.(), []);

  const onContext = (ctx: unknown) => {
    const gl = ctx as WebGL2RenderingContext & { endFrameEXP: () => void };
    let runner: Runner;
    try {
      runner = createRunner(gl, settings, dark);
    } catch (e) {
      console.warn('[bg] shader failed', e);
      return;
    }
    const dpr = PixelRatio.get();
    const view = {
      canvasW: gl.drawingBufferWidth,
      canvasH: gl.drawingBufferHeight,
      logicalW: gl.drawingBufferWidth / dpr,
      logicalH: gl.drawingBufferHeight / dpr,
      dpr,
      cellIsPixel: false,
    };
    let alive = true;
    let raf = 0;
    let clock = 0;
    let last = 0;
    const render = () => {
      view.canvasW = gl.drawingBufferWidth;
      view.canvasH = gl.drawingBufferHeight;
      view.logicalW = gl.drawingBufferWidth / dpr;
      view.logicalH = gl.drawingBufferHeight / dpr;
      runner.draw(clock, view, null);
      gl.endFrameEXP();
    };
    render();
    if (settings.animated) {
      const tick = (now: number) => {
        if (!alive) return;
        if (now - last >= 33) {
          clock += last ? Math.min(0.1, (now - last) / 1000) * Math.min(3, Math.max(0.25, settings.speed ?? 1)) : 0;
          last = now;
          render();
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }
    stopRef.current = () => {
      alive = false;
      cancelAnimationFrame(raf);
      try { runner.dispose(); } catch { /* контекст уже закрыт */ }
    };
  };

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: baseCss(dark) }]}>
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, width: win.width, height: win.height }}>
        <GLView key={`${settings.id}:${settings.color}:${settings.animated}:${settings.speed ?? 1}:${dark}`} style={StyleSheet.absoluteFill} onContextCreate={onContext} />
      </View>
      {dim > 0 ? <View style={[StyleSheet.absoluteFill, { backgroundColor: `rgba(0,0,0,${dim})` }]} /> : null}
    </View>
  );
}
