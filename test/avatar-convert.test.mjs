import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { prepareAvatarMeshes } from '../src/avatar-convert.js';

function prepare(vrmInstance) {
  const geometry = new THREE.BoxGeometry();
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count * 3), 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true }));
  prepareAvatarMeshes(new THREE.Group().add(mesh), {
    imageEntries: [],
    unityMatTexGuidMap: new Map(),
    vrmInstance,
    texturePool: [],
    clothTargets: []
  });
  return mesh;
}

test('VRM の頂点カラーは残す（消すと、頂点カラーで塗る材質が真っ黒になる）', () => {
  const mesh = prepare({});
  assert.equal(mesh.material.vertexColors, true);
  assert.ok(mesh.geometry.attributes.color);
});

test('VRM 以外は材質を置き換えるため、頂点カラーを消す', () => {
  const mesh = prepare(null);
  assert.equal(mesh.material.vertexColors, false);
  assert.equal(mesh.geometry.attributes.color, undefined);
});

test('半透明の材質は、.mat で指定されていれば奥行きを書き込む', () => {
  const convert = (zWrite) => {
    const material = new THREE.MeshPhongMaterial({ name: 'Hair' });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    prepareAvatarMeshes(new THREE.Group().add(mesh), {
      imageEntries: [],
      unityMatTexGuidMap: new Map([['hair', { guid: 'a', renderMode: 'transparent', zWrite }]]),
      texturePool: [],
      clothTargets: []
    });
    return mesh.material;
  };
  assert.equal(convert(1).transparent, true);
  assert.equal(convert(1).depthWrite, true);
  assert.equal(convert(0).depthWrite, false);
});
