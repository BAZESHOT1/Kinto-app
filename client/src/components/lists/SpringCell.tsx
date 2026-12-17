/**
 * CellRendererComponent для FlashList.
 *
 * Раньше здесь жил пружинный layout-переход позиции ячейки: при вставке,
 * удалении или закреплении строки список сдвигал соседей, и Reanimated
 * `LinearTransition.springify()` переезжал их плавно. На iPhone это оказалось
 * дорого: FlashList рециклит ячейки и пересоздаёт layout-анимацию на каждую
 * смену окна и id, а сама анимация ведётся на UI-потоке поверх скролла —
 * список чатов подтормаживал даже в нативной сборке. Анимации появления и
 * layout строк списков сняты полностью: остаётся один переход на навигацию
 * экрана (slide стека / TabSlide навбара).
 *
 * Функция сохранена как совместимый passthrough: props и ref уходят в обычный
 * View, как требует контракт FlashList.
 */
import React from 'react';
import { View } from 'react-native';

export interface SpringCellConfig {
  /** Оставлено для совместимости вызовов; layout-переходов больше нет. */
  enabled: boolean;
  /** Оставлено для совместимости вызовов; ключи ячеек больше не нужны. */
  keyOf: (index: number) => string;
}

export function createSpringCell(_config: SpringCellConfig) {
  const Cell = React.forwardRef<View, any>(function SpringCell(props, ref) {
    return <View ref={ref} {...props} />;
  });
  Cell.displayName = 'SpringCell';
  return Cell;
}
