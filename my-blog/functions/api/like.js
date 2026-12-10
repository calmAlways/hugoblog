const JSON_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

function validateSlug(value) {
  if (
    typeof value !== "string" ||
    value.length < 3 ||
    value.length > 300 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    !value.endsWith("/") ||
    /[\\\u0000-\u001f\u007f?#]/.test(value)
  ) {
    throw new HttpError(400, "无效的文章标识");
  }

  const segments = value.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new HttpError(400, "无效的文章标识");
  }

  return value;
}

async function readSlug(request) {
  if (request.method === "GET") {
    return validateSlug(new URL(request.url).searchParams.get("slug"));
  }

  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "请求必须使用 JSON");
  }

  let body;
  try {
    body = await request.json();
  } catch {
    throw new HttpError(400, "请求正文不是有效的 JSON");
  }

  return validateSlug(body?.slug);
}

function validateWriteRequest(request) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== new URL(request.url).origin) {
    throw new HttpError(403, "不允许跨站修改点赞");
  }

  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite === "cross-site") {
    throw new HttpError(403, "不允许跨站修改点赞");
  }
}

async function createVisitorHash(request, slug, env) {
  if (typeof env.LIKE_HASH_SECRET !== "string" || env.LIKE_HASH_SECRET.length < 32) {
    throw new Error("LIKE_HASH_SECRET is missing or too short");
  }

  let ip = request.headers.get("CF-Connecting-IP");
  if (!ip && env.ALLOW_LOCAL_IP_FALLBACK === "true") {
    ip = "127.0.0.1";
  }
  if (!ip) {
    throw new Error("CF-Connecting-IP is missing");
  }

  const userAgent = request.headers.get("User-Agent") || "";
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(env.LIKE_HASH_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const input = encoder.encode(JSON.stringify([ip.trim(), userAgent, slug]));
  const signature = await crypto.subtle.sign("HMAC", key, input);

  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function countQuery(env, slug) {
  return env.DB.prepare("SELECT COUNT(*) AS count FROM likes WHERE slug = ?1").bind(slug);
}

function likedQuery(env, slug, visitorHash) {
  return env.DB.prepare(
    "SELECT 1 AS liked FROM likes WHERE slug = ?1 AND visitor_hash = ?2 LIMIT 1",
  ).bind(slug, visitorHash);
}

function stateFromResults(countResult, likedResult) {
  return {
    count: Number(countResult.results[0]?.count || 0),
    liked: likedResult.results.length > 0,
  };
}

async function handleGet(env, slug, visitorHash) {
  const [countResult, likedResult] = await env.DB.batch([
    countQuery(env, slug),
    likedQuery(env, slug, visitorHash),
  ]);

  return json(stateFromResults(countResult, likedResult));
}

async function handlePost(env, slug, visitorHash) {
  const [, countResult, likedResult] = await env.DB.batch([
    env.DB.prepare(
      "INSERT OR IGNORE INTO likes (slug, visitor_hash) VALUES (?1, ?2)",
    ).bind(slug, visitorHash),
    countQuery(env, slug),
    likedQuery(env, slug, visitorHash),
  ]);

  return json(stateFromResults(countResult, likedResult));
}

async function handleDelete(env, slug, visitorHash) {
  const [, countResult, likedResult] = await env.DB.batch([
    env.DB.prepare("DELETE FROM likes WHERE slug = ?1 AND visitor_hash = ?2").bind(
      slug,
      visitorHash,
    ),
    countQuery(env, slug),
    likedQuery(env, slug, visitorHash),
  ]);

  return json(stateFromResults(countResult, likedResult));
}

export async function onRequest(context) {
  const { request, env } = context;

  try {
    if (!["GET", "POST", "DELETE"].includes(request.method)) {
      return json({ error: "不支持的请求方法" }, 405, { Allow: "GET, POST, DELETE" });
    }
    if (!env.DB) {
      throw new Error("D1 binding DB is missing");
    }
    if (request.method !== "GET") {
      validateWriteRequest(request);
    }

    const slug = await readSlug(request);
    const visitorHash = await createVisitorHash(request, slug, env);

    if (request.method === "GET") {
      return await handleGet(env, slug, visitorHash);
    }
    if (request.method === "POST") {
      return await handlePost(env, slug, visitorHash);
    }
    return await handleDelete(env, slug, visitorHash);
  } catch (error) {
    if (error instanceof HttpError) {
      return json({ error: error.message }, error.status);
    }

    console.error("Like API error:", error);
    return json({ error: "点赞服务暂时不可用" }, 500);
  }
}
