/**
 * Small DOM helpers shared by several modules. Side-effect free: importing
 * this file runs nothing, and bundles keep only what they use.
 */

/** Let the browser paint and handle input before continuing a long job. */
export const yieldToMain = () =>
  globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((r) => setTimeout(r, 0));

/** decodeURIComponent that returns the input unchanged instead of throwing on a stray "%". */
export const safeDecode = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** Wrap fn so it runs at most once per animation frame, however often it is called. */
export const rafThrottle = (fn) => {
  let frame = 0;
  return () => {
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        fn();
      });
    }
  };
};

export const prefersReducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Right-to-left layout: Left / Right arrows and swipes go the other way. */
export const isRTL = (element) => getComputedStyle(element).direction === "rtl";
