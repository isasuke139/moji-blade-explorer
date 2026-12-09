import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

/**
 * Install minimal Node.js v22 browser/WASM polyfills and dynamically import
 * the mirrored Moji Blade v4.0.0 modules from engineDir.
 */
export async function loadMojiBladeEngine(engineDir = '/content/moji_blade_v4') {
  const absDir = path.resolve(engineDir);
  const origFetch = globalThis.fetch;

  globalThis.fetch = async (url, options) => {
    const urlStr = url.toString();
    let filePath = null;
    if (urlStr.startsWith('file://')) {
      filePath = fileURLToPath(urlStr);
    } else {
      try {
        const u = new URL(urlStr);
        const pathname = u.pathname.replace(/^\/games\/moji-blade\//, '').replace(/^\//, '');
        const cand = path.resolve(absDir, pathname);
        if (fs.existsSync(cand)) filePath = cand;
      } catch {
        const cand = path.resolve(absDir, urlStr.replace(/^\.\//, ''));
        if (fs.existsSync(cand)) filePath = cand;
      }
    }
    if (filePath && fs.existsSync(filePath)) {
      const data = await fs.promises.readFile(filePath);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
        text: async () => data.toString('utf-8'),
        json: async () => JSON.parse(data.toString('utf-8')),
      };
    }
    return origFetch ? origFetch(url, options) : { ok: false, status: 404 };
  };

  WebAssembly.instantiateStreaming = async (respPromise, importObject) => {
    const resp = await respPromise;
    const bytes = await resp.arrayBuffer();
    return await WebAssembly.instantiate(bytes, importObject);
  };

  globalThis.window = globalThis;
  globalThis.self = globalThis;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Node.js' },
      configurable: true,
      writable: true,
    });
  } catch {}
  try {
    Object.defineProperty(globalThis, 'location', {
      value: { href: 'https://tsukuruum.pages.dev/games/moji-blade/', origin: 'https://tsukuruum.pages.dev' },
      configurable: true,
      writable: true,
    });
  } catch {}

  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  globalThis.document = {
    createElement: (tag) =>
      tag === 'canvas'
        ? {
            width: 128,
            height: 128,
            getContext: () => ({
              measureText: () => ({
                actualBoundingBoxLeft: 0,
                actualBoundingBoxRight: 10,
                actualBoundingBoxAscent: 10,
                actualBoundingBoxDescent: 0,
              }),
              fillText: () => {},
              clearRect: () => {},
              getImageData: () => ({ data: new Uint8Array(128 * 128 * 4) }),
            }),
          }
        : {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    head: { appendChild: () => {} },
    body: { appendChild: () => {} },
    fonts: { add: () => {} },
  };
  if (typeof globalThis.FontFace === 'undefined') {
    globalThis.FontFace = class {
      async load() {
        return this;
      }
    };
  }

  const prevCwd = process.cwd();
  process.chdir(absDir);
  try {
    const rapierMod = await import(pathToFileURL(path.join(absDir, 'vendor/rapier.js')).href);
    const physics = await import(pathToFileURL(path.join(absDir, 'physics.js')).href);
    const glyphMod = await import(pathToFileURL(path.join(absDir, 'glyph.js')).href);
    const configMod = await import(pathToFileURL(path.join(absDir, 'config.js')).href);
    const symMod = await import(pathToFileURL(path.join(absDir, 'glyph-symmetry.js')).href);
    const catMod = await import(pathToFileURL(path.join(absDir, 'character-category.js')).href);
    const restMod = await import(pathToFileURL(path.join(absDir, 'match-glyph-restriction.js')).href);
    const stagesMod = await import(pathToFileURL(path.join(absDir, 'stages.js')).href);

    await physics.initPhysics();
    return {
      RAPIER: rapierMod.default,
      ...physics,
      ...glyphMod,
      ...configMod,
      ...symMod,
      ...catMod,
      ...restMod,
      ...stagesMod,
    };
  } finally {
    process.chdir(prevCwd);
  }
}

/**
 * Enumerate supported cmap characters for a loaded GlyphLibrary in codepoint order.
 */
export function listSupportedChars(lib) {
  const cmap = lib.font.tables.cmap.glyphIndexMap;
  const codes = Object.keys(cmap)
    .map(Number)
    .filter((c) => Number.isInteger(c) && c >= 0x20 && !(c >= 0x7f && c <= 0x9f) && !(c >= 0xd800 && c <= 0xdfff))
    .sort((a, b) => a - b);

  const out = [];
  const seen = new Set();
  for (const code of codes) {
    let ch;
    try {
      ch = String.fromCodePoint(code);
    } catch {
      continue;
    }
    if (!ch || ch.includes('\ufffd')) continue;
    if (!lib.supports(ch)) continue;
    const norm = ch.normalize('NFC');
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}
