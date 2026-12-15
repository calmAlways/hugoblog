/**
 * Audio players (`music`) and playlists.
 *
 * Standalone [data-audio-player] elements swap native controls for theme
 * controls via enhance(). Inside a [data-playlist], all rows share ONE hidden
 * <audio> deck so advancing to the next track reuses the same user-gestured
 * element (required for continuous playback on iOS WebKit), while each row's
 * native <audio> element stays in the markup for no-JS fallback and lazy
 * duration metadata. A row left mid-track picks up there when it is chosen
 * again; one that played to its end starts over.
 */
import { enhance, formatTime } from "./media-transport.js";
import { claimMediaFocus, onMediaFocus } from "./media-focus.js";
import { claim } from "./content-ready.js";

const SEEK_MAX = 1000;

export function initAudioPlayers(scope = document) {
  for (const list of claim(scope, "[data-playlist]", "playlist")) setupPlaylist(list);

  for (const root of claim(scope, "[data-audio-player]", "audio")) {
    if (root.closest("[data-playlist]")) continue;
    const media = root.querySelector("audio");
    if (media) enhance(root, media);
  }
}

function setupPlaylist(list) {
  const roots = [...list.querySelectorAll("[data-audio-player]")];
  const rows = [];
  for (const root of roots) {
    // Mark as claimed so the standalone pass skips playlist rows.
    root.dataset.icyAudio = "1";
    const native = root.querySelector("audio");
    if (!native) continue;
    const src = native.currentSrc || native.getAttribute("src") || "";
    native.removeAttribute("controls");
    root.querySelector("[data-controls]")?.removeAttribute("hidden");
    for (const b of root.querySelectorAll("[data-play]")) b.removeAttribute("hidden");
    root.classList.add("is-enhanced");

    const seek = root.querySelector("[data-seek]");
    if (seek) seek.max = String(SEEK_MAX);
    rows.push({
      root,
      native,
      src,
      playButtons: [...root.querySelectorAll("[data-play]")],
      retryButton: root.querySelector("[data-retry]"),
      seek,
      current: root.querySelector("[data-current]"),
      duration: root.querySelector("[data-duration]"),
      resume: 0, // where the deck was when this row was left
    });
  }
  if (!rows.length) return;

  const deck = document.createElement("audio");
  deck.preload = "none";
  let active = -1;
  let seeking = false;
  let seekFrame = 0;

  const activeRow = () => (active >= 0 ? rows[active] : null);

  const renderPlay = (row, playing) => {
    row.root.classList.toggle("is-playing", playing);
    for (const button of row.playButtons) {
      button.setAttribute("aria-pressed", String(playing));
      const label = playing ? button.dataset.labelPause : button.dataset.labelPlay;
      if (label) button.setAttribute("aria-label", label);
    }
  };

  const renderTime = () => {
    const row = activeRow();
    if (!row) return;
    const total = deck.duration;
    const now = seeking && Number.isFinite(total) ? (Number(row.seek.value) / SEEK_MAX) * total : deck.currentTime;
    if (row.current) row.current.textContent = formatTime(now);
    if (row.duration && Number.isFinite(total)) row.duration.textContent = formatTime(total);
    if (row.seek) {
      const ratio = Number.isFinite(total) && total > 0 ? now / total : 0;
      if (!seeking) row.seek.value = String(Math.round(ratio * SEEK_MAX));
      row.seek.style.setProperty("--progress", `${(Number(row.seek.value) / SEEK_MAX) * 100}%`);
      row.seek.setAttribute("aria-valuetext", `${formatTime(now)} / ${formatTime(total)}`);
    }
  };

  const renderBuffered = () => {
    const row = activeRow();
    if (!row?.seek || !Number.isFinite(deck.duration) || deck.duration <= 0) return;
    const ranges = deck.buffered;
    const end = ranges.length ? ranges.end(ranges.length - 1) : 0;
    row.seek.style.setProperty("--buffered", `${(end / deck.duration) * 100}%`);
  };

  const selectRow = (index) => {
    const prev = activeRow();
    if (prev && active !== index) {
      renderPlay(prev, false);
      prev.root.classList.remove("is-loading");
    }
    active = index;
    rows.forEach((row, i) => {
      row.root.classList.toggle("is-current", i === index);
    });
  };

  const playRow = async (index, forceReload = false) => {
    const row = rows[index];
    if (!row?.src) return "NotSupportedError";
    const switching = active !== index;
    const left = activeRow();
    if (switching && left) left.resume = deck.ended ? 0 : deck.currentTime;
    selectRow(index);
    row.root.classList.remove("has-error");
    if (switching || forceReload || deck.getAttribute("src") !== row.src) {
      deck.src = row.src;
      if (forceReload) deck.load();
      const resume = forceReload ? 0 : row.resume;
      if (resume > 0) {
        deck.addEventListener("loadedmetadata", () => {
          if (active === index && resume < deck.duration) deck.currentTime = resume;
        }, { once: true });
      }
    }
    try {
      await deck.play();
      return undefined;
    } catch (error) {
      if (error?.name !== "AbortError" && error?.name !== "NotAllowedError") {
        row.root.classList.add("has-error");
      }
      return error?.name;
    }
  };

  const playFrom = async (start) => {
    for (let i = start; i < rows.length; i++) {
      if (rows[i].root.classList.contains("has-error")) continue;
      const err = await playRow(i);
      if (err === "NotAllowedError") {
        const activeEl = document.activeElement;
        if (!activeEl || activeEl === document.body || list.contains(activeEl)) {
          rows[i].root.querySelector("[data-play]")?.focus({ preventScroll: true });
        }
      }
      return;
    }
  };

  rows.forEach((row, i) => {
    renderPlay(row, false);
    const toggle = () => {
      if (active === i && !deck.paused && !deck.ended) deck.pause();
      else playRow(i);
    };
    for (const button of row.playButtons) button.addEventListener("click", toggle);
    row.retryButton?.addEventListener("click", () => playRow(i, true));

    if (row.seek) {
      const seekTo = (exact) => {
        seekFrame = 0;
        if (active !== i || !Number.isFinite(deck.duration)) return;
        const t = (Number(row.seek.value) / SEEK_MAX) * deck.duration;
        if (exact || !deck.fastSeek) deck.currentTime = t;
        else deck.fastSeek(t);
      };
      row.seek.addEventListener("input", () => {
        if (active !== i) return;
        seeking = true;
        if (!seekFrame) seekFrame = requestAnimationFrame(() => seekTo(false));
        renderTime();
      });
      row.seek.addEventListener("change", () => {
        if (active !== i) return;
        cancelAnimationFrame(seekFrame);
        seekTo(true);
        seeking = false;
      });
    }

    // Native <audio> provides lazy duration metadata for rows before they play.
    row.native.addEventListener("loadedmetadata", () => {
      if (row.duration && Number.isFinite(row.native.duration) && active !== i) {
        row.duration.textContent = formatTime(row.native.duration);
      }
    });
  });

  deck.addEventListener("play", () => {
    const row = activeRow();
    if (!row) return;
    row.root.classList.add("has-started");
    row.root.classList.remove("is-ended");
    if (!deck.muted) claimMediaFocus(deck);
    renderPlay(row, true);
  });
  deck.addEventListener("volumechange", () => {
    if (!deck.muted && !deck.paused) claimMediaFocus(deck);
  });
  deck.addEventListener("pause", () => {
    const row = activeRow();
    if (row) renderPlay(row, false);
  });
  deck.addEventListener("ended", () => {
    const row = activeRow();
    if (row) {
      row.resume = 0;
      row.root.classList.add("is-ended");
      renderPlay(row, false);
    }
    playFrom(active + 1);
  });
  for (const type of ["loadstart", "playing"]) {
    deck.addEventListener(type, () => activeRow()?.root.classList.remove("has-error"));
  }
  deck.addEventListener("waiting", () => activeRow()?.root.classList.add("is-loading"));
  for (const type of ["playing", "canplay", "pause", "error"]) {
    deck.addEventListener(type, () => activeRow()?.root.classList.remove("is-loading"));
  }
  deck.addEventListener("error", () => {
    const row = activeRow();
    if (!row) return;
    row.root.classList.add("has-error");
    renderPlay(row, false);
    if (row.root.classList.contains("has-started")) playFrom(active + 1);
  });
  for (const type of ["timeupdate", "durationchange", "loadedmetadata", "seeked"]) {
    deck.addEventListener(type, renderTime);
  }
  deck.addEventListener("progress", renderBuffered);
  deck.addEventListener("loadedmetadata", renderBuffered);

  onMediaFocus((owner) => {
    if (owner !== deck && !deck.paused && !deck.muted) deck.pause();
  });

  // Lazy durations: fetch metadata on per-row native elements once near the viewport.
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    observer.disconnect();
    for (const row of rows) {
      if (row.native.preload === "none") {
        row.native.preload = "metadata";
        row.native.load();
      }
    }
  }, { rootMargin: "200px 0px" });
  observer.observe(list);
}
