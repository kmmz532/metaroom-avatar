# @metaroom/avatar
three.js のシーンにアバターを読み込むための部品。[metaroom](https://github.com/kmmz532/metaroom) の一部として作成しているが、metaroom がなくても使用できる。

| ファイル | 内容 |
| --- | --- |
| `avatar-archive.js` | ZIP・unitypackage からモデルとテクスチャを取り出す |
| `avatar-bones.js` | ボーンの判定と、自然な立ち姿勢への補正 |
| `avatar-bounds.js` | ボーンの変形を含めた、表示範囲の計測 |
| `avatar-material.js` | MToon の材質を GLB に書き出す・復元する |
| `avatar-material-match.js` | 材質名とテクスチャ名の照合 |
| `avatar-expression.js` | 表情とまばたきの制御 |
| `avatar-vrm-runtime.js` | VRM の表情・視線などの実行時の処理 |
| `avatar-rig.js` | 共有されたアバターのボーン構成を組み立てる |
| `avatar-joints.js` | 骨の番号を GPU 向けに小数化し、書き出し時に整数へ戻す |
| `avatar-expression-state.js` | 読み込んだモデルの表情の一覧と、表情・顔追跡の入力 |
| `avatar-files.js` | 選択・ドロップされたファイルから、アバターに使うファイルを取り出す |
| `avatar-shared-rig.js` | マルチプレイで送るアバターに、ボーンと表情の情報を書き込む |
| `avatar-springs.js` | 揺れもの（スプリングボーン）を、移動に合わせて安定させる |
| `avatar-textures.js` | テクスチャの縮小・キャッシュと Blob URL の管理 |
| `avatar-convert.js` | 材質の置き換え、表示を切り替えられるパーツの収集、大きさの正規化、標準アバター |
| `avatar-mesh.js` | 眉の重ね描き用ジオメトリ、Unity のシェイプキー既定値の読み取り、不要なシェイプキーの削除 |
| `avatar-unity.js` | Unity のモデル設定（`.fbx.meta`・`.prefab`）から、材質の割り当てと初期状態で非表示のオブジェクトを読み取る |
| `avatar-share.js` | アバターを共有用の GLB に書き出す（画質の変換を含む）、暗号化と復号、受け取ったモデルの使い回し（`AvatarPool`） |
| `avatar-remote.js` | 受け取ったアバターを表示できる形に整える（ボーン、着せ替えパーツ、衣装の切り替え候補）、衣装テクスチャの切り替え |
| `avatar-context.js` | ログとトーストの出力先（利用する側が設定する） |
| `vendor/FBXLoader.js` | three.js の FBXLoader を改変したもの |

```js
import { setupNaturalPoseAndBones } from '@metaroom/avatar/avatar-bones.js';
```

## 開発
```sh
npm install
npm test
npm run lint
```

## ライセンス

MIT License。`src/vendor/FBXLoader.js` は three.js（MIT License）を改変したもので、three.js のライセンスは `src/vendor/LICENSE-three.js.txt` にある。
