import { Platform } from 'react-native';
import type { PickedFile } from '../file';

/** Выбор нескольких файлов: web — <input type=file multiple>, мобильные — системный пикер. */
export async function pickFiles(accept: string[], multiple = true): Promise<PickedFile[]> {
  if (Platform.OS === 'web') {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = multiple;
      input.accept = accept.join(',');
      input.onchange = async () => {
        const out: PickedFile[] = [];
        for (const f of Array.from(input.files ?? [])) {
          out.push({ name: f.name, mime: f.type || 'application/octet-stream', bytes: new Uint8Array(await f.arrayBuffer()) });
        }
        resolve(out);
      };
      input.oncancel = () => resolve([]);
      input.click();
    });
  }
  const DocumentPicker = await import('expo-document-picker');
  const FS = await import('expo-file-system');
  const { fromB64 } = await import('../../crypto/core');
  const res = await DocumentPicker.getDocumentAsync({ multiple, copyToCacheDirectory: true, type: '*/*' });
  if (res.canceled) return [];
  const out: PickedFile[] = [];
  for (const a of res.assets) {
    const b64 = await FS.readAsStringAsync(a.uri, { encoding: FS.EncodingType.Base64 });
    out.push({ name: a.name, mime: a.mimeType ?? 'application/octet-stream', bytes: fromB64(b64) });
  }
  return out;
}
