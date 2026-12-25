// 選択・ドロップされたファイル（ZIP・unitypackage・個別ファイル）から、アバターに使うファイルを取り出す
import { readUnityPackage, readZipEntries } from './avatar-archive.js';

// アバター表示に使うファイル（モデル・材質・画像）
// .prefab・.anim・FBX の .meta は、Unity 側のシェイプキーの既定値（表情パーツの表示・非表示）を読むために使う
export const RELEVANT_FILE_RE =
  /\.(vrm|glb|gltf|bin|pmx|pmd|fbx|mat|png|jpe?g|bmp|webp|tga|sph|spa|prefab|anim|fbx\.meta)$/i;

const mib = (bytes) => (bytes / 1048576).toFixed(1);

// files は File の配列。fflate は ZIP と unitypackage の展開に使う。
// onProgress(ratio, text) で全体の進み具合（0〜1）と処理中のファイルを知らせる。
// 戻り値は { path, name, guid, blob } の配列
export async function extractAvatarFiles(files, { fflate, onProgress = () => {} }) {
  const entries = [];
  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    const lower = f.name.toLowerCase();
    const progress = (done, total, name = f.name) =>
      onProgress((fi + (total ? done / total : 0)) / files.length, `${name} (${mib(done)} / ${mib(total)} MiB)`);
    const readPackage = (blob, name) =>
      readUnityPackage(
        blob,
        (path) => RELEVANT_FILE_RE.test(path),
        fflate,
        (done, total) => progress(done, total, name)
      );
    progress(0, f.size);
    if (lower.endsWith('.zip')) {
      await readZipEntries(
        f,
        (name) => !name.endsWith('/') && (/\.unitypackage$/i.test(name) || RELEVANT_FILE_RE.test(name)),
        async (relPath, blob) => {
          const path = relPath.replace(/\\/g, '/');
          const name = path.split('/').pop();
          if (/\.unitypackage$/i.test(name)) entries.push(...(await readPackage(blob, name)));
          else entries.push({ path, name, guid: '', blob });
        },
        fflate,
        (index, count, name, done, total) =>
          onProgress(
            (fi + (index + (total && index < count ? done / total : 0)) / Math.max(1, count)) / files.length,
            `${name} (${mib(done)} / ${mib(total)} MiB)`
          )
      );
    } else if (lower.endsWith('.unitypackage')) {
      entries.push(...(await readPackage(f, f.name)));
    } else if (RELEVANT_FILE_RE.test(f.name)) {
      entries.push({ path: (f.webkitRelativePath || f.name).replace(/\\/g, '/'), name: f.name, guid: '', blob: f });
    }
  }
  // 対象外のファイルで終わったり、ファイルがなかったりしても、進捗は完了（1）で終える
  onProgress(1, '');
  return entries;
}
