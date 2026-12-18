/**
 * Текст с кликабельными ссылками для описаний, подписей и других мест, где
 * нужен обычный Text (без подсветки поиска и упоминаний). Логика распознавания
 * и открытия общая — utils/linkify: свои домены открываются в приложении,
 * http:// спрашивает подтверждение.
 */
import React from 'react';
import { Text, type StyleProp, type TextStyle } from 'react-native';
import { useTheme } from '../theme/useTheme';
import { linkify, openLinkSafely } from '../utils/linkify';

export function LinkedText({
  text,
  style,
  linkStyle,
  numberOfLines,
  selectable,
}: {
  text: string;
  style?: StyleProp<TextStyle>;
  /** Дополнительный стиль ссылки поверх акцентного цвета с подчёркиванием. */
  linkStyle?: StyleProp<TextStyle>;
  numberOfLines?: number;
  selectable?: boolean;
}) {
  const theme = useTheme();
  const segments = linkify(text);
  return (
    <Text style={style} numberOfLines={numberOfLines} selectable={selectable}>
      {segments.map((seg, i) =>
        seg.type === 'link' ? (
          <Text
            key={i}
            onPress={() => openLinkSafely(seg.url)}
            accessibilityRole="link"
            accessibilityLabel={`Открыть ссылку ${seg.text}`}
            style={[{ color: theme.accent, textDecorationLine: 'underline' }, linkStyle]}
          >
            {seg.text}
          </Text>
        ) : (
          <React.Fragment key={i}>{seg.text}</React.Fragment>
        ),
      )}
    </Text>
  );
}
