import assert from 'node:assert/strict';
import test from 'node:test';
import { applyBlendShapeDefaults, readUnityBlendShapeDefaults } from '../src/avatar-mesh.js';

const entry = (path, text) => ({ path, name: path.split('/').pop(), blob: new Blob([text]) });

test('既定の表情アニメーションからシェイプキーの値を読み取り、メッシュに反映する', async () => {
  const anim = `AnimationClip:
  m_FloatCurves:
  - curve:
      m_Curve:
      - value: 100
    attribute: blendShape.mark_hide
    path: Armature/Body
  - curve:
      m_Curve:
      - value: 25
    attribute: blendShape.smile
    path: Body
`;
  const model = entry('Assets/Sample/sample.fbx', '');
  const defaults = await readUnityBlendShapeDefaults([model, entry('Assets/Sample/default_face.anim', anim)], model);
  assert.equal(defaults.byName.get('Body').get('mark_hide'), 1);
  assert.equal(defaults.byName.get('Body').get('smile'), 0.25);

  const mesh = { isMesh: true, name: 'Body', morphTargetInfluences: [0, 0], morphTargetDictionary: { smile: 0, mark_hide: 1 } };
  applyBlendShapeDefaults({ traverse: (fn) => fn(mesh) }, defaults);
  assert.deepEqual(mesh.morphTargetInfluences, [0.25, 1]);
});

test('読み取れる既定値がなければ null を返す', async () => {
  const model = entry('Assets/Sample/sample.fbx', '');
  assert.equal(await readUnityBlendShapeDefaults([model], model), null);
});
