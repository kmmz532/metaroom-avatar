import * as THREE from 'three';
import { VRMHumanoid } from '@pixiv/three-vrm';
import { FINGER_KINDS, setupNaturalPoseAndBones } from './avatar-bones.js';

const required = [
  'hips',
  'spine',
  'head',
  'leftUpperArm',
  'leftLowerArm',
  'leftHand',
  'rightUpperArm',
  'rightLowerArm',
  'rightHand',
  'leftUpperLeg',
  'leftLowerLeg',
  'leftFoot',
  'rightUpperLeg',
  'rightLowerLeg',
  'rightFoot'
];
const names = new Set([
  ...required,
  'chest',
  'upperChest',
  'neck',
  'leftEye',
  'rightEye',
  'jaw',
  'leftToes',
  'rightToes',
  'leftShoulder',
  'rightShoulder'
]);
for (const side of ['left', 'right']) {
  for (const finger of ['Index', 'Middle', 'Ring', 'Little'])
    for (const joint of ['Proximal', 'Intermediate', 'Distal']) names.add(side + finger + joint);
  for (const joint of ['Metacarpal', 'Proximal', 'Distal']) names.add(side + 'Thumb' + joint);
}

// A shared GLB contains the raw rest skeleton, not a live VRM runtime.
export function createSharedVrmRig(root) {
  let model = null;
  root.traverse((o) => {
    if (o.userData.sharedVrmModel === 1 && !model) model = o;
  });
  if (!model) return null;
  const humanBones = {};
  let duplicate = false;
  model.traverse((o) => {
    const name = o.userData.sharedHumanoid;
    if (!names.has(name)) return;
    if (humanBones[name]) {
      duplicate = true;
      return;
    }
    humanBones[name] = { node: o };
  });
  if (duplicate || required.some((name) => !humanBones[name])) return null;
  const parent = model.parent;
  const position = model.position.clone(),
    rotation = model.quaternion.clone(),
    scale = model.scale.clone();
  let humanoid;
  // Recreate the normalized rig in original model space, before avatar sizing and VRM0 orientation.
  try {
    model.removeFromParent();
    model.position.set(0, 0, 0);
    model.quaternion.identity();
    model.scale.setScalar(1);
    model.updateMatrixWorld(true);
    humanoid = new VRMHumanoid(humanBones);
  } finally {
    model.position.copy(position);
    model.quaternion.copy(rotation);
    model.scale.copy(scale);
    parent?.add(model);
    root.updateMatrixWorld(true);
  }
  model.add(humanoid.normalizedHumanBonesRoot);
  root.updateMatrixWorld(true);
  const rig = setupNaturalPoseAndBones(model, { humanoid });
  if (rig?.leftUpperLeg) rig.hipY = rig.leftUpperLeg.bone.getWorldPosition(new THREE.Vector3()).y;
  humanoid.update();
  return { rig, humanoid };
}

const POSE_JOINTS = [
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
  'leftUpperLeg',
  'rightUpperLeg',
  'leftLowerLeg',
  'rightLowerLeg',
  'spine',
  'chest',
  'neck',
  'head'
];
export function readSharedPoseRig(root) {
  let data = null;
  const bones = new Map(),
    duplicate = new Set();
  root.traverse((node) => {
    if (node.userData.sharedPoseRig?.version === 1) data = node.userData.sharedPoseRig;
    const id = node.userData.sharedPoseBoneId;
    if (node.isMesh || !Number.isInteger(id) || id < 1 || id > 10000) return;
    if (bones.has(id)) duplicate.add(id);
    else bones.set(id, node);
  });
  if (!data) return null;
  for (const id of duplicate) bones.delete(id);
  const vec = (v, n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
  const direction = (v) => (vec(v, 3) ? new THREE.Vector3().fromArray(v).normalize() : null);
  const joint = (value, axisRequired = true) => {
    const bone = bones.get(value?.id);
    if (!bone || !vec(value.base, 4) || !value.base.some((v) => v !== 0)) return null;
    const axis = direction(value.axis);
    if (axisRequired && (!axis || axis.lengthSq() < 0.5)) return null;
    return {
      bone,
      baseQuat: new THREE.Quaternion().fromArray(value.base).normalize(),
      axis
    };
  };
  const rig = {};
  for (const key of POSE_JOINTS) rig[key] = joint(data.joints?.[key], key !== 'head' && key !== 'neck');
  rig.torsoPivot = bones.get(data.torsoPivot) || null;
  rig.leftHand = bones.get(data.leftHand) || null;
  rig.rightHand = bones.get(data.rightHand) || null;
  rig.leftPalm = direction(data.leftPalm);
  rig.rightPalm = direction(data.rightPalm);
  const fingers = (list) =>
    (Array.isArray(list) ? list.slice(0, 128) : []).flatMap((value) => {
      const entry = joint(value);
      const spread = direction(value?.spread);
      if (!entry || !spread || !FINGER_KINDS.includes(value.finger) || !Number.isInteger(value.segment)) return [];
      return { ...entry, spread, finger: value.finger, segment: value.segment };
    });
  rig.leftFingers = fingers(data.leftFingers);
  rig.rightFingers = fingers(data.rightFingers);
  rig.hipY = Number.isFinite(data.hipY) ? Math.max(0, Math.min(3, data.hipY)) : 0.8;
  // Avoid silently selecting another same-named head if metadata is incomplete.
  if (data.joints?.head && !rig.head) console.warn('Shared head bone missing from exported skin');
  return rig;
}
