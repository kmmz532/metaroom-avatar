// Unity のモデル設定（.fbx.meta と .prefab）から、材質の割り当てと、初期状態で非表示のオブジェクトを読み取る
import { avatarContext } from './avatar-context.js';

const debugLog = (...args) => avatarContext.debugLog(...args);

const MASK = (1n << 64n) - 1n;
const [P1, P2, P3, P4, P5] = [
  0x9e3779b185ebca87n,
  0xc2b2ae3d27d4eb4fn,
  0x165667b19e3779f9n,
  0x85ebca77c2b2ae63n,
  0x27d4eb2f165667c5n
];
const rotate = (x, r) => ((x << r) | (x >> (64n - r))) & MASK;
const round = (acc, value) => (rotate((acc + value * P2) & MASK, 31n) * P1) & MASK;

// 文字列の xxHash64（シードは0）。Unity と同じく、符号付き64ビット整数として返す
export function xxHash64(text) {
  const bytes = new TextEncoder().encode(text);
  const view = new DataView(bytes.buffer);
  const length = bytes.length;
  let i = 0;
  let hash = P5;
  if (length >= 32) {
    let lanes = [(P1 + P2) & MASK, P2, 0n, -P1 & MASK];
    for (; i + 32 <= length; i += 32) lanes = lanes.map((v, k) => round(v, view.getBigUint64(i + k * 8, true)));
    hash = (rotate(lanes[0], 1n) + rotate(lanes[1], 7n) + rotate(lanes[2], 12n) + rotate(lanes[3], 18n)) & MASK;
    for (const lane of lanes) hash = ((hash ^ round(0n, lane)) * P1 + P4) & MASK;
  }
  hash = (hash + BigInt(length)) & MASK;
  for (; i + 8 <= length; i += 8) hash = (rotate(hash ^ round(0n, view.getBigUint64(i, true)), 27n) * P1 + P4) & MASK;
  if (i + 4 <= length) {
    hash = (rotate(hash ^ ((BigInt(view.getUint32(i, true)) * P1) & MASK), 23n) * P2 + P3) & MASK;
    i += 4;
  }
  for (; i < length; i++) hash = (rotate(hash ^ ((BigInt(bytes[i]) * P5) & MASK), 11n) * P1) & MASK;
  hash ^= hash >> 33n;
  hash = (hash * P2) & MASK;
  hash ^= hash >> 29n;
  hash = (hash * P3) & MASK;
  hash ^= hash >> 32n;
  return BigInt.asIntN(64, hash);
}

// モデル内の GameObject の fileID。path はモデルの直下からの名前を / でつないだもの
export const unityGameObjectId = (path) =>
  String(xxHash64(`Type:GameObject->//RootNode/root${path ? `/${path}` : ''}0`));

// モデル内のメッシュの fileID
export const unityMeshId = (name) => String(xxHash64(`Type:Mesh->${name}0`));

// YAML の値。日本語などは "マ" の形で書かれる
function yamlString(text) {
  const value = text.trim();
  if (value.startsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {}
  }
  return value.replace(/^'(.*)'$/, '$1');
}

// 戻り値: { materials: Map(モデル内の材質名（小文字） → .mat の GUID), inactive: 非表示の GameObject の fileID の Set,
//   meshMaterials: Map(メッシュの fileID → スロット順の .mat の GUID の配列) }
export async function readUnityModelSettings(fileEntries, target) {
  const materials = new Map();
  const inactive = new Set();
  const meshMaterials = new Map();
  const metaName = `${target.name}.meta`.toLowerCase();
  const metaEntry =
    fileEntries.find((f) => f.path === `${target.path}.meta`) ??
    (fileEntries.some((f) => f !== target && f.name === target.name)
      ? null
      : fileEntries.find((f) => f.name.toLowerCase() === metaName));
  const meta = metaEntry ? await metaEntry.blob.text() : '';
  for (const m of meta.matchAll(
    /type:\s*UnityEngine:Material\s*\r?\n\s*assembly:.*\r?\n\s*name:\s*(.+)\r?\n\s*second:\s*\{[^}]*guid:\s*([a-f0-9]{32})/g
  ))
    materials.set(yamlString(m[1]).toLowerCase(), m[2]);

  const guid = (target.guid || (meta.match(/^guid:\s*([a-f0-9]{32})/m) || [])[1] || '').toLowerCase();
  if (guid) {
    // モデルを参照するプレハブが複数あれば、変更点が最も多いもの（アバター本体）を使う
    let best = '';
    for (const f of fileEntries.filter((e) => /\.prefab$/i.test(e.name))) {
      const text = await f.blob.text();
      if (text.length > best.length && text.includes(guid)) best = text;
    }
    for (const m of best.matchAll(
      /target:\s*\{fileID:\s*(-?\d+),\s*guid:\s*([a-f0-9]{32})[^}]*\}\s*\r?\n\s*propertyPath:\s*m_IsActive\s*\r?\n\s*value:\s*(\d)/g
    )) {
      if (m[2] !== guid) continue;
      if (m[3] === '0') inactive.add(m[1]);
      else inactive.delete(m[1]);
    }
    // モデルから切り離したプレハブでは、材質がレンダラーに直接書かれる
    for (const block of best.split(/^(?=--- !u!)/m)) {
      if (!block.startsWith('--- !u!137 ')) continue;
      const mesh = block.match(/m_Mesh:\s*\{fileID:\s*(-?\d+),\s*guid:\s*([a-f0-9]{32})/);
      const list = block.match(/m_Materials:[ \t]*\r?\n((?:[ \t]*-[ \t]*\{[^}]*\}[ \t]*\r?\n)+)/);
      if (!mesh || mesh[2] !== guid || !list) continue;
      meshMaterials.set(
        mesh[1],
        [...list[1].matchAll(/\{([^}]*)\}/g)].map((m) => (m[1].match(/guid:\s*([a-f0-9]{32})/) || [])[1] ?? '')
      );
    }
  }
  debugLog('unityModel', { materials: materials.size, inactive: inactive.size, meshes: meshMaterials.size });
  return { materials, inactive, meshMaterials };
}

// プレハブでメッシュに割り当てられた .mat の GUID を、材質番号をキーとする Map で返す。
// Unity のスロットは、面の並びで材質が最初に現れた順になる
export function prefabMaterialGuids(mesh, meshMaterials) {
  const guids = meshMaterials?.get(unityMeshId(mesh.userData.originalName ?? mesh.name));
  if (!guids) return new Map();
  const groups = mesh.geometry.groups;
  const slots = Array.isArray(mesh.material) && groups.length ? new Set(groups.map((g) => g.materialIndex)) : [0];
  return new Map([...slots].map((materialIndex, slot) => [materialIndex, guids[slot]]));
}

// Unity で非表示にされているオブジェクトを隠す
export function hideInactiveObjects(model, inactive) {
  if (!inactive.size) return;
  const visit = (node, parentPath) => {
    for (const child of node.children) {
      const name = child.userData.originalName ?? child.name;
      const path = parentPath ? `${parentPath}/${name}` : name;
      if (inactive.has(unityGameObjectId(path))) {
        child.visible = false;
        debugLog('hiddenMesh', { mesh: name, reason: 'Unity で非表示' });
      } else visit(child, path);
    }
  };
  visit(model, '');
}
