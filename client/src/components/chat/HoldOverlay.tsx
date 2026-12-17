/**
 * Состояние удержания сообщения: размытый фон, копия сообщения, панель реакций и меню действий в одной
 * прокручиваемой колонке — длинное сообщение листается вместе с меню (они не налезают на него).
 *
 * Расстановка зависит от свободного места вокруг исходного сообщения:
 *  - по умолчанию реакции над сообщением, действия под ним;
 *  - снизу не хватает места для действий — они переносятся наверх, над реакции;
 *  - сверху не хватает места для реакций — реакции переносятся под сообщение, между ним и действиями.
 * Если всё равно не помещается — колонка просто прокручивается.
 *
 * По горизонтали копия сообщения и меню привязываются к реальным границам пузыря
 * (anchor из measureInWindow), а не к краям окна: на широком экране диалог живёт
 * в своей колонке (pane), и меню не должно улетать под соседнюю панель.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { MotiView } from 'moti';
import { useLayoutInsets } from '../../theme/useLayoutInsets';
import { OverlayBackdrop, OVERLAY_CARD } from './FloatingActionOverlay';

export type HoldFrame = { x: number; y: number; width: number; height: number };
/** Горизонтальная рамка меню в координатах окна: края пузыря и границы колонки диалога. */
export type HoldSlotFrame = { left: number; right: number; paneLeft: number; paneRight: number };
const GAP = 8;
/** Горизонтальный отступ колонки оверлея (paddingHorizontal ScrollView). */
const PAD_X = 12;

export function HoldOverlay({
  anchor,
  mine,
  onClose,
  bubble,
  reactions,
  actions,
  pane,
}: {
  anchor: HoldFrame | null;
  mine: boolean;
  onClose: () => void;
  /** Копия сообщения (текст выделяется). */
  bubble: React.ReactNode;
  /** Панель реакций: получает колбэк измерения высоты и горизонтальную рамку. */
  reactions: (onHeight: (h: number) => void, frame: HoldSlotFrame) => React.ReactNode;
  /** Меню действий: получает колбэк измерения высоты и горизонтальную рамку. */
  actions: (onHeight: (h: number) => void, frame: HoldSlotFrame) => React.ReactNode;
  /** Границы колонки диалога в координатах окна (без неё — всё окно). */
  pane?: { left: number; width: number } | null;
}) {
  const insets = useLayoutInsets();
  const { width: W, height: H } = useWindowDimensions();
  const [msgH, setMsgH] = React.useState(anchor?.height ?? 60);
  const [rH, setRH] = React.useState(58);
  const [aH, setAH] = React.useState(230);
  // Меню показывается СРАЗУ по якорю долгого нажатия (высота пузыря — из anchor, реакции/действия —
  // по константам-оценкам выше). Прежний гейт «показать только когда все три блока измерены» держал
  // невидимым всё меню до последнего onLayout; теперь измеренные высоты лишь уточняют расстановку.
  // Расстановку фиксируем ОДИН раз, когда измерены все три блока, и больше не меняем: иначе на границе
  // «помещается / не помещается» меню перескакивало между двумя вариантами (мерцание, нажатия мимо).
  const measured = React.useRef({ r: false, a: false, m: false });
  const lockedOrder = React.useRef<Array<'R' | 'M' | 'A'> | null>(null);
  const orderRef = React.useRef<Array<'R' | 'M' | 'A'> | null>(null);
  // Страховка: если какой-то блок не прислал размер (например, пустое меню действий), фиксируем
  // расстановку по оценкам через 700 мс — видимость от этого больше не зависит.
  React.useEffect(() => {
    const t = setTimeout(() => { if (!lockedOrder.current) lockedOrder.current = orderRef.current; }, 700);
    return () => clearTimeout(t);
  }, []);
  const onR = (h: number) => { measured.current.r = true; setRH((p) => (Math.abs(p - h) > 1 ? h : p)); };
  const onA = (h: number) => { measured.current.a = true; setAH((p) => (Math.abs(p - h) > 1 ? h : p)); };

  const topInset = insets.top + 12;
  const bottomInset = insets.bottom + 12;
  const a = anchor ?? { x: 12, y: H * 0.38, width: W - 24, height: 60 };

  const spaceAbove = a.y - topInset;
  const spaceBelow = H - bottomInset - (a.y + msgH);
  let order: Array<'R' | 'M' | 'A'>;
  if (lockedOrder.current) {
    order = lockedOrder.current;
  } else {
    if (spaceAbove >= rH + GAP) {
      if (spaceBelow >= aH + GAP) order = ['R', 'M', 'A'];
      else if (spaceAbove >= rH + aH + GAP * 2) order = ['A', 'R', 'M'];
      else order = ['R', 'M', 'A'];
    } else {
      order = ['M', 'R', 'A'];
    }
    orderRef.current = order;
    if (measured.current.r && measured.current.a && measured.current.m) lockedOrder.current = order;
  }
  const size = { R: rH, M: msgH, A: aH };
  const above = order.slice(0, order.indexOf('M')).reduce((sum, k) => sum + size[k] + GAP, 0);
  const total = order.reduce((sum, k) => sum + size[k], 0) + GAP * (order.length - 1);
  // Сообщение остаётся на своём месте, если колонка помещается; иначе сдвигаем и позволяем прокрутку.
  const desiredTop = a.y - above;
  const maxTop = Math.max(topInset, H - bottomInset - total);
  const stackTop = Math.max(topInset, Math.min(desiredTop, maxTop));

  // Горизонталь: реальные границы пузыря, зажатые в колонку диалога.
  const paneLeft = pane ? Math.max(0, pane.left) : 0;
  const paneRight = pane ? Math.min(W, pane.left + pane.width) : W;
  const innerLeft = paneLeft + PAD_X;
  const innerRight = paneRight - PAD_X;
  const bubbleW = Math.max(0, Math.min(a.width, innerRight - innerLeft));
  const bubbleLeft = Math.max(innerLeft, Math.min(a.x, innerRight - bubbleW));
  const bubbleRight = bubbleLeft + bubbleW;
  const slotFrame: HoldSlotFrame = { left: bubbleLeft, right: bubbleRight, paneLeft, paneRight };

  const parts: Record<'R' | 'M' | 'A', React.ReactNode> = {
    R: <View key="R">{reactions(onR, slotFrame)}</View>,
    M: (
      <View
        key="M"
        onLayout={(e) => { measured.current.m = true; const h = Math.round(e.nativeEvent.layout.height); setMsgH((p) => (Math.abs(p - h) > 1 ? h : p)); }}
        // Нажатие по сообщению не закрывает оверлей (иначе нельзя выделить текст); долгое нажатие по тексту — выделение.
        onStartShouldSetResponder={() => true}
        style={
          pane
            ? {
                // Копия живёт в колонке диалога, а не во всём окне: на узком экране
                // это ровно прежняя ширина (paneLeft = 0), на широком — колонка чата.
                marginLeft: paneLeft,
                width: Math.max(0, paneRight - paneLeft - PAD_X * 2),
              }
            : { alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '100%' }
        }
      >
        {bubble}
      </View>
    ),
    A: <View key="A">{actions(onA, slotFrame)}</View>,
  };

  return (
    <View style={StyleSheet.absoluteFill}>
      {/* Размытие и затемнение всего экрана; нажатие по пустому месту закрывает. */}
      <OverlayBackdrop onClose={onClose} label="Закрыть меню сообщения" />

      <ScrollView
        style={StyleSheet.absoluteFill}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingTop: stackTop, paddingBottom: bottomInset, paddingHorizontal: PAD_X, minHeight: H }}
      >
        {/* Пустые места колонки тоже закрывают оверлей, а вложенные элементы получают свои нажатия. */}
        <Pressable onPress={onClose} accessible={false} style={{ gap: GAP }}>
          <MotiView from={{ opacity: 0, translateY: 6 }} animate={{ opacity: 1, translateY: 0 }} transition={OVERLAY_CARD.spring} style={{ gap: GAP }}>
            {order.map((k) => parts[k])}
          </MotiView>
        </Pressable>
      </ScrollView>
    </View>
  );
}
