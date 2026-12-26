import { exportGeometry } from './avatar-joints.js';
import {
  captureMaterialState,
  findHiddenOutlines,
  registerMToonExporter,
  restoreSharedMaterialState
} from './avatar-material.js';
import { MToonMaterialLoaderPlugin } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

export const MAX_AVATAR_BYTES = 128 * 1024 * 1024;
const MiB = 1024 * 1024;
export const LOW_MEMORY_AVATAR_DEVICE =
  /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ||
  !!(navigator.deviceMemory && navigator.deviceMemory <= 4);
export const COMPACT_AVATAR_LIMITS = Object.freeze({ maxBytes: 32 * MiB, maxDecoded: 96 * MiB });
export async function avatarHash(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('');
}
// 衣装テクスチャの候補を、書き出す解像度に合わせて data URL にする
const MAX_CLOTH_VARIANTS = 16;
async function variantDataUrl(url, maxSize) {
  const blob = await (await fetch(url)).blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp', 0.9);
  } finally {
    bitmap.close();
  }
}
// 同じ骨を同じ基準の姿勢で使うメッシュに、1つの骨組みを共有させる。
// SkeletonUtils.clone と GLB の書き出しは骨組みをメッシュごとに分けるため、そのままでは毎フレーム、メッシュの数だけ全部の骨を計算し直す
export function shareSkeletons(root) {
  const skeletons = [];
  root.traverse((o) => {
    if (!o.isSkinnedMesh || !o.skeleton) return;
    const { bones, boneInverses } = o.skeleton;
    const same = skeletons.find(
      (s) =>
        s === o.skeleton ||
        (s.bones.length === bones.length &&
          s.bones.every((bone, i) => bone === bones[i]) &&
          (s.boneInverses === boneInverses || s.boneInverses.every((inverse, i) => inverse.equals(boneInverses[i]))))
    );
    if (!same) skeletons.push(o.skeleton);
    else if (same !== o.skeleton) {
      o.skeleton.dispose();
      o.skeleton = same;
    }
  });
  return root;
}
// モデルを複製する。材質とジオメトリは元のモデルと共有する
function cloneModel(source) {
  // Object3D.clone serializes userData, so omit runtime VRM references while cloning.
  const metadata = new Map();
  let model;
  try {
    source.traverse((o) => {
      metadata.set(o, o.userData);
      o.userData = {};
    });
    model = clone(source);
  } finally {
    for (const [o, data] of metadata) o.userData = data;
  }
  // three-vrm の当たり判定は複製すると形状を失い、行列の更新で例外になるため、元の形状を渡す
  const nodes = [];
  model.traverse((o) => nodes.push(o));
  let index = 0;
  source.traverse((o) => {
    const node = nodes[index++];
    if (o.shape && !node.shape) node.shape = o.shape;
  });
  return shareSkeletons(model);
}
// アバターを共有用の GLB に書き出す。表示中のアバターの情報は scene で渡す
// scene: { annotate(source, target)（VRM の情報の書き込み）, partTargets()（着せ替えパーツ）, clothTargets()（衣装の切り替え候補） }
export async function encodeAvatar(root, quality = 'original', onProgress = () => {}, limits = null, scene = {}) {
  if (!root) throw Error('モデルが読み込まれていません');
  const { annotate = () => {}, partTargets = () => [], clothTargets: clothVariantTargets = () => [] } = scene;
  const clothTargets = clothVariantTargets(),
    clothCopies = [];
  const temporary = new Set(),
    materials = new Map(),
    sourceMaterials = new Map(),
    renderOrders = new Map();
  const model = cloneModel(root);
  try {
    // annotate は VRM の補助の骨を取り除くため、元の物との対応は先に記録する
    const sourceNodes = [];
    const modelNodes = [];
    root.traverse((o) => sourceNodes.push(o));
    model.traverse((o) => modelNodes.push(o));
    annotate(root, model);
    // 着せ替えパーツは、隠している物も含めてすべて書き出し、番号を付ける。表示状態は状態の送信で同期する
    if (sourceNodes.length === modelNodes.length) {
      partTargets().forEach((target, index) => {
        const node = modelNodes[sourceNodes.indexOf(target)];
        if (!node) return;
        node.visible = true;
        node.userData.sharedPart = index;
      });
    }
    const geometries = new Map();
    const hiddenOutlines = findHiddenOutlines(model);
    model.traverse((o) => {
      if (!o.isMesh) return;
      if (!geometries.has(o.geometry)) geometries.set(o.geometry, exportGeometry(o.geometry));
      o.geometry = geometries.get(o.geometry);
      o.castShadow = false;
      o.receiveShadow = false;
      o.userData.sharedMesh = true;
      o.userData.sharedRenderOrder = o.renderOrder;
      if (o.morphTargetInfluences) o.userData.sharedMorphWeights = o.morphTargetInfluences.slice();
      const convert = (m) => {
        if (!m) return m;
        if (materials.has(m)) return materials.get(m);
        if (m.visible === false) {
          const hidden = new THREE.MeshBasicMaterial({
            visible: false,
            transparent: true,
            opacity: 0,
            depthWrite: false
          });
          hidden.name = m.name;
          hidden.userData = { sharedMaterial: captureMaterialState(m) };
          temporary.add(hidden);
          materials.set(m, hidden);
          return hidden;
        }
        if (m.isMToonMaterial) renderOrders.set(m, o.renderOrder);
        const supported =
          m.isMeshStandardMaterial || m.isMeshBasicMaterial || m.isMeshPhongMaterial || m.isMeshLambertMaterial;
        const copy = supported
          ? new m.constructor().copy(m)
          : new THREE.MeshStandardMaterial({
              color: m.color?.isColor ? m.color : 0xffffff,
              map: m.map || null,
              transparent: !!m.transparent,
              opacity: m.opacity ?? 1,
              alphaTest: m.alphaTest ?? 0,
              side: m.side ?? THREE.FrontSide,
              roughness: 1
            });
        if (m.isMToonMaterial) {
          copy.metalness = 0;
          copy.normalMap = m.normalMap;
          copy.normalScale.copy(m.normalScale);
          copy.emissive.copy(m.emissive);
          copy.emissiveMap = m.emissiveMap;
          copy.emissiveIntensity = m.emissiveIntensity;
          sourceMaterials.set(copy, m);
        }
        copy.userData = { sharedMaterial: captureMaterialState(m) };
        const clothIndex = clothTargets.findIndex((t) => t.mat === m);
        if (clothIndex >= 0) {
          copy.userData.sharedClothVariant = clothIndex;
          clothCopies.push([copy, clothIndex]);
        }
        temporary.add(copy);
        materials.set(m, copy);
        return copy;
      };
      // The MToon loader recreates outlines; do not export the duplicate outline primitive.
      const surface = Array.isArray(o.material) ? o.material.filter((m) => !m?.isOutline) : null;
      o.material =
        surface?.length === 1 && o.material.length > 1 && o.material.some((m) => m?.isOutline)
          ? convert(surface[0])
          : Array.isArray(o.material)
            ? o.material.map(convert)
            : convert(o.material);
    });
    model.visible = true;
    model.updateMatrixWorld(true);
    const sizes = {
      original: [Infinity, 4096, 2048, 1024, 512],
      high: [4096, 2048, 1024, 512],
      medium: [1024, 512],
      low: [512, 256]
    };
    for (const maxTextureSize of limits ? [512, 256, 128] : sizes[quality] || sizes.original) {
      onProgress(maxTextureSize);
      // 衣装テクスチャの候補も同じ解像度で入れ、受け取った側で切り替えられるようにする
      for (const [copy, index] of clothCopies) {
        const variants = clothTargets[index].variants.slice(0, MAX_CLOTH_VARIANTS);
        try {
          copy.userData.sharedClothImages = await Promise.all(
            variants.map((url) => variantDataUrl(url, Math.min(maxTextureSize, 4096)))
          );
        } catch (error) {
          console.warn('衣装テクスチャの候補を共有できません', error);
          delete copy.userData.sharedClothVariant;
          delete copy.userData.sharedClothImages;
        }
      }
      const bytes = await registerMToonExporter(new GLTFExporter(), sourceMaterials, renderOrders, hiddenOutlines).parseAsync(model, {
        binary: true,
        onlyVisible: true,
        maxTextureSize
      });
      if (
        !(bytes instanceof ArrayBuffer) ||
        bytes.byteLength > Math.min(MAX_AVATAR_BYTES, limits?.maxBytes ?? MAX_AVATAR_BYTES)
      )
        continue;
      const estimated = inspectSharedAvatar(bytes);
      if (limits && estimated > limits.maxDecoded) continue;
      return { bytes, hash: await avatarHash(bytes), estimated };
    }
    throw Error(
      limits
        ? '軽量化しても端末の受信容量を超えています（モデルの形状データが大きすぎる可能性があります）'
        : '変換後のモデルが128 MiBを超えています'
    );
  } finally {
    for (const m of temporary) m.dispose();
    model.traverse((o) => {
      if (o.isSkinnedMesh) o.skeleton.dispose();
    });
  }
}
export async function encryptAvatar(bytes) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return {
    bytes: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes),
    iv: iv.buffer,
    key: await crypto.subtle.exportKey('raw', key)
  };
}
export async function decryptAvatar({ bytes, iv, key }) {
  const k = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv }, k, bytes);
}
function materialTextures(m) {
  const textures = new Set();
  for (const v of Object.values(m || {})) if (v?.isTexture) textures.add(v);
  for (const u of Object.values(m?.uniforms || {})) if (u?.value?.isTexture) textures.add(u.value);
  return textures;
}
function dispose(root) {
  const resources = new Set();
  root.traverse((o) => {
    if (o.geometry) resources.add(o.geometry);
    for (const m of [].concat(o.material || [])) {
      resources.add(m);
      for (const v of materialTextures(m)) resources.add(v);
    }
  });
  for (const r of resources) r.dispose?.();
}
function estimateModelBytes(root) {
  const buffers = new Set(),
    textures = new Set();
  let total = 0;
  const attribute = (a) => {
    const b = a?.array?.buffer || a?.data?.array?.buffer;
    if (b && !buffers.has(b)) {
      buffers.add(b);
      total += b.byteLength;
    }
  };
  root.traverse((o) => {
    if (o.geometry) {
      attribute(o.geometry.index);
      for (const a of Object.values(o.geometry.attributes)) attribute(a);
      for (const list of Object.values(o.geometry.morphAttributes)) for (const a of list) attribute(a);
    }
    for (const m of [].concat(o.material || []))
      for (const t of materialTextures(m))
        if (!textures.has(t)) {
          textures.add(t);
          const i = t.image;
          if (i?.width && i?.height) total += Math.ceil(i.width * i.height * 4 * (t.generateMipmaps ? 4 / 3 : 1));
        }
  });
  return total;
}
export const AVATAR_MEMORY_BUDGET = (LOW_MEMORY_AVATAR_DEVICE ? 192 : 512) * MiB;
// Inspect embedded image headers before decoding to reject oversized textures.
function imageDimensions(b) {
  const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 24 && d.getUint32(0) === 0x89504e47 && d.getUint32(4) === 0x0d0a1a0a)
    return [d.getUint32(16), d.getUint32(20)];
  if (b.length >= 4 && b[0] === 255 && b[1] === 216) {
    let p = 2;
    while (p + 4 <= b.length) {
      if (b[p++] !== 255) break;
      while (b[p] === 255) p++;
      const marker = b[p++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (p + 2 > b.length) break;
      const n = d.getUint16(p);
      if (n < 2 || p + n > b.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && n >= 7)
        return [d.getUint16(p + 5), d.getUint16(p + 3)];
      p += n;
    }
  }
  throw Error('未対応または不正な画像形式');
}
function preflight(j, bytes, jsonLength) {
  const d = new DataView(bytes),
    offset = 20 + jsonLength;
  if (offset + 8 > bytes.byteLength || d.getUint32(offset + 4, true) !== 0x004e4942) throw Error('Invalid GLB buffer');
  const length = d.getUint32(offset, true);
  if (offset + 8 + length !== bytes.byteLength) throw Error('Invalid GLB length');
  if ((j.nodes || []).length > 10000 || (j.accessors || []).length > 20000 || (j.images || []).length > 256)
    throw Error('モデル構造が複雑すぎます');
  let estimate = length;
  for (const image of j.images || []) {
    const v = j.bufferViews?.[image.bufferView],
      start = v?.byteOffset || 0,
      n = v?.byteLength;
    if (
      !v ||
      v.buffer !== 0 ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(n) ||
      start < 0 ||
      n < 1 ||
      start + n > length
    )
      throw Error('Invalid image buffer');
    const [w, h] = imageDimensions(new Uint8Array(bytes, offset + 8 + start, n));
    if (!w || !h || w > 8192 || h > 8192) throw Error('テクスチャが大きすぎます');
    estimate += Math.ceil((w * h * 4 * 7) / 3);
  }
  return estimate;
}
export function inspectSharedAvatar(bytes) {
  const v = new DataView(bytes);
  if (
    bytes.byteLength < 20 ||
    v.getUint32(0, true) !== 0x46546c67 ||
    v.getUint32(4, true) !== 2 ||
    v.getUint32(8, true) !== bytes.byteLength ||
    v.getUint32(16, true) !== 0x4e4f534a ||
    v.getUint32(12, true) > bytes.byteLength - 20
  )
    throw Error('Invalid GLB');
  const j = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 20, v.getUint32(12, true))));
  if ([...(j.buffers || []), ...(j.images || [])].some((x) => x.uri)) throw Error('External resources prohibited');
  return preflight(j, bytes, v.getUint32(12, true));
}
export class AvatarPool {
  entries = new Map();
  get estimatedBytes() {
    return [...this.entries.values()].reduce((n, e) => n + (e.bytes || 0), 0);
  }
  async acquire(hash, bytes) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error('Invalid hash');
    let e = this.entries.get(hash);
    if (!e) {
      if (!(bytes instanceof ArrayBuffer) || bytes.byteLength > MAX_AVATAR_BYTES || (await avatarHash(bytes)) !== hash)
        throw Error('Invalid avatar');
      e = this.entries.get(hash);
      if (!e) {
        // Reject external buffers/images before invoking the loader.
        const reserved = inspectSharedAvatar(bytes);
        if (this.estimatedBytes + reserved > AVATAR_MEMORY_BUDGET)
          throw Error('アバターの展開前メモリ予算を超えています');
        e = { refs: 0, bytes: reserved, promise: null };
        e.promise = new GLTFLoader()
          .register((parser) => new MToonMaterialLoaderPlugin(parser))
          .parseAsync(bytes, '')
          .then((g) => {
            restoreSharedMaterialState(g.scene);
            const size = estimateModelBytes(g.scene);
            if (this.estimatedBytes - e.bytes + size > AVATAR_MEMORY_BUDGET) {
              dispose(g.scene);
              throw Error('アバターの展開メモリ予算を超えています');
            }
            e.bytes = size;
            return g.scene;
          });
        this.entries.set(hash, e);
      }
    }
    e.refs++;
    try {
      const root = shareSkeletons(clone(await e.promise));
      let released = false;
      return {
        root,
        release: () => {
          if (released) return;
          released = true;
          root.removeFromParent();
          root.traverse((o) => {
            if (o.isSkinnedMesh) o.skeleton.dispose();
          });
          this.release(hash, e);
        }
      };
    } catch (err) {
      this.release(hash, e);
      throw err;
    }
  }
  release(hash, e) {
    if (--e.refs !== 0) return;
    if (this.entries.get(hash) === e) this.entries.delete(hash);
    e.promise.then(dispose, () => {});
  }
}

// Borrow local render resources; only the cloned skeleton belongs to the remote instance.
export function borrowLocalAvatar(source, annotate = () => {}) {
  const root = cloneModel(source);
  annotate(source, root);
  root.visible = true;
  let released = false;
  return {
    root,
    localSource: source,
    release() {
      if (released) return;
      released = true;
      root.removeFromParent();
      root.traverse((o) => {
        if (o.isSkinnedMesh) o.skeleton.dispose();
      });
    }
  };
}
