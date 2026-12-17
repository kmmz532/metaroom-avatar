import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { exportGeometry, useFloatJoints } from '../src/avatar-joints.js';

test('joint numbers become floats once and stay shared between geometries', () => {
  const joints = new THREE.BufferAttribute(new Uint8Array([0, 1, 2, 255, 4, 5, 6, 7]), 4);
  const root = new THREE.Group();
  for (let i = 0; i < 2; i++) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('skinIndex', joints);
    root.add(new THREE.Mesh(geometry));
  }
  root.add(new THREE.Mesh(new THREE.BoxGeometry()));
  useFloatJoints(root);
  const [a, b] = root.children.map((mesh) => mesh.geometry.getAttribute('skinIndex'));
  assert.ok(a.array instanceof Float32Array);
  assert.deepEqual([...a.array], [0, 1, 2, 255, 4, 5, 6, 7]);
  assert.equal(a, b);
  useFloatJoints(root);
  assert.equal(root.children[0].geometry.getAttribute('skinIndex'), a);
  const exported = exportGeometry(root.children[0].geometry);
  assert.equal(exported.getAttribute('skinIndex'), joints);
  assert.equal(exportGeometry(root.children[2].geometry), root.children[2].geometry);
});
