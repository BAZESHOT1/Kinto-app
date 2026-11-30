/**
 * Версия приложения Kinto.
 *
 * История: 1.4.31 → 1.5.0 (ребрендинг и KMesh_v1).
 * Берётся из package.json, чтобы подпись в приложении не расходилась с релизом.
 * В app.json дублируются version, iOS buildNumber и Android versionCode.
 */
import pkg from '../package.json';

export const APP_VERSION: string = pkg.version;
export const APP_CHANNEL = 'Release';
export const APP_VERSION_LABEL = `${APP_CHANNEL} ${APP_VERSION}`;
