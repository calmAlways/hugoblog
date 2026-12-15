/**
 * Video players: replace native controls with the theme bar.
 * Controls stay visible while paused and fade out after a short idle period
 * during playback; any pointer movement, touch or keyboard focus brings them
 * back. Fullscreen uses the frame (so the bar comes along), falling back to
 * the video element's own fullscreen on iOS.
 *
 * Before the first play only the centred Play button shows; the bar is inert
 * (out of the tab order) until playback starts. Starting from the centred
 * button with the keyboard moves focus to the bar's Play/Pause button (the
 * centred one disappears); a pointer click moves no focus, so the bar fades
 * as usual. The bar stays up only while keyboard focus is inside the player.
 */
import { enhance } from "./media-transport.js";
import { claim } from "./content-ready.js";

const IDLE_MS = 2500;

export function initVideoPlayers(scope = document) {
  for (const root of claim(scope, "[data-video-player]", "video")) setup(root);
}

function setup(root) {
  const media = root.querySelector("video");
  const frame = root.querySelector(".video-frame");
  if (!media || !frame) return;

  // Frame the picture at its real proportions (portrait clips get a narrower
  // frame instead of black bars), unless the author fixed a ratio.
  const fitRatio = () => {
    if (root.hasAttribute("data-ratio-fixed") || !media.videoWidth || !media.videoHeight) return;
    root.style.setProperty("--ratio", `${media.videoWidth} / ${media.videoHeight}`);
    root.style.setProperty("--ratio-value", String(media.videoWidth / media.videoHeight));
  };
  media.addEventListener("loadedmetadata", fitRatio);
  fitRatio();

  const transport = enhance(root, media);

  // The bar stays out of reach until playback starts.
  const controls = root.querySelector("[data-controls]");
  const bigPlay = [...root.querySelectorAll("[data-play]")].find((b) => !controls?.contains(b));
  const barPlay = controls?.querySelector("[data-play]");
  if (controls && !root.classList.contains("has-started")) controls.inert = true;
  const started = () => {
    if (controls) controls.inert = false;
    if (bigPlay?.matches(":focus-visible")) barPlay?.focus({ preventScroll: true });
  };
  // play() unpauses at once; its "play" event (which hides this button) follows.
  bigPlay?.addEventListener("click", () => {
    if (!media.paused) started();
  });

  // On touch while controls are faded during playback, the first tap reveals
  // the bar without pausing; tapping while controls are visible (or with a
  // mouse / while paused) toggles playback.
  let revealOnly = false;
  media.addEventListener("pointerdown", (event) => {
    revealOnly = event.pointerType === "touch" && !media.paused && !root.classList.contains("is-active");
  });
  media.addEventListener("click", () => {
    if (revealOnly) {
      revealOnly = false;
      wake();
      return;
    }
    transport.toggle();
  });

  // Mute
  const mute = root.querySelector("[data-mute]");
  const renderMute = () => {
    root.classList.toggle("is-muted", media.muted);
    mute?.setAttribute("aria-pressed", String(media.muted));
    mute?.setAttribute("aria-label", media.muted ? mute.dataset.labelUnmute : mute.dataset.labelMute);
  };
  mute?.addEventListener("click", () => { media.muted = !media.muted; });
  media.addEventListener("volumechange", renderMute);
  renderMute();

  // Fullscreen
  const fullscreen = root.querySelector("[data-fullscreen]");
  const canFrameFullscreen = Boolean(frame.requestFullscreen);
  if (!canFrameFullscreen && !media.webkitEnterFullscreen) fullscreen?.setAttribute("hidden", "");
  fullscreen?.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (canFrameFullscreen) frame.requestFullscreen().catch(() => {});
    else media.webkitEnterFullscreen?.();
  });
  document.addEventListener("fullscreenchange", () => {
    const on = document.fullscreenElement === frame;
    root.classList.toggle("is-fullscreen", on);
    fullscreen?.setAttribute("aria-label", on ? fullscreen.dataset.labelExit : fullscreen.dataset.labelEnter);
  });

  // Keyboard shortcuts while focus is inside the player (not on the seek bar);
  // browser and system shortcuts (Ctrl/Cmd/Alt + key) and IME input pass through.
  frame.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.target.matches("input, textarea")) return;
    const key = event.key.toLowerCase();
    if (key === "k") {
      event.preventDefault();
      transport.toggle();
    } else if (key === "m") {
      media.muted = !media.muted;
    } else if (key === "f") {
      fullscreen?.click();
    }
  });

  // Idle fade of the controls during playback; keyboard focus inside the
  // player keeps them up, and they fade once it leaves.
  let timer = 0;
  const wake = () => {
    root.classList.add("is-active");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (!frame.querySelector(":focus-visible") && !media.paused) root.classList.remove("is-active");
    }, IDLE_MS);
  };
  for (const type of ["pointermove", "pointerdown", "focusin", "focusout"]) frame.addEventListener(type, wake);
  media.addEventListener("play", () => {
    started();
    wake();
  });
  media.addEventListener("pause", () => root.classList.add("is-active"));
}
