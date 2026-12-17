/**
 * CellRendererComponent для FlashList с пружинным layout-переходом позиции ячейки.
 *
 * Зачем: RecyclerListView (движок FlashList) позиционирует ячейки абсолютно
 * (`position:absolute; left/top`), поэтому Reanimated-layout внутри строки
 * ничего не видит — двигается сама ячейка. FlashList отдаёт наружу
 * CellRendererComponent именно как корень ячейки (FlashListProps), и его
 * документированный контракт: прокинуть props дальше и оставить ref.
 *
 * Рециклинг: FlashList держит вью ячейки по stable id (keyExtractor), а при
 * выезде из окна переиспользует ключ под другой элемент. Чтобы не анимировать
 * «перелёт» переиспользованной ячейки, сравниваем id с последним
 * ЗАКОММИЧЕННЫМ (ref обновляется в layout-эффекте, не в рендере): смена id в
 * этом коммите отключает layout-переход на один кадр, дальше ячейка снова
 * анимируется уже как новый элемент. Данные для id берутся из замыкания
 * (dataRef списка), потому что FlashList не передаёт item в CellRendererComponent.
 */
import React from 'react';
import type { View } from 'react-native';
import Reanimated, { LinearTransition } from 'react-native-reanimated';
import { motion } from '../../theme/motion';

export interface SpringCellConfig {
  /** Выключено при reduced-motion/perf-режиме или на платформах без поддержки. */
  enabled: boolean;
  /** Стабильный id элемента по индексу (обычно keyExtractor поверх текущих данных). */
  keyOf: (index: number) => string;
}

export function createSpringCell(config: SpringCellConfig) {
  const Cell = React.forwardRef<View, any>(function SpringCell(props, ref) {
    const index = Number(props.index ?? 0);
    const id = config.keyOf(index);
    const committedId = React.useRef(id);
    const recycled = committedId.current !== id;
    React.useLayoutEffect(() => {
      committedId.current = id;
    }, [id]);
    const animate = config.enabled && !recycled;
    return (
      <Reanimated.View
        ref={ref}
        {...props}
        layout={
          animate
            ? LinearTransition.springify()
                .damping(motion.enterSpring.damping)
                .stiffness(motion.enterSpring.stiffness)
            : undefined
        }
      />
    );
  });
  Cell.displayName = 'SpringCell';
  return Cell;
}
