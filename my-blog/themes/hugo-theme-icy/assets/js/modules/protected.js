/**
 * Unlock protected posts in the browser.
 *
 * Sealed page (production, after tools/protect/seal.mjs):
 *   #icy-protected-config  { version: 2, payload: "protected-content.plb", mediaBytes }
 *   #icy-protected-assets  { css?: { href, integrity }, js?: { src, integrity } }
 *                          (deferred post-unlock feature CSS/JS loaded only after
 *                          the password succeeds)
 *   PLB2 payload: "PLB2" | u32 header length | header JSON | AES-256-GCM ciphertext
 *                 AAD: "hugo-protected:v2:<route>"
 *                 plaintext: u32 manifest length | manifest JSON | html
 *                 Each referenced bundle asset lives in its own AES-256-GCM .plm
 *                 blob (shared across translations) decrypted only after the
 *                 password is verified, with live progress feedback.
 *   Also supports legacy PLB1 monolithic payloads.
 *
 * Unsealed page (hugo server): the build markers are still present, so the
 * password is checked against them and the source is shown as is — a preview
 * of the unlock flow for authors. Never deploy unsealed output.
 *
 * After deferred assets load and content renders, contentReady() lets every
 * feature enhance the new content.
 */
import { contentReady } from "./content-ready.js";

const MAGIC_V1 = "PLB1";
const MAGIC_V2 = "PLB2";
const ASSET_WAIT_MS = 4000;
const MEDIA_CONCURRENCY = 6;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function initProtected() {
  const root = document.querySelector("[data-protected]");
  if (!root) return;
  const lock = root.querySelector("[data-protected-lock]");
  const form = root.querySelector("[data-protected-form]");
  const input = form?.querySelector('input[type="password"]');
  const button = form?.querySelector('button[type="submit"]');
  const status = root.querySelector("[data-protected-status]");
  const slot = root.querySelector("[data-protected-content]");
  if (!lock || !form || !input || !button || !status || !slot) return;
  const text = root.dataset;

  const sealed = readJSON(document.getElementById("icy-protected-config")?.textContent);
  const unlockAssets = readJSON(document.getElementById("icy-protected-assets")?.textContent);
  const buildRaw = document.getElementById("icy-protected-build")?.textContent;
  const sourceRaw = document.getElementById("icy-protected-source")?.textContent;
  const blobURLs = [];

  const payloadLoader = sealed?.payload
    ? createPayloadLoader(new URL(sealed.payload, location.origin + normalizeRoute(location.pathname)))
    : null;

  let assetsPromise = null;
  const ensureUnlockAssets = () => {
    if (!unlockAssets) return Promise.resolve();
    assetsPromise ??= loadUnlockAssets(unlockAssets).catch(() => {
      assetsPromise = null;
    });
    return assetsPromise;
  };

  const setState = (state, message) => {
    lock.dataset.state = state;
    status.textContent = message;
    const working = state === "working";
    input.disabled = working;
    button.disabled = working;
  };

  const fail = (message) => {
    setState("error", message);
    input.focus();
    input.select();
  };

  const render = async (html, files = []) => {
    await ensureUnlockAssets();
    const assets = new Map();
    for (const file of files) {
      const url = URL.createObjectURL(new Blob([file.bytes], { type: file.mime }));
      blobURLs.push(url);
      assets.set(safeDecode(file.url), { url, download: !/^(image|audio|video)\//.test(file.mime), name: file.name.split("/").at(-1) });
    }
    const template = document.createElement("template");
    template.innerHTML = html;
    if (assets.size) rewriteReferences(template.content, assets);
    slot.replaceChildren(template.content);
    slot.hidden = false;
    lock.hidden = true;
    slot.focus({ preventScroll: true });
    contentReady(slot);
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const password = input.value;
    if (!password) return fail(text.textEmpty);

    if (sealed?.payload) {
      if (!globalThis.crypto?.subtle) return fail(text.textUnsupported);
      setState("working", text.textWorking);
      try {
        const result = await decryptPayload(payloadLoader, password);
        // Password succeeded: load deferred feature CSS/JS and media blobs in parallel.
        const assetLoad = ensureUnlockAssets();
        let files = result.files;
        if (result.blobs?.length) {
          const total = result.blobs.length;
          const label = text.textLoadingMedia || text.textWorking;
          setState("working", `${label} (0/${total})`);
          files = await decryptMediaBlobs(result.blobs, (done) => {
            setState("working", `${label} (${done}/${total})`);
          });
        }
        await assetLoad;
        setState("done", "");
        await render(result.html, files);
      } catch (error) {
        const wrong = error?.name === "OperationError";
        fail(wrong ? text.textWrong : text.textUnavailable);
      }
      return;
    }

    // Unsealed development preview.
    const build = readJSON(buildRaw ? decodeBase64Text(buildRaw) : "");
    if (!build || sourceRaw == null) return fail(text.textUnavailable);
    if (password !== build.password) return fail(text.textWrong);
    console.warn("[icy] Unsealed protected page: preview only. Run tools/protect/seal.mjs before deploying.");
    setState("working", text.textWorking);
    await render(decodeBase64Text(sourceRaw));
    setState("done", "");
  });

  // Release the decrypted files when the page is really discarded — not when
  // it goes into the back/forward cache, where coming back must still work.
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) for (const u of blobURLs.splice(0)) URL.revokeObjectURL(u);
  });
}

function loadUnlockAssets({ css, js }) {
  const tasks = [];
  if (css?.href && ![...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.getAttribute("href") === css.href)) {
    tasks.push(new Promise((resolve) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = css.href;
      if (css.integrity) {
        link.integrity = css.integrity;
        link.crossOrigin = "anonymous";
      }
      link.onload = link.onerror = resolve;
      window.setTimeout(resolve, ASSET_WAIT_MS);
      document.head.append(link);
    }));
  }
  if (js?.src && ![...document.querySelectorAll('script[type="module"]')].some((s) => s.getAttribute("src") === js.src)) {
    tasks.push(new Promise((resolve) => {
      const script = document.createElement("script");
      script.type = "module";
      script.src = js.src;
      if (js.integrity) {
        script.integrity = js.integrity;
        script.crossOrigin = "anonymous";
      }
      script.onload = script.onerror = resolve;
      window.setTimeout(resolve, ASSET_WAIT_MS);
      document.head.append(script);
    }));
  }
  return Promise.all(tasks);
}

function readJSON(raw) {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function base64ToBytes(value) {
  const binary = atob(String(value).replace(/\s+/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const decodeBase64Text = (value) => decoder.decode(base64ToBytes(value));

function createPayloadLoader(url) {
  let pending = null;
  return () => {
    if (!pending) {
      pending = (async () => {
        let response;
        try {
          response = await fetch(url, { cache: "no-cache" });
        } catch {
          throw new Error("unavailable");
        }
        if (!response.ok) throw new Error("unavailable");
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length < 9) throw new Error("format");
        const magic = decoder.decode(bytes.subarray(0, 4));
        if (magic !== MAGIC_V1 && magic !== MAGIC_V2) throw new Error("format");
        const headerLength = new DataView(bytes.buffer, bytes.byteOffset + 4, 4).getUint32(0);
        const header = readJSON(decoder.decode(bytes.subarray(8, 8 + headerLength)));
        const expectedVersion = magic === MAGIC_V2 ? 2 : 1;
        if (
          header?.version !== expectedVersion || header.kdf !== "PBKDF2-SHA-256"
          || !Number.isSafeInteger(header.iterations) || header.iterations < 100000 || header.iterations > 10000000
          || normalizeRoute(header.route) !== normalizeRoute(location.pathname)
        ) throw new Error("format");
        return { header, ciphertext: bytes.subarray(8 + headerLength) };
      })().catch((error) => {
        // A failed fetch must not pin the error for the page lifetime.
        pending = null;
        throw error;
      });
    }
    return pending;
  };
}

async function decryptPayload(load, password) {
  const { header, ciphertext } = await load();

  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: base64ToBytes(header.salt), iterations: header.iterations },
    material, { name: "AES-GCM", length: 256 }, false, ["decrypt"],
  );
  const aadPrefix = header.version === 2 ? "hugo-protected:v2:" : "hugo-protected:v1:";
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(header.iv), tagLength: 128, additionalData: encoder.encode(`${aadPrefix}${header.route}`) },
    key, ciphertext,
  ));

  const manifestLength = new DataView(plaintext.buffer, plaintext.byteOffset, 4).getUint32(0);
  const manifest = readJSON(decoder.decode(plaintext.subarray(4, 4 + manifestLength)));
  if (!manifest?.html || !Array.isArray(manifest.files)) throw new Error("format");
  const data = plaintext.subarray(4 + manifestLength);
  const part = ({ offset, length }) => {
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || offset + length > data.length) throw new Error("format");
    return data.subarray(offset, offset + length);
  };
  const html = decoder.decode(part(manifest.html));
  if (manifest.version === 2) {
    return { html, files: [], blobs: manifest.files };
  }
  return {
    html,
    files: manifest.files.map((f) => ({ url: f.url, name: f.name, mime: f.mime, bytes: part(f) })),
    blobs: [],
  };
}

async function decryptMediaBlobs(blobs, onProgress) {
  const results = new Array(blobs.length);
  let next = 0;
  let done = 0;

  const worker = async () => {
    while (next < blobs.length) {
      const index = next++;
      const entry = blobs[index];
      let response;
      try {
        response = await fetch(new URL(entry.blob, location.origin));
      } catch {
        throw new Error("unavailable");
      }
      if (!response.ok) throw new Error("unavailable");
      const ciphertext = new Uint8Array(await response.arrayBuffer());
      const key = await crypto.subtle.importKey("raw", base64ToBytes(entry.key), { name: "AES-GCM" }, false, ["decrypt"]);
      let bytes;
      try {
        bytes = new Uint8Array(await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: base64ToBytes(entry.iv), tagLength: 128, additionalData: encoder.encode(`hugo-protected:v2:asset:${entry.url}`) },
          key, ciphertext,
        ));
      } catch {
        // Content payload already verified the password; a bad media blob is unavailable/corrupt, not a wrong password.
        throw new Error("format");
      }
      results[index] = { url: entry.url, name: entry.name, mime: entry.mime, bytes };
      onProgress(++done);
    }
  };

  await Promise.all(Array.from({ length: Math.min(MEDIA_CONCURRENCY, blobs.length) }, worker));
  return results;
}

function safeDecode(path) {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

export function normalizeRoute(path) {
  const route = safeDecode(path.startsWith("/") ? path : `/${path}`).replace(/\/index\.html$/, "/");
  return route.endsWith("/") ? route : `${route}/`;
}

// HTML srcset candidates: the URL runs to whitespace (so data: URIs keep their
// commas), then a descriptor runs to the next comma.
function parseSrcset(value) {
  const candidates = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i])) i++;
    if (i >= value.length) break;
    const from = i;
    while (i < value.length && !/\s/.test(value[i])) i++;
    let url = value.slice(from, i);
    let descriptor = "";
    if (url.endsWith(",")) {
      url = url.replace(/,+$/, "");
    } else {
      const start = i;
      while (i < value.length && value[i] !== ",") i++;
      descriptor = value.slice(start, i).trim();
      i++;
    }
    if (url) candidates.push(descriptor ? `${url} ${descriptor}` : url);
  }
  return candidates;
}

function rewriteReferences(root, assets) {
  const swap = (value) => {
    if (!value || /^(#|data:|blob:)/.test(value)) return null;
    try {
      const url = new URL(value, document.baseURI);
      const asset = assets.get(safeDecode(url.pathname));
      return asset ? { value: asset.url + url.hash, asset } : null;
    } catch {
      return null;
    }
  };
  for (const el of root.querySelectorAll("*")) {
    for (const name of ["src", "href", "poster"]) {
      const hit = swap(el.getAttribute(name));
      if (!hit) continue;
      el.setAttribute(name, hit.value);
      if (name === "href" && el.tagName === "A" && hit.asset.download) el.setAttribute("download", hit.asset.name);
    }
    const srcset = el.getAttribute("srcset");
    if (srcset) {
      el.setAttribute("srcset", parseSrcset(srcset).map((candidate) => {
        const space = candidate.search(/\s/);
        const hit = swap(space === -1 ? candidate : candidate.slice(0, space));
        return hit ? hit.value + (space === -1 ? "" : candidate.slice(space)) : candidate;
      }).join(", "));
    }
    // Live Photos keep their clip in data-live-video; other data-* attributes
    // may hold a bundle URL as well.
    for (const attribute of [...el.attributes]) {
      if (!attribute.name.startsWith("data-")) continue;
      const hit = swap(attribute.value);
      if (hit) el.setAttribute(attribute.name, hit.value);
    }
    const style = el.getAttribute("style");
    if (style?.includes("url(")) {
      el.setAttribute("style", style.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (full, q, src) => {
        const hit = swap(src);
        return hit ? `url(${q}${hit.value}${q})` : full;
      }));
    }
  }
}
