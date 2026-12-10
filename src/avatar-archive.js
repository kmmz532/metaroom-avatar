import * as fflateLib from 'fflate';
// Read archives in bounded chunks instead of materializing the entire compressed
// archive and its decompressed contents as ArrayBuffers at the same time.
const KiB = 1024;
const PROFILES = Object.freeze({
  compact: Object.freeze({ chunk: 256 * KiB, native: false, directoryCache: 128 * KiB, outputTarget: 4 * 1024 * KiB }),
  fast: Object.freeze({ chunk: 1024 * KiB, native: true, directoryCache: 256 * KiB, outputTarget: 8 * 1024 * KiB })
});
export function archiveProfile(device = globalThis.navigator) {
  const ios =
    /iPhone|iPad|iPod/i.test(device?.userAgent || '') ||
    (device?.platform === 'MacIntel' && device?.maxTouchPoints > 1);
  return ios || (device?.deviceMemory > 0 && device.deviceMemory <= 3) ? 'compact' : 'fast';
}
function settings(profile) {
  return PROFILES[profile] || PROFILES.compact;
}
function nativeInflater(format, profile) {
  if (!profile.native || typeof DecompressionStream !== 'function') return null;
  try {
    return new DecompressionStream(format);
  } catch {
    return null;
  }
}
const decoder = new TextDecoder();
const latin = new TextDecoder('windows-1252');
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));
function progressReporter(profile, progress) {
  let last = performance.now();
  return async (done, total, force = false) => {
    if (!force && performance.now() - last < 80) return;
    progress(done, total);
    last = performance.now();
  };
}
// Adapt to the measured compression ratio to avoid large synchronous inflate
// allocations on highly compressible assets. The target is heuristic, not a hard cap.
function inputSize(profile, ratio = 1, max = profile.chunk) {
  return Math.max(16 * KiB, Math.min(max, Math.floor(profile.outputTarget / Math.max(1, ratio))));
}
async function feedBlob(blob, consume, progress, profile, initialRatio = 1) {
  const report = progressReporter(profile, progress);
  let lastYield = performance.now(),
    ratio = initialRatio;
  for (let offset = 0; offset < blob.size; ) {
    const end = Math.min(blob.size, offset + inputSize(profile, ratio));
    const output = await consume(new Uint8Array(await blob.slice(offset, end).arrayBuffer()), end === blob.size);
    if (Number.isFinite(output)) ratio = Math.max(1, ratio * 0.5 + (output / (end - offset)) * 0.5);
    offset = end;
    await report(end, blob.size, end === blob.size);
    if (performance.now() - lastYield >= 40) {
      await pause();
      lastYield = performance.now();
    }
  }
  if (!blob.size) await consume(new Uint8Array(), true);
}
// Native decompression is streamed, not collected in a single ArrayBuffer.
// No fallback after partial output: a corrupt archive must fail rather than mix outputs.
async function feedNative(blob, inflater, consume, progress, profile, ratio = 1) {
  let offset = 0;
  const report = progressReporter(profile, progress);
  const source = new ReadableStream({
    async pull(controller) {
      if (offset >= blob.size) {
        controller.close();
        return;
      }
      const end = Math.min(blob.size, offset + inputSize(profile, ratio));
      const bytes = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
      offset = end;
      controller.enqueue(bytes);
      await report(offset, blob.size, offset === blob.size);
    }
  });
  const reader = source.pipeThrough(inflater).getReader();
  let lastYield = performance.now();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      await consume(value);
      if (performance.now() - lastYield >= 40) {
        await pause();
        lastYield = performance.now();
      }
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}
function cachedReader(file, end, capacity) {
  let start = -1,
    bytes = null;
  return async (offset, length) => {
    if (!capacity || length > capacity) return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    if (!bytes || offset < start || offset + length > start + bytes.length) {
      start = offset;
      bytes = new Uint8Array(await file.slice(start, Math.min(end, start + Math.max(length, capacity))).arrayBuffer());
    }
    return bytes.subarray(offset - start, offset - start + length);
  };
}

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
function check(value, message = '破損したアーカイブ') {
  if (!value) throw Error(message);
}

// Read ZIP central directory only. Local file sizes can be absent when a data
// descriptor is used, so the central directory is authoritative.
export async function readZipEntries(
  file,
  filter,
  onEntry,
  fflate = fflateLib,
  progress = () => {},
  profileName = archiveProfile()
) {
  const profile = settings(profileName);
  const start = Math.max(0, file.size - 65557);
  const tail = new Uint8Array(await file.slice(start).arrayBuffer()),
    td = view(tail);
  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--)
    if (td.getUint32(i, true) === 0x06054b50 && i + 22 + td.getUint16(i + 20, true) === tail.length) {
      end = i;
      break;
    }
  check(end >= 0, 'ZIPの中央ディレクトリが見つかりません');
  const count = td.getUint16(end + 10, true),
    size = td.getUint32(end + 12, true),
    offset = td.getUint32(end + 16, true);
  check(
    !td.getUint16(end + 4, true) && !td.getUint16(end + 6, true) && td.getUint16(end + 8, true) === count,
    '分割ZIPは未対応です'
  );
  check(count !== 65535 && size !== 0xffffffff && offset !== 0xffffffff, 'ZIP64は未対応です');
  check(offset + size <= start + end);
  const readDirectory = cachedReader(file, offset + size, profile.directoryCache);
  let cursor = offset,
    lastYield = performance.now();
  for (let index = 0; index < count; index++) {
    const fixed = await readDirectory(cursor, 46),
      d = view(fixed);
    check(fixed.length === 46 && d.getUint32(0, true) === 0x02014b50);
    const flags = d.getUint16(8, true),
      method = d.getUint16(10, true),
      compressed = d.getUint32(20, true),
      length = d.getUint32(24, true);
    const nl = d.getUint16(28, true),
      xl = d.getUint16(30, true),
      cl = d.getUint16(32, true),
      local = d.getUint32(42, true);
    check(cursor + 46 + nl + xl + cl <= offset + size);
    const nameBytes = await readDirectory(cursor + 46, nl);
    const name = (flags & 2048 ? decoder : latin).decode(nameBytes);
    cursor += 46 + nl + xl + cl;
    if (!filter(name)) continue;
    check(!(flags & 1), '暗号化ZIPは未対応です');
    check(compressed !== 0xffffffff && length !== 0xffffffff && local !== 0xffffffff, 'ZIP64は未対応です');
    const header = new Uint8Array(await file.slice(local, local + 30).arrayBuffer()),
      h = view(header);
    check(header.length === 30 && h.getUint32(0, true) === 0x04034b50);
    const from = local + 30 + h.getUint16(26, true) + h.getUint16(28, true);
    check(from + compressed <= offset);
    const input = file.slice(from, from + compressed);
    let blob;
    if (method === 0) {
      check(compressed === length);
      blob = input;
    } else if (method === 8) {
      const parts = [];
      let total = 0;
      const consume = (chunk) => {
        total += chunk.length;
        check(total <= length, 'ZIPの展開サイズが不正です');
        if (chunk.length) parts.push(new Blob([chunk]));
      };
      const update = (done, all) => progress(index, count, name, done, all);
      const native = nativeInflater('deflate-raw', profile);
      const ratio = length / Math.max(1, compressed);
      if (native) await feedNative(input, native, consume, update, profile, ratio);
      else {
        const inflater = new fflate.Inflate(consume);
        await feedBlob(
          input,
          (chunk, final) => {
            const before = total;
            inflater.push(chunk, final);
            return total - before;
          },
          update,
          profile,
          ratio
        );
      }
      check(total === length, 'ZIPの展開サイズが一致しません');
      blob = new Blob(parts);
    } else throw Error('未対応のZIP圧縮方式: ' + method);
    await onEntry(name, blob);
    progress(index + 1, count, name, compressed, compressed);
    if (performance.now() - lastYield >= 40) {
      await pause();
      lastYield = performance.now();
    }
  }
}

class UnityTarReader {
  constructor(relevant) {
    this.relevant = relevant;
    this.assets = new Map();
    this.pendingPaths = new Set();
    this.header = new Uint8Array(512);
    this.headerSize = 0;
    this.remaining = 0;
    this.padding = 0;
    this.entry = null;
    this.done = false;
  }
  begin() {
    const header = this.header;
    if (header.every((v) => v === 0)) {
      this.done = true;
      return;
    }
    const name = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/, '').trim();
    const octal = decoder.decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim();
    check(/^[0-7]+$/.test(octal), 'UnityPackageのTARサイズが不正です');
    const size = parseInt(octal, 8);
    check(Number.isSafeInteger(size) && size >= 0);
    this.remaining = size;
    this.padding = (512 - (size % 512)) % 512;
    const [guid, type] = name.split('/');
    this.entry = null;
    if (/^[a-f0-9]{32}$/i.test(guid || '') && ['pathname', 'asset', 'asset.meta'].includes(type)) {
      let asset = this.assets.get(guid);
      if (!asset) {
        asset = {};
        this.assets.set(guid, asset);
      }
      // pathname may follow asset in a UnityPackage. Keep the asset as Blob
      // chunks until the path is known, then drop irrelevant data immediately.
      const keep = type === 'pathname' || !asset.path || this.relevant(asset.path);
      if (keep) this.entry = { asset, type, parts: [] };
      if (type === 'pathname') check(size <= 1024 * 1024, 'UnityPackageのパスが長すぎます');
    }
    if (!size) this.finishEntry();
  }
  finishEntry() {
    if (this.entry) {
      const { asset, type, parts } = this.entry;
      asset[type] = new Blob(parts);
      if (type === 'pathname') this.pendingPaths.add(asset);
      this.entry = null;
    }
  }
  push(chunk) {
    let p = 0;
    while (p < chunk.length && !this.done) {
      if (this.remaining) {
        const n = Math.min(this.remaining, chunk.length - p);
        if (this.entry) this.entry.parts.push(new Blob([chunk.subarray(p, p + n)]));
        p += n;
        this.remaining -= n;
        if (!this.remaining) this.finishEntry();
      } else if (this.padding) {
        const n = Math.min(this.padding, chunk.length - p);
        p += n;
        this.padding -= n;
      } else {
        const n = Math.min(512 - this.headerSize, chunk.length - p);
        this.header.set(chunk.subarray(p, p + n), this.headerSize);
        p += n;
        this.headerSize += n;
        if (this.headerSize === 512) {
          this.headerSize = 0;
          this.begin();
        }
      }
    }
  }
  async flushPaths() {
    for (const asset of this.pendingPaths) {
      if (asset.pathname) {
        asset.path = (await asset.pathname.text()).replace(/\0.*$/, '').trim();
        delete asset.pathname;
        if (!this.relevant(asset.path)) {
          delete asset.asset;
          delete asset['asset.meta'];
        }
      }
    }
    this.pendingPaths.clear();
  }
  async results() {
    check(!this.remaining && !this.headerSize, 'UnityPackageが途中で終了しました');
    await this.flushPaths();
    const result = [];
    for (const [guid, asset] of this.assets) {
      if (!asset.path || !asset.asset || !this.relevant(asset.path)) continue;
      const path = asset.path.replace(/\\/g, '/'),
        name = path.split('/').pop();
      result.push({ path, name, guid, blob: asset.asset });
      if (/\.fbx$/i.test(name) && asset['asset.meta'])
        result.push({ path: path + '.meta', name: name + '.meta', guid: '', blob: asset['asset.meta'] });
    }
    return result;
  }
}
export async function readUnityPackage(
  file,
  relevant,
  fflate = fflateLib,
  progress = () => {},
  profileName = archiveProfile()
) {
  const profile = settings(profileName),
    reader = new UnityTarReader(relevant);
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const gzip = head[0] === 0x1f && head[1] === 0x8b;
  const native = gzip ? nativeInflater('gzip', profile) : null;
  if (native) {
    await feedNative(
      file,
      native,
      async (chunk) => {
        reader.push(chunk);
        if (reader.pendingPaths.size) await reader.flushPaths();
      },
      progress,
      profile
    );
  } else {
    let output = 0;
    const gunzip = gzip
      ? new fflate.Gunzip((chunk) => {
          output += chunk.length;
          reader.push(chunk);
        })
      : null;
    await feedBlob(
      file,
      async (bytes, final) => {
        output = 0;
        if (gunzip) gunzip.push(bytes, final);
        else {
          reader.push(bytes);
          output = bytes.length;
        }
        if (reader.pendingPaths.size) await reader.flushPaths();
        return output;
      },
      progress,
      profile,
      gzip ? 4 : 1
    );
  }
  return reader.results();
}
