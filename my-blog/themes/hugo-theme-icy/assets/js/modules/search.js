/**
 * Local full-text search — no third-party code, no external service.
 *
 * Two fingerprinted indexes built by Hugo (layouts/_partials/func/search-index.html):
 *   meta     titles, summaries, tags, dates, URLs — loaded immediately
 *   content  plain text of every entry — loaded at low priority when idle
 *            (or as soon as someone types), then normalised in slices that
 *            yield to the main thread
 *
 * Matching: NFKC-normalised, case-insensitive substring search, so CJK text
 * needs no word segmentation. Every term must match somewhere; title, tag,
 * summary and body hits are weighted; ties go to newer entries. The scan
 * runs in chunks and yields to the main thread; a newer query cancels an
 * older one. A query that only narrows the previous one (every earlier term
 * is part of a new term) filters the previous matches instead of the whole
 * index. Highlights map normalised matches back to the original text, so
 * full-width letters, ligatures and compatibility characters are marked
 * exactly. Results are built with DOM APIs only (no HTML strings).
 */
import { yieldToMain } from "./dom.js";

const DEBOUNCE_MS = 120;
const CHUNK = 200;
const SLICE_MS = 8;
const SNIPPET_RADIUS = 60;
const WEIGHT = { title: 10, tag: 6, summary: 3, body: 1 };

const normalize = (text) => (text ?? "").normalize("NFKC").toLowerCase();

// A base character with its combining marks: the unit normalisation works on.
const CLUSTER = /\P{M}\p{M}*|\p{M}+/gu;

/**
 * Normalise source cluster by cluster until `stop` units are produced,
 * remembering for each normalised unit the source range it came from.
 */
function fold(source, stop = Infinity) {
  let text = "";
  const from = [];
  const to = [];
  for (const match of source.matchAll(CLUSTER)) {
    const unit = normalize(match[0]);
    for (let k = 0; k < unit.length; k++) {
      from.push(match.index);
      to.push(match.index + match[0].length);
    }
    text += unit;
    if (text.length >= stop) break;
  }
  return { text, from, to };
}

/** The first match of any term in source, as a source range, or null. */
function locate(source, terms, stop) {
  const { text, from, to } = fold(source, stop);
  let best = null;
  for (const term of terms) {
    const at = text.indexOf(term);
    if (at !== -1 && (!best || from[at] < best[0])) best = [from[at], to[at + term.length - 1]];
  }
  return best;
}

async function fetchJSON(url, integrity, priority) {
  const response = await fetch(url, { integrity: integrity || undefined, priority });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.json();
}

export function initSearch() {
  const form = document.querySelector("form[data-search]");
  if (!form) return;
  const input = form.querySelector('input[type="search"]');
  const status = document.querySelector(".search-status");
  const list = document.querySelector(".search-results");
  const text = form.dataset;
  const max = Number(text.max) || 20;

  // [{ title, url, date, tags, summary, n: {title, tags, summary, meta}, body, nBody }]
  // nBody is the very same string as body when normalising changes nothing.
  let entries = null;
  let contentState = "idle"; // idle | loading | ready | failed
  let corpus = 0; // bumped whenever bodies change; previous matches are only reused within one version
  let previous = null; // { terms, matches, corpus }
  let generation = 0;
  let timer = 0;

  const setStatus = (message) => { status.textContent = message; };

  // ---- Index loading ----
  const metaReady = fetchJSON(text.meta, text.metaIntegrity, "high").then((meta) => {
    entries = meta.map((m) => {
      const n = { title: normalize(m.t), tags: (m.g ?? []).map(normalize), summary: normalize(m.s) };
      // Terms never contain a newline, so one joined string answers "anywhere in the metadata?".
      n.meta = [n.title, ...n.tags, n.summary].join("\n");
      return { title: m.t, url: m.u, date: m.d, tags: m.g ?? [], summary: m.s ?? "", n, body: "", nBody: "" };
    });
  });

  const loadContent = () => {
    if (contentState !== "idle") return;
    contentState = "loading";
    metaReady
      .then(() => fetchJSON(text.content, text.contentIntegrity, "low"))
      .then(async (bodies) => {
        let started = performance.now();
        for (let i = 0; i < bodies.length; i++) {
          const entry = entries[i];
          if (entry) {
            const body = bodies[i] ?? "";
            const n = normalize(body);
            entry.body = body;
            entry.nBody = n === body ? body : n;
          }
          if (performance.now() - started > SLICE_MS) {
            corpus++;
            await yieldToMain();
            started = performance.now();
          }
        }
        corpus++;
        contentState = "ready";
        if (input.value.trim()) run(input.value);
      })
      .catch(() => { contentState = "failed"; });
  };
  ("requestIdleCallback" in window ? requestIdleCallback : (cb) => setTimeout(cb, 1500))(loadContent);

  // ---- Matching ----
  const score = (entry, terms, phrase) => {
    let total = 0;
    for (const term of terms) {
      total += (entry.n.title.includes(term) ? WEIGHT.title : 0)
        + (entry.n.tags.some((t) => t.includes(term)) ? WEIGHT.tag : 0)
        + (entry.n.summary.includes(term) ? WEIGHT.summary : 0)
        + (entry.nBody.includes(term) ? WEIGHT.body : 0);
    }
    if (terms.length > 1 && entry.n.title.includes(phrase)) total += WEIGHT.title;
    return total;
  };

  async function search(query, gen) {
    const terms = [...new Set(normalize(query).split(/\s+/).filter(Boolean))];
    if (!terms.length) return [];
    const phrase = normalize(query).trim();
    const version = corpus;
    // Narrowing the last query: whatever matches now matched then.
    const pool = previous && previous.corpus === version
      && previous.terms.every((old) => terms.some((term) => term.includes(old)))
      ? previous.matches
      : entries;
    const matches = [];
    for (let start = 0; start < pool.length; start += CHUNK) {
      const end = Math.min(pool.length, start + CHUNK);
      for (let i = start; i < end; i++) {
        const entry = pool[i];
        if (terms.every((term) => entry.n.meta.includes(term) || entry.nBody.includes(term))) matches.push(entry);
      }
      await yieldToMain();
      if (gen !== generation) return null; // superseded
    }
    if (version === corpus) previous = { terms, matches, corpus: version };
    const hits = matches.map((entry) => ({ entry, score: score(entry, terms, phrase) }));
    hits.sort((a, b) => b.score - a.score || (b.entry.date > a.entry.date ? 1 : b.entry.date < a.entry.date ? -1 : 0));
    return { hits: hits.slice(0, max), total: hits.length, terms };
  }

  // ---- Rendering (DOM only) ----
  const highlight = (target, source, terms) => {
    const { text: folded, from, to } = fold(source);
    const ranges = [];
    for (const term of terms) {
      if (!term) continue;
      for (let at = folded.indexOf(term); at !== -1; at = folded.indexOf(term, at + term.length)) {
        ranges.push([from[at], to[at + term.length - 1]]);
      }
    }
    ranges.sort((a, b) => a[0] - b[0]);
    let cursor = 0;
    for (const [s, e] of ranges) {
      if (s < cursor) continue;
      target.append(source.slice(cursor, s));
      const mark = document.createElement("mark");
      mark.textContent = source.slice(s, e);
      target.append(mark);
      cursor = e;
    }
    target.append(source.slice(cursor));
  };

  const snippetFor = (entry, terms) => {
    const body = entry.body;
    if (body) {
      // Where the normalised body matches first; fold the original only up to
      // a little past that point (folding can shift offsets slightly), and
      // the whole of it if that was not enough.
      let first = Infinity;
      for (const term of terms) {
        const at = entry.nBody.indexOf(term);
        if (at !== -1) first = Math.min(first, at + term.length);
      }
      const found = first === Infinity ? null : locate(body, terms, first + 64) ?? locate(body, terms);
      if (found) {
        const start = Math.max(0, found[0] - SNIPPET_RADIUS);
        const end = Math.min(body.length, found[1] + SNIPPET_RADIUS * 2);
        return `${start > 0 ? "…" : ""}${body.slice(start, end).trim()}${end < body.length ? "…" : ""}`;
      }
    }
    return entry.summary;
  };

  const render = ({ hits, total, terms }, query) => {
    const items = hits.map(({ entry }) => {
      const li = document.createElement("li");
      li.className = "search-result";
      const a = document.createElement("a");
      a.className = "search-result-title";
      a.href = entry.url;
      highlight(a, entry.title, terms);
      const meta = document.createElement("p");
      meta.className = "search-result-meta";
      if (entry.date) {
        const time = document.createElement("time");
        time.dateTime = entry.date;
        time.textContent = entry.date;
        meta.append(time);
      }
      for (const tag of entry.tags) {
        const span = document.createElement("span");
        span.className = "search-result-tag";
        span.textContent = `#${tag}`;
        meta.append(span);
      }
      const snippet = document.createElement("p");
      snippet.className = "search-result-snippet";
      highlight(snippet, snippetFor(entry, terms), terms);
      li.append(a, meta, snippet);
      return li;
    });
    list.replaceChildren(...items);
    // A replacer function: "$&" or "$'" in a query stay literal.
    let message = total
      ? text.textCount.replace("{count}", () => String(total))
      : text.textEmpty.replace("{query}", () => query.trim());
    if (contentState === "loading" || contentState === "idle") message += ` ${text.textPartial}`;
    setStatus(message);
  };

  // ---- Wiring ----
  async function run(query) {
    const gen = ++generation;
    const url = new URL(location.href);
    if (query.trim()) url.searchParams.set("q", query.trim());
    else url.searchParams.delete("q");
    try {
      history.replaceState(null, "", url);
    } catch {
      // Safari and Firefox throttle replaceState (SecurityError); the address can lag.
    }

    if (!query.trim()) {
      list.replaceChildren();
      setStatus(text.textHint);
      return;
    }
    loadContent();
    if (!entries) {
      setStatus(text.textLoading);
      try { await metaReady; } catch { setStatus(text.textError); return; }
      if (gen !== generation) return;
    }
    const result = await search(query, gen);
    if (result && gen === generation) render(result, query);
  }

  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => run(input.value), DEBOUNCE_MS);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    window.clearTimeout(timer);
    run(input.value);
  });
  metaReady.catch(() => setStatus(text.textError));

  const initial = new URLSearchParams(location.search).get("q");
  // The field has `autofocus`; only a ?q= query needs script.
  if (initial) {
    input.value = initial;
    run(initial);
  }
}
