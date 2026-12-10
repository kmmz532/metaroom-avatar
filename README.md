# @metaroom/avatar
three.js のシーンにアバターを読み込むための部品。[metaroom](https://github.com/kmmz532/metaroom) の一部として作成しているが、metaroom がなくても使用できる。

| ファイル | 内容 |
| --- | --- |
| `avatar-archive.js` | ZIP・unitypackage からモデルとテクスチャを取り出す |
| `avatar-bones.js` | ボーンの判定と、自然な立ち姿勢への補正 |
| `avatar-material.js` | MToon の材質を GLB に書き出す・復元する |
| `avatar-material-match.js` | 材質名とテクスチャ名の照合 |
| `avatar-expression.js` | 表情とまばたきの制御 |
| `avatar-vrm-runtime.js` | VRM の表情・視線などの実行時の処理 |
| `avatar-rig.js` | 共有されたアバターのボーン構成を組み立てる |
| `avatar-context.js` | ログとトーストの出力先（利用する側が設定する） |
| `vendor/FBXLoader.js` | three.js の FBXLoader を改変したもの |

```js
import { setupNaturalPoseAndBones } from '@metaroom/avatar/avatar-bones.js';
```

## 開発
```sh
npm install
npm test
```
