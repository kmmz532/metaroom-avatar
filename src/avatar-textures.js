// アバターのテクスチャと Blob URL の管理。
// 大きい画像は読み込み時に縮小せず、テクスチャとして使うときに Worker で縮小する。
import * as THREE from 'three';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';

export const MAX_TEXTURE_DIM = 2048;

// メッシュの材質を、単体・配列のどちらでも配列として返す
export const materialsOf = (obj) => (Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []);

export function guessMimeType(name) {
  const ext = name.split('.').pop().toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'bmp') return 'image/bmp';
  return 'image/png';
}

// ヘッダーだけ読んで PNG / JPEG の寸法を得る（全体をデコードしない）
export async function readImageSize(blob) {
  const head = new Uint8Array(await blob.slice(0, 65536).arrayBuffer());
  if (head[0] === 0x89 && head[1] === 0x50) {
    const dv = new DataView(head.buffer);
    return { w: dv.getUint32(16), h: dv.getUint32(20) };
  }
  if (head[0] === 0xff && head[1] === 0xd8) {
    let i = 2;
    while (i + 9 < head.length) {
      if (head[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = head[i + 1];
      const len = (head[i + 2] << 8) | head[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: (head[i + 5] << 8) | head[i + 6], w: (head[i + 7] << 8) | head[i + 8] };
      }
      i += 2 + len;
    }
  }
  return null;
}

// 画像のデコードと縮小を Worker で行う。メインスレッドで createImageBitmap を呼ぶと、モデルの解析や描画と競合するため
let resizeWorker = null;
let resizeJobId = 0;
const resizeJobs = new Map();
function resizeInWorker(blob, options) {
  if (!resizeWorker) {
    const src = `onmessage = async (e) => {
      const { id, blob, options } = e.data;
      try {
        const bitmap = await createImageBitmap(blob, options);
        postMessage({ id, bitmap }, [bitmap]);
      } catch (err) {
        postMessage({ id, error: String(err) });
      }
    };`;
    resizeWorker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    resizeWorker.onmessage = (e) => {
      const { id, bitmap, error } = e.data;
      const job = resizeJobs.get(id);
      if (!job) {
        bitmap?.close?.();
        return;
      }
      resizeJobs.delete(id);
      if (error) job.reject(new Error(error));
      else job.resolve(bitmap);
    };
    // Worker 自体が停止した場合も、待機中のテクスチャ生成を reject して
    // 呼び出し側のフォールバック処理へ進める。次回の要求では Worker を再生成する。
    resizeWorker.onerror = (event) => {
      const error = new Error(event.message || 'Texture resize worker failed');
      for (const job of resizeJobs.values()) job.reject(error);
      resizeJobs.clear();
      resizeWorker = null;
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++resizeJobId;
    resizeJobs.set(id, { resolve, reject });
    try {
      resizeWorker.postMessage({ id, blob, options });
    } catch (error) {
      resizeJobs.delete(id);
      reject(error);
    }
  });
}

// テクスチャのキャッシュと、読み込んだアバター用の Blob URL をまとめて管理する。
// anisotropy はテクスチャに設定する異方性フィルタの値、onError は読み込み失敗時に呼ぶ関数。
export function createAvatarTextures({ maxDim = MAX_TEXTURE_DIM, anisotropy = () => 1, onError = () => {} } = {}) {
  const loader = new THREE.TextureLoader();
  const cache = new Map();
  // 上限より大きく、まだ縮小していない画像（URL → { blob, width, height }）
  const deferred = new Map();
  let current = [];
  let stale = [];

  function track(blob) {
    const url = URL.createObjectURL(blob);
    current.push(url);
    return url;
  }
  // 縮小した画像を作り始める（作成済みなら同じ結果を返す）
  function startResize(job) {
    if (!job.bitmap) {
      const scale = maxDim / Math.max(job.width, job.height);
      job.bitmap = resizeInWorker(job.blob, {
        resizeWidth: Math.round(job.width * scale),
        resizeHeight: Math.round(job.height * scale),
        resizeQuality: 'high',
        // ImageBitmap には flipY が効かないため、TextureLoader で読んだ画像と同じ向きになるよう作成時に反転する
        imageOrientation: 'flipY',
        premultiplyAlpha: 'none'
      });
    }
    return job.bitmap;
  }
  function createResized(job) {
    const t = new THREE.Texture();
    startResize(job)
      .then((bmp) => {
        t.image = bmp;
        t.flipY = false;
        t.needsUpdate = true;
      })
      .catch(() => {
        // 縮小の指定に対応していないブラウザでは、縮小せずに読み込む
        new THREE.ImageLoader().load(URL.createObjectURL(job.blob), (img) => {
          URL.revokeObjectURL(img.src);
          t.image = img;
          t.needsUpdate = true;
        });
      });
    return t;
  }

  return {
    track,
    // URL のテクスチャを返す（同じ URL には同じテクスチャを返す）
    get(url) {
      if (!cache.has(url)) {
        const job = deferred.get(url);
        const t = job ? createResized(job) : loader.load(url, undefined, undefined, () => onError(url));
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = anisotropy();
        cache.set(url, t);
      }
      return cache.get(url);
    },
    // 使うと分かっている画像の縮小を先に始める
    prewarm(urls) {
      for (const url of urls) {
        const job = deferred.get(url);
        if (job) startResize(job).catch(() => {});
      }
    },
    // 画像を Blob URL にする。上限より大きい画像は、ヘッダーから大きさが分かれば縮小を後回しにし、
    // 分からなければここで縮小する
    async addImage(blob, mime) {
      try {
        const size = await readImageSize(blob);
        const typed = blob.type ? blob : new Blob([blob], { type: mime });
        if (size && size.w <= maxDim && size.h <= maxDim) return track(typed);
        if (size) {
          const url = track(typed);
          deferred.set(url, { blob: typed, width: size.w, height: size.h });
          return url;
        }
        const bmp = await createImageBitmap(blob);
        let w = bmp.width;
        let h = bmp.height;
        if (w <= maxDim && h <= maxDim) {
          bmp.close();
          return track(typed);
        }
        const scale = maxDim / Math.max(w, h);
        w = Math.round(w * scale);
        h = Math.round(h * scale);
        const cvs = document.createElement('canvas');
        cvs.width = w;
        cvs.height = h;
        cvs.getContext('2d').drawImage(bmp, 0, 0, w, h);
        bmp.close();
        const out = await new Promise((resolve) =>
          cvs.toBlob(resolve, mime === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.92)
        );
        return out ? track(out) : '';
      } catch {
        return track(blob);
      }
    },
    // TGA を PNG の Blob URL に変換する（失敗したら空文字列）
    async addTga(blob) {
      try {
        const { width, height, data } = new TGALoader().parse(await blob.arrayBuffer()).image;
        const cvs = document.createElement('canvas');
        cvs.width = width;
        cvs.height = height;
        const ctx = cvs.getContext('2d');
        const imgData = ctx.createImageData(width, height);
        const rowBytes = width * 4;
        for (let y = 0; y < height; y++) {
          const srcRow = (height - 1 - y) * rowBytes;
          imgData.data.set(data.subarray(srcRow, srcRow + rowBytes), y * rowBytes);
        }
        ctx.putImageData(imgData, 0, 0);
        const out = await new Promise((resolve) => cvs.toBlob(resolve, 'image/png'));
        return out ? track(out) : '';
      } catch {
        return '';
      }
    },
    // 今までに作った Blob URL を、次の release() で解放する対象にする
    retire() {
      stale = stale.concat(current);
      current = [];
    },
    // キャッシュしたテクスチャと、retire() 済みの Blob URL を解放する
    release() {
      cache.forEach((t) => t.dispose());
      cache.clear();
      for (const url of stale) {
        URL.revokeObjectURL(url);
        deferred.delete(url);
      }
      stale = [];
    }
  };
}

// マテリアルが参照する画像のデコード完了を待つ
export function waitForTextures(root, timeoutMs = 8000) {
  const pending = [];
  root.traverse((obj) => {
    for (const m of materialsOf(obj)) {
      const img = m.map?.image;
      if (img && img instanceof HTMLImageElement && !img.complete) {
        pending.push(
          new Promise((resolve) => {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
          })
        );
      } else if (m.map && !img) {
        // TextureLoader の読み込み待ち（image が入るまで待つ）
        pending.push(
          new Promise((resolve) => {
            const t0 = performance.now();
            const check = () => (m.map.image || performance.now() - t0 > timeoutMs ? resolve() : setTimeout(check, 50));
            check();
          })
        );
      }
    }
  });
  return Promise.all(pending);
}

// LoadingManager で読み込み中の件数を数え、すべて終わる（成功・失敗を問わない）まで待つ関数を返す
export function trackPendingLoads(manager) {
  let active = 0;
  let waiters = [];
  const itemStart = manager.itemStart.bind(manager);
  const itemEnd = manager.itemEnd.bind(manager);
  manager.itemStart = (url) => {
    active++;
    itemStart(url);
  };
  manager.itemEnd = (url) => {
    itemEnd(url);
    active--;
    if (active === 0) {
      waiters.forEach((resolve) => resolve());
      waiters = [];
    }
  };
  return () => (active === 0 ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve)));
}
