/**
 * Footnote previews. Hovering (fine pointers) or focusing a footnote
 * reference shows the note beside it; the pointer can move into the preview
 * (to select text or follow a link). Escape, leaving or activating the
 * reference closes it; while open, the preview describes its reference
 * (aria-describedby). The reference still jumps to the note when activated,
 * and touch taps keep that default, so the footnotes list remains the
 * canonical place. Browsers without popovers keep just the links.
 */
import { claim } from "./content-ready.js";
import { rafThrottle, safeDecode } from "./dom.js";
import { placeNear } from "./floating.js";

const OPEN_DELAY_MS = 150;
const CLOSE_DELAY_MS = 250;
const PREVIEW_ID = "icy-footnote-preview";

let attach = null; // binds one reference; set up once with the shared preview

export function initFootnotes(root = document) {
  if (!("popover" in HTMLElement.prototype)) return;
  const refs = claim(root, 'a.footnote-ref[href^="#"]', "footnote");
  if (!refs.length) return;
  if (!attach) attach = createPreview();
  refs.forEach(attach);
}

function createPreview() {
  const preview = document.createElement("div");
  preview.className = "footnote-preview";
  preview.id = PREVIEW_ID;
  preview.setAttribute("popover", "manual");
  preview.setAttribute("role", "note");
  document.body.append(preview);

  let openTimer = 0;
  let closeTimer = 0;
  let owner = null;

  const setOwner = (ref) => {
    owner?.removeAttribute("aria-describedby");
    owner = ref;
    owner?.setAttribute("aria-describedby", PREVIEW_ID);
  };

  const show = (ref) => {
    const note = document.getElementById(safeDecode(ref.hash.slice(1)));
    if (!note) return;
    const content = note.cloneNode(true);
    for (const el of content.querySelectorAll(".footnote-backref")) el.remove();
    content.removeAttribute("id");
    for (const el of content.querySelectorAll("[id]")) el.removeAttribute("id");
    preview.replaceChildren(...content.childNodes);
    setOwner(ref);
    if (!preview.matches(":popover-open")) preview.showPopover();
    placeNear(ref, preview, false);
  };

  const hide = () => {
    window.clearTimeout(openTimer);
    window.clearTimeout(closeTimer);
    setOwner(null);
    if (preview.matches(":popover-open")) preview.hidePopover();
  };

  const scheduleShow = (ref) => {
    window.clearTimeout(closeTimer);
    window.clearTimeout(openTimer);
    openTimer = window.setTimeout(() => show(ref), OPEN_DELAY_MS);
  };
  const scheduleHide = () => {
    window.clearTimeout(openTimer);
    window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(hide, CLOSE_DELAY_MS);
  };

  preview.addEventListener("pointerenter", () => window.clearTimeout(closeTimer));
  preview.addEventListener("pointerleave", scheduleHide);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && owner) hide();
  });
  const follow = rafThrottle(() => {
    if (owner) placeNear(owner, preview, false);
  });
  window.addEventListener("scroll", follow, { passive: true });
  window.addEventListener("resize", follow, { passive: true });

  return (ref) => {
    ref.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") scheduleShow(ref); });
    ref.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") scheduleHide(); });
    ref.addEventListener("focus", () => { if (ref.matches(":focus-visible")) show(ref); });
    ref.addEventListener("blur", scheduleHide);
    // Jumping to the note: the preview would only cover it.
    ref.addEventListener("click", hide);
  };
}
