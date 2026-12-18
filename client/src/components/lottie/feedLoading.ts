/**
 * Совместимость: раньше «Лента» использовала собственный feed-loading.json.
 * Теперь везде играет единая анимация Kinto (loading-kinto.json), поэтому
 * старый экспорт просто указывает на неё - импорты не ломаются, а второй
 * Lottie-JSON не попадает в бандл.
 */
import { LOADING_KINTO } from './loadingKinto';

export const FEED_LOADING = LOADING_KINTO;
