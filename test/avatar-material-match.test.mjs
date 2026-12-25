import assert from 'node:assert/strict';
import test from 'node:test';
import { findMatInfo, findMatInfoLoose, texStem } from '../src/avatar-material-match.js';

test('texStem は末尾の色名・番号だけを落とす', () => {
  assert.equal(texStem('Hair_Black.png'), 'hair');
  assert.equal(texStem('cloth_red_2.png'), 'cloth_red');
  assert.equal(texStem('hair_v2.png'), 'hair');
  assert.equal(texStem('Eye-Blue.JPG'), 'eye');
  // 落とすと名前が消えてしまうものは落とさない
  assert.equal(texStem('face.png'), 'face');
  assert.equal(texStem('texture1.png'), 'texture1');
});

test('findMatInfo は語順違いと綴りの差2文字以内を拾う', () => {
  const hair = { guid: 'hair' };
  const face = { guid: 'face' };
  const map = new Map([
    ['hair_outline', hair],
    ['face_main', face]
  ]);
  assert.equal(findMatInfo(map, 'hair_outline'), hair);
  assert.equal(findMatInfo(map, 'outline_hair'), hair);
  assert.equal(findMatInfo(map, 'face_mai'), face);
  assert.equal(findMatInfo(map, 'shoes'), null);
});

test('findMatInfoLoose は大文字を含む .mat 名でも照合できる', () => {
  const face = { guid: 'face' };
  const hair = { guid: 'hair' };
  const map = new Map([
    ['Avatar_FaceMain', face],
    ['Avatar_HairMain', hair]
  ]);
  // 共通する接頭辞 Avatar_ を除いたうえで比べ、返り値の name は元の表記のまま
  assert.deepEqual(findMatInfoLoose(map, 'facemain'), { name: 'Avatar_FaceMain', info: face });
  assert.deepEqual(findMatInfoLoose(map, 'HairMain'), { name: 'Avatar_HairMain', info: hair });
  // 共通部分が5文字未満なら拾わない
  assert.equal(findMatInfoLoose(map, 'face'), null);
  assert.equal(findMatInfoLoose(new Map(), 'facemain'), null);
});

test('findMatInfoLoose は眉・目の材質で face / eye / brow の .mat を優先する', () => {
  const face = { guid: 'face' };
  const hair = { guid: 'hair' };
  const map = new Map([
    ['Chara_HairTextures', hair],
    ['Chara_FaceTexture', face]
  ]);
  assert.deepEqual(findMatInfoLoose(map, 'eye_texture'), { name: 'Chara_FaceTexture', info: face });
});
