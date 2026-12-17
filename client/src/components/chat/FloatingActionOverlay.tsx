/**
 * Общая «плавающая» поверхность меню: полноэкранное размытие + затемнение
 * (тот же слой, что у HoldOverlay меню сообщения) и карточка, привязанная
 * к прямоугольнику вызвавшего контрола.
 *
 * Используется меню «⋯» списка чатов, редактором папок и меню удержания чата,
 * чтобы все они выглядели как меню долгого нажатия сообщения: фон размыт,
 * карточка всплывает пружиной, тап по пустому месту закрывает.
 *
 * Позиционирование:
 *  - по горизонтали карточка выравнивается по краю якоря (start/end/center)
 *    и всегда остаётся внутри окна с отступом 12;
 *  - по вертикали предпочитает место под якорем, а если его меньше, чем
 *    осмысленный минимум, и сверху места больше — раскрывается вверх
 *    (низ карточки прижат к якорю);
 *  - без якоря карточка центрируется.
 */
import React from 'react';
import {
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { BlurView } from '../AppBlur';
import { MotiView } from 'moti';
import { useTheme } from '../../theme/useTheme';
import { useLayoutInsets } from '../../theme/useLayoutInsets';
import { usePerfReduced } from '../../theme/perf';
import { useReducedMotion } from '../useReducedMotion';
import { NATIVE_BLUR_OK } from '../blurSupport';

export type OverlayFrame = { x: number; y: number; width: number; height: number };

/**
 * Единый пресет карточки для всех hold-меню (сообщение, чат, папки):
 * радиус, обводка, интенсивность размытия и пружина появления. Держим в одном
 * месте, чтобы меню не расходились по стилю при правках каждого по отдельности.
 */
export const OVERLAY_CARD = {
  radius: 26,
  borderWidth: StyleSheet.hairlineWidth,
  /** Размытие самой карточки (AppBlur/BlurView под содержимым). */
  blurIntensity: 80,
  /** Размытие полноэкранного фона за карточкой. */
  backdropIntensity: 45,
  /** Внутренний отступ карточки до строк. */
  padding: 6,
  /** Пружина появления карточки: та же, что у меню удержания сообщения. */
  spring: { type: 'spring' as const, damping: 22, stiffness: 320 },
} as const;

const MARGIN = 12;
/** Минимум места под якорем, ради которого ещё согласны раскрываться вниз. */
const MIN_BELOW = 240;
/** Потолок высоты карточки без якоря/на маленьком экране. */
const MAX_CARD_H = 560;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/**
 * Размытие и затемнение всего экрана; нажатие по пустому месту закрывает.
 * Ровно тот же слой, что был в HoldOverlay: web — CSS backdrop-filter,
 * native — AppBlur (BlurView), облегчённый режим/Fallback Android <12 —
 * плотная заливка. blur=false оставляет только затемнение (без размытия):
 * так открывается меню «⋯» шапки чатов.
 */
export function OverlayBackdrop({
  onClose,
  label,
  blur = true,
}: {
  onClose: () => void;
  label: string;
  /** Размывать фон. false — обычный затемняющий скрим без blur. */
  blur?: boolean;
}) {
  const theme = useTheme();
  const perfReduced = usePerfReduced();
  const fillDim = theme.dark ? 'rgba(0,0,0,0.45)' : 'rgba(255,255,255,0.38)';
  const fillDimReduced = theme.dark ? 'rgba(0,0,0,0.62)' : 'rgba(255,255,255,0.55)';
  const dimFill = perfReduced ? fillDimReduced : fillDim;
  const showBlur = blur && !perfReduced;
  return (
    <Pressable
      onPress={onClose}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={StyleSheet.absoluteFill}
    >
      {Platform.OS === 'web' ? (
        React.createElement('div', {
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
            ...(showBlur ? { backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)' } : null),
            background: dimFill,
          },
        })
      ) : showBlur && NATIVE_BLUR_OK ? (
        <BlurView
          intensity={OVERLAY_CARD.backdropIntensity}
          tint={theme.dark ? 'dark' : 'light'}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              // Без blur (или на слабом устройстве) скрим должен сам давать
              // контраст карточке: обычное затемнение, в облегчённом режиме плотнее.
              backgroundColor: !blur ? fillDim : perfReduced ? fillDimReduced : theme.dark ? 'rgba(0,0,0,0.82)' : 'rgba(255,255,255,0.8)',
            },
          ]}
        />
      )}
    </Pressable>
  );
}

export function FloatingActionOverlay({
  visible,
  anchor,
  onClose,
  onDismiss,
  children,
  label,
  maxWidth = 420,
  align = 'start',
  style,
  backdropLabel,
  backdropBlur = true,
}: {
  visible: boolean;
  /** Прямоугольник вызвавшего контрола в координатах окна. */
  anchor?: OverlayFrame | null;
  onClose: () => void;
  /** iOS: Modal полностью снят с экрана. Нужен, чтобы открыть следующее меню БЕЗ наложения двух Modal
   *  (iOS не умеет презентовать второй, пока первый уезжает, и подвисает). */
  onDismiss?: () => void;
  children: React.ReactNode;
  /** Подпись закрытия для доступности. */
  label: string;
  maxWidth?: number;
  align?: 'start' | 'end' | 'center';
  style?: StyleProp<ViewStyle>;
  backdropLabel?: string;
  /** Размывать фон под карточкой. false — только затемняющий скрим. */
  backdropBlur?: boolean;
}) {
  const reduced = useReducedMotion();
  const insets = useLayoutInsets();
  const { width: W, height: H } = useWindowDimensions();

  const cardW = Math.max(200, Math.min(maxWidth, W - MARGIN * 2));
  const a = anchor
    ? {
        x: clamp(anchor.x, 0, W),
        y: clamp(anchor.y, 0, H),
        width: Math.max(0, anchor.width),
        height: Math.max(0, anchor.height),
      }
    : null;
  const belowTop = a ? a.y + a.height + 8 : 0;
  const availBelow = a
    ? Math.max(0, H - insets.bottom - MARGIN - belowTop)
    : Math.max(0, H - insets.top - insets.bottom - MARGIN * 2);
  const availAbove = a ? Math.max(0, a.y - insets.top - MARGIN - 8) : 0;
  // Вниз по умолчанию; вверх уходим, когда снизу меньше осмысленного минимума,
  // а сверху места заметно больше.
  const placeAbove = Boolean(a) && availBelow < Math.min(MIN_BELOW, availAbove);
  // Высота карточки не выходит за выбранную сторону: на крошечном окне лучше
  // прокрутка/обрезка внутри, чем карточка за границей экрана.
  const maxHeight = Math.max(0, Math.min(MAX_CARD_H, placeAbove ? availAbove : availBelow));
  const left = a
    ? align === 'end'
      ? clamp(a.x + a.width - cardW, MARGIN, W - MARGIN - cardW)
      : align === 'center'
        ? clamp(a.x + a.width / 2 - cardW / 2, MARGIN, W - MARGIN - cardW)
        : clamp(a.x, MARGIN, W - MARGIN - cardW)
    : (W - cardW) / 2;
  const vertical: ViewStyle = a
    ? placeAbove
      ? { bottom: H - a.y + 8 }
      : { top: belowTop }
    : { top: Math.max(insets.top + MARGIN, (H - Math.min(maxHeight, 460)) / 2) };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={onClose}
      onDismiss={onDismiss}
      statusBarTranslucent
    >
      <View style={styles.root}>
        <OverlayBackdrop onClose={onClose} label={backdropLabel ?? label} blur={backdropBlur} />
        <MotiView
          from={
            reduced
              ? { opacity: 0, scale: 1, translateY: 0 }
              : { opacity: 0, scale: 0.94, translateY: 6 }
          }
          animate={{ opacity: 1, scale: 1, translateY: 0 }}
          transition={reduced ? { type: 'timing', duration: 0 } : OVERLAY_CARD.spring}
          style={[
            styles.cardPosition,
            { left, width: cardW, maxHeight },
            vertical,
            style,
          ]}
        >
          {children}
        </MotiView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  cardPosition: { position: 'absolute' },
});
