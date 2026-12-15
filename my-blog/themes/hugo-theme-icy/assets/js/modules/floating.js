/**
 * Anchored placement for small fixed-position cards (footnote previews, QR
 * codes): centred on the anchor, kept GAP px inside the viewport, on the
 * preferred side unless only the other side has room.
 */
const GAP = 8;

/** Places el next to anchor; returns the side used, "above" or "below". */
export function placeNear(anchor, el, preferAbove) {
  const a = anchor.getBoundingClientRect();
  const { width, height } = el.getBoundingClientRect();
  const up = a.top - GAP - height;
  const down = a.bottom + GAP;
  const fitsUp = up >= GAP;
  const fitsDown = down + height <= window.innerHeight - GAP;
  const above = preferAbove ? fitsUp || !fitsDown : !fitsDown && fitsUp;
  const left = a.left + a.width / 2 - width / 2;
  el.style.left = `${Math.round(Math.max(GAP, Math.min(left, document.documentElement.clientWidth - width - GAP)))}px`;
  el.style.top = `${Math.round(above ? up : down)}px`;
  return above ? "above" : "below";
}
