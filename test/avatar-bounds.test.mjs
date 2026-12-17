import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { measureAvatar } from '../src/avatar-bounds.js';

// 曲げた2本の骨につないだ筒。重みの合計が1でない頂点と、ずらした取り付け位置も含む
function model() {
  const geometry = new THREE.CylinderGeometry(0.1, 0.2, 1.4, 12, 8);
  const { count } = geometry.attributes.position;
  const index = new Uint16Array(count * 4);
  const weight = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    const k = (geometry.attributes.position.getY(i) + 0.7) / 1.4;
    index.set([0, 1, 0, 0], i * 4);
    weight.set([1 - k, i % 5 ? k : k * 0.98, 0, 0], i * 4);
  }
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4));
  const root = new THREE.Group();
  const hips = new THREE.Bone();
  const head = new THREE.Bone();
  head.position.y = 0.5;
  hips.add(head);
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  mesh.position.set(0.1, 0.7, 0);
  root.add(hips, mesh);
  root.scale.setScalar(1.3);
  root.rotation.y = 0.4;
  root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton([hips, head]));
  head.rotation.z = 0.8;
  hips.rotation.x = -0.3;
  return root;
}

test('the fast skinned bounds equal the ones three.js computes', () => {
  const expected = model();
  expected.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(expected);
  const actual = measureAvatar(model());
  for (const side of ['min', 'max']) assert.ok(box[side].distanceTo(actual[side]) < 1e-6, side);
});
