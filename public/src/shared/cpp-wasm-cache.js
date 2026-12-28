// public/src/shared/cpp-wasm-cache.js
// The downloaded C++ compiler (~60 MB unpacked), shared by the notebook runtime and the AI Agent plugin.
// `size` = unpacked bytes (stored); `gzSize` = bytes of the gzip copy the site hosts (downloaded).
export const CACHE_NAME = "basmagi-cpp-wasm-v2";
const OLD_CACHE_NAMES = ["basmagi-cpp-wasm-v1"];
const keyOf = (name) => new URL("/__cpp-wasm/" + name, self.location.origin).href;
export const WASM_ASSETS = [
  { name: "clang", size: 31214472, gzSize: 10519130 },
  { name: "lld", size: 19490094, gzSize: 6705463 },
  { name: "memfs", size: 345442, gzSize: 18552 },
  { name: "sysroot.tar", size: 9297920, gzSize: 1812643 }
];
export const TOTAL_WASM_SIZE = WASM_ASSETS.reduce((sum, a) => sum + a.size, 0);
export const TOTAL_WASM_DOWNLOAD = WASM_ASSETS.reduce((sum, a) => sum + a.gzSize, 0);
const CDN_BASE = "https://binji.github.io/wasm-clang/";
const SCRIPT_URL = typeof HTMLScriptElement !== "undefined" && document.currentScript instanceof HTMLScriptElement ? document.currentScript.src : "";
const gzUrl = (name) => new URL(`../wasm-clang/${name}.gz`, SCRIPT_URL || new URL("/assets/notebook-runtime-cpp/", self.location.origin)).href;
export async function isWasmCached() {
  if (typeof caches === "undefined") return false;
  try {
    const hasCache = await caches.has(CACHE_NAME);
    if (!hasCache) return false;
    const cache = await caches.open(CACHE_NAME);
    for (const asset of WASM_ASSETS) {
      const match = await cache.match(keyOf(asset.name));
      if (!match) return false;
    }
    return true;
  } catch {
    return false;
  }
}
export async function getCachedAsset(name) {
  if (typeof caches === "undefined") return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    const match = await cache.match(keyOf(name));
    if (!match) return null;
    return await match.arrayBuffer();
  } catch {
    return null;
  }
}
export async function deleteWasmCache() {
  if (typeof caches === "undefined") return false;
  try {
    return await caches.delete(CACHE_NAME);
  } catch {
    return false;
  }
}
async function gunzip(buf) {
  if (buf.length < 2 || buf[0] !== 31 || buf[1] !== 139) return null;
  if (typeof DecompressionStream === "undefined") return null;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
async function fetchBytes(url, signal, onBytes) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  for (; ; ) {
    if (signal?.aborted) {
      await reader.cancel();
      throw new Error("Download cancelled.");
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onBytes(value.byteLength);
    }
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
export async function downloadWasmAssets(onProgress, signal) {
  if (typeof caches === "undefined") {
    throw new Error("CacheStorage is not supported in this browser.");
  }
  let transferred = 0;
  let expected = TOTAL_WASM_DOWNLOAD;
  const downloaded = [];
  for (const asset of WASM_ASSETS) {
    if (signal?.aborted) throw new Error("Download cancelled.");
    const report = (n) => {
      transferred += n;
      onProgress({ loaded: transferred, total: expected, percent: Math.min(99, Math.round(transferred / expected * 100)), currentFile: asset.name });
    };
    let buffer = null;
    const before = transferred;
    try {
      const packed = await fetchBytes(gzUrl(asset.name), signal, report);
      if (packed) buffer = await gunzip(packed);
    } catch (e) {
      if (signal?.aborted || /cancelled/i.test(String(e?.message))) throw e;
    }
    if (!buffer) {
      expected += Math.max(0, asset.size - asset.gzSize) + (transferred - before);
      const raw = await fetchBytes(`${CDN_BASE}${asset.name}`, signal, report);
      if (!raw) throw new Error(`Failed to fetch ${asset.name}`);
      buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    }
    downloaded.push({ name: asset.name, buffer, type: asset.name.endsWith(".tar") ? "application/x-tar" : "application/octet-stream" });
  }
  for (const old of OLD_CACHE_NAMES) {
    try {
      await caches.delete(old);
    } catch {
    }
  }
  const cache = await caches.open(CACHE_NAME);
  for (const item of downloaded) {
    await cache.put(keyOf(item.name), new Response(item.buffer, {
      headers: { "content-type": item.type, "content-length": String(item.buffer.byteLength) }
    }));
  }
  onProgress({ loaded: expected, total: expected, percent: 100, currentFile: "" });
}
