/**
 * Back to top: the button appears once the reader is about a screen down
 * and its ring fills with reading progress. One passive scroll listener,
 * at most one update per frame, compositor-friendly property changes. The
 * page height is measured only when it changes (window resize, or content
 * growing: images, comments, unlocked posts), not on every scroll frame.
 */
import { prefersReducedMotion, rafThrottle } from "./dom.js";

export function initBackToTop() {
  const button = document.querySelector("[data-back-to-top]");
  if (!button) return;
  button.hidden = false;

  let max = null; // scrollable height; null = measure again

  const update = () => {
    max ??= document.documentElement.scrollHeight - window.innerHeight;
    const y = window.scrollY;
    button.toggleAttribute("data-visible", y > window.innerHeight * 0.8);
    button.style.setProperty("--progress", max > 0 ? Math.min(1, y / max).toFixed(4) : "0");
  };
  const schedule = rafThrottle(update);
  const remeasure = () => {
    max = null;
    schedule();
  };

  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", remeasure, { passive: true });
  const growth = new ResizeObserver(remeasure);
  growth.observe(document.documentElement);
  if (document.body) growth.observe(document.body);
  schedule();

  button.addEventListener("click", () => {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    // Keyboard users land on the page start, not on a vanished button.
    document.getElementById("main")?.focus({ preventScroll: true });
  });
}
