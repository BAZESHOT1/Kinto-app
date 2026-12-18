/**
 * AuthScreen — иммерсивная оболочка всех экранов входа/регистрации/восстановления.
 *
 * Слои: спокойный фон темы (AuthBackground) → безопасные отступы и клавиатура →
 * центрированная стеклянная карточка с пружинным входом. Логотип и словесный
 * знак входят раньше карточки, поля внутри карточки собираются stagger'ом
 * (AuthReveal). Всё уважает reduced-motion и режим «Скорость».
 *
 * Ритм (react-native-design): вертикальная шкала 8/12/16/20/24 от токенов темы,
 * один акцент на экран, заголовок карточки — единственный heading, брендовая
 * подпись мельче и с трекингом (иерархия вместо двух равных заголовков).
 *
 * Это чистая презентация: никаких запросов и навигации, только слот children.
 */
import React from 'react';
import {
  KeyboardAvoidingView as RNKeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { KeyboardAvoidingView as KCKeyboardAvoidingView } from 'react-native-keyboard-controller';
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
} from 'react-native-reanimated';
import { useTheme } from '../../theme/useTheme';
import { useLayoutInsets } from '../../theme/useLayoutInsets';
import { useBodyBackground } from '../../theme/useBodyBackground';
import { useEffectiveReduceMotion } from '../../theme/perf';
import { APP_VERSION_LABEL } from '../../version';
import { AuthBackground } from './AuthBackground';
import { AuthLogo } from './AuthLogo';
import { authMotion, authSpring } from './authMotion';

/** На native клавиатуру ведёт keyboard-controller (как в чатах), на web — RN. */
const Avoider: React.ComponentType<any> =
  Platform.OS === 'web' ? RNKeyboardAvoidingView : KCKeyboardAvoidingView;

export function AuthScreen({
  children,
  maxWidth = 440,
  brand = true,
  footer,
  cardStyle,
  contentContainerStyle,
}: {
  children: React.ReactNode;
  maxWidth?: number;
  /** Показывать знак и имя Kinto над карточкой. */
  brand?: boolean;
  /** Дополнительная строка под карточкой (ссылки, подсказки). */
  footer?: React.ReactNode;
  cardStyle?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const reduced = useEffectiveReduceMotion();
  const insets = useLayoutInsets();
  const { width, height } = useWindowDimensions();
  const compact = width < 480;
  const short = height < 720;
  useBodyBackground();

  const card = useSharedValue(reduced ? 1 : 0);
  const brandP = useSharedValue(reduced ? 1 : 0);

  React.useEffect(() => {
    if (reduced) {
      card.value = 1;
      brandP.value = 1;
      return;
    }
    // Движение — пружиной; бренд входит первым и «передаёт» дыхание карточке.
    brandP.value = withSpring(1, authSpring(authMotion.springs.logo));
    card.value = withDelay(authMotion.cardDelayMs, withSpring(1, authSpring(authMotion.springs.card)));
  }, [brandP, card, reduced]);

  const cardAnim = useAnimatedStyle(() => ({
    opacity: card.value,
    transform: [{ translateY: (1 - card.value) * 20 }, { scale: 0.985 + 0.015 * card.value }],
  }));
  const brandAnim = useAnimatedStyle(() => ({
    opacity: brandP.value,
    transform: [{ translateY: (1 - brandP.value) * 8 }],
  }));

  const cardBg = theme.dark ? 'rgba(17,17,25,0.78)' : 'rgba(255,255,255,0.9)';
  const cardBorder = theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(16,24,40,0.07)';
  const sheen = theme.dark ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.9)';

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      <AuthBackground />

      <Avoider style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          style={styles.root}
          contentContainerStyle={[
            styles.scroll,
            {
              // На низком экране центрирование обрезало бы верх карточки: прижимаем к началу.
              justifyContent: short ? 'flex-start' : 'center',
              paddingTop: insets.top + (compact ? 20 : short ? 26 : 40),
              paddingBottom: insets.bottom + (compact ? 20 : 32),
              paddingHorizontal: compact ? 16 : 24,
            },
            contentContainerStyle,
          ]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.center, { maxWidth }]}>
            {brand ? (
              <Reanimated.View style={[styles.brand, brandAnim]}>
                <AuthLogo size={compact ? 56 : 64} />
                {/* Брендовая подпись, не заголовок: heading один — заголовок карточки.
                    Знак уже озвучен как «Kinto», подпись из дерева доступности убираем. */}
                <Text
                  accessible={false}
                  importantForAccessibility="no"
                  style={[styles.wordmark, { color: theme.textPrimary }]}
                >
                  KINTO
                </Text>
              </Reanimated.View>
            ) : null}

            <Reanimated.View
              style={[
                styles.card,
                theme.shadow,
                { backgroundColor: cardBg, borderColor: cardBorder },
                cardAnim,
                cardStyle,
              ]}
            >
              {/* Верхняя световая кромка стекла. */}
              <View pointerEvents="none" style={styles.sheenWrap}>
                <View style={[styles.sheen, { backgroundColor: sheen }]} />
              </View>
              <View style={{ padding: compact ? 16 : 22 }}>{children}</View>
            </Reanimated.View>

            {footer ? <View style={styles.footer}>{footer}</View> : null}

            <Text style={[styles.version, { color: theme.textDisabled, marginTop: footer ? 10 : 18 }]}>
              {APP_VERSION_LABEL}
            </Text>
          </View>
        </ScrollView>
      </Avoider>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flexGrow: 1, justifyContent: 'center' },
  center: { width: '100%', alignSelf: 'center' },
  brand: { alignItems: 'center', marginBottom: 20 },
  wordmark: {
    marginTop: 12,
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 6.4,
    // Оптическая компенсация трекинга после последней буквы.
    paddingLeft: 6.4,
  },
  card: { width: '100%', borderRadius: 24, borderWidth: 1 },
  sheenWrap: { position: 'absolute', top: 0, left: '12%', right: '12%', height: 1, alignItems: 'center' },
  sheen: { width: '100%', height: 1 },
  footer: { alignItems: 'center', marginTop: 18 },
  version: {
    fontSize: 10.5,
    textAlign: 'center',
    letterSpacing: 0.3,
    fontVariant: ['tabular-nums'],
  },
});
