// The implementation is shared with the AI Agent: public/src/shared/cpp-wasm-cache.js
export { CACHE_NAME, WASM_ASSETS, TOTAL_WASM_SIZE, TOTAL_WASM_DOWNLOAD, isWasmCached, getCachedAsset, deleteWasmCache, downloadWasmAssets } from '../../../public/src/shared/cpp-wasm-cache.js';
export interface DownloadProgress { loaded: number; total: number; percent: number; currentFile: string }
