/**
 * Media transport: binds one <audio> or <video> element to custom controls.
 * Shared by the audio player, playlist rows and the video player.
 *
 * Markup contract (all optional except media):
 *   [data-play]      play/pause buttons; labels from data-label-play / data-label-pause
 *   [data-seek]      <input type="range" min="0" max="1000"> (native keyboard support)
 *   [data-current]   current time text
 *   [data-duration]  duration text
 *
 * State is reflected on `root` as classes: is-playing, is-loading, is-ended,
 * has-error, has-started. The seek input exposes --progress and --buffered
 * (0–100%) for styling and a readable aria-valuetext.
 *
 * Audible playback claims media focus, so other players on the page pause.
 *
 * enhance() is the usual entry: it swaps the element's native controls for
 * the theme's (shared by the audio and video players) and binds them.
 */
import { claimMediaFocus, onMediaFocus } from "./media-focus.js";

const SEEK_MAX = 1000;

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds % 60);
  const m = Math.floor(seconds / 60) % 60;
  const h = Math.floor(seconds / 3600);
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/** Replace the native controls of media inside root with the theme's, then bind them. */
export function enhance(root, media) {
  media.removeAttribute("controls");
  root.querySelector("[data-controls]")?.removeAttribute("hidden");
  for (const b of root.querySelectorAll("[data-play]")) b.removeAttribute("hidden");
  root.classList.add("is-enhanced");
  return bindTransport({ root, media });
}

export function bindTransport({ root, media }) {
  const playButtons = [...root.querySelectorAll("[data-play]")];
  const seek = root.querySelector("[data-seek]");
  const current = root.querySelector("[data-current]");
  const duration = root.querySelector("[data-duration]");
  let seeking = false;
  let seekFrame = 0;

  const setState = (name, on) => root.classList.toggle(name, on);

  const renderPlay = () => {
    const playing = !media.paused && !media.ended;
    setState("is-playing", playing);
    for (const button of playButtons) {
      button.setAttribute("aria-pressed", String(playing));
      const label = playing ? button.dataset.labelPause : button.dataset.labelPlay;
      if (label) button.setAttribute("aria-label", label);
    }
  };

  const target = () => (Number(seek.value) / SEEK_MAX) * media.duration;

  const renderTime = () => {
    const total = media.duration;
    // While the thumb is dragged, show where it points (the seek itself waits for the next frame).
    const now = seeking && Number.isFinite(total) ? target() : media.currentTime;
    if (current) current.textContent = formatTime(now);
    if (duration && Number.isFinite(total)) duration.textContent = formatTime(total);
    if (seek) {
      const ratio = Number.isFinite(total) && total > 0 ? now / total : 0;
      if (!seeking) seek.value = String(Math.round(ratio * SEEK_MAX));
      seek.style.setProperty("--progress", `${(Number(seek.value) / SEEK_MAX) * 100}%`);
      seek.setAttribute("aria-valuetext", `${formatTime(now)} / ${formatTime(total)}`);
    }
  };

  const renderBuffered = () => {
    if (!seek || !Number.isFinite(media.duration) || media.duration <= 0) return;
    const ranges = media.buffered;
    const end = ranges.length ? ranges.end(ranges.length - 1) : 0;
    seek.style.setProperty("--buffered", `${(end / media.duration) * 100}%`);
  };

  const toggle = () => {
    if (media.paused || media.ended) play();
    else media.pause();
  };

  // Resolves to nothing once playing, or to the error's name.
  const play = async () => {
    try {
      await media.play();
    } catch (error) {
      // AbortError: a newer load replaced this one. NotAllowedError: the
      // browser blocked playback (autoplay policy) — the file itself is fine.
      if (error?.name !== "AbortError" && error?.name !== "NotAllowedError") setState("has-error", true);
      return error?.name;
    }
  };

  for (const button of playButtons) button.addEventListener("click", toggle);

  const retry = root.querySelector("[data-retry]");
  retry?.addEventListener("click", () => {
    setState("has-error", false);
    media.load();
    play();
  });

  if (seek) {
    seek.max = String(SEEK_MAX);
    // Dragging fires input far more often than a decoder can seek: seek at
    // most once a frame (to a nearby keyframe where fastSeek exists), then to
    // the exact spot on release.
    const seekTo = (exact) => {
      seekFrame = 0;
      if (!Number.isFinite(media.duration)) return;
      if (exact || !media.fastSeek) media.currentTime = target();
      else media.fastSeek(target());
    };
    seek.addEventListener("input", () => {
      seeking = true;
      if (!seekFrame) seekFrame = requestAnimationFrame(() => seekTo(false));
      renderTime();
    });
    seek.addEventListener("change", () => {
      cancelAnimationFrame(seekFrame);
      seekTo(true);
      seeking = false;
    });
  }

  media.addEventListener("play", () => {
    setState("has-started", true);
    setState("is-ended", false);
    if (!media.muted) claimMediaFocus(media);
    renderPlay();
  });
  media.addEventListener("volumechange", () => {
    if (!media.muted && !media.paused) claimMediaFocus(media);
  });
  media.addEventListener("pause", renderPlay);
  media.addEventListener("ended", () => {
    setState("is-ended", true);
    renderPlay();
  });
  // A new source, or playback that got going, deserves a fresh start.
  for (const type of ["loadstart", "playing"]) {
    media.addEventListener(type, () => setState("has-error", false));
  }
  media.addEventListener("waiting", () => setState("is-loading", true));
  for (const type of ["playing", "canplay", "pause", "error"]) {
    media.addEventListener(type, () => setState("is-loading", false));
  }
  media.addEventListener("error", () => {
    setState("has-error", true);
    renderPlay();
  });
  for (const type of ["timeupdate", "durationchange", "loadedmetadata", "seeked"]) {
    media.addEventListener(type, renderTime);
  }
  media.addEventListener("progress", renderBuffered);
  media.addEventListener("loadedmetadata", renderBuffered);

  onMediaFocus((owner) => {
    if (owner !== media && !media.paused && !media.muted) media.pause();
  });

  // Autoplay may have begun before this script ran: its "play" event is gone.
  if (!media.paused) setState("has-started", true);
  renderPlay();
  renderTime();
  return { play, toggle, media };
}
