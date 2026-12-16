import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { VRMSpringBoneCollider, VRMSpringBoneColliderShapeSphere } from '@pixiv/three-vrm';
import { borrowLocalAvatar } from '../src/avatar-share.js';

test('揺れものの当たり判定を含むモデルを複製しても、行列を更新できる', () => {
  const source = new THREE.Group();
  const shape = new VRMSpringBoneColliderShapeSphere({ offset: new THREE.Vector3(0, 1, 0), radius: 0.1 });
  source.add(new VRMSpringBoneCollider(shape));
  const { root } = borrowLocalAvatar(source);
  root.updateWorldMatrix(true, true);
  assert.equal(root.children[0].shape, shape);
});
