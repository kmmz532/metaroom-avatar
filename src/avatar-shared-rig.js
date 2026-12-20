import { EXPRESSION_PARTS, EXPRESSION_PRESETS, expressionTargets } from './avatar-expression-state.js';

// Portable VRM semantics: annotate raw render bones and morph bindings, not runtime objects.
// Capture model-local transforms before any frame animation or spring simulation.
let sharedRestTransforms = new WeakMap();
export function captureSharedRestPose(root) {
  sharedRestTransforms = new WeakMap();
  root.traverse((node) =>
    sharedRestTransforms.set(node, {
      position: node.position.clone(),
      quaternion: node.quaternion.clone(),
      scale: node.scale.clone(),
      morph: node.morphTargetInfluences?.slice()
    })
  );
}
// avatar は表示中のアバター（{ root, vrm, rig }）。source が avatar.root でなければ何もしない
export function annotateSharedVrm(source, target, avatar) {
  const { root: currentAvatarRoot, vrm: currentVrm, rig } = avatar;
  if (source !== currentAvatarRoot) return;
  const src = [],
    dst = [];
  source.traverse((o) => src.push(o));
  target.traverse((o) => dst.push(o));
  const map = new Map(src.map((o, i) => [o, dst[i]]));
  for (const [original, node] of map) {
    const rest = sharedRestTransforms.get(original);
    if (rest) {
      node.position.copy(rest.position);
      node.quaternion.copy(rest.quaternion);
      node.scale.copy(rest.scale);
      node.updateMatrix();
      if (rest.morph && node.morphTargetInfluences?.length === rest.morph.length)
        node.morphTargetInfluences = rest.morph.slice();
    }
  }
  target.position.set(0, 0, 0);
  target.rotation.set(0, 0, 0);
  for (const [id, bindings] of expressionTargets) {
    if (!Array.isArray(bindings)) continue;
    for (const b of bindings) {
      const node = map.get(b.mesh);
      if (!node?.morphTargetInfluences) continue;
      node.morphTargetInfluences[b.index] = b.base;
      (node.userData.sharedExpressions ??= []).push({ id, index: b.index, base: b.base, weight: 1 });
    }
  }
  target.userData.sharedExpressionSchema = 1;
  for (const [original, node] of map) {
    if (original.isMesh && node.morphTargetInfluences)
      node.userData.sharedMorphWeights = node.morphTargetInfluences.slice();
  }
  for (const [original, node] of map) {
    if (original.userData.isBrowOverlay) node.userData.isBrowOverlay = true;
  }
  if (!currentVrm) {
    // The exact FBX rig chosen at import time must survive glTF renaming
    // (FBX can contain several distinct bones with the same name).
    annotateSharedPoseRig(target, map, rig);
    return;
  }
  const humanoid = currentVrm.humanoid;
  const model = map.get(currentVrm.scene);
  if (model && humanoid) {
    model.userData.sharedVrmModel = 1;
    for (const [name, bone] of Object.entries(humanoid.humanBones)) {
      const node = map.get(bone.node),
        rest = humanoid.rawRestPose[name];
      if (!node) continue;
      node.userData.sharedHumanoid = name;
      if (rest?.position) node.position.fromArray(rest.position);
      if (rest?.rotation) node.quaternion.fromArray(rest.rotation);
      node.updateMatrix();
    }
    // The recipient reconstructs a fresh normalized rig rather than exporting animated helpers.
    map.get(humanoid.normalizedHumanBonesRoot)?.removeFromParent();
  }
  if (!model) return;
  const definitions = [];
  for (const p of [...EXPRESSION_PRESETS, ...EXPRESSION_PARTS]) {
    const expression = currentVrm.expressionManager?.getExpression(p.vrm);
    if (!expression) continue;
    definitions.push({
      id: p.id,
      name: p.vrm,
      binary: expression.isBinary,
      blink: expression.overrideBlink,
      mouth: expression.overrideMouth,
      look: expression.overrideLookAt
    });
    // three-vrm 3.1.5 stores its binds in _binds.
    for (const bind of expression.binds ?? expression._binds ?? []) {
      if (bind.material && bind.type === 'color') shareFade(p.id, bind, map);
      if (!Number.isInteger(bind.index)) continue;
      for (const mesh of bind.primitives || []) {
        const node = map.get(mesh);
        if (!node?.morphTargetInfluences || bind.index < 0 || bind.index >= node.morphTargetInfluences.length) continue;
        node.morphTargetInfluences[bind.index] = 0;
        (node.userData.sharedExpressions ??= []).push({
          id: p.id,
          index: bind.index,
          weight: Number.isFinite(bind.weight) ? bind.weight : 1
        });
      }
    }
  }
  for (const node of map.values())
    if (node.isMesh && node.morphTargetInfluences)
      node.userData.sharedMorphWeights = node.morphTargetInfluences.slice();
  model.userData.sharedVrmExpressions = definitions;
  annotateSharedSprings(currentVrm, model, map);
}
// 表情で材質の不透明度を変える指定（照れなど、普段は透明な部品）を、その材質を使うメッシュに書き込む
function shareFade(id, { material, targetAlpha, _state }, map) {
  const base = _state?.alpha?.initialValue ?? material.opacity;
  if (!material.transparent || !Number.isFinite(targetAlpha) || targetAlpha === base) return;
  for (const [original, node] of map)
    if (original.isMesh && original.material === material)
      (node.userData.sharedExpressionFades ??= []).push({ id, base, target: targetAlpha });
}
function annotateSharedSprings(vrm, model, map) {
  const manager = vrm.springBoneManager;
  if (!manager) return;
  let next = 1;
  const idFor = (original) => {
    const node = map.get(original);
    if (!node) return null;
    return (node.userData.sharedSpringId ??= next++);
  };
  const colliders = [],
    colliderIds = new Map(),
    joints = [];
  for (const joint of manager.joints) {
    const bone = idFor(joint.bone);
    if (bone === null) continue;
    const groups = [];
    for (const group of joint.colliderGroups) {
      const ids = [];
      for (const collider of group.colliders) {
        if (!colliderIds.has(collider)) {
          const parent = idFor(collider.parent),
            shape = collider.shape;
          if (parent === null || !['sphere', 'capsule'].includes(shape.type)) continue;
          const id = colliders.length;
          colliderIds.set(collider, id);
          colliders.push({
            parent,
            type: shape.type,
            offset: shape.offset.toArray(),
            tail: shape.tail?.toArray(),
            radius: shape.radius,
            inside: shape.inside,
            position: collider.position.toArray(),
            rotation: collider.quaternion.toArray(),
            scale: collider.scale.toArray()
          });
        }
        ids.push(colliderIds.get(collider));
      }
      groups.push(ids);
    }
    const { hitRadius, stiffness, gravityPower, gravityDir, dragForce } = joint.settings;
    joints.push({
      bone,
      child: idFor(joint.child),
      center: idFor(joint.center),
      hair: idFor(joint.center?.userData.springHead),
      groups,
      hitRadius,
      stiffness,
      gravityPower,
      gravityDir: gravityDir.toArray(),
      dragForce
    });
  }
  model.userData.sharedSprings = { colliders, joints };
}

const SHARED_POSE_JOINTS = [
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
export function annotateSharedPoseRig(target, map, rig) {
  if (!rig) return;
  let next = 1;
  const idFor = (bone) => {
    const node = map.get(bone);
    if (!node) return null;
    return (node.userData.sharedPoseBoneId ??= next++);
  };
  const encodeJoint = (joint) => {
    if (!joint?.bone) return null;
    const id = idFor(joint.bone);
    if (id === null) return null;
    return {
      id,
      base: joint.baseQuat.toArray(),
      axis: joint.axis?.toArray()
    };
  };
  const encodeFingers = (fingers) =>
    (fingers || []).flatMap((f) => {
      const joint = encodeJoint(f);
      return joint ? { ...joint, finger: f.finger, segment: f.segment, spread: f.spread.toArray() } : [];
    });
  const joints = {};
  for (const key of SHARED_POSE_JOINTS) if (rig[key]) joints[key] = encodeJoint(rig[key]);
  target.userData.sharedPoseRig = {
    version: 1,
    joints,
    leftHand: idFor(rig.leftHand),
    rightHand: idFor(rig.rightHand),
    torsoPivot: idFor(rig.torsoPivot),
    leftPalm: rig.leftPalm?.toArray(),
    rightPalm: rig.rightPalm?.toArray(),
    leftFingers: encodeFingers(rig.leftFingers),
    rightFingers: encodeFingers(rig.rightFingers),
    hipY: rig.hipY
  };
}
