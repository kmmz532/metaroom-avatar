import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { setupNaturalPoseAndBones } from '../src/avatar-bones.js';
import { readSharedPoseRig } from '../src/avatar-rig.js';
import { annotateSharedPoseRig } from '../src/avatar-shared-rig.js';

// 腕を下ろし、手のひらが内側を向いた左右の手
function model() {
  const root = new THREE.Group();
  const add = (parent, name, ...position) => {
    const bone = new THREE.Bone();
    bone.name = name;
    bone.position.set(...position);
    parent.add(bone);
    return bone;
  };
  for (const [side, x] of [['Left', 0.2], ['Right', -0.2]]) {
    add(root, `${side}UpperLeg`, x / 2, 0.8, 0);
    const upper = add(root, `${side}UpperArm`, x, 1.3, 0);
    const hand = add(add(upper, `${side}LowerArm`, 0, -0.25, 0), `${side}Hand`, 0, -0.25, 0);
    for (const [i, finger] of ['Index', 'Middle', 'Ring', 'Little'].entries()) {
      const first = add(hand, `${side}${finger}Proximal`, 0, -0.08, 0.03 - i * 0.02);
      add(add(first, `${side}${finger}Intermediate`, 0, -0.03, 0), `${side}${finger}Distal`, 0, -0.02, 0);
    }
    add(add(hand, `${side}ThumbProximal`, -x * 0.1, -0.02, 0.04), `${side}ThumbDistal`, -x * 0.05, -0.02, 0.03);
  }
  root.updateMatrixWorld(true);
  return root;
}

test('両手の指を、種類と付け根からの順番を付けて集める', () => {
  const rig = setupNaturalPoseAndBones(model());
  for (const side of ['leftFingers', 'rightFingers']) {
    assert.equal(rig[side].length, 14);
    assert.deepEqual(rig[side].filter((f) => f.finger === 'ring').map((f) => f.segment), [0, 1, 2]);
  }
});

test('正の回転で、指は手のひら側へ曲がり、中指から離れる向きに開く', () => {
  const root = model();
  const rig = setupNaturalPoseAndBones(root);
  for (const [side, inward] of [['leftFingers', -1], ['rightFingers', 1]])
    for (const [finger, away] of [['index', 1], ['ring', -1], ['little', -1]]) {
      const { bone, axis, spread } = rig[side].find((f) => f.finger === finger && f.segment === 0);
      const tip = (around) => {
        const before = bone.quaternion.clone();
        bone.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(around, 0.3));
        root.updateMatrixWorld(true);
        const moved = bone.children[0].getWorldPosition(new THREE.Vector3());
        bone.quaternion.copy(before);
        root.updateMatrixWorld(true);
        return moved.sub(bone.children[0].getWorldPosition(new THREE.Vector3()));
      };
      assert.ok(tip(axis).x * inward > 0, `${side} ${finger} 曲げ`);
      assert.ok(tip(spread).z * away > 0, `${side} ${finger} 開き`);
    }
});

test('共有するモデルに書き込んだ指を、受け取る側で読み取る', () => {
  const root = model();
  const rig = setupNaturalPoseAndBones(root);
  const map = new Map();
  root.traverse((node) => map.set(node, node));
  annotateSharedPoseRig(root, map, rig);
  const read = readSharedPoseRig(root);
  const summary = (list) => list.map(({ bone, finger, segment }) => [bone.name, finger, segment]);
  assert.deepEqual(summary(read.leftFingers), summary(rig.leftFingers));
  assert.ok(read.rightFingers[0].spread.distanceTo(rig.rightFingers[0].spread) < 1e-6);
});
