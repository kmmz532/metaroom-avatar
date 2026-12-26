// 揺れもの（VRM のスプリングボーン）を、アプリ内の移動に合わせて安定させる
import * as THREE from 'three';

const HAIR_NAME = /hair|bangs?|fringe|髪/i;
const MAX_STEP = 0.05; // 1回に進める時間の上限（秒）。処理が止まった直後に大きく跳ねるのを防ぐ
const TELEPORT = 0.5; // 1回の更新でこれより大きく動いたら瞬間移動とみなし、髪に伝えない（m）
const SWAY = 0.035; // 歩き続けたときに、髪の骨1本が曲がる角度のおよその上限（ラジアン）
const MAX_SWAY_SPEED = 0.3; // 髪に伝わる水平の速さの上限（m/s）
const TURN_RATE = 0.12; // 頭の向きの変化のうち、髪に伝える割合

// 曲がる角度は、およそ「速さ × 減衰 ÷ ばねの強さ」になる。
// ばねの弱い髪が折れ曲がらないように、伝える速さの上限を揺れものの設定から決める
function swaySpeed({ stiffness, dragForce }) {
  const speed = (SWAY * stiffness) / Math.max(dragForce, 0.05);
  return Math.round(Math.min(speed, MAX_SWAY_SPEED) * 100) / 100;
}

// 速いほど頭打ちになる。遅い動きは、ほぼそのまま伝わる
const soften = (speed, limit) => (limit > 0 ? limit * Math.tanh(speed / limit) : 0);

// 髪の揺れの基準。頭の動きのうち、髪に伝える分だけ遅れて付いていく。
// 頭そのものを基準にすると歩いても回っても揺れず、基準を置かないと走る・飛び降りる・振り向く動きで揺れすぎる
function createHairAnchor(head, speed) {
  const anchor = new THREE.Object3D();
  anchor.matrixAutoUpdate = false;
  anchor.userData.springHead = head;
  // three-vrm は center の行列を Proxy で包んで変更を検出し、骨ごとに Proxy 越しに読むため遅い。
  // この行列を変えるのは follow だけなので、逆行列をここで用意し、Proxy を作らせない
  const inverse = new THREE.Matrix4();
  anchor.userData.inverseCacheProxy = { inverse, revert() {} };
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const lastPosition = new THREE.Vector3();
  const lastRotation = new THREE.Quaternion();
  head.matrixWorld.decompose(lastPosition, lastRotation, scale);
  const move = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const still = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  const step = new THREE.Matrix4();
  const follow = (dt) => {
    head.matrixWorld.decompose(position, rotation, scale);
    move.subVectors(position, lastPosition);
    turn.copy(rotation).multiply(lastRotation.invert());
    if (move.length() <= TELEPORT) {
      const flat = Math.hypot(move.x, move.z);
      const keep = flat > 1e-9 ? 1 - (soften(flat / dt, speed) * dt) / flat : 1;
      move.set(move.x * keep, move.y - soften(move.y / dt, speed / 2) * dt, move.z * keep);
      turn.slerp(still, TURN_RATE);
    }
    // 平行移動してから、今の頭の位置を中心に回す
    matrix.premultiply(step.makeTranslation(move.sub(position)));
    matrix.premultiply(step.makeRotationFromQuaternion(turn));
    matrix.premultiply(step.makeTranslation(position));
    anchor.matrixWorld.copy(matrix);
    inverse.copy(matrix).invert();
    lastPosition.copy(position);
    lastRotation.copy(rotation);
  };
  // 髪の揺れを初期化するときに、頭の今の位置から追い直す
  const sync = () => head.matrixWorld.decompose(lastPosition, lastRotation, scale);
  return { anchor, follow, sync };
}

// manager: VRMSpringBoneManager、root: 揺れものを含むモデル、heads: 髪の骨 → 頭（1つのモデルに1つ）の Map
export function stabilizeSprings(manager, root, heads = new Map()) {
  root.updateWorldMatrix(true, true);
  const anchors = new Map();
  for (const joint of manager.joints) {
    const head = heads.get(joint);
    if (!head) continue;
    const speed = swaySpeed(joint.settings);
    if (!anchors.has(speed)) anchors.set(speed, createHairAnchor(head, speed));
    joint.center = anchors.get(speed).anchor;
  }
  const update = manager.update.bind(manager);
  manager.update = (delta) => {
    if (!(delta > 0)) return;
    const dt = Math.min(delta, MAX_STEP);
    // three-vrm は骨の長さを親と子の位置から求める。子の位置が前の姿勢のままだと、
    // 着地や着席で急に動いたときに長さを誤り、髪が跳ね上がるため、先に全体の位置をそろえる
    root.updateWorldMatrix(true, true);
    for (const { follow } of anchors.values()) follow(dt);
    update(dt);
  };
  const reset = manager.reset.bind(manager);
  manager.reset = () => {
    // 基準を追い直さないと、次の更新で移動した分がまとめて髪に伝わり、跳ね上がる
    root.updateWorldMatrix(true, true);
    for (const { sync } of anchors.values()) sync();
    reset();
  };
  manager.reset();
}

// 読み込んだ VRM の揺れものを安定させる。基準が指定されていない、頭の下の髪が対象
export function stabilizeVrmSprings(vrm) {
  const manager = vrm?.springBoneManager;
  if (!manager) return;
  const head = vrm.humanoid?.getRawBoneNode('head');
  const heads = new Map();
  for (const joint of manager.joints) {
    if (joint.center || !head) continue;
    let isHair = false;
    let bone = joint.bone;
    for (; bone && bone !== head; bone = bone.parent) isHair ||= HAIR_NAME.test(bone.name);
    if (bone === head && isHair) heads.set(joint, head);
  }
  stabilizeSprings(manager, vrm.scene, heads);
}
