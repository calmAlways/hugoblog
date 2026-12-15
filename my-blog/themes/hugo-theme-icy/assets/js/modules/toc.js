/**
 * Table of contents: mark the current section in every [data-toc] list and
 * close the bottom sheet after a jump, or when the window grows wide enough
 * for the rail. Both TOC presentations already work
 * without this script.
 *
 * The current section is the last heading whose top has passed a reading
 * line ~25% down the viewport. Recomputed at most once per animation frame
 * while scrolling (passive listener + rAF): a binary search over the
 * headings in document order, so O(log n) layout reads with no writes in
 * between, and it stays correct across long jumps (anchor links, Home/End)
 * where intersection notifications can be skipped. The open sheet closes
 * when the page is left (popover-layout.js).
 */
import { closeWithInvoker } from "./popover-layout.js";
import { rafThrottle, safeDecode } from "./dom.js";

const READING_LINE = 0.25;

export function initToc() {
  const tocs = [...document.querySelectorAll("[data-toc]")];
  if (!tocs.length) return;

  const links = new Map(); // id -> [a, a]
  for (const toc of tocs) {
    for (const a of toc.querySelectorAll('a[href^="#"]')) {
      const id = safeDecode(a.hash.slice(1));
      if (!links.has(id)) links.set(id, []);
      links.get(id).push(a);
    }
  }

  const headings = [...links.keys()]
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!headings.length) return;

  const rail = document.querySelector(".toc-rail");
  let currentId = null;

  const setCurrent = (id) => {
    if (id === currentId) return;
    for (const a of links.get(currentId) ?? []) a.removeAttribute("aria-current");
    for (const a of links.get(id) ?? []) a.setAttribute("aria-current", "location");
    currentId = id;
    keepVisibleInRail(id);
  };

  // Scroll the rail itself (never the page) so the current item stays visible.
  const keepVisibleInRail = (id) => {
    if (!rail || rail.scrollHeight <= rail.clientHeight) return;
    const link = (links.get(id) ?? []).find((a) => rail.contains(a));
    if (!link) return;
    const r = rail.getBoundingClientRect();
    const l = link.getBoundingClientRect();
    if (l.top < r.top || l.bottom > r.bottom) {
      rail.scrollTop += l.top - r.top - r.height / 3;
    }
  };

  // The last heading at or above the line. A heading without a box (in a
  // closed <details>) has no position: the next one with a box stands in.
  const recompute = () => {
    const line = window.innerHeight * READING_LINE;
    let lo = 0;
    let hi = headings.length - 1;
    let active = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      let probe = mid;
      let r = headings[probe].getBoundingClientRect();
      while (!r.width && !r.height && probe < hi) r = headings[++probe].getBoundingClientRect();
      if ((r.width || r.height) && r.top <= line) {
        active = probe;
        lo = probe + 1;
      } else {
        hi = mid - 1;
      }
    }
    setCurrent(headings[active]?.id ?? null);
  };

  const schedule = rafThrottle(recompute);
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule, { passive: true });
  schedule();

  // Close the sheet after choosing a section; on opening, bring the current
  // section into view inside the sheet (never scrolling the page).
  const sheet = document.getElementById("toc-sheet");
  const fab = document.querySelector(".toc-fab");
  if (sheet && fab) closeWithInvoker(sheet, fab);
  sheet?.addEventListener("click", (event) => {
    if (event.target.closest("a")) sheet.hidePopover();
  });
  sheet?.addEventListener("toggle", (event) => {
    if (event.newState !== "open") return;
    const scroller = sheet.querySelector(".toc-sheet-scroll") ?? sheet;
    const link = (links.get(currentId) ?? []).find((a) => sheet.contains(a));
    if (!link) return;
    const s = scroller.getBoundingClientRect();
    const l = link.getBoundingClientRect();
    scroller.scrollTop += l.top - s.top - s.height / 2 + l.height / 2;
  });
}
