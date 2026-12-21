/* ReelScroll — video controller for every IG video (isolated world, Shadow DOM so IG styles can't touch it).
   Navigation scaffolding (next/prev, auto-advance) stays Reels-only via reels.js. */
(() => {
  'use strict';

  const HOST_ID = 'reelscroll-controller-host';
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];
  const COMPACT_BELOW_PX = 720; // viewport width under which the pill goes compact
  const DEFAULTS = {
    enabled: true,
    controllerEnabled: true,
    autoAdvance: true,
    playbackRate: 1,
    controllerMini: false,
    controllerPos: null,
    controllerAnchor: 'bottom-center', // 'tl'|'t'|'tr'|'l'|'c'|'r'|'bl'|'b'|'br'|'bottom-center'|'free'
    controllerTheme: 'auto', // 'auto'|'light'|'dark'
    // Read so controller shortcuts never collide with the user's navigation keys.
    nextKey: 'KeyS',
    prevKey: 'KeyW',
    allowArrows: false
  };

  let settings = { ...DEFAULTS };
  let host = null;
  let shadow = null;
  let els = {};
  let video = null;
  let reverseRate = 0; // 0 = off, else 1 or 2 (simulated backward play)
  let reverseTimer = 0;
  let reverseLast = 0;
  let seeking = false;
  let lastDetectAt = 0;
  let lastCollisionAt = 0;
  let lastThumbAt = 0;
  let lastPaintAt = 0;
  let pendingAdvance = null; // {el, src, fireAt, retried}: polled, so rebinds can't cancel it
  let advancedFor = null; // src+duration key the watchdog already queued, fires once per reel
  let endedStamp = null; // {src, at}: `ended` fired recently, survives IG's instant replay
  let lastTime = 0; // last seen currentTime, for loop-wrap detection
  let lastSrc = ''; // bound video src, for same-element reuse detection
  let lastSeekAt = 0; // our own seeks never count as loop wraps
  let origLoop = false; // the bound video's own loop flag, restored on unbind
  let wantPip = false; // user wants the video floating; survives reel switches
  let pipFollow = false; // a followPip() migration is in flight
  let pipGen = 0; // generation counter: overlapping followPip() calls don't clear each other
  let bindMarkAt = 0; // performance.now() of the last video bind/src swap: download entries must postdate it
  let downloading = false;
  let nudge = { x: 0, y: 0 }; // collision-avoidance offset, applied via the CSS `translate` property
  let shortcutsOverlayCleanup = null;
  let speedPopoverCleanup = null;

  // A-B loop range state
  let loopStart = null; // seconds
  let loopEnd = null; // seconds

  // Frame previews for the timeline tooltip, captured while the reel plays
  // (seeking the visible video just to draw a preview would disturb playback).
  const thumbs = { src: '', frames: new Map(), blocked: false };

  // Anchor presets. env() falls back only when the inset is undefined, and on
  // desktop it is defined as 0, so max() keeps a real margin.
  const EDGE = 'max(16px, env(safe-area-inset-left, 0px))';
  const EDGE_R = 'max(16px, env(safe-area-inset-right, 0px))';
  const EDGE_T = 'max(16px, env(safe-area-inset-top, 0px))';
  const EDGE_B = 'max(92px, env(safe-area-inset-bottom, 0px))';
  const ANCHORS = {
    'tl': { left: EDGE, top: EDGE_T, transform: 'none' },
    't': { left: '50%', top: EDGE_T, transform: 'translateX(-50%)' },
    'tr': { right: EDGE_R, top: EDGE_T, transform: 'none' },
    'l': { left: EDGE, top: '50%', transform: 'translateY(-50%)' },
    'c': { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' },
    'r': { right: EDGE_R, top: '50%', transform: 'translateY(-50%)' },
    'bl': { left: EDGE, bottom: EDGE_B, transform: 'none' },
    'b': { left: '50%', bottom: EDGE_B, transform: 'translateX(-50%)' },
    'br': { right: EDGE_R, bottom: EDGE_B, transform: 'none' },
    'bottom-center': { left: '50%', bottom: EDGE_B, transform: 'translateX(-50%)' }
  };

  const SVG = {
    // All icons: 16x16, 2px stroke, currentColor, stroke-linecap/join round
    back: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M11 4l-5 4 5 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    fwd: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5 4l5 4-5 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    play: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5 3.5v9l7-4.5L5 3.5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="4" y="3" width="3" height="10" fill="currentColor"/><rect x="9" y="3" width="3" height="10" fill="currentColor"/></svg>',
    dl: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 3.5v8M5 8.5l3 3 3-3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M3 12.5h10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    pip: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="2" y="4" width="12" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="2"/><rect x="9" y="8.5" width="5" height="3.5" rx="0.8" fill="currentColor"/></svg>',
    minimize: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 8h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    loopStart: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 3v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M7 4.5v7l5-3.5z" fill="currentColor"/></svg>',
    loopEnd: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M12 3v10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M9 4.5v7L4 8z" fill="currentColor"/></svg>',
    help: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1v.3M8 11.6v.01" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    more: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.5" fill="currentColor"/><circle cx="8" cy="8" r="1.5" fill="currentColor"/><circle cx="12.5" cy="8" r="1.5" fill="currentColor"/></svg>'
  };

  const CSS = `
    /* ===== Design tokens (dark theme default) ===== */
    :host {
      --rs-bg: rgba(10,10,12,0.88);
      --rs-bg-hover: rgba(255,255,255,0.12);
      --rs-border: rgba(255,255,255,0.18);
      --rs-accent: #bc2a8d;
      --rs-accent-hover: #d633a0;
      --rs-on-accent: #fff;
      --rs-text: #fff;
      --rs-text-dim: rgba(255,255,255,0.7);
      --rs-fill: var(--rs-accent);
      --rs-rail: rgba(255,255,255,0.25);
      --rs-buffer: rgba(255,255,255,0.18);
      --rs-shadow: 0 4px 24px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.08);
      --rs-radius: 14px;
      --rs-btn-size: 32px;
      --rs-gap: 6px;
      --rs-pad-x: 12px;
      --rs-pad-y: 6px;
      --rs-timeline-w: clamp(120px, 22vw, 260px);
      --rs-thumb-size: 14px;
      --rs-font: 500 13px/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
      --rs-transition: 120ms cubic-bezier(0.2, 0, 0, 1);
      position: fixed; left: 0; top: 0; width: 0; height: 0;
      z-index: 2147483647;
    }

    @media (prefers-color-scheme: light) {
      :host {
        --rs-bg: rgba(250,250,252,0.92);
        --rs-bg-hover: rgba(0,0,0,0.07);
        --rs-border: rgba(0,0,0,0.12);
        --rs-text: #1c1c1e;
        --rs-text-dim: rgba(0,0,0,0.55);
        --rs-rail: rgba(0,0,0,0.18);
        --rs-buffer: rgba(0,0,0,0.12);
        --rs-shadow: 0 4px 24px rgba(0,0,0,0.18), 0 0 0 1px rgba(0,0,0,0.06);
      }
    }

    :host([data-theme="light"]) {
      --rs-bg: rgba(250,250,252,0.92);
      --rs-bg-hover: rgba(0,0,0,0.07);
      --rs-border: rgba(0,0,0,0.12);
      --rs-text: #1c1c1e;
      --rs-text-dim: rgba(0,0,0,0.55);
      --rs-rail: rgba(0,0,0,0.18);
      --rs-buffer: rgba(0,0,0,0.12);
      --rs-shadow: 0 4px 24px rgba(0,0,0,0.18), 0 0 0 1px rgba(0,0,0,0.06);
    }

    :host([data-theme="dark"]) {
      --rs-bg: rgba(10,10,12,0.88);
      --rs-bg-hover: rgba(255,255,255,0.12);
      --rs-border: rgba(255,255,255,0.18);
      --rs-text: #fff;
      --rs-text-dim: rgba(255,255,255,0.7);
      --rs-rail: rgba(255,255,255,0.25);
      --rs-buffer: rgba(255,255,255,0.18);
      --rs-shadow: 0 4px 24px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.08);
    }

    @media (prefers-reduced-motion: reduce) {
      :host { --rs-transition: 0ms; }
    }

    /* ===== Pill and chip ===== */
    .pill, .chip {
      position: fixed;
      box-sizing: border-box;
      font: var(--rs-font);
      color: var(--rs-text);
      background: var(--rs-bg);
      border: 1px solid var(--rs-border);
      border-radius: var(--rs-radius);
      backdrop-filter: blur(8px);
      box-shadow: var(--rs-shadow);
      user-select: none;
      transition: background var(--rs-transition), translate 200ms ease;
    }

    .pill {
      display: flex; align-items: center; gap: var(--rs-gap);
      padding: var(--rs-pad-y) var(--rs-pad-x); cursor: grab;
      max-width: calc(100vw - 16px);
    }
    .pill.dragging { cursor: grabbing; transition: none; }

    .chip {
      display: flex; align-items: center; gap: 6px;
      padding: 7px 14px; cursor: pointer;
    }

    .hidden { display: none !important; }

    /* ===== Buttons ===== */
    button {
      all: unset;
      position: relative;
      display: flex; align-items: center; justify-content: center; flex: none;
      width: var(--rs-btn-size); height: var(--rs-btn-size);
      border-radius: 999px; cursor: pointer; color: var(--rs-text);
      box-sizing: border-box;
      transition: background var(--rs-transition), transform var(--rs-transition);
    }
    button:not(:disabled):hover { background: var(--rs-bg-hover); }
    button:not(:disabled):active { transform: scale(0.94); }
    button:focus-visible { outline: 2px solid var(--rs-accent); outline-offset: 2px; }
    button:disabled { opacity: 0.4; cursor: not-allowed; }
    button.on { background: var(--rs-accent); color: var(--rs-on-accent); }
    button.on:hover { background: var(--rs-accent-hover); }

    .speed { width: auto; min-width: 44px; padding: 0 8px; font-variant-numeric: tabular-nums; }
    .time { font-variant-numeric: tabular-nums; color: var(--rs-text-dim); white-space: nowrap; padding: 0 2px; }

    /* Download progress ring (only while a download runs) */
    .dl-ring { display: none; position: absolute; inset: 0; transform: rotate(-90deg); pointer-events: none; }
    button.downloading .dl-ring { display: block; }
    .dl-ring circle {
      fill: none; stroke: var(--rs-accent); stroke-width: 2.5; stroke-linecap: round;
      stroke-dasharray: 87.96; stroke-dashoffset: var(--dl-progress, 87.96);
      transition: stroke-dashoffset 0.2s linear;
    }

    /* ===== Timeline ===== */
    .track {
      position: relative; width: var(--rs-timeline-w); height: 24px;
      display: flex; align-items: center; cursor: pointer; touch-action: none;
      border-radius: 6px;
    }
    .track:focus-visible { outline: 2px solid var(--rs-accent); outline-offset: 2px; }
    .rail { position: relative; width: 100%; height: 4px; border-radius: 999px; background: var(--rs-rail); }
    .buffer, .fill, .loop-range {
      position: absolute; left: 0; top: 0; bottom: 0; width: 0%;
      border-radius: 999px; pointer-events: none;
    }
    .buffer { background: var(--rs-buffer); }
    .fill { background: var(--rs-fill); }
    .loop-range { background: rgba(255, 214, 10, 0.55); display: none; }
    .loop-range.show { display: block; }
    .thumb {
      position: absolute; top: 50%; left: 0; transform: translate(-50%, -50%);
      width: var(--rs-thumb-size); height: var(--rs-thumb-size);
      background: var(--rs-fill); border-radius: 50%;
      box-shadow: 0 2px 6px rgba(0,0,0,0.3);
      opacity: 0; pointer-events: none;
      transition: opacity var(--rs-transition), transform var(--rs-transition);
    }
    .track:hover .thumb, .track:focus-visible .thumb { opacity: 1; }
    .track.dragging .thumb { opacity: 1; transform: translate(-50%, -50%) scale(1.3); }
    .track.disabled { opacity: 0.35; pointer-events: none; }

    .tooltip {
      position: absolute; bottom: calc(100% + 10px); left: 0; transform: translateX(-50%);
      padding: 4px; border-radius: 6px;
      background: rgba(0,0,0,0.85); color: #fff; font-size: 11px; text-align: center;
      white-space: nowrap; pointer-events: none; opacity: 0;
      transition: opacity var(--rs-transition);
    }
    .tooltip img { display: none; width: 160px; height: 90px; object-fit: cover; border-radius: 4px; margin-bottom: 3px; }
    .tooltip img.show { display: block; }
    .track:hover .tooltip, .track.dragging .tooltip { opacity: 1; }

    /* ===== Popovers (speed, overflow) ===== */
    .popover-anchor { position: relative; display: flex; }
    .popover {
      position: absolute; z-index: 20; left: 50%; bottom: calc(100% + 10px);
      transform: translateX(-50%);
      background: var(--rs-bg); border: 1px solid var(--rs-border);
      border-radius: 10px; padding: 6px; min-width: 140px;
      box-shadow: var(--rs-shadow); backdrop-filter: blur(8px);
      animation: rs-fade-in var(--rs-transition) ease-out;
      cursor: default;
    }
    .popover.below { bottom: auto; top: calc(100% + 10px); }
    .popover.align-right { left: auto; right: 0; transform: none; }
    .popover-header {
      font-size: 11px; font-weight: 600; color: var(--rs-text-dim);
      text-transform: uppercase; letter-spacing: 0.5px; padding: 4px 8px 6px;
    }
    .popover-list { list-style: none; margin: 0; padding: 0; }
    .popover-item {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 7px 10px; border-radius: 6px; color: var(--rs-text);
      font: var(--rs-font); cursor: pointer; outline: none; white-space: nowrap;
    }
    .popover-item:hover, .popover-item:focus { background: var(--rs-bg-hover); }
    .popover-item:focus-visible { outline: 2px solid var(--rs-accent); outline-offset: -2px; }
    .popover-item.active { color: var(--rs-accent); font-weight: 600; }

    /* ===== Reverse segmented control ===== */
    .segmented { display: inline-flex; flex: none; background: var(--rs-rail); border-radius: 999px; padding: 2px; gap: 2px; }
    .segmented-btn {
      all: unset; padding: 5px 9px; border-radius: 999px;
      font: var(--rs-font); font-size: 12px; color: var(--rs-text-dim);
      cursor: pointer; white-space: nowrap;
      transition: background var(--rs-transition), color var(--rs-transition);
    }
    .segmented-btn:hover { color: var(--rs-text); background: var(--rs-bg-hover); }
    .segmented-btn.active { background: var(--rs-accent); color: var(--rs-on-accent); }
    .segmented-btn:focus-visible { outline: 2px solid var(--rs-accent); outline-offset: 2px; }

    /* ===== Compact mode (narrow viewports): secondary tools move to the overflow menu ===== */
    .overflow-btn { display: none; }
    .pill.compact .overflow-btn { display: flex; }
    .pill.compact .track,
    .pill.compact .time,
    .pill.compact .segmented,
    .pill.compact [data-act="pip"],
    .pill.compact [data-act="loop-start"],
    .pill.compact [data-act="loop-end"],
    .pill.compact [data-act="help"] { display: none; }
    .pill.compact { --rs-btn-size: 28px; --rs-gap: 4px; --rs-pad-x: 8px; }

    /* ===== Shortcuts overlay ===== */
    .shortcuts-overlay {
      position: fixed; inset: 0; z-index: 50;
      display: flex; align-items: center; justify-content: center;
      background: rgba(0,0,0,0.6); backdrop-filter: blur(4px);
      animation: rs-fade-in var(--rs-transition) ease-out;
    }
    .shortcuts-panel {
      background: var(--rs-bg); border: 1px solid var(--rs-border); color: var(--rs-text);
      border-radius: 14px; padding: 20px 24px; width: 90%; max-width: 380px;
      box-shadow: var(--rs-shadow); font: var(--rs-font);
    }
    .shortcuts-header {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 14px; padding-bottom: 10px; border-bottom: 1px solid var(--rs-border);
    }
    .shortcuts-title { margin: 0; font: 600 16px/1.2 system-ui, -apple-system, sans-serif; color: var(--rs-text); }
    .shortcuts-close { width: 28px; height: 28px; font-size: 18px; color: var(--rs-text-dim); }
    .shortcuts-grid { display: grid; grid-template-columns: auto 1fr; gap: 8px 14px; align-items: center; }
    .shortcut-key {
      font: 500 12px/1 system-ui, sans-serif; color: var(--rs-text);
      background: var(--rs-rail); padding: 4px 8px; border-radius: 6px;
      text-align: center; white-space: nowrap;
    }
    .shortcut-desc { font-size: 13px; color: var(--rs-text-dim); }
    .shortcuts-note { margin: 14px 0 0; font-size: 11.5px; color: var(--rs-text-dim); line-height: 1.4; }

    @keyframes rs-fade-in { from { opacity: 0; } to { opacity: 1; } }
  `;

  async function loadSettings() {
    try {
      const stored = await chrome.storage.sync.get(null);
      settings = { ...DEFAULTS, ...stored };
      // Installs from before anchors existed saved only a dragged position.
      if (stored.controllerPos && !('controllerAnchor' in stored)) settings.controllerAnchor = 'free';
    } catch (err) {
      // Storage blocked: stick with defaults.
    }
  }

  function saveSettings(patch) {
    try {
      chrome.storage.sync.set(patch).catch(() => {});
    } catch (err) {
      // Extension reloaded under this page: the old content script can't save anymore.
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    for (const [k, { newValue }] of Object.entries(changes)) {
      if (k in DEFAULTS) settings[k] = newValue === undefined ? DEFAULTS[k] : newValue;
    }
    if (changes.controllerTheme) applyTheme(settings.controllerTheme);
    if (changes.controllerAnchor || changes.controllerPos) applyPosition();
    applyVisibility();
    if (video && changes.playbackRate && reverseRate === 0) applyRate(video);
    // Toggling auto-advance at runtime takes effect on the live reel:
    // on restores the loop-off behavior, off gives the loop back.
    if (video && changes.autoAdvance) {
      if (settings.autoAdvance) {
        stripLocks(video);
      } else if (video.loop !== origLoop) {
        try {
          video.loop = origLoop;
        } catch (err) {
          // Read-only loop flag: leave it.
        }
      }
    }
    paint();
  });

  function isReelsPage() {
    const p = location.pathname || '';
    return p === '/reels' || p === '/reels/' || p.startsWith('/reels/') || p.startsWith('/reel/');
  }

  // Pill + media tools show wherever a video plays. Reels-only behavior is
  // gated separately: auto-advance checks isReelsPage(), and
  // navigation itself lives in reels.js.
  function controllerActive() {
    return settings.enabled && settings.controllerEnabled;
  }

  function fmt(t) {
    if (!isFinite(t) || t < 0) return '--:--';
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  function applyTheme(theme) {
    if (!host) return;
    if (theme === 'light' || theme === 'dark') {
      host.setAttribute('data-theme', theme);
    } else {
      host.removeAttribute('data-theme');
    }
  }

  // The centered, viewport-sized video is the one the user is watching.
  // Feed preloads neighbors, so never just grab the first <video>.
  // Prefer the one actually playing: a paused preload can sit dead-center.
  // Ended videos keep only a small penalty — the just-finished centered reel
  // is exactly what the advance path needs to stay bound to.
  function detectVideo() {
    const midY = window.innerHeight / 2;
    let best = null;
    let bestScore = Infinity;
    document.querySelectorAll('video').forEach((v) => {
      const r = v.getBoundingClientRect();
      if (r.height < 200 || r.width < 150) return;
      if (r.bottom <= 0 || r.top >= window.innerHeight) return; // scrolled out of view
      let score = Math.abs(r.top + r.height / 2 - midY);
      if (v.paused) score += window.innerHeight * 0.6;
      if (score < bestScore) {
        bestScore = score;
        best = v;
      }
    });
    return best;
  }

  function setMediaHandlers(on) {
    // Puts working prev/next buttons INTO the PiP window and OS media OSD,
    // and keeps hardware keys alive when the PiP window (not the tab) is focused.
    try {
      if (!('mediaSession' in navigator)) return;
      if (on) {
        navigator.mediaSession.setActionHandler('previoustrack', () => {
          window.dispatchEvent(new CustomEvent('reelscroll:prev', { detail: { source: 'media-session' } }));
        });
        navigator.mediaSession.setActionHandler('nexttrack', () => {
          window.dispatchEvent(new CustomEvent('reelscroll:next', { detail: { source: 'media-session' } }));
        });
        // Media keys map to Reels turns; on other pages the events no-op in reels.js.
        navigator.mediaSession.metadata = new MediaMetadata({ title: 'Instagram Video', artist: 'ReelScroll' });
      } else {
        navigator.mediaSession.setActionHandler('previoustrack', null);
        navigator.mediaSession.setActionHandler('nexttrack', null);
      }
    } catch (err) {
      // Media Session unsupported here: PiP buttons just won't appear.
    }
  }

  function bindVideo(v) {
    if (v === video) return;
    const keepFloating = wantPip;
    unbindVideo();
    video = v;
    stopReverse();
    clearLoop();
    // A pending advance survives rebinds; pumpAdvance drops it once the
    // centered video is a different reel. Only a truly empty feed cancels.
    if (!v) pendingAdvance = null;
    advancedFor = null;
    lastTime = v ? v.currentTime || 0 : 0;
    lastSrc = v ? v.currentSrc : '';
    if (!video) {
      paint();
      return;
    }
    setMediaHandlers(true);
    origLoop = video.loop;
    stripLocks(video);
    bindMarkAt = performance.now();
    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', paint);
    video.addEventListener('ended', onEnded);
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('enterpictureinpicture', onPipEnter);
    video.addEventListener('leavepictureinpicture', onPipLeave);
    applyRate(video);
    if (keepFloating) followPip();
    paint();
  }

  function unbindVideo() {
    if (!video) return;
    if (video.loop !== origLoop) {
      try {
        video.loop = origLoop;
      } catch (err) {
        // Read-only loop flag on this player: leave it.
      }
    }
    video.removeEventListener('loadedmetadata', onMeta);
    video.removeEventListener('play', onPlay);
    video.removeEventListener('pause', paint);
    video.removeEventListener('ended', onEnded);
    video.removeEventListener('timeupdate', onTime);
    video.removeEventListener('enterpictureinpicture', onPipEnter);
    video.removeEventListener('leavepictureinpicture', onPipLeave);
    setMediaHandlers(false);
    video = null;
  }

  // Instagram ships reels with loop + disablepictureinpicture (+ controlslist).
  // A looping video never fires `ended`, and a PiP-blocked one refuses the float.
  // On Reels pages with auto-advance we take the loop off so the reel can finish;
  // feed/story loops stay intact. The PiP locks come off whenever we're bound
  // (React re-adds attrs, tick re-strips).
  function stripLocks(v) {
    try {
      if (v.hasAttribute('disablepictureinpicture')) v.removeAttribute('disablepictureinpicture');
      if (v.disablePictureInPicture) v.disablePictureInPicture = false;
      if (v.hasAttribute('controlslist')) v.removeAttribute('controlslist');
      if (settings.autoAdvance && isReelsPage() && v.loop) v.loop = false;
    } catch (err) {
      // Player ignores it: the watchdog still catches the wrap.
    }
  }

  // Usable length: finite duration normally; seekable end if IG ever serves
  // a stream with Infinity duration; NaN when nothing is known yet.
  function effectiveDuration(v) {
    if (!v) return NaN;
    if (isFinite(v.duration) && v.duration > 0) return v.duration;
    try {
      if (v.seekable && v.seekable.length > 0) {
        const end = v.seekable.end(v.seekable.length - 1);
        if (isFinite(end) && end > 0) return end;
      }
    } catch (err) {
      // Seekable unreadable on this player.
    }
    return NaN;
  }

  function onMeta() {
    if (video && reverseRate === 0) applyRate(video);
    paint();
  }

  function onPlay() {
    // Real forward play cancels simulated reverse.
    stopReverse();
    if (video) applyRate(video);
    paint();
  }

  // ===== A-B loop =====
  function loopReady() {
    return loopStart !== null && loopEnd !== null && loopEnd > loopStart;
  }

  function clearLoop() {
    loopStart = null;
    loopEnd = null;
  }

  function enforceLoop() {
    if (!video || !loopReady() || reverseRate !== 0 || seeking) return;
    if (video.currentTime >= loopEnd - 0.05 || video.ended) {
      lastSeekAt = Date.now();
      try {
        video.currentTime = loopStart;
        if (video.paused || video.ended) video.play().catch(() => {});
      } catch (err) {
        // Seek refused: drop the loop rather than fight the player.
        clearLoop();
      }
    }
  }

  function setLoopPoint(which) {
    if (!video) return;
    const t = video.currentTime;
    if (which === 'start') {
      if (loopStart !== null) {
        clearLoop();
        showToast('Loop cleared');
      } else {
        loopStart = t;
        if (loopEnd !== null && loopEnd <= t + 0.2) loopEnd = null;
        showToast('Loop start ' + fmt(t) + (loopEnd === null ? ' — now set the end' : ''));
      }
    } else {
      if (loopEnd !== null) {
        loopEnd = null;
        showToast('Loop end cleared');
      } else if (loopStart !== null && t <= loopStart + 0.2) {
        showToast('Loop end must come after the start', false);
      } else {
        loopEnd = t;
        if (loopStart === null) loopStart = 0;
        showToast('Looping ' + fmt(loopStart) + ' – ' + fmt(loopEnd));
      }
    }
    if (loopReady()) {
      // A loop replaces auto-advance for this reel.
      pendingAdvance = null;
      advancedFor = null;
      clearEndedStampFor(video.currentSrc);
    }
    paint();
  }

  // ===== Auto-advance =====
  function freshEnded(v) {
    return !!endedStamp && endedStamp.src === v.currentSrc && Date.now() - endedStamp.at < 3000;
  }

  function nearEnd(v) {
    if (!v) return false;
    if (v.ended) return true;
    // A fresh `ended` counts even if IG already replayed the reel underneath us.
    if (freshEnded(v)) return true;
    const dur = effectiveDuration(v);
    return isFinite(dur) && dur - v.currentTime <= 0.5;
  }

  function scheduleAdvance() {
    // Queue only: pumpAdvance (called from rAF AND timeupdate) does the timed
    // dispatch. Polled state survives video-element swaps that would kill a timer.
    if (!settings.autoAdvance || !isReelsPage() || !video || loopReady()) return;
    if (pendingAdvance && pendingAdvance.el === video) return;
    pendingAdvance = { el: video, src: video.currentSrc, fireAt: Date.now() + 800, retried: false };
  }

  function clearEndedStampFor(src) {
    if (endedStamp && (!src || endedStamp.src === src)) endedStamp = null;
  }

  function pumpAdvance() {
    if (!pendingAdvance || !settings.autoAdvance || !isReelsPage() || !video) return;
    if (loopReady()) {
      pendingAdvance = null;
      return;
    }
    // Element identity first (same-element src swaps keep it), src second
    // (a reused element showing a new reel cancels it). Empty src never mismatches.
    if (video !== pendingAdvance.el ||
        (video.currentSrc && pendingAdvance.src && video.currentSrc !== pendingAdvance.src)) {
      pendingAdvance = null; // centered reel is a different video: previous turn is moot
      return;
    }
    if (Date.now() < pendingAdvance.fireAt || !nearEnd(video)) return;
    // Paused near the end (user scrubbed there and stopped): wait until it plays
    // out. A real `ended` (or IG's instant replay after it) still counts.
    if (video.paused && !video.ended && !freshEnded(video)) return;
    window.dispatchEvent(new CustomEvent('reelscroll:next', {
      detail: { source: pendingAdvance.retried ? 'auto-advance-retry' : 'auto-advance' }
    }));
    clearEndedStampFor(video.currentSrc); // a later back-nav to this reel must not re-fire
    if (!pendingAdvance.retried) {
      // Cooldown may have eaten that turn: one retry after it expires.
      // After a real nav the centered element differs, so this can't double-fire.
      pendingAdvance.retried = true;
      pendingAdvance.fireAt = Date.now() + 2000;
    } else {
      pendingAdvance = null;
      advancedFor = null; // both turns eaten (e.g. maxed-out cooldown): let the watchdog re-queue
    }
  }

  // End watchdog: catches reels whose `ended` never fires (loop, MSE, races).
  // Runs from rAF while the tab is visible AND from `timeupdate` while it isn't
  // (background tab + PiP: rAF stops, media events keep flowing).
  // Fires once per reel; re-arms when the user scrubs back away from the end.
  function checkNearEnd() {
    if (!video || !settings.autoAdvance) return;
    if (!isReelsPage() || loopReady()) return; // no auto-advance off Reels or while A-B looping
    pumpAdvance(); // first: an `ended`-queued turn must fire even with unknown duration
    const dur = effectiveDuration(video);
    if (!isFinite(dur)) return;
    const key = video.currentSrc + '#' + dur;
    const remaining = dur - video.currentTime;
    if (remaining > 0.5) {
      advancedFor = null;
      pendingAdvance = null;
      clearEndedStampFor(video.currentSrc);
    } else if (remaining <= 0.4 && reverseRate === 0 && advancedFor !== key &&
               (!video.paused || video.ended)) {
      advancedFor = key;
      scheduleAdvance();
    }
    pumpAdvance();
  }

  function onTime() {
    if (!video) return;
    // Same element showing a new reel (IG reuse): reset end-tracking first,
    // or the old reel's tail instantly advances the new one.
    if (video.currentSrc !== lastSrc) {
      lastSrc = video.currentSrc;
      lastTime = video.currentTime || 0;
      return;
    }
    enforceLoop();
    if (loopReady()) {
      lastTime = video.currentTime;
      return;
    }
    const dur = effectiveDuration(video);
    if (!isFinite(dur)) {
      // Unknown length (unreadable stream): a playing video wrapping from well
      // into playback back to ~0 is a loop end. Normal progress re-arms.
      if (video.currentTime > 1) advancedFor = null;
      if (settings.autoAdvance && reverseRate === 0 && !video.paused &&
          Date.now() - lastSeekAt > 1000 &&
          lastTime > 2 && video.currentTime < 1) {
        const key = video.currentSrc + '#stream';
        if (advancedFor !== key) {
          advancedFor = key;
          scheduleAdvance();
        }
      }
      lastTime = video.currentTime;
      pumpAdvance();
      return;
    }
    // Loop-wrap catch: time jumped backwards from the very end, so the reel
    // restarted instead of ending — advance instead of replaying.
    // (Our own seeks are excluded: they set lastSeekAt.)
    if (settings.autoAdvance && reverseRate === 0 && Date.now() - lastSeekAt > 1000 &&
        lastTime - video.currentTime > 1) {
      if (lastTime >= dur - 1.5) {
        const key = video.currentSrc + '#' + dur;
        if (advancedFor !== key) {
          advancedFor = key;
          scheduleAdvance();
        }
      } else {
        advancedFor = null; // manual seek backwards: re-arm
        pendingAdvance = null;
        clearEndedStampFor(video.currentSrc);
      }
    }
    lastTime = video.currentTime;
    checkNearEnd();
  }

  function onEnded() {
    if (loopReady()) {
      enforceLoop();
      return;
    }
    // Stamp it: IG replays fast, and by the time our delay fires the reel may
    // already show currentTime ~0 again. The stamp keeps the advance valid.
    if (video) endedStamp = { src: video.currentSrc, at: Date.now() };
    scheduleAdvance();
    paint();
  }

  // ===== Picture-in-picture =====
  function onPipEnter() {
    wantPip = true;
    paint();
  }

  function onPipLeave() {
    // A migration closes the old float on purpose, and a replaced float already
    // has a successor: only a real close with nothing floating drops the wish.
    if (!pipFollow && !document.pictureInPictureElement) wantPip = false;
    paint();
  }

  // Move the floating window onto the newly centered reel.
  // Request FIRST without closing: when Chrome allows it (key/PiP-button
  // navs carry a gesture) the old float is replaced seamlessly. Timer-driven
  // auto-advance has no gesture to spend, so that path closes the float instead.
  async function followPip() {
    if (!video || !wantPip || typeof video.requestPictureInPicture !== 'function') return;
    if (document.pictureInPictureElement === video) return;
    const my = ++pipGen;
    pipFollow = true;
    try {
      stripLocks(video);
      await video.requestPictureInPicture();
      if (my === pipGen) wantPip = true;
    } catch (err) {
      if (my !== pipGen) return; // superseded by a newer migration
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture().catch(() => {});
      }
      wantPip = false;
    } finally {
      if (my === pipGen) pipFollow = false;
    }
    paint();
  }

  async function togglePip() {
    pipGen++; // invalidate any in-flight followPip: the user's click wins
    pipFollow = false;
    if (video) stripLocks(video); // React may have re-added the PiP block since the tick
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        wantPip = false;
      } else if (video && typeof video.requestPictureInPicture === 'function') {
        await video.requestPictureInPicture();
        wantPip = true;
      } else {
        showToast('Picture-in-picture is not available here', false);
      }
    } catch (err) {
      // PiP refused (not allowed on this video, no gesture): stay inline.
      wantPip = !!document.pictureInPictureElement;
      if (!wantPip) showToast('Picture-in-picture was refused', false);
    }
    paint();
  }

  function applyRate(v) {
    try {
      if (v.playbackRate !== settings.playbackRate) v.playbackRate = settings.playbackRate;
      v.preservesPitch = true;
    } catch (err) {
      // Some embedded players reject rate changes; leave them alone.
    }
  }

  // ===== Download =====
  // Best file URL for the download button. A direct MP4 src is the whole file
  // and wins outright; MSE videos expose only a blob:, so the URL must come
  // from the network entries fetched since this reel bound to the element
  // (a per-reel baseline, NOT clearResourceTimings — that wipes the shared
  // buffer and can erase the very entries we need).
  //
  // IG's CDN is segment-based: every request URL carries &bytestart=N and
  // &byteend=M, and fetching the segment URL back returns just that bytes
  // range — a fragment with no ftyp/moov, which plays as nothing. The same
  // signed asset path WITHOUT those two params serves the whole MP4. So entries
  // are grouped per asset path (query ignored), audio lanes are skipped — the
  // audio asset carries &efg=...heaac..., a base64 tag naming the codec — and
  // the most recently active video asset wins.
  function decodeEfg(efg) {
    if (!efg) return '';
    try {
      // URL-safe base64, possibly without padding.
      let b64 = efg.replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      return atob(b64);
    } catch (err) {
      return '';
    }
  }

  function pickVideoFileUrl() {
    if (!video) return null;
    const src = video.currentSrc || video.src || '';
    if (/^https:/.test(src)) return { url: src, whole: true };
    const entries = performance.getEntriesByType('resource').filter((e) =>
      /^https:/.test(e.name) && /\.mp4(\?|$)/.test(e.name) &&
      e.startTime >= bindMarkAt - 250);
    if (!entries.length) return null;
    const assets = new Map();
    for (const e of entries) {
      let u;
      try {
        u = new URL(e.name);
      } catch (err) {
        continue;
      }
      const asset = u.origin + u.pathname;
      let rec = assets.get(asset);
      if (!rec) {
        rec = { last: 0, name: e.name, audio: false };
        assets.set(asset, rec);
      }
      if (e.startTime >= rec.last) {
        rec.last = e.startTime;
        rec.name = e.name;
      }
      if (/heaac|aac|audio/i.test(decodeEfg(u.searchParams.get('efg') || ''))) rec.audio = true;
    }
    const vids = [...assets.values()].filter((a) => !a.audio);
    if (!vids.length) return null;
    vids.sort((a, b) => b.last - a.last);
    const fullUrl = new URL(vids[0].name);
    fullUrl.searchParams.delete('bytestart');
    fullUrl.searchParams.delete('byteend');
    return { url: fullUrl.href, whole: false };
  }

  function fileNameFor(url) {
    let name = '';
    try {
      name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    } catch (err) {
      // Malformed URL: fall back to a generic name.
    }
    name = name.replace(/[^\w.\-]+/g, '_').slice(-60) || 'instagram-video.mp4';
    if (!/\.mp4$/i.test(name)) name += '.mp4';
    return name;
  }

  // Download button feedback: progress ring while running, then a short flash.
  function setDlProgress(pct) {
    if (!els.dl) return;
    if (typeof pct === 'number' && pct >= 0) {
      const circumference = 2 * Math.PI * 14; // r = 14
      els.dl.style.setProperty('--dl-progress', String(circumference * (1 - Math.min(100, pct) / 100)));
      els.dl.classList.add('downloading');
    } else {
      els.dl.classList.remove('downloading');
      els.dl.style.removeProperty('--dl-progress');
    }
  }

  function flashDl(good, note) {
    if (!els.dl) return;
    setDlProgress(null);
    els.dl.classList.toggle('on', !!good);
    if (note) {
      els.dl.title = note;
      showToast(note, good);
    }
    clearTimeout(flashDl._t);
    flashDl._t = setTimeout(() => {
      if (els.dl) {
        els.dl.classList.remove('on');
        els.dl.title = 'Download video (D)';
      }
    }, 1500);
  }

  // Centralized toast for controller feedback (lives outside the shadow root
  // so it stays visible while the pill is minimized).
  function showToast(message, isSuccess = true) {
    let toast = document.getElementById('reelscroll-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'reelscroll-toast';
      toast.setAttribute('role', 'status');
      toast.style.cssText = `
        position: fixed; bottom: 140px; left: 50%; transform: translateX(-50%);
        padding: 10px 16px; border-radius: 8px;
        background: rgba(10,10,12,0.95); border: 1px solid rgba(255,255,255,0.18);
        backdrop-filter: blur(8px); color: #fff; font: 500 13px/1.3 system-ui, sans-serif;
        box-shadow: 0 4px 24px rgba(0,0,0,0.35);
        z-index: 2147483647; opacity: 0; transition: opacity 120ms ease-out;
        pointer-events: none; max-width: 90vw; text-align: center;
      `;
      document.documentElement.appendChild(toast);
    }
    toast.textContent = message;
    toast.style.borderColor = isSuccess ? '#bc2a8d' : '#ff2d55';
    toast.style.opacity = '1';
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => {
      toast.style.opacity = '0';
    }, 2500);
  }

  function describeFetchError(err, res) {
    if (res) {
      if (res.status === 403) return 'Access denied by Instagram — try again';
      if (res.status === 404) return 'Video not found on server';
      if (res.status >= 500) return 'Server error — try again later';
      if (!res.ok) return 'Download failed (HTTP ' + res.status + ')';
    }
    if (err instanceof TypeError) return 'Network error — check connection';
    return (err && err.message) || 'Download failed';
  }

  async function looksLikeMp4(blob) {
    const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    return head.length === 8 && String.fromCharCode(...head.slice(4)) === 'ftyp';
  }

  // Fetch in the page context (keeps Instagram cookies), verify it's a real MP4,
  // then save it through a blob link. Returns null on success, else an error text.
  async function fetchAndSave(url, filename, init) {
    let res = null;
    try {
      const started = performance.now();
      res = await fetch(url, { credentials: 'omit', ...init });
      if (!res.ok) return describeFetchError(null, res);
      const total = parseInt(res.headers.get('content-length') || '0', 10);
      let blob;
      if (total > 0 && res.body) {
        const reader = res.body.getReader();
        const chunks = [];
        let received = 0;
        let lastUpdate = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          received += value.length;
          const now = performance.now();
          if (now - lastUpdate > 200) {
            lastUpdate = now;
            const elapsed = (now - started) / 1000;
            const speed = elapsed > 0 ? received / elapsed : 0;
            setDlProgress((received / total) * 100);
            if (els.dl && speed > 0) {
              const eta = Math.max(0, (total - received) / speed);
              els.dl.title = `Downloading… ${(speed / 1048576).toFixed(1)} MB/s • ${Math.ceil(eta)}s left`;
            }
          }
        }
        blob = new Blob(chunks, { type: res.headers.get('content-type') || 'video/mp4' });
      } else {
        setDlProgress(50);
        blob = await res.blob();
      }
      if (blob.size <= 60000 || !(await looksLikeMp4(blob))) return 'Not a complete video file';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.style.display = 'none';
      document.documentElement.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      return null;
    } catch (err) {
      return describeFetchError(err, res);
    }
  }

  // Hand the URL to Chrome's downloader via the service worker (no CORS involved).
  function saveViaWorker(url) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'REELS_DOWNLOAD', url }, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: 'Extension was reloaded — refresh the page' });
            return;
          }
          resolve(res || { ok: false });
        });
      } catch (err) {
        resolve({ ok: false, error: 'Extension was reloaded — refresh the page' });
      }
    });
  }

  async function downloadVideo() {
    if (!video || downloading) return;
    const pick = pickVideoFileUrl();
    if (!pick) {
      flashDl(false, 'Not downloadable — play the video a moment, then try again');
      return;
    }
    downloading = true;
    const filename = fileNameFor(pick.url);
    try {
      let lastError = '';
      if (!pick.whole) {
        // Segment-based asset: fetch the whole file ourselves and verify it.
        const attempts = [{ headers: { Range: 'bytes=0-' } }, {}];
        for (const init of attempts) {
          setDlProgress(0);
          lastError = await fetchAndSave(pick.url, filename, init);
          if (!lastError) {
            flashDl(true, `Saved: ${filename}`);
            return;
          }
        }
      }
      // Direct file URL, or the page fetch failed: let Chrome download it.
      setDlProgress(30);
      const res = await saveViaWorker(pick.url);
      if (res.ok) {
        flashDl(true, `Saved: ${filename}`);
      } else {
        flashDl(false, res.error || lastError || 'Download failed');
      }
    } finally {
      downloading = false;
    }
  }

  // ===== Reverse (simulated) =====
  function stopReverse() {
    reverseRate = 0;
    clearInterval(reverseTimer);
    reverseTimer = 0;
  }

  function startReverse(rate) {
    if (!video) return;
    stopReverse();
    try {
      video.pause();
    } catch (err) {
      return; // unable to take over playback: leave reverse off
    }
    reverseRate = rate;
    reverseLast = performance.now();
    reverseTimer = setInterval(() => {
      if (!video || reverseRate === 0) {
        stopReverse();
        paint();
        return;
      }
      const now = performance.now();
      const dt = (now - reverseLast) / 1000;
      reverseLast = now;
      const next = video.currentTime - reverseRate * dt;
      lastSeekAt = Date.now();
      try {
        if (next <= 0) {
          video.currentTime = 0;
          stopReverse();
        } else {
          video.currentTime = next;
        }
      } catch (err) {
        stopReverse();
      }
      paint();
    }, 50);
    paint();
  }

  function setReverse(rate) {
    // 0 = off, 1 = -1x, 2 = -2x
    if (rate === 1 || rate === 2) {
      startReverse(rate);
    } else {
      const wasReversing = reverseRate !== 0;
      stopReverse();
      if (wasReversing && video) video.play().catch(() => {});
    }
    paint();
  }

  function cycleReverse() {
    // off -> -1x -> -2x -> off
    if (reverseRate === 0) setReverse(1);
    else if (reverseRate === 1) setReverse(2);
    else setReverse(0);
  }

  // ===== Seeking =====
  function markManualSeek() {
    stopReverse();
    lastSeekAt = Date.now();
    pendingAdvance = null; // manual seek cancels a queued advance; watchdog re-queues at a fresh end
    advancedFor = null;
    if (video) clearEndedStampFor(video.currentSrc);
  }

  function seekToTime(t) {
    const dur = effectiveDuration(video);
    if (!video || !isFinite(dur)) return;
    markManualSeek();
    try {
      video.currentTime = Math.max(0, Math.min(dur - 0.05, t));
    } catch (err) {
      // Seeking past the buffered range throws on some reels; ignore.
    }
    paint();
  }

  function seekTo(frac) {
    const dur = effectiveDuration(video);
    if (!isFinite(dur)) return;
    seekToTime(Math.max(0, Math.min(1, frac)) * dur);
  }

  function nudgeSecs(d) {
    if (!video) return;
    seekToTime(video.currentTime + d);
  }

  function togglePlay() {
    if (!video) return;
    if (reverseRate !== 0) {
      stopReverse();
      video.play().catch(() => {});
    } else if (video.paused || video.ended) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
    paint();
  }

  // ===== Speed =====
  function setPlaybackRate(rate) {
    if (!SPEEDS.includes(rate)) return;
    settings.playbackRate = rate;
    saveSettings({ playbackRate: rate });
    if (reverseRate !== 0) {
      stopReverse();
      if (video) video.play().catch(() => {});
    }
    if (video) applyRate(video);
    if (els.speedPopover && !els.speedPopover.classList.contains('hidden')) buildSpeedList();
    paint();
  }

  function stepSpeed(dir) {
    const cur = settings.playbackRate;
    let idx = SPEEDS.indexOf(cur);
    if (idx === -1) {
      // Off-list value (older settings): start from the nearest preset.
      idx = SPEEDS.reduce((best, s, i) => (Math.abs(s - cur) < Math.abs(SPEEDS[best] - cur) ? i : best), 0);
    }
    const next = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, idx + dir))];
    setPlaybackRate(next);
    showToast('Speed ' + next + 'x');
  }

  function buildSpeedList() {
    if (!els.speedList) return;
    els.speedList.textContent = '';
    for (const s of SPEEDS) {
      const li = document.createElement('li');
      li.className = 'popover-item' + (s === settings.playbackRate ? ' active' : '');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(s === settings.playbackRate));
      li.tabIndex = -1;
      li.dataset.speed = String(s);
      li.textContent = s + 'x';
      li.addEventListener('click', (e) => {
        e.stopPropagation();
        setPlaybackRate(s);
        closeSpeedPopover(true);
      });
      els.speedList.appendChild(li);
    }
  }

  // Popovers open upward unless the pill sits near the top of the viewport.
  function placePopover(pop) {
    const r = els.pill.getBoundingClientRect();
    pop.classList.toggle('below', r.top < 280);
  }

  function eventInside(ev, ...nodes) {
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
    return nodes.some((n) => n && path.includes(n));
  }

  function openSpeedPopover() {
    closeOverflowMenu();
    buildSpeedList();
    placePopover(els.speedPopover);
    els.speedPopover.classList.remove('hidden');
    els.speed.setAttribute('aria-expanded', 'true');
    const active = els.speedList.querySelector('.popover-item.active') || els.speedList.firstElementChild;
    if (active) active.focus();
    const closeOnClick = (ev) => {
      if (!eventInside(ev, els.speedPopover, els.speed, els.overflowMenu)) closeSpeedPopover(false);
    };
    const keyHandler = (ev) => {
      const items = [...els.speedList.querySelectorAll('.popover-item')];
      const idx = items.indexOf(shadow.activeElement);
      if (ev.key === 'ArrowDown') {
        items[(idx + 1) % items.length].focus();
      } else if (ev.key === 'ArrowUp') {
        items[(idx - 1 + items.length) % items.length].focus();
      } else if (ev.key === 'Enter' || ev.key === ' ') {
        if (idx >= 0) items[idx].click();
      } else if (ev.key === 'Escape') {
        closeSpeedPopover(true);
      } else {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
    };
    // Deferred so the click that opened the popover doesn't close it again.
    setTimeout(() => document.addEventListener('click', closeOnClick, true), 0);
    els.speedPopover.addEventListener('keydown', keyHandler);
    speedPopoverCleanup = () => {
      document.removeEventListener('click', closeOnClick, true);
      els.speedPopover.removeEventListener('keydown', keyHandler);
    };
  }

  function closeSpeedPopover(restoreFocus) {
    if (speedPopoverCleanup) speedPopoverCleanup();
    speedPopoverCleanup = null;
    if (!els.speedPopover) return;
    const wasOpen = !els.speedPopover.classList.contains('hidden');
    els.speedPopover.classList.add('hidden');
    els.speed.setAttribute('aria-expanded', 'false');
    if (wasOpen && restoreFocus) els.speed.focus();
  }

  function toggleSpeedPopover(e) {
    if (e) e.stopPropagation();
    if (els.speedPopover.classList.contains('hidden')) {
      openSpeedPopover();
    } else {
      closeSpeedPopover(true);
    }
  }

  function openOverflowMenu() {
    closeSpeedPopover(false);
    placePopover(els.overflowMenu);
    els.overflowMenu.classList.remove('hidden');
    els.overflowBtn.setAttribute('aria-expanded', 'true');
  }

  function closeOverflowMenu() {
    if (!els.overflowMenu) return;
    els.overflowMenu.classList.add('hidden');
    els.overflowBtn.setAttribute('aria-expanded', 'false');
  }

  function closeAllPopovers() {
    closeSpeedPopover(false);
    closeOverflowMenu();
  }

  // ===== Shortcuts overlay =====
  function shortcutsOpen() {
    return !!els.shortcutsOverlay && !els.shortcutsOverlay.classList.contains('hidden');
  }

  function openShortcutsOverlay() {
    closeAllPopovers();
    els.shortcutsOverlay.classList.remove('hidden');
    els.help.setAttribute('aria-expanded', 'true');
    els.shortcutsClose.focus();
    const onBackdrop = (ev) => {
      if (ev.target === els.shortcutsOverlay) closeShortcutsOverlay();
    };
    els.shortcutsOverlay.addEventListener('click', onBackdrop);
    shortcutsOverlayCleanup = () => els.shortcutsOverlay.removeEventListener('click', onBackdrop);
  }

  function closeShortcutsOverlay() {
    if (!shortcutsOpen()) return;
    if (shortcutsOverlayCleanup) shortcutsOverlayCleanup();
    shortcutsOverlayCleanup = null;
    els.shortcutsOverlay.classList.add('hidden');
    els.help.setAttribute('aria-expanded', 'false');
    if (!els.pill.classList.contains('hidden')) els.help.focus();
  }

  function toggleShortcutsOverlay() {
    if (shortcutsOpen()) closeShortcutsOverlay();
    else openShortcutsOverlay();
  }

  // ===== Mini mode =====
  function setMini(on) {
    settings.controllerMini = on;
    saveSettings({ controllerMini: on });
    closeAllPopovers();
    applyVisibility();
  }

  // ===== Thumbnail previews =====
  function captureThumb() {
    if (!video || video.paused || video.readyState < 2 || reverseRate !== 0) return;
    const src = video.currentSrc || video.src || '';
    if (!src) return;
    if (thumbs.src !== src) {
      thumbs.src = src;
      thumbs.frames = new Map();
      thumbs.blocked = false;
    }
    if (thumbs.blocked) return;
    const key = Math.floor(video.currentTime);
    if (thumbs.frames.has(key)) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 90;
      canvas.getContext('2d').drawImage(video, 0, 0, 160, 90);
      thumbs.frames.set(key, canvas.toDataURL('image/jpeg', 0.7));
      if (thumbs.frames.size > 400) thumbs.frames.delete(thumbs.frames.keys().next().value);
    } catch (err) {
      thumbs.blocked = true; // cross-origin frame taints the canvas: no previews for this reel
    }
  }

  function thumbFor(t) {
    if (!video || thumbs.src !== (video.currentSrc || video.src || '')) return null;
    const base = Math.floor(t);
    for (const d of [0, -1, 1, -2, 2]) {
      const hit = thumbs.frames.get(base + d);
      if (hit) return hit;
    }
    return null;
  }

  // ===== Visibility, theme and position =====
  function applyVisibility() {
    if (!els.pill) return;
    const show = controllerActive() && !!video;
    els.pill.classList.toggle('hidden', !show || settings.controllerMini);
    els.chip.classList.toggle('hidden', !show || !settings.controllerMini);
    els.pill.classList.toggle('compact', window.innerWidth < COMPACT_BELOW_PX);
    if (!show) {
      closeAllPopovers();
      closeShortcutsOverlay();
    }
  }

  function setBoxPosition(el, pos) {
    el.style.left = '';
    el.style.right = '';
    el.style.top = '';
    el.style.bottom = '';
    el.style.transform = '';
    Object.assign(el.style, pos);
  }

  function clampFreePos(pos) {
    const left = parseFloat(pos.left);
    const top = parseFloat(pos.top);
    if (!isFinite(left) || !isFinite(top)) return null;
    const w = els.pill && els.pill.offsetWidth ? els.pill.offsetWidth : 200;
    const h = els.pill && els.pill.offsetHeight ? els.pill.offsetHeight : 44;
    return {
      left: Math.max(4, Math.min(window.innerWidth - Math.min(w, window.innerWidth) - 4, left)) + 'px',
      top: Math.max(4, Math.min(window.innerHeight - h - 4, top)) + 'px',
      transform: 'none'
    };
  }

  function currentPosition() {
    if (settings.controllerAnchor === 'free' && settings.controllerPos) {
      const free = clampFreePos(settings.controllerPos);
      if (free) return free;
    }
    return ANCHORS[settings.controllerAnchor] || ANCHORS['bottom-center'];
  }

  function applyPosition() {
    if (!els.pill) return;
    const pos = currentPosition();
    setBoxPosition(els.pill, pos);
    setBoxPosition(els.chip, pos);
  }

  // Snap a released drag to the nearest anchor when close enough.
  function snapToAnchor() {
    const r = els.pill.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const free = { left: els.pill.style.left, top: els.pill.style.top, transform: 'none' };
    let best = null;
    let bestDist = Infinity;
    for (const [name, anchor] of Object.entries(ANCHORS)) {
      if (name === 'b') continue; // same spot as bottom-center
      setBoxPosition(els.pill, anchor);
      const ar = els.pill.getBoundingClientRect();
      const dist = Math.hypot(ar.left + ar.width / 2 - cx, ar.top + ar.height / 2 - cy);
      if (dist < bestDist) {
        bestDist = dist;
        best = name;
      }
    }
    setBoxPosition(els.pill, free);
    return bestDist < 40 ? best : null;
  }

  // Collision avoidance: keep an anchored pill off Instagram dialogs (comments,
  // share sheet). Uses the CSS `translate` property so the anchor's own
  // transform is untouched, and resets as soon as nothing overlaps.
  function checkCollisions() {
    if (!els.pill || els.pill.classList.contains('hidden')) return;
    let want = { x: 0, y: 0 };
    if (settings.controllerAnchor !== 'free') {
      const raw = els.pill.getBoundingClientRect();
      const pr = {
        left: raw.left - nudge.x,
        right: raw.right - nudge.x,
        top: raw.top - nudge.y,
        bottom: raw.bottom - nudge.y
      };
      const dialogs = document.querySelectorAll('[role="dialog"], [aria-label="Comments"]');
      for (const d of dialogs) {
        if (host && host.contains(d)) continue;
        const r = d.getBoundingClientRect();
        if (r.width < 40 || r.height < 40) continue;
        if (r.width >= window.innerWidth * 0.95 && r.height >= window.innerHeight * 0.95) continue; // full-page modal: nowhere to go
        const overlap = !(pr.right + 12 < r.left || pr.left - 12 > r.right ||
                          pr.bottom + 12 < r.top || pr.top - 12 > r.bottom);
        if (!overlap) continue;
        const roomLeft = r.left - 12;
        const roomRight = window.innerWidth - r.right - 12;
        const width = pr.right - pr.left;
        if (roomLeft >= width) {
          want = { x: r.left - 12 - pr.right, y: 0 };
        } else if (roomRight >= width) {
          want = { x: r.right + 12 - pr.left, y: 0 };
        } else if (r.top - 12 >= pr.bottom - pr.top) {
          want = { x: 0, y: r.top - 12 - pr.bottom };
        }
        break;
      }
    }
    if (want.x !== nudge.x || want.y !== nudge.y) {
      nudge = want;
      const value = nudge.x || nudge.y ? `${nudge.x}px ${nudge.y}px` : '';
      els.pill.style.translate = value;
      els.chip.style.translate = value;
    }
  }

  // ===== Painting =====
  function setHtmlIfChanged(el, html) {
    if (el._rsHtml !== html) {
      el._rsHtml = html;
      el.innerHTML = html;
    }
  }

  function paint() {
    if (!els.pill) return;
    const dur = effectiveDuration(video);
    const hasMeta = !!video && isFinite(dur);
    const playing = !!video && !video.paused && !video.ended && reverseRate === 0;
    setHtmlIfChanged(els.play, playing ? SVG.pause : SVG.play);
    els.play.title = playing ? 'Pause (Space)' : 'Play (Space)';
    els.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    els.time.textContent = video ? fmt(video.currentTime) + ' / ' + fmt(dur) : '--:-- / --:--';
    const progress = hasMeta ? Math.max(0, Math.min(100, (video.currentTime / dur) * 100)) : 0;
    els.fill.style.width = progress + '%';
    els.thumb.style.left = progress + '%';
    let bufPercent = 0;
    if (hasMeta && video.buffered && video.buffered.length > 0) {
      try {
        bufPercent = Math.min(100, (video.buffered.end(video.buffered.length - 1) / dur) * 100);
      } catch (err) {
        // buffered not accessible
      }
    }
    els.buffer.style.width = bufPercent + '%';
    if (hasMeta && loopReady()) {
      els.loopRange.classList.add('show');
      els.loopRange.style.left = (loopStart / dur) * 100 + '%';
      els.loopRange.style.width = ((loopEnd - loopStart) / dur) * 100 + '%';
    } else {
      els.loopRange.classList.remove('show');
    }
    els.track.classList.toggle('disabled', !hasMeta);
    els.track.setAttribute('aria-valuenow', String(Math.round(progress)));
    els.track.setAttribute('aria-valuetext', els.time.textContent);
    els.speed.textContent = settings.playbackRate + 'x';
    els.revSegments.forEach((btn) => {
      const active = reverseRate === parseInt(btn.dataset.rev, 10);
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    els.pip.classList.toggle('on', !!video && document.pictureInPictureElement === video);
    els.loopStartBtn.classList.toggle('on', loopStart !== null);
    els.loopEndBtn.classList.toggle('on', loopEnd !== null);
    els.loopStartBtn.title = loopStart !== null ? 'Clear loop (A at ' + fmt(loopStart) + ')' : 'Set loop start (A)';
    els.loopEndBtn.title = loopEnd !== null ? 'Clear loop end (B at ' + fmt(loopEnd) + ')' : 'Set loop end (B)';
    setHtmlIfChanged(els.chipIcon, playing ? SVG.pause : SVG.play);
    els.chipText.textContent = reverseRate !== 0 ? '-' + reverseRate + 'x' : settings.playbackRate + 'x';
  }

  // ===== Keyboard shortcuts =====
  // Inside the controller (pill focused): everything in the help overlay.
  // On the page: only the letter keys, so Instagram's own Space/arrow handling
  // is never hijacked. Typing in comments/DMs is always left alone.
  function isEditableTarget(el) {
    if (!el || !(el instanceof Element)) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function onShortcutKey(e) {
    if (!els.pill || !controllerActive() || !video) return;
    if (typeof e.key !== 'string' || e.isComposing) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
    const realTarget = path[0];
    if (isEditableTarget(realTarget)) return;
    const inside = !!host && path.includes(host);

    if (e.key === 'Escape' && shortcutsOpen()) {
      closeShortcutsOverlay();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // The speed popover handles its own keys.
    if (inside && els.speedPopover && path.includes(els.speedPopover)) return;
    // Never steal the user's own navigation keys.
    if (e.code === settings.nextKey || e.code === settings.prevKey) return;

    const onControl = inside && realTarget instanceof Element &&
      (realTarget.tagName === 'BUTTON' || realTarget.classList.contains('overflow-item'));
    let handled = true;
    switch (e.key) {
      case ' ':
        // Space on a focused button activates that button natively.
        if (!inside || onControl) handled = false;
        else togglePlay();
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (!inside) handled = false;
        else nudgeSecs((e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 5));
        break;
      case 'Home':
        if (!inside) handled = false;
        else seekToTime(0);
        break;
      case 'End':
        if (!inside) handled = false;
        else seekToTime(effectiveDuration(video) - 0.1);
        break;
      case 'ArrowUp':
      case 'ArrowDown':
        if (!inside) handled = false;
        else stepSpeed(e.key === 'ArrowUp' ? 1 : -1);
        break;
      default:
        if (e.repeat) {
          handled = false;
          break;
        }
        switch (e.key.length === 1 ? e.key.toLowerCase() : e.key) {
          case 'r':
            cycleReverse();
            showToast(reverseRate ? 'Reverse -' + reverseRate + 'x' : 'Reverse off');
            break;
          case 'p':
            togglePip();
            break;
          case 'd':
            downloadVideo();
            break;
          case 'm':
            setMini(!settings.controllerMini);
            break;
          case 'a':
            setLoopPoint('start');
            break;
          case 'b':
            setLoopPoint('end');
            break;
          case '?':
            toggleShortcutsOverlay();
            break;
          default:
            handled = false;
        }
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  // ===== Build =====
  function build() {
    if (host) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;

    const pill = document.createElement('div');
    pill.className = 'pill hidden';
    pill.setAttribute('role', 'toolbar');
    pill.setAttribute('aria-label', 'ReelScroll video controls');
    pill.innerHTML =
      '<button data-act="back" title="Back 5s" aria-label="Back 5 seconds">' + SVG.back + '</button>' +
      '<button data-act="play" title="Play (Space)" aria-label="Play">' + SVG.play + '</button>' +
      '<button data-act="fwd" title="Forward 5s" aria-label="Forward 5 seconds">' + SVG.fwd + '</button>' +
      '<span class="time">--:-- / --:--</span>' +
      '<div class="track" role="slider" aria-label="Video timeline" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" tabindex="0">' +
        '<div class="rail">' +
          '<div class="buffer"></div>' +
          '<div class="loop-range"></div>' +
          '<div class="fill"></div>' +
          '<div class="thumb"></div>' +
          '<div class="tooltip"><img class="thumb-img" alt=""><span class="tooltip-time">0:00</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="popover-anchor">' +
        '<button data-act="speed" class="speed" title="Playback speed (↑/↓)" aria-label="Playback speed" aria-haspopup="listbox" aria-expanded="false">1x</button>' +
        '<div class="popover speed-popover hidden">' +
          '<div class="popover-header">Playback speed</div>' +
          '<ul class="popover-list" role="listbox" aria-label="Playback speed"></ul>' +
        '</div>' +
      '</div>' +
      '<div class="segmented rev-segmented" role="group" aria-label="Reverse playback">' +
        '<button class="segmented-btn" data-rev="0" aria-pressed="true" title="Normal playback">Fwd</button>' +
        '<button class="segmented-btn" data-rev="1" aria-pressed="false" title="Reverse -1x (R)">-1×</button>' +
        '<button class="segmented-btn" data-rev="2" aria-pressed="false" title="Reverse -2x (R)">-2×</button>' +
      '</div>' +
      '<button data-act="loop-start" title="Set loop start (A)" aria-label="Set loop start">' + SVG.loopStart + '</button>' +
      '<button data-act="loop-end" title="Set loop end (B)" aria-label="Set loop end">' + SVG.loopEnd + '</button>' +
      '<button data-act="pip" title="Picture-in-picture (P)" aria-label="Toggle picture-in-picture">' + SVG.pip + '</button>' +
      '<button data-act="dl" title="Download video (D)" aria-label="Download video">' + SVG.dl +
        '<svg class="dl-ring" viewBox="0 0 32 32" width="100%" height="100%" aria-hidden="true"><circle cx="16" cy="16" r="14"></circle></svg>' +
      '</button>' +
      '<button data-act="help" title="Keyboard shortcuts (?)" aria-label="Show keyboard shortcuts" aria-expanded="false">' + SVG.help + '</button>' +
      '<div class="popover-anchor">' +
        '<button data-act="overflow" class="overflow-btn" title="More options" aria-label="More options" aria-haspopup="menu" aria-expanded="false">' + SVG.more + '</button>' +
        '<div class="popover overflow-menu align-right hidden" role="menu" aria-label="More options">' +
          '<div class="popover-item overflow-item" role="menuitem" tabindex="0" data-act="overflow-reverse">Reverse (R)</div>' +
          '<div class="popover-item overflow-item" role="menuitem" tabindex="0" data-act="overflow-pip">Picture-in-picture (P)</div>' +
          '<div class="popover-item overflow-item" role="menuitem" tabindex="0" data-act="overflow-help">Shortcuts (?)</div>' +
        '</div>' +
      '</div>' +
      '<button data-act="mini" title="Minimize (M)" aria-label="Minimize controller">' + SVG.minimize + '</button>';

    const chip = document.createElement('div');
    chip.className = 'chip hidden';
    chip.setAttribute('role', 'button');
    chip.setAttribute('tabindex', '0');
    chip.setAttribute('aria-label', 'Expand ReelScroll controls');
    chip.title = 'Expand controls (M)';
    chip.innerHTML = '<span class="chip-icon"></span><span class="chip-text">1x</span>';

    const shortcutsOverlay = document.createElement('div');
    shortcutsOverlay.className = 'shortcuts-overlay hidden';
    shortcutsOverlay.innerHTML =
      '<div class="shortcuts-panel" role="dialog" aria-modal="true" aria-labelledby="rs-shortcuts-title">' +
        '<div class="shortcuts-header">' +
          '<h2 class="shortcuts-title" id="rs-shortcuts-title">ReelScroll shortcuts</h2>' +
          '<button class="shortcuts-close" aria-label="Close shortcuts">×</button>' +
        '</div>' +
        '<div class="shortcuts-grid">' +
          '<kbd class="shortcut-key">Space</kbd><span class="shortcut-desc">Play / pause *</span>' +
          '<kbd class="shortcut-key">← / →</kbd><span class="shortcut-desc">Seek ±5s (Shift: ±10s) *</span>' +
          '<kbd class="shortcut-key">Home / End</kbd><span class="shortcut-desc">Start / end *</span>' +
          '<kbd class="shortcut-key">↑ / ↓</kbd><span class="shortcut-desc">Speed up / down *</span>' +
          '<kbd class="shortcut-key">R</kbd><span class="shortcut-desc">Cycle reverse</span>' +
          '<kbd class="shortcut-key">A / B</kbd><span class="shortcut-desc">Set / clear loop start / end</span>' +
          '<kbd class="shortcut-key">P</kbd><span class="shortcut-desc">Toggle picture-in-picture</span>' +
          '<kbd class="shortcut-key">D</kbd><span class="shortcut-desc">Download</span>' +
          '<kbd class="shortcut-key">M</kbd><span class="shortcut-desc">Minimize / expand</span>' +
          '<kbd class="shortcut-key">?</kbd><span class="shortcut-desc">Show this help</span>' +
        '</div>' +
        '<p class="shortcuts-note">* while the controller has focus (click it or Tab into it). ' +
        'Letter keys work anywhere on the page except while typing, and never override your Reels navigation keys.</p>' +
      '</div>';

    shadow.append(style, pill, chip, shortcutsOverlay);
    document.documentElement.appendChild(host);

    els = {
      pill,
      chip,
      chipIcon: chip.querySelector('.chip-icon'),
      chipText: chip.querySelector('.chip-text'),
      play: pill.querySelector('[data-act="play"]'),
      time: pill.querySelector('.time'),
      track: pill.querySelector('.track'),
      rail: pill.querySelector('.rail'),
      buffer: pill.querySelector('.buffer'),
      loopRange: pill.querySelector('.loop-range'),
      fill: pill.querySelector('.fill'),
      thumb: pill.querySelector('.thumb'),
      tooltip: pill.querySelector('.tooltip'),
      tooltipImg: pill.querySelector('.tooltip img'),
      tooltipTime: pill.querySelector('.tooltip-time'),
      speed: pill.querySelector('[data-act="speed"]'),
      speedPopover: pill.querySelector('.speed-popover'),
      speedList: pill.querySelector('.speed-popover .popover-list'),
      revSegments: pill.querySelectorAll('.rev-segmented .segmented-btn'),
      pip: pill.querySelector('[data-act="pip"]'),
      dl: pill.querySelector('[data-act="dl"]'),
      help: pill.querySelector('[data-act="help"]'),
      loopStartBtn: pill.querySelector('[data-act="loop-start"]'),
      loopEndBtn: pill.querySelector('[data-act="loop-end"]'),
      overflowBtn: pill.querySelector('[data-act="overflow"]'),
      overflowMenu: pill.querySelector('.overflow-menu'),
      shortcutsOverlay,
      shortcutsClose: shortcutsOverlay.querySelector('.shortcuts-close')
    };

    applyTheme(settings.controllerTheme);

    // --- Buttons ---
    pill.querySelector('[data-act="back"]').addEventListener('click', () => nudgeSecs(-5));
    pill.querySelector('[data-act="fwd"]').addEventListener('click', () => nudgeSecs(5));
    els.play.addEventListener('click', togglePlay);
    els.speed.addEventListener('click', toggleSpeedPopover);
    els.revSegments.forEach((btn) => {
      btn.addEventListener('click', () => setReverse(parseInt(btn.dataset.rev, 10)));
    });
    els.pip.addEventListener('click', togglePip);
    els.dl.addEventListener('click', downloadVideo);
    els.help.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleShortcutsOverlay();
    });
    els.shortcutsClose.addEventListener('click', closeShortcutsOverlay);
    els.loopStartBtn.addEventListener('click', () => setLoopPoint('start'));
    els.loopEndBtn.addEventListener('click', () => setLoopPoint('end'));
    pill.querySelector('[data-act="mini"]').addEventListener('click', () => setMini(true));
    chip.addEventListener('click', () => setMini(false));
    chip.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setMini(false);
      }
    });

    // --- Overflow menu (compact mode) ---
    els.overflowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (els.overflowMenu.classList.contains('hidden')) openOverflowMenu();
      else closeOverflowMenu();
    });
    const runOverflow = (item) => {
      const act = item.dataset.act;
      closeOverflowMenu();
      if (act === 'overflow-reverse') cycleReverse();
      else if (act === 'overflow-pip') togglePip();
      else if (act === 'overflow-help') openShortcutsOverlay();
    };
    els.overflowMenu.querySelectorAll('.overflow-item').forEach((item) => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        runOverflow(item);
      });
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          runOverflow(item);
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          closeOverflowMenu();
          els.overflowBtn.focus();
        }
      });
    });
    document.addEventListener('click', (e) => {
      if (!eventInside(e, els.overflowMenu, els.overflowBtn)) closeOverflowMenu();
    }, true);

    // --- Timeline: click or drag anywhere on the 24px track ---
    const fracFromEvent = (e) => {
      const r = els.rail.getBoundingClientRect();
      return Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    };
    els.track.addEventListener('pointerdown', (e) => {
      if (!video || !isFinite(effectiveDuration(video))) return;
      if (e.button !== 0) return;
      seeking = true;
      els.track.classList.add('dragging');
      try {
        els.track.setPointerCapture(e.pointerId);
      } catch (err) {
        // Capture unavailable: the drag ends when the pointer leaves.
      }
      seekTo(fracFromEvent(e));
    });
    els.track.addEventListener('pointermove', (e) => {
      if (!video) return;
      const dur = effectiveDuration(video);
      if (!isFinite(dur)) return;
      const frac = fracFromEvent(e);
      if (seeking) seekTo(frac);
      // Hover tooltip: time plus a preview frame when one was captured earlier.
      els.tooltipTime.textContent = fmt(frac * dur);
      els.tooltip.style.left = frac * 100 + '%';
      const preview = thumbFor(frac * dur);
      if (preview) {
        if (els.tooltipImg.src !== preview) els.tooltipImg.src = preview;
        els.tooltipImg.classList.add('show');
      } else {
        els.tooltipImg.classList.remove('show');
      }
    });
    const endScrub = () => {
      if (!seeking) return;
      seeking = false;
      els.track.classList.remove('dragging');
      paint();
    };
    els.track.addEventListener('pointerup', endScrub);
    els.track.addEventListener('pointercancel', endScrub);
    els.track.addEventListener('lostpointercapture', endScrub);

    // --- Drag the pill by its background (never by buttons, the track or popovers) ---
    let drag = null;
    pill.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('button, .track, .popover, .segmented')) return;
      const r = pill.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, x0: e.clientX, y0: e.clientY, moved: false };
      try {
        pill.setPointerCapture(e.pointerId);
      } catch (err) {
        // Capture unavailable: dragging still works while over the pill.
      }
    });
    pill.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        pill.classList.add('dragging');
        closeAllPopovers();
        nudge = { x: 0, y: 0 };
        pill.style.translate = '';
        chip.style.translate = '';
      }
      const pos = clampFreePos({ left: e.clientX - drag.dx, top: e.clientY - drag.dy });
      setBoxPosition(pill, pos);
    });
    const endDrag = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      pill.classList.remove('dragging');
      if (!moved) return;
      const snapped = snapToAnchor();
      if (snapped) {
        settings.controllerAnchor = snapped;
        settings.controllerPos = null;
        saveSettings({ controllerAnchor: snapped, controllerPos: null });
      } else {
        const pos = { left: pill.style.left, top: pill.style.top };
        settings.controllerAnchor = 'free';
        settings.controllerPos = pos;
        saveSettings({ controllerAnchor: 'free', controllerPos: pos });
      }
      applyPosition();
    };
    pill.addEventListener('pointerup', endDrag);
    pill.addEventListener('pointercancel', endDrag);

    // --- Keyboard shortcuts ---
    window.addEventListener('keydown', onShortcutKey, true);

    // Keep a dragged position on screen and re-evaluate compact mode on resize.
    window.addEventListener('resize', () => {
      applyPosition();
      applyVisibility();
    });

    applyPosition();
  }

  function tick() {
    const now = performance.now();
    // Re-detect twice a second: cheap, catches reel switches the observer misses.
    if (now - lastDetectAt > 500) {
      lastDetectAt = now;
      if (!host || !host.isConnected) {
        // IG re-rendered the document root: re-attach our host.
        if (host) document.documentElement.appendChild(host);
      }
      if (controllerActive()) {
        bindVideo(detectVideo());
        if (video) {
          // Same element, new reel (IG reuses <video>): reset end-tracking so the
          // old reel's tail doesn't instantly advance the new one.
          if (video.currentSrc !== lastSrc) {
            lastSrc = video.currentSrc;
            lastTime = video.currentTime || 0;
            advancedFor = null;
            pendingAdvance = null;
            clearEndedStampFor(video.currentSrc);
            clearLoop();
            bindMarkAt = performance.now();
          }
          // React re-adds attrs and resets rate on source swaps; heal both.
          stripLocks(video);
          if (reverseRate === 0 && video.playbackRate !== settings.playbackRate) applyRate(video);
        }
      } else {
        bindVideo(null);
        stopReverse();
      }
      applyVisibility();
    }
    if (now - lastCollisionAt > 1000) {
      lastCollisionAt = now;
      checkCollisions();
    }
    if (now - lastThumbAt > 900) {
      lastThumbAt = now;
      captureThumb();
    }
    // End watchdog: catches reels whose `ended` never fires (loop, MSE, races).
    checkNearEnd();
    enforceLoop();
    if (video && !seeking && now - lastPaintAt > 100) {
      lastPaintAt = now;
      paint();
    }
    requestAnimationFrame(tick);
  }

  // Read-only snapshot for the console: run `__reelscrollDebug()` on a Reels
  // page and paste the result when reporting that advance/nav misbehaves.
  function debugSnapshot() {
    const dur = effectiveDuration(video);
    let seekEnd = null;
    try {
      if (video && video.seekable && video.seekable.length > 0) {
        seekEnd = +video.seekable.end(video.seekable.length - 1).toFixed(2);
      }
    } catch (err) {
      // Seekable unreadable.
    }
    return {
      reelsPage: isReelsPage(),
      enabled: settings.enabled,
      controllerEnabled: settings.controllerEnabled,
      autoAdvance: settings.autoAdvance,
      hasVideo: !!video,
      videosOnPage: document.querySelectorAll('video').length,
      paused: video ? video.paused : null,
      ended: video ? video.ended : null,
      loop: video ? video.loop : null,
      pipBlocked: video ? !!video.disablePictureInPicture : null,
      currentTime: video ? +video.currentTime.toFixed(2) : null,
      duration: video ? (isFinite(video.duration) ? +video.duration.toFixed(2) : String(video.duration)) : null,
      effectiveDuration: isFinite(dur) ? +dur.toFixed(2) : null,
      seekableEnd: seekEnd,
      playbackRate: video ? video.playbackRate : null,
      pipOpen: !!document.pictureInPictureElement,
      reverseRate: reverseRate,
      abLoop: loopReady() ? [loopStart, loopEnd] : null,
      advancedFor: advancedFor,
      pendingAdvance: pendingAdvance ? { src: pendingAdvance.src, fireAt: pendingAdvance.fireAt, retried: pendingAdvance.retried } : null
    };
  }

  function initObservers() {
    // URL watcher for SPA navigation; detection itself runs in tick().
    let lastUrl = location.href;
    setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        // Keep a floating PiP video bound: it is still what the user watches.
        if (!document.pictureInPictureElement) bindVideo(null);
        stopReverse();
        applyVisibility();
      }
    }, 1000);
  }

  async function init() {
    await loadSettings();
    build();
    initObservers();
    applyVisibility();
    paint();
    try {
      window.__reelscrollDebug = debugSnapshot;
    } catch (err) {
      // Sealed window object on this page: snapshot stays unavailable.
    }
    requestAnimationFrame(tick);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
