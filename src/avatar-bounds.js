import * as THREE from 'three';

const vertex = new THREE.Vector3();
const bone = new THREE.Matrix4();

// 今の姿勢での頂点の範囲を mesh.boundingBox に入れる。
// 値は SkinnedMesh.computeBoundingBox と同じだが、骨の行列を頂点ごとに掛け直さないため速い
function computeSkinnedBox(mesh) {
  const { skeleton, geometry, bindMatrix, bindMatrixInverse } = mesh;
  const { position, skinIndex, skinWeight } = geometry.attributes;
  const matrices = skeleton.bones.map((node, i) =>
    bone
      .multiplyMatrices(node.matrixWorld, skeleton.boneInverses[i])
      .premultiply(bindMatrixInverse)
      .multiply(bindMatrix)
      .toArray()
  );
  const box = new THREE.Box3();
  for (let i = 0; i < position.count; i++) {
    vertex.fromBufferAttribute(position, i);
    const { x, y, z } = vertex;
    vertex.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const weight = skinWeight.getComponent(i, k);
      const m = weight && matrices[skinIndex.getComponent(i, k)];
      if (!m) continue;
      vertex.x += weight * (m[0] * x + m[4] * y + m[8] * z + m[12]);
      vertex.y += weight * (m[1] * x + m[5] * y + m[9] * z + m[13]);
      vertex.z += weight * (m[2] * x + m[6] * y + m[10] * z + m[14]);
    }
    box.expandByPoint(vertex);
  }
  mesh.boundingBox = box;
}

// ボーンの変形を含めた、root の表示の範囲（世界座標）。呼ぶたびに今の姿勢で測り直す
export function measureAvatar(root) {
  root.updateWorldMatrix(true, false);
  root.updateMatrixWorld(true);
  root.traverse((mesh) => {
    if (!mesh.isSkinnedMesh || !mesh.skeleton) return;
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
    if (!position || !skinIndex || !skinWeight) {
      // 骨への割り当てがないメッシュは、three.js の計算も落ちるため、変形なしの範囲を使う
      mesh.geometry.computeBoundingBox();
      mesh.boundingBox = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
    } else if (mesh.morphTargetInfluences?.some(Boolean)) {
      // モーフを当てているメッシュは、標準の計算（setFromObject の中で行う）に任せる。
      // 前の姿勢で計算した範囲が残っていると使い回されてしまうため、捨ててから任せる
      mesh.boundingBox = null;
    } else {
      computeSkinnedBox(mesh);
    }
  });
  return new THREE.Box3().setFromObject(root);
}
