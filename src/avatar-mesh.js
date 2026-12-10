// メッシュの加工と、Unity 側に書かれたシェイプキー既定値の読み取り
import * as THREE from 'three';
import { avatarContext } from './avatar-context.js';
import { isExpressionMorph } from './avatar-expression-state.js';

const debugLog = (...args) => avatarContext.debugLog(...args);

// 指定した材質グループの三角形を、つながった部分ごとに分け、左右反転した位置に
// 対になる部分があるものだけを残したジオメトリを作る（頂点データは元と共有する）
export function buildSymmetricBrowGeometry(geo, materialIndices) {
  const pos = geo.attributes.position;
  if (!pos) return null;
  // FBX から読み込んだ形状は頂点番号表（インデックス）を持たないことが多い。その場合は並び順がそのまま番号になる
  const index = geo.index;
  const vertexAt = (i) => (index ? index.getX(i) : i);
  const total = index ? index.count : pos.count;
  const groups = geo.groups.length ? geo.groups : [{ start: 0, count: total, materialIndex: 0 }];
  const tris = [];
  groups.forEach((g) => {
    if (!materialIndices.includes(g.materialIndex)) return;
    for (let i = g.start; i < g.start + g.count; i += 3)
      tris.push([vertexAt(i), vertexAt(i + 1), vertexAt(i + 2), g.materialIndex]);
  });
  if (tris.length === 0) {
    debugLog('browFilter', { parts: 0, kept: 0, note: '眉の三角形なし' });
    return null;
  }
  // 同じ位置の頂点をまとめて、つながった部分を求める
  const parent = new Map();
  const find = (a) => {
    while (parent.get(a) !== a) {
      parent.set(a, parent.get(parent.get(a)));
      a = parent.get(a);
    }
    return a;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const keyOf = (v) => `${pos.getX(v).toFixed(5)},${pos.getY(v).toFixed(5)},${pos.getZ(v).toFixed(5)}`;
  tris.forEach(([a, b, c]) =>
    [a, b, c].forEach((v) => {
      const k = keyOf(v);
      if (!parent.has(k)) parent.set(k, k);
    })
  );
  tris.forEach(([a, b, c]) => {
    union(keyOf(a), keyOf(b));
    union(keyOf(b), keyOf(c));
  });
  const comps = new Map();
  tris.forEach((t) => {
    const root = find(keyOf(t[0]));
    if (!comps.has(root)) comps.set(root, { tris: [], sx: 0, sy: 0, sz: 0, n: 0, minX: Infinity, maxX: -Infinity });
    const c = comps.get(root);
    c.tris.push(t);
    for (let k = 0; k < 3; k++) {
      const x = pos.getX(t[k]);
      c.sx += x;
      c.sy += pos.getY(t[k]);
      c.sz += pos.getZ(t[k]);
      c.n++;
      c.minX = Math.min(c.minX, x);
      c.maxX = Math.max(c.maxX, x);
    }
  });
  const list = [...comps.values()].map((c) => ({ ...c, cx: c.sx / c.n, cy: c.sy / c.n, cz: c.sz / c.n }));
  if (list.length < 2) {
    debugLog('browFilter', { parts: list.length, kept: list.length, note: '分割できず' });
    return null;
  }
  const spanX = Math.max(...list.map((c) => c.maxX)) - Math.min(...list.map((c) => c.minX));
  const tol = Math.max(spanX * 0.08, 1e-4);
  // 中心線（左右の中央）は、全体の X の中央とする
  const midX = (Math.max(...list.map((c) => c.maxX)) + Math.min(...list.map((c) => c.minX))) / 2;
  const isMirror = (c, o) =>
    o !== c && Math.abs(2 * midX - o.cx - c.cx) < tol && Math.abs(o.cy - c.cy) < tol && Math.abs(o.cz - c.cz) < tol;
  const paired = list.filter((c) => list.some((o) => isMirror(c, o)));
  // 左右の対のうち、眉毛は一番大きい対。表情用の小さな記号の対は除く
  // （眉毛が複数の部品に分かれている場合に備え、最大の対の半分以上の大きさの対は残す）
  const maxTris = paired.reduce((m, c) => Math.max(m, c.tris.length), 0);
  const kept = paired.filter((c) => c.tris.length >= maxTris * 0.5);
  debugLog('browFilter', {
    parts: list.length,
    paired: paired.length,
    kept: kept.length,
    sizes: list
      .map((c) => c.tris.length)
      .sort((a, b) => b - a)
      .slice(0, 12)
  });
  if (kept.length === 0 || kept.length === list.length) return null;
  const out = new THREE.BufferGeometry();
  Object.entries(geo.attributes).forEach(([name, attr]) => out.setAttribute(name, attr));
  // シェイプキー（反映済みの既定値で形が変わる）も元と共有する
  out.morphAttributes = geo.morphAttributes;
  out.morphTargetsRelative = geo.morphTargetsRelative;
  const idx = [];
  kept.forEach((c) => c.tris.forEach((t) => idx.push(t[0], t[1], t[2])));
  out.setIndex(idx);
  out.addGroup(0, idx.length, kept[0].tris[0][3]);
  out.boundingSphere = geo.boundingSphere;
  return out;
}

// ==========================================
// Unity のシェイプキー既定値の読み取り
// VRChat 向けアバターは、表情用パーツ（怒りマークなど）をシェイプキーで隠している。
// その値は .prefab（m_BlendShapeWeights）と、既定の表情アニメーション（.anim）に書かれている
// ==========================================
export async function readUnityBlendShapeDefaults(fileEntries, targetModel) {
  const result = { byIndex: new Map(), byName: new Map(), sources: [] }; // メッシュ名 → Map(番号|名前 → 0〜1)
  const setIndex = (mesh, idx, value) => {
    if (!result.byIndex.has(mesh)) result.byIndex.set(mesh, new Map());
    result.byIndex.get(mesh).set(idx, value / 100);
  };
  const setName = (mesh, name, value) => {
    if (!result.byName.has(mesh)) result.byName.set(mesh, new Map());
    result.byName.get(mesh).set(name, value / 100);
  };

  // モデルの GUID（.unitypackage なら付いている。フォルダなら .fbx.meta から読む）
  let modelGuid = (targetModel.guid || '').toLowerCase();
  const metaEntry = fileEntries.find(
    (f) =>
      f.name.toLowerCase() === `${targetModel.name.toLowerCase()}.meta` &&
      (f.path === `${targetModel.path}.meta` || !fileEntries.some((g) => g !== f && g.name === f.name))
  );
  const idToName = new Map(); // SkinnedMeshRenderer の内部 ID → メッシュ名
  if (metaEntry) {
    const meta = await metaEntry.blob.text();
    if (!modelGuid) modelGuid = ((meta.match(/^guid:\s*([a-f0-9]{32})/m) || [])[1] || '').toLowerCase();
    // 新しい形式: internalIDToNameTable / 古い形式: fileIDToRecycleName
    for (const m of meta.matchAll(/-\s*first:\s*\r?\n\s*137:\s*(-?\d+)\s*\r?\n\s*second:\s*(.+)/g))
      idToName.set(m[1], m[2].trim());
    for (const m of meta.matchAll(/^\s*(137\d{5}):\s*(.+)$/gm)) idToName.set(m[1], m[2].trim());
  }

  // .prefab: 通常のプレハブ（SkinnedMeshRenderer に重みが直接ある）と、モデルを元にしたプレハブ（変更点として書かれる）
  let bestPrefab = null;
  let prefabsSkipped = 0;
  for (const f of fileEntries.filter((e) => /\.prefab$/i.test(e.name))) {
    const txt = await f.blob.text();
    // モデルの GUID が分かっていれば、そのモデルを参照していないプレハブ（小物・別衣装など）は解析しない。
    // 正規表現での解析は、文字列の検索よりはるかに重い
    if (modelGuid && !txt.includes(modelGuid)) {
      prefabsSkipped++;
      continue;
    }
    const weights = []; // [mesh, idx, value]
    // 変更点（m_Modifications）
    for (const m of txt.matchAll(
      /target:\s*\{fileID:\s*(-?\d+),\s*guid:\s*([a-f0-9]{32})[^}]*\}\s*\r?\n\s*propertyPath:\s*m_BlendShapeWeights\.Array\.data\[(\d+)\]\s*\r?\n\s*value:\s*([-\d.eE]+)/g
    )) {
      if (modelGuid && m[2].toLowerCase() !== modelGuid) continue;
      const mesh = idToName.get(m[1]);
      if (mesh) weights.push([mesh, Number(m[3]), Number(m[4])]);
    }
    // 直接の値（GameObject 名 → SkinnedMeshRenderer）
    const goNames = new Map();
    for (const m of txt.matchAll(/--- !u!1 &(-?\d+)[\s\S]*?m_Name:\s*(.+)/g)) goNames.set(m[1], m[2].trim());
    for (const block of txt.split(/(?=--- !u!137 &)/).filter((b) => b.startsWith('--- !u!137'))) {
      const go = (block.match(/m_GameObject:\s*\{fileID:\s*(-?\d+)/) || [])[1];
      const meshGuid = ((block.match(/m_Mesh:\s*\{[^}]*guid:\s*([a-f0-9]{32})/) || [])[1] || '').toLowerCase();
      if (modelGuid && meshGuid && meshGuid !== modelGuid) continue;
      const list = block.match(/m_BlendShapeWeights:[ \t]*\r?\n((?:[ \t]*-[ \t]+[+\d.eE-]+[ \t]*\r?\n)+)/);
      const name = goNames.get(go);
      if (!list || !name) continue;
      list[1]
        .trim()
        .split(/\r?\n/)
        .forEach((line, i) => weights.push([name, i, Number(line.replace(/^\s*-\s+/, ''))]));
    }
    const nonZero = weights.filter((w) => w[2] !== 0).length;
    if (nonZero > 0 && (!bestPrefab || nonZero > bestPrefab.nonZero)) bestPrefab = { name: f.name, weights, nonZero };
  }
  if (bestPrefab) {
    bestPrefab.weights.forEach(([mesh, idx, v]) => setIndex(mesh, idx, v));
    result.sources.push(`${bestPrefab.name}(${bestPrefab.nonZero})`);
  }

  // 既定の表情アニメーション（名前に default を含むもの）。シェイプキー名で指定されている
  const animFiles = fileEntries.filter((e) => /\.anim$/i.test(e.name) && /default/i.test(e.name));
  // 同名のアニメーションが複数あれば、モデルと同じフォルダ階層に近いものを優先する
  const modelRoot = targetModel.path.split('/').slice(0, 2).join('/');
  animFiles.sort((a, b) => (b.path.startsWith(modelRoot) ? 1 : 0) - (a.path.startsWith(modelRoot) ? 1 : 0));
  const usedAnimNames = new Set();
  for (const f of animFiles) {
    if (usedAnimNames.has(f.name)) continue;
    usedAnimNames.add(f.name);
    const txt = await f.blob.text();
    let count = 0;
    for (const block of txt.split(/\n\s*-\s*curve:/).slice(1)) {
      const attr = (block.match(/attribute:\s*blendShape\.(.+)/) || [])[1];
      if (!attr) continue;
      const path = ((block.match(/path:\s*(.*)/) || [])[1] || '').trim();
      const value = Number((block.match(/value:\s*([-\d.eE]+)/) || [])[1]);
      if (Number.isNaN(value)) continue;
      setName(path.split('/').pop(), attr.trim(), value);
      count++;
    }
    if (count) result.sources.push(`${f.name}(${count})`);
  }
  debugLog('blendShapes', { sources: result.sources, metaMeshes: idToName.size, prefabsSkipped });
  return result.sources.length ? result : null;
}
// 読み取った既定値をモデルのシェイプキーへ反映する（メッシュ名で対応付け）
export function applyBlendShapeDefaults(model, defaults) {
  let applied = 0;
  model.traverse((obj) => {
    if (!obj.isMesh || !obj.morphTargetInfluences) return;
    const byIdx = defaults.byIndex.get(obj.name);
    if (byIdx) {
      byIdx.forEach((v, i) => {
        if (i < obj.morphTargetInfluences.length) {
          obj.morphTargetInfluences[i] = v;
          applied++;
        }
      });
    }
    const byName = defaults.byName.get(obj.name);
    if (byName && obj.morphTargetDictionary) {
      byName.forEach((v, name) => {
        const i = obj.morphTargetDictionary[name];
        if (i !== undefined) {
          obj.morphTargetInfluences[i] = v;
          applied++;
        }
      });
    }
  });
  debugLog('blendShapesApplied', { applied });
}

// 重みが0のシェイプキーを捨てて GPU 転送と描画を軽くする。
// 体型調整などで重みが入っているものと、表情の切り替えに使うものだけ残す
export function pruneMorphTargets(root) {
  let removed = 0;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry || !obj.geometry.morphAttributes) return;
    const g = obj.geometry;
    const keys = Object.keys(g.morphAttributes);
    if (keys.length === 0) return;
    const influences = obj.morphTargetInfluences || [];
    const names = [];
    Object.entries(obj.morphTargetDictionary || {}).forEach(([name, i]) => {
      names[i] = name;
    });
    const keep = influences
      .map((w, i) => (Math.abs(w) > 1e-4 || isExpressionMorph(names[i] || '') ? i : -1))
      .filter((i) => i >= 0);
    const total = (g.morphAttributes[keys[0]] || []).length;
    removed += total - keep.length;
    if (keep.length === 0) {
      g.morphAttributes = {};
      obj.morphTargetInfluences = undefined;
      obj.morphTargetDictionary = undefined;
    } else {
      keys.forEach((k) => {
        g.morphAttributes[k] = keep.map((i) => g.morphAttributes[k][i]);
      });
      const dict = {};
      Object.entries(obj.morphTargetDictionary || {}).forEach(([name, i]) => {
        const ni = keep.indexOf(i);
        if (ni >= 0) dict[name] = ni;
      });
      obj.morphTargetDictionary = dict;
      obj.morphTargetInfluences = keep.map((i) => influences[i]);
    }
  });
  return removed;
}
