// Electron ignores `"type": "module"` for preload scripts and only loads ESM
// preloads from `.mjs` files, so this entry point imports the compiled bridge.
import './preload.js';
