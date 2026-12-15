/**
 * Third-party libraries, loaded on demand. head/assets.html lists the vendor
 * scripts of the page's features in the #icy-vendor JSON block (fingerprinted
 * URL and Subresource Integrity hash). loadVendor(name) inserts a feature's
 * scripts once, in order, and resolves when the last one has run.
 * vendorScripts(name) only lists them, for a module that loads a script
 * somewhere else (the WeChat preview frame).
 *
 * Every feature bundle carries its own copy of this module, so the record of
 * inserted scripts lives on globalThis: a large library (Pele, ~680 KB) is
 * never fetched or run twice. A script that fails is removed and forgotten,
 * so a later call tries again instead of failing forever.
 */
globalThis.__icyVendor ??= new Map();
const scripts = globalThis.__icyVendor; // src -> promise

export function vendorScripts(name) {
  try {
    const data = JSON.parse(document.getElementById("icy-vendor")?.textContent || "{}");
    return Array.isArray(data[name]) ? data[name] : [];
  } catch {
    return [];
  }
}

function insert({ src, integrity }) {
  if (!scripts.has(src)) {
    const script = document.createElement("script");
    script.src = src;
    if (integrity) {
      script.integrity = integrity;
      script.crossOrigin = "anonymous";
    }
    scripts.set(
      src,
      new Promise((resolve, reject) => {
        script.onload = resolve;
        script.onerror = () => {
          script.remove();
          scripts.delete(src);
          reject(new Error(`could not load ${src}`));
        };
        document.head.append(script);
      }),
    );
  }
  return scripts.get(src);
}

export function loadVendor(name) {
  const list = vendorScripts(name);
  if (!list.length) return Promise.reject(new Error(`no vendor scripts for "${name}"`));
  return list.reduce((ready, script) => ready.then(() => insert(script)), Promise.resolve());
}
