import assert from 'node:assert/strict';
import test from 'node:test';
import { extractAvatarFiles, RELEVANT_FILE_RE } from '../src/avatar-files.js';

const file = (name, webkitRelativePath = '') => ({ name, size: 3, webkitRelativePath });

test('対象のファイルだけを取り出し、パスの区切りをそろえる', async () => {
  const model = file('model.VRM', 'folder\\model.VRM');
  const meta = file('model.fbx.meta');
  const entries = await extractAvatarFiles([model, file('readme.txt'), meta, file('texture.png.meta')], {
    fflate: {}
  });
  assert.deepEqual(
    entries.map(({ path, name, guid }) => ({ path, name, guid })),
    [
      { path: 'folder/model.VRM', name: 'model.VRM', guid: '' },
      { path: 'model.fbx.meta', name: 'model.fbx.meta', guid: '' }
    ]
  );
  assert.equal(entries[0].blob, model);
});

test('進捗は対象外のファイルで終わっても完了（1）で終わる', async () => {
  const ratios = [];
  await extractAvatarFiles([file('model.vrm'), file('readme.txt')], {
    fflate: {},
    onProgress: (ratio) => ratios.push(ratio)
  });
  assert.equal(ratios.at(-1), 1);
  assert.ok(ratios.every((ratio, i) => i === 0 || ratio >= ratios[i - 1]));
});

test('ファイルがなくても進捗は完了（1）を知らせる', async () => {
  const calls = [];
  const entries = await extractAvatarFiles([], { fflate: {}, onProgress: (...args) => calls.push(args) });
  assert.deepEqual(entries, []);
  assert.deepEqual(calls, [[1, '']]);
});

test('RELEVANT_FILE_RE は使う拡張子だけに当たる', () => {
  for (const name of ['a.vrm', 'a.GLB', 'a.pmx', 'a.fbx', 'a.mat', 'a.prefab', 'a.anim', 'a.fbx.meta', 'a.webp'])
    assert.ok(RELEVANT_FILE_RE.test(name), name);
  for (const name of ['a.txt', 'a.png.meta', 'a.meta', 'avrm', 'a.vrm.txt']) assert.ok(!RELEVANT_FILE_RE.test(name), name);
});
