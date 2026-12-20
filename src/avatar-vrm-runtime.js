import * as THREE from 'three';
import {
  VRMExpression,
  VRMExpressionManager,
  VRMExpressionMorphTargetBind,
  VRMSpringBoneManager,
  VRMSpringBoneJoint,
  VRMSpringBoneCollider,
  VRMSpringBoneColliderShapeSphere,
  VRMSpringBoneColliderShapeCapsule
} from '@pixiv/three-vrm';
import { stabilizeSprings } from './avatar-springs.js';

const finite = (x, min, max, fallback) => (Number.isFinite(x) ? Math.max(min, Math.min(max, x)) : fallback);
const vector = (v, n, max) =>
  Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x) && Math.abs(x) <= max) ? v : null;
const override = (x) => (['none', 'block', 'blend'].includes(x) ? x : 'none');
const label = (x) => typeof x === 'string' && x.length > 0 && x.length <= 64;

// Rebuild the expression manager rather than mixing raw morph weights with different rules.
export function createSharedExpressions(root) {
  let definitions = null;
  root.traverse((o) => {
    if (o.userData.sharedVrmModel === 1 && Array.isArray(o.userData.sharedVrmExpressions))
      definitions = o.userData.sharedVrmExpressions;
  });
  if (!definitions) return null;
  const expressionManager = new VRMExpressionManager(),
    targets = new Map(),
    byId = new Map();
  for (const d of definitions.slice(0, 32)) {
    if (!d || !label(d.id) || !label(d.name) || byId.has(d.id) || expressionManager.getExpression(d.name)) continue;
    const expression = new VRMExpression(d.name);
    expression.isBinary = d.binary === true;
    expression.overrideBlink = override(d.blink);
    expression.overrideMouth = override(d.mouth);
    expression.overrideLookAt = override(d.look);
    expressionManager.registerExpression(expression);
    byId.set(d.id, expression);
    targets.set(d.id, d.name);
  }
  let count = 0;
  root.traverse((mesh) => {
    const binds = mesh.userData.sharedExpressions;
    if (!mesh.isMesh || !mesh.morphTargetInfluences || !Array.isArray(binds)) return;
    for (const b of binds.slice(0, 256)) {
      if (
        count >= 8192 ||
        !b ||
        !Number.isInteger(b.index) ||
        b.index < 0 ||
        b.index >= mesh.morphTargetInfluences.length
      )
        continue;
      const expression = byId.get(b.id);
      if (!expression) continue;
      expression.addBind(
        new VRMExpressionMorphTargetBind({ primitives: [mesh], index: b.index, weight: finite(b.weight, 0, 1, 1) })
      );
      count++;
    }
  });
  root.traverse((mesh) => {
    const fades = mesh.userData.sharedExpressionFades;
    if (!mesh.isMesh || !Array.isArray(fades) || Array.isArray(mesh.material) || !mesh.material?.transparent) return;
    const valid = fades.slice(0, 32).filter((f) => f && byId.has(f.id));
    if (!valid.length) return;
    // 同じモデルを使うほかの参加者と材質を共有していることがあるため、自分の分を持つ
    const material = mesh.material.clone();
    const base = finite(valid[0].base, 0, 1, 1);
    material.opacity = base;
    mesh.material = material;
    for (const { id, target } of valid) byId.get(id).addBind(new SharedFadeBind(material, base, finite(target, 0, 1, 1)));
  });
  return { targets, expressionManager };
}

class SharedFadeBind {
  constructor(material, base, target) {
    Object.assign(this, { material, base, target });
  }
  applyWeight(weight) {
    this.material.opacity += (this.target - this.base) * weight;
  }
  clearAppliedWeight() {
    this.material.opacity = this.base;
  }
}

export function createSharedSprings(root) {
  let data = null;
  const nodes = new Map(),
    duplicate = new Set();
  root.traverse((o) => {
    if (o.userData.sharedVrmModel === 1) data = o.userData.sharedSprings || null;
    const id = o.userData.sharedSpringId;
    if (!Number.isInteger(id) || id < 1 || id > 10000) return;
    if (nodes.has(id)) duplicate.add(id);
    else nodes.set(id, o);
  });
  for (const id of duplicate) nodes.delete(id);
  if (
    !data ||
    !Array.isArray(data.colliders) ||
    !Array.isArray(data.joints) ||
    data.colliders.length > 256 ||
    data.joints.length > 512
  )
    return null;
  const colliders = data.colliders.map((c) => {
    if (!c) return null;
    const parent = nodes.get(c.parent),
      offset = vector(c.offset, 3, 10),
      tail = vector(c.tail, 3, 10);
    if (!parent || !offset || !['sphere', 'capsule'].includes(c.type) || (c.type === 'capsule' && !tail)) return null;
    const params = {
      offset: new THREE.Vector3(...offset),
      radius: finite(c.radius, 0, 5, 0),
      inside: c.inside === true
    };
    const shape =
      c.type === 'sphere'
        ? new VRMSpringBoneColliderShapeSphere(params)
        : new VRMSpringBoneColliderShapeCapsule({ ...params, tail: new THREE.Vector3(...tail) });
    const collider = new VRMSpringBoneCollider(shape);
    if (vector(c.position, 3, 10)) collider.position.fromArray(c.position);
    if (vector(c.rotation, 4, 1) && c.rotation.some((v) => v !== 0))
      collider.quaternion.fromArray(c.rotation).normalize();
    if (vector(c.scale, 3, 10)) collider.scale.fromArray(c.scale);
    parent.add(collider);
    return collider;
  });
  const manager = new VRMSpringBoneManager(),
    heads = new Map(),
    used = new Set();
  for (const j of data.joints) {
    if (!j) continue;
    const bone = nodes.get(j.bone),
      child = nodes.get(j.child) || null,
      center = nodes.get(j.center) || null;
    if (!bone || used.has(bone) || child === bone || center === bone) continue;
    // Do not let a malformed spring target an unrelated branch.
    if (child && child.parent !== bone) continue;
    const groups = Array.isArray(j.groups)
      ? j.groups
          .slice(0, 32)
          .filter(Array.isArray)
          .map((ids) => ({
            colliders: [
              ...new Set(
                ids
                  .slice(0, 64)
                  .filter(Number.isInteger)
                  .map((i) => colliders[i])
                  .filter(Boolean)
              )
            ]
          }))
          .filter((g) => g.colliders.length)
      : [];
    const joint = new VRMSpringBoneJoint(
      bone,
      child,
      {
        hitRadius: finite(j.hitRadius, 0, 2, 0),
        stiffness: finite(j.stiffness, 0, 100, 1),
        gravityPower: finite(j.gravityPower, 0, 100, 0),
        gravityDir: new THREE.Vector3(...(vector(j.gravityDir, 3, 1) || [0, -1, 0])),
        dragForce: finite(j.dragForce, 0, 1, 0.4)
      },
      groups
    );
    const head = nodes.get(j.hair);
    if (center) joint.center = center;
    else if (head && head !== bone) heads.set(joint, head);
    manager.addJoint(joint);
    used.add(bone);
  }
  root.updateMatrixWorld(true);
  manager.setInitState();
  stabilizeSprings(manager, root, heads);
  return manager;
}
