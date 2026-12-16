// 読み込んだモデルを、アバターとして表示できる形に整える。
// 材質の置き換え、眉の重ね描き、表示を切り替えられるパーツの収集、大きさの正規化を行う
import * as THREE from 'three';
import { avatarContext } from './avatar-context.js';
import { NON_ALBEDO_TEX_RE, findMatInfo, findMatInfoLoose, nameTokens, texStem } from './avatar-material-match.js';
import { buildSymmetricBrowGeometry } from './avatar-mesh.js';
import { materialsOf } from './avatar-textures.js';
import { prefabMaterialGuids } from './avatar-unity.js';

const debugLog = (...args) => avatarContext.debugLog(...args);

// 箱を組み合わせた標準アバター。parts は歩行と着座のポーズに使うピボット
export function createDefaultAvatar() {
  const g = new THREE.Group();
  const skinMat = new THREE.MeshLambertMaterial({ color: 0xfde2d2 });
  const hairMat = new THREE.MeshLambertMaterial({ color: 0x334155 });
  const shirtMat = new THREE.MeshLambertMaterial({ color: 0xf8fafc });
  const pantsMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });

  // 胴体
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.48, 0.2), shirtMat);
  torso.position.y = 1.02;
  g.add(torso);

  // 頭＆髪
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.24), skinMat);
  head.position.y = 1.4;
  g.add(head);
  const hair = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.14, 0.26), hairMat);
  hair.position.y = 1.48;
  g.add(hair);

  // 肩・肘・股・膝のピボット（歩行と着座のポーズ用）
  const makeLimb = (x, y, upperLen, lowerLen, w, mat) => {
    const upper = new THREE.Group();
    upper.position.set(x, y, 0);
    const upperMesh = new THREE.Mesh(new THREE.BoxGeometry(w, upperLen, w), mat);
    upperMesh.position.y = -upperLen / 2;
    upper.add(upperMesh);
    const lower = new THREE.Group();
    lower.position.y = -upperLen;
    const lowerMesh = new THREE.Mesh(new THREE.BoxGeometry(w * 0.95, lowerLen, w * 0.95), mat);
    lowerMesh.position.y = -lowerLen / 2;
    lower.add(lowerMesh);
    upper.add(lower);
    g.add(upper);
    const tip = new THREE.Group();
    tip.position.y = -lowerLen;
    lower.add(tip);
    return { upper, lower, tip };
  };
  const leftArm = makeLimb(0.22, 1.22, 0.22, 0.22, 0.1, shirtMat);
  const rightArm = makeLimb(-0.22, 1.22, 0.22, 0.22, 0.1, shirtMat);
  for (const arm of [leftArm, rightArm]) {
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.085, 0.085), skinMat);
    hand.position.y = -0.035;
    arm.tip.add(hand);
  }
  const leftLeg = makeLimb(-0.1, 0.78, 0.38, 0.38, 0.13, pantsMat);
  const rightLeg = makeLimb(0.1, 0.78, 0.38, 0.38, 0.13, pantsMat);
  const torsoPivot = new THREE.Group();
  torsoPivot.position.y = 0.78;
  for (const part of [torso, head, hair, leftArm.upper, rightArm.upper]) {
    part.position.y -= torsoPivot.position.y;
    torsoPivot.add(part);
  }
  g.add(torsoPivot);

  const entry = (obj) => ({ bone: obj, baseQuat: obj.quaternion.clone(), axis: new THREE.Vector3(1, 0, 0) });
  const parts = {
    leftUpperArm: entry(leftArm.upper),
    rightUpperArm: entry(rightArm.upper),
    leftLowerArm: entry(leftArm.lower),
    rightLowerArm: entry(rightArm.lower),
    leftHand: leftArm.tip,
    rightHand: rightArm.tip,
    torsoPivot,
    leftUpperLeg: entry(leftLeg.upper),
    rightUpperLeg: entry(rightLeg.upper),
    leftLowerLeg: entry(leftLeg.lower),
    rightLowerLeg: entry(rightLeg.lower),
    hipY: 0.78
  };
  return { root: g, parts };
}

export const AVATAR_PART_NAME_RE =
  /hat|cap|helmet|headwear|hood|glasses|sunglasses|mask|earring|accessor|ribbon|bow|hairpin|crown|wing|tail|horn|halo|backpack|bag|scarf|coat|jacket|cape|skirt|dress|shoe|boot|glove|sock|outfit|clothing|帽子|眼鏡|メガネ|めがね|マスク|耳飾|ピアス|アクセ|リボン|髪飾|王冠|翼|羽|しっぽ|尻尾|角|バッグ|鞄|マフラー|コート|ジャケット|ケープ|スカート|ドレス|靴|ブーツ|手袋|靴下|衣装/i;

// 描画しない材質（重ね描き用メッシュで眉毛以外の部分に使う）
const HIDDEN_MATERIAL = new THREE.MeshBasicMaterial({ visible: false });

const FACE_TEX_RE = /(face|eye|lash|brow|iris|顔|目|瞳)/i;
const BROW_RE = /(brow|mayu|眉)/i;

// 法線マップのみ除外し、マスクやシェード含む全画像を候補に保持（顔・瞳系は後半へ）
export function buildTexturePool(imageEntries) {
  const nonNormal = imageEntries.filter((img) => !NON_ALBEDO_TEX_RE.test(img.name));
  const seen = new Set();
  const pool = (nonNormal.length > 0 ? nonNormal : [...imageEntries]).filter((im) => {
    if (seen.has(im.dataUrl)) return false;
    seen.add(im.dataUrl);
    return true;
  });
  return pool.sort((a, b) => (FACE_TEX_RE.test(a.name) ? 1 : 0) - (FACE_TEX_RE.test(b.name) ? 1 : 0));
}

// 輪郭線・涙など、通常時は描かない材質か判定する。隠す理由を返す
function hiddenMaterialReason(mName) {
  // 輪郭線用の材質は隠す。ただし「EyebrowOutline」のように眉や目の線画は残す
  if (/outline/i.test(mName) && !/(brow|mayu|eye|lash|眉|目)/i.test(mName)) return '輪郭線';
  // 涙は表情で表示を切り替える部位のため、通常時は隠す
  if (/(tear|namida|涙)/i.test(mName)) return '涙（表情用）';
  return null;
}

// 不透明の材質ではテクスチャのアルファ（マスク用途が多い）を無視する。
// .mat から判定できない場合は、モデル側の透過設定（アルファマップ等）を使う
function decideRenderMode(oldMat, mName, meshNameLower, matInfo) {
  let renderMode = matInfo ? matInfo.renderMode : null;
  const smallCutoff = matInfo && matInfo.cutoff != null && matInfo.cutoff < 0.05;
  // 名前に Transparent / Alpha を含み、モデル側でも透過指定（アルファマップ等）がある材質は半透明で描く。
  // 表情の記号（怒りマークなど）を透明度で出し入れする材質が多く、不透明で描くと常に見えてしまう
  if ((oldMat.transparent || oldMat.alphaMap || smallCutoff) && /(transparent|alpha)/i.test(mName))
    renderMode = 'transparent';
  // .mat の切り抜き値が既定の0.5から小さく変えてある材質（髪など）は、透明部分を使う設定とみなして切り抜く。
  // 不透明で描くと、画像の透明な領域に残っている色（模様など）が見えてしまう
  if (renderMode !== 'transparent' && smallCutoff) renderMode = 'cutout';
  if (!renderMode) {
    if (oldMat.transparent || oldMat.alphaMap || /transparent/i.test(mName)) renderMode = 'transparent';
    // 眉毛・睫毛はふちが半透明の画像が多く、切り抜くと細い線ごと消えるため半透明で描く
    else if (/(lash|brow|mayu|matsuge|まつ|眉)/i.test(mName + ' ' + meshNameLower)) renderMode = 'transparent';
    else renderMode = 'opaque';
  }
  return renderMode;
}

// 確かな対応が見つからない場合に、材質名・メッシュ名と画像名の一致度から最も近い画像を選ぶ
function guessTextureByName(mName, meshNameLower, pool) {
  const names = mName + ' ' + meshNameLower;
  const isFaceMat = /(face|skin|head|brow|lash|eye|iris|mouth|cheek|顔|肌|目|瞳)/i.test(names);
  const isHairMat = /(hair|\bears?\b|kemomimi|tail|髪|耳|尻尾)/i.test(names);
  const matTokens = nameTokens(names);
  let bestEntry = null;
  let bestScore = -999;
  for (const cand of pool) {
    const cName = cand.name.toLowerCase();
    let score = 0;
    // マテリアル名・メッシュ名と共通する語が多い画像を優先する
    const candTokens = nameTokens(cName);
    for (const t of matTokens) {
      if (candTokens.some((c) => c === t || (t.length >= 4 && (c.includes(t) || t.includes(c))))) score += 15;
    }
    if (isFaceMat && /(face|skin|head|eye|iris|顔|肌|目)/i.test(cName)) score += 30;
    if (!isFaceMat && FACE_TEX_RE.test(cName)) score -= 50;
    if (isHairMat && /(hair|髪|耳)/i.test(cName)) score += 25;
    if (!isFaceMat && !isHairMat && /(cloth|costume|wear|body|main|tex|albedo|base|服|衣装)/i.test(cName)) score += 20;
    if (score > bestScore) {
      bestScore = score;
      bestEntry = cand;
    }
  }
  return bestEntry;
}

// 材質に貼る画像を決める。優先順は .mat → モデル内参照 → 類似名の .mat → 名前からの推定
function resolveMaterialTexture(oldMat, mName, meshNameLower, matInfo, ctx) {
  const { imageEntries, unityMatTexGuidMap, texturePool } = ctx;
  const fromEntry = (entry, source) => ({
    texture: ctx.textures.get(entry.dataUrl),
    name: entry.name,
    source,
    browSolid: false
  });

  if (matInfo) {
    const found = imageEntries.find((im) => im.guid && im.guid.toLowerCase() === matInfo.guid);
    if (found) return fromEntry(found, '.mat');
  }
  // モデル内の参照は、読み込んだ画像と実際に結び付いたときだけ使う。
  // FBX 内部の仮名（base_color_texture など）で画像が見つからない場合は使わない
  const mapImage = oldMat.map && oldMat.map.image;
  const byData = mapImage ? imageEntries.find((im) => im.dataUrl === mapImage.src) : null;
  if (oldMat.map && (byData || (mapImage && mapImage.src && mapImage.src.startsWith('data:')))) {
    const texture = oldMat.map;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = ctx.anisotropy;
    return {
      texture,
      name: byData ? byData.name : texture.name || '埋め込み画像',
      source: 'モデル内参照',
      browSolid: false
    };
  }
  // 眉毛は形状そのものが眉の形をしていることが多い。確かな画像がない場合に別の画像を推定で
  // 貼ると模様が出るため、画像を使わず濃い色で塗る
  if (BROW_RE.test(mName)) return { texture: null, name: '', source: '単色（眉）', browSolid: true };
  // 名前の一部が共通する .mat を探す（例: Hair_Outline → Hair）
  if (!matInfo) {
    const loose = findMatInfoLoose(unityMatTexGuidMap, mName);
    if (loose) {
      const found = imageEntries.find((im) => im.guid && im.guid.toLowerCase() === loose.info.guid);
      if (found) return fromEntry(found, `.mat 類似(${loose.name})`);
    }
  }
  const guessed = texturePool.length > 0 ? guessTextureByName(mName, meshNameLower, texturePool) : null;
  if (guessed) return fromEntry(guessed, '名前から推定');
  return { texture: null, name: '', source: 'なし', browSolid: false };
}

// アニメ調のアバターは陰影を強く付けない方が元の見た目に近く、計算も軽い Lambert を使う
function createAvatarMaterial(oldMat, tex, matInfo, renderMode) {
  const tint = matInfo ? matInfo.color : null;
  const mat = new THREE.MeshLambertMaterial({
    map: tex.texture,
    color: tex.browSolid
      ? 0x3f3a3a
      : tint
        ? new THREE.Color().setRGB(tint[0], tint[1], tint[2], THREE.SRGBColorSpace)
        : 0xffffff,
    // .mat で裏面カリングが指定されていれば片面描画にする（描画負荷が半分になる）
    side:
      matInfo && matInfo.cull === 2
        ? THREE.FrontSide
        : matInfo && matInfo.cull === 1
          ? THREE.BackSide
          : THREE.DoubleSide,
    // Unity の切り抜き値を使う。0 でも完全に透明な画素は描かない
    alphaTest:
      renderMode === 'cutout'
        ? THREE.MathUtils.clamp(matInfo?.cutoff ?? 0.5, 1e-6, 1)
        : renderMode === 'transparent'
          ? 0.01
          : 0,
    // 切り抜きの縁のギザギザを、アンチエイリアスで滑らかにする
    alphaToCoverage: renderMode === 'cutout',
    transparent: renderMode === 'transparent',
    opacity: renderMode === 'transparent' ? (matInfo?.opacity ?? 1) : 1,
    depthWrite: renderMode !== 'transparent'
  });
  mat.name = oldMat.name;
  return mat;
}

function logMaterialConversion(obj, oldMat, matInfo, tex, renderMode, ctx) {
  // 記録する内容の組み立て自体が重いため、デバッグ時以外は何もしない
  if (!ctx.debug) return;
  debugLog('material', {
    mesh: obj.name,
    material: oldMat.name,
    originalType: oldMat.type,
    originalColor: oldMat.color ? '#' + oldMat.color.getHexString() : null,
    originalOpacity: oldMat.opacity,
    originalTransparent: oldMat.transparent,
    originalAlphaTest: oldMat.alphaTest,
    originalMaps: ['map', 'alphaMap', 'emissiveMap', 'specularMap', 'normalMap', 'bumpMap', 'aoMap']
      .filter((k) => oldMat[k])
      .map(
        (k) =>
          `${k}=${oldMat[k].name || (oldMat[k].image && oldMat[k].image.src ? oldMat[k].image.src.slice(0, 40) : '?')}`
      ),
    matFile: matInfo
      ? {
          guid: matInfo.guid,
          renderMode: matInfo.renderMode,
          cull: matInfo.cull,
          cutoff: matInfo.cutoff,
          color: matInfo.color
        }
      : null,
    texture: tex.name || null,
    textureSource: tex.source,
    renderMode,
    tint: matInfo ? matInfo.color : null
  });
}

// 顔・髪以外のパーツは衣装テクスチャ切替ボタンの対象に登録する。
// 切替候補は、元のテクスチャと語幹が同じカラーバリエーションだけに絞る
function registerClothVariants(mat, texName, mName, meshNameLower, ctx) {
  const isFaceOrHair = /(face|skin|head|brow|lash|eye|iris|hair|\bears?\b|顔|肌|目|瞳|髪|耳)/i.test(
    mName + ' ' + meshNameLower
  );
  if (isFaceOrHair || !texName) return;
  const stem = texStem(texName);
  const variants = ctx.texturePool.filter((im) => stem.length >= 3 && texStem(im.name) === stem);
  if (variants.length < 2) return;
  const startIndex = Math.max(
    0,
    variants.findIndex((im) => im.name === texName)
  );
  ctx.clothTargets.push({ mat, variants, index: startIndex });
}

// 1つの材質を、アバター表示用の材質へ置き換える
function convertAvatarMaterial(obj, oldMat, ctx, matGuid) {
  if (!oldMat) return oldMat;
  const mName = (oldMat.name || '').toLowerCase();
  const meshNameLower = (obj.name || '').toLowerCase();
  const hiddenReason = hiddenMaterialReason(mName);
  if (hiddenReason) {
    debugLog('hiddenMaterial', { mesh: obj.name, material: oldMat.name, reason: hiddenReason });
    oldMat.visible = false;
    return oldMat;
  }
  // Unity の .mat があればそれを正とし、なければモデル内のテクスチャ参照を使う。
  // プレハブでの割り当てが分かれば、名前の照合より優先する
  const assigned = matGuid && [...ctx.unityMatTexGuidMap.values()].find((v) => v.matGuid === matGuid);
  const matInfo = assigned || findMatInfo(ctx.unityMatTexGuidMap, mName);
  // VRM でもモデル内参照の色空間と異方性フィルタを設定するため、先に画像を決める
  const tex = resolveMaterialTexture(oldMat, mName, meshNameLower, matInfo, ctx);
  if (ctx.vrmInstance) {
    if (oldMat.emissive) oldMat.emissiveIntensity = Math.min(oldMat.emissiveIntensity || 0, 0.25);
    return oldMat;
  }
  const renderMode = decideRenderMode(oldMat, mName, meshNameLower, matInfo);
  const mat = createAvatarMaterial(oldMat, tex, matInfo, renderMode);
  logMaterialConversion(obj, oldMat, matInfo, tex, renderMode, ctx);
  registerClothVariants(mat, tex.name, mName, meshNameLower, ctx);
  return mat;
}

// 透け眉: 眉毛の材質を、前髪に隠れても薄く見えるよう重ね描きする複製を作る。
// 顔と同じメッシュに入っている場合は、眉毛以外の材質を描かない複製を重ねる
function createBrowOverlay(obj) {
  const isBrowMat = (m) => m && m.visible !== false && m !== HIDDEN_MATERIAL && BROW_RE.test(m.name || '');
  const isMulti = Array.isArray(obj.material);
  const matList = isMulti ? obj.material : [obj.material];
  const singleBrowMesh = !isMulti && BROW_RE.test((obj.name || '').toLowerCase());
  if (!matList.some(isBrowMat) && !singleBrowMesh) return null;

  const overlayMat = (m) => {
    if (!(isBrowMat(m) || singleBrowMesh)) return HIDDEN_MATERIAL;
    const c = m.clone();
    c.transparent = true;
    c.opacity = 0.55;
    c.depthWrite = false;
    c.depthFunc = THREE.AlwaysDepth;
    return c;
  };
  const overlay = obj.clone();
  // 複製した眉のモーフも、表情を駆動する元メッシュと同じ重みを使う
  overlay.morphTargetInfluences = obj.morphTargetInfluences;
  overlay.material = isMulti ? obj.material.map(overlayMat) : overlayMat(obj.material);
  // 眉の材質に含まれる表情用の記号（「＊」など）は Unity では表情設定で隠れているため、
  // 左右で対になっている部分（眉毛）だけを重ね描きする
  const browGeo = buildSymmetricBrowGeometry(
    obj.geometry,
    isMulti ? obj.material.map((m, i) => (isBrowMat(m) ? i : -1)).filter((i) => i >= 0) : [0]
  );
  if (browGeo) overlay.geometry = browGeo;
  overlay.renderOrder = 10;
  overlay.userData.isBrowOverlay = true;
  return overlay;
}

// 輪郭線メッシュ非表示＆頂点カラー除去（VRM 以外）＆マテリアル自動紐づけ。
// ctx: { imageEntries, unityMatTexGuidMap, meshMaterials, vrmInstance, texturePool, textures, anisotropy, debug, clothTargets }
// clothTargets には、衣装テクスチャを切り替えられる材質を追加する。
// 眉の重ね描きは、走査中に子を追加すると traverse が追加分も辿るため、追加せずに一覧で返す
export function prepareAvatarMeshes(model, ctx) {
  const browQueue = [];
  model.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.frustumCulled = false;
    if (/(collider|effect|particle|shadowplane|outline)/i.test(obj.name || '')) {
      debugLog('hiddenMesh', { mesh: obj.name, reason: '名前による除外' });
      obj.visible = false;
      return;
    }
    // VRM は元の材質をそのまま使う。頂点カラーで塗る材質から色を消すと真っ黒になるため残す
    if (!ctx.vrmInstance) obj.geometry?.deleteAttribute('color');
    const matGuids = prefabMaterialGuids(obj, ctx.meshMaterials);
    obj.material = Array.isArray(obj.material)
      ? obj.material.map((m, i) => convertAvatarMaterial(obj, m, ctx, matGuids.get(i)))
      : convertAvatarMaterial(obj, obj.material, ctx, matGuids.get(0));
    const overlay = createBrowOverlay(obj);
    if (overlay) browQueue.push({ source: obj, overlay });
  });
  return browQueue;
}

export function logAvatarMeshes(model) {
  const list = [];
  model.traverse((o) => {
    if (!o.isMesh) return;
    const mats = materialsOf(o)
      .map((m) => m.name)
      .join('+');
    const morph = o.morphTargetDictionary ? Object.keys(o.morphTargetDictionary).length : 0;
    list.push(`${o.name}${o.visible ? '' : '(非表示)'}[${mats}]${morph ? ' morph' + morph : ''}`);
  });
  debugLog('meshes', { list });
}

function avatarNodeKey(node, model) {
  const path = [];
  for (let current = node; current && current !== model; current = current.parent) {
    const siblings = current.parent ? current.parent.children.filter((child) => child.name === current.name) : [];
    path.unshift(`${current.name || current.type}[${siblings.indexOf(current)}]`);
  }
  return path.join('/');
}

// 表示を切り替えられるパーツの一覧を返す。saved は保存してあった [{ key, visible }]
export function collectAvatarParts(model, saved = null) {
  const candidates = [];
  const groupedNodes = new Set();
  const addCandidate = (target, key, label) => {
    if (!target.visible || candidates.some((candidate) => candidate.key === key || candidate.target === target)) return;
    candidates.push({ target, key, label: label || target.name || '名前なしパーツ' });
  };
  const hasVisibleMesh = (node) => {
    let found = false;
    node.traverse((child) => {
      if (child.isMesh && child.visible && !child.userData.isBrowOverlay) found = true;
    });
    return found;
  };

  model.traverse((node) => {
    if (!node.name || !AVATAR_PART_NAME_RE.test(node.name) || !node.visible || !hasVisibleMesh(node)) return;
    for (let parent = node.parent; parent && parent !== model; parent = parent.parent) {
      if (groupedNodes.has(parent)) return;
    }
    groupedNodes.add(node);
    addCandidate(node, `node:${avatarNodeKey(node, model)}`, node.name);
  });

  let meshIndex = 0;
  model.traverse((node) => {
    if (!node.isMesh || !node.visible || node.userData.isBrowOverlay) return;
    const index = meshIndex++;
    for (let parent = node.parent; parent && parent !== model; parent = parent.parent) {
      if (groupedNodes.has(parent)) return;
    }
    const nodeKey = avatarNodeKey(node, model);
    addCandidate(node, `mesh:${nodeKey}`, node.name || `メッシュ ${index + 1}`);

    if (!Array.isArray(node.material) || node.material.length < 2) return;
    node.material = node.material.map((material) => material.clone());
    node.material.forEach((material, materialIndex) => {
      const materialLabel = material.name || `材質 ${materialIndex + 1}`;
      addCandidate(
        material,
        `material:${nodeKey}:${materialIndex}`,
        `${node.name || `メッシュ ${index + 1}`} / ${materialLabel}`
      );
    });
  });

  const labelCounts = new Map();
  const parts = candidates.map(({ target, key, label }) => {
    const count = (labelCounts.get(label) || 0) + 1;
    labelCounts.set(label, count);
    return { target, key, label: count === 1 ? label : `${label} (${count})` };
  });
  if (saved) {
    const visible = new Map(saved.map((s) => [s.key, s.visible]));
    for (const part of parts) {
      if (typeof visible.get(part.key) === 'boolean') part.target.visible = visible.get(part.key);
    }
  }
  return parts;
}

// SkinnedMeshのボーン変形を含めた実際のワールド表示サイズから身長 AVATAR_HEIGHT・足元Y=0へ正規化
export const AVATAR_HEIGHT = 1.56;
export function normalizeAvatarSize(wrapper, model) {
  wrapper.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(wrapper);
  if (box.isEmpty()) return;
  const size = new THREE.Vector3();
  box.getSize(size);
  model.scale.multiplyScalar(AVATAR_HEIGHT / Math.max(size.y, 0.01));
  wrapper.updateMatrixWorld(true);

  const box2 = new THREE.Box3().setFromObject(wrapper);
  const center = new THREE.Vector3();
  box2.getCenter(center);
  model.position.x -= center.x;
  model.position.z -= center.z;
  model.position.y -= box2.min.y;
  wrapper.updateMatrixWorld(true);
}

// 着座時の腰の沈み量を求めるため、股関節の高さを記録する
export function recordHipHeight(bones) {
  if (!bones) return;
  if (bones.leftUpperLeg) {
    const hp = new THREE.Vector3();
    bones.leftUpperLeg.bone.getWorldPosition(hp);
    bones.hipY = hp.y;
  } else {
    bones.hipY = AVATAR_HEIGHT * 0.5;
  }
}

// 頭の下にある髪の揺れものの基準を頭にする
export function centerVrmHairSprings(vrm) {
  const manager = vrm?.springBoneManager;
  const head = vrm?.humanoid?.getRawBoneNode('head');
  if (!manager || !head) return;

  const hairName = /hair|bangs?|fringe|髪/i;
  const updated = [];
  for (const joint of manager.joints) {
    if (joint.center) continue;
    let bone = joint.bone;
    let isHair = false;
    for (; bone && bone !== head; bone = bone.parent) {
      if (hairName.test(bone.name)) isHair = true;
    }
    if (bone === head && isHair) {
      // 基準が未指定の髪は頭を基準にして、移動の慣性で顔に向かって流れ込むのを抑える
      joint.center = head;
      updated.push(joint.bone.name);
    }
  }
  if (updated.length) manager.reset();
  debugLog('hairSpringCenter', { updated });
}
