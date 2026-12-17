import * as THREE from 'three';
import { setupNaturalPoseAndBones } from './avatar-bones.js';
import { measureAvatar } from './avatar-bounds.js';
import { createSharedVrmRig, readSharedPoseRig } from './avatar-rig.js';

// 共有された衣装テクスチャは data URL だけを受け付ける（外部への読み込みをさせない）
export const SAFE_IMAGE_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
const textureLoader = new THREE.TextureLoader();

// 受け取ったアバター（AvatarPool から借りた ref）を表示できる形に整える。
// ボーンの対応、着せ替えパーツ、衣装の切り替え候補、高さを ref に書き込み、
// ref.actor（動かすときの親）を用意する。createController(ref) で表情などの制御を作る
export function prepareRemoteAvatar(ref, { createController } = {}) {
  let sharedRig = null;
  try {
    sharedRig = createSharedVrmRig(ref.root);
  } catch (error) {
    console.warn('Shared VRM rig reconstruction failed', error);
  }
  ref.rig = sharedRig?.rig || readSharedPoseRig(ref.root) || setupNaturalPoseAndBones(ref.root);
  ref.humanoid = sharedRig?.humanoid || null;
  if (ref.rig) {
    if (!ref.rig.hipY && ref.rig.leftUpperLeg)
      ref.rig.hipY = ref.rig.leftUpperLeg.bone.getWorldPosition(new THREE.Vector3()).y;
    ref.actor = new THREE.Group();
    ref.actor.add(ref.root);
    const release = ref.release;
    ref.release = () => {
      ref.actor.removeFromParent();
      release();
    };
  }
  ref.animatedMaterials = new Set();
  ref.root.traverse((o) => {
    for (const m of [].concat(o.material || []))
      if (m.isMToonMaterial && typeof m.update === 'function') ref.animatedMaterials.add(m);
  });
  ref.height = Math.max(0.1, measureAvatar(ref.root).getSize(new THREE.Vector3()).y);
  // 着せ替えパーツ（共有時に番号を付けた物）。表示状態は相手の状態に合わせて切り替える
  ref.partNodes = new Map();
  ref.root.traverse((o) => {
    if (Number.isInteger(o.userData.sharedPart)) ref.partNodes.set(o.userData.sharedPart, o);
  });
  ref.hiddenParts = '';
  // 衣装テクスチャの切り替え候補（共有時に data URL で入れた物）。
  // 同じモデルを使う参加者どうしでマテリアルを共有しているため、切り替える物だけ参加者ごとに複製する
  ref.clothTargets = new Map();
  const ownMaterials = new Map();
  const own = (m) => {
    const index = m?.userData?.sharedClothVariant;
    const images = m?.userData?.sharedClothImages;
    if (!Number.isInteger(index) || !Array.isArray(images) || images.length > 16) return m;
    if (!images.every((u) => typeof u === 'string' && SAFE_IMAGE_URL.test(u))) return m;
    if (!ownMaterials.has(m)) {
      const copy = m.clone();
      if (copy.isMToonMaterial && typeof copy.update === 'function') ref.animatedMaterials.add(copy);
      ownMaterials.set(m, copy);
      if (!ref.clothTargets.has(index)) ref.clothTargets.set(index, { materials: new Set(), images, textures: [] });
      ref.clothTargets.get(index).materials.add(copy);
    }
    return ownMaterials.get(m);
  };
  ref.root.traverse((o) => {
    if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map(own) : own(o.material);
  });
  ref.clothMaterials = [...ownMaterials.values()];
  if (ref.clothMaterials.length) {
    const release = ref.release;
    ref.release = () => {
      for (const texture of ref.clothTextures || []) texture.dispose();
      for (const material of ref.clothMaterials) material.dispose();
      ref.clothMaterials = [];
      ref.clothTextures = null;
      return release.call(ref);
    };
  }
  ref.clothKey = '';
  ref.root.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = false;
      o.receiveShadow = false;
    }
  });
  if (createController) ref.controller = createController(ref);
  return ref;
}

// 衣装テクスチャを切り替える。indices は切り替え候補の番号ごとの、選んだ画像の番号
export function applyClothVariants(ref, indices) {
  for (const [target, entry] of ref.clothTargets) {
    const index = indices[target];
    if (!Number.isInteger(index) || index >= entry.images.length) continue;
    let texture = entry.textures[index];
    if (!texture) {
      const base = [...entry.materials][0].map;
      texture = entry.textures[index] = textureLoader.load(entry.images[index]);
      if (base) {
        texture.colorSpace = base.colorSpace;
        texture.flipY = base.flipY;
        texture.wrapS = base.wrapS;
        texture.wrapT = base.wrapT;
        texture.repeat.copy(base.repeat);
        texture.offset.copy(base.offset);
      }
      (ref.clothTextures ??= new Set()).add(texture);
    }
    for (const m of entry.materials) {
      m.map = texture;
      m.needsUpdate = true;
    }
  }
}
