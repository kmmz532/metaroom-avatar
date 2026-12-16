import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { VRMSpringBoneJoint, VRMSpringBoneManager } from '@pixiv/three-vrm';
import { stabilizeVrmSprings } from '../src/avatar-springs.js';

function setup(settings = { stiffness: 1.2, dragForce: 0.2, gravityPower: 0.3 }) {
  const scene = new THREE.Group();
  const head = new THREE.Bone();
  head.position.y = 1.2;
  scene.add(head);
  const manager = new VRMSpringBoneManager();
  const bones = [];
  let parent = head;
  for (let i = 0; i < 4; i++) {
    const bone = new THREE.Bone();
    bone.name = `Hair_${i}`;
    bone.position.set(0, -0.06, 0);
    parent.add(bone);
    bones.push(bone);
    parent = bone;
  }
  scene.updateMatrixWorld(true);
  for (let i = 0; i < 3; i++)
    manager.addJoint(
      new VRMSpringBoneJoint(bones[i], bones[i + 1], settings)
    );
  manager.setInitState();
  stabilizeVrmSprings({ scene, springBoneManager: manager, humanoid: { getRawBoneNode: () => head } });
  const offset = () => {
    scene.updateMatrixWorld(true);
    return head.worldToLocal(bones[3].getWorldPosition(new THREE.Vector3()));
  };
  const run = (frames, move) => {
    let widest = 0;
    for (let i = 0; i < frames; i++) {
      move?.(1 / 60);
      manager.update(1 / 60);
      widest = Math.max(widest, offset().distanceTo(rest));
    }
    return widest;
  };
  const rest = offset();
  run(120);
  return { scene, run, manager };
}

test('髪は、歩く動きで揺れ、止まると元に戻る', () => {
  const { scene, run } = setup();
  const walk = run(60, (dt) => {
    scene.position.z += 1.4 * dt;
  });
  assert.ok(walk > 0.003 && walk < 0.04, `${walk}`);
  run(240);
  assert.ok(run(1) < 0.002);
});

test('急に高さが変わっても、髪は跳ね上がらない', () => {
  const { scene, run } = setup();
  for (const drop of [0.3, 0.45, 2]) {
    const widest = run(30, () => {
      if (drop) scene.position.y -= drop / 30;
    });
    assert.ok(widest < 0.12, `${drop}: ${widest}`);
    run(240);
    scene.position.y -= drop;
    const jump = run(30);
    assert.ok(jump < 0.06, `${drop}: ${jump}`);
    run(240);
  }
});

test('ばねの弱い髪でも、走る・振り向く動きで折れ曲がらない', () => {
  const { scene, run } = setup({ stiffness: 0.3, dragForce: 0.6, gravityPower: 0 });
  const moved = run(120, (dt) => {
    scene.position.z += 4.5 * dt;
    scene.rotation.y += 3 * dt;
  });
  assert.ok(moved < 0.05, `${moved}`);
});

test('移動した先で揺れを初期化しても、髪は跳ね上がらない', () => {
  const { scene, run, manager } = setup();
  scene.position.set(6, 0, -9);
  scene.rotation.y = 2;
  manager.reset();
  const jump = run(60);
  assert.ok(jump < 0.01, `${jump}`);
});
