import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { VRMSpringBoneCollider, VRMSpringBoneColliderShapeSphere } from '@pixiv/three-vrm';
import { borrowLocalAvatar, shareSkeletons } from '../src/avatar-share.js';

test('揺れものの当たり判定を含むモデルを複製しても、行列を更新できる', () => {
  const source = new THREE.Group();
  const shape = new VRMSpringBoneColliderShapeSphere({ offset: new THREE.Vector3(0, 1, 0), radius: 0.1 });
  source.add(new VRMSpringBoneCollider(shape));
  const { root } = borrowLocalAvatar(source);
  root.updateWorldMatrix(true, true);
  assert.equal(root.children[0].shape, shape);
});

function skinned(bones, inverses) {
  const geometry = new THREE.BoxGeometry(0.2, 0.2, 0.2);
  const { count } = geometry.attributes.position;
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(count).fill([1, 0, 0, 0]).flat(), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(count).fill([1, 0, 0, 0]).flat(), 4));
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  mesh.bind(new THREE.Skeleton(bones, inverses), new THREE.Matrix4());
  return mesh;
}
function body() {
  const root = new THREE.Group();
  const hips = new THREE.Bone();
  const spine = new THREE.Bone();
  spine.position.y = 1;
  hips.add(spine);
  root.add(hips);
  root.updateMatrixWorld(true);
  return { root, bones: [hips, spine], inverses: () => [new THREE.Matrix4(), new THREE.Matrix4().makeTranslation(0, -1, 0)] };
}

test('複製したモデルは、元と同じく1つの骨組みを共有し、元とは別に動く', () => {
  const { root: source, bones, inverses } = body();
  const first = skinned(bones, inverses());
  const second = skinned(bones, inverses());
  second.skeleton = first.skeleton;
  source.add(first, second);
  const { root, release } = borrowLocalAvatar(source);
  const [, a, b] = root.children;
  assert.equal(a.skeleton, b.skeleton);
  assert.notEqual(a.skeleton, first.skeleton);
  a.skeleton.bones[1].position.x = 0.5;
  source.updateMatrixWorld(true);
  root.updateMatrixWorld(true);
  const x = (mesh) => mesh.getVertexPosition(0, new THREE.Vector3()).x;
  assert.ok(Math.abs(x(b) - x(second) - 0.5) < 1e-6);
  release();
});

test('骨か基準の姿勢が違うメッシュは、骨組みを分けたままにする', () => {
  const { root, bones, inverses } = body();
  const moved = inverses();
  moved[1].makeTranslation(0, -2, 0);
  const meshes = [skinned(bones, inverses()), skinned(bones, inverses()), skinned(bones, moved), skinned([...bones].reverse(), inverses())];
  root.add(...meshes);
  shareSkeletons(root);
  assert.equal(new Set(meshes.map(({ skeleton }) => skeleton)).size, 3);
  assert.equal(meshes[0].skeleton, meshes[1].skeleton);
});
