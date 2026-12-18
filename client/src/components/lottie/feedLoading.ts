/**
 * Единственный источник Lottie-анимации загрузки для «Ленты».
 *
 * JSON лежит в assets/lottie/feed-loading.json и рисуется через
 * lottie-react-native (LottieLoader.tsx): на native - нативно, на web - его
 * web-реализацией поверх @lottiefiles/dotlottie-react. Новых зависимостей нет.
 */
import feedLoading from '../../../assets/lottie/feed-loading.json';

export const FEED_LOADING = feedLoading;
