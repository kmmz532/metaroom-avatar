// 骨の番号（skinIndex）の形式の切り替え
import * as THREE from 'three';

// 骨の番号を整数のまま渡すと、Windows のブラウザー（ANGLE の Direct3D 11）は、整数を小数に変えるシェーダーを
// 初めて描く瞬間に作り直し、描画が止まる。GPU へ送る前に小数の属性へ置き換える
export function useFloatJoints(root) {
  const converted = new Map();
  root.traverse(({ geometry }) => {
    const joints = geometry?.getAttribute?.('skinIndex');
    if (!joints || joints.array instanceof Float32Array) return;
    if (!converted.has(joints)) {
      const values = new Float32Array(joints.count * 4);
      for (let i = 0; i < values.length; i++) values[i] = joints.getComponent(i >> 2, i & 3);
      const attribute = new THREE.BufferAttribute(values, 4);
      attribute.sourceJoints = joints;
      converted.set(joints, attribute);
    }
    geometry.setAttribute('skinIndex', converted.get(joints));
  });
}

// GLB に書き出すときのジオメトリ。GLB の骨の番号は整数に限られるため、置き換える前の属性に戻す（ほかの属性は共有する）
export function exportGeometry(geometry) {
  const { sourceJoints } = geometry.getAttribute('skinIndex') ?? {};
  if (!sourceJoints) return geometry;
  const result = new THREE.BufferGeometry();
  const { name, index, attributes, morphAttributes, morphTargetsRelative, groups, drawRange, userData } = geometry;
  return Object.assign(result, {
    name,
    index,
    attributes: { ...attributes, skinIndex: sourceJoints },
    morphAttributes,
    morphTargetsRelative,
    groups,
    drawRange,
    userData
  });
}
