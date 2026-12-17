import * as THREE from 'three';
import { avatarContext } from './avatar-context.js';

const debugLog = (...args) => avatarContext.debugLog(...args);

// ==========================================
// ボーン名の読み取り
// ツールごとに名前の付け方が違うため、接頭辞を外して単語に分け、左右と部位を読み取る。
//   Unity Humanoid / VRChat: UpperArm_L, LowerArm_L, Hand_L, UpperLeg_L, LowerLeg_L, Spine, Chest, Neck, Head
//   Mixamo:   mixamorig:LeftArm, LeftForeArm, LeftHand, LeftUpLeg, LeftLeg（すね）, Spine1（胸）
//   VRoid:    J_Bip_L_UpperArm, J_Bip_L_LowerArm, J_Bip_C_Chest
//   Rigify:   DEF-upper_arm.L, DEF-forearm.L, DEF-thigh.L, DEF-shin.L
//   Unreal:   upperarm_l, lowerarm_l, thigh_l, calf_l, spine_01, neck_01
//   3ds Max Biped: Bip01 L UpperArm, Bip01 L Forearm, Bip01 L Thigh, Bip01 L Calf
//   Character Creator: CC_Base_L_Upperarm, CC_Base_L_Forearm, CC_Base_L_Thigh, CC_Base_L_Calf
//   MMD:      左腕, 左ひじ, 左手首, 左足, 左ひざ, 上半身, 上半身2, 首, 頭
// ==========================================
const BONE_PREFIX =
  /^(mixamorig\d*[:_]|j_bip_[clr]_|j_bip_|j_adj_|def[-_]|org[-_]|cc_base_|valvebiped\.|bip0?1[\s_]*|armature[|:])/i;
function classifyBone(name) {
  let rest = name.replace(BONE_PREFIX, '');
  let side = null;
  if (/左/.test(rest)) side = 'L';
  else if (/右/.test(rest)) side = 'R';
  rest = rest.replace(/[左右]/g, '');
  // VRoid の J_Bip_L_ / J_Bip_R_ は接頭辞に左右が入っている
  const vroid = /^j_bip_([lr])_/i.exec(name);
  if (vroid) side = vroid[1].toUpperCase();
  const tokens = rest
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_.\-:|]+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase());
  const words = [];
  tokens.forEach((t) => {
    if (t === 'l' || t === 'left') side = side || 'L';
    else if (t === 'r' || t === 'right') side = side || 'R';
    else words.push(t);
  });
  return { side, key: words.join('') };
}
// 部位ごとの呼び名。完全に一致するものだけを使い、ねじり補助（twist）や IK などのボーンは対象にしない
const BONE_PARTS = {
  upperArm: ['upperarm', 'arm', 'uparm', '腕'],
  lowerArm: ['lowerarm', 'forearm', 'elbow', 'arm2', 'ひじ'],
  hand: ['hand', 'wrist', '手首'],
  upperLeg: ['upperleg', 'upleg', 'thigh', '足'],
  lowerLeg: ['lowerleg', 'calf', 'shin', 'knee', 'leg2', 'ひざ'],
  spine: ['spine', 'spine0', 'spine00', 'spine01', '上半身'],
  chest: ['chest', 'upperchest', 'spine1', 'spine02', '上半身2'],
  neck: ['neck', 'neck1', 'neck01', '首'],
  head: ['head', '頭']
};
// 「leg」だけの名前は、Mixamo のように太ももが「upleg」のモデルではすね、それ以外では太ももとみなす
function boneKeyToPart(key, hasUpLeg) {
  if (key === 'leg') return hasUpLeg ? 'lowerLeg' : 'upperLeg';
  return Object.keys(BONE_PARTS).find((part) => BONE_PARTS[part].includes(key)) || null;
}
// 指の種類（3ds Max Biped は Finger0 が親指、Finger1 が人差し指）
export const FINGER_KINDS = ['thumb', 'index', 'middle', 'ring', 'little', 'other'];
function fingerKind(name) {
  const n = name.toLowerCase();
  if (/thumb|親指|finger0/.test(n)) return 'thumb';
  if (/index|人差|人指|finger1/.test(n)) return 'index';
  if (/middle|中指|finger2/.test(n)) return 'middle';
  if (/ring|薬指|finger3/.test(n)) return 'ring';
  if (/little|pinky|小指|finger4/.test(n)) return 'little';
  return 'other';
}

// 自然なAポーズ（腕下ろし）適用＆歩行用ボーン抽出
export function setupNaturalPoseAndBones(root, vrm = null) {
  root.updateMatrixWorld(true);
  const bones = [];
  root.traverse((obj) => {
    if (obj.isBone) bones.push(obj);
  });
  if (bones.length === 0 && !vrm) return null;

  // VRM はヒューマノイド定義の正規化ボーンを使う（軸がモデル間で揃っている）
  const vrmBone = (name) => (vrm && vrm.humanoid ? vrm.humanoid.getNormalizedBoneNode(name) : null);
  // ボーン名から部位と左右を読み取って探す（classifyBone）。見つからなければ従来の名前のパターンで探す
  const hasUpLeg = bones.some((b) => classifyBone(b.name).key === 'upleg');
  const byPart = (part, side) =>
    bones.find((b) => {
      const info = classifyBone(b.name);
      return info.side === side && boneKeyToPart(info.key, hasUpLeg) === part;
    }) || null;
  const findBone = (part, side, vrmName, patterns = []) => {
    if (vrm) return vrmBone(vrmName);
    const found = bones.find((b) => b.userData.sharedHumanoid === vrmName) || byPart(part, side);
    if (found) return found;
    for (const p of patterns) {
      const match = bones.find((b) => p.test(b.name));
      if (match) return match;
    }
    return null;
  };

  const leftUpperArm = findBone('upperArm', 'L', 'leftUpperArm', [/left.*upper.*arm/i, /upperarm_l/i]);
  const rightUpperArm = findBone('upperArm', 'R', 'rightUpperArm', [/right.*upper.*arm/i, /upperarm_r/i]);
  const leftLowerArm = findBone('lowerArm', 'L', 'leftLowerArm', [/left.*(lower.*arm|forearm)/i, /lowerarm_l/i]);
  const rightLowerArm = findBone('lowerArm', 'R', 'rightLowerArm', [/right.*(lower.*arm|forearm)/i, /lowerarm_r/i]);
  const leftUpperLeg = findBone('upperLeg', 'L', 'leftUpperLeg', [/left.*(upper.*leg|thigh)/i, /upperleg_l/i]);
  const rightUpperLeg = findBone('upperLeg', 'R', 'rightUpperLeg', [/right.*(upper.*leg|thigh)/i, /upperleg_r/i]);
  const leftLowerLeg = findBone('lowerLeg', 'L', 'leftLowerLeg', [/left.*(lower.*leg|calf|shin)/i, /lowerleg_l/i]);
  const rightLowerLeg = findBone('lowerLeg', 'R', 'rightLowerLeg', [/right.*(lower.*leg|calf|shin)/i, /lowerleg_r/i]);

  // 背骨と胸（走るときに上体を前へ傾ける）
  const spine = findBone('spine', null, 'spine');
  const chest = findBone('chest', null, 'chest');
  // 首と頭（カメラの向きに顔を向ける）
  const neck = findBone('neck', null, 'neck');
  const head = findBone('head', null, 'head');
  // 手首（拾う動作で指を握る、エモートで手のひらの向きを合わせる）。
  // 名前で見つからなければ、前腕の子のボーンを手首とみなす
  const childJoint = (b) => (b ? nextJoint(b) : null);
  const rightHand = findBone('hand', 'R', 'rightHand') || childJoint(rightLowerArm);
  const leftHand = findBone('hand', 'L', 'leftHand') || childJoint(leftLowerArm);
  debugLog(
    'rig',
    Object.fromEntries(
      Object.entries({
        spine,
        chest,
        neck,
        head,
        rightHand,
        leftUpperArm,
        rightUpperArm,
        leftUpperLeg,
        rightUpperLeg
      }).map(([k, b]) => [k, b ? b.name : 'なし'])
    )
  );

  // Tポーズ（横向き腕）を検出して体側へ自然に下げる
  const relaxArm = (armBone, lowerArmBone) => {
    if (!armBone || !armBone.parent) return;
    const childTarget = lowerArmBone || armBone.children.find((c) => c.isBone) || armBone.children[0];
    if (!childTarget) return;

    armBone.updateWorldMatrix(true, false);
    childTarget.updateWorldMatrix(true, false);

    const pStart = new THREE.Vector3().setFromMatrixPosition(armBone.matrixWorld);
    const pEnd = new THREE.Vector3().setFromMatrixPosition(childTarget.matrixWorld);
    const curDirWorld = pEnd.clone().sub(pStart);
    if (curDirWorld.lengthSq() < 1e-6) return;
    curDirWorld.normalize();

    const sideSign = curDirWorld.x >= 0 ? 1 : -1;
    if (Math.abs(curDirWorld.y) < 0.65) {
      const desiredWorld = new THREE.Vector3(sideSign * 0.3, -0.94, 0.06).normalize();
      const parentWorldQuat = new THREE.Quaternion();
      armBone.parent.getWorldQuaternion(parentWorldQuat);
      const invParent = parentWorldQuat.clone().invert();

      const curLocal = curDirWorld.clone().applyQuaternion(invParent).normalize();
      const desLocal = desiredWorld.clone().applyQuaternion(invParent).normalize();
      const deltaQ = new THREE.Quaternion().setFromUnitVectors(curLocal, desLocal);
      armBone.quaternion.premultiply(deltaQ);
      armBone.updateMatrixWorld(true);
    }
  };

  relaxArm(leftUpperArm, leftLowerArm);
  relaxArm(rightUpperArm, rightLowerArm);
  // 指の曲げ方は、腕を下ろした後の姿勢で求める（T ポーズのままでは手のひらの向きを推定できない）
  const fingersOf = (hand) => (hand ? collectFingerBones(hand, [leftUpperLeg, rightUpperLeg]) : []);
  const leftFingers = fingersOf(leftHand);
  const rightFingers = fingersOf(rightHand);

  // 基準姿勢と、体の左右方向の軸を親ボーン空間へ変換したものを保存する。
  // ボーンのローカル軸はモデルごとに異なるため、ローカルX軸で回すと腕が横に振れる。
  const parentQ = new THREE.Quaternion();
  const storeBase = (b) => {
    if (!b) return null;
    b.parent.getWorldQuaternion(parentQ);
    // アバター空間（ラッパー）の +X（体の左右方向）を親ボーン空間へ
    const axis = new THREE.Vector3(1, 0, 0).applyQuaternion(parentQ.invert()).normalize();
    return { bone: b, baseQuat: b.quaternion.clone(), axis };
  };
  return {
    leftUpperArm: storeBase(leftUpperArm),
    rightUpperArm: storeBase(rightUpperArm),
    leftLowerArm: storeBase(leftLowerArm),
    rightLowerArm: storeBase(rightLowerArm),
    leftUpperLeg: storeBase(leftUpperLeg),
    rightUpperLeg: storeBase(rightUpperLeg),
    leftLowerLeg: storeBase(leftLowerLeg),
    rightLowerLeg: storeBase(rightLowerLeg),
    spine: storeBase(spine),
    leftFingers,
    rightFingers,
    neck: neck ? { bone: neck, baseQuat: neck.quaternion.clone() } : null,
    head: head && head !== neck ? { bone: head, baseQuat: head.quaternion.clone() } : null,
    // 腕を任意の方向へ向けるとき（エモート）に、前腕の向きを求めるのに使う
    leftHand,
    rightHand,
    leftPalm: palmInHandSpace(leftHand, [leftUpperLeg, rightUpperLeg]),
    rightPalm: palmInHandSpace(rightHand, [leftUpperLeg, rightUpperLeg]),
    chest: chest && chest !== spine ? storeBase(chest) : null,
    hipY: 0
  };
}

// 手首より先のボーン（指）を集め、指を曲げる回転軸を求める。
// 指の向き（ボーンから子ボーンへ）と手のひらの向きの外積を軸にすると、指先が手のひら側へ曲がる。
// 腕を下ろした姿勢では手のひらは体の中心（左右の脚の付け根の中点）を向くとみなす
// 手のひらが向く方向（世界座標）。人差し指と小指の付け根から手の面を求め、親指がある側を手のひら側とする。
// 指の名前が分からなければ、腕を下ろした姿勢で手のひらが体の中心（左右の脚の付け根の中点）を向くとみなす
const isJoint = (o) => o.isBone || o.type === 'Object3D';
// 子のボーンのうち、いちばん離れた位置にあるもの。
// FBXLoader は複数のメッシュが使うボーンの直下に、同じ位置の補助ボーンを追加するため、最初の子を使うと向きが求まらない
const _jointPos = new THREE.Vector3();
const _childPos = new THREE.Vector3();
function nextJoint(bone) {
  bone.getWorldPosition(_jointPos);
  let best = null;
  let bestD = 1e-10;
  bone.children.forEach((c) => {
    if (!isJoint(c)) return;
    const d = c.getWorldPosition(_childPos).distanceToSquared(_jointPos);
    if (d > bestD) {
      bestD = d;
      best = c;
    }
  });
  return best;
}
function palmNormal(hand, legBones) {
  const handPos = hand.getWorldPosition(new THREE.Vector3());
  const tipOf = (root) => {
    let o = root;
    for (let next = nextJoint(o); next; next = nextJoint(o)) o = next;
    return o.getWorldPosition(new THREE.Vector3()).sub(handPos);
  };
  const roots = hand.children.filter(isJoint);
  const byName = (re) => roots.find((r) => re.test(r.name));
  const index = byName(/index|人差|人指/i);
  const little = byName(/little|pinky|小指/i);
  const thumb = byName(/thumb|親指/i);
  if (index && little && thumb) {
    const a = index.getWorldPosition(new THREE.Vector3()).sub(handPos);
    const b = little.getWorldPosition(new THREE.Vector3()).sub(handPos);
    const palm = new THREE.Vector3().crossVectors(a, b);
    if (palm.lengthSq() > 1e-12) {
      palm.normalize();
      if (tipOf(thumb).dot(palm) < 0) palm.negate();
      return { palm, method: 'palm' };
    }
  }
  const center = new THREE.Vector3();
  const legs = legBones.filter(Boolean);
  legs.forEach((l) => center.add(l.getWorldPosition(new THREE.Vector3())));
  if (legs.length) center.divideScalar(legs.length);
  const palm = center.sub(handPos).setY(0);
  if (palm.lengthSq() < 1e-8) palm.set(1, 0, 0);
  return { palm: palm.normalize(), method: 'body' };
}
// 手のひらの向きを、手首のボーンの座標系で保存する（エモートで手のひらの向きを合わせるのに使う）
function palmInHandSpace(hand, legBones) {
  if (!hand) return null;
  hand.updateWorldMatrix(true, true);
  // 左右反転を含む階層でも正しく変換できるよう、クォータニオンではなく行列で戻す
  const inv = hand.matrixWorld.clone().invert();
  return palmNormal(hand, legBones).palm.transformDirection(inv);
}
// 手首より先のボーン（指）を集め、指を曲げる回転軸を求める。
// 指の向きと手のひらの向きの外積を軸にすると、指先が手のひら側へ曲がる
function collectFingerBones(hand, legBones) {
  const fingers = [];
  const pos = new THREE.Vector3();
  const childPos = new THREE.Vector3();
  hand.updateWorldMatrix(true, true);
  const { palm, method } = palmNormal(hand, legBones);
  // 小指から人差し指への向き。指を開く向きを決めるのに使う
  const rootOf = (kind) => hand.children.find((b) => isJoint(b) && fingerKind(b.name) === kind);
  const [index, little] = [rootOf('index'), rootOf('little')];
  const across = new THREE.Vector3();
  if (index && little) index.getWorldPosition(across).sub(little.getWorldPosition(childPos));
  hand.traverse((b) => {
    // 手に付いたアクセサリーのメッシュなどは除く（VRM の正規化ボーンは Object3D）
    if (b === hand || !isJoint(b)) return;
    const child = nextJoint(b);
    b.getWorldPosition(pos);
    // 先端のボーンは子がないため、親から自分への向きを使う
    const dir = child
      ? child.getWorldPosition(childPos).sub(pos)
      : pos.clone().sub(b.parent.getWorldPosition(childPos));
    if (dir.lengthSq() < 1e-10) return;
    dir.normalize();
    // 指の向きを手のひら側へ倒す回転の軸
    const axisWorld = new THREE.Vector3().crossVectors(dir, palm);
    if (axisWorld.lengthSq() < 1e-6) return;
    // 親の座標系へ行列で戻す。親が左右反転していれば回転の向きも逆になるため、軸を反転する
    const parentM = b.parent.matrixWorld;
    const axis = axisWorld.normalize().transformDirection(parentM.clone().invert());
    if (parentM.determinant() < 0) axis.negate();
    const finger = fingerKind(b.name);
    // 指を開く回転の軸。正の回転で中指から離れる向き（中指と親指は人差し指の側）に動く
    const opens =
      new THREE.Vector3().crossVectors(palm, dir).dot(across) * (finger === 'ring' || finger === 'little' ? -1 : 1);
    const spread = palm.clone().transformDirection(parentM.clone().invert());
    if (parentM.determinant() < 0 !== opens < 0) spread.negate();
    let segment = 0;
    for (let p = b.parent; p && p !== hand; p = p.parent) if (fingers.some((f) => f.bone === p)) segment++;
    fingers.push({
      bone: b,
      baseQuat: b.quaternion.clone(),
      axis,
      spread,
      finger,
      segment
    });
  });
  debugLog('fingers', { hand: hand.name, method, bones: fingers.map((f) => f.bone.name) });
  if (fingers.length === 0) console.warn('指のボーンが見つかりません', hand.name);
  return fingers;
}
