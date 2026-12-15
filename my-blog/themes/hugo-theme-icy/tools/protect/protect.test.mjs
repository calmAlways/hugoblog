import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { normalizeRoute } from "../../assets/js/modules/protected.js";
import { BUILD_ID, CONFIG_ID, PAYLOAD_NAME, SOURCE_ID, seal } from "./seal.mjs";
import { verify } from "./verify.mjs";

async function withSite(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "icy-protect-test-"));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function markers({ route, password = "secret", termRoutes = [], source = "<p>private body</p>" }) {
  const build = Buffer.from(JSON.stringify({ version: 1, password, route, termRoutes })).toString("base64");
  const body = Buffer.from(source).toString("base64");
  return `<script id="${BUILD_ID}" type="text/plain">${build}</script>\n<script id="${SOURCE_ID}" type="text/plain">${body}</script>`;
}

async function writePage(site, rel, options) {
  const dir = path.join(site, rel);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "index.html"), `<!doctype html><html><body>${markers(options)}</body></html>`);
  return dir;
}

describe("protected post pipeline", () => {
  it("rejects uglyURLs output instead of publishing plaintext", async () => {
    await withSite(async (site) => {
      await fs.mkdir(path.join(site, "posts"), { recursive: true });
      const html = `<!doctype html><html><body>${markers({ route: "/posts/secret/" })}</body></html>`;
      await fs.writeFile(path.join(site, "posts", "secret.html"), html);

      await assert.rejects(seal(site), /uglyURLs/);
      const report = await verify(site);
      assert.ok(report.errors.some((error) => /uglyURLs/.test(error)), report.errors.join("\n"));
    });
  });

  it("seals and verifies a baseURL with a subpath", async () => {
    await withSite(async (site) => {
      const dir = await writePage(site, "posts/secret", {
        route: "/blog/posts/secret/",
        source: `<p>${"The quiet garden keeps a long private paragraph that must never reach the public output. ".repeat(3)}</p>`,
      });
      await fs.writeFile(path.join(dir, "photo.txt"), "attachment");

      const report = await seal(site);
      assert.deepEqual(report.sealed.map((page) => page.route), ["/blog/posts/secret/"]);

      const payload = await fs.readFile(path.join(dir, PAYLOAD_NAME));
      const header = JSON.parse(payload.subarray(8, 8 + payload.readUInt32BE(4)).toString("utf8"));
      assert.equal(header.route, "/blog/posts/secret/");

      const html = await fs.readFile(path.join(dir, "index.html"), "utf8");
      assert.ok(html.includes(CONFIG_ID));
      assert.ok(!html.includes(BUILD_ID) && !html.includes(SOURCE_ID));
      await assert.rejects(fs.stat(path.join(dir, "photo.txt")));

      const result = await verify(site);
      assert.deepEqual(result.errors, []);
      assert.deepEqual(result.protectedPages, ["/blog/posts/secret/"]);
    });
  });

  it("rejects a removed private term that survives in an absolute sitemap URL", async () => {
    await withSite(async (site) => {
      await writePage(site, "posts/secret", { route: "/blog/posts/secret/", termRoutes: ["/blog/tags/security/"] });
      const termDir = path.join(site, "tags", "security");
      await fs.mkdir(termDir, { recursive: true });
      await fs.writeFile(path.join(termDir, "index.html"), '<!doctype html><html><body><span data-icy-term-public="0"></span></body></html>');
      await fs.writeFile(
        path.join(site, "sitemap.xml"),
        "<urlset><url><loc>https://example.com/blog/tags/security/</loc></url></urlset>",
      );

      await assert.rejects(seal(site), /still referenced in sitemap\.xml/);
    });
  });

  it("rejects a public file that still carries the protected text", async () => {
    await withSite(async (site) => {
      const body = "A private paragraph that is long enough to be recognizable anywhere in the public output, so sealing must remove every copy of it.";
      await writePage(site, "posts/secret", { route: "/posts/secret/", source: `<p>${body}</p>` });
      await fs.writeFile(path.join(site, "data.json"), JSON.stringify({ text: body }));

      await assert.rejects(seal(site), /contains plaintext from protected page \/posts\/secret\//);
    });
  });

  it("shares encrypted media blobs across translations without duplicating bytes", async () => {
    await withSite(async (site) => {
      const enDir = await writePage(site, "posts/secret", {
        route: "/posts/secret/",
        source: '<p><img src="/posts/secret/photo.webp" alt="x"></p>',
      });
      const zhDir = await writePage(site, "zh-cn/posts/secret", {
        route: "/zh-cn/posts/secret/",
        source: '<p><img src="/posts/secret/photo.webp" alt="x"></p>',
      });
      await fs.writeFile(path.join(enDir, "photo.webp"), Buffer.alloc(64 * 1024, 7));

      const report = await seal(site);
      assert.equal(report.sealed.length, 2);
      // Content payloads are tiny (< 2 KB each), not 64 KB+ each.
      for (const page of report.sealed) assert.ok(page.bytes < 4096, `content payload too large: ${page.bytes}`);
      // Only the owning English directory has the .plm blob; Chinese translation references it.
      const enFiles = await fs.readdir(enDir);
      const zhFiles = await fs.readdir(zhDir);
      assert.equal(enFiles.filter((f) => f.endsWith(".plm")).length, 1);
      assert.equal(zhFiles.filter((f) => f.endsWith(".plm")).length, 0);

      const result = await verify(site);
      assert.deepEqual(result.errors, []);
    });
  });

  it("runs as a script from a path with spaces and non-ASCII characters", async () => {
    await withSite(async (site) => {
      // A copy of the tools under an awkward path: the run must not turn into a silent no-op.
      const tools = path.join(site, "my site 站点", "protect");
      await fs.mkdir(tools, { recursive: true });
      const here = path.dirname(fileURLToPath(import.meta.url));
      for (const name of ["seal.mjs", "verify.mjs"]) await fs.copyFile(path.join(here, name), path.join(tools, name));
      const out = path.join(site, "public");
      await writePage(out, "posts/secret", { route: "/posts/secret/" });

      const unsealed = spawnSync(process.execPath, [path.join(tools, "verify.mjs"), out], { encoding: "utf8" });
      assert.equal(unsealed.status, 1, unsealed.stderr);
      assert.match(unsealed.stderr, /unsealed protected content/);

      const sealing = spawnSync(process.execPath, [path.join(tools, "seal.mjs"), out], { encoding: "utf8" });
      assert.equal(sealing.status, 0, sealing.stderr);
      const sealed = spawnSync(process.execPath, [path.join(tools, "verify.mjs"), out], { encoding: "utf8" });
      assert.equal(sealed.status, 0, sealed.stderr);
      assert.match(sealed.stdout, /protected output verified/);
    });
  });

  it("normalizes index.html and missing trailing slashes to one route", () => {
    assert.equal(normalizeRoute("/posts/x"), "/posts/x/");
    assert.equal(normalizeRoute("/posts/x/"), "/posts/x/");
    assert.equal(normalizeRoute("/posts/x/index.html"), "/posts/x/");
    assert.equal(normalizeRoute("/index.html"), "/");
  });
});
