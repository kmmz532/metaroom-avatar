import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  hideInactiveObjects,
  prefabMaterialGuids,
  readUnityModelSettings,
  unityGameObjectId,
  unityMeshId,
  xxHash64
} from '../src/avatar-unity.js';

const GUID = 'a'.repeat(32);
const MATERIAL = 'b'.repeat(32);
const entry = (path, text, guid = '') => ({ path, name: path.split('/').pop(), guid, blob: new Blob([text]) });

test('xxHash64 が公開されている値と一致する', () => {
  assert.equal(BigInt.asUintN(64, xxHash64('')), 0xef46db3751d8e999n);
  assert.equal(BigInt.asUintN(64, xxHash64('abc')), 0x44bc2cf5ad770999n);
});

test('モデルの最上位の fileID が Unity の値と一致する', () => {
  assert.equal(unityGameObjectId(''), '919132149155446097');
});

test('.meta の材質の割り当てと、プレハブで非表示のオブジェクトを読み取る', async () => {
  const model = entry('Assets/Sample/sample.fbx', '', GUID);
  const meta = entry(
    'Assets/Sample/sample.fbx.meta',
    `guid: ${GUID}
ModelImporter:
  externalObjects:
  - first:
      type: UnityEngine:Material
      assembly: UnityEngine.CoreModule
      name: "\\u9854.001"
    second: {fileID: 2100000, guid: ${MATERIAL}, type: 2}
`
  );
  const prefab = entry(
    'Assets/Sample/sample.prefab',
    `    - target: {fileID: ${unityGameObjectId('Sign')}, guid: ${GUID},
        type: 3}
      propertyPath: m_IsActive
      value: 0
      objectReference: {fileID: 0}
`
  );
  // 設定を持たない同名のモデルが別のフォルダーにあっても、対象のモデルの .meta を読む
  const copy = entry('sample/sample.fbx', '');
  const { materials, inactive } = await readUnityModelSettings([copy, model, meta, prefab], model);
  assert.equal(materials.get('顔.001'), MATERIAL);

  const root = new THREE.Group();
  const sign = new THREE.Mesh();
  sign.name = 'Sign';
  const body = new THREE.Mesh();
  body.name = 'Body';
  root.add(sign, body);
  hideInactiveObjects(root, inactive);
  assert.equal(sign.visible, false);
  assert.equal(body.visible, true);
});

test('切り離したプレハブの材質を、面に現れる順で対応付ける', async () => {
  const other = 'c'.repeat(32);
  const model = entry('Assets/Sample/sample.fbx', '', GUID);
  const prefab = entry(
    'Assets/Sample/sample.prefab',
    `--- !u!137 &1
SkinnedMeshRenderer:
  m_Materials:
  - {fileID: 2100000, guid: ${MATERIAL}, type: 2}
  - {fileID: 2100000, guid: ${other}, type: 2}
  m_Mesh: {fileID: ${unityMeshId('Sample Head')}, guid: ${GUID}, type: 3}
`
  );
  const { meshMaterials } = await readUnityModelSettings([model, prefab], model);
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), [new THREE.Material(), new THREE.Material()]);
  mesh.name = 'Sample_Head';
  mesh.userData.originalName = 'Sample Head';
  mesh.geometry.addGroup(0, 3, 1);
  mesh.geometry.addGroup(3, 3, 0);
  mesh.geometry.addGroup(6, 3, 1);
  const guids = prefabMaterialGuids(mesh, meshMaterials);
  assert.equal(guids.get(1), MATERIAL);
  assert.equal(guids.get(0), other);
});
