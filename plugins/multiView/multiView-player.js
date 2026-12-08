(function () {
    'use strict';

    const STORAGE_KEY = 'stash-multiview-queue';
    // The Add panel's tile count (shared with the Stash side) and its last
    // choice. Their names are from when it was Roulette.
    const ROULETTE_COUNT_KEY = 'stash-multiview-roulette-count';
    const ROULETTE_WANT_KEY = 'stash-multiview-roulette-want';
    const SETTINGS_KEY = 'stash-multiview-settings';

    // Stall recovery tuning. A stalled transcode is re-sourced from the
    // current playhead, but bounded so a permanently-dead stream can't
    // hammer the shared transcoder into a freeze:
    //  - STALL_TIMEOUT_MS: how long a `waiting` may persist before we act.
    //  - RECOVERY_COOLDOWN_MS: minimum gap between two recoveries on one
    //    cell, so rapid waiting/error bursts collapse into one attempt.
    //  - MAX_RECOVERIES: hard cap; once hit we give up (filter cells advance).
    //  - SUSTAINED_PLAY_MS: budget is forgiven ONE recovery at a time only
    //    after this much *uninterrupted* playback (a stall cancels the window).
    //    Kept above STALL_TIMEOUT_MS so a stream must play substantially longer
    //    than it takes to detect a stall before earning budget back — a tight
    //    stall loop therefore walks up to the cap instead of looping forever.
    const STALL_TIMEOUT_MS = 12000;
    const RECOVERY_COOLDOWN_MS = 6000;
    const MAX_RECOVERIES = 3;
    const SUSTAINED_PLAY_MS = 20000;
    const SEEKING_SPINNER_DELAY_MS = 350;
    // Seconds a tile plays in view with its sound running and no frame shown
    // before it moves to the transcode (see the picture watch in render).
    const NO_PICTURE_AFTER_S = 2.5;
    // When a render adds several cells at once (initial load, Add),
    // ramp their stream starts apart by this much per cell instead of firing
    // all N transcode requests at the same instant — a simultaneous burst
    // saturates a slow link / the shared transcoder and makes every cell stall.
    const STREAM_STAGGER_MS = 200;
    // Hide the hover overlay/controls and the cursor after the pointer sits
    // still this long, like a video player. Any movement restores them.
    const IDLE_HIDE_MS = 2500;
    // The most tiles on a wall: scenes, filter slots and clips together.
    const MAX_TILES = 16;
    // Auto Next's choices, in seconds of play (0: off).
    const AUTO_CHOICES = [0, 30, 60, 120, 300];

    const PROGRESS_KEY = 'stash-multiview-progress';
    const PROGRESS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
    const PROGRESS_SAVE_INTERVAL_MS = 5000;
    const PROGRESS_MIN_SAVE = 5;
    // If a saved position is within this many seconds of the end (or past it —
    // e.g. the scene was re-encoded shorter since), don't resume: a ?start=
    // past EOF triggers an immediate error/recovery storm, and resuming into
    // the last few seconds is pointless. Start fresh instead.
    const PROGRESS_END_MARGIN = 10;

    // How close to the bottom of a cell the pointer has to be for that cell to
    // enter its "seek zone" (bar grows, controls lift, time readout appears).
    // Measured in JS because the overlay covers the bar's hit strip; see the
    // .mv-seek-zone rules in the stylesheet for why :hover cannot do this.
    // The strip under a tile's buttons: the seek bar's zone. The buttons sit
    // above it for good (the overlay's bottom padding), so nothing moves when
    // the bar grows and a button never slips out from under the pointer.
    const SEEK_ZONE_PX = 20;

    // A/B loops. Per-scene [A, B] range that a cell replays forever instead of
    // playing the whole scene. Stored per scene id in localStorage, no TTL (a
    // loop is deliberate user work, unlike a resume position), pruned to the
    // most recently touched LOOP_MAX_ENTRIES so the map can't grow forever.
    //  - LOOP_MIN_SECONDS: shortest range we accept, so a stray double-tap
    //    can't create a 100ms loop that just thrashes the decoder.
    //  - LOOP_EPSILON: timeupdate only fires ~4x/sec, so treat "at B" as
    //    slightly before B rather than waiting to overshoot it.
    //  - LOOP_RESOURCE_COOLDOWN_MS: a transcoded cell that can't seek inside
    //    its buffer has to re-request the stream at ?start=A to loop. That
    //    spawns a fresh ffmpeg each time, so bound how often one cell may do
    //    it; a loop shorter than the cooldown just overruns B a little.
    const LOOPS_KEY = 'stash-multiview-loops';
    const LOOP_MIN_SECONDS = 1;
    const LOOP_EPSILON = 0.15;
    const LOOP_RESOURCE_COOLDOWN_MS = 3000;
    const LOOP_MAX_ENTRIES = 500;

    // �"?�"? SVGs �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    const ICON_VOLUME_ON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 512" aria-hidden="true"><path fill="currentColor" d="M533.6 32.5C598.5 85.2 640 165.8 640 256s-41.5 170.7-106.4 223.5c-10.3 8.4-25.4 6.8-33.8-3.5s-6.8-25.4 3.5-33.8C557.5 398.2 592 331.2 592 256s-34.5-142.2-88.7-186.2c-10.3-8.4-11.8-23.5-3.5-33.8s23.5-11.8 33.8-3.5zM473.1 107c43.2 35.2 70.9 88.9 70.9 149s-27.7 113.8-70.9 149c-10.3 8.4-25.4 6.8-33.8-3.5s-6.8-25.4 3.5-33.8C475.3 341.3 496 301.1 496 256s-20.7-85.3-53.2-111.8c-10.3-8.4-11.8-23.5-3.5-33.8s23.5-11.8 33.8-3.5zm-60.5 74.5C434.1 199.1 448 225.9 448 256s-13.9 56.9-35.4 74.5c-10.3 8.4-25.4 6.8-33.8-3.5s-6.8-25.4 3.5-33.8C393.1 284.4 400 271 400 256s-6.9-28.4-17.7-37.3c-10.3-8.4-11.8-23.5-3.5-33.8s23.5-11.8 33.8-3.5zM301.1 34.8C312.6 40 320 51.4 320 64V448c0 12.6-7.4 24-18.9 29.2s-25 3.1-34.4-5.3L131.8 352H64c-35.3 0-64-28.7-64-64V224c0-35.3 28.7-64 64-64h67.8L266.7 40.1c9.4-8.4 22.9-10.7 34.4-5.3z"/></svg>`;

    const ICON_VOLUME_OFF = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512" aria-hidden="true"><path fill="currentColor" d="M301.1 34.8C312.6 40 320 51.4 320 64V448c0 12.6-7.4 24-18.9 29.2s-25 3.1-34.4-5.3L131.8 352H64c-35.3 0-64-28.7-64-64V224c0-35.3 28.7-64 64-64h67.8L266.7 40.1c9.4-8.4 22.9-10.7 34.4-5.3zM425 167l55 55 55-55c9.4-9.4 24.6-9.4 33.9 0s9.4 24.6 0 33.9l-55 55 55 55c9.4 9.4 9.4 24.6 0 33.9s-24.6 9.4-33.9 0l-55-55-55 55c-9.4 9.4-24.6 9.4-33.9 0s-9.4-24.6 0-33.9l55-55-55-55c-9.4-9.4-9.4-24.6 0-33.9s24.6-9.4 33.9 0z"/></svg>`;

    const ICON_REMOVE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 512" aria-hidden="true"><path fill="currentColor" d="M342.6 150.6c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L192 210.7 86.6 105.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3L146.7 256 41.4 361.4c-12.5 12.5-12.5 32.8 0 45.3s32.8 12.5 45.3 0L192 301.3 297.4 406.6c12.5 12.5 32.8 12.5 45.3 0s12.5-32.8 0-45.3L237.3 256l105.3-105.4z"/></svg>`;

    const ICON_PLAY  = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 512" aria-hidden="true"><path fill="currentColor" d="M73 39c-14.8-9.1-33.4-9.4-48.5-.9S0 62.6 0 80V432c0 17.4 9.4 33.4 24.5 41.9S58.2 482 73 473l288-176c14.3-8.7 23-24.2 23-41s-8.7-32.2-23-41L73 39z"/></svg>`;
    const ICON_PAUSE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 512" aria-hidden="true"><path fill="currentColor" d="M48 64C21.5 64 0 85.5 0 112V400c0 26.5 21.5 48 48 48H80c26.5 0 48-21.5 48-48V112c0-26.5-21.5-48-48-48H48zm192 0c-26.5 0-48 21.5-48 48V400c0 26.5 21.5 48 48 48h32c26.5 0 48-21.5 48-48V112c0-26.5-21.5-48-48-48H240z"/></svg>`;
    const ICON_SWEAT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" aria-hidden="true"><path fill="currentColor" d="M22.855.758L7.875 7.024l12.537 9.733c2.633 2.224 6.377 2.937 9.77 1.518c4.826-2.018 7.096-7.576 5.072-12.413C33.232 1.024 27.68-1.261 22.855.758zm-9.962 17.924L2.05 10.284L.137 23.529a7.993 7.993 0 0 0 2.958 7.803a8.001 8.001 0 0 0 9.798-12.65zm15.339 7.015l-8.156-4.69l-.033 9.223c-.088 2 .904 3.98 2.75 5.041a5.462 5.462 0 0 0 7.479-2.051c1.499-2.644.589-6.013-2.04-7.523z"/></svg>`;
    const ICON_DICE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M13.763,0 L2.178,0 C0.998,0 0.043,0.966 0.043,2.155 L0.043,13.845 C0.043,15.034 0.998,15.999 2.178,15.999 L13.763,15.999 C14.944,15.999 15.899,15.034 15.899,13.845 L15.899,2.155 C15.898,0.966 14.943,0 13.763,0 Z M4.002,6.153 C2.856,6.153 1.927,5.202 1.927,4.03 C1.927,2.858 2.856,1.907 4.002,1.907 C5.148,1.907 6.078,2.858 6.078,4.03 C6.078,5.202 5.148,6.153 4.002,6.153 Z M12.002,14.153 C10.856,14.153 9.927,13.202 9.927,12.03 C9.927,10.858 10.856,9.907 12.002,9.907 C13.148,9.907 14.078,10.858 14.078,12.03 C14.078,13.202 13.148,14.153 12.002,14.153 Z M8.002,10.153 C6.856,10.153 5.927,9.202 5.927,8.03 C5.927,6.858 6.856,5.907 8.002,5.907 C9.148,5.907 10.078,6.858 10.078,8.03 C10.078,9.202 9.148,10.153 8.002,10.153 Z"/></svg>`;
    const ICON_PREV = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 512" aria-hidden="true"><path fill="currentColor" d="M267.5 440.6c9.5 7.9 22.8 9.7 34.1 4.4s18.4-16.6 18.4-29V96c0-12.4-7.2-23.7-18.4-29s-24.5-3.4-34.1 4.4l-192 160L64 241V96c0-17.7-14.3-32-32-32S0 78.3 0 96V416c0 17.7 14.3 32 32 32s32-14.3 32-32V271l11.5 9.6 192 160z"/></svg>`;
    const ICON_NEXT = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 512" aria-hidden="true"><path fill="currentColor" d="M52.5 440.6c-9.5 7.9-22.8 9.7-34.1 4.4S0 428.4 0 416V96C0 83.6 7.2 72.3 18.4 67s24.5-3.4 34.1 4.4l192 160L256 241V96c0-17.7 14.3-32 32-32s32 14.3 32 32V416c0 17.7-14.3 32-32 32s-32-14.3-32-32V271l-11.5 9.6-192 160z"/></svg>`;
    const ICON_EXPAND = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 10L21 3M21 3H16.5M21 3V7.5M10 14L3 21M3 21H7.5M3 21L3 16.5"/></svg>`;
    const ICON_COMPRESS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 3L14 10M14 10H18.5M14 10V5.5M3 21L10 14M10 14H5.5M10 14V18.5"/></svg>`;
    const ICON_LOOP = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" aria-hidden="true"><path fill="currentColor" d="M0 224c0 17.7 14.3 32 32 32s32-14.3 32-32c0-53 43-96 96-96H320v32c0 12.9 7.8 24.6 19.8 29.6s25.7 2.2 34.9-6.9l64-64c12.5-12.5 12.5-32.8 0-45.3l-64-64c-9.2-9.2-22.9-11.9-34.9-6.9S320 19.1 320 32V64H160C71.6 64 0 135.6 0 224zm512 64c0-17.7-14.3-32-32-32s-32 14.3-32 32c0 53-43 96-96 96H192V352c0-12.9-7.8-24.6-19.8-29.6s-25.7-2.2-34.9 6.9l-64 64c-12.5 12.5-12.5 32.8 0 45.3l64 64c9.2 9.2 22.9 11.9 34.9 6.9s19.8-16.6 19.8-29.6V448H352c88.4 0 160-71.6 160-160z"/></svg>`;
    const ICON_ROTATE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>`;
    const ICON_MORE = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="19" cy="12" r="2.2"/></svg>`;
    const ICON_KEEP = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 3h6l-1 6 4 4H6l4-4z"/><path d="M12 13v8"/></svg>`;
    const ICON_SIMILAR = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/></svg>`;
    const ICON_PLUS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
    const ICON_FLIP = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 7 5 5-5 5V7"/><path d="m21 7-5 5 5 5V7"/><path d="M12 20v2"/><path d="M12 14v2"/><path d="M12 8v2"/><path d="M12 2v2"/></svg>`;
    // �"?�"? State �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    let queue = [];
    let scenes = {};         // id ��' { id, title, streams }
    const unmutedIds = new Set();
    let openPopupId = null;
    const seekBases = new Map(); // id ��' seconds already consumed before current src load
    const filterBackedCells = new Map(); // resolved sceneId ��' original filter item

    // Image clips. A queued image is {type: 'image', id, filter}. Its filter
    // (performer 0) matches no scene, so a client that doesn't know image
    // entries (an older player, the iOS app) resolves the slot to nothing
    // rather than to a random scene. Its tile is keyed `image:<id>`, which no
    // scene id can be.
    const IMAGE_KEY_PREFIX = 'image:';
    const isImageItem = it => !!it && typeof it === 'object' && it.type === 'image' && it.id != null;
    const isImageKey = id => typeof id === 'string' && id.startsWith(IMAGE_KEY_PREFIX);
    const imageKey = imageId => IMAGE_KEY_PREFIX + imageId;
    const imageIdOf = key => key.slice(IMAGE_KEY_PREFIX.length);
    // The tile key of a queue item that always shows the same thing (a scene
    // or an image), or null for a filter slot.
    const fixedKeyOf = item => typeof item === 'string' ? item : (isImageItem(item) ? imageKey(String(item.id)) : null);

    // The same scene on more than one tile (a loop on each, say): the stored
    // queue holds its id once for each, and each tile gets a key of its own,
    // the id for the first and `<id>~<n>` after it, which no scene id can be.
    // sceneOf gives the scene (or image, or nothing) behind any key, and
    // onWall says whether a scene is on any tile.
    const sceneOf = key => String(key).replace(/~\d+$/, '');
    const copyKey = (id, n) => n > 1 ? `${id}~${n}` : String(id);
    const onWall = scene => queue.some(k => sceneOf(k) === String(scene));

    // A source that finds nothing keeps its tile, dark, with the reason
    // (buildNothingCell), instead of leaving the wall. Its key is `none:<n>`,
    // which no scene id can be, and filterBackedCells maps it to its slot as
    // for any following tile, so ⏭, Next all, Remove and swaps work on it.
    const NONE_KEY_PREFIX = 'none:';
    const isNoneKey = id => typeof id === 'string' && id.startsWith(NONE_KEY_PREFIX);
    const nothingWhy = new Map();   // none key -> 'none' (no match), 'taken' (all on the wall), 'failed'
    let noneSeq = 0;
    function newNoneKey(why) {
        const key = NONE_KEY_PREFIX + (++noneSeq);
        nothingWhy.set(key, why);
        return key;
    }

    // ── Stream URL + playhead helpers ──────────────────────────────────────
    // A transcoded stream URL carries a container extension; a direct stream
    // (/scene/ID/stream) does not. This decides whether seeking must go through
    // ?start= (transcode, where currentTime seeking is unreliable) or can use
    // video.currentTime directly (direct stream).
    function isTranscodeUrl(src) {
        return !!src && (src.includes('.webm') || src.includes('.mp4'));
    }
    // The stream URL with any ?start=/&start= offset stripped off.
    function stripStart(src) {
        return (src || '').split(/[?&]start=/)[0];
    }
    // Append a start offset to a base URL, choosing ? or & as needed.
    function withStart(baseSrc, t) {
        return baseSrc + (baseSrc.includes('?') ? '&' : '?') + 'start=' + t;
    }
    // Effective scene playhead: currentTime plus the offset already consumed
    // before the current transcode src (?start=), tracked in seekBases.
    function effectivePlayhead(video, id) {
        const src = video.getAttribute('src') || '';
        // A tile waiting for its turn (see videoCap) is where it stopped, or
        // where it will start.
        if (!src && video._mvParkedAt != null) return video._mvParkedAt;
        let t = video.currentTime;
        if (src.match(/[?&]start=/)) t += (seekBases.get(id) || 0);
        return t;
    }
    // Whole-scene length. The element's own duration is only trustworthy when
    // the src covers the whole scene, so Stash's metadata wins where we have it.
    function totalDuration(id, video) {
        return scenes[id]?.duration || (video && isFinite(video.duration) ? video.duration : null);
    }
    // The buffering spinner overlay, idempotent per cell.
    function showSpinner(cell) {
        if (!cell || cell.querySelector('.mv-loading')) return;
        const s = document.createElement('div');
        s.className = 'mv-loading';
        s.innerHTML = '<div class="mv-spinner"></div>';
        cell.appendChild(s);
    }
    function hideSpinner(cell) {
        cell?.querySelector('.mv-loading')?.remove();
    }

    // �"?�"? Web Audio �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    let audioCtx = null;
    const cellGains = new Map(); // id -> { video, gain }

    function getAudioCtx() {
        if (!audioCtx) {
            audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        // Browsers suspend AudioContext until a user gesture; resume eagerly
        if (audioCtx.state === 'suspended') audioCtx.resume();
        return audioCtx;
    }

    function connectAudio(id, video) {
        if (cellGains.get(id)?.video === video) return; // already connected
        // One for a video before it, whose tile is gone, goes.
        disconnectAudio(id);
        try {
            const ctx = getAudioCtx();
            const source = ctx.createMediaElementSource(video);
            const gain = ctx.createGain();
            gain.gain.value = playerSettings.defaultVolume;
            source.connect(gain);
            gain.connect(ctx.destination);
            cellGains.set(id, { video, gain });
        } catch (e) {
            // Silently ignore �?" audio still works via video.volume fallback
        }
    }

    function setGain(id, value) {
        getAudioCtx(); // ensure context is resumed
        const entry = cellGains.get(id);
        if (entry) entry.gain.gain.value = value;
    }

    // Scene id's Web Audio let go: only if it is `video`'s, when one is given
    // (a tile going while another for the same scene may have it).
    function disconnectAudio(id, video) {
        const entry = cellGains.get(id);
        if (!entry || (video && entry.video !== video)) return;
        try { entry.gain.disconnect(); } catch {}
        cellGains.delete(id);
    }

    // �"?�"? Queue �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    // A queue edited by hand can hold a null: it is skipped.
    const withoutNulls = q => Array.isArray(q) ? q.filter(it => it != null) : q;

    function getQueue() {
        try { return withoutNulls(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')); }
        catch { return []; }
    }

    function saveQueue(q) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(q));
    }

    // ── Shared queue source of truth: Stash plugin config ────────────
    // The queue is shared with the Stash scene-list plugin, binge web,
    // binge-iOS, and multiview-ios. Config is authoritative; localStorage
    // is a local cache. The player seeds the cache from config on load,
    // polls it, and writes its own changes (remove tile / Add) back
    // to config via read-modify-write so it never clobbers a concurrent
    // change from another client.
    async function fetchConfigQueue() {
        const r = await fetch('/graphql', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: '{ configuration { plugins } }' })
        });
        const j = await r.json();
        const plugins = j?.data?.configuration?.plugins;
        // A failed read must not look like an empty queue: callers write
        // their change on top of it (wiping the queue) or render it (an
        // empty wall). Throw so they keep the cache and skip the write.
        if (!r.ok || j?.errors?.length || !plugins) throw new Error('multiView: config read failed');
        const raw = plugins.multiView?.queue;
        try { const a = JSON.parse(raw || '[]'); return Array.isArray(a) ? withoutNulls(a) : []; }
        catch { return []; }
    }

    // Throws when Stash refused the write, so no caller takes it as done.
    async function writeConfigQueue(q) {
        const r = await fetch('/graphql', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                query: 'mutation($input: Map!) { configurePlugin(plugin_id: "multiView", input: $input) }',
                variables: { input: { queue: JSON.stringify(q) } }
            })
        });
        const j = await r.json().catch(() => null);
        if (!r.ok || !j || j.errors?.length) throw new Error('multiView: config write failed');
    }

    // Number of in-flight config writes — the poll skips while > 0 so it
    // can't seed the cache from a not-yet-committed config and revert our
    // own just-made change. `configWritesBegun` counts every one ever
    // started, so a poll whose read was already out when one began drops
    // what it read: that can be the queue from before the change.
    let pendingConfigWrites = 0;
    let configWritesBegun = 0;

    // Read-modify-write the live config queue (one pass: read fresh, apply
    // mutator, write — so a concurrent add elsewhere is preserved). Also
    // mirrors the result into the local cache.
    // Returns 'written', 'skipped' (the mutator returned null) or 'failed'.
    async function mutateConfigQueue(mutator) {
        pendingConfigWrites++;
        configWritesBegun++;
        try {
            let items;
            try { items = await fetchConfigQueue(); }
            catch { return 'failed'; }
            const next = mutator(items.slice());
            if (next === null) { saveQueue(items); return 'skipped'; }
            try { await writeConfigQueue(next); } catch { return 'failed'; }
            saveQueue(next);
            return 'written';
        } finally { pendingConfigWrites--; }
    }

    // Seed/refresh the local cache from config. Returns true if the cache
    // changed (so the caller can re-resolve + re-render the wall).
    async function seedCacheFromConfig() {
        const begun = configWritesBegun;
        try {
            const q = await fetchConfigQueue();
            if (configWritesBegun !== begun || pendingConfigWrites > 0) return false;
            const next = JSON.stringify(q);
            if (next !== localStorage.getItem(STORAGE_KEY)) {
                localStorage.setItem(STORAGE_KEY, next);
                return true;
            }
        } catch { /* offline — keep cache */ }
        return false;
    }

    // Re-resolve the wall from the current cache (shared by the storage
    // event + the config poll). Preserves currently-playing filter slots.
    function resyncFromCache() {
        resolveQueuePreserving(getQueue()).then(resolved => {
            queue = resolved;
            loadSceneMeta(queue).then(render);
        });
    }

    // Mirrors Stash's translateJSON (ui/v2.5/src/models/list-filter/filter.ts):
    // c-params are JSON with `{` ↔ `(` substitution outside strings, and a
    // proper escape flag for `\` so `\\"` doesn't confuse the parser.
    function parseCParam(raw) {
        let result = '';
        let inString = false;
        let escape = false;
        for (let i = 0; i < raw.length; i++) {
            const ch = raw[i];
            if (escape) { escape = false; result += ch; continue; }
            if (inString && ch === '\\') { escape = true; result += ch; continue; }
            if (ch === '"') { inString = !inString; result += ch; continue; }
            if (!inString && ch === '(') { result += '{'; continue; }
            if (!inString && ch === ')') { result += '}'; continue; }
            result += ch;
        }
        return JSON.parse(result);
    }

    // Stash UI stores some enum criteria as their display string in URL/state
    // but sends the GraphQL enum to the API. We mirror those mappings here.
    const RESOLUTION_TO_ENUM = {
        '144p': 'VERY_LOW', '240p': 'LOW', '360p': 'R360P', '480p': 'STANDARD',
        '540p': 'WEB_HD', '720p': 'STANDARD_HD', '1080p': 'FULL_HD', '1440p': 'QUAD_HD',
        '4k': 'FOUR_K', '5k': 'FIVE_K', '6k': 'SIX_K', '7k': 'SEVEN_K',
        '8k': 'EIGHT_K', 'Huge': 'HUGE'
    };
    const ORIENTATION_TO_ENUM = {
        Landscape: 'LANDSCAPE', Portrait: 'PORTRAIT', Square: 'SQUARE'
    };

    function mapResolution(v) {
        if (v == null) return undefined;
        if (RESOLUTION_TO_ENUM[v]) return RESOLUTION_TO_ENUM[v];
        // Case-insensitive fallback (matches Stash's stringToResolution behavior)
        const lower = String(v).toLowerCase();
        for (const k of Object.keys(RESOLUTION_TO_ENUM)) {
            if (k.toLowerCase() === lower) return RESOLUTION_TO_ENUM[k];
        }
        return undefined;
    }

    function mapOrientation(v) {
        if (v == null) return undefined;
        if (ORIENTATION_TO_ENUM[v]) return ORIENTATION_TO_ENUM[v];
        const upper = String(v).toUpperCase();
        if (upper === 'LANDSCAPE' || upper === 'PORTRAIT' || upper === 'SQUARE') return upper;
        return undefined;
    }

    function applySceneFilterCriterion(sf, type, modifier, value) {
        const isNullMod = modifier === 'IS_NULL' || modifier === 'NOT_NULL';

        // Plain multi (items/excluded) — MultiCriterionInput
        if (['performers', 'movies', 'galleries'].includes(type)) {
            sf[type] = {
                value:    (value?.items    || []).map(i => i.id),
                excludes: (value?.excluded || []).map(i => i.id),
                modifier
            };
            return;
        }
        // Hierarchical multi (depth) — HierarchicalMultiCriterionInput
        if (['tags', 'studios', 'groups', 'performer_tags'].includes(type)) {
            sf[type] = {
                value:    (value?.items    || []).map(i => i.id),
                excludes: (value?.excluded || []).map(i => i.id),
                modifier,
                depth:    value?.depth ?? 0
            };
            return;
        }
        // String criteria — StringCriterionInput (value: String!)
        if (['path', 'title', 'code', 'details', 'director', 'url', 'captions',
             'video_codec', 'audio_codec', 'oshash', 'checksum', 'phash'].includes(type)) {
            sf[type] = { value: isNullMod ? '' : (value ?? ''), modifier };
            return;
        }
        // Numeric — IntCriterionInput (value: Int!)
        if (['id', 'rating100', 'o_counter', 'play_count', 'play_duration', 'duration',
             'framerate', 'bitrate', 'interactive_speed', 'resume_time', 'file_count',
             'performer_age', 'performer_count', 'tag_count', 'stash_id_count'].includes(type)) {
            sf[type] = isNullMod
                ? { value: 0, modifier }
                : { value: value?.value ?? 0, value2: value?.value2, modifier };
            return;
        }
        // Date/Timestamp — value: String!
        if (['date', 'created_at', 'updated_at', 'last_played_at'].includes(type)) {
            sf[type] = isNullMod
                ? { value: '', modifier }
                : { value: value?.value ?? '', value2: value?.value2, modifier };
            return;
        }
        // Plain booleans — no modifier wrapper in SceneFilterType
        if (['organized', 'performer_favorite', 'interactive'].includes(type)) {
            sf[type] = value === 'true' || value === true;
            return;
        }
        // Stash treats these as plain strings (not criterion objects) in
        // SceneFilterType — the modifier is discarded.
        if (type === 'has_markers' || type === 'is_missing') {
            sf[type] = String(value ?? '');
            return;
        }
        // Resolution: friendly "1080p" → enum FULL_HD
        if (type === 'resolution') {
            const enumVal = mapResolution(value);
            if (enumVal) sf.resolution = { value: enumVal, modifier };
            return;
        }
        // Orientation: ["Landscape","Square"] → ["LANDSCAPE","SQUARE"];
        // OrientationCriterionInput only carries `value`, no modifier.
        if (type === 'orientation') {
            const arr = Array.isArray(value) ? value : (value != null ? [value] : []);
            const mapped = arr.map(mapOrientation).filter(Boolean);
            if (mapped.length) sf.orientation = { value: mapped };
            return;
        }
        // PhashDistanceCriterionInput { value: String!, modifier, distance? }
        if (type === 'phash_distance') {
            sf.phash_distance = isNullMod
                ? { value: '', modifier }
                : { value: value?.value ?? '', modifier, distance: value?.distance };
            return;
        }
        // DuplicationCriterionInput — flat object, no modifier
        if (type === 'duplicated' && value && typeof value === 'object') {
            sf.duplicated = {
                duplicated: value.duplicated,
                distance:   value.distance,
                phash:      value.phash,
                url:        value.url,
                stash_id:   value.stash_id,
                title:      value.title
            };
            return;
        }
        // StashIDCriterionInput — value uses camelCase stashID in c-param;
        // GraphQL expects stash_id. For IS_NULL/NOT_NULL with no endpoint,
        // Stash omits the value entirely.
        if (type === 'stash_id_endpoint') {
            sf.stash_id_endpoint = (isNullMod && !value?.endpoint)
                ? { modifier }
                : { endpoint: value?.endpoint || undefined,
                    stash_id: value?.stashID || value?.stash_id || undefined,
                    modifier };
            return;
        }
        if (type === 'stash_ids_endpoint') {
            sf.stash_ids_endpoint = (isNullMod && !value?.endpoint)
                ? { modifier }
                : { endpoint: value?.endpoint || undefined,
                    stash_ids: value?.stashIDs || value?.stash_ids || undefined,
                    modifier };
            return;
        }
        // FolderCriterion has type "folder" in the c-param but writes into
        // files_filter.parent_folder on SceneFilterType (see Stash's
        // criteria/folder.ts:applyToCriterionInput). Value shape is the
        // hierarchical {items, excluded, depth}.
        if (type === 'folder') {
            sf.files_filter = sf.files_filter || {};
            sf.files_filter.parent_folder = {
                value:    (value?.items    || []).map(i => i.id),
                excludes: (value?.excluded || []).map(i => i.id),
                modifier,
                depth:    value?.depth ?? 0
            };
            return;
        }
        // CustomFieldsCriterion has its own toQueryParams: value is an
        // array of CustomFieldCriterionInput {field, modifier, value} and
        // there's no top-level modifier. Pass through verbatim.
        if (type === 'custom_fields') {
            sf.custom_fields = Array.isArray(value) ? value : [];
            return;
        }
        // Unknown criterion — silently ignored. AND/OR/NOT are not produced
        // by Stash's filter UI so they should never appear here.
    }

    function buildSceneFilter(f) {
        const sf = {};
        // Mirror Stash's entity-scope filter hooks (src/core/{performers,
        // tags,studios,groups}.ts). depth: -1 matches the default
        // `showAllDetails`/`showChildContent` toggle being on, which
        // includes scenes from descendants. INCLUDES_ALL for performers
        // and tags, INCLUDES for studios and groups — same as upstream.
        // A list slot carries the depth its page used (see multiView.js).
        const depth = Number.isInteger(f.depth) ? f.depth : -1;
        if (f.performerId) sf.performers = { value: [f.performerId], excludes: [], modifier: 'INCLUDES_ALL' };
        if (f.tagId)       sf.tags       = { value: [f.tagId],       excludes: [], modifier: 'INCLUDES_ALL', depth };
        if (f.studioId)    sf.studios    = { value: [f.studioId],    excludes: [], modifier: 'INCLUDES',     depth };
        if (f.groupId)     sf.groups     = { value: [f.groupId],     excludes: [], modifier: 'INCLUDES',     depth };
        for (const raw of (f.c || [])) {
            try {
                const { type, modifier, value } = parseCParam(raw);
                applySceneFilterCriterion(sf, type, modifier, value);
            } catch {}
        }
        return Object.keys(sf).length ? sf : undefined;
    }

    // Scenes with no file have nothing to stream, so filter and Add
    // slots only pick scenes that have one.
    const HAS_FILE = { value: 0, modifier: 'GREATER_THAN' };

    // A filter that sets file_count itself asked for exactly that, so it
    // keeps its own rule (and its no-file cells stay put, see render()).
    function filterSetsFileCount(f) {
        return !!buildSceneFilter(f || {})?.file_count;
    }

    // Up to `count` different random scenes for a filter slot, none of them
    // in `exclude` (the scenes already on the wall). Slots that share a
    // filter are resolved together through this, so they get different
    // scenes: picked one by one, a filter with a few dozen matches handed
    // two slots the same scene, and the grid shows one cell per scene, so
    // the wall came up short.
    // `strict`: throw when Stash doesn't answer, rather than find nothing.
    // `info.matched`: how many scenes matched before `exclude`, so a caller
    // that got nothing can say whether nothing matches or all are taken.
    async function resolveFilterScenes(item, count, exclude = new Set(), { strict = false, info = null } = {}) {
        if (count <= 0) return [];
        if (item.filter?.likeId) return resolveSimilarScenes(String(item.filter.likeId), count, exclude, strict, info);
        if (isListFilter(item.filter)) return resolveListScenes(item.filter, count, exclude, strict, info);
        try {
            const f = item.filter || {};
            const findFilter = { per_page: Math.min(100, count + exclude.size + 2), sort: 'random' };
            if (f.q) findFilter.q = f.q;
            const sceneFilter = buildSceneFilter(f) || {};
            if (!sceneFilter.file_count) sceneFilter.file_count = HAS_FILE;
            const res = await fetch('/graphql', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: `query($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { scenes { id } } }`,
                    variables: { filter: findFilter, scene_filter: sceneFilter }
                })
            });
            const data = await res.json();
            const found = data?.data?.findScenes;
            if (!res.ok || !found) throw new Error('findScenes');
            const ids = found.scenes.map(s => String(s.id));
            if (info) info.matched = ids.length;
            return [...new Set(ids)].filter(id => !exclude.has(id)).slice(0, count);
        } catch (e) { if (strict) throw e; return []; }
    }

    // ── Similar scenes ──────────────────────────────────────────────────
    // A slot `{ likeId }` follows scenes like that one. The candidates are
    // scenes that share a performer, one of its rarer tags or its studio,
    // each scored on what it shares: 4 a performer (two at most), up to 6
    // for tags, and 1.5 the studio. A tag counts by how rare it is in the
    // library, so a scene sharing two unusual tags beats one sharing five
    // common ones. A pick is drawn from the best dozen left, weighted by
    // score; a scene shown for that seed in this visit waits until the
    // others have had their turn. A copy of the seed itself (the same
    // title, or the same length to 2 s with a performer in common: the
    // same video from another source) is left out.
    const SIMILAR_LIFE_MS = 5 * 60000;
    const similarPools = new Map();   // seed id -> { at, p: Promise<[{ id, score }]> }
    const similarShown = new Map();   // seed id -> Set of scene ids shown for it

    function similarPool(seed) {
        const hit = similarPools.get(seed);
        if (hit && Date.now() - hit.at < SIMILAR_LIFE_MS) return hit.p;
        const ask = async (query, variables) => {
            const r = await fetch('/graphql', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query, variables })
            });
            const d = await r.json();
            if (!r.ok || !d?.data) throw new Error('similar');
            return d.data;
        };
        const p = (async () => {
            const first = await ask(`query($id: ID!) { s: findScene(id: $id) { title files { duration } performers { id } studio { id } tags { id scene_count } } all: findScenes(filter: { per_page: 0 }) { count } }`, { id: seed });
            const s = first.s;
            if (!s) return [];
            const total = Math.max(1, first.all?.count || 1);
            const weight = new Map(s.tags.map(t => [String(t.id), Math.log((total + 1) / ((t.scene_count || 1) + 1))]));
            const tagSum = [...weight.values()].reduce((a, b) => a + b, 0);
            const performers = new Set(s.performers.map(x => String(x.id)));
            const studio = s.studio ? String(s.studio.id) : null;
            const title = (s.title || '').trim().toLowerCase();
            const length = s.files?.[0]?.duration || 0;
            // The rarest few tags find the candidates; every shared tag scores.
            const rare = s.tags.filter(t => (t.scene_count || 0) > 1)
                .sort((a, b) => a.scene_count - b.scene_count).slice(0, 8).map(t => String(t.id));
            const decl = [], parts = [], vars = {};
            const by = (name, per, sf) => {
                decl.push(`$${name}: SceneFilterType`);
                parts.push(`${name}: findScenes(filter: { per_page: ${per}, sort: "random" }, scene_filter: $${name}) { scenes { id title files { duration } performers { id } studio { id } tags { id } } }`);
                vars[name] = { ...sf, file_count: HAS_FILE };
            };
            if (performers.size) by('p', 80, { performers: { value: [...performers], excludes: [], modifier: 'INCLUDES' } });
            if (rare.length) by('t', 150, { tags: { value: rare, excludes: [], modifier: 'INCLUDES', depth: 0 } });
            if (studio) by('st', 40, { studios: { value: [studio], excludes: [], modifier: 'INCLUDES', depth: 0 } });
            if (!parts.length) return [];
            const data = await ask(`query(${decl.join(', ')}) { ${parts.join(' ')} }`, vars);
            const scored = new Map();
            for (const k of ['p', 't', 'st']) for (const c of data[k]?.scenes || []) {
                const id = String(c.id);
                if (id === seed || scored.has(id)) continue;
                const shared = c.performers.filter(x => performers.has(String(x.id))).length;
                const same = (title && (c.title || '').trim().toLowerCase() === title)
                    || (shared && length && Math.abs((c.files?.[0]?.duration || 0) - length) < 2);
                if (same) continue;
                const tags = tagSum > 0 ? c.tags.reduce((a, t) => a + (weight.get(String(t.id)) || 0), 0) / tagSum : 0;
                const score = 4 * Math.min(shared, 2) + 6 * tags + (studio && String(c.studio?.id) === studio ? 1.5 : 0);
                if (score > 0) scored.set(id, score);
            }
            return [...scored].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
        })();
        p.catch(() => similarPools.delete(seed));
        similarPools.set(seed, { at: Date.now(), p });
        return p;
    }

    async function resolveSimilarScenes(seed, count, exclude = new Set(), strict = false, info = null) {
        try {
            const pool = await similarPool(seed);
            if (info) info.matched = pool.length;
            let shown = similarShown.get(seed);
            if (!shown) similarShown.set(seed, shown = new Set());
            let free = pool.filter(c => !exclude.has(c.id) && !shown.has(c.id));
            if (!free.length && shown.size) { shown.clear(); free = pool.filter(c => !exclude.has(c.id)); }
            const out = [];
            while (out.length < count && free.length) {
                const best = free.slice(0, 12);
                let r = Math.random() * best.reduce((a, c) => a + c.score, 0);
                let k = 0;
                while (k < best.length - 1 && (r -= best[k].score) > 0) k++;
                out.push(free[k].id);
                shown.add(free[k].id);
                free.splice(k, 1);
            }
            return out;
        } catch (e) { if (strict) throw e; return []; }
    }

    // ── List slots ──────────────────────────────────────────────────────
    // The Multiview button on a scenes list in Stash queues slots that also
    // carry the list's sort (`sort`, `dir`) and where the page on screen
    // starts in it (`from`). They take the list's scenes in order, starting
    // there, and each one moving on takes the next not on the wall, round to
    // the top at the end. Where each list has got to is kept in this
    // browser (localStorage), so the wall opened again goes on from there;
    // sent again from Stash, a list starts from its page (multiView.js
    // drops its place). Never in the config: moving on costs no write.
    const LIST_PAGE = 50;
    const LIST_PAGE_LIFE_MS = 5 * 60000;
    const CURSOR_KEY = 'stash-multiview-cursor';
    const CURSOR_MAX = 60;
    // list key -> index of the next scene. Read through each time, so a
    // place Stash's page dropped is gone here too.
    const listCursor = {
        read() {
            try { const o = JSON.parse(localStorage.getItem(CURSOR_KEY) || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; }
            catch { return {}; }
        },
        write(o) {
            const keys = Object.keys(o);
            for (const k of keys.slice(0, Math.max(0, keys.length - CURSOR_MAX))) delete o[k];
            try { localStorage.setItem(CURSOR_KEY, JSON.stringify(o)); } catch {}
        },
        has(k) { return Number.isInteger(this.read()[k]); },
        get(k) { const v = this.read()[k]; return Number.isInteger(v) ? v : undefined; },
        set(k, v) { const o = this.read(); delete o[k]; o[k] = v; this.write(o); },
        delete(k) { const o = this.read(); delete o[k]; this.write(o); },
    };
    // Where each scene a list tile took sits in its list, for the label
    // ("21 of 140"): list key + '|' + scene id -> { n, total }.
    const listPlaces = new Map();
    const listPages = new Map();    // list key + page -> { at, p: Promise<{ ids, count }> }
    const isListFilter = f => !!(f && typeof f.sort === 'string' && f.sort);

    function fetchListPage(f, page) {
        const key = JSON.stringify(f) + '#' + page;
        const hit = listPages.get(key);
        if (hit && Date.now() - hit.at < LIST_PAGE_LIFE_MS) return hit.p;
        const findFilter = { page: page + 1, per_page: LIST_PAGE, sort: f.sort, direction: f.dir === 'DESC' ? 'DESC' : 'ASC' };
        if (f.q) findFilter.q = f.q;
        const sceneFilter = buildSceneFilter(f) || {};
        if (!sceneFilter.file_count) sceneFilter.file_count = HAS_FILE;
        const p = fetch('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                query: `query($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id } } }`,
                variables: { filter: findFilter, scene_filter: sceneFilter }
            })
        }).then(r => r.json()).then(d => {
            const found = d?.data?.findScenes;
            if (!found) throw new Error('list page');
            return { ids: found.scenes.map(s => String(s.id)), count: found.count || 0 };
        });
        p.catch(() => listPages.delete(key));
        listPages.set(key, { at: Date.now(), p });
        return p;
    }

    // Where a list slot has got to before a pick (`at`), so a pick that
    // isn't used can give its place back; null for other slots. The caller
    // notes where the pick left it (`left`).
    function listMark(item) {
        if (!isListFilter(item?.filter)) return null;
        const key = JSON.stringify(item.filter);
        return { key, at: listCursor.get(key), left: undefined };
    }

    // Back to the mark, unless another pick has moved the list on since.
    function listRewind(mark) {
        if (!mark || listCursor.get(mark.key) !== mark.left) return;
        if (mark.at === undefined) listCursor.delete(mark.key);
        else listCursor.set(mark.key, mark.at);
    }

    async function resolveListScenes(f, count, exclude, strict = false, info = null) {
        const key = JSON.stringify(f);
        let at = listCursor.has(key) ? listCursor.get(key) : Math.max(0, f.from | 0);
        const out = [];
        let seen = 0, total = 0, failed = null;
        try {
            for (let round = 0; round < 20 && out.length < count; round++) {
                const page = Math.floor(at / LIST_PAGE);
                const { ids, count: n } = await fetchListPage(f, page);
                total = n;
                if (!n) break;
                const first = at - page * LIST_PAGE;
                // Past the end (or the list got shorter): round to the top.
                if (at >= n || first >= ids.length) { if (at === 0) break; at = 0; continue; }
                for (let i = first; i < ids.length && out.length < count && seen < n; i++) {
                    const pos = at;
                    at++; seen++;
                    if (exclude.has(ids[i]) || out.includes(ids[i])) continue;
                    out.push(ids[i]);
                    listPlaces.set(key + '|' + ids[i], { n: pos + 1, total: n });
                }
                if (seen >= n) break;   // been all the way round
            }
        } catch (e) { failed = e; /* Stash didn't answer: what we have */ }
        listCursor.set(key, total ? at % total : at);
        if (info) info.matched = total;
        if (strict && failed && !out.length) throw failed;
        return out;
    }

    // Resolve each filter slot in `slots` (indexes into rawQueue whose entry
    // in `out` is still empty), slots sharing a filter together, avoiding
    // every scene already placed in `out`. Fills `out` and `backing`.
    async function fillFilterSlots(rawQueue, slots, out, backing) {
        const groups = new Map();
        for (const i of slots) {
            const key = JSON.stringify(rawQueue[i].filter || {});
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(i);
        }
        const taken = new Set(out.filter(Boolean).map(sceneOf));
        await Promise.all([...groups.values()].map(async idxs => {
            const item = rawQueue[idxs[0]];
            const info = {};
            let ids = [], failed = false;
            try { ids = await resolveFilterScenes(item, idxs.length, taken, { strict: true, info }); }
            catch { failed = true; }
            idxs.forEach((i, n) => {
                const id = ids[n] || newNoneKey(failed ? 'failed' : info.matched ? 'taken' : 'none');
                out[i] = id;
                backing.set(id, rawQueue[i]);
            });
        }));
    }

    async function resolveQueue(rawQueue) {
        filterBackedCells.clear();
        const seen = new Map();
        const out = rawQueue.map(item => {
            if (typeof item !== 'string') return fixedKeyOf(item);
            const n = (seen.get(item) || 0) + 1;
            seen.set(item, n);
            return copyKey(item, n);
        });
        const slots = rawQueue.map((item, i) => fixedKeyOf(item) !== null ? -1 : i).filter(i => i >= 0);
        await fillFilterSlots(rawQueue, slots, out, filterBackedCells);
        return out.filter(Boolean);
    }

    // Like resolveQueue but reuses currently-playing IDs for existing filter slots
    // so adding a scene from Stash doesn't interrupt videos already playing.
    async function resolveQueuePreserving(rawQueue) {
        // The pools go in wall order, so the n-th slot with a filter keeps
        // the n-th tile showing it, and render(), which never moves a tile,
        // agrees with `queue`. filterBackedCells' own order drifts: a tile
        // that moves on goes to its end, and a swap leaves it alone.
        const available = new Map();
        for (const id of new Set(queue)) {
            const item = filterBackedCells.get(id);
            if (!item) continue;
            const key = slotKey(item);
            if (!available.has(key)) available.set(key, []);
            available.get(key).push(id);
        }
        const newFilterBackedCells = new Map();
        const out = rawQueue.map(fixedKeyOf);
        // A scene on more than one tile: its tiles keep their keys in wall
        // order, as moving tiles do, and a new one gets a key no tile has
        // (so it is never taken for another's tile).
        const kept = new Map();
        for (const id of queue) {
            if (typeof id !== 'string' || isImageKey(id) || isNoneKey(id) || filterBackedCells.has(id)) continue;
            const s = sceneOf(id);
            if (!kept.has(s)) kept.set(s, []);
            kept.get(s).push(id);
        }
        const used = new Set(queue);
        // Kept elsewhere (another tab or device): a tile following a source
        // and showing the scene turns in place, and no slot takes it after.
        const turned = new Set();
        rawQueue.forEach((item, i) => {
            if (typeof item !== 'string') return;
            const pool = kept.get(item);
            if (pool?.length) { out[i] = pool.shift(); return; }
            const moving = queue.find(k => filterBackedCells.has(k) && !turned.has(k) && sceneOf(k) === item);
            if (moving) { out[i] = moving; turned.add(moving); return; }
            let n = 1;
            while (used.has(copyKey(item, n))) n++;
            out[i] = copyKey(item, n);
            used.add(out[i]);
        });
        for (const pool of available.values()) {
            for (let j = pool.length - 1; j >= 0; j--) if (turned.has(pool[j])) pool.splice(j, 1);
        }
        const slots = [];
        rawQueue.forEach((item, i) => {
            if (fixedKeyOf(item) !== null) return;
            const pool = available.get(slotKey(item));
            if (pool && pool.length > 0) {
                const id = pool.shift();
                newFilterBackedCells.set(id, item);
                out[i] = id;
            } else {
                slots.push(i);
            }
        });
        await fillFilterSlots(rawQueue, slots, out, newFilterBackedCells);
        filterBackedCells.clear();
        for (const [k, v] of newFilterBackedCells) filterBackedCells.set(k, v);
        return out.filter(Boolean);
    }

    // Which of its scene's tiles that stay this one is, in wall order, from 0.
    function copyRankOf(id) {
        const s = sceneOf(id);
        let n = 0;
        for (const k of queue) {
            if (k === id) return n;
            if (typeof k === 'string' && !filterBackedCells.has(k) && sceneOf(k) === s) n++;
        }
        return 0;
    }

    // Same slot? Compared by slotKey, as resolveQueuePreserving does.
    function sameFilter(a, b) {
        return !!a && !!b && slotKey(a) === slotKey(b);
    }

    // What makes two slots the same: the filter. `roll`, which 3.16 wrote on
    // Roulette's slots, is still read but means nothing: those tiles label
    // as any other with the same filter.
    function slotKey(item) {
        return JSON.stringify(item.filter || {});
    }

    // Where a cell's slot sits in a raw queue (the local cache or config).
    // A scene id matches by value. A filter-backed cell matches the n-th
    // slot with its filter, n being its rank among the cells sharing that
    // filter: identical slots are interchangeable, but their order is the
    // grid's order. The cell's own index in `queue` is no use here: filter
    // slots that resolved to nothing are dropped from `queue`, and Add
    // adds cells before the cache catches up, so the two drift apart.
    // A scene on more than one tile is matched the same way: the n-th
    // stored copy for its n-th tile that stays (copyRankOf).
    function slotIndexFor(items, id, filterItem, rank) {
        if (!filterItem) {
            const scene = sceneOf(id);
            let seen = 0, last = -1;
            for (let i = 0; i < items.length; i++) {
                if (fixedKeyOf(items[i]) !== scene) continue;
                if (seen === rank) return i;
                seen++; last = i;
            }
            return last;
        }
        let seen = 0, last = -1;
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            if (typeof it !== 'object' || it === null || isImageItem(it) || !sameFilter(it, filterItem)) continue;
            if (seen === rank) return i;
            seen++; last = i;
        }
        return last;   // fewer such slots than expected (queue changed): drop the last
    }

    // ── What a moving tile follows ──────────────────────────────────────
    // A moving tile's label leads with its source: "Anna", "Tag: Outdoor",
    // "List: Outdoor, newest first", "Random", "Search: beach". The scene
    // title comes second. Names of performers, tags, studios and groups come
    // from one query per render for every id not yet known, and are kept
    // (localStorage) for next time. Criteria from a page's filter carry
    // their own labels, so they need no lookup.
    const NAMES_KEY = 'mv.entityNames';
    const NAMES_MAX = 400;
    const NAME_QUERY = { performer: 'findPerformer', tag: 'findTag', studio: 'findStudio', group: 'findGroup', like: 'findScene' };
    const NAME_FIELDS = { like: 'name: title files { basename }' };
    const entityNames = (() => {
        try { return new Map(Object.entries(JSON.parse(localStorage.getItem(NAMES_KEY) || '{}'))); }
        catch { return new Map(); }
    })();
    const namesAsked = new Set();   // asked for (or being fetched) this visit
    const namesWanted = new Set();
    const namesWait = new Map();    // key -> how long until it is asked again
    let namesTimer = null;

    function rememberName(kind, id, name) {
        const k = kind + ':' + id;
        if (!name || entityNames.get(k) === name) return;
        entityNames.delete(k);
        entityNames.set(k, name);
        while (entityNames.size > NAMES_MAX) entityNames.delete(entityNames.keys().next().value);
        try { localStorage.setItem(NAMES_KEY, JSON.stringify(Object.fromEntries(entityNames))); } catch {}
    }

    // The name if known. If not, it is fetched with the others this render
    // wants, and the labels redrawn when it comes.
    function entityName(kind, id) {
        id = String(id);
        const k = kind + ':' + id;
        const hit = entityNames.get(k);
        if (hit) return hit;
        if (NAME_QUERY[kind] && /^\d+$/.test(id) && !namesAsked.has(k)) {
            namesAsked.add(k);
            namesWanted.add(k);
            if (!namesTimer) namesTimer = setTimeout(fetchNames, 0);
        }
        return null;
    }

    // One query per kind, so a kind this Stash can't look up (or an error
    // in one) doesn't cost the others their names.
    async function fetchNames() {
        namesTimer = null;
        const keys = [...namesWanted];
        namesWanted.clear();
        if (!keys.length) return;
        const byKind = new Map();
        for (const k of keys) {
            const kind = k.split(':')[0];
            if (!byKind.has(kind)) byKind.set(kind, []);
            byKind.get(kind).push(k);
        }
        const learned = await Promise.all([...byKind].map(async ([kind, some]) => {
            const fields = some.map((k, i) => `n${i}: ${NAME_QUERY[kind]}(id: "${k.split(':')[1]}") { ${NAME_FIELDS[kind] || 'name'} }`);
            let data = null;
            try {
                const r = await fetch('/graphql', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ query: `{ ${fields.join(' ')} }` })
                });
                data = (await r.json())?.data || null;
            } catch {}
            let got = 0;
            some.forEach((k, i) => {
                const name = data?.['n' + i]?.name || data?.['n' + i]?.files?.[0]?.basename;
                if (name) { rememberName(kind, k.split(':')[1], name); namesWait.delete(k); got++; return; }
                // Not there (an error, no answer, an id that's gone): asked
                // again on a later render, after a wait that doubles each time.
                const wait = Math.min((namesWait.get(k) || 15000) * 2, 600000);
                namesWait.set(k, wait);
                setTimeout(() => namesAsked.delete(k), wait);
            });
            return got;
        }));
        if (learned.some(Boolean)) refreshSourceLabels();
    }

    function refreshSourceLabels() {
        for (const cell of document.querySelectorAll('#mv-grid > .mv-cell')) {
            const label = cell.querySelector('.mv-filter-label');
            const item = filterBackedCells.get(cell.dataset.sceneId);
            if (label && item) label.textContent = sourceLabel(item, cell.dataset.sceneId);
        }
    }

    // Criteria with no name of their own, in a word or two.
    const CRITERION_WORDS = {
        rating100: 'Rating', o_counter: 'O count', play_count: 'Play count', play_duration: 'Watch time',
        duration: 'Duration', resolution: 'Resolution', orientation: 'Orientation', organized: 'Organized',
        date: 'Date', created_at: 'Added', interactive: 'Interactive', file_count: 'File count',
        performer_count: 'Performer count', tag_count: 'Tag count', last_played_at: 'Last played',
        path: 'Path', title: 'Title', framerate: 'Frame rate', bitrate: 'Bitrate', video_codec: 'Codec',
    };

    // A criterion in words, with its value where that is short to say:
    // "Rating over 4 stars", "Duration under 10 min", "Organized". `plain`
    // when only the criterion's name could be said.
    function criterionWords(c) {
        const word = CRITERION_WORDS[c.type] || String(c.type || 'Filter').replace(/_/g, ' ');
        const m = c.modifier, raw = c.value;
        const said = text => ({ text, plain: false });
        if (m === 'IS_NULL') return said(c.type === 'rating100' ? 'Unrated' : `No ${word.toLowerCase()}`);
        if (m === 'NOT_NULL') return said(c.type === 'rating100' ? 'Rated' : `Has ${word.toLowerCase()}`);
        if (raw === true || raw === false || raw === 'true' || raw === 'false') {
            return said(String(raw) === 'true' === (m !== 'NOT_EQUALS') ? word : `Not ${word.toLowerCase()}`);
        }
        if (c.type === 'resolution' && typeof raw === 'string') {
            const rel = { GREATER_THAN: 'Over ', LESS_THAN: 'Under ', EQUALS: '', NOT_EQUALS: 'Not ' }[m];
            return rel == null ? { text: word, plain: true } : said(rel + raw);
        }
        const a = raw?.value, b = raw?.value2;
        if (typeof a !== 'number') return { text: word, plain: true };
        if (c.type === 'play_count' && a === 0 && m === 'EQUALS') return said('Unplayed');
        const fmt = c.type === 'rating100' ? n => { const s = Math.round(n / 2) / 10; return `${s} star${s === 1 ? '' : 's'}`; }
            : c.type === 'duration' ? n => `${Math.round(n / 60)} min`
            : n => n.toLocaleString();
        const rel = { GREATER_THAN: 'over ', LESS_THAN: 'under ', EQUALS: '', NOT_EQUALS: 'not ' }[m];
        if (rel != null) return said(`${word} ${rel}${fmt(a)}`);
        if ((m === 'BETWEEN' || m === 'NOT_BETWEEN') && typeof b === 'number') return said(`${word} ${m === 'NOT_BETWEEN' ? 'not ' : ''}${fmt(a)} to ${fmt(b)}`);
        return { text: word, plain: true };
    }

    // The parts of a filter, each { kind, name }; a criterion said only by
    // its name is `plain`.
    function filterParts(f) {
        const parts = [];
        const add = (kind, name, plain) => { if (name) parts.push({ kind, name, plain: !!plain }); };
        if (f.likeId) add('like', entityName('like', f.likeId) || 'a scene');
        if (f.performerId) add('performer', entityName('performer', f.performerId) || 'Performer');
        if (f.tagId) add('tag', entityName('tag', f.tagId) || '...');
        if (f.studioId) add('studio', entityName('studio', f.studioId) || '...');
        if (f.groupId) add('group', entityName('group', f.groupId) || '...');
        for (const raw of (f.c || [])) {
            if (raw === UNPLAYED_C) { add('other', 'Unplayed'); continue; }
            let c;
            try { c = parseCParam(raw); } catch { continue; }
            const kind = { performers: 'performer', tags: 'tag', studios: 'studio', groups: 'group', movies: 'group' }[c.type];
            const labels = (c.value?.items || []).map(i => i.label).filter(Boolean);
            if (kind && labels.length && c.modifier !== 'EXCLUDES') {
                add(kind, labels.length > 2 ? `${labels.slice(0, 2).join(', ')} +${labels.length - 2}` : labels.join(', '));
            } else {
                const w = criterionWords(c);
                add('other', w.text, w.plain);
            }
        }
        if (f.q) add('search', f.q);
        return parts;
    }

    // Each part says what it is ("Tag: Outdoor"), a performer's name
    // excepted: the first two, then a count of the rest.
    function filterName(f) {
        const parts = filterParts(f);
        const shown = parts.map(p => {
            return p.kind === 'like' ? `Similar to ${p.name}`
                : p.kind === 'tag' ? `Tag: ${p.name}`
                : p.kind === 'studio' ? `Studio: ${p.name}`
                : p.kind === 'group' ? `Group: ${p.name}`
                : p.kind === 'search' ? `Search: ${p.name}`
                : p.kind === 'other' && p.plain && parts.length === 1 ? `Filter: ${p.name}`
                : p.name;
        });
        return shown.slice(0, 2).join(' · ') + (shown.length > 2 ? ` +${shown.length - 2}` : '');
    }

    // [ascending, descending] in words.
    const SORT_WORDS = {
        date: ['oldest first', 'newest first'],
        created_at: ['first added', 'last added'],
        updated_at: ['least recently updated', 'last updated'],
        title: ['A to Z', 'Z to A'],
        path: ['by path', 'by path, Z to A'],
        rating: ['lowest rated first', 'top rated first'],
        play_count: ['least played', 'most played'],
        o_counter: ['fewest Os', 'most Os'],
        duration: ['shortest first', 'longest first'],
        filesize: ['smallest first', 'largest first'],
        file_mod_time: ['oldest files first', 'newest files first'],
        last_played_at: ['played longest ago', 'last played'],
        last_o_at: ['O longest ago', 'last O first'],
        play_duration: ['least watched', 'most watched'],
        resume_time: ['least watched', 'most watched'],
        performer_count: ['fewest performers', 'most performers'],
        tag_count: ['fewest tags', 'most tags'],
        bitrate: ['lowest bitrate', 'highest bitrate'],
        framerate: ['lowest frame rate', 'highest frame rate'],
        group_scene_number: ['in scene order', 'scene order, reversed'],
        scene_index: ['in scene order', 'scene order, reversed'],
        studio: ['by studio', 'by studio, Z to A'],
        code: ['by code', 'by code, Z to A'],
        interactive_speed: ['slowest first', 'fastest first'],
    };

    function sortWords(sort, dir) {
        if (/^random/.test(sort)) return 'random order';
        const w = SORT_WORDS[sort];
        const desc = dir === 'DESC';
        return w ? w[desc ? 1 : 0] : `${String(sort).replace(/_/g, ' ')}, ${desc ? 'descending' : 'ascending'}`;
    }

    // What a following tile follows, in words: the source, then the order
    // and the place when it plays a list in order ("Tag: Outdoor, newest
    // first, 21 of 140"). An empty search is "Any scene" ("All scenes" for
    // a list). Unplayed only goes last. `id`: the scene the tile shows, for
    // its place in the list.
    function sourceLabel(item, id) {
        const f = item?.filter || {};
        const unplayed = (f.c || []).includes(UNPLAYED_C);
        const rest = unplayed ? { ...f, c: f.c.filter(c => c !== UNPLAYED_C) } : f;
        const list = isListFilter(f);
        const name = (filterName(rest) || (list ? 'All scenes' : 'Any scene')) + (unplayed ? ', unplayed' : '');
        if (!list) return name;
        const order = /^random/.test(f.sort) ? 'shuffled' : sortWords(f.sort, f.dir);
        const place = id && listPlaces.get(JSON.stringify(f) + '|' + id);
        return `${name}, ${order}` + (place ? `, ${place.n.toLocaleString()} of ${place.total.toLocaleString()}` : '');
    }

    // ── Undo ────────────────────────────────────────────────────────────
    // After a tile is removed, a swap, Add, Replace, Next all or O All, a note at
    // the bottom offers Undo for a few seconds. One note at a time: a new
    // action takes its place. `undo` does the undoing and returns what to
    // say after. A change to the stored queue is undone read-modify-write,
    // and only while the queue is still the one the action wrote: changed
    // since (in another tab, the app, Stash), it is left as it is.
    const UNDO_MS = 6000;
    const UNDO_CHANGED = 'The wall has changed since, so Undo left it as it is.';
    const UNDO_FAILED = 'Stash did not answer, so nothing was undone.';
    let undoTimer = 0;

    function closeUndo() {
        clearTimeout(undoTimer);
        document.getElementById('mv-undo-note')?.remove();
    }

    function showUndo(text, undo) {
        closeUndo();
        const note = document.createElement('div');
        note.id = 'mv-undo-note';
        note.setAttribute('role', 'status');
        const msg = document.createElement('span');
        msg.className = 'mv-undo-text';
        msg.textContent = text;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mv-undo-btn';
        btn.textContent = 'Undo';
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            clearTimeout(undoTimer);
            let said;
            try { said = await undo(); } catch { said = UNDO_FAILED; }
            if (!note.isConnected) return;   // another action's note took its place
            msg.textContent = said;
            btn.remove();
            undoTimer = setTimeout(closeUndo, 3000);
        });
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'mv-undo-close';
        close.title = 'Close';
        close.setAttribute('aria-label', 'Close');
        close.textContent = '\u00d7';
        close.addEventListener('click', closeUndo);
        // The pointer on it holds it, so it can't go while you reach for Undo.
        // Once Undo has answered, leaving it lets it go, as before.
        note.addEventListener('mouseenter', () => clearTimeout(undoTimer));
        note.addEventListener('mouseleave', () => {
            if (btn.isConnected && btn.disabled) return;   // Undo on its way: it sets the timer
            clearTimeout(undoTimer);
            undoTimer = setTimeout(closeUndo, btn.isConnected ? UNDO_MS / 2 : 3000);
        });
        if (undo) note.append(msg, btn, close); else note.append(msg, close);
        document.body.appendChild(note);
        undoTimer = setTimeout(closeUndo, UNDO_MS);
    }

    // A greyed button's reason, in a small bubble by it, so a tap on a phone
    // says what a hover's tooltip would. It goes after a few seconds or at
    // the next press, and never takes the Undo note's place.
    let hintTimer = 0;
    function showHint(anchor, text) {
        document.getElementById('mv-hint')?.remove();
        clearTimeout(hintTimer);
        const hint = document.createElement('div');
        hint.id = 'mv-hint';
        hint.setAttribute('role', 'status');
        hint.textContent = text;
        document.body.appendChild(hint);
        const r = anchor.getBoundingClientRect();
        const w = hint.offsetWidth, h = hint.offsetHeight;
        hint.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
        hint.style.top = (r.bottom + 8 + h <= window.innerHeight - 8 ? r.bottom + 8 : Math.max(8, r.top - 8 - h)) + 'px';
        const gone = () => { clearTimeout(hintTimer); hint.remove(); };
        hintTimer = setTimeout(gone, 3500);
        setTimeout(() => document.addEventListener('pointerdown', gone, { once: true, capture: true }), 0);
    }

    // A button that can't act here: greyed, but still hovered and pressed,
    // so it can say why (a disabled button shows no tooltip in every browser).
    function setOff(btn, off, why, title) {
        btn.classList.toggle('mv-off', off);
        btn.setAttribute('aria-disabled', String(off));
        btn.title = off ? why : title;
    }
    const isOff = btn => btn.getAttribute('aria-disabled') === 'true';
    const STAYS_NO_NEXT = 'This tile stays on its scene. Hold \u23ed or Shift-click it for a similar scene.';
    const NEXT_TITLE = 'Next scene. Hold or Shift-click for a similar one';
    const WALL_FULL = `The wall is full at ${MAX_TILES}.`;
    const PREV_TITLE = 'Back to the start';
    const PREV_TITLE_FOLLOWS = 'Back to the start, or in the first 3 seconds, the scene before';

    // Undo's own write: `restore(items)` goes in only while the stored queue
    // is `after` (JSON), the queue the action wrote. `wrote` is the action's
    // write, which may still be on its way. Null: go on and undo the wall.
    // That includes an action that stored nothing (its slot wasn't in the
    // stored queue): there is nothing to put back there, only on the wall.
    async function undoStored(wrote, getAfter, restore) {
        const st = await wrote;
        if (st === 'skipped') return null;
        if (st !== 'written') return UNDO_FAILED;
        const after = getAfter();
        const res = await mutateConfigQueue(items => JSON.stringify(items) === after ? restore(items) : null);
        return res === 'written' ? null : res === 'failed' ? UNDO_FAILED : UNDO_CHANGED;
    }

    function removeScene(id) {
        id = String(id);
        const idx = queue.indexOf(id);
        if (idx === -1) return;
        const filterItem = filterBackedCells.get(id);
        const rank = filterItem
            ? queue.slice(0, idx).filter(q => sameFilter(filterBackedCells.get(q), filterItem)).length
            : copyRankOf(id);
        const hadSound = unmutedIds.has(id);
        const hadLoop = filterItem ? null : getLoop(id);
        // Where it was in the scene: a transcoded tile's clock counts from
        // its ?start=. A following tile keeps no place, as it never does.
        const playing = filterItem || isImageKey(id) ? null : cellFor(id)?.querySelector(':scope > video');
        const playedTo = playing ? effectivePlayhead(playing, id) : 0;
        const history = tileHistory.get(id);
        tileHistory.delete(id);
        queue.splice(idx, 1);
        const raw = getQueue();
        const r = slotIndexFor(raw, id, filterItem, rank);
        if (r >= 0) { raw.splice(r, 1); saveQueue(raw); }
        // Persist the removal to config (RMW) so other clients see it,
        // locating the slot the same way in the live config.
        let removed = null, after = null;
        const wrote = mutateConfigQueue(items => {
            const k = slotIndexFor(items, id, filterItem, rank);
            if (k < 0) return null;
            removed = { at: k, entry: items[k] };
            items.splice(k, 1);
            after = JSON.stringify(items);
            return items;
        });
        unmutedIds.delete(String(id));
        filterBackedCells.delete(String(id));
        disconnectAudio(id);
        seekBases.delete(id);
        clearResumeTime(id);
        render();
        showUndo('Tile removed.', async () => {
            const no = await undoStored(wrote, () => after, items => {
                items.splice(removed.at, 0, removed.entry);
                return items;
            });
            if (no) return no;
            // The same scene back in its place, from where it was.
            if (queue.includes(id)) { resyncFromCache(); return 'The tile is back.'; }
            queue.splice(Math.min(idx, queue.length), 0, id);
            if (filterItem) filterBackedCells.set(id, filterItem);
            // Other tiles of its scene give its loop and place back first.
            carryTileStores();
            if (hadLoop) storeLoop(id, hadLoop.a, hadLoop.b, hadLoop.half);
            if (history) tileHistory.set(id, history);
            if (hadSound) unmutedIds.add(id);
            if (!filterItem) setResumeTime(id, playedTo);
            await loadSceneMeta([id]);
            render();
            return 'The tile is back.';
        });
    }

    // ── Swap by dragging ────────────────────────────────────────────────
    // Drag a tile onto another and the two change places, on the wall and
    // in the stored queue. Pointer events, so a mouse and a finger share it.
    // With a mouse a press becomes a drag once the pointer has moved a few
    // pixels, so a click on a tile is still a click. A finger lifts the tile
    // with a long press and then carries it, so a tap or a swipe is never a
    // drag. Controls, links, the seekbar and the volume popup keep their own
    // presses.
    const SWAP_DRAG_PX = 8;
    const LONG_PRESS_MS = 450;
    const LONG_PRESS_SLOP_PX = 10;
    const SWAP_EXCLUDE = 'button, a, input, .mv-seekbar, .mv-vol-popup, .mv-loop-handle, #mv-cell-menu';
    let swapDrag = null;   // { source, x, y, active, target, pointerId, touch, timer }
    let swappedByPointer = false;

    function startSwapDrag(e) {
        if (swapDrag) endSwapDrag(false);   // its release never came
        swappedByPointer = false;
        if (!e.isPrimary || e.button !== 0 || e.target.closest(SWAP_EXCLUDE)) return;
        const source = e.target.closest('#mv-grid > .mv-cell');
        if (!source || queue.length < 2) return;
        const d = { source, x: e.clientX, y: e.clientY, active: false, target: null, pointerId: e.pointerId, touch: e.pointerType !== 'mouse', timer: 0 };
        swapDrag = d;
        if (d.touch) d.timer = setTimeout(() => { if (swapDrag === d) liftSwapSource(d); }, LONG_PRESS_MS);
    }

    function liftSwapSource(d) {
        if (!d.source.isConnected) { swapDrag = null; return; }
        d.active = true;
        setSeekZoneCell(null);
        hideTileControls();
        d.source.classList.add('mv-swap-source');
        document.body.classList.add('mv-swapping');
        window.getSelection()?.removeAllRanges();
        if (d.touch) navigator.vibrate?.(15);
    }

    function moveSwapDrag(e) {
        const d = swapDrag;
        if (!d || e.pointerId !== d.pointerId) return;
        // No button down: the release went somewhere else (a native drag,
        // a release outside the page), so the drag is over.
        if (!d.touch && (e.buttons & 1) === 0) { endSwapDrag(false); return; }
        if (!d.active) {
            const far = Math.hypot(e.clientX - d.x, e.clientY - d.y);
            // A finger that moves before the long press is a swipe.
            if (d.touch) { if (far > LONG_PRESS_SLOP_PX) { clearTimeout(d.timer); swapDrag = null; } return; }
            if (far < SWAP_DRAG_PX) return;
            liftSwapSource(d);
            if (!swapDrag) return;
        }
        const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('#mv-grid > .mv-cell');
        const target = over && over !== d.source ? over : null;
        if (target !== d.target) {
            d.target?.classList.remove('mv-swap-target');
            target?.classList.add('mv-swap-target');
            d.target = target;
        }
    }

    // True when it swapped two tiles.
    function endSwapDrag(drop) {
        const d = swapDrag;
        swapDrag = null;
        if (!d) return false;
        clearTimeout(d.timer);
        if (!d.active) return false;
        // Letting go of a lifted tile is no tap.
        if (d.touch) tapSwallowUntil = Date.now() + 400;
        d.source.classList.remove('mv-swap-source');
        d.target?.classList.remove('mv-swap-target');
        document.body.classList.remove('mv-swapping');
        if (!drop || !d.target?.isConnected || !d.source.isConnected) return false;
        swapTiles(d.source, d.target);
        return true;
    }

    // ── Touch ───────────────────────────────────────────────────────────
    // A touch screen has no hover, so a tile's label stays up and the rest
    // of its controls come on a tap and fade after a few seconds. Until they
    // are up nothing on the tile takes a tap: the first tap only shows them,
    // so it never presses a button nobody could see. The last pointer used
    // decides, so a mouse on a touch laptop gets the hover controls back.
    const TOUCH_CONTROLS_MS = 3000;
    let controlsCell = null, controlsTimer = 0, tapSwallowUntil = 0;
    const isTouchUi = () => document.body.classList.contains('mv-touch');

    function setTouchUi(on) {
        if (on === isTouchUi()) return;
        document.body.classList.toggle('mv-touch', on);
        if (on) { clearTimeout(idleHideTimer); document.body.classList.remove('mv-idle'); }
        else hideTileControls();
    }

    function showTileControls(cell) {
        if (controlsCell !== cell) hideTileControls();
        controlsCell = cell;
        cell.classList.add('mv-controls-on');
        armTileControls();
    }

    // They stay while the tile's volume or its menu is open.
    function armTileControls() {
        clearTimeout(controlsTimer);
        controlsTimer = setTimeout(() => {
            const cell = controlsCell;
            if (!cell) return;
            const menuOn = document.getElementById('mv-cell-menu')?.dataset.sceneId === cell.dataset.sceneId;
            if (cell.isConnected && (menuOn || cell.classList.contains('mv-popup-open'))) { armTileControls(); return; }
            hideTileControls();
        }, TOUCH_CONTROLS_MS);
    }

    function hideTileControls() {
        clearTimeout(controlsTimer);
        controlsCell?.classList.remove('mv-controls-on');
        controlsCell = null;
    }

    function onTouchTap(e) {
        if (!isTouchUi()) return;
        if (e.target.closest?.('#mv-cell-menu')) return;   // the tile's menu, open over it
        if (Date.now() < tapSwallowUntil) { e.preventDefault(); e.stopPropagation(); return; }
        const cell = e.target.closest?.('#mv-grid > .mv-cell');
        // A dark tile's buttons are always up.
        if (!cell || !cell.querySelector(':scope > .mv-cell-overlay')) return;
        // A waiting tile plays at the first tap (see playInstead), and its
        // buttons work once they are up.
        if (cell.classList.contains('mv-waiting') && !(cell.classList.contains('mv-controls-on') && e.target.closest(SWAP_EXCLUDE))) {
            e.preventDefault();
            e.stopPropagation();
            playInstead(cell);
            showTileControls(cell);
            return;
        }
        if (!cell.classList.contains('mv-controls-on')) {
            e.preventDefault();
            e.stopPropagation();
            showTileControls(cell);
            return;
        }
        if (e.target.closest(SWAP_EXCLUDE)) { armTileControls(); return; }
        // A tap on the picture puts them away again.
        e.stopPropagation();
        hideTileControls();
    }

    // Under 200 px a tile's row keeps only ⋯ and volume; O, loop and ✕ go
    // to the top of its menu, so nothing in the row is ever cut off.
    const COMPACT_PX = 200;
    const compactObserver = new ResizeObserver(entries => {
        for (const en of entries) en.target.classList.toggle('mv-cell--compact', en.contentRect.width < COMPACT_PX);
    });

    // ── Sheets ──────────────────────────────────────────────────────────
    // On a phone a menu rises from the bottom edge, full width, with rows a
    // finger can hit, over a scrim that closes it on a tap.
    const PHONE_MQ = window.matchMedia('(max-width: 520px)');
    const asSheet = () => PHONE_MQ.matches;

    function syncScrim() {
        const open = document.querySelector('body > .mv-sheet');
        let scrim = document.getElementById('mv-scrim');
        if (open && !scrim) {
            scrim = document.createElement('div');
            scrim.id = 'mv-scrim';
            scrim.addEventListener('click', closeSheets);
            document.body.appendChild(scrim);
        } else if (!open && scrim) {
            scrim.remove();
        }
    }

    function closeSheets() {
        closeCellMenu();
        closeAutoMenu();
        closeMenuPanel();
        closeOverflow();
    }

    // The phone's short top bar keeps + Add, Auto and ⋯; ⋯ holds the
    // rest of the bar, and Clear the wall.
    const sayButton = t => t.replace(/ (All|Screen)\b/g, m => m.toLowerCase());
    function openOverflow() {
        if (closeOverflow()) return;
        const btn = document.getElementById('mv-overflow-btn');
        const sheet = document.createElement('div');
        sheet.id = 'mv-overflow-sheet';
        sheet.className = 'mv-sheet';
        sheet.setAttribute('role', 'menu');
        sheet.setAttribute('aria-label', 'More');
        const row = (icon, text, act, why) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'mv-sheet-row';
            b.setAttribute('role', 'menuitem');
            b.innerHTML = icon;
            const words = document.createElement('span');
            words.className = 'mv-sheet-words';
            words.textContent = text;
            b.appendChild(words);
            if (why) {
                // Greyed, and it says why where a tooltip would.
                b.classList.add('mv-off');
                b.setAttribute('aria-disabled', 'true');
                const w = document.createElement('span');
                w.className = 'mv-sheet-why';
                w.textContent = why;
                words.appendChild(w);
            } else {
                b.addEventListener('click', () => { closeOverflow(); act(); });
            }
            sheet.appendChild(b);
            return b;
        };
        const bar = id => document.getElementById(id);
        const svgOf = id => bar(id)?.querySelector('svg')?.outerHTML || '';
        const fromBar = (id, text, why) => row(svgOf(id), text, () => bar(id).click(), why);
        fromBar('mv-playpause-all-btn', sayButton(bar('mv-playpause-all-btn').title));
        fromBar('mv-mute-all-btn', sayButton(bar('mv-mute-all-btn').title));
        const next = bar('mv-shuffle-btn');
        fromBar('mv-shuffle-btn', 'Next all', isOff(next) ? NEXT_ALL_NONE.replace(/^Next all: /, '') : '');
        fromBar('mv-o-all-btn', 'O all');
        if (document.fullscreenEnabled) fromBar('mv-fullscreen-btn', sayButton(bar('mv-fullscreen-btn').title));
        fromBar('mv-settings-btn', 'Settings');
        if (getQueue().length) row(ICON_REMOVE, 'Clear the wall', clearWall).classList.add('mv-sheet-row--clear');
        document.body.appendChild(sheet);
        btn?.setAttribute('aria-expanded', 'true');
        window.addEventListener('resize', closeOverflow);
    }

    function closeOverflow() {
        const sheet = document.getElementById('mv-overflow-sheet');
        if (!sheet) return false;
        sheet.remove();
        document.getElementById('mv-overflow-btn')?.setAttribute('aria-expanded', 'false');
        window.removeEventListener('resize', closeOverflow);
        return true;
    }

    // Clear the wall: every tile goes, with Undo while the wall stays empty.
    async function clearWall() {
        let cleared = null;
        const res = await mutateConfigQueue(items => {
            if (!items.length) return null;
            cleared = items;
            return [];
        });
        if (res === 'failed') { alert('Stash did not answer, so the wall was not cleared.'); return; }
        if (res !== 'written' || !cleared) return;
        resyncFromCache();
        const n = cleared.length;
        showUndo(`Cleared the wall: ${n} tile${n === 1 ? '' : 's'}.`, async () => {
            const back = await mutateConfigQueue(items => items.length ? null : cleared);
            if (back === 'failed') return UNDO_FAILED;
            if (back !== 'written') return UNDO_CHANGED;
            resyncFromCache();
            return 'The wall is back as it was.';
        });
    }

    // A tile's slot in a stored queue, as removeScene finds it.
    function slotRefOf(id) {
        const filterItem = filterBackedCells.get(id);
        const idx = queue.indexOf(id);
        const rank = filterItem
            ? queue.slice(0, idx).filter(q => sameFilter(filterBackedCells.get(q), filterItem)).length
            : copyRankOf(id);
        return { id, filterItem, rank };
    }

    function swapTiles(cellA, cellB) {
        const idA = cellA.dataset.sceneId, idB = cellB.dataset.sceneId;
        const iA = queue.indexOf(idA), iB = queue.indexOf(idB);
        if (iA < 0 || iB < 0 || iA === iB) return;
        // Both stored slots are found before anything moves.
        const a = slotRefOf(idA), b = slotRefOf(idB);
        let swapped = null, after = null;   // where config's slots were, and what it became
        const swapStored = items => {
            const ka = slotIndexFor(items, a.id, a.filterItem, a.rank);
            const kb = slotIndexFor(items, b.id, b.filterItem, b.rank);
            if (ka < 0 || kb < 0 || ka === kb) return null;
            [items[ka], items[kb]] = [items[kb], items[ka]];
            swapped = [ka, kb];
            after = JSON.stringify(items);
            return items;
        };
        swapCells(cellA, cellB);
        // Two tiles of one filter have identical slots, and two tiles of one
        // scene the same id: the stored queue stays as it is, and `queue`
        // alone keeps their order (their loops go with them).
        const twins = !a.filterItem && !b.filterItem && sceneOf(idA) === sceneOf(idB);
        const stored = !twins && !sameFilter(a.filterItem, b.filterItem);
        let wrote = null;
        if (stored) {
            const raw = swapStored(getQueue());
            if (raw) saveQueue(raw);
            swapped = after = null;
            wrote = mutateConfigQueue(swapStored);
        }
        // A tile is its slot, not its scene: a moving tile that moves on (Auto
        // Next, Next all) is still the same tile, in the same place.
        const tileAt = i => filterBackedCells.get(queue[i]) || queue[i];
        const keyA = tileAt(iB), keyB = tileAt(iA);   // after the swap
        const inPlace = () => queue.length > Math.max(iA, iB) && tileAt(iB) === keyA && tileAt(iA) === keyB;
        const WALL_CHANGED = 'The wall has changed since, so Undo left it as it is.';
        showUndo('Tiles swapped.', async () => {
            if (!inPlace()) return WALL_CHANGED;
            if (stored) {
                let undone = null;
                const flip = items => {
                    const [ka, kb] = swapped;
                    [items[ka], items[kb]] = [items[kb], items[ka]];
                    return items;
                };
                const no = await undoStored(wrote, () => after, items => {
                    if (!swapped) return null;
                    undone = JSON.stringify(flip(items));
                    return items;
                });
                if (no) return no;
                if (!inPlace()) {
                    // The wall changed while Undo was on its way: the stored
                    // queue goes back to the swap, to match the wall.
                    if (undone) await mutateConfigQueue(items => JSON.stringify(items) === undone ? flip(items) : null);
                    return WALL_CHANGED;
                }
            }
            const cA = cellFor(queue[iB]), cB = cellFor(queue[iA]);
            if (cA && cB) swapCells(cA, cB);
            return 'Swapped back.';
        });
    }

    // Two tiles change places on the wall and in `queue`. They move rather
    // than being rebuilt, so they keep playing.
    function swapCells(cellA, cellB) {
        const iA = queue.indexOf(cellA.dataset.sceneId), iB = queue.indexOf(cellB.dataset.sceneId);
        if (iA < 0 || iB < 0) return;
        [queue[iA], queue[iB]] = [queue[iB], queue[iA]];
        carryTileStores();
        const grid = cellA.parentNode;
        const mark = document.createComment('');
        grid.replaceChild(mark, cellA);
        grid.replaceChild(cellA, cellB);
        grid.replaceChild(cellB, mark);
        detectAndApplyOrientation();
    }

    const advancing = new Set();   // tiles moving on now

    function cellFor(id) {
        return document.querySelector(`#mv-grid > .mv-cell[data-scene-id="${id}"]`);
    }

    // ── A tile's history ────────────────────────────────────────────────
    // The scenes a following tile showed before this one, oldest first, so
    // ⏮ can go back to them as in a music player. Kept while the wall is
    // open, 20 a tile, under the id of the scene the tile shows now.
    const HISTORY_MAX = 20;
    const PREV_RESTART_S = 3;
    const tileHistory = new Map();

    // The tile showing `oldId` shows `newId` now: what it follows, its
    // sound, its place and its history go with it. `forward`: it moved on,
    // so `oldId` joins its history. Else it went back to its newest one.
    function retile(oldId, newId, forward) {
        const item = filterBackedCells.get(oldId);
        filterBackedCells.delete(oldId);
        if (item) filterBackedCells.set(newId, item);
        if (unmutedIds.has(oldId)) { unmutedIds.delete(oldId); unmutedIds.add(newId); }
        const i = queue.indexOf(oldId);
        if (i !== -1) queue[i] = newId;
        const h = tileHistory.get(oldId) || [];
        tileHistory.delete(oldId);
        if (forward) { h.push(sceneOf(oldId)); if (h.length > HISTORY_MAX) h.shift(); }
        else if (h[h.length - 1] === newId) h.pop();
        if (h.length) tileHistory.set(newId, h);
    }

    // ⏭ held or Shift-clicked, or its key: the tile moves on to a scene like
    // the one it shows (see Similar scenes). A following tile keeps its
    // source, and ⏮ goes back as after any Next. A tile that stays stays on
    // the new scene instead, with Undo.
    async function nextSimilar(id) {
        id = String(id);
        if (!queue.includes(id) || isImageKey(id) || isNoneKey(id) || advancing.has(id)) return;
        advancing.add(id);
        let pick = null, why = null;
        try {
            [pick] = await resolveSimilarScenes(sceneOf(id), 1, new Set([...queue.map(sceneOf), ...pickedAhead()]), true);
            if (!pick) why = NO_SIMILAR;
        } catch { why = 'Stash did not answer. Try again.'; }
        finally { advancing.delete(id); }
        if (why) { showUndo(why, null); return; }
        if (!queue.includes(id) || onWall(pick)) return;
        const controlsUp = controlsCell?.dataset.sceneId === id;
        if (filterBackedCells.has(id)) {
            retile(id, pick, true);
        } else {
            const was = sceneOf(id);
            const done = rewriteSlot(id, pick);
            retile(id, pick, true);
            carryTileStores();
            done.wrote.then(st => {
                if (st !== 'failed') return;
                if (queue.includes(pick) && !onWall(was)) { retile(pick, was, false); render(); }
                showUndo('Stash did not answer, so the wall was not changed.', null);
            });
            showUndo('Changed to a similar scene.', async () => {
                const no = await undoStored(done.wrote, () => done.after, items => { items[done.at] = done.was; return items; });
                if (no) return no;
                if (queue.includes(pick) && !filterBackedCells.has(pick) && !onWall(was)) {
                    retile(pick, was, false);
                    carryTileStores();
                    await loadSceneMeta([was]);
                    render();
                } else resyncFromCache();
                return 'The tile is back on its scene.';
            });
        }
        await loadSceneMeta([pick]);
        render();
        const moved = controlsUp && cellFor(pick);
        if (moved) showTileControls(moved);
    }

    // ⏮: back to the start. In the first 3 seconds (so also when pressed
    // again), a following tile goes back to the scene it showed before,
    // skipping any another tile shows now.
    async function previousScene(id, video) {
        const h = filterBackedCells.has(id) && !advancing.has(id) ? tileHistory.get(id) : null;
        const i = h && effectivePlayhead(video, id) <= PREV_RESTART_S ? h.findLastIndex(x => !onWall(x)) : -1;
        if (i < 0) { seekToStart(id, video); return; }
        const back = h[i];
        tileHistory.set(id, h.slice(0, i + 1));
        const controlsUp = controlsCell?.dataset.sceneId === id;
        retile(id, back, false);
        advancing.add(back);
        try { await loadSceneMeta([back]); } finally { advancing.delete(back); }
        render();
        const moved = controlsUp && cellFor(back);
        if (moved) showTileControls(moved);
    }

    // `auto`: Auto Next's turn ran out (see autoTick).
    async function advanceFilterCell(id, { auto = false } = {}) {
        const filterItem = filterBackedCells.get(id);
        if (!filterItem || advancing.has(id)) return;
        advancing.add(id);
        try { await moveOn(id, filterItem, auto); }
        finally { advancing.delete(id); }
    }

    async function moveOn(id, filterItem, auto) {
        // The scene Auto Next picked and got ready ahead, if it's still free.
        // Else another match that isn't on the wall already (that would merge
        // two tiles into one). A shuffle moves every tile at once, so another
        // tile may have taken this pick meanwhile: look again. None left:
        // this one starts over, or with Auto, plays on for another turn.
        const ahead = cellFor(id)?._mvAuto?.next;
        let newId = ahead && !onWall(ahead) ? ahead : null;
        const dark = isNoneKey(id), info = {};
        let failed = false;
        for (let tries = 0; tries < 3 && !newId; tries++) {
            let pick;
            try { [pick] = await resolveFilterScenes(filterItem, 1, new Set([...queue.map(sceneOf), sceneOf(id), ...pickedAhead()]), { strict: dark, info }); }
            catch { failed = true; break; }
            if (!pick) break;
            if (!onWall(pick)) newId = pick;
        }
        if (dark && (!newId || !queue.includes(id))) {
            nothingWhy.set(id, failed ? 'failed' : info.matched ? 'taken' : 'none');
            const cell = cellFor(id);
            if (cell) paintNothing(cell, id, true);
            return;
        }
        if (!newId || !queue.includes(id)) {
            const cell = cellFor(id);
            const s = cell?._mvAuto;
            if (s) { s.played = 0; s.moving = false; s.next = null; s.missed = false; }
            if (auto) return;
            const video = cell?.querySelector('video');
            if (video) seekToStart(id, video);
            return;
        }
        const controlsUp = controlsCell?.dataset.sceneId === id;
        retile(id, newId, true);
        await loadSceneMeta([newId]);
        render();
        const moved = controlsUp && cellFor(newId);
        if (moved) showTileControls(moved);
    }

    function seekToStart(id, video) {
        const src = video.getAttribute('src');
        const wasPlaying = !video.paused;
        if (isTranscodeUrl(src)) {
            seekBases.set(id, 0);
            video.src = stripStart(src);
        } else {
            video.currentTime = 0;
        }
        if (wasPlaying || video.autoplay) video.play();
    }

    // ── Seek modifiers ─────────────────────────────────────────────────────
    // Two modifier roles, both user-selectable in Settings. They are roles
    // rather than bindings because the keybind format holds a single bare key
    // (see normalizeKey) and has nowhere to put a modifier.
    //
    //  - fine: shrink the seek step, and scale down seekbar drag travel.
    //  - allCells: apply the seek to every cell instead of the hovered one.
    //
    // Ctrl is offered but not the default for either: Ctrl+wheel is the
    // browser's zoom gesture, and while our non-passive wheel listener could
    // preventDefault it, hijacking a system gesture is not a good default.
    const SEEK_MODIFIERS = [
        { value: 'none',  label: 'None' },
        { value: 'shift', label: 'Shift' },
        { value: 'alt',   label: 'Alt' },
        { value: 'ctrl',  label: 'Ctrl' },
    ];
    // How much a fine drag scales pointer travel. 1/5 turns a 4x4 cell from
    // roughly 5.6 seconds per pixel into roughly 1.
    const FINE_DRAG_GAIN = 0.2;
    const SEEK_STEP_MAX = 120;

    function modifierHeld(e, role) {
        if (!e || !role || role === 'none') return false;
        if (role === 'shift') return !!e.shiftKey;
        if (role === 'alt') return !!e.altKey;
        if (role === 'ctrl') return !!(e.ctrlKey || e.metaKey);
        return false;
    }
    const isFineSeek = e => modifierHeld(e, playerSettings.fineModifier);
    const isAllCellsSeek = e => modifierHeld(e, playerSettings.allCellsModifier);
    const seekStepFor = e => (isFineSeek(e) ? playerSettings.seekStepFine : playerSettings.seekStep);

    // Scroll-wheel skip. Each scroll event accumulates a delta; the actual
    // seek fires after a short idle so rapid scrolling on transcoded streams
    // doesn't trigger one reload per tick. `extraDelay` staggers a grid-wide
    // seek so 16 cells don't all re-request their transcode on the same tick.
    const wheelPending = new Map(); // id -> { delta, timeout, video }

    function scheduleWheelSeek(id, video, delta, extraDelay = 0) {
        let pending = wheelPending.get(id);
        if (pending) {
            clearTimeout(pending.timeout);
            pending.delta += delta;
        } else {
            pending = { delta };
            wheelPending.set(id, pending);
        }
        pending.video = video;
        pending.timeout = setTimeout(() => {
            const d = pending.delta;
            wheelPending.delete(id);
            applyWheelSeek(id, video, d);
        }, 150 + extraDelay);
        const landing = wheelSeekTarget(id, video, pending.delta);
        if (landing) flashSeekTime(id, landing.target, landing.duration);
    }

    // Where a skip of `delta` from the playhead lands.
    function wheelSeekTarget(id, video, delta) {
        const duration = totalDuration(id, video);
        if (!duration) return null;
        let target = Math.max(0, Math.min(duration - 0.5, effectivePlayhead(video, id) + delta));
        // A looping cell plays a range, so keep a skip inside that range rather
        // than landing outside it and being snapped back by the loop enforcer.
        const loop = getLoop(id);
        if (loop && loop.b > loop.a) target = Math.max(loop.a, Math.min(loop.b - LOOP_EPSILON, target));
        return { target, duration };
    }

    // A key or wheel step shows the time it lands on in the seek readout for
    // a moment, wherever the pointer is. With only A marked it adds how far
    // past A that is, the length the loop gets if B goes there.
    const SEEK_FLASH_MS = 1500;

    function flashSeekTime(id, target, duration) {
        const cell = document.querySelector(`.mv-cell[data-scene-id="${id}"]`);
        if (!cell || !cell.querySelector('.mv-seek-time')) return;
        const loop = getLoop(id);
        const suffix = loop && loop.half && target > loop.a ? ' (A + ' + fmtTime(target - loop.a) + ')' : '';
        paintSeekTime(cell, cell.getBoundingClientRect(), target / duration, suffix);
        cell.classList.add('mv-seek-flash');
        clearTimeout(cell._seekFlashTimer);
        cell._seekFlashTimer = setTimeout(() => cell.classList.remove('mv-seek-flash'), SEEK_FLASH_MS);
    }

    // Point a transcoded cell at a new src without changing whether it is
    // playing. Cells are created with autoplay and never lose it, so a fresh
    // src restarts playback on its own and `|| video.autoplay` resumes it
    // besides. That breaks the reason to seek while paused at all: pause, walk
    // the playhead onto the frame you want, mark it. So drop autoplay while a
    // cell is deliberately paused and re-arm it the moment it plays again.
    //
    // Scoped to user-driven seeks. Stall recovery keeps its own resume rule.
    function resourceKeepingPlayState(video, src) {
        const wasPlaying = !video.paused;
        if (!wasPlaying && video.autoplay) {
            video.autoplay = false;
            video.addEventListener('play', () => { video.autoplay = true; }, { once: true });
        }
        video.src = src;
        if (wasPlaying) video.play().catch(() => {});
    }

    // Move every cell by the same amount. Each transcoded cell has to re-request
    // its stream, so a grid-wide seek is up to 16 fresh encodes: the per-cell
    // debounce already collapses a burst of input into one seek each, and the
    // stagger keeps those from all landing on the same tick.
    const SEEK_ALL_STAGGER_MS = 60;

    function seekAllCells(delta) {
        document.querySelectorAll('.mv-cell').forEach((cell, i) => {
            const id = cell.dataset.sceneId;
            const video = cell.querySelector('video');
            if (id && video && !isImageKey(id) && !cell.classList.contains('mv-waiting')) scheduleWheelSeek(id, video, delta, i * SEEK_ALL_STAGGER_MS);
        });
    }

    function applyWheelSeek(id, video, delta) {
        const landing = wheelSeekTarget(id, video, delta);
        if (!landing) return;
        const { target, duration } = landing;

        const currentSrc = video.getAttribute('src');

        if (isTranscodeUrl(currentSrc)) {
            seekBases.set(id, target);
            showSpinner(document.querySelector(`.mv-cell[data-scene-id="${id}"]`));
            resourceKeepingPlayState(video, withStart(stripStart(currentSrc), target));
        } else {
            video.currentTime = target;
        }

        // Reflect in the seekbar immediately so the user sees feedback
        // before the (possibly slow) transcode reload completes.
        const fill = document.querySelector(`.mv-cell[data-scene-id="${id}"] .mv-seekbar-fill`);
        if (fill) fill.style.transform = 'scaleX(' + (target / duration) + ')';
    }

    // �"?�"? Stream selection �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    function parseStreams(streamList) {
        const s = {};
        if (!streamList) return s;
        for (const entry of streamList) {
            const label = (entry.label || '').toLowerCase();
            const mime = (entry.mime_type || '').toLowerCase();
            // Only files a <video> element plays. Stash also lists HLS and DASH
            // at each size, and those landed in the MP4 slots: choosing an MP4
            // quality then handed the browser a .mpd manifest.
            if (!mime.startsWith('video/')) continue;
            const isWebm = mime.includes('webm');
            
            const is1080 = label.includes('1080');
            const is720 = label.includes('720');
            const is480 = label.includes('480');
            const is360 = label.includes('360') || label.includes('240');

            if (is1080 && isWebm)      s.webm1080 = entry.url;
            else if (is1080)           s.mp41080  = entry.url;
            else if (is720 && isWebm)  s.webm720  = entry.url;
            else if (is720)            s.mp4720   = entry.url;
            else if (is480 && isWebm)  s.webm480  = entry.url;
            else if (is480)            s.mp4480   = entry.url;
            else if (is360 && isWebm)  s.webm360  = entry.url;
            else if (is360)            s.mp4360   = entry.url;
            else if (label === 'webm') s.webmSrc  = entry.url;   // transcode at the source's own size
            else if (label === 'mp4')  s.mp4Src   = entry.url;
            else if (!s.direct)        s.direct   = entry.url;
        }
        return s;
    }

    // �"?�"? Settings �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    const QUALITY_OPTIONS = [
        { value: 'direct',   label: 'Direct Stream' },
        { value: 'webm1080', label: '1080p (WebM)' },
        { value: 'webm720',  label: '720p (WebM)'  },
        { value: 'webm480',  label: '480p (WebM)'  },
        { value: 'webm360',  label: '360p (WebM)'  },
        { value: 'mp41080',  label: '1080p (MP4)'  },
        { value: 'mp4720',   label: '720p (MP4)'   },
        { value: 'mp4480',   label: '480p (MP4)'   },
        { value: 'mp4360',   label: '360p (MP4)'   },
    ];

    const GRID_ROWS = [
        { key: 1,  label: '1 tile'   },
        { key: 2,  label: '2 tiles'  },
        { key: 4,  label: '4 tiles'  },
        { key: 6,  label: '6 tiles'  },
        { key: 9,  label: '9 tiles'  },
        { key: 12, label: '12 tiles' },
        { key: 16, label: '16 tiles' },
    ];

    const DEFAULT_QUALITY = { 1: 'webm1080', 2: 'webm720', 4: 'webm720', 6: 'webm480', 9: 'webm480', 12: 'webm360', 16: 'webm360' };

    // Rebindable keyboard shortcuts. `run` is invoked when the bound key fires;
    // it references module functions that are hoisted/defined by run() time.
    // Stored keys are normalized (single letters lower-cased, ' ' -> 'Space').
    // Rebindable shortcuts. A binding string is either a normalized keyboard key
    // (single letters lower-cased, ' ' -> 'Space') or a mouse button ('Mouse<n>'
    // where n is event.button: 1 middle, 2 right, 3 back, 4 forward). `run` gets
    // the originating event so cell-scoped actions can find the target.
    // The "All" actions live as top-bar buttons; shortcuts instead target the
    // single cell under the cursor so a mouse button can act on one panel.
    const KEYBIND_ACTIONS = [
        { id: 'playPauseHover', label: 'Play / Pause (hovered)',  run: e => playPauseHoveredCell(e) },
        { id: 'muteHover',      label: 'Mute / Unmute (hovered)', run: e => muteHoveredCell(e) },
        { id: 'oHover',         label: 'O counter (hovered)',     run: e => oHoveredCell(e) },
        { id: 'loopSetA',       label: 'Loop: set A (hovered)',   run: e => setLoopMarkOnHovered(e, 'a') },
        { id: 'loopSetB',       label: 'Loop: set B (hovered)',   run: e => setLoopMarkOnHovered(e, 'b') },
        { id: 'loopClear',      label: 'Loop: clear (hovered)',   run: e => clearLoopOnHovered(e) },
        { id: 'seekBack',       label: 'Seek back (hovered)',     run: e => nudgeHovered(e, -1) },
        { id: 'seekForward',    label: 'Seek forward (hovered)',  run: e => nudgeHovered(e, 1) },
        { id: 'rotateHover',    label: 'Rotate (hovered)',        run: e => turnCell(hoveredCell(e), 1, false) },
        { id: 'flipHover',      label: 'Flip (hovered)',          run: e => turnCell(hoveredCell(e), 0, true) },
        { id: 'fullscreen',     label: 'Toggle Full Screen',      run: () => toggleFullscreen() },
        { id: 'roulette',       label: 'Open the Add panel',      run: () => openMenuPanel() },
        { id: 'shuffle',        label: 'Next all',                run: () => shuffleWall() },
        { id: 'nextSimilar',    label: 'Next, a similar scene (hovered)', run: e => { const c = hoveredCell(e); if (c?.dataset.sceneId) nextSimilar(c.dataset.sceneId); } },
    ];
    const DEFAULT_KEYBINDS = { playPauseHover: '', muteHover: 'Mouse1', oHover: '', loopSetA: 'a', loopSetB: 'b', loopClear: 'l', seekBack: 'ArrowLeft', seekForward: 'ArrowRight', rotateHover: 'r', flipHover: '', fullscreen: 'f', roulette: '', shuffle: '', nextSimilar: 'n' };
    // Targets where a non-left button keeps its native meaning, so a mouse
    // shortcut must NOT fire over them: links (middle-click opens a new tab) and
    // the settings/menu/volume panels (which contain their own controls). NOTE:
    // plain buttons are deliberately NOT excluded — the big play button covers a
    // cell's center, and middle/right-clicking it should still fire the shortcut
    // (left-clicks are ignored by the dispatcher via e.button === 0).
    const MOUSE_BIND_EXCLUDE = 'a, .mv-vol-popup, #mv-settings-modal, #mv-menu-panel, #mv-empty';
    const MOUSE_LABELS = { Mouse0: 'Left Click', Mouse1: 'Middle Click', Mouse2: 'Right Click', Mouse3: 'Mouse Back', Mouse4: 'Mouse Forward' };

    // The cell a shortcut should act on: the click target's cell for mouse
    // bindings, else whatever cell the pointer is hovering (keyboard bindings).
    // A key goes to the tile under the pointer, not one whose button still
    // has focus from a click; a mouse button goes to the tile it's over.
    function hoveredCell(e) {
        const under = document.querySelector('.mv-cell:hover');
        const target = e && e.target && e.target.closest && e.target.closest('.mv-cell');
        return /^key/.test(e?.type || '') ? under || target : target || under;
    }
    function muteHoveredCell(e) {
        const cell = hoveredCell(e);
        if (cell) toggleAudio(cell.dataset.sceneId);
    }
    function oHoveredCell(e) {
        const cell = hoveredCell(e);
        if (cell) incrementO(cell.dataset.sceneId);
    }
    function playPauseHoveredCell(e) {
        const cell = hoveredCell(e);
        const v = cell && cell.querySelector('video');
        if (!v) return;
        if (v.paused) v.play().catch(() => {}); else v.pause();
    }
    function setLoopMarkOnHovered(e, which) {
        const cell = hoveredCell(e);
        const id = cell && cell.dataset.sceneId;
        const video = cell && cell.querySelector('video');
        // An image clip takes no loop: it has no seekbar to show it. A
        // following tile keeps its scene first, as its loop button does.
        if (!id || !video || isImageKey(id) || isNoneKey(id)) return;
        // Shift+A: another tile of this scene, its loop starting here.
        if (which === 'a' && e?.shiftKey) {
            const why = addSceneCopy(id, { markA: true });
            if (why) showUndo(why, null);
            return;
        }
        if (filterBackedCells.has(id)) { keepScene(id, { forLoop: true }); clearLoop(id); }
        const loop = setLoopPoint(id, which, effectivePlayhead(video, id), sceneDuration(id, video));
        if (loop) applyLoopState(id, video);
    }
    // Step the playhead by the current seek step. Works while paused, which is
    // the point: pause, walk the playhead onto the frame you want, mark it.
    function nudgeHovered(e, dir) {
        const delta = dir * seekStepFor(e);
        if (isAllCellsSeek(e)) { seekAllCells(delta); return; }
        const cell = hoveredCell(e);
        const id = cell && cell.dataset.sceneId;
        const video = cell && cell.querySelector('video');
        if (!id || !video || isImageKey(id)) return;
        scheduleWheelSeek(id, video, delta);
    }
    function clearLoopOnHovered(e) {
        const cell = hoveredCell(e);
        const id = cell && cell.dataset.sceneId;
        const video = cell && cell.querySelector('video');
        if (!id || !getLoop(id)) return;
        clearLoop(id);
        if (video) applyLoopState(id, video);
    }

    function normalizeKey(k) {
        if (!k) return '';
        if (k === ' ' || k === 'Spacebar') return 'Space';
        return k.length === 1 ? k.toLowerCase() : k;
    }
    const KEY_LABELS = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' };
    function keyLabel(k) {
        if (!k) return 'Unbound';
        if (MOUSE_LABELS[k]) return MOUSE_LABELS[k];
        if (KEY_LABELS[k]) return KEY_LABELS[k];
        if (k.startsWith('Mouse')) return 'Mouse ' + k.slice(5);
        return k.length === 1 ? k.toUpperCase() : k;
    }
    // Actions that read the seek modifiers, so a chord using one is meant for
    // us rather than for the browser.
    const SEEK_ACTION_IDS = ['seekBack', 'seekForward'];
    function isSeekChord(e, binding) {
        if (!binding || !(isFineSeek(e) || isAllCellsSeek(e))) return false;
        return SEEK_ACTION_IDS.some(id => playerSettings.keybinds[id] === binding);
    }
    // Fire the action bound to `binding`, if any. Returns true if one ran.
    function runBinding(binding, e) {
        if (!binding) return false;
        for (const action of KEYBIND_ACTIONS) {
            if (playerSettings.keybinds[action.id] === binding) {
                e.preventDefault();
                action.run(e);
                return true;
            }
        }
        return false;
    }
    let keybindCaptureActive = false;

    // Saved bindings win over the defaults. A default introduced by a NEWER
    // version must not steal a key the user already bound to something else, so
    // a colliding default is dropped rather than leaving two actions on one key
    // (runBinding would silently fire whichever comes first in KEYBIND_ACTIONS).
    function mergeKeybinds(saved = {}) {
        const merged = { ...DEFAULT_KEYBINDS, ...saved };
        const taken = new Set(Object.values(saved).filter(Boolean));
        for (const id of Object.keys(merged)) {
            if (id in saved) continue;
            if (merged[id] && taken.has(merged[id])) merged[id] = '';
        }
        return merged;
    }

    function loadPlayerSettings(saved = {}) {
        return {
            // On unless turned off: a file this browser can't play goes to
            // Stash's transcode by itself (see toTranscode). Before 3.17 the
            // player saved every setting together, off included, so anyone
            // who changed any setting has "off" saved without choosing it:
            // that is switched on once (init says so), and `directPlay317`
            // marks settings saved since, so a later "off" stays off.
            directPlay: saved.directPlay === false && !saved.directPlay317 ? true : (saved.directPlay ?? true),
            directPlay317: true,
            quality: { ...DEFAULT_QUALITY, ...(saved.quality || {}) },
            wheelSeek: saved.wheelSeek ?? false,
            invertWheelSeek: saved.invertWheelSeek ?? false,
            // Initial gain applied to every cell (0–2 → 0–200%). sashi: 100% is
            // too loud by default, so this is user-tunable. Cells still start
            // muted; this is the level the gain jumps to when first unmuted.
            defaultVolume: Math.max(0, Math.min(2, saved.defaultVolume ?? 1.0)),
            // Seek steps shared by the wheel and the nudge shortcuts.
            seekStep: clampStep(saved.seekStep, 5),
            seekStepFine: clampStep(saved.seekStepFine, 1),
            fineModifier: pickModifier(saved.fineModifier, 'shift'),
            // Alt rather than Ctrl by default; Ctrl+wheel is browser zoom.
            allCellsModifier: pickModifier(saved.allCellsModifier, 'alt'),
            // Off: the wall leaves play counts and watch time alone.
            countPlays: saved.countPlays ?? true,
            // Auto Next: seconds of play before a moving tile goes on, 0 for off.
            autoNext: AUTO_CHOICES.includes(saved.autoNext) ? saved.autoNext : 0,
            // Over HTTP/1.1, every tile loads at once rather than 5 (see
            // videoCap): for a browser whose connection limit was raised.
            noVideoLimit: saved.noVideoLimit === true,
            keybinds: mergeKeybinds(saved.keybinds || {})
        };
    }

    function clampStep(v, fallback) {
        const n = Number(v);
        return isFinite(n) && n > 0 ? Math.min(SEEK_STEP_MAX, n) : fallback;
    }
    function pickModifier(v, fallback) {
        return SEEK_MODIFIERS.some(m => m.value === v) ? v : fallback;
    }

    let playerSettings = loadPlayerSettings();

    function savePlayerSettings() {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(playerSettings));
    }

    function applyFullscreenIcon() {
        const fs = !!document.fullscreenElement;
        const btn = document.getElementById('mv-fullscreen-btn');
        if (!btn) return;
        btn.innerHTML = fs ? ICON_COMPRESS : ICON_EXPAND;
        btn.title = fs ? 'Exit Full Screen' : 'Full Screen';
        btn.classList.toggle('active', fs);
    }

    function toggleFullscreen() {
        if (document.fullscreenElement) {
            document.exitFullscreen?.();
        } else {
            document.documentElement.requestFullscreen?.().catch(() => {});
        }
    }

    function openSettingsModal() {
        if (document.getElementById('mv-settings-modal')) return;

        const overlay = document.createElement('div');
        overlay.id = 'mv-settings-modal';

        const card = document.createElement('div');
        card.className = 'mv-settings-card';

        // Header
        const header = document.createElement('div');
        header.className = 'mv-settings-header';
        const titleEl = document.createElement('span');
        titleEl.className = 'mv-settings-title';
        titleEl.textContent = 'Player Settings';
        const closeBtn = document.createElement('button');
        closeBtn.className = 'mv-settings-close';
        closeBtn.innerHTML = ICON_REMOVE;
        closeBtn.title = 'Close';
        closeBtn.addEventListener('click', closeSettingsModal);
        header.append(titleEl, closeBtn);

        // Direct play row
        const dpRow = document.createElement('div');
        dpRow.className = 'mv-settings-dp-row';
        const dpText = document.createElement('div');
        dpText.className = 'mv-settings-dp-text';
        const dpLabel = document.createElement('span');
        dpLabel.className = 'mv-settings-dp-label';
        dpLabel.textContent = 'Direct Play';
        const dpDesc = document.createElement('span');
        dpDesc.className = 'mv-settings-dp-desc';
        dpDesc.textContent = "Plays your files as they are and uses Stash's transcode only for a file your browser can't play. Turn off to always use Stash's transcode (uses less bandwidth away from home).";
        dpText.append(dpLabel, dpDesc);
        const dpToggle = document.createElement('input');
        dpToggle.type = 'checkbox';
        dpToggle.className = 'mv-toggle';
        dpToggle.checked = playerSettings.directPlay;
        dpRow.append(dpText, dpToggle);

        // Scroll-wheel seek row
        const swRow = document.createElement('div');
        swRow.className = 'mv-settings-dp-row';
        const swText = document.createElement('div');
        swText.className = 'mv-settings-dp-text';
        const swLabel = document.createElement('span');
        swLabel.className = 'mv-settings-dp-label';
        swLabel.textContent = 'Scroll-Wheel Seek';
        const swDesc = document.createElement('span');
        swDesc.className = 'mv-settings-dp-desc';
        swDesc.textContent = 'Scroll the mouse wheel over a video to skip ±5 seconds.';
        swText.append(swLabel, swDesc);
        const swToggle = document.createElement('input');
        swToggle.type = 'checkbox';
        swToggle.className = 'mv-toggle';
        swToggle.checked = playerSettings.wheelSeek;
        swToggle.addEventListener('change', () => {
            playerSettings.wheelSeek = swToggle.checked;
            savePlayerSettings();
            invToggle.disabled = !swToggle.checked;
            invRow.classList.toggle('mv-settings-disabled', !swToggle.checked);
        });
        swRow.append(swText, swToggle);

        // Invert scroll-seek direction row (only meaningful when seek is on)
        const invRow = document.createElement('div');
        invRow.className = 'mv-settings-dp-row';
        const invText = document.createElement('div');
        invText.className = 'mv-settings-dp-text';
        const invLabel = document.createElement('span');
        invLabel.className = 'mv-settings-dp-label';
        invLabel.textContent = 'Invert Scroll-Seek Direction';
        const invDesc = document.createElement('span');
        invDesc.className = 'mv-settings-dp-desc';
        invDesc.textContent = 'Off: scroll up = forward. On: scroll down = forward.';
        invText.append(invLabel, invDesc);
        const invToggle = document.createElement('input');
        invToggle.type = 'checkbox';
        invToggle.className = 'mv-toggle';
        invToggle.checked = playerSettings.invertWheelSeek;
        invToggle.disabled = !playerSettings.wheelSeek;
        invToggle.addEventListener('change', () => {
            playerSettings.invertWheelSeek = invToggle.checked;
            savePlayerSettings();
        });
        invRow.append(invText, invToggle);
        if (!playerSettings.wheelSeek) invRow.classList.add('mv-settings-disabled');

        // Default volume row
        const volRow = document.createElement('div');
        volRow.className = 'mv-settings-dp-row';
        const volText = document.createElement('div');
        volText.className = 'mv-settings-dp-text';
        const volLbl = document.createElement('span');
        volLbl.className = 'mv-settings-dp-label';
        volLbl.textContent = 'Default Volume';
        const volDesc = document.createElement('span');
        volDesc.className = 'mv-settings-dp-desc';
        volDesc.textContent = 'Starting volume for each video when unmuted.';
        volText.append(volLbl, volDesc);
        const volWrap = document.createElement('div');
        volWrap.className = 'mv-settings-vol-wrap';
        const volVal = document.createElement('span');
        volVal.className = 'mv-settings-vol-val';
        volVal.textContent = Math.round(playerSettings.defaultVolume * 100) + '%';
        const volSlider = document.createElement('input');
        volSlider.type = 'range';
        volSlider.className = 'mv-settings-vol-slider';
        volSlider.min = 0;
        volSlider.max = 2;
        volSlider.step = 0.05;
        volSlider.value = playerSettings.defaultVolume;
        volSlider.title = 'Default volume (0–200%)';
        volSlider.addEventListener('input', () => {
            const v = parseFloat(volSlider.value);
            playerSettings.defaultVolume = v;
            volVal.textContent = Math.round(v * 100) + '%';
            savePlayerSettings();
        });
        volWrap.append(volVal, volSlider);
        volRow.append(volText, volWrap);

        // Count plays row. Off keeps the wall out of play counts, watch time
        // and history; O counts still go through.
        const cpRow = document.createElement('div');
        cpRow.className = 'mv-settings-dp-row';
        const cpText = document.createElement('div');
        cpText.className = 'mv-settings-dp-text';
        const cpLabel = document.createElement('span');
        cpLabel.className = 'mv-settings-dp-label';
        cpLabel.textContent = 'Count Plays';
        const cpDesc = document.createElement('span');
        cpDesc.className = 'mv-settings-dp-desc';
        cpDesc.textContent = 'Add plays and watch time to scenes you watch here. Off leaves play counts and history alone.';
        cpText.append(cpLabel, cpDesc);
        const cpToggle = document.createElement('input');
        cpToggle.type = 'checkbox';
        cpToggle.className = 'mv-toggle';
        cpToggle.checked = playerSettings.countPlays;
        cpToggle.addEventListener('change', () => {
            // Settle the time so far under the old value: sent when
            // switching off, dropped when switching back on.
            flushAllTrackers();
            playerSettings.countPlays = cpToggle.checked;
            savePlayerSettings();
            // A tile that started while it was off had its play skipped,
            // and one that goes on playing (or loops) fires no new `play`.
            if (playerSettings.countPlays) {
                for (const tracker of playTrackers.values()) {
                    if (!tracker.playing() || tracker.addPlaySent) continue;
                    tracker.addPlaySent = true;
                    sceneAddPlay(tracker.sceneId);
                }
            }
        });
        cpRow.append(cpText, cpToggle);

        // Auto Next row: Off or a turn length, as a segmented control.
        const autoRow = document.createElement('div');
        autoRow.className = 'mv-settings-dp-row mv-settings-auto-row';
        const autoText = document.createElement('div');
        autoText.className = 'mv-settings-dp-text';
        const autoLabel = document.createElement('span');
        autoLabel.className = 'mv-settings-dp-label';
        autoLabel.textContent = 'Auto';
        const autoDesc = document.createElement('span');
        autoDesc.className = 'mv-settings-dp-desc';
        autoDesc.textContent = 'Moving tiles go on to their next scene after this much play. Your picks and image clips stay. Also in the top bar.';
        autoText.append(autoLabel, autoDesc);
        const autoSeg = document.createElement('div');
        autoSeg.className = 'mv-menu-mode mv-settings-seg';
        AUTO_CHOICES.forEach(n => {
            const b = document.createElement('button');
            b.className = 'mv-menu-mode-btn' + (playerSettings.autoNext === n ? ' active' : '');
            b.textContent = autoChoiceLabel(n);
            b.dataset.autoNext = n;
            b.addEventListener('click', () => setAutoNext(n));
            autoSeg.appendChild(b);
        });
        autoRow.append(autoText, autoSeg);

        // Videos at once over HTTP/1.1 (see videoCap). Only where it
        // applies, and while lifted, so it can be put back.
        let capRow = null;
        if (overHttp1() || playerSettings.noVideoLimit) {
            capRow = document.createElement('div');
            capRow.className = 'mv-settings-dp-row mv-settings-auto-row mv-settings-cap-row';
            const capText = document.createElement('div');
            capText.className = 'mv-settings-dp-text';
            const capLabel = document.createElement('span');
            capLabel.className = 'mv-settings-dp-label';
            capLabel.textContent = 'Videos at Once over HTTP/1.1';
            const capDesc = document.createElement('span');
            capDesc.className = 'mv-settings-dp-desc';
            capDesc.textContent = "Only lift this if you've raised your browser's connection limit.";
            capText.append(capLabel, capDesc);
            const capSeg = document.createElement('div');
            capSeg.className = 'mv-menu-mode mv-settings-seg';
            for (const [lift, words] of [[false, `${HTTP1_VIDEOS} (browser default)`], [true, 'No limit']]) {
                const b = document.createElement('button');
                b.className = 'mv-menu-mode-btn' + (playerSettings.noVideoLimit === lift ? ' active' : '');
                b.textContent = words;
                b.dataset.noVideoLimit = String(lift);
                b.addEventListener('click', () => {
                    playerSettings.noVideoLimit = lift;
                    savePlayerSettings();
                    capSeg.querySelectorAll('.mv-menu-mode-btn').forEach(x => x.classList.toggle('active', x === b));
                    balanceStreams();
                });
                capSeg.appendChild(b);
            }
            capRow.append(capText, capSeg);
        }

        // Saved A/B loops row. Loops are deliberate work with no expiry, so
        // there has to be one obvious place to wipe them all.
        const loopRow = document.createElement('div');
        loopRow.className = 'mv-settings-dp-row';
        const loopText = document.createElement('div');
        loopText.className = 'mv-settings-dp-text';
        const loopLbl = document.createElement('span');
        loopLbl.className = 'mv-settings-dp-label';
        loopLbl.textContent = 'Saved A/B Loops';
        const loopDesc = document.createElement('span');
        loopDesc.className = 'mv-settings-dp-desc';
        const describeLoops = () => {
            const n = loopCount();
            loopDesc.textContent = n
                ? `${n} loop${n > 1 ? 's' : ''} saved, one per tile. Mark a range on a tile with the loop button or the A/B shortcuts.`
                : 'No loops set. Mark a range on a tile with the loop button or the A/B shortcuts.';
        };
        describeLoops();
        loopText.append(loopLbl, loopDesc);
        const loopClearBtn = document.createElement('button');
        loopClearBtn.className = 'mv-keybind-btn';
        loopClearBtn.textContent = 'Clear All';
        loopClearBtn.disabled = loopCount() === 0;
        loopClearBtn.addEventListener('click', () => {
            clearAllLoops();
            document.querySelectorAll('.mv-cell').forEach(cell => {
                const video = cell.querySelector('video');
                if (video) applyLoopState(cell.dataset.sceneId, video);
            });
            describeLoops();
            loopClearBtn.disabled = true;
        });
        loopRow.append(loopText, loopClearBtn);

        // Collapsible section, chevron and all. Returns the <details> to append
        // and the body rows go into `.rows`.
        const makeSection = title => {
            const section = document.createElement('details');
            section.className = 'mv-settings-section';
            const summary = document.createElement('summary');
            summary.className = 'mv-settings-section-heading mv-section-summary';
            summary.textContent = title;
            const rows = document.createElement('div');
            rows.className = 'mv-section-rows';
            section.append(summary, rows);
            return { section, rows };
        };

        // Seeking section. The two modifier roles live here rather than in
        // Shortcuts because a binding holds one bare key and cannot carry a
        // modifier; the actions they modify are rebindable as usual.
        const { section: seekSection, rows: seekRows } = makeSection('Seeking');

        const addStepRow = (label, key, title) => {
            const row = document.createElement('div');
            row.className = 'mv-settings-qual-row';
            const lbl = document.createElement('label');
            lbl.textContent = label;
            lbl.title = title;
            const input = document.createElement('input');
            input.type = 'number';
            input.className = 'mv-seek-step-input';
            input.min = 0.25;
            input.max = SEEK_STEP_MAX;
            input.step = 0.25;
            input.value = playerSettings[key];
            input.title = title;
            input.addEventListener('change', () => {
                playerSettings[key] = clampStep(input.value, playerSettings[key]);
                input.value = playerSettings[key];
                savePlayerSettings();
            });
            row.append(lbl, input);
            seekRows.appendChild(row);
        };
        addStepRow('Seek step (seconds)', 'seekStep',
            'How far the wheel and the seek shortcuts move the playhead.');
        addStepRow('Fine step (seconds)', 'seekStepFine',
            'Step used while the fine modifier is held.');

        // Both roles read the same modifier keys, so they must not collide.
        const modSelects = {};
        const addModRow = (label, key, title) => {
            const row = document.createElement('div');
            row.className = 'mv-settings-qual-row';
            const lbl = document.createElement('label');
            lbl.textContent = label;
            lbl.title = title;
            const sel = document.createElement('select');
            sel.className = 'mv-quality-select';
            sel.title = title;
            SEEK_MODIFIERS.forEach(m => {
                const o = document.createElement('option');
                o.value = m.value;
                o.textContent = m.label + (m.value === 'ctrl' ? ' (fights browser zoom)' : '');
                if (m.value === playerSettings[key]) o.selected = true;
                sel.appendChild(o);
            });
            sel.addEventListener('change', () => {
                playerSettings[key] = sel.value;
                savePlayerSettings();
                syncModSelects();
            });
            modSelects[key] = sel;
            row.append(lbl, sel);
            seekRows.appendChild(row);
        };
        // Grey out the modifier the other role already owns, so the two can
        // never be set to the same key and race each other.
        function syncModSelects() {
            Object.entries(modSelects).forEach(([key, sel]) => {
                const otherKey = key === 'fineModifier' ? 'allCellsModifier' : 'fineModifier';
                const taken = playerSettings[otherKey];
                Array.from(sel.options).forEach(o => {
                    o.disabled = o.value !== 'none' && o.value === taken;
                });
            });
        }
        addModRow('Fine seek modifier', 'fineModifier',
            'Hold to use the fine step, and to scale down seekbar drag travel.');
        addModRow('All tiles modifier', 'allCellsModifier',
            'Hold to move every tile by the same amount instead of just the hovered one.');
        syncModSelects();

        // Quality section
        const { section: qualSection, rows: qualRows } = makeSection('Quality per Grid Size');
        const qualNote = document.createElement('div');
        qualNote.className = 'mv-settings-dp-desc';
        qualNote.textContent = "Applies to tiles on Stash's transcode: every tile with Direct Play off, and with it on, only a file your browser can't play.";
        qualRows.appendChild(qualNote);

        const selects = {};
        GRID_ROWS.forEach(({ key, label }) => {
            const row = document.createElement('div');
            row.className = 'mv-settings-qual-row';
            const lbl = document.createElement('label');
            lbl.textContent = label;
            const sel = document.createElement('select');
            sel.className = 'mv-quality-select';
            QUALITY_OPTIONS.forEach(opt => {
                const o = document.createElement('option');
                o.value = opt.value;
                o.textContent = opt.label;
                if (opt.value === playerSettings.quality[key]) o.selected = true;
                sel.appendChild(o);
            });
            sel.addEventListener('change', () => {
                playerSettings.quality[key] = sel.value;
                savePlayerSettings();
                applyQualityToAllCells();
            });
            selects[key] = sel;
            row.append(lbl, sel);
            qualRows.appendChild(row);
        });

        dpToggle.addEventListener('change', () => {
            playerSettings.directPlay = dpToggle.checked;
            savePlayerSettings();
            applyQualityToAllCells();
        });

        // Shortcuts section — collapsed by default (native <details>) to keep
        // the panel tidy; bind a keyboard key or mouse button per action.
        const { section: kbSection, rows: kbRows } = makeSection('Shortcuts');

        function renderKeybindRows() {
            kbRows.innerHTML = '';
            KEYBIND_ACTIONS.forEach(action => {
                const row = document.createElement('div');
                row.className = 'mv-settings-qual-row';
                const lbl = document.createElement('label');
                lbl.textContent = action.label;
                const btn = document.createElement('button');
                btn.className = 'mv-keybind-btn';
                btn.textContent = keyLabel(playerSettings.keybinds[action.id]);
                btn.title = 'Click to rebind. Backspace clears, Esc cancels.';
                btn.addEventListener('click', () => beginRebind(action, btn));
                row.append(lbl, btn);
                kbRows.appendChild(row);
            });
        }

        function beginRebind(action, btn) {
            if (keybindCaptureActive) return;
            keybindCaptureActive = true;
            btn.classList.add('capturing');
            btn.textContent = 'Press a key or mouse button…';

            // Assign `binding` to this action (or '' to clear), stealing it from
            // any other action that held it, then tear down capture and re-render.
            const finish = binding => {
                document.removeEventListener('keydown', onKey, true);
                document.removeEventListener('mousedown', onMouse, true);
                document.removeEventListener('contextmenu', swallow, true);
                keybindCaptureActive = false;
                btn.classList.remove('capturing');
                if (binding !== null) {
                    if (binding) {
                        KEYBIND_ACTIONS.forEach(a => {
                            if (a.id !== action.id && playerSettings.keybinds[a.id] === binding) {
                                playerSettings.keybinds[a.id] = '';
                            }
                        });
                    }
                    playerSettings.keybinds[action.id] = binding;
                    savePlayerSettings();
                }
                renderKeybindRows();
            };
            const swallow = ev => { ev.preventDefault(); ev.stopPropagation(); };
            const onKey = ev => {
                swallow(ev);
                if (ev.key === 'Escape') return finish(null);              // cancel
                if (ev.key === 'Backspace' || ev.key === 'Delete') return finish('');
                finish(normalizeKey(ev.key));
            };
            const onMouse = ev => {
                swallow(ev);
                // Left click cancels (lets you click away); any other button binds.
                if (ev.button === 0) return finish(null);
                finish('Mouse' + ev.button);
            };
            // Capture phase so we beat the global shortcut handlers to the input.
            document.addEventListener('keydown', onKey, true);
            document.addEventListener('mousedown', onMouse, true);
            document.addEventListener('contextmenu', swallow, true);
        }

        renderKeybindRows();

        // Accordion: opening one section closes the others, so the panel never
        // grows past a screen. Closing the others fires their own toggle, which
        // returns immediately because they are shut.
        const sections = [seekSection, qualSection, kbSection];
        sections.forEach(section => {
            section.addEventListener('toggle', () => {
                if (!section.open) return;
                sections.forEach(other => { if (other !== section) other.open = false; });
            });
        });

        card.append(header, dpRow, swRow, invRow, volRow, cpRow, autoRow, ...(capRow ? [capRow] : []), loopRow, seekSection, qualSection, kbSection);
        overlay.appendChild(card);
        overlay.addEventListener('click', e => { if (e.target === overlay) closeSettingsModal(); });
        document.body.appendChild(overlay);
    }

    function closeSettingsModal() {
        document.getElementById('mv-settings-modal')?.remove();
    }

    // �"?�"? Stream selection �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    // Scenes this browser couldn't play as they are on this page (sound over
    // a black tile, an error that says so, a direct stream that kept
    // failing; see toTranscode), and the codecs of the first two: they take
    // the transcode from then on, whatever Direct Play or the quality says. A
    // codec that showed a picture here is not held against the others, and
    // H.264 never is: Stash's label lags behind a file re-encoded in place,
    // so a failing "h264" is some other codec.
    const noPictureScenes = new Set();
    const noPictureCodecs = new Set();
    const pictureCodecs = new Set();
    function showsNoPicture(id) {
        const codec = scenes[id]?.codec;
        return noPictureScenes.has(sceneOf(id)) || (!!codec && noPictureCodecs.has(codec));
    }
    // A media error that says this browser can't decode the file, or can't
    // play it at all; anything else (the network) is worth another try.
    const cantPlayAsIs = code => code === MediaError.MEDIA_ERR_DECODE || code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED;
    function noteNoPicture(id, codecToo = true) {
        noPictureScenes.add(sceneOf(id));
        const codec = scenes[id]?.codec;
        if (codecToo && codec && codec !== 'h264' && !pictureCodecs.has(codec)) noPictureCodecs.add(codec);
    }

    function pickStream(id) {
        const s = scenes[id]?.streams;
        if (!s) return `/scene/${id}/stream`;
        const direct = s.direct || `/scene/${id}/stream`;
        const blind = showsNoPicture(id);

        if (playerSettings.directPlay && !blind) return direct;

        const count = queue.length;
        const gridKey = count <= 1 ? 1 : count <= 2 ? 2 : count <= 4 ? 4 : count <= 6 ? 6 : count <= 9 ? 9 : count <= 12 ? 12 : 16;
        let preferred = playerSettings.quality[gridKey] || 'webm720';

        if (preferred === 'direct') {
            if (!blind) return direct;
            preferred = DEFAULT_QUALITY[gridKey];
        }

        const res = preferred.replace(/^(webm|mp4)/, '');
        const exact = s[preferred] || s['webm' + res] || s['mp4' + res];
        if (exact) return exact;
        // Stash offers no transcode larger than the source, so a small clip
        // falls back to its original file. If this browser can't decode that
        // (HEVC in Chromium or Firefox on Linux: sound over a black tile),
        // take the transcode at the clip's own size, or the next smaller one.
        if (blind || !canPlayOriginal(scenes[id].codec)) {
            const [fmt, other] = preferred.startsWith('mp4') ? ['mp4', 'webm'] : ['webm', 'mp4'];
            if (s[fmt + 'Src'] || s[other + 'Src']) return s[fmt + 'Src'] || s[other + 'Src'];
            const sizes = ['1080', '720', '480', '360'];
            for (const r of sizes.slice(sizes.indexOf(res) + 1)) {
                if (s[fmt + r] || s[other + r]) return s[fmt + r] || s[other + r];
            }
        }
        return direct;
    }

    // Only HEVC is asked about: the transcode pipeline makes most of the
    // library HEVC, and it is the codec browsers decode only with hardware.
    const ORIGINAL_TYPES = { hevc: 'video/mp4; codecs="hvc1.1.6.L93.B0"' };
    function canPlayOriginal(codec) {
        const type = ORIGINAL_TYPES[codec];
        return !type || document.createElement('video').canPlayType(type) !== '';
    }

    // �"?�"? GraphQL �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    async function fetchSceneMeta(id) {
        try {
            const res = await fetch('/graphql', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: `query FindScene($id: ID!) {
                        findScene(id: $id) {
                            title
                            o_counter
                            files { path duration video_codec width height }
                            paths { screenshot }
                            sceneStreams { url mime_type label }
                        }
                    }`,
                    variables: { id: String(id) }
                })
            });
            const data = await res.json();
            const scene = data?.data?.findScene;
            // findScene answers null, without an error, for a scene that no
            // longer exists. Like a scene with no file it has nothing to play.
            if (scene === null && data?.data && !data.errors?.length) {
                scenes[id] = { id, title: String(id), streams: {}, noFile: true, missing: true };
                return;
            }
            if (!scene) return;
            let title = scene.title;
            if (!title) {
                const path = scene.files?.[0]?.path;
                title = path ? path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') : String(id);
            }
            scenes[id] = { id, title, oCount: scene.o_counter ?? 0, duration: scene.files?.[0]?.duration ?? null, codec: scene.files?.[0]?.video_codec ?? null, streams: parseStreams(scene.sceneStreams),
                           screenshot: scene.paths?.screenshot || null,
                           // The file's size, for the tile's shape before its video has loaded.
                           fileWidth: scene.files?.[0]?.width || 0, fileHeight: scene.files?.[0]?.height || 0,
                           noFile: Array.isArray(scene.files) && scene.files.length === 0 };
        } catch {
            if (!scenes[id]) scenes[id] = { id, title: String(id), streams: {} };
        }
    }

    async function loadSceneMeta(ids) {
        const keys = ids.filter(id => typeof id === 'string' && !isNoneKey(id));
        await Promise.all([...new Set(keys.map(sceneOf))].filter(id => !scenes[id])
            .map(id => isImageKey(id) ? fetchImageMeta(id) : fetchSceneMeta(id)));
        // A scene's second tile on: the same data, under the tile's key.
        for (const k of keys) if (k !== sceneOf(k) && scenes[sceneOf(k)]) scenes[k] = scenes[sceneOf(k)];
    }

    // Every tile showing this scene (or clip).
    const cellsOfScene = scene => [...document.querySelectorAll('#mv-grid > .mv-cell')].filter(c => sceneOf(c.dataset.sceneId) === scene);

    // An image's tile data, under its `image:<id>` key in `scenes`.
    async function fetchImageMeta(key) {
        const imageId = imageIdOf(key);
        const fallbackSrc = `/image/${encodeURIComponent(imageId)}/image`;
        try {
            const res = await fetch('/graphql', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: `query FindImage($id: ID!) {
                        findImage(id: $id) {
                            title
                            o_counter
                            paths { image }
                            visual_files {
                                __typename
                                ... on VideoFile { path width height video_codec }
                                ... on ImageFile { path width height }
                            }
                        }
                    }`,
                    variables: { id: imageId }
                })
            });
            const data = await res.json();
            const img = data?.data?.findImage;
            if (img === null && data?.data && !data.errors?.length) {
                scenes[key] = { id: key, image: true, title: imageId, noFile: true, missing: true };
                return;
            }
            if (!img) return;
            const file = img.visual_files?.[0];
            let title = img.title;
            if (!title) title = file?.path ? file.path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') : imageId;
            scenes[key] = {
                id: key, image: true, title, oCount: img.o_counter ?? 0,
                src: img.paths?.image || fallbackSrc,
                width: file?.width || 0, height: file?.height || 0,
                // Stash's own rule: a clip plays in a <video>, except a GIF,
                // which an <img> animates and loops by itself.
                asVideo: file?.__typename === 'VideoFile' && file.video_codec !== 'gif',
                noFile: !file,
            };
        } catch {
            // Nothing cached: whether it is a video or a GIF is unknown, so
            // its tile guesses and asks again (see buildImageCell).
        }
    }

    // A clip tile built without its lookup asks again, a few times, and
    // fills in its title and O count. Its media found its own way.
    function retryImageMeta(key, cell, tries = 0) {
        setTimeout(async () => {
            if (!cell.isConnected || scenes[key]) return;
            await fetchImageMeta(key);
            const meta = scenes[key];
            if (!meta) { if (tries < 4) retryImageMeta(key, cell, tries + 1); return; }
            const titleEl = cell.querySelector('.mv-cell-title');
            if (titleEl && meta.title) titleEl.textContent = meta.title;
            const count = cell.querySelector('.mv-o-btn span');
            if (count) count.textContent = meta.oCount ?? 0;
        }, 3000 * (tries + 1));
    }

    async function incrementO(id) {
        if (scenes[id]?.noFile) return;
        const image = isImageKey(id);
        const field = image ? 'imageIncrementO' : 'sceneIncrementO';
        try {
            const res = await fetch('/graphql', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: `mutation IncrementO($id: ID!) { ${field}(id: $id) }`,
                    variables: { id: image ? imageIdOf(id) : sceneOf(id) }
                })
            });
            const data = await res.json();
            const newCount = data?.data?.[field];
            if (newCount != null && scenes[id]) {
                scenes[id].oCount = newCount;
                for (const c of cellsOfScene(sceneOf(id))) {
                    const btn = c.querySelector('.mv-o-btn span');
                    if (btn) btn.textContent = newCount;
                }
            }
        } catch {}
    }

    // O All. A scene's O goes in at a time of our own: Stash keeps O times
    // in UTC to the second (as "2026-11-25T21:57:21Z") and sceneDeleteO
    // with a time deletes one O at exactly that time, so Undo takes back
    // that O and not just the latest. A clip's O is a plain count: Undo
    // takes one off.
    async function incrementAllO() {
        const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
        // One O a scene, however many tiles show it.
        const ids = queue.filter((id, i) => !scenes[id]?.noFile && !isNoneKey(id) && queue.findIndex(k => sceneOf(k) === sceneOf(id)) === i);
        const added = await Promise.all(ids.map(id => changeO(id, at, 1)));
        const done = ids.filter((id, i) => added[i].ok);
        if (!done.length) return;
        const clips = done.filter(isImageKey).length, sceneCount = done.length - clips;
        const what = [
            sceneCount ? `${sceneCount} scene${sceneCount === 1 ? '' : 's'}` : '',
            clips ? `${clips} clip${clips === 1 ? '' : 's'}` : '',
        ].filter(Boolean).join(' and ');
        showUndo(`O counted on ${what}.`, async () => {
            const back = await takeBackOs(done, at);
            const ok = back.filter(b => b.ok).length;
            const gone = back.filter(b => b.gone).length;
            if (ok === done.length) return 'Those Os are taken back.';
            if (!ok && !gone) return UNDO_FAILED;
            const parts = [`${ok} of ${done.length} Os taken back.`];
            if (gone) parts.push(gone === 1 ? 'One was already gone.' : `${gone} were already gone.`);
            if (done.length - ok - gone) parts.push('Stash did not answer for the rest.');
            return parts.join(' ');
        });
    }

    // Undo for O All. What each has now comes first, in one request: an O
    // taken off in Stash since is reported gone and left, rather than
    // taking another in its place. A clip's O has no time, so for a clip
    // that is all that can be told: whether it has one to take.
    async function takeBackOs(ids, at) {
        const fields = ids.map((id, i) => isImageKey(id)
            ? `n${i}: findImage(id: "${imageIdOf(id)}") { o_counter }`
            : `n${i}: findScene(id: "${sceneOf(id)}") { o_history }`);
        let now = null;
        try {
            const res = await fetch('/graphql', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query: `{ ${fields.join(' ')} }` })
            });
            now = (await res.json())?.data || null;
        } catch {}
        if (!now) return ids.map(() => ({ ok: false }));
        return Promise.all(ids.map((id, i) => {
            const it = now['n' + i];
            const has = isImageKey(id) ? it?.o_counter
                : (it?.o_history || []).filter(t => Date.parse(t) === Date.parse(at)).length;
            if (has > 0) return changeO(id, at, -1, has);
            const count = isImageKey(id) ? it?.o_counter : it?.o_history?.length;
            if (typeof count === 'number') showOCount(id, count);   // as Stash has it now
            return { ok: false, gone: true };
        }));
    }

    function showOCount(id, count) {
        if (scenes[id]) scenes[id].oCount = count;
        for (const c of cellsOfScene(sceneOf(id))) {
            const span = c.querySelector('.mv-o-btn span');
            if (span) span.textContent = count;
        }
    }

    // One O on (by 1) or off (by -1), at time `at`. `ok`: Stash took it.
    // Taking one off counts only if one went: fewer Os at our time in the
    // scene's history than `had`, or a clip's count below `had`. `gone`:
    // Stash answered, but there was no such O to take.
    async function changeO(id, at, by, had) {
        const image = isImageKey(id);
        const field = image ? (by > 0 ? 'imageIncrementO' : 'imageDecrementO') : (by > 0 ? 'sceneAddO' : 'sceneDeleteO');
        const query = image
            ? `mutation($id: ID!) { ${field}(id: $id) }`
            : `mutation($id: ID!, $times: [Timestamp!]) { ${field}(id: $id, times: $times) { count history } }`;
        let value;
        try {
            const res = await fetch('/graphql', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query, variables: image ? { id: imageIdOf(id) } : { id: sceneOf(id), times: [at] } })
            });
            value = (await res.json())?.data?.[field];
        } catch { return { ok: false }; }
        const count = image ? value : value?.count;
        if (typeof count !== 'number') return { ok: false };
        showOCount(id, count);
        // How many Os the scene has at our time.
        const atOurs = () => (value.history || []).filter(t => Date.parse(t) === Date.parse(at)).length;
        if (by > 0) return { ok: true };
        const went = image ? count < had : atOurs() < had;
        return went ? { ok: true } : { ok: false, gone: true };
    }

    // ── Play tracking ───────────────────────────────────────────────────────
    // Records plays to Stash so multiview-watched scenes appear in history and
    // contribute to play_count / play_duration like the native player does.

    const playTrackers = new Map(); // video element → tracker
    // Play time is the scene's: its clock runs while any of its tiles plays,
    // so two tiles of one scene don't count it twice. And a scene counts one
    // play per page load, however many tiles it has.
    const sceneClocks = new Map(); // scene id → { running: Set of videos, since, accumulated, tiles }
    const scenesPlayed = new Set();
    let activityFlushTimer = null;
    const ACTIVITY_FLUSH_MS = 10000;

    function sceneAddPlay(id) {
        if (!playerSettings.countPlays || scenesPlayed.has(sceneOf(id))) return;
        scenesPlayed.add(sceneOf(id));
        fetch('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                query: `mutation AddPlay($id: ID!, $times: [Timestamp!]) { sceneAddPlay(id: $id, times: $times) { count } }`,
                variables: { id: sceneOf(id), times: [new Date().toISOString()] }
            })
        }).catch(() => {});
    }

    function sceneSaveActivity(id, playDuration) {
        if (!playerSettings.countPlays) return;
        fetch('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // resume_time omitted: looping/auto-advancing multiview cells have
            // no meaningful resume position.
            body: JSON.stringify({
                query: `mutation SaveActivity($id: ID!, $playDuration: Float) { sceneSaveActivity(id: $id, playDuration: $playDuration) }`,
                variables: { id: sceneOf(id), playDuration }
            })
        }).catch(() => {});
    }

    function accumulatePlay(clock) {
        if (clock.since != null) {
            const now = performance.now();
            clock.accumulated += (now - clock.since) / 1000;
            clock.since = now;
        }
    }

    function flushClock(sceneId, clock) {
        accumulatePlay(clock);
        // Time played while counting was off is never sent later.
        if (!playerSettings.countPlays) { clock.accumulated = 0; return; }
        if (clock.accumulated >= 1) {
            sceneSaveActivity(sceneId, clock.accumulated);
            clock.accumulated = 0;
        }
    }

    function flushAllTrackers() {
        for (const [sceneId, clock] of sceneClocks) flushClock(sceneId, clock);
    }

    function setupPlayTracking(id, video) {
        const sceneId = sceneOf(id);
        let clock = sceneClocks.get(sceneId);
        if (!clock) sceneClocks.set(sceneId, clock = { running: new Set(), since: null, accumulated: 0, tiles: 0 });
        clock.tiles++;
        const tracker = { sceneId: id, clock, addPlaySent: false, playing: () => clock.running.has(video) };
        playTrackers.set(video, tracker);

        // The clock runs only while it plays: from `play` (or `playing` after
        // a stall) to `pause`, `ended`, a stall (`waiting`), an error, or its
        // stream going (`emptied`). An error needs its own stop: Firefox
        // doesn't pause on one, so a tile that froze on it would go on
        // counting.
        const start = () => {
            if (playTrackers.get(video) !== tracker || clock.running.has(video)) return;
            if (!clock.running.size) clock.since = performance.now();
            clock.running.add(video);
        };
        const stop = () => {
            if (!clock.running.delete(video) || clock.running.size) return;
            accumulatePlay(clock);
            clock.since = null;
        };
        tracker.stop = stop;
        video.addEventListener('play', () => {
            start();
            if (!tracker.addPlaySent && playerSettings.countPlays) {
                tracker.addPlaySent = true;
                sceneAddPlay(id);
            }
        });
        video.addEventListener('playing', start);
        video.addEventListener('pause', stop);
        video.addEventListener('ended', stop);
        video.addEventListener('waiting', stop);
        video.addEventListener('error', stop);
        video.addEventListener('emptied', stop);

        if (!activityFlushTimer) {
            activityFlushTimer = setInterval(flushAllTrackers, ACTIVITY_FLUSH_MS);
        }
    }

    function teardownPlayTracking(video) {
        const tracker = playTrackers.get(video);
        if (!tracker) return;
        const { clock } = tracker, sceneId = sceneOf(tracker.sceneId);
        tracker.stop();
        flushClock(sceneId, clock);
        playTrackers.delete(video);
        if (--clock.tiles <= 0 && sceneClocks.get(sceneId) === clock) sceneClocks.delete(sceneId);
        if (playTrackers.size === 0 && activityFlushTimer) {
            clearInterval(activityFlushTimer);
            activityFlushTimer = null;
        }
    }

    // ── Resume position ────────────────────────────────────────────────────
    // Per-scene playback position persisted to localStorage so a reload
    // resumes where you left off. In-memory map + a single interval that
    // snapshots all cells every PROGRESS_SAVE_INTERVAL_MS; localStorage is
    // written at most once per tick (plus an immediate flush on pagehide /
    // visibility-hidden). Following cells are excluded by design —
    // their position has no meaning across reloads. TTL-pruned at 7 days.
    let progressMap = null;
    let progressMapDirty = false;
    let progressSaveTimer = null;

    function ensureProgressMap() {
        if (progressMap !== null) return progressMap;
        try {
            progressMap = JSON.parse(localStorage.getItem(PROGRESS_KEY) || '{}');
            const now = Date.now();
            for (const k of Object.keys(progressMap)) {
                if (!progressMap[k] || now - (progressMap[k].u || 0) > PROGRESS_MAX_AGE_MS) {
                    delete progressMap[k];
                    progressMapDirty = true;
                }
            }
            if (progressMapDirty) flushProgressMap();
        } catch {
            progressMap = {};
        }
        return progressMap;
    }

    function flushProgressMap() {
        if (!progressMapDirty || progressMap === null) return;
        try {
            localStorage.setItem(PROGRESS_KEY, JSON.stringify(progressMap));
            progressMapDirty = false;
        } catch {}
    }

    function getResumeTime(id) {
        return ensureProgressMap()[tileStoreKey(id)]?.t || 0;
    }

    function setResumeTime(id, t) {
        if (!(t >= PROGRESS_MIN_SAVE)) return;
        const map = ensureProgressMap();
        map[tileStoreKey(id)] = { t, u: Date.now() };
        progressMapDirty = true;
    }

    function clearResumeTime(id) {
        const map = ensureProgressMap();
        const key = tileStoreKey(id);
        // `delete` returns true even for an absent key, so check presence to
        // avoid marking the map dirty (and re-writing localStorage) for no-ops.
        if (key in map) { delete map[key]; progressMapDirty = true; }
    }

    // ── A loop and a place for each tile ───────────────────────────────────
    // Loops and resume places are kept under the scene's id for the first
    // tile of a scene that stays, and `<id>~<n>` for its n-th, counted in
    // wall order, so a loop set before a scene could be on two tiles is the
    // first one's, and a reload finds each tile's own. Tile keys don't
    // change while the page is open, so when the count does (a swap, a tile
    // of the scene removed, added, kept or set following), the loops and
    // places move to the tiles' new counts: carryTileStores, after each.
    let storeKeysSeen = new Map();   // tile key -> where its loop and place were kept, as of the last carry

    function storeKeysNow() {
        const out = new Map(), count = new Map();
        for (const k of queue) {
            if (typeof k !== 'string' || isImageKey(k) || isNoneKey(k) || filterBackedCells.has(k)) continue;
            const s = sceneOf(k);
            const n = (count.get(s) || 0) + 1;
            count.set(s, n);
            out.set(k, copyKey(s, n));
        }
        return out;
    }

    // A tile just taken off is still found where it was until the next carry.
    function tileStoreKey(id) {
        id = String(id);
        return storeKeysNow().get(id) || storeKeysSeen.get(id) || id;
    }

    function carryTileStores() {
        const now = storeKeysNow();
        const moves = [];
        for (const [k, to] of now) {
            const from = storeKeysSeen.get(k);
            if (from && from !== to) moves.push([from, to]);
        }
        storeKeysSeen = now;
        if (!moves.length) return;
        // All read before any is written: two tiles can trade places. A tile
        // with none clears its new count, or another's would stand there.
        for (const [map, saved] of [[ensureLoopMap(), saveLoopMap], [ensureProgressMap(), () => { progressMapDirty = true; }]]) {
            const vals = moves.map(([from]) => map[from]);
            for (const [from] of moves) delete map[from];
            moves.forEach(([, to], i) => { if (vals[i]) map[to] = vals[i]; else delete map[to]; });
            saved();
        }
    }

    // For a remote driving this page (the multiview-wall service, over the
    // DevTools protocol): where a particular scene's tile starts the next
    // time one is made for it, as a resume position does. t seconds in, or
    // 0 for the top.
    window.multiViewStartAt = (id, t) => {
        // Under PROGRESS_MIN_SAVE a resume position isn't kept, so that is
        // the top too (rather than leaving an older position standing).
        if (t >= PROGRESS_MIN_SAVE) setResumeTime(id, t); else clearResumeTime(id);
        flushProgressMap();
        return true;
    };

    // Where a new tile for a scene starts: at A of its loop (inside a loop,
    // "where I left off" means nothing), else where it was left off (never
    // for a filter slot), unless that is at or past the end (the scene
    // re-encoded shorter, or saved right at the end): then the top, rather
    // than a ?start= past the end of the file.
    function startTimeFor(id, isFilterBacked) {
        const loop = isFilterBacked ? null : getLoop(id);
        if (loop) return loop.a;
        let t = isFilterBacked ? 0 : getResumeTime(id);
        const dur = scenes[id]?.duration;
        if (t > 0 && dur && t > dur - PROGRESS_END_MARGIN) {
            t = 0;
            clearResumeTime(id);
        }
        return t;
    }

    // ── Five videos at once over HTTP/1.1 ──────────────────────────────────
    // Over HTTP/1.1 a browser opens at most 6 connections to a server,
    // shared by all its tabs, and a <video> holds one for as long as it
    // loads. Past 6 the other tiles' streams never start, and nothing else
    // on the page reaches Stash: Next, Add and More of wait with them. So
    // there at most 5 videos load at once, the tiles' and the hidden ones
    // got ready ahead (multiViewPreload, Auto Next) together, which keeps a
    // connection for the rest. The other tiles show their screenshot and
    // wait their turn, in the wall's order; a click (a tap) on one plays it
    // in place of the tile that started last. Over HTTP/2 or 3 one
    // connection carries them all, and nothing waits. Image tiles don't
    // count: a GIF loads once, and a clip is a short file that loads whole.
    const HTTP1_VIDEOS = 5;
    const MORE_TILES_URL = 'https://github.com/ordureconnoisseur/stash-multiview#more-than-5-tiles';
    const WAIT_NOTE = `Waiting: your browser plays ${HTTP1_VIDEOS} videos at once from Stash.`;
    const WAIT_TITLE = 'Click to play this one now, in place of the tile that started last';
    const CAP_NOTE_MS = 30000;
    const BALANCE_MS = 1000;
    let pageProtocol = '';   // 'h1' or 'multi', once the browser has said
    let streamTurns = 0;     // turns given so far, so the last started is known
    let capNoteShown = false;

    // Whether the page talks to Stash over HTTP/1.1, as the browser says it
    // fetched the page or, failing that, one of the page's own requests
    // (Chromium says nothing for a page from its cache; a GraphQL call is
    // never cached). Not said yet: plain http is HTTP/1.1, and https most
    // likely a proxy that speaks HTTP/2. Stash's own https is HTTP/1.1: the
    // first request that says so turns the limit on.
    function overHttp1() {
        if (!pageProtocol) {
            const own = location.origin + '/';
            const entries = [...(performance.getEntriesByType?.('navigation') || []), ...(performance.getEntriesByType?.('resource') || [])];
            for (const e of entries) {
                const p = e.name.startsWith(own) ? e.nextHopProtocol || '' : '';
                pageProtocol = /^http\/1/i.test(p) ? 'h1' : /^(h2|h3|hq|quic)/i.test(p) ? 'multi' : '';
                if (pageProtocol) break;
            }
        }
        return pageProtocol ? pageProtocol === 'h1' : location.protocol === 'http:';
    }

    function videoCap() {
        return playerSettings.noVideoLimit || !overHttp1() ? Infinity : HTTP1_VIDEOS;
    }

    // Videos loading from Stash now, each holding a connection: a tile's
    // from when it is given its turn (its stream starts a moment later, see
    // STREAM_STAGGER_MS) until it goes or waits again, a crossfade's old one
    // until it has faded; a hidden one while it has a source.
    function videosLoading() {
        let n = 0;
        for (const v of document.getElementsByTagName('video')) {
            if (v._mvImage) continue;
            if (v._mvTile ? v._mvTurn > 0 : !!v.getAttribute('src')) n++;
        }
        return n;
    }

    const waitingCells = () => [...document.querySelectorAll('#mv-grid > .mv-cell.mv-waiting')];
    const screenshotOf = id => scenes[id]?.screenshot || `/scene/${encodeURIComponent(sceneOf(id))}/screenshot`;

    // One video less: a hidden one first (it is only ahead of time), else
    // the tile that started last waits. False when there is none.
    function freeOneTurn() {
        const [auto] = autoWarm.keys();
        if (auto !== undefined) { dropAutoWarm(auto); return true; }
        if (warm) { dropWarm(); return true; }
        let last = null, lastTurn = 0;
        for (const cell of document.querySelectorAll('#mv-grid > .mv-cell')) {
            const turn = cell.querySelector(':scope > video')?._mvTurn || 0;
            if (turn > lastTurn && cell._mvWait) { last = cell; lastTurn = turn; }
        }
        if (!last) return false;
        last._mvWait();
        return true;
    }

    // Waiting tiles get their turn while there is room, first in the wall's
    // order and ahead of hidden videos; the last started give theirs back
    // while there are too many (the limit back on, or the page found to be
    // on HTTP/1.1 after all).
    let balanceQueued = false;
    function balanceStreams() {
        balanceQueued = false;
        const cap = videoCap();
        let open = videosLoading();
        const waiting = waitingCells();
        while (waiting.length > cap - open && (autoWarm.size || warm)) { freeOneTurn(); open--; }
        let delay = 0;
        for (const cell of waiting) {
            if (open >= cap) break;
            cell._mvGo(delay);
            delay += STREAM_STAGGER_MS;
            open++;
        }
        while (open > cap && freeOneTurn()) open--;
        if (!waitingCells().length) closeCapNote();
    }
    const queueBalance = () => {
        if (balanceQueued) return;
        balanceQueued = true;
        setTimeout(balanceStreams, 0);
    };

    // A waiting tile asked for: it plays now, and the tile that started
    // last waits in its place.
    function playInstead(cell) {
        if (!cell.classList.contains('mv-waiting')) return;
        if (videosLoading() >= videoCap() && !freeOneTurn()) return;
        cell._mvGo();
    }

    // The wall's notes (this one, and Direct Play's), one under another
    // under the top bar.
    function noteStack() {
        let stack = document.getElementById('mv-notes');
        if (!stack) {
            stack = document.createElement('div');
            stack.id = 'mv-notes';
            document.body.appendChild(stack);
        }
        return stack;
    }

    // A note's close button, and its timer: the pointer on it holds it, as
    // on Undo's.
    function noteParts(note, close) {
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'mv-undo-close';
        x.title = 'Close';
        x.setAttribute('aria-label', 'Close');
        x.textContent = '\u00d7';
        x.addEventListener('click', close);
        let timer = setTimeout(close, CAP_NOTE_MS);
        note.addEventListener('mouseenter', () => clearTimeout(timer));
        note.addEventListener('mouseleave', () => { clearTimeout(timer); timer = setTimeout(close, CAP_NOTE_MS / 3); });
        return x;
    }

    // Said once, on the first wall after 3.17 switched Direct Play on for
    // someone who had "off" saved (see loadPlayerSettings), with the way
    // back for anyone who had turned it off on purpose.
    function showDirectPlayNote() {
        const note = document.createElement('div');
        note.id = 'mv-dp-note';
        note.className = 'mv-wall-note';
        note.setAttribute('role', 'status');
        const msg = document.createElement('span');
        msg.textContent = 'Direct Play is on now: your files play as they are, and one your browser can\'t play goes to Stash\'s transcode by itself. ';
        const off = document.createElement('button');
        off.type = 'button';
        off.className = 'mv-note-link';
        off.textContent = 'Turn it off';
        const close = () => note.remove();
        off.addEventListener('click', () => {
            playerSettings.directPlay = false;
            savePlayerSettings();
            applyQualityToAllCells();
            msg.textContent = 'Direct Play is off: every tile uses Stash\'s transcode. Settings can turn it back on.';
            setTimeout(close, 6000);
        });
        msg.append(off);
        note.append(msg, noteParts(note, close));
        noteStack().appendChild(note);
    }

    // Said once a page, when a tile first has to wait.
    function showCapNote() {
        if (capNoteShown) return;
        capNoteShown = true;
        const note = document.createElement('div');
        note.id = 'mv-cap-note';
        note.className = 'mv-wall-note';
        note.setAttribute('role', 'status');
        const msg = document.createElement('span');
        msg.textContent = `Your browser plays ${HTTP1_VIDEOS} videos at once from Stash over HTTP/1.1. To play up to ${MAX_TILES}, open Stash through a proxy that speaks HTTP/2. `;
        const more = document.createElement('a');
        more.href = MORE_TILES_URL;
        more.target = '_blank';
        more.rel = 'noopener';
        more.textContent = 'Learn more';
        msg.append(more);
        note.append(msg, noteParts(note, closeCapNote));
        noteStack().appendChild(note);
    }

    function closeCapNote() {
        document.getElementById('mv-cap-note')?.remove();
    }

    // ── A scene got ready ahead ────────────────────────────────────────────
    // For a remote that knows what comes next (the multiview-wall service's
    // binge, one scene at a time): window.multiViewPreload(id, t) opens that
    // scene's stream now, t seconds in, in a hidden paused video. The next
    // tile made for it takes that video over when it would open the same
    // stream at the same place, so it starts at once instead of waiting for
    // a transcode to start. One at a time; a new call replaces it, and
    // multiViewPreload(null) drops it.
    let warm = null;      // { id, t, key, video, timer, home }
    const WARM_RATE = 0.0625;   // the slowest a <video> plays
    // Crept on further than this when taken over, it goes back (takeWarm).
    const WARM_DRIFT_S = 0.5;
    // Not asked for again in this long (the same multiViewPreload call),
    // it is dropped: the remote has stopped wanting it (it crashed, or moved
    // on without saying), and its stream holds a transcode open.
    const WARM_LIFE_MS = 2 * 60 * 1000;
    let warmCalls = 0;
    const warmKey = (src, t) => src + '|' + t;

    const warmLife = v => setTimeout(() => { if (warm?.video === v) dropWarm(); }, WARM_LIFE_MS);

    // Whether t, in the video's own time, is in these ranges (its buffered
    // or seekable).
    function within(ranges, t) {
        for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= t + 0.1 && t <= ranges.end(i)) return true;
        return false;
    }

    function dropWarm() {
        if (!warm) return;
        const v = warm.video;
        clearTimeout(warm.timer);
        warm = null;
        discardWarmVideo(v);
    }

    function discardWarmVideo(v) {
        v._mvWarm = false;
        try { v.pause(); v.removeAttribute('src'); v.load(); } catch {}
        v.remove();
        // Its connection is free for a waiting tile.
        queueBalance();
    }

    // A hidden video opening scene `id`'s `src` at `start`: { video, home },
    // home being where it was asked for in the video's own time, the time
    // base the player uses for it (see effectivePlayhead): a ?start= stream
    // counts from its start.
    function openWarmVideo(id, src, start, onError) {
        const v = document.createElement('video');
        v._mvWarm = true;
        v.muted = true;
        v.playsInline = true;
        v.disablePictureInPicture = true;
        v.preload = 'auto';
        // Out of sight but in the page, so its first frame is decoded too.
        v.style.cssText = 'position:fixed;left:0;top:0;width:16px;height:9px;opacity:0;pointer-events:none;z-index:-1';
        let home = start;
        if (start > 0 && isTranscodeUrl(src)) {
            v.src = withStart(src, start);
            home = 0;
        } else {
            v.src = src;
            if (start > 0) v.addEventListener('loadedmetadata', () => { try { v.currentTime = start; } catch {} }, { once: true });
        }
        v.addEventListener('error', () => {
            if (!v._mvWarm) return;
            // A file this browser can't play as it is: its tile starts on
            // the transcode (see toTranscode).
            if (cantPlayAsIs(v.error?.code) && !isTranscodeUrl(src)) noteNoPicture(id);
            onError();
        }, { once: true });
        // Kept creeping forward rather than paused: the browser closes a
        // paused video's stream after some seconds of not reading it, and a
        // transcode can't carry on from where it stopped, so the tile would
        // wait for a new one. At 1/16 speed it moves on a few seconds a
        // minute, and the stream stays open.
        v.addEventListener('canplay', () => {
            if (!v._mvWarm) return;
            v.playbackRate = WARM_RATE;
            v.play().catch(() => {});
        }, { once: true });
        document.body.appendChild(v);
        return { video: v, home };
    }

    // A ready video, made a tile's.
    function adoptWarmVideo(v, home) {
        v._mvWarm = false;
        // Paused, so the tile's own play() gives the events a new video
        // gives: `play` (the play count), then `playing`, or `waiting` (stall
        // recovery) if it stalled while it waited.
        v.pause();
        // Crept on while it waited (a few seconds a minute): back to where
        // it was asked for, if that is still buffered and the browser can
        // seek there (as jumpToLoopStart asks). If not, on from here rather
        // than a new stream.
        if (v.currentTime - home > WARM_DRIFT_S && within(v.buffered, home) && within(v.seekable, home)) {
            try { v.currentTime = home; } catch {}
        }
        v.removeAttribute('style');
        v.preload = 'auto';
        v.defaultPlaybackRate = 1;
        v.playbackRate = 1;
        return v;
    }

    // The ready video for this tile, if it is the same stream and place; any
    // other is dropped, since this tile is what it was got ready for.
    function takeWarm(id, src, t) {
        if (!warm) return null;
        if (warm.id !== id || warm.key !== warmKey(src, t) || warm.video.error) {
            if (warm.id === id) dropWarm();
            return null;
        }
        const v = warm.video;
        const home = warm.home;
        clearTimeout(warm.timer);
        warm = null;
        return adoptWarmVideo(v, home);
    }

    window.multiViewPreload = async (id, t = 0) => {
        const call = ++warmCalls;
        if (id === null || id === undefined) { dropWarm(); return true; }
        id = String(id);
        const asked = Number(t) || 0;
        const onWall = () => [...document.querySelectorAll('.mv-cell')].some(c => c.dataset.sceneId === id);
        // Where its tile starts, as a resume position does. Not while a tile
        // for it is up (that one's own position stands), and not again for
        // the same ask (a remote asks every second or so while it wants it).
        if (!onWall() && !(warm?.id === id && warm.t === asked)) window.multiViewStartAt(id, t);
        await loadSceneMeta([id]);
        if (call !== warmCalls) return false;
        // Already on the wall (it went up meanwhile), or nothing to play.
        if (onWall() || scenes[id]?.noFile) { dropWarm(); return false; }
        const src = pickStream(id);
        const start = startTimeFor(id, filterBackedCells.has(id));
        if (warm?.id === id && warm.key === warmKey(src, start) && !warm.video.error) {
            // Still wanted: it lives on, as what was asked for now (another t
            // can be the same stream: under 5 s is the top, a loop starts at
            // its A).
            warm.t = asked;
            clearTimeout(warm.timer);
            warm.timer = warmLife(warm.video);
            return true;
        }
        dropWarm();
        // The scene a tile picked ahead for Auto Next is the same video.
        if (autoWarm.has(id)) dropAutoWarm(id);
        // No room for it over HTTP/1.1 (see videoCap): its tile starts
        // from nothing when it comes.
        if (videosLoading() >= videoCap()) return false;
        const { video: v, home } = openWarmVideo(id, src, start, () => { if (warm?.video === v) dropWarm(); });
        warm = { id, t: asked, key: warmKey(src, start), video: v, timer: warmLife(v), home };
        return true;
    };
    // What is ready: { id, t } as asked for (t as given), and how far its
    // video got (readyState), or null.
    window.multiViewPreloaded = () => warm && { id: warm.id, t: warm.t, ready: warm.video.readyState };

    // ── Crossfade ─────────────────────────────────────────────────────────
    // For a remote showing one scene at a time (the multiview-wall service's
    // binge): with window.multiViewCrossfade = ms, a scene that replaces the
    // only one on the wall comes in underneath it, and the old one, moved to
    // a layer in the new tile over its picture, plays on until the new one
    // has put a frame on screen, then fades out over ms, its sound with it.
    // So no cut, and no black tile with a spinner while the new one loads.
    // The layer sits under the new tile's controls and is its size whatever
    // the layout does (see .mv-leaving). Unset or 0: a cut.
    const FADE_WAIT_MS = 8000;   // the longest the old one waits for a new one's picture
    // The old video's events that would act for its tile, which is gone:
    // stall recovery, the A/B loop, the full scene after a partial pass, a
    // filter tile moving on. `play` and `pause` still get through, for the
    // play count and the Play/Pause All button. So at its end it stops on
    // its last frame.
    const LEAVING_BLOCKED = ['abort', 'canplay', 'canplaythrough', 'durationchange', 'emptied', 'ended',
        'error', 'loadeddata', 'loadedmetadata', 'loadstart', 'playing', 'progress', 'ratechange', 'seeked',
        'seeking', 'stalled', 'suspend', 'timeupdate', 'volumechange', 'waiting'];
    let leaving = null;          // { el, video, id, ms, incoming, started, cap, done, raf, gain }

    function crossfadeMs() {
        const n = Number(window.multiViewCrossfade);
        return n > 0 ? Math.min(n, 5000) : 0;
    }

    function finishLeaving() {
        if (!leaving) return;
        const l = leaving;
        leaving = null;
        clearTimeout(l.cap);
        clearTimeout(l.done);
        cancelAnimationFrame(l.raf);
        teardownPlayTracking(l.video);
        l.video._mvCleanup?.();
        if (l.gain) try { l.gain.disconnect(); } catch {}
        l.el.remove();
    }

    function startFade(l) {
        if (leaving !== l || l.started) return;
        l.started = true;
        clearTimeout(l.cap);
        void l.el.offsetWidth;   // its opacity 1 computed, so the change transitions
        l.el.classList.add('mv-gone');
        // The sound goes down with the picture.
        const v0 = l.video.volume;
        const step = () => {
            if (leaving !== l) return;
            const o = Number(getComputedStyle(l.el).opacity);
            l.video.volume = Math.min(1, Math.max(0, v0 * o)) || 0;
            if (o > 0) l.raf = requestAnimationFrame(step);
        };
        l.raf = requestAnimationFrame(step);
        l.done = setTimeout(() => { if (leaving === l) finishLeaving(); }, l.ms + 100);
    }

    // Into `incoming`'s tile, over its picture, and fade once that presents
    // a frame (where frames can't be watched, once it plays), or after
    // FADE_WAIT_MS at the latest.
    function fadeWhenReady(l, incoming) {
        l.incoming = incoming;
        // Straight from one tile to the other, so the video stays in the
        // page and isn't paused on the way.
        incoming.after(l.el);
        const go = () => { if (l.incoming === incoming) startFade(l); };
        if (incoming.requestVideoFrameCallback) incoming.requestVideoFrameCallback(go);
        else incoming.addEventListener('playing', go, { once: true });
        clearTimeout(l.cap);
        l.cap = setTimeout(() => startFade(l), FADE_WAIT_MS);
    }

    // Scene `id`'s video, still playing, leaves its tile for a layer in
    // `incoming`'s.
    function crossfadeOut(id, video, incoming, ms) {
        finishLeaving();
        video._mvRetire?.();
        const el = document.createElement('div');
        el.className = 'mv-leaving';
        applyTurnTo(el, getTurn(id));
        el.style.transitionDuration = ms + 'ms';
        for (const type of LEAVING_BLOCKED) el.addEventListener(type, e => e.stopPropagation(), true);
        // Its Web Audio goes with it, so a tile for the same scene coming
        // back meanwhile gets its own.
        const audio = cellGains.get(id);
        const gain = audio?.video === video ? audio.gain : null;
        if (gain) cellGains.delete(id);
        const l = { el, video, id, ms, incoming: null, started: false, cap: 0, done: 0, raf: 0, gain };
        leaving = l;
        fadeWhenReady(l, incoming);
        // The layer in the page first, so the video goes from one place in
        // it to another and isn't paused on the way.
        el.appendChild(video);
    }

    // ── Auto Next ─────────────────────────────────────────────────────────
    // With Auto Next on (Settings), every tile that moves on by itself (a
    // filter, Add or list tile) goes on to its next scene after that
    // much play, as it does when its scene ends. Each tile's turn is a little
    // longer or shorter than the setting, so the tiles don't all change at
    // once. Only play counts: a paused or stalled tile waits. Pinned scenes
    // and image clips stay. A thin line along the top of the tile shows how
    // far through its turn it is. A few seconds before the end, the next
    // scene is picked and got ready in a hidden video, as multiViewPreload
    // does, so the change is a cut to a picture rather than to a spinner.
    const AUTO_TICK_MS = 250;
    const AUTO_SPREAD = 0.3;      // turns run from 85% to 115% of the setting
    const AUTO_READY_S = 8;
    const AUTO_WARM_MAX = 3;      // hidden videos at once, each holds a stream open
    const AUTO_WARM_LIFE_MS = 60 * 1000;
    const autoWarm = new Map();   // scene id -> { video, key, home, timer }
    let autoLast = 0;

    function autoChoiceLabel(n) {
        return !n ? 'Off' : n < 60 ? n + 's' : (n / 60) + 'm';
    }

    function setAutoNext(n) {
        playerSettings.autoNext = AUTO_CHOICES.includes(n) ? n : 0;
        savePlayerSettings();
        syncAutoUi();
        autoTick();
    }

    // The top-bar button always says its state, "Auto off" or "Auto 1m".
    // Its menu and the Settings row mark the same choice.
    function syncAutoUi() {
        const n = playerSettings.autoNext;
        const btn = document.getElementById('mv-auto-btn');
        if (btn) {
            btn.classList.toggle('is-on', n > 0);
            const text = btn.querySelector('.mv-auto-btn-text');
            text.innerHTML = '<span class="mv-auto-word">Auto </span>';
            text.append(autoChoiceLabel(n).toLowerCase());
            const t = n ? `Auto: moving tiles go on after ${autoChoiceLabel(n)} of play` : 'Auto: off';
            btn.title = t;
            btn.setAttribute('aria-label', t);
        }
        for (const b of document.querySelectorAll('[data-auto-next]')) {
            const on = Number(b.dataset.autoNext) === n;
            b.classList.toggle('active', on);
            if (b.getAttribute('role') === 'menuitemradio') b.setAttribute('aria-checked', String(on));
        }
    }

    function openAutoMenu() {
        if (document.getElementById('mv-auto-menu')) { closeAutoMenu(); return; }
        const btn = document.getElementById('mv-auto-btn');
        const menu = document.createElement('div');
        menu.id = 'mv-auto-menu';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', 'Auto');
        const head = document.createElement('div');
        head.className = 'mv-auto-menu-head';
        head.textContent = 'Auto';
        menu.appendChild(head);
        for (const n of AUTO_CHOICES) {
            const b = document.createElement('button');
            b.className = 'mv-auto-menu-item';
            b.setAttribute('role', 'menuitemradio');
            b.dataset.autoNext = n;
            b.textContent = autoChoiceLabel(n);
            b.addEventListener('click', () => {
                setAutoNext(n);
                closeAutoMenu();
                btn.focus();
            });
            menu.appendChild(b);
        }
        const hint = document.createElement('div');
        hint.className = 'mv-auto-menu-hint';
        hint.textContent = 'Moving tiles go on to their next scene after this much play.';
        menu.appendChild(hint);
        if (asSheet()) menu.classList.add('mv-sheet');
        document.body.appendChild(menu);
        syncAutoUi();
        // Under the button, kept on screen.
        if (!asSheet()) {
            const r = btn.getBoundingClientRect();
            menu.style.top = Math.round(r.bottom + 6) + 'px';
            const left = r.left + r.width / 2 - menu.offsetWidth / 2;
            menu.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, left))) + 'px';
        }
        btn.setAttribute('aria-expanded', 'true');
        document.addEventListener('mousedown', onAutoMenuOutside);
    }

    function closeAutoMenu() {
        if (!document.getElementById('mv-auto-menu')) return false;
        document.getElementById('mv-auto-menu').remove();
        document.getElementById('mv-auto-btn')?.setAttribute('aria-expanded', 'false');
        document.removeEventListener('mousedown', onAutoMenuOutside);
        return true;
    }

    function onAutoMenuOutside(e) {
        if (!e.target.isConnected) return;
        if (!e.target.closest('#mv-auto-menu') && !e.target.closest('#mv-auto-btn')) closeAutoMenu();
    }

    function autoState(cell) {
        if (!cell._mvAuto) {
            const bar = document.createElement('div');
            bar.className = 'mv-auto-bar';
            cell.appendChild(bar);
            cell._mvAuto = { played: 0, scale: 1 - AUTO_SPREAD / 2 + Math.random() * AUTO_SPREAD,
                next: null, picking: false, missed: false, moving: false, bar };
        }
        return cell._mvAuto;
    }

    // Scenes tiles have picked to go to next.
    function pickedAhead() {
        const out = [];
        for (const cell of document.querySelectorAll('#mv-grid > .mv-cell')) {
            if (cell._mvAuto?.next) out.push(cell._mvAuto.next);
        }
        return out;
    }

    function autoTick() {
        const now = performance.now();
        const dt = autoLast ? Math.min(1.5, (now - autoLast) / 1000) : 0;
        autoLast = now;
        const base = playerSettings.autoNext;
        document.body.classList.toggle('mv-auto', base > 0);
        const wanted = new Set();
        for (const cell of document.querySelectorAll('#mv-grid > .mv-cell')) {
            const id = cell.dataset.sceneId;
            const video = cell.querySelector(':scope > video');
            if (!id || !video || !filterBackedCells.has(id) || isImageKey(id)) continue;
            const s = autoState(cell);
            if (s.next) wanted.add(s.next);
            const nextBtn = cell.querySelector('.mv-cell-next');
            if (!base) {
                if (nextBtn) nextBtn.title = 'Next scene';
                continue;
            }
            const running = !video.paused && !video.ended && !video.seeking && video.readyState >= 3;
            if (running && !s.moving) s.played += dt;
            cell.classList.toggle('mv-auto-waiting', !running);
            const turn = base * s.scale;
            const left = Math.max(0, turn - s.played);
            s.bar.style.transform = 'scaleX(' + Math.min(1, s.played / turn).toFixed(4) + ')';
            if (nextBtn) nextBtn.title = `Next scene (auto in ${Math.ceil(left)} s)`;
            if (left > AUTO_READY_S) s.missed = false;   // a longer setting chosen meanwhile
            else if (!s.next && !s.picking && !s.missed) pickAhead(cell, s);
            // Not while a Next or Next all moves it: advanceFilterCell would
            // return at once and leave it `moving` for good. Its turn is
            // still up after, if that didn't move it.
            if (left <= 0 && !s.moving && !advancing.has(id)) {
                s.moving = true;
                advanceFilterCell(id, { auto: true });
            }
        }
        // Ready videos no tile is going to any more.
        for (const id of autoWarm.keys()) if (!wanted.has(id)) dropAutoWarm(id);
    }

    async function pickAhead(cell, s) {
        const id = cell.dataset.sceneId;
        const item = filterBackedCells.get(id);
        if (!item) return;
        s.picking = true;
        const mark = listMark(item);
        let pick;
        try {
            [pick] = await resolveFilterScenes(item, 1, new Set([...queue.map(sceneOf), ...pickedAhead()]));
        } finally { s.picking = false; }
        if (mark) mark.left = listCursor.get(mark.key);
        // Nothing to go to: don't ask again every tick (a paused tile stays
        // in its last seconds); the move at the end of the turn looks again.
        if (!pick) { s.missed = true; return; }
        // Not wanted after all: a list gets the place back, so the scene
        // isn't skipped.
        if (!cell.isConnected || s.next || onWall(pick)) { listRewind(mark); return; }
        s.next = pick;
        await loadSceneMeta([pick]);
        if (s.next === pick && cell.isConnected && !scenes[pick]?.noFile) warmUp(pick);
    }

    function warmUp(id) {
        if (autoWarm.has(id) || autoWarm.size >= AUTO_WARM_MAX) return;
        // Over HTTP/1.1 only with room to spare, and never ahead of a
        // waiting tile (see videoCap).
        if (videosLoading() >= videoCap() || waitingCells().length) return;
        const src = pickStream(id);
        const start = startTimeFor(id, true);
        const w = openWarmVideo(id, src, start, () => dropAutoWarm(id));
        w.key = warmKey(src, start);
        w.timer = setTimeout(() => dropAutoWarm(id), AUTO_WARM_LIFE_MS);
        autoWarm.set(id, w);
    }

    function dropAutoWarm(id) {
        const w = autoWarm.get(id);
        if (!w) return;
        autoWarm.delete(id);
        clearTimeout(w.timer);
        discardWarmVideo(w.video);
    }

    // A ready video for this tile, if one was got ready for the same stream
    // and place (as takeWarm).
    function takeAutoWarm(id, src, t) {
        const w = autoWarm.get(id);
        if (!w) return null;
        autoWarm.delete(id);
        clearTimeout(w.timer);
        if (w.key !== warmKey(src, t) || w.video.error) { discardWarmVideo(w.video); return null; }
        return adoptWarmVideo(w.video, w.home);
    }

    // Snapshot every non-filter cell's effective playhead into the map.
    function snapshotAllProgress() {
        document.querySelectorAll('.mv-cell').forEach(cell => {
            const id = cell.dataset.sceneId;
            if (!id || filterBackedCells.has(id) || isImageKey(id)) return;
            // A looping cell has no meaningful "where I left off": its position
            // is somewhere inside the loop, and resuming there on reload would
            // just fight the loop. It reopens at A instead.
            if (getLoop(id)) return;
            const video = cell.querySelector('video');
            if (!video) return;
            setResumeTime(id, effectivePlayhead(video, id));
        });
    }

    function startProgressSaveLoop() {
        if (progressSaveTimer) return;
        progressSaveTimer = setInterval(() => {
            snapshotAllProgress();
            flushProgressMap();
        }, PROGRESS_SAVE_INTERVAL_MS);
    }

    window.addEventListener('pagehide', () => { flushAllTrackers(); snapshotAllProgress(); flushProgressMap(); });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') { flushAllTrackers(); snapshotAllProgress(); flushProgressMap(); }
    });

    // ── A/B loops ──────────────────────────────────────────────────────────
    // A loop is a per-scene [a, b] range the cell replays forever instead of
    // playing the whole scene: mark A, mark B, and that cell stays on that
    // clip while every other cell plays its own. Persisted per scene id in
    // localStorage (this browser only) so a reload brings the loops back.
    // A stored loop ALWAYS has both marks: setting one mark derives the other
    // (A alone means "A to the end", B alone means "start to B"), which keeps
    // every consumer free of half-set special cases.
    // Following cells are excluded by design, same as resume position:
    // their scene changes under them, so a scene-keyed loop is meaningless and
    // would fight the auto-advance.
    let loopMap = null;
    const loopReloadAt = new Map(); // id -> when this cell last paid for a ?start= reload

    function ensureLoopMap() {
        if (loopMap !== null) return loopMap;
        loopMap = {};
        try {
            const parsed = JSON.parse(localStorage.getItem(LOOPS_KEY) || '{}');
            for (const [key, v] of Object.entries(parsed)) {
                const a = Number(v?.a), b = Number(v?.b);
                if (!isFinite(a) || !isFinite(b) || a < 0) continue;
                if (b - a < LOOP_MIN_SECONDS) continue;
                loopMap[key] = { a, b, half: !!v?.half, u: Number(v?.u) || 0 };
            }
        } catch { loopMap = {}; }
        return loopMap;
    }

    function saveLoopMap() {
        const map = ensureLoopMap();
        const keys = Object.keys(map);
        // Loops have no TTL (deleting deliberate user work on a timer would be
        // rude), so cap the map instead: drop the least recently touched.
        if (keys.length > LOOP_MAX_ENTRIES) {
            keys.sort((x, y) => (map[y].u || 0) - (map[x].u || 0))
                .slice(LOOP_MAX_ENTRIES)
                .forEach(k => delete map[k]);
        }
        try { localStorage.setItem(LOOPS_KEY, JSON.stringify(map)); } catch {}
    }

    function getLoop(id) {
        if (id == null) return null;
        return ensureLoopMap()[tileStoreKey(id)] || null;
    }

    function loopCount() {
        return Object.keys(ensureLoopMap()).length;
    }

    // Scene-length seconds. Prefer the value from Stash: a transcode started at
    // ?start= reports only the REMAINING length, so video.duration can't stand
    // in for the scene there.
    function sceneDuration(id, video) {
        const known = scenes[id]?.duration;
        if (known) return known;
        if (!video) return null;
        if (/[?&]start=/.test(video.getAttribute('src') || '')) return null;
        return isFinite(video.duration) && video.duration > 0 ? video.duration : null;
    }

    // `half` means B was derived rather than chosen (the user has only marked A
    // so far). It drives the cell button's three-press A -> B -> off cycle.
    function storeLoop(id, a, b, half = false) {
        if (!(b - a >= LOOP_MIN_SECONDS)) return null;
        const map = ensureLoopMap();
        const key = tileStoreKey(id);
        map[key] = { a, b, half, u: Date.now() };
        saveLoopMap();
        syncLoopUI(id);
        return map[key];
    }

    // Set one mark at `t`. The mark you asked for always lands where you asked;
    // the other one only moves if it would leave an unusable range (so marking
    // A past the current B re-opens B to the end of the scene rather than
    // silently swapping the two behind your back).
    function setLoopPoint(id, which, t, duration) {
        id = String(id);
        const existing = getLoop(id);
        let a, b, half;
        if (which === 'a') {
            a = Math.max(0, t);
            const keep = existing && existing.b - a >= LOOP_MIN_SECONDS;
            b = keep ? existing.b : (duration || a + 30);
            half = keep ? !!existing.half : true;
        } else {
            b = Math.max(0, t);
            const keep = existing && b - existing.a >= LOOP_MIN_SECONDS;
            a = keep ? existing.a : 0;
            half = false;
        }
        if (duration) b = Math.min(b, duration);
        return storeLoop(id, a, b, half);
    }

    function clearLoop(id) {
        const map = ensureLoopMap();
        const key = tileStoreKey(id);
        if (!(key in map)) return;
        delete map[key];
        loopReloadAt.delete(String(id));
        saveLoopMap();
        syncLoopUI(id);
    }

    function clearAllLoops() {
        loopMap = {};
        loopReloadAt.clear();
        try { localStorage.removeItem(LOOPS_KEY); } catch {}
        document.querySelectorAll('.mv-cell').forEach(cell => cell._mvSyncLoop?.());
    }

    // Repaint one cell's loop chrome (seekbar region, badge, button state).
    function syncLoopUI(id) {
        document.querySelector(`.mv-cell[data-scene-id="${id}"]`)?._mvSyncLoop?.();
    }

    // m:ss, or h:mm:ss past an hour.
    function fmtTime(s) {
        if (!isFinite(s) || s < 0) s = 0;
        const total = Math.floor(s);
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const sec = total % 60;
        const mm = h ? String(m).padStart(2, '0') : String(m);
        return (h ? h + ':' : '') + mm + ':' + String(sec).padStart(2, '0');
    }

    // Send a cell back to its loop start. Returns how it was done:
    //  'seek'   - moved the playhead (direct stream, or a transcode that could
    //             still seek inside what it had already buffered);
    //  'reload' - paid for a fresh ?start= transcode;
    //  'wait'   - a reload was due but is still in cooldown; the cell overruns
    //             B for now and we try again on the next tick.
    // `allowSeek` is how the caller escalates: a "successful" buffer seek that
    // silently did nothing is indistinguishable from one that worked until the
    // next tick, so the caller stops trusting it after a couple of no-ops.
    function jumpToLoopStart(id, video, a, allowSeek = true) {
        const src = video.getAttribute('src') || '';
        const resumeAutoplay = () => {
            if (video.paused && video.autoplay) video.play().catch(() => {});
        };

        if (!isTranscodeUrl(src)) {
            try { video.currentTime = a; } catch {}
            resumeAutoplay();
            return 'seek';
        }

        // Transcoded: try the buffer first. Local time is scene time minus
        // whatever offset this src was started at.
        const local = a - (/[?&]start=/.test(src) ? (seekBases.get(id) || 0) : 0);
        if (allowSeek && local >= 0 && video.seekable.length) {
            const from = video.seekable.start(0);
            const to = video.seekable.end(video.seekable.length - 1);
            if (local >= from && local <= to) {
                try {
                    video.currentTime = local;
                    resumeAutoplay();
                    return 'seek';
                } catch {}
            }
        }

        const now = Date.now();
        if (now - (loopReloadAt.get(String(id)) || 0) < LOOP_RESOURCE_COOLDOWN_MS) return 'wait';
        loopReloadAt.set(String(id), now);
        const wasPlaying = !video.paused;
        seekBases.set(id, a);
        showSpinner(document.querySelector(`.mv-cell[data-scene-id="${id}"]`));
        const base = stripStart(src);
        video.src = a > 0 ? withStart(base, a) : base;
        if (wasPlaying || video.autoplay) video.play().catch(() => {});
        return 'reload';
    }

    // A transcode started at ?start= only contains [start, end], so native loop
    // would replay just that tail forever. Let this partial pass finish, then
    // re-seat the full scene and hand looping back to the browser. Guarded so
    // the resume path and a loop being cleared can't both queue the handoff and
    // restart the stream twice on one `ended`.
    function seatFullSceneAfterPartialPass(id, video, baseSrc) {
        if (video._mvReseatPending) return;
        video._mvReseatPending = true;
        video.addEventListener('ended', () => {
            video._mvReseatPending = false;
            if (getLoop(id)) return; // a loop was set in the meantime; it drives restarts
            seekBases.set(id, 0);
            video.src = baseSrc;
            video.loop = true;
            video.play().catch(() => {});
        }, { once: true });
    }

    // Bring one cell's playback in line with its loop state right now, after a
    // mark was set, moved or cleared.
    function applyLoopState(id, video) {
        if (!video) return;
        // A following tile plays each scene once, to its end, and goes on.
        if (filterBackedCells.has(String(id))) { video.loop = false; return; }
        const loop = getLoop(id);
        const src = video.getAttribute('src') || '';
        const partial = /[?&]start=/.test(src);
        if (!loop) {
            video.loop = !partial;
            if (partial) seatFullSceneAfterPartialPass(id, video, stripStart(src));
            return;
        }
        // Native loop restarts at 0, not at A, so a looping cell drives itself.
        video.loop = false;
        const t = effectivePlayhead(video, id);
        if (t < loop.a || t >= loop.b - LOOP_EPSILON) jumpToLoopStart(id, video, loop.a);
    }

    // The cell's loop button walks the three states of a hardware A/B button:
    // first press marks A, second marks B, third clears.
    function cycleLoopButton(id, video) {
        const loop = getLoop(id);
        if (loop && !loop.half) {
            clearLoop(id);
        } else {
            const which = loop && loop.half ? 'b' : 'a';
            setLoopPoint(id, which, effectivePlayhead(video, id), sceneDuration(id, video));
        }
        applyLoopState(id, video);
    }

    // Dragging a mark on the seekbar previews live and commits on release, so a
    // drag across the bar isn't a storm of localStorage writes and reloads.
    let activeLoopDrag = null; // { id, video, cell, which, seekbar, dur, a, b, half }

    function updateLoopDrag(e) {
        if (!activeLoopDrag) return;
        const { seekbar, dur, which } = activeLoopDrag;
        const rect = seekbar.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const t = ratio * dur;
        let { a, b } = activeLoopDrag;
        if (which === 'a') a = Math.max(0, Math.min(t, b - LOOP_MIN_SECONDS));
        else               b = Math.min(dur, Math.max(t, a + LOOP_MIN_SECONDS));
        if (b - a < LOOP_MIN_SECONDS) return;
        activeLoopDrag.a = a;
        activeLoopDrag.b = b;
        // Moving B by hand makes it a real mark, not a derived one.
        if (which === 'b') activeLoopDrag.half = false;
        activeLoopDrag.cell._mvSyncLoop?.({ a, b, half: activeLoopDrag.half });
    }

    function commitLoopDrag() {
        if (!activeLoopDrag) return;
        const { id, video, a, b, half } = activeLoopDrag;
        activeLoopDrag = null;
        storeLoop(id, a, b, half);
        applyLoopState(id, video);
    }

    // �"?�"? Layout �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    function autoLayout(count, isPortrait = false) {
        if (count <= 1) return '1x1';
        if (count <= 2) return '2x1';
        if (isPortrait && count === 3) return '3x1';
        if (count <= 4) return '2x2';
        if (count <= 6) return '3x2';
        if (count <= 9) return '3x3';
        if (count <= 12) return '3x4';
        return '4x4';
    }

    // ── Turns ───────────────────────────────────────────────────────────
    // A tile's picture can be rotated in quarter turns and flipped, for a
    // clip filmed sideways. Saved per scene (or image) in this browser, like
    // loops: a sideways video stays sideways. r is quarter turns clockwise,
    // f a left-right mirror as seen on screen. A tile at a quarter turn is
    // laid out with its picture's sides swapped (cellAspect).
    const TURNS_KEY = 'stash-multiview-turns';
    const TURNS_MAX_ENTRIES = 500;
    let turnMap = null;
    const NO_TURN = Object.freeze({ r: 0, f: false });

    function ensureTurnMap() {
        if (turnMap !== null) return turnMap;
        turnMap = {};
        try {
            const parsed = JSON.parse(localStorage.getItem(TURNS_KEY) || '{}');
            for (const [key, v] of Object.entries(parsed)) {
                const r = (((Number(v?.r) || 0) % 4) + 4) % 4, f = !!v?.f;
                if (r || f) turnMap[key] = { r, f, u: Number(v?.u) || 0 };
            }
        } catch { turnMap = {}; }
        return turnMap;
    }

    function getTurn(id) {
        return (id != null && ensureTurnMap()[sceneOf(id)]) || NO_TURN;
    }

    function setTurn(id, r, f) {
        id = sceneOf(id);
        const map = ensureTurnMap();
        r = ((r % 4) + 4) % 4;
        if (r || f) map[String(id)] = { r, f, u: Date.now() };
        else delete map[String(id)];
        const keys = Object.keys(map);
        if (keys.length > TURNS_MAX_ENTRIES) {
            keys.sort((x, y) => map[y].u - map[x].u)
                .slice(TURNS_MAX_ENTRIES)
                .forEach(k => delete map[k]);
        }
        try { localStorage.setItem(TURNS_KEY, JSON.stringify(map)); } catch {}
    }

    // On a tile, or on a crossfade's leaving layer, which is the tile's size.
    function applyTurnTo(el, turn) {
        el.classList.toggle('mv-transformed', !!(turn.r || turn.f));
        el.classList.toggle('mv-turned', turn.r % 2 === 1);
        el.style.setProperty('--mv-rot', (turn.r * 90) + 'deg');
        el.style.setProperty('--mv-flip', turn.f ? '-1' : '1');
    }

    function applyTurn(cell) {
        const turn = getTurn(cell.dataset.sceneId);
        applyTurnTo(cell, turn);
        const menu = document.getElementById('mv-cell-menu');
        if (menu && menu.dataset.sceneId === cell.dataset.sceneId) {
            menu.querySelector('.mv-cm-rotate')?.classList.toggle('is-active', turn.r !== 0);
            menu.querySelector('.mv-cm-flip')?.classList.toggle('is-active', turn.f);
        }
    }

    function turnCell(cell, quarter, flip) {
        const id = cell?.dataset.sceneId;
        if (!id || scenes[id]?.noFile || !cellMedia(cell)) return;
        const t = getTurn(id);
        setTurn(id, t.r + quarter, flip ? !t.f : t.f);
        for (const c of cellsOfScene(sceneOf(id))) applyTurn(c);
        detectAndApplyOrientation();
    }

    // ── Cell menu ───────────────────────────────────────────────────────
    // The "..." button holds a tile's rarer actions, so its row keeps to the
    // common ones: Rotate and Flip, and More of, the scene's performers and
    // tags. Picking one adds a tile after this one that moves on through
    // their scenes, as a filter slot does; on a full wall it takes this
    // tile's place. The menu lives in <body>, so a small tile can't clip it.
    function makeMoreButton(cell) {
        const btn = document.createElement('button');
        btn.className = 'mv-cell-btn mv-cell-more-btn';
        btn.innerHTML = ICON_MORE;
        btn.title = 'More';
        btn.addEventListener('click', e => {
            e.stopPropagation();
            openCellMenu(cell, btn);
        });
        return btn;
    }

    // A tile's performers, studio, groups and tags, fetched once when its
    // menu first opens.
    const moreOfCache = new Map();
    function fetchMoreOf(key) {
        key = sceneOf(key);
        if (moreOfCache.has(key)) return moreOfCache.get(key);
        const image = isImageKey(key);
        const field = image ? 'findImage' : 'findScene';
        const p = fetch('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                query: `query($id: ID!) { ${field}(id: $id) { performers { id name image_path } studio { id name image_path } ${image ? '' : 'groups { group { id name } }'} tags { id name } } }`,
                variables: { id: image ? imageIdOf(key) : key }
            })
        }).then(r => r.json()).then(d => {
            const x = d?.data?.[field];
            if (!x) throw new Error('more of');
            return { performers: x.performers || [], studio: x.studio || null, groups: (x.groups || []).map(g => g.group).filter(Boolean), tags: x.tags || [] };
        });
        p.catch(() => moreOfCache.delete(key));
        moreOfCache.set(key, p);
        return p;
    }

    function closeCellMenu() {
        document.getElementById('mv-cell-menu')?.remove();
        document.querySelectorAll('.mv-cell-more-btn.is-open, .mv-nothing-more.is-open').forEach(b => b.classList.remove('is-open'));
        document.removeEventListener('mousedown', onCellMenuOutside, true);
        window.removeEventListener('resize', closeCellMenu);
    }

    function onCellMenuOutside(e) {
        if (!e.target.isConnected) return;
        if (!e.target.closest('#mv-cell-menu') && !e.target.closest('.mv-cell-more-btn, .mv-nothing-more')) closeCellMenu();
    }

    // A tile's menu is the tile: it opens over the tile itself, as big as the
    // tile, so it moves with it when the wall is laid out again and never
    // covers another tile; it scrolls when the tile is small. A phone has it
    // as a sheet from the bottom instead, with rows a finger can hit.
    function mountCellMenu(menu, cell, btn) {
        if (asSheet()) {
            menu.classList.add('mv-sheet');
            document.body.appendChild(menu);
            placeCellMenu(menu, btn);
            window.addEventListener('resize', closeCellMenu);
        } else {
            menu.classList.add('mv-cm-in-tile');
            const x = document.createElement('button');
            x.type = 'button';
            x.className = 'mv-cm-close';
            x.title = 'Close';
            x.setAttribute('aria-label', 'Close the tile menu');
            x.textContent = '\u00d7';
            x.addEventListener('click', e => { e.stopPropagation(); closeCellMenu(); });
            menu.prepend(x);
            cell.appendChild(menu);
            setSeekZoneCell(null);
        }
        btn.classList.add('is-open');
        document.addEventListener('mousedown', onCellMenuOutside, true);
    }

    // Above the button when it fits, else below; scrolls when neither does.
    function placeCellMenu(menu, btn) {
        if (!menu.isConnected || !btn.isConnected || menu.classList.contains('mv-sheet')) return;
        if (menu.classList.contains('mv-cm-in-tile')) return;   // it is its tile: nothing to place
        const r = btn.getBoundingClientRect();
        const vh = window.innerHeight, vw = window.innerWidth, gap = 6, edge = 8;
        menu.style.maxHeight = '';
        const h = menu.offsetHeight, w = menu.offsetWidth;
        const above = r.top - gap - edge, below = vh - r.bottom - gap - edge;
        const up = h <= above || above >= below;
        menu.style.maxHeight = Math.max(120, up ? above : below) + 'px';
        menu.style.top = up ? '' : (r.bottom + gap) + 'px';
        menu.style.bottom = up ? (vh - r.top + gap) + 'px' : '';
        menu.style.left = Math.max(edge, Math.min(vw - w - edge, r.right - w)) + 'px';
    }

    function openCellMenu(cell, btn) {
        const id = cell.dataset.sceneId;
        const open = document.getElementById('mv-cell-menu');
        closeCellMenu();
        if (open && open.dataset.sceneId === id) return;

        const menu = document.createElement('div');
        menu.id = 'mv-cell-menu';
        menu.dataset.sceneId = id;
        const follows = filterBackedCells.get(id) || null;
        const image = isImageKey(id);
        const scene = !image && !!cell.querySelector(':scope > video');

        // The scene, linked to Stash, and what the tile follows.
        const title = document.createElement('a');
        title.className = 'mv-cm-title';
        title.href = image ? `/images/${imageIdOf(id)}` : `/scenes/${sceneOf(id)}`;
        title.target = '_blank';
        title.rel = 'noopener';
        title.textContent = scenes[id]?.title || (image ? imageIdOf(id) : sceneOf(id));
        title.title = 'Open in Stash';
        menu.appendChild(title);
        if (follows) {
            const f = document.createElement('div');
            f.className = 'mv-cm-follows';
            f.textContent = 'Follows ' + sourceLabel(follows, id);
            menu.appendChild(f);
        }
        if (cell.classList.contains('mv-cell--compact')) menu.appendChild(compactMenuRow(cell, id));

        const turnRow = document.createElement('div');
        turnRow.className = 'mv-cm-row';
        const rowBtn = (cls, icon, text, act) => {
            const b = document.createElement('button');
            b.className = 'mv-cm-btn ' + cls;
            b.innerHTML = icon + `<span>${text}</span>`;
            b.addEventListener('click', act);
            return b;
        };
        if (follows && scene) {
            const keep = rowBtn('mv-cm-keep', ICON_KEEP, 'Keep this scene', () => { closeCellMenu(); keepScene(id); });
            keep.title = 'Stop following and stay on this scene';
            turnRow.appendChild(keep);
        }
        const turn = getTurn(id);
        const rotateBtn = rowBtn('mv-cm-rotate', ICON_ROTATE, 'Rotate', () => turnCell(cellFor(id), 1, false));
        const flipBtn = rowBtn('mv-cm-flip', ICON_FLIP, 'Flip', () => turnCell(cellFor(id), 0, true));
        rotateBtn.classList.toggle('is-active', turn.r !== 0);
        flipBtn.classList.toggle('is-active', turn.f);
        turnRow.append(rotateBtn, flipBtn);
        const heading = document.createElement('div');
        heading.className = 'mv-cm-heading';
        heading.textContent = 'More of';
        const list = document.createElement('div');
        list.className = 'mv-cm-list';
        list.textContent = 'Loading…';
        const note = document.createElement('div');
        note.className = 'mv-cm-note';
        note.textContent = 'Tap a name and this tile follows it. + adds a new tile instead.';
        const remove = rowBtn('mv-cm-remove', ICON_REMOVE, 'Remove tile', () => { closeCellMenu(); removeScene(id); });
        remove.title = 'Take this tile off the wall';
        menu.append(turnRow, heading, list, note, remove);
        mountCellMenu(menu, cell, btn);

        fetchMoreOf(id).then(({ performers, studio, groups, tags }) => {
            if (!menu.isConnected) return;
            list.innerHTML = '';
            const full = getQueue().length >= MAX_TILES;
            const busy = on => list.querySelectorAll('button').forEach(x => { x.disabled = on; });
            const say = (text, error) => { note.textContent = text; note.classList.toggle('is-error', !!error); };
            const act = async (fn, kind, it) => {
                busy(true);
                say('Finding a scene…');
                let why = null;
                try { why = await fn(id, kind, { id: String(it.id), name: it.title || it.name }); }
                catch { why = 'Stash did not answer. Try again.'; }
                if (!why) { closeCellMenu(); return; }
                if (!menu.isConnected) return;
                busy(false);
                say(why, true);
            };
            // Each kind's names as chips that wrap, as Stash shows tags: a
            // performer with her photo and the studio with its logo where
            // Stash has one (it marks a stand-in image `default=true`).
            const group = (label, items, kind) => {
                if (!items.length) return;
                const g = document.createElement('div');
                g.className = 'mv-cm-group';
                g.textContent = label;
                list.appendChild(g);
                const wrap = document.createElement('div');
                wrap.className = 'mv-cm-chips';
                for (const it of items) {
                    const chip = document.createElement('span');
                    chip.className = 'mv-cm-chip';
                    const b = document.createElement('button');
                    b.className = 'mv-cm-chip-main';
                    const pic = it.image_path && !/[?&]default=true/.test(it.image_path) ? it.image_path : null;
                    if (it.icon) {
                        const ic = document.createElement('span');
                        ic.className = 'mv-cm-chip-icon';
                        ic.innerHTML = it.icon;
                        b.appendChild(ic);
                    } else if (pic) {
                        const im = document.createElement('img');
                        im.className = 'mv-cm-chip-pic is-' + kind;
                        im.src = pic;
                        im.alt = '';
                        im.loading = 'lazy';
                        im.addEventListener('error', () => im.remove());
                        b.appendChild(im);
                    }
                    const nm = document.createElement('span');
                    nm.textContent = it.name;
                    b.appendChild(nm);
                    const here = follows && sameFilter(follows, moreOfItem(kind, it.id));
                    b.title = it.tip || `This tile follows ${it.name}`;
                    if (here) {
                        chip.classList.add('is-on');
                        b.setAttribute('aria-current', 'true');
                    } else {
                        b.addEventListener('click', () => act(followHere, kind, it));
                    }
                    const add = document.createElement('button');
                    add.className = 'mv-cm-chip-add';
                    add.innerHTML = ICON_PLUS;
                    add.setAttribute('aria-label', `Add a tile: ${it.name}`);
                    setOff(add, full, WALL_FULL, it.addTip || `Add a tile that follows ${it.name}`);
                    add.addEventListener('click', () => {
                        if (isOff(add)) { say(WALL_FULL, true); return; }
                        act(addTileOf, kind, it);
                    });
                    chip.append(b, add);
                    wrap.appendChild(chip);
                }
                list.appendChild(wrap);
            };
            // Scenes like this one, on a scene's tile.
            if (scene) group('This scene', [{
                id: sceneOf(id), name: 'Similar scenes', title: scenes[id]?.title || sceneOf(id), icon: ICON_SIMILAR,
                tip: 'This tile follows scenes like this one: the same performers, its rarer tags, its studio',
                addTip: 'Add a tile that follows scenes like this one',
            }], 'like');
            group('Performers', performers, 'performer');
            group('Studio', studio ? [studio] : [], 'studio');
            group(groups.length > 1 ? 'Groups' : 'Group', groups, 'group');
            group('Tags', tags, 'tag');
            if (!list.childElementCount) { list.textContent = 'No performers, studio, groups or tags.'; note.remove(); }
            placeCellMenu(menu, btn);
        }).catch(() => {
            if (!menu.isConnected) return;
            list.textContent = 'Stash did not answer.';
            note.remove();
        });
    }

    // What a compact tile's row leaves out: its O and its loop. (Remove
    // is at the foot of every tile's menu.)
    function compactMenuRow(cell, id) {
        const row = document.createElement('div');
        row.className = 'mv-cm-row mv-cm-tile';
        const btn = (cls, html, title, act) => {
            const b = document.createElement('button');
            b.className = 'mv-cm-btn ' + cls;
            b.innerHTML = html;
            b.title = title;
            b.addEventListener('click', act);
            row.appendChild(b);
            return b;
        };
        if (cell.querySelector('.mv-o-btn')) {
            const o = btn('mv-cm-o', ICON_SWEAT + `<span>${scenes[id]?.oCount ?? 0}</span>`, 'Increment O counter', async () => {
                await incrementO(id);
                o.querySelector('span').textContent = scenes[id]?.oCount ?? 0;
            });
        }
        const loopBtn = cell.querySelector('.mv-cell-loop-btn');
        if (loopBtn) {
            const say = () => {
                const l = filterBackedCells.has(id) ? null : getLoop(id);
                loop.innerHTML = ICON_LOOP + `<span>${!l ? 'Loop from here' : l.half ? 'End loop here' : 'Stop looping'}</span>`;
                loop.title = loopBtn.title;
                loop.classList.toggle('is-active', !!l);
            };
            const loop = btn('mv-cm-loop', '', '', () => { loopBtn.click(); say(); });
            say();
        }
        return row;
    }

    // ── Steering a tile: Keep this scene, More of ───────────────────────
    // Each rewrites one stored item, read-modify-write, found as removeScene
    // finds it, so a change from another device can't make it hit another.
    const MORE_OF_KEY = { performer: 'performerId', tag: 'tagId', studio: 'studioId', group: 'groupId', like: 'likeId' };
    const NO_SIMILAR = 'No similar scenes that aren\u2019t on the wall already.';
    const moreOfItem = (kind, entityId) => ({ type: 'filter', filter: { [MORE_OF_KEY[kind]]: String(entityId) } });

    // Write `entry` over the tile's slot, in the cache now and in config.
    // Gives the write, and where it went and what was there, for Undo.
    function rewriteSlot(id, entry) {
        const ref = slotRefOf(id);
        const done = { at: -1, was: null, after: null };
        const change = items => {
            const k = slotIndexFor(items, ref.id, ref.filterItem, ref.rank);
            if (k < 0) return null;
            done.at = k;
            done.was = items[k];
            items[k] = entry;
            done.after = JSON.stringify(items);
            return items;
        };
        const raw = change(getQueue());
        if (raw) saveQueue(raw);
        done.wrote = mutateConfigQueue(change);
        return done;
    }

    // Keep this scene: a following tile stays on the scene it shows. Its
    // stored filter becomes the scene's id. `forLoop`: its loop button (or
    // key) asked, and sets the loop next.
    function keepScene(id, { forLoop = false } = {}) {
        const item = filterBackedCells.get(id);
        if (!item || isImageKey(id) || isNoneKey(id) || !queue.includes(id)) return;
        const done = rewriteSlot(id, sceneOf(id));
        filterBackedCells.delete(id);
        carryTileStores();
        cellFor(id)?._mvKind?.();
        refreshShuffleBtn();
        const back = () => {
            if (forLoop) clearLoop(id);
            if (queue.includes(id) && !filterBackedCells.has(id)) {
                filterBackedCells.set(id, item);
                carryTileStores();
                cellFor(id)?._mvKind?.();
                refreshShuffleBtn();
                return true;
            }
            return false;
        };
        done.wrote.then(st => {
            if (st !== 'failed') return;
            back();
            showUndo(`Stash did not answer, so the tile still follows ${sourceLabel(item)}.`, null);
        });
        showUndo(forLoop ? 'Kept this scene for its loop.' : 'Kept this scene.', async () => {
            const no = await undoStored(done.wrote, () => done.after, items => { items[done.at] = done.was; return items; });
            if (no) return no;
            if (!back()) resyncFromCache();
            return `The tile follows ${sourceLabel(item)} again.`;
        });
    }

    // More of X, on its name: this tile follows X. A scene tile plays on
    // (X is in its scene) and moves on through X's scenes; an image clip,
    // which can't move on, and a dark tile, which has no scene, give their
    // place to one of X's scenes now. Returns why not, or null.
    function followHere(id, kind, entity) {
        rememberName(kind, entity.id, entity.name);
        if (kind === 'like') return followItem(id, moreOfItem(kind, entity.id), entity.name, NO_SIMILAR);
        return followItem(id, moreOfItem(kind, entity.id), entity.name);
    }

    // `name`: X in the notes. `noneWhy`: what to say when X has no scene
    // that isn't on the wall.
    async function followItem(id, item, name, noneWhy = `No scenes of ${name} that aren't on the wall already.`) {
        const before = filterBackedCells.get(id) || null;
        if (before && sameFilter(before, item)) return null;
        if (!queue.includes(id)) return 'The wall changed meanwhile. Try again.';
        const inPlace = !isImageKey(id) && !!cellFor(id)?.querySelector(':scope > video');
        let pick = id;
        if (!inPlace) {
            [pick] = await resolveFilterScenes(item, 1, new Set([...queue.map(sceneOf), ...pickedAhead()]), { strict: true });
            if (!pick) return noneWhy;
            if (!queue.includes(id) || onWall(pick)) return 'The wall changed meanwhile. Try again.';
        }
        const done = rewriteSlot(id, { type: 'filter', filter: { ...item.filter } });
        if (inPlace) {
            filterBackedCells.set(id, item);
            carryTileStores();
            cellFor(id)?._mvKind?.();
            refreshShuffleBtn();
        } else {
            queue[queue.indexOf(id)] = pick;
            filterBackedCells.delete(id);
            filterBackedCells.set(pick, item);
            await loadSceneMeta([pick]);
            render();
        }
        const back = () => {
            if (inPlace && queue.includes(id) && sameFilter(filterBackedCells.get(id), item)) {
                if (before) filterBackedCells.set(id, before); else filterBackedCells.delete(id);
                carryTileStores();
                cellFor(id)?._mvKind?.();
                refreshShuffleBtn();
                return true;
            }
            if (!inPlace && queue.includes(pick) && !queue.includes(id)) {
                queue[queue.indexOf(pick)] = id;
                filterBackedCells.delete(pick);
                if (before) filterBackedCells.set(id, before);
                render();
                return true;
            }
            return false;
        };
        done.wrote.then(st => {
            if (st !== 'failed') return;
            back();
            showUndo(`Stash did not answer, so the tile does not follow ${name}.`, null);
        });
        showUndo(`This tile follows ${sourceLabel(item)} now.`, async () => {
            const no = await undoStored(done.wrote, () => done.after, items => { items[done.at] = done.was; return items; });
            if (no) return no;
            if (!back()) resyncFromCache();
            return before ? `The tile follows ${sourceLabel(before)} again.` : inPlace ? 'The tile stays on its scene again.' : 'The tile is back as it was.';
        });
        return null;
    }

    // Another tile of this scene: a tile after this one on the same scene,
    // from where this one is and with no loop yet, for a second loop from
    // one video. A following tile keeps its scene first, as its loop button
    // does. One write for both, and Undo takes both back. Returns why not,
    // or null.
    // `from`: where the new tile starts (else where this one is). `markA`:
    // its loop starts there too.
    function addSceneCopy(id, { from = null, markA = false } = {}) {
        if (queue.length >= MAX_TILES || getQueue().length >= MAX_TILES) return WALL_FULL;
        const idx = queue.indexOf(id);
        const video = cellFor(id)?.querySelector(':scope > video');
        if (idx < 0 || !video || isImageKey(id) || isNoneKey(id)) return 'The wall changed meanwhile. Try again.';
        const scene = sceneOf(id);
        const follows = filterBackedCells.get(id) || null;
        const ref = slotRefOf(id);
        const done = { at: -1, was: null, after: null };
        const change = items => {
            if (items.length >= MAX_TILES) return null;
            const k = slotIndexFor(items, ref.id, ref.filterItem, ref.rank);
            if (k < 0) return null;
            done.at = k;
            done.was = items[k];
            items.splice(k, 1, scene, scene);
            done.after = JSON.stringify(items);
            return items;
        };
        const raw = change(getQueue());
        if (!raw) return 'The wall changed meanwhile. Try again.';
        saveQueue(raw);
        const wrote = mutateConfigQueue(change);
        const playedTo = from ?? effectivePlayhead(video, id);
        const length = sceneDuration(id, video);
        let n = 1;
        while (queue.includes(copyKey(scene, n))) n++;
        const key = copyKey(scene, n);
        if (follows) filterBackedCells.delete(id);
        queue.splice(idx + 1, 0, key);
        carryTileStores();
        // Its loop and place are its own: none yet, and from here.
        clearLoop(key);
        clearResumeTime(key);
        setResumeTime(key, playedTo);
        if (markA) setLoopPoint(key, 'a', playedTo, length);
        scenes[key] = scenes[scene] || scenes[id];
        if (follows) { cellFor(id)?._mvKind?.(); refreshShuffleBtn(); }
        render();
        const back = () => {
            const i = queue.indexOf(key);
            if (i < 0) return false;
            queue.splice(i, 1);
            unmutedIds.delete(key);
            seekBases.delete(key);
            disconnectAudio(key);
            if (follows && queue.includes(id) && !filterBackedCells.has(id)) {
                filterBackedCells.set(id, follows);
                cellFor(id)?._mvKind?.();
            }
            render();
            return true;
        };
        wrote.then(st => {
            if (st !== 'failed') return;
            back();
            showUndo('Stash did not answer, so the wall was not changed.', null);
        });
        showUndo(follows ? 'Kept this scene and added another tile of it.'
            : markA ? 'Added another tile of this scene, its loop starting here.'
            : 'Added another tile of this scene, for a loop of its own.', async () => {
            const no = await undoStored(wrote, () => done.after, items => { items.splice(done.at, 2, done.was); return items; });
            if (no) return no;
            if (!back()) resyncFromCache();
            return follows ? `The other tile is off, and this one follows ${sourceLabel(follows)} again.` : 'The other tile is off the wall again.';
        });
        return null;
    }

    // The + on a More of row: a new tile after this one, following X.
    // Greyed on a full wall. Returns why not, or null.
    async function addTileOf(id, kind, entity) {
        const item = moreOfItem(kind, entity.id);
        rememberName(kind, entity.id, entity.name);
        if (getQueue().length >= MAX_TILES) return WALL_FULL;
        const [pick] = await resolveFilterScenes(item, 1, new Set([...queue.map(sceneOf), ...pickedAhead()]), { strict: true });
        if (!pick) return kind === 'like' ? NO_SIMILAR : `No scenes of ${entity.name} that aren't on the wall already.`;
        const idx = queue.indexOf(id);
        if (idx < 0 || onWall(pick)) return 'The wall changed meanwhile. Try again.';
        const ref = slotRefOf(id);
        const done = { at: -1, after: null };
        const change = items => {
            if (items.length >= MAX_TILES) return null;
            const k = slotIndexFor(items, ref.id, ref.filterItem, ref.rank);
            done.at = k < 0 ? items.length : k + 1;
            items.splice(done.at, 0, { type: 'filter', filter: { ...item.filter } });
            done.after = JSON.stringify(items);
            return items;
        };
        const raw = change(getQueue());
        if (!raw) return WALL_FULL;
        saveQueue(raw);
        const wrote = mutateConfigQueue(change);
        queue.splice(idx + 1, 0, pick);
        filterBackedCells.set(pick, item);
        await loadSceneMeta([pick]);
        render();
        showUndo(`Added a tile ${thatFollow(item, true)}.`, async () => {
            const no = await undoStored(wrote, () => done.after, items => { items.splice(done.at, 1); return items; });
            if (no) return no;
            if (queue.includes(pick) && sameFilter(filterBackedCells.get(pick), item)) {
                queue.splice(queue.indexOf(pick), 1);
                filterBackedCells.delete(pick);
                unmutedIds.delete(pick);
                tileHistory.delete(pick);
                render();
            } else resyncFromCache();
            return 'The tile is off the wall again.';
        });
        return null;
    }

    // ── Next all ────────────────────────────────────────────────────────
    // Every tile that moves on does, at once: one ask per kind of tile, so
    // the new scenes don't repeat, and one render. A scene Auto Next has
    // ready goes in first.
    const movable = id => filterBackedCells.has(id) && !isImageKey(id);
    async function shuffleWall() {
        const ids = queue.filter(id => movable(id) && !advancing.has(id));
        if (!ids.length) return;
        ids.forEach(id => advancing.add(id));
        // The stored queue as it was, read from config (the cache can be
        // behind it): Undo checks it hasn't changed since.
        const storedBefore = fetchConfigQueue().then(items => JSON.stringify(items), () => null);
        const marks = [];   // list slots' places, given back on Undo
        try {
            const groups = new Map();
            for (const id of ids) {
                const item = filterBackedCells.get(id);
                const k = JSON.stringify(item.filter || {});
                if (!groups.has(k)) groups.set(k, { item, ids: [] });
                groups.get(k).ids.push(id);
            }
            const moves = new Map();   // old id -> new id
            const taken = () => new Set([...queue.map(sceneOf), ...pickedAhead(), ...moves.values()]);
            for (const { item, ids: some } of groups.values()) {
                const need = [];
                for (const id of some) {
                    const ahead = cellFor(id)?._mvAuto?.next;
                    if (ahead && !onWall(ahead) && ![...moves.values()].includes(ahead)) moves.set(id, ahead);
                    else need.push(id);
                }
                if (!need.length) continue;
                const mark = listMark(item);
                const picks = await resolveFilterScenes(item, need.length, taken());
                if (mark) { mark.left = listCursor.get(mark.key); marks.push(mark); }
                need.forEach((id, i) => { if (picks[i]) moves.set(id, picks[i]); });
            }
            const done = [], applied = [];
            for (const [id, newId] of moves) {
                if (!queue.includes(id) || onWall(newId)) continue;
                retile(id, newId, true);
                done.push(newId);
                applied.push([id, newId]);
            }
            if (!done.length) return;
            await loadSceneMeta(done);
            render();
            showUndo(`${done.length} tile${done.length === 1 ? '' : 's'} moved on.`, () => unshuffle(applied, marks, storedBefore));
        } finally {
            ids.forEach(id => advancing.delete(id));
        }
    }

    // Next all changes no stored entry, only the scenes moving tiles show:
    // Undo puts the old scenes back on the tiles that still show the
    // shuffled ones, and gives list slots their places back. Not if the
    // stored queue has changed since (the wall is a different one).
    async function unshuffle(applied, marks, storedBefore) {
        const before = await storedBefore;
        let items;
        try { items = await fetchConfigQueue(); } catch { return UNDO_FAILED; }
        if (before === null) return UNDO_FAILED;
        if (JSON.stringify(items) !== before) return UNDO_CHANGED;
        const back = [];
        for (const [oldId, newId] of applied) {
            if (!queue.includes(newId) || onWall(oldId) || advancing.has(newId)) continue;   // moved on since
            retile(newId, oldId, false);
            back.push(oldId);
        }
        if (!back.length) return 'Those tiles have moved on since, so Undo left them.';
        // A list goes back to where it was only when all its tiles did: a
        // shuffled scene still on the wall must not come round again.
        if (back.length === applied.length) marks.forEach(listRewind);
        await loadSceneMeta(back);
        render();
        return back.length === applied.length ? 'The tiles are back on their scenes.'
            : `${back.length} of ${applied.length} tiles are back. The others moved on since.`;
    }

    const NEXT_ALL_NONE = 'Next all: no tile on the wall moves on to other scenes.';
    function refreshShuffleBtn() {
        const btn = document.getElementById('mv-shuffle-btn');
        if (btn) setOff(btn, !queue.some(movable), NEXT_ALL_NONE, 'Next all: every moving tile goes on to its next scene');
    }

    // A tile's picture: its own video (not a crossfade's old one, which sits
    // in a layer) or its image.
    function cellMedia(cell) {
        return cell.querySelector(':scope > video, :scope > .mv-cell-img');
    }

    // A tile's aspect (width / height), or null until it is known: from its
    // media once loaded, before that from the file's size in Stash (a tile
    // waiting its turn to load gets its real shape too).
    function cellAspect(cell) {
        const m = cellMedia(cell);
        let w = 0, h = 0;
        if (m && m.tagName === 'VIDEO') { w = m.videoWidth; h = m.videoHeight; }
        else if (m) { w = m.naturalWidth; h = m.naturalHeight; }
        if (!(w > 0 && h > 0)) {
            const meta = scenes[cell.dataset.sceneId];
            if (meta?.image) { w = meta.width; h = meta.height; }
            else if (meta) { w = meta.fileWidth; h = meta.fileHeight; }
        }
        if (!(w > 0 && h > 0)) return null;
        return getTurn(cell.dataset.sceneId).r % 2 ? h / w : w / h;
    }

    // The wall is laid out again: a tile's shape is known, or changed.
    function detectAndApplyOrientation() {
        applyJustifiedLayout();
    }

    // Focus mode's layout. Tiles go in rows, in wall order; a row holds tiles
    // side by side, and two landscapes can stand stacked in one place (so they
    // fill the height of a portrait beside them). Each tile gets its video's
    // own shape at its row's natural height (the height at which the row fills
    // the width exactly), and one vertical scale then makes the rows fill the
    // screen. Tiles are aspect-fill, cropped from the middle outwards, so every
    // tile loses the same share of its picture, and only that scale decides it.
    //
    // So the split is chosen by how far the rows' natural heights add up from
    // the screen's height: for every total (in steps of 0.5% of the screen),
    // dynamic programming finds the split whose tiles come closest to an equal
    // share of the screen; then the total whose split loses least of the
    // videos, for the most even tile sizes, wins. Tried in wall order, and in
    // the order that puts each landscape next to the landscape after it (the
    // pairs the older banded layout made), so landscapes can stack beside
    // portraits. Returns one rect per aspect, in container pixels.
    //
    // Self-contained on purpose: the TV wall (multiview-ios wall/player-lib.mjs)
    // lifts this one function out of this file by name.
    function computeWallLayout(aspectRatios, containerWidth, containerHeight, gap) {
        const n = aspectRatios.length;
        const W = containerWidth, H = containerHeight;
        if (n === 0 || !(W > 0) || !(H > 0)) return [];
        const STEP = H / 200, MAXB = 500;           // totals up to 2.5 screens; beyond, one last step
        const real = aspectRatios.map(a => (a > 0 && isFinite(a) ? a : 16 / 9));
        const share = W * H / n, lnShare = Math.log(share);

        const orders = [real.map((_, i) => i)];
        const paired = [];
        let pending = -1;
        real.forEach((a, i) => {
            if (a < 1) { paired.push(i); return; }
            if (pending >= 0) { paired.splice(paired.indexOf(pending) + 1, 0, i); pending = -1; }
            else { paired.push(i); pending = i; }
        });
        if (paired.some((v, k) => v !== k)) orders.push(paired);

        // How a layout does: the share of each video it loses, how far tile
        // sizes stray from an equal share, and extra weight on the worst tile,
        // on any tile under a third of an equal share, and on a biggest tile
        // over about 4 times the smallest's area (twice as wide and twice as
        // tall; 4.5 leaves room for the gaps, which push a half-size tile just
        // past 4), so no one tile towers over another. That limit gives way
        // before a video is cut to under half: the last term weighs as much.
        // Lower is better.
        function score(rects) {
            let lost = 0, dev = 0, least = 1, small = 0, maxArea = 0, minArea = Infinity;
            rects.forEach((r, i) => {
                if (!(r.width > 0 && r.height > 0)) { lost += 1; least = 0; small = Infinity; return; }
                const b = r.width / r.height, a = real[i];
                const shown = Math.min(a, b) / Math.max(a, b);
                lost += 1 - shown;
                least = Math.min(least, shown);
                const area = r.width * r.height;
                maxArea = Math.max(maxArea, area);
                minArea = Math.min(minArea, area);
                const x = Math.log(area / share);
                dev += x * x;
                small = Math.max(small, Math.log(0.33) - x);
            });
            return lost / n + 0.25 * Math.sqrt(dev / n) + 2 * Math.max(0, 0.6 - least) + 1.5 * Math.max(0, small)
                + 10 * Math.max(0, Math.log(maxArea / minArea / 4.5)) + 10 * Math.max(0, 0.5 - least);
        }

        // Rows at their natural heights, scaled together to fill H. Edges are
        // rounded, not sizes, so the rounding spreads; the last row and the
        // last place in each row end exactly on the container's edge.
        function place(rows, ar) {
            const total = rows.reduce((t, r) => t + r.h, 0);
            const scale = (H - gap * (rows.length - 1)) / total;
            const rects = new Array(ar.length);
            let y = 0;
            rows.forEach((row, ri) => {
                const top = Math.round(y);
                const bottom = ri === rows.length - 1 ? H : Math.round(y + row.h * scale);
                let x = 0;
                row.slots.forEach((slot, si) => {
                    const inv = slot.reduce((t, k) => t + 1 / ar[k], 0);
                    const w = slot.length === 1 ? ar[slot[0]] * row.h : (row.h - gap) / inv;
                    const left = Math.round(x);
                    const right = si === row.slots.length - 1 ? W : Math.round(x + w);
                    if (slot.length === 1) {
                        rects[slot[0]] = { left, top, width: right - left, height: bottom - top };
                    } else {
                        const mid = Math.round(top + (bottom - top - gap) * (1 / ar[slot[0]]) / inv);
                        rects[slot[0]] = { left, top, width: right - left, height: mid - top };
                        rects[slot[1]] = { left, top: mid + gap, width: right - left, height: bottom - mid - gap };
                    }
                    x += w + gap;
                });
                y += row.h * scale + gap;
            });
            return rects;
        }

        let best = null, bestScore = Infinity;
        for (const order of orders) {
            // Shapes past 2.5:1 either way lay out as 2.5:1 (the crop takes the rest).
            const ar = order.map(i => Math.min(2.5, Math.max(0.4, real[i])));

            // Every row that can start at each tile: for each end and each
            // height step, the most even arrangement of places only.
            const starts = Array.from({ length: n }, () => []);
            for (let i = 0; i < n; i++) for (let j = i + 1; j <= n; j++) {
                // Stacking barely changes a tile's area (the row grows as the
                // place narrows), so once every tile of a row is far under an
                // equal share, adding more can only make it worse.
                if (j - i > 1) {
                    let sum = 0;
                    for (let k = i; k < j; k++) sum += ar[k];
                    const h0 = (W - (j - i - 1) * gap) / sum;
                    let biggest = 0;
                    for (let k = i; k < j; k++) biggest = Math.max(biggest, ar[k] * h0 * h0);
                    if (biggest < 0.15 * share) break;
                }
                const byStep = new Map();
                const slots = [];
                const walk = k => {
                    if (k === j) {
                        let num = W - (slots.length - 1) * gap, den = 0;
                        for (const s of slots) {
                            if (s.length === 1) den += ar[s[0]];
                            else { const c = 1 / (1 / ar[s[0]] + 1 / ar[s[1]]); den += c; num += gap * c; }
                        }
                        const h = num / den;
                        if (!(h > 0)) return;
                        let dev = 0;
                        for (const s of slots) {
                            if (s.length === 1) { const x = Math.log(ar[s[0]] * h * h) - lnShare; dev += x * x; }
                            else {
                                const w = (h - gap) / (1 / ar[s[0]] + 1 / ar[s[1]]);
                                for (const q of s) { const x = Math.log(Math.max(1e-9, w * w / ar[q])) - lnShare; dev += x * x; }
                            }
                        }
                        const step = Math.min(MAXB, Math.round(h / STEP));
                        const prev = byStep.get(step);
                        // Ties (within rounding) keep the first, here and below,
                        // so the iPhone app's port picks the same layout.
                        if (!prev || dev < prev.dev - 1e-9) byStep.set(step, { end: j, step, h, dev, slots: slots.map(s => s.slice()) });
                        return;
                    }
                    slots.push([k]); walk(k + 1); slots.pop();
                    if (k + 1 < j && ar[k] >= 1 && ar[k + 1] >= 1) { slots.push([k, k + 1]); walk(k + 2); slots.pop(); }
                };
                walk(i);
                for (const o of byStep.values()) starts[i].push(o);
            }

            // cost[i][b]: the least summed squared log-distance from an equal
            // share for the first i tiles, in rows whose natural heights add
            // up to b steps.
            const B = MAXB + 1;
            const cost = new Float64Array((n + 1) * B).fill(Infinity);
            const back = new Array((n + 1) * B);
            cost[0] = 0;
            for (let i = 0; i < n; i++) for (let b = 0; b < B; b++) {
                const c0 = cost[i * B + b];
                if (c0 === Infinity) continue;
                for (const o of starts[i]) {
                    const idx = o.end * B + Math.min(MAXB, b + o.step);
                    if (c0 + o.dev < cost[idx] - 1e-9) { cost[idx] = c0 + o.dev; back[idx] = [i, b, o]; }
                }
            }
            for (let b = 0; b < B; b++) {
                if (cost[n * B + b] === Infinity) continue;
                const rows = [];
                for (let i = n, bb = b; i > 0;) {
                    const [pi, pb, o] = back[i * B + bb];
                    rows.unshift(o);
                    i = pi; bb = pb;
                }
                const placed = place(rows, ar);
                const rects = new Array(n);
                order.forEach((orig, k) => { rects[orig] = placed[k]; });
                const s = score(rects);
                if (s < bestScore - 1e-9) { bestScore = s; best = rects; }
            }
        }
        return best || real.map(() => ({ left: 0, top: 0, width: W, height: H }));
    }

    function applyJustifiedLayout() {
        const grid = document.getElementById('mv-grid');
        if (!grid) return;
        const cells = [...grid.querySelectorAll('.mv-cell')];
        if (cells.length === 0) return;
        const containerWidth  = grid.clientWidth;
        const containerHeight = grid.clientHeight;
        if (containerWidth === 0 || containerHeight === 0) return;
        const GAP = 3;
        const aspectRatios = cells.map(cell => cellAspect(cell) ?? 16 / 9);
        const positions = computeWallLayout(aspectRatios, containerWidth, containerHeight, GAP);
        cells.forEach((cell, i) => {
            const p = positions[i];
            if (!p) return;
            cell.style.left   = p.left   + 'px';
            cell.style.top    = p.top    + 'px';
            cell.style.width  = p.width  + 'px';
            cell.style.height = p.height + 'px';
        });
    }

    // �"?�"? Play / Pause All �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    // Every video in a tile, a crossfade's old one included.
    function playPauseAll() {
        const videos = [...document.querySelectorAll('.mv-cell video')];
        const anyPlaying = videos.some(v => !v.paused);
        videos.forEach(v => anyPlaying ? v.pause() : v.play());
        // Each video's own 'play'/'pause' listener calls refreshPlayPauseAllBtn,
        // but call it here too so the icon updates even if the grid is empty.
        refreshPlayPauseAllBtn();
    }

    // Keeps the "Play/Pause All" icon in sync with actual per-video state,
    // which drifts from it any time a video starts/stops outside this
    // button (scene pause button, new scene added to the queue, etc.)
    function refreshPlayPauseAllBtn() {
        const videos = [...document.querySelectorAll('.mv-cell video')];
        updatePlayPauseAllBtn(videos.some(v => !v.paused));
    }

    function updatePlayPauseAllBtn(playing) {
        const btn = document.getElementById('mv-playpause-all-btn');
        if (!btn) return;
        btn.innerHTML = playing
            ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 512" aria-hidden="true"><path fill="currentColor" d="M48 64C21.5 64 0 85.5 0 112V400c0 26.5 21.5 48 48 48H80c26.5 0 48-21.5 48-48V112c0-26.5-21.5-48-48-48H48zm192 0c-26.5 0-48 21.5-48 48V400c0 26.5 21.5 48 48 48h32c26.5 0 48-21.5 48-48V112c0-26.5-21.5-48-48-48H240z"/></svg>`
            : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 384 512" aria-hidden="true"><path fill="currentColor" d="M73 39c-14.8-9.1-33.4-9.4-48.5-.9S0 62.6 0 80V432c0 17.4 9.4 33.4 24.5 41.9S58.2 482 73 473l288-176c14.3-8.7 23-24.2 23-41s-8.7-32.2-23-41L73 39z"/></svg>`;
        btn.title = playing ? 'Pause All' : 'Play All';
    }

    // �"?�"? Audio mute/unmute �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    function applyAudioCell(cell) {
        const id = cell.dataset.sceneId;
        const on = unmutedIds.has(id);
        const video = cell.querySelector('video');
        if (video) video.muted = !on;
        cell.classList.toggle('audio-active', on);
        ['.mv-cell-audio-btn', '.mv-popup-mute-btn'].forEach(sel => {
            const btn = cell.querySelector(sel);
            if (!btn) return;
            btn.classList.toggle('audio-on', on);
            btn.innerHTML = on ? ICON_VOLUME_ON : ICON_VOLUME_OFF;
            btn.title = on ? 'Mute' : 'Unmute';
        });
    }

    function toggleAudio(id) {
        // Image clips stay muted: they have no audio controls.
        if (scenes[String(id)]?.noFile || isImageKey(String(id))) return;
        getAudioCtx(); // resume on any interaction
        if (unmutedIds.has(String(id))) unmutedIds.delete(String(id));
        else unmutedIds.add(String(id));
        const cell = document.querySelector(`.mv-cell[data-scene-id="${id}"]`);
        if (cell) applyAudioCell(cell);
        updateMuteAllBtn();
    }

    function updateMuteAllBtn() {
        const btn = document.getElementById('mv-mute-all-btn');
        if (!btn) return;
        const anyUnmuted = unmutedIds.size > 0;
        btn.title = anyUnmuted ? 'Mute All' : 'Unmute All';
        btn.innerHTML = anyUnmuted
            ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 512" aria-hidden="true"><path fill="currentColor" d="M533.6 32.5C598.5 85.2 640 165.8 640 256s-41.5 170.7-106.4 223.5c-10.3 8.4-25.4 6.8-33.8-3.5s-6.8-25.4 3.5-33.8C557.5 398.2 592 331.2 592 256s-34.5-142.2-88.7-186.2c-10.3-8.4-11.8-23.5-3.5-33.8s23.5-11.8 33.8-3.5zM473.1 107c43.2 35.2 70.9 88.9 70.9 149s-27.7 113.8-70.9 149c-10.3 8.4-25.4 6.8-33.8-3.5s-6.8-25.4 3.5-33.8C475.3 341.3 496 301.1 496 256s-20.7-85.3-53.2-111.8c-10.3-8.4-11.8-23.5-3.5-33.8s23.5-11.8 33.8-3.5zm-60.5 74.5C434.1 199.1 448 225.9 448 256s-13.9 56.9-35.4 74.5c-10.3 8.4-25.4 6.8-33.8-3.5s-6.8-25.4 3.5-33.8C393.1 284.4 400 271 400 256s-6.9-28.4-17.7-37.3c-10.3-8.4-11.8-23.5-3.5-33.8s23.5-11.8 33.8-3.5zM301.1 34.8C312.6 40 320 51.4 320 64V448c0 12.6-7.4 24-18.9 29.2s-25 3.1-34.4-5.3L131.8 352H64c-35.3 0-64-28.7-64-64V224c0-35.3 28.7-64 64-64h67.8L266.7 40.1c9.4-8.4 22.9-10.7 34.4-5.3z"/></svg>`
            : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 576 512" aria-hidden="true"><path fill="currentColor" d="M301.1 34.8C312.6 40 320 51.4 320 64V448c0 12.6-7.4 24-18.9 29.2s-25 3.1-34.4-5.3L131.8 352H64c-35.3 0-64-28.7-64-64V224c0-35.3 28.7-64 64-64h67.8L266.7 40.1c9.4-8.4 22.9-10.7 34.4-5.3zM425 167l55 55 55-55c9.4-9.4 24.6-9.4 33.9 0s9.4 24.6 0 33.9l-55 55 55 55c9.4 9.4 9.4 24.6 0 33.9s-24.6 9.4-33.9 0l-55-55-55 55c-9.4 9.4-24.6 9.4-33.9 0s-9.4-24.6 0-33.9l55-55-55-55c-9.4-9.4-9.4-24.6 0-33.9s24.6-9.4 33.9 0z"/></svg>`;
    }

    function toggleMuteAll() {
        getAudioCtx();
        if (unmutedIds.size > 0) {
            unmutedIds.clear();
        } else {
            queue.forEach(id => typeof id === 'string' && !isImageKey(id) && !isNoneKey(id) && !scenes[id]?.noFile && unmutedIds.add(id));
        }
        document.querySelectorAll('.mv-cell').forEach(applyAudioCell);
        // A crossfade's old scene too, which no longer has a tile.
        if (leaving && !unmutedIds.has(leaving.id)) leaving.video.muted = true;
        updateMuteAllBtn();
    }

    // �"?�"? Seek �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    let activeSeek = null; // { seekbar, fill, video, id, ratio }
    // A tap on a seek bar sends mouse events after its pointer events, and
    // the pointer events have seeked already (see the seekbar's pointerdown).
    let touchSeekEndedAt = -Infinity;
    const TAP_MOUSE_MS = 1000;

    // ── Seek zone ──────────────────────────────────────────────────────────
    // One cell at a time is "in the zone": pointer near its bottom edge, or the
    // cell currently being dragged. Reading a rect per mousemove would force a
    // sync layout on every move, so the work is coalesced to one frame.

    let seekZoneCell = null;
    let zonePending = null;
    let zoneRaf = 0;

    function queueSeekZone(e) {
        zonePending = { target: e.target, x: e.clientX, y: e.clientY };
        if (zoneRaf) return;
        zoneRaf = requestAnimationFrame(() => {
            zoneRaf = 0;
            const p = zonePending;
            zonePending = null;
            if (p) updateSeekZone(p);
        });
    }

    function setSeekZoneCell(cell) {
        if (cell === seekZoneCell) return;
        if (seekZoneCell) seekZoneCell.classList.remove('mv-seek-zone');
        seekZoneCell = cell;
        if (seekZoneCell) seekZoneCell.classList.add('mv-seek-zone');
    }

    function updateSeekZone(p) {
        // render() can replace the cell we were holding; drop the detached node.
        if (seekZoneCell && !seekZoneCell.isConnected) seekZoneCell = null;
        // A drag owns the zone until it ends, even if the pointer wanders off
        // the cell (the bar is still what the user is manipulating).
        const dragging = activeSeek || activeLoopDrag;
        const cell = dragging
            ? (activeSeek ? activeSeek.seekbar.closest('.mv-cell') : activeLoopDrag.cell)
            : (p.target && p.target.closest && !p.target.closest('#mv-cell-menu') ? p.target.closest('.mv-cell') : null);
        // Image clips have no seekbar.
        if (!cell || !cell.querySelector('.mv-seekbar')) { setSeekZoneCell(null); return; }

        const rect = cell.getBoundingClientRect();
        if (!dragging && p.y < rect.bottom - SEEK_ZONE_PX) { setSeekZoneCell(null); return; }
        setSeekZoneCell(cell);
        // A seek drag paints its own target, which diverges from the pointer
        // once the fine modifier scales the travel down.
        if (!activeSeek && rect.width) paintSeekTime(cell, rect, (p.x - rect.left) / rect.width);
    }

    // The readout reports the time the cell would seek to. The bar spans the
    // cell, so the cell rect and the bar rect are interchangeable here.
    function paintSeekTime(cell, rect, rawRatio, suffix = '') {
        const readout = cell.querySelector('.mv-seek-time');
        if (!readout) return;
        const id = cell.dataset.sceneId;
        const video = cell.querySelector('video');
        const duration = totalDuration(id, video);
        if (!duration) { readout.textContent = ''; return; }
        const ratio = Math.max(0, Math.min(1, rawRatio));
        readout.textContent = fmtTime(ratio * duration) + ' / ' + fmtTime(duration) + suffix;
        // Cells clip their overflow, so hold the centred bubble far enough in
        // from either edge that it stays whole at 0% and 100%.
        const margin = rect.width ? (readout.offsetWidth / 2 + 4) / rect.width : 0;
        readout.style.left = (100 * Math.max(margin, Math.min(1 - margin, ratio))) + '%';
    }

    function updateSeekFill(e) {
        if (!activeSeek) return;
        const rect = activeSeek.seekbar.getBoundingClientRect();
        if (!rect.width) return;

        // Travel from the grab point, scaled. At gain 1 this is identical to
        // reading the pointer position absolutely, so ordinary drags are
        // unchanged; only the fine modifier makes the two differ.
        const fine = isFineSeek(e);
        if (fine !== activeSeek.fine) {
            // Re-anchor on press or release so the fill can't jump mid-drag.
            activeSeek.fine = fine;
            activeSeek.originX = e.clientX;
            activeSeek.originRatio = activeSeek.ratio;
        }
        const travel = (e.clientX - activeSeek.originX) * (fine ? FINE_DRAG_GAIN : 1);
        if (travel) activeSeek.moved = true;
        const ratio = Math.max(0, Math.min(1, activeSeek.originRatio + travel / rect.width));
        activeSeek.ratio = ratio;
        const zoneCell = activeSeek.seekbar.closest('.mv-cell');
        if (zoneCell) paintSeekTime(zoneCell, rect, ratio);
        activeSeek.fill.style.transform = 'scaleX(' + ratio + ')';
    }

    function commitSeek() {
        if (!activeSeek || activeSeek.ratio == null) return;
        // A fine grab that never moved is a click to start refining, not a
        // seek request. Committing it would restart the transcode for nothing.
        if (activeSeek.fine && !activeSeek.moved) return;
        const { video, id, ratio } = activeSeek;
        // A single click fires both mousedown and mouseup, each calling
        // commitSeek with the same ratio. Without this guard the transcoder
        // gets two back-to-back src reassignments at the same offset.
        if (activeSeek.lastCommittedRatio === ratio) return;
        activeSeek.lastCommittedRatio = ratio;
        const duration = totalDuration(id, video);
        if (!duration) return;

        const targetTime = ratio * duration;
        const currentSrc = video.getAttribute('src');

        if (isTranscodeUrl(currentSrc)) {
            seekBases.set(id, targetTime);
            showSpinner(document.querySelector(`.mv-cell[data-scene-id="${id}"]`));
            resourceKeepingPlayState(video, withStart(stripStart(currentSrc), targetTime));
        } else {
            video.currentTime = targetTime;
        }
    }

    // �"?�"? Volume popup �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    function closeAllPopups() {
        openPopupId = null;
        document.querySelectorAll('.mv-cell.mv-popup-open').forEach(cell => {
            cell.classList.remove('mv-popup-open');
            const p = cell.querySelector('.mv-vol-popup');
            if (p) p.classList.remove('is-open');
        });
    }

    function togglePopup(id) {
        if (openPopupId === id) { closeAllPopups(); return; }
        closeAllPopups();
        openPopupId = id;
        const cell = document.querySelector(`.mv-cell[data-scene-id="${id}"]`);
        if (!cell) return;
        cell.classList.add('mv-popup-open');
        const p = cell.querySelector('.mv-vol-popup');
        if (p) p.classList.add('is-open');
    }

    // �"?�"? Render �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    // Static cell for a scene with nothing to play: a message, the title
    // link and the remove control. No <video>, so no requests at all.
    function buildNoFileCell(cell, id) {
        const missing = !!scenes[id]?.missing;
        const image = isImageKey(id);
        cell.classList.add('mv-cell--nofile');

        const msg = document.createElement('div');
        msg.className = 'mv-nofile';
        const head = document.createElement('strong');
        head.textContent = missing ? (image ? 'Image not found' : 'Scene not found') : 'No file';
        const sub = document.createElement('span');
        sub.textContent = image
            ? (missing ? 'This image is no longer in Stash.' : 'This image has no file in Stash.')
            : (missing ? 'This scene is no longer in Stash.' : 'This scene has no video file in Stash.');
        msg.append(head, sub);

        const overlay = document.createElement('div');
        overlay.className = 'mv-cell-overlay';
        const titleEl = document.createElement('a');
        titleEl.className = 'mv-cell-title';
        titleEl.href = image ? `/images/${imageIdOf(id)}` : `/scenes/${sceneOf(id)}`;
        titleEl.target = '_blank';
        titleEl.rel = 'noopener';
        titleEl.textContent = scenes[id]?.title || sceneOf(id);
        titleEl.addEventListener('click', e => e.stopPropagation());

        const controls = document.createElement('div');
        controls.className = 'mv-cell-controls';
        const removeBtn = document.createElement('button');
        removeBtn.className = 'mv-cell-btn mv-cell-remove';
        removeBtn.innerHTML = ICON_REMOVE;
        removeBtn.title = 'Remove';
        removeBtn.addEventListener('click', e => {
            e.stopPropagation();
            removeScene(id);
        });
        controls.append(removeBtn);
        overlay.append(titleEl, controls);
        cell.append(msg, overlay);
    }

    // A following tile whose source finds nothing: dark, with what it
    // follows and why it is empty, and what to do about it: More of (pick
    // another source) or Remove. Try again, its ⏭ (moveOn), which keeps
    // the tile dark if still nothing, shows when Stash did not answer.
    const NOTHING_HEAD = { none: 'Nothing matches', taken: 'Every match is on the wall', failed: 'Stash did not answer' };
    const NOTHING_AGAIN = { none: 'Still nothing matches', taken: 'Every match is still on the wall', failed: 'Stash did not answer' };
    function buildNothingCell(cell, id) {
        cell.classList.add('mv-cell--nofile', 'mv-cell--nothing');
        const msg = document.createElement('div');
        msg.className = 'mv-nofile';
        const head = document.createElement('strong');
        const label = document.createElement('span');
        label.className = 'mv-filter-label';
        const row = document.createElement('div');
        row.className = 'mv-nothing-actions';
        const again = document.createElement('button');
        again.type = 'button';
        again.className = 'mv-nothing-btn mv-nothing-again';
        again.textContent = 'Try again';
        again.addEventListener('click', e => { e.stopPropagation(); advanceFilterCell(id); });
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'mv-nothing-btn mv-nothing-more';
        more.textContent = 'More of';
        more.title = 'Pick another performer, tag or studio for this tile';
        more.setAttribute('aria-haspopup', 'dialog');
        more.addEventListener('click', e => { e.stopPropagation(); openNothingMenu(cell, more); });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'mv-nothing-btn mv-cell-remove';
        remove.textContent = 'Remove';
        remove.addEventListener('click', e => { e.stopPropagation(); removeScene(id); });
        row.append(again, more, remove);
        msg.append(head, label, row);
        cell.append(msg);
        paintNothing(cell, id);
    }

    // `again`: after Try again (or ⏭, Next all) found nothing either, so
    // the press visibly did something.
    function paintNothing(cell, id, again = false) {
        const why = nothingWhy.get(id) || 'none';
        cell.querySelector('.mv-nothing-again').hidden = why !== 'failed';
        cell.querySelector('.mv-nofile strong').textContent = (again ? NOTHING_AGAIN : NOTHING_HEAD)[why];
        cell.querySelector('.mv-filter-label').textContent = sourceLabel(filterBackedCells.get(id), id);
        cell.title = why === 'taken' ? 'Every scene this tile follows is on another tile. Remove one, or this tile.'
            : why === 'failed' ? 'Stash did not answer when this tile looked for a scene.'
            : 'No scene in Stash matches what this tile follows.';
    }

    // A dark tile's More of: it has no scene to take names from, so it
    // gets the Add panel's search. A pick, and this tile follows it, with
    // Unplayed only as the tile had it. Picking what it follows already
    // is Try again.
    function openNothingMenu(cell, btn) {
        const id = cell.dataset.sceneId;
        const open = document.getElementById('mv-cell-menu');
        closeCellMenu();
        if (open && open.dataset.sceneId === id) return;
        const was = filterBackedCells.get(id);
        if (!was) return;

        const menu = document.createElement('div');
        menu.id = 'mv-cell-menu';
        menu.className = 'mv-cm-another';
        menu.dataset.sceneId = id;
        menu.setAttribute('role', 'dialog');
        menu.setAttribute('aria-label', 'More of');
        const follows = document.createElement('div');
        follows.className = 'mv-cm-follows';
        follows.textContent = 'Follows ' + sourceLabel(was, id);
        const heading = document.createElement('div');
        heading.className = 'mv-cm-heading';
        heading.textContent = 'More of';

        const want = { performer: null, tag: null, studio: null, unplayed: isUnplayed(was) };
        const note = document.createElement('div');
        note.className = 'mv-cm-note';
        note.textContent = 'Pick a performer, tag or studio and this tile follows it.';
        const say = (text, error) => { note.textContent = text; note.classList.toggle('is-error', !!error); };
        let busy = false;
        const pickIt = async it => {
            if (busy) return;
            const item = addItem({ ...want, [it.kind]: { id: String(it.id), name: it.name } });
            rememberName(it.kind, it.id, it.name);
            if (sameFilter(item, was)) { closeCellMenu(); advanceFilterCell(id); return; }
            busy = true;
            say('Finding a scene…');
            let why = null;
            try { why = await followItem(id, item, it.name, noScenesWhy(item)); }
            catch { why = 'Stash did not answer. Try again.'; }
            busy = false;
            if (!why) { closeCellMenu(); return; }
            if (menu.isConnected) say(why, true);
        };
        const picker = makeSourcePicker(want, () => {}, pickIt);
        picker.classList.add('mv-pick--flow');

        const unplayedRow = document.createElement('label');
        unplayedRow.className = 'mv-menu-check';
        const unplayedBox = document.createElement('input');
        unplayedBox.type = 'checkbox';
        unplayedBox.className = 'mv-toggle';
        unplayedBox.checked = want.unplayed;
        unplayedBox.addEventListener('change', () => { want.unplayed = unplayedBox.checked; });
        const unplayedText = document.createElement('span');
        unplayedText.textContent = 'Unplayed only';
        unplayedRow.append(unplayedText, unplayedBox);

        menu.append(follows, heading, picker, unplayedRow, note);
        mountCellMenu(menu, cell, btn);
        // The keyboard comes up on a phone only when asked for.
        if (!asSheet()) picker.querySelector('.mv-pick-input').focus();
    }

    // A tile going: its play time sent, its stream and timers stopped, its
    // Web Audio let go.
    function removeCell(cell) {
        const v = cell.querySelector('video');
        if (v) {
            teardownPlayTracking(v);
            v._mvCleanup?.();
            disconnectAudio(cell.dataset.sceneId, v);
        }
        // An animated image keeps decoding until its source goes.
        cell.querySelector(':scope > .mv-cell-img')?.removeAttribute('src');
        compactObserver.unobserve(cell);
        cell.remove();
    }

    // An image clip's tile: the clip on a loop, muted, with its title, its O
    // counter and remove. No seekbar, loop marks or play counts: a clip is a
    // few seconds that repeat, and Stash keeps no plays for images. A still
    // image shows as it is.
    function buildImageCell(cell, key) {
        const known = !!scenes[key];
        const meta = scenes[key] || {};
        cell.classList.add('mv-cell--image');
        // Its lookup failed (Stash busy or away): try it as a video, which
        // most clips are, and show it as an image if it won't play.
        const asVideo = known ? meta.asVideo : true;

        let media;
        if (asVideo) {
            media = document.createElement('video');
            media._mvImage = true;   // a short file that loads whole (see videosLoading)
            media.muted = true;
            media.loop = true;
            media.autoplay = true;
            media.playsInline = true;
            media.disablePictureInPicture = true;
            media.addEventListener('loadedmetadata', detectAndApplyOrientation, { once: true });
            media.addEventListener('play', refreshPlayPauseAllBtn);
            media.addEventListener('pause', refreshPlayPauseAllBtn);
            media._mvCleanup = () => {
                try { media.pause(); media.removeAttribute('src'); media.load(); } catch {}
            };
        } else {
            media = makeImageMedia();
        }

        const overlay = document.createElement('div');
        overlay.className = 'mv-cell-overlay';
        const titleEl = document.createElement('a');
        titleEl.className = 'mv-cell-title';
        titleEl.href = `/images/${imageIdOf(key)}`;
        titleEl.target = '_blank';
        titleEl.rel = 'noopener';
        titleEl.textContent = meta.title || imageIdOf(key);
        titleEl.addEventListener('click', e => e.stopPropagation());

        const controls = document.createElement('div');
        controls.className = 'mv-cell-controls';
        const oBtn = document.createElement('button');
        oBtn.className = 'mv-cell-btn mv-o-btn';
        oBtn.title = 'Increment O counter';
        oBtn.innerHTML = `${ICON_SWEAT}<span>${meta.oCount ?? 0}</span>`;
        oBtn.addEventListener('click', e => {
            e.stopPropagation();
            incrementO(key);
        });
        const removeBtn = document.createElement('button');
        removeBtn.className = 'mv-cell-btn mv-cell-remove';
        removeBtn.innerHTML = ICON_REMOVE;
        removeBtn.title = 'Remove';
        removeBtn.addEventListener('click', e => {
            e.stopPropagation();
            removeScene(key);
        });
        controls.append(oBtn, makeMoreButton(cell), removeBtn);
        overlay.append(titleEl);

        // A video clip can pause; a GIF can't.
        let centerControls = null;
        if (asVideo) {
            const playPauseBtn = document.createElement('button');
            playPauseBtn.className = 'mv-cell-playpause';
            playPauseBtn.innerHTML = ICON_PAUSE;
            playPauseBtn.title = 'Pause';
            playPauseBtn.addEventListener('click', e => {
                e.stopPropagation();
                if (media.paused) media.play().catch(() => {}); else media.pause();
            });
            media.addEventListener('pause', () => { playPauseBtn.innerHTML = ICON_PLAY; playPauseBtn.title = 'Play'; });
            media.addEventListener('play', () => { playPauseBtn.innerHTML = ICON_PAUSE; playPauseBtn.title = 'Pause'; });
            centerControls = document.createElement('div');
            centerControls.className = 'mv-cell-center-controls';
            centerControls.append(playPauseBtn);
            overlay.append(centerControls);
        }
        overlay.append(controls);

        cell.append(media, overlay);
        const src = meta.src || `/image/${encodeURIComponent(imageIdOf(key))}/image`;
        if (!known) {
            media.addEventListener('error', () => {
                if (!media.isConnected) return;
                media._mvCleanup?.();
                const img = makeImageMedia();
                img.src = src;
                media.replaceWith(img);
                centerControls?.remove();
                refreshPlayPauseAllBtn();
            }, { once: true });
            retryImageMeta(key, cell);
        }
        media.src = src;
    }

    function makeImageMedia() {
        const img = document.createElement('img');
        img.className = 'mv-cell-img';
        img.alt = '';
        img.draggable = false;
        img.decoding = 'async';
        img.addEventListener('load', detectAndApplyOrientation, { once: true });
        return img;
    }

    function render() {
        const grid = document.getElementById('mv-grid');
        const empty = document.getElementById('mv-empty');
        const titleEl = document.getElementById('mv-title');

        carryTileStores();
        refreshShuffleBtn();
        const menuFor = document.getElementById('mv-cell-menu')?.dataset.sceneId;
        if (menuFor && !queue.includes(menuFor)) closeCellMenu();

        if (queue.length === 0) {
            finishLeaving();
            for (const cell of Array.from(grid.children)) removeCell(cell);
            grid.innerHTML = '';
            grid.className = 'layout-1x1';
            empty.style.display = 'flex';
            titleEl.textContent = 'Stash Multiview';
            closeMenuPanel();
            mountEmptyAdd(true);
            return;
        }

        empty.style.display = 'none';
        mountEmptyAdd(false);
        document.getElementById('mv-menu-panel')?._mvPaint?.();
        titleEl.textContent = `${queue.length} tile${queue.length > 1 ? 's' : ''}`;

        const layout = autoLayout(queue.length);
        grid.className = 'layout-' + layout;
        // Correct layout immediately if videos already have dimensions (re-render case)
        detectAndApplyOrientation();

        // Snapshot existing cells so add/cleanup use O(1) Map/Set lookups
        // instead of N querySelector + N queue.includes (O(N^2)). Newly
        // created cells sit at lower indices than the iterator, so the
        // refCell forward-search never needs to see them.
        const existing = new Map();
        for (const cell of grid.children) {
            const cid = cell.dataset.sceneId;
            if (cid && !existing.has(cid)) existing.set(cid, cell); // canonical = first cell per id
        }
        const queueSet = new Set(queue);
        for (const cell of grid.children) if (queueSet.has(cell.dataset.sceneId)) cell._mvKind?.();
        for (const k of [...tileHistory.keys()]) if (!queueSet.has(k)) tileHistory.delete(k);
        // The only tile, for a crossfade into the one replacing it.
        const soleOld = crossfadeMs() > 0 && grid.children.length === 1 ? grid.children[0] : null;
        const created = [];   // this pass's new videos
        let addedCells = 0;
        // Turns to load (see videoCap): those free, and those of the tiles
        // going now, so a tile taking another's place (Next, Auto Next)
        // takes its turn too, not the last place in the line.
        let freeTurns = videoCap() - videosLoading();
        for (const cell of grid.children) {
            if (!queueSet.has(cell.dataset.sceneId) && cell.querySelector(':scope > video')?._mvTurn > 0) freeTurns++;
        }

        // Insert at correct queue position instead of appending to end, and
        // register the new cell so a duplicate of this id later in the same
        // queue (two filter slots resolving to the same scene, etc.) is
        // skipped instead of spawning a second cell with the same id.
        const insertCell = (cell, id, idx) => {
            applyTurn(cell);
            compactObserver.observe(cell);
            let refCell = null;
            for (let i = idx + 1; i < queue.length; i++) {
                const nextId = queue[i];
                if (typeof nextId !== 'string') continue;
                const next = existing.get(nextId);
                if (next) { refCell = next; break; }
            }
            grid.insertBefore(cell, refCell);
            existing.set(id, cell);
            addedCells++;
        };

        // Add new cells at their correct queue position (before removal to avoid layout flash)
        let newCellOrdinal = 0; // counts only cells created this pass, for stream stagger
        queue.forEach((id, idx) => {
            if (typeof id !== 'string') return;
            if (existing.has(id)) return;

            const cell = document.createElement('div');
            const isFilterBacked = filterBackedCells.has(id);
            cell.className = 'mv-cell' + (isFilterBacked ? ' mv-cell--filter' : '');
            cell.dataset.sceneId = id;

            // A scene with no file (or one that no longer exists) has nothing
            // to stream: a <video> for it would only 404 and retry. Show a
            // static cell that says why and keeps the remove control. The
            // scene stays in the shared queue until someone removes it. A
            // filter slot moves on to its next scene, as at clip end.
            if (scenes[id]?.noFile) {
                buildNoFileCell(cell, id);
                insertCell(cell, id, idx);
                if (isFilterBacked && !filterSetsFileCount(filterBackedCells.get(id)?.filter)) advanceFilterCell(id);
                return;
            }

            if (isImageKey(id)) {
                buildImageCell(cell, id);
                insertCell(cell, id, idx);
                return;
            }

            if (isNoneKey(id)) {
                buildNothingCell(cell, id);
                insertCell(cell, id, idx);
                return;
            }

            const staggerSlot = newCellOrdinal++;


            const baseSrc = pickStream(id);
            const cellLoop = isFilterBacked ? null : getLoop(id);
            const resumeTime = startTimeFor(id, isFilterBacked);
            // A video got ready ahead for this same stream and place
            // (multiViewPreload) is taken over: the tile starts at once.
            const warmVideo = takeWarm(id, baseSrc, resumeTime) || takeAutoWarm(id, baseSrc, resumeTime);
            const video = warmVideo || document.createElement('video');
            video._mvTile = true;
            // A tile waiting for its turn (see videoCap) has no stream, and
            // plays nothing until it has one: Play All, a shortcut or its
            // button would only count a play and run its clock.
            video.play = () => video._mvTurn > 0 ? HTMLMediaElement.prototype.play.call(video) : Promise.resolve();
            const isTranscodeSrc = isTranscodeUrl(baseSrc);
            // A transcode resumed via ?start= only contains [resumeTime, end], so
            // native loop would replay just that tail forever. Start it unlooped
            // and re-seat to the full scene when the first partial pass ends.
            const resumedTranscode = resumeTime > 0 && isTranscodeSrc && !isFilterBacked && !cellLoop;
            // Where a stream that has no metadata yet will start (see
            // toTranscode): its clock says 0 until then.
            let startAt = resumeTime;
            // Assigning src kicks off the load/transcode. Deferred + staggered
            // (invoked from the staggered start below) so a full grid doesn't
            // fire every transcode request at the same instant.
            const applyInitialSrc = () => {
                if (warmVideo) {
                    // Its stream is open at resumeTime already. Replay what it
                    // has been through for the handlers wired above, then play
                    // (takeWarm paused it, so `play` and the rest follow).
                    if (resumeTime > 0 && isTranscodeSrc) seekBases.set(id, resumeTime);
                    if (video.readyState >= 1) video.dispatchEvent(new Event('loadedmetadata'));
                    if (video.readyState >= 3) video.dispatchEvent(new Event('canplay'));
                    video.play().catch(() => {});
                    return;
                }
                if (resumeTime > 0 && isTranscodeSrc) {
                    // Transcode resume is reliable via ?start=; currentTime seeking
                    // on a live transcode is not.
                    seekBases.set(id, resumeTime);
                    video.src = withStart(baseSrc, resumeTime);
                } else {
                    video.src = baseSrc;
                    startAt = resumeTime;
                    if (resumeTime > 0) {
                        video.addEventListener('loadedmetadata', () => {
                            try { video.currentTime = resumeTime; } catch {}
                        }, { once: true });
                    }
                }
            };
            video.autoplay = true;
            // A cell with an A/B loop drives its own restarts (native loop goes
            // back to 0, not to A), so native looping stays off while one is set.
            video.loop = !isFilterBacked && !resumedTranscode && !cellLoop;
            if (resumedTranscode) seatFullSceneAfterPartialPass(id, video, baseSrc);
            video.muted = !unmutedIds.has(id);
            video.playsInline = true;
            video.disablePictureInPicture = true;

            video.addEventListener('ended', () => { if (filterBackedCells.has(id)) advanceFilterCell(id); });

            // ── Stall recovery (loop-proof) ──────────────────────────────
            // Re-source a stalled/errored stream from the effective playhead,
            // bounded so a flaky/dead stream can't hammer the shared transcoder
            // or strobe the grid:
            //  - cooldown between attempts (a pending attempt is deferred, not
            //    dropped, so a dead stream that emits no further events still
            //    gets retried);
            //  - MAX_RECOVERIES budget that is FORGIVEN one at a time only after
            //    an *uninterrupted* healthy window — a stall before the window
            //    completes forfeits the forgiveness, so a tight stall loop walks
            //    the budget up to the cap instead of resetting it every cycle;
            //  - once the budget is exhausted we give up (gaveUp): filter cells
            //    advance to another scene, fixed cells stop, and no further
            //    event re-enters recovery.
            let stallWatchdog = null;
            let recoveryCount = 0;
            let lastRecoveryAt = 0;
            let sustainedPlayTimer = null;
            let cellTornDown = false;
            let gaveUp = false;
            const clearStallWatchdog = () => {
                if (stallWatchdog) { clearTimeout(stallWatchdog); stallWatchdog = null; }
            };
            const recoverVideo = () => {
                if (cellTornDown || gaveUp) return;
                clearStallWatchdog();
                const now = performance.now();
                const sinceLast = now - lastRecoveryAt;
                if (lastRecoveryAt > 0 && sinceLast < RECOVERY_COOLDOWN_MS) {
                    // Still cooling down. Don't drop this attempt — a dead
                    // stream often emits no further `waiting`/`error`, so we
                    // must re-arm the retry ourselves once the cooldown elapses.
                    stallWatchdog = setTimeout(recoverVideo, RECOVERY_COOLDOWN_MS - sinceLast);
                    return;
                }
                if (recoveryCount >= MAX_RECOVERIES) {
                    // A direct stream that keeps failing moves to the
                    // transcode, with a fresh budget.
                    if (toTranscode(false)) return;
                    // Out of budget. Stop hammering the transcoder and don't
                    // re-enter on subsequent events. Filter cells advance to a
                    // different scene (a fresh cell with a fresh budget); fixed
                    // cells just stop on the last frame.
                    gaveUp = true;
                    if (filterBackedCells.has(id)) advanceFilterCell(id);
                    return;
                }
                recoveryCount++;
                lastRecoveryAt = now;
                const currentSrc = video.getAttribute('src') || '';
                let t = effectivePlayhead(video, id);
                const dur = totalDuration(id, video);
                if (dur && t > dur - 0.5) t = Math.max(0, dur - 0.5); // never re-source past EOF
                if (isTranscodeUrl(currentSrc)) {
                    seekBases.set(id, t);
                    video.src = withStart(stripStart(currentSrc), t);
                } else {
                    video.load();
                    startAt = t;
                    video.addEventListener('loadedmetadata', () => {
                        try { video.currentTime = t; } catch {}
                    }, { once: true });
                }
                video.play().catch(() => {});
            };
            video.addEventListener('waiting', () => {
                if (gaveUp) return;
                clearStallWatchdog();
                // A stall forfeits the in-progress healthy window so a tight
                // stall loop can never earn budget back (see `playing`).
                clearTimeout(sustainedPlayTimer);
                stallWatchdog = setTimeout(recoverVideo, STALL_TIMEOUT_MS);
            });
            video.addEventListener('playing', () => {
                clearStallWatchdog();
                // Forgive ONE past recovery per uninterrupted healthy window, so
                // a stream that recovers and then plays well isn't stuck near the
                // cap — but `waiting` cancels this timer, so a stream that keeps
                // stalling before the window completes never refills its budget.
                clearTimeout(sustainedPlayTimer);
                sustainedPlayTimer = setTimeout(() => {
                    recoveryCount = Math.max(0, recoveryCount - 1);
                }, SUSTAINED_PLAY_MS);
            });

            // ── Sound over a black tile ──────────────────────────────────
            // A browser that can't decode the picture (HEVC in Chromium on
            // Linux without VA-API, say) plays the sound over a black tile:
            // the clock runs, no frame comes and no error fires. A tile that
            // plays like that for a few seconds moves to Stash's transcode
            // from where it is. Only while it plays in view in a visible page:
            // a paused tile or a background tab shows no frames either.
            let pictureSettled = isTranscodeSrc;
            // From a direct stream that can't go on to Stash's transcode, from
            // where it is: no picture, a file this browser can't play, or one
            // that kept failing (see recoverVideo). The scene takes the
            // transcode from then on, and with `codecToo` its codec (see
            // noteNoPicture). False on the transcode already, or with none
            // on offer.
            const toTranscode = (codecToo) => {
                const src = video.getAttribute('src') || '';
                if (cellTornDown || !src || isTranscodeUrl(src)) return false;
                noteNoPicture(id, codecToo);
                pictureSettled = true;
                const next = pickStream(id);
                if (!isTranscodeUrl(next)) return false;
                const t = video.readyState >= 1 ? effectivePlayhead(video, id) : startAt;
                clearStallWatchdog();
                gaveUp = false;
                recoveryCount = 0;
                showSpinner(cell);
                seekBases.set(id, t > 0 ? t : 0);
                video.src = t > 0 ? withStart(next, t) : next;
                applyLoopState(id, video);
                video.play().catch(() => {});
                return true;
            };
            // A file this browser can't play as it is goes to the transcode
            // at once; any other error is tried again (see recoverVideo). A
            // tile waiting its turn (see videoCap) has no stream to try.
            video.addEventListener('error', () => {
                if (!video.getAttribute('src')) return;
                if (cantPlayAsIs(video.error?.code) && toTranscode(true)) return;
                recoverVideo();
            });
            let framesSeen = 0, blindFor = 0, lastClock = null, frameAsked = false;
            const askForFrame = () => {
                if (frameAsked || !video.requestVideoFrameCallback) return;
                frameAsked = true;
                video.requestVideoFrameCallback(() => { frameAsked = false; framesSeen++; });
            };
            const framesShown = () => {
                if (framesSeen) return true;
                const q = video.getVideoPlaybackQuality?.();
                return q ? q.totalVideoFrames > 0 : !video.requestVideoFrameCallback;
            };
            if (!pictureSettled) askForFrame();
            video.addEventListener('loadstart', () => {
                framesSeen = 0; blindFor = 0; lastClock = null;
                pictureSettled = isTranscodeUrl(video.getAttribute('src') || '');
                if (!pictureSettled) askForFrame();
            });
            video.addEventListener('timeupdate', () => {
                if (pictureSettled || cellTornDown) return;
                const now = video.currentTime;
                const step = lastClock == null ? 0 : now - lastClock;
                lastClock = now;
                if (video.paused || video.seeking || document.visibilityState !== 'visible' || !video.getClientRects().length) {
                    blindFor = 0;
                    return;
                }
                if (video.videoWidth > 0 && framesShown()) {
                    pictureSettled = true;
                    const codec = scenes[id]?.codec;
                    if (codec) pictureCodecs.add(codec);
                    return;
                }
                if (step > 0 && step < 1) blindFor += step;
                if (blindFor < NO_PICTURE_AFTER_S) return;
                // To the transcode; with none on offer, the sound plays on.
                toTranscode(true);
            });
            // The tile's timers stop, and no recovery starts; the video plays
            // on (a crossfade's old one, see crossfadeOut).
            video._mvRetire = () => {
                cellTornDown = true;
                clearStallWatchdog();
                clearTimeout(sustainedPlayTimer);
                clearTimeout(seekingSpinnerTimer); // declared below in the same cell scope; only ever called on a later render's teardown
                // Cancel any queued wheel-seek so it can't fire applyWheelSeek on
                // this now-detached video and resurrect a seekBases entry. Only
                // this video's: by the end of a crossfade a new tile for the
                // same scene can have one of its own.
                const pw = wheelPending.get(id);
                if (pw && pw.video === video) { clearTimeout(pw.timeout); wheelPending.delete(id); }
            };
            video._mvCleanup = () => {
                video._mvRetire();
                try { video.pause(); video.removeAttribute('src'); video.load(); } catch {}
            };

            // Its turn to load (see videoCap), after `delay` ms: its stream
            // starts, or goes on from where it stopped if it gave its turn up.
            let parkedAt = null;
            cell._mvGo = (delay = 0) => {
                const turn = video._mvTurn = ++streamTurns;
                cell.classList.remove('mv-waiting');
                cell.removeAttribute('title');
                const go = () => {
                    if (cellTornDown || video._mvTurn !== turn) return;
                    if (parkedAt == null) { applyInitialSrc(); return; }
                    const t = parkedAt;
                    parkedAt = video._mvParkedAt = null;
                    gaveUp = false;
                    recoveryCount = 0;
                    const src = pickStream(id);
                    showSpinner(cell);
                    if (t > 0 && isTranscodeUrl(src)) {
                        seekBases.set(id, t);
                        video.src = withStart(src, t);
                    } else {
                        seekBases.delete(id);
                        video.src = src;
                        startAt = t;
                        if (t > 0) video.addEventListener('loadedmetadata', () => { try { video.currentTime = t; } catch {} }, { once: true });
                    }
                    applyLoopState(id, video);
                    video.play().catch(() => {});
                };
                if (delay > 0) setTimeout(go, delay); else go();
            };
            // No turn yet, or it gave its turn up: no stream, its
            // screenshot, and why it waits. Where it is in the scene stays
            // what it was (see effectivePlayhead), for its saved place.
            cell._mvWait = () => {
                if (video.getAttribute('src')) parkedAt = video._mvParkedAt = effectivePlayhead(video, id);
                else if (parkedAt == null) video._mvParkedAt = resumeTime;
                video._mvTurn = 0;
                clearStallWatchdog();
                clearTimeout(sustainedPlayTimer);
                try { video.pause(); video.removeAttribute('src'); video.load(); } catch {}
                if (!video.poster) video.poster = screenshotOf(id);
                cell.classList.add('mv-waiting');
                cell.title = WAIT_TITLE;
                if (!cell.querySelector(':scope > .mv-wait-note')) {
                    const note = document.createElement('div');
                    note.className = 'mv-wait-note';
                    note.textContent = WAIT_NOTE;
                    cell.appendChild(note);
                }
                showCapNote();
            };

            video.addEventListener('loadedmetadata', () => {
                connectAudio(id, video);
                detectAndApplyOrientation();
            }, { once: true });

            setupPlayTracking(id, video);

            const loadingDiv = document.createElement('div');
            loadingDiv.className = 'mv-loading';
            loadingDiv.innerHTML = '<div class="mv-spinner"></div>';
            video.addEventListener('canplay', () => {
                loadingDiv.remove();
                detectAndApplyOrientation();
            }, { once: true });

            // Final fallback: videoWidth/videoHeight are guaranteed non-zero during playback
            const checkDims = () => {
                if (video.videoWidth > 0) {
                    video.removeEventListener('timeupdate', checkDims);
                    detectAndApplyOrientation();
                }
            };
            video.addEventListener('timeupdate', checkDims);

            const overlay = document.createElement('div');
            overlay.className = 'mv-cell-overlay';

            const sceneTitleEl = document.createElement('a');
            sceneTitleEl.className = 'mv-cell-title';
            sceneTitleEl.href = `/scenes/${sceneOf(id)}`;
            sceneTitleEl.target = '_blank';
            sceneTitleEl.rel = 'noopener';
            // A following tile: the source first, the scene second and smaller.
            const paintTitle = () => {
                const item = filterBackedCells.get(id);
                const title = scenes[id]?.title || id;
                sceneTitleEl.classList.toggle('mv-cell-title--source', !!item);
                if (!item) { if (sceneTitleEl.childElementCount || sceneTitleEl.textContent !== title) sceneTitleEl.textContent = title; return; }
                const words = sourceLabel(item, id);
                const was = sceneTitleEl.querySelector('.mv-filter-label');
                if (was && was.textContent === words) return;
                const label = document.createElement('span');
                label.className = 'mv-filter-label';
                label.textContent = words;
                const scene = document.createElement('span');
                scene.className = 'mv-cell-scene';
                scene.textContent = title;
                sceneTitleEl.replaceChildren(label, scene);
            };
            paintTitle();
            sceneTitleEl.addEventListener('click', e => e.stopPropagation());

            // Controls row
            const controls = document.createElement('div');
            controls.className = 'mv-cell-controls';

            const audioBtn = document.createElement('button');
            audioBtn.className = 'mv-cell-btn mv-cell-audio-btn' + (unmutedIds.has(id) ? ' audio-on' : '');
            audioBtn.innerHTML = unmutedIds.has(id) ? ICON_VOLUME_ON : ICON_VOLUME_OFF;
            audioBtn.title = 'Volume';
            audioBtn.addEventListener('click', e => {
                e.stopPropagation();
                getAudioCtx();
                togglePopup(id);
            });

            const removeBtn = document.createElement('button');
            removeBtn.className = 'mv-cell-btn mv-cell-remove';
            removeBtn.innerHTML = ICON_REMOVE;
            removeBtn.title = 'Remove';
            removeBtn.addEventListener('click', e => {
                e.stopPropagation();
                removeScene(id);
            });

            const playPauseBtn = document.createElement('button');
            playPauseBtn.className = 'mv-cell-playpause';
            playPauseBtn.innerHTML = ICON_PAUSE;
            playPauseBtn.title = 'Pause';
            playPauseBtn.addEventListener('click', e => {
                e.stopPropagation();
                if (video.paused) { video.play(); }
                else              { video.pause(); }
            });
            video.addEventListener('pause', () => {
                playPauseBtn.innerHTML = ICON_PLAY;
                playPauseBtn.title = 'Play';
                refreshPlayPauseAllBtn();
            });
            video.addEventListener('play', () => {
                playPauseBtn.innerHTML = ICON_PAUSE;
                playPauseBtn.title = 'Pause';
                refreshPlayPauseAllBtn();
            });

            const oBtn = document.createElement('button');
            oBtn.className = 'mv-cell-btn mv-o-btn';
            oBtn.title = 'Increment O counter';
            const oCount = scenes[id]?.oCount ?? 0;
            oBtn.innerHTML = `${ICON_SWEAT}<span>${oCount}</span>`;
            oBtn.addEventListener('click', e => {
                e.stopPropagation();
                incrementO(id);
            });

            // A/B loop: badge (bottom-left of the overlay) plus a button that
            // cycles A -> B -> off. On a following tile it keeps the scene
            // first: a loop is for staying.
            const loopBadge = document.createElement('span');
            loopBadge.className = 'mv-loop-badge';
            loopBadge.innerHTML = ICON_LOOP + '<span class="mv-loop-badge-text"></span>';
            const loopBadgeText = loopBadge.querySelector('.mv-loop-badge-text');
            // Loop another part: another tile of this scene, from the end
            // of this loop, for a loop of its own.
            const loopMore = document.createElement('button');
            loopMore.type = 'button';
            loopMore.className = 'mv-loop-more';
            loopMore.innerHTML = ICON_PLUS;
            loopMore.title = 'Loop another part: another tile of this scene, from the end of this loop (Shift+A: from here)';
            loopMore.setAttribute('aria-label', 'Loop another part of this scene');
            loopMore.addEventListener('click', e => {
                e.stopPropagation();
                const l = getLoop(id);
                const length = sceneDuration(id, video);
                const from = l && !l.half && (!length || l.b < length - 5) ? l.b : null;
                const why = addSceneCopy(id, { from });
                if (why) showUndo(why, null);
            });
            loopBadge.appendChild(loopMore);

            const loopBtn = document.createElement('button');
            loopBtn.className = 'mv-cell-btn mv-cell-loop-btn';
            loopBtn.innerHTML = ICON_LOOP;
            loopBtn.addEventListener('click', e => {
                e.stopPropagation();
                if (filterBackedCells.has(id)) { keepScene(id, { forLoop: true }); clearLoop(id); }
                cycleLoopButton(id, video);
            });

            const prevBtn = document.createElement('button');
            prevBtn.className = 'mv-cell-skip-btn mv-cell-prev';
            prevBtn.innerHTML = ICON_PREV;
            prevBtn.title = isFilterBacked ? PREV_TITLE_FOLLOWS : PREV_TITLE;
            prevBtn.addEventListener('click', e => {
                e.stopPropagation();
                previousScene(id, video);
            });

            const nextBtn = document.createElement('button');
            nextBtn.className = 'mv-cell-skip-btn mv-cell-next';
            nextBtn.innerHTML = ICON_NEXT;
            // A tile that stays has no next scene: greyed, with the reason.
            setOff(nextBtn, !isFilterBacked, STAYS_NO_NEXT, NEXT_TITLE);
            // Held (or Shift-clicked): a scene like this one instead.
            let holdTimer = 0, held = false;
            const endHold = () => { clearTimeout(holdTimer); nextBtn.classList.remove('is-holding'); };
            nextBtn.addEventListener('pointerdown', e => {
                if (e.button !== 0) return;
                held = false;
                endHold();
                nextBtn.classList.add('is-holding');
                holdTimer = setTimeout(() => { endHold(); held = true; nextSimilar(id); }, LONG_PRESS_MS);
            });
            for (const t of ['pointerup', 'pointerleave', 'pointercancel']) nextBtn.addEventListener(t, endHold);
            nextBtn.addEventListener('contextmenu', e => e.preventDefault());
            nextBtn.addEventListener('click', e => {
                e.stopPropagation();
                if (held) { held = false; return; }
                if (e.shiftKey) { nextSimilar(id); return; }
                if (filterBackedCells.has(id)) advanceFilterCell(id);
                else showHint(nextBtn, STAYS_NO_NEXT);
            });

            const centerControls = document.createElement('div');
            centerControls.className = 'mv-cell-center-controls';
            centerControls.append(prevBtn, playPauseBtn, nextBtn);

            const moreBtn = makeMoreButton(cell);
            controls.append(loopBadge, oBtn, loopBtn, moreBtn, audioBtn, removeBtn);
            overlay.append(sceneTitleEl, centerControls, controls);

            // Volume popup (direct child of cell, not overlay)
            const popup = document.createElement('div');
            popup.className = 'mv-vol-popup';

            const volLabel = document.createElement('span');
            volLabel.className = 'mv-vol-label';
            volLabel.textContent = Math.round(playerSettings.defaultVolume * 100) + '%';

            const slider = document.createElement('input');
            slider.type = 'range';
            slider.className = 'mv-vol-slider';
            slider.min = 0;
            slider.max = 2;
            slider.step = 0.05;
            slider.value = playerSettings.defaultVolume;
            slider.title = 'Volume (0-200%)';
            slider.addEventListener('input', e => {
                e.stopPropagation();
                const val = parseFloat(slider.value);
                volLabel.textContent = Math.round(val * 100) + '%';
                setGain(id, val);
            });
            slider.addEventListener('click', e => e.stopPropagation());
            slider.addEventListener('mousedown', e => e.stopPropagation());

            const popupMuteBtn = document.createElement('button');
            popupMuteBtn.className = 'mv-popup-mute-btn mv-cell-btn' + (unmutedIds.has(id) ? ' audio-on' : '');
            popupMuteBtn.innerHTML = unmutedIds.has(id) ? ICON_VOLUME_ON : ICON_VOLUME_OFF;
            popupMuteBtn.title = unmutedIds.has(id) ? 'Mute' : 'Unmute';
            popupMuteBtn.addEventListener('click', e => {
                e.stopPropagation();
                toggleAudio(id);
            });
            popupMuteBtn.addEventListener('mousedown', e => e.stopPropagation());

            popup.append(volLabel, slider, popupMuteBtn);

            // Seekbar
            const seekbar = document.createElement('div');
            seekbar.className = 'mv-seekbar';
            const seekFill = document.createElement('div');
            seekFill.className = 'mv-seekbar-fill';
            seekbar.appendChild(seekFill);

            // Time under the pointer, filled in by the seek-zone painter.
            const seekTime = document.createElement('span');
            seekTime.className = 'mv-seek-time';
            seekbar.appendChild(seekTime);

            // Loop range drawn over the track, with a draggable mark at each end.
            const loopRegion = document.createElement('div');
            loopRegion.className = 'mv-loop-region';
            const loopFill = document.createElement('div');
            loopFill.className = 'mv-loop-progress';
            loopRegion.appendChild(loopFill);
            const handleA = document.createElement('span');
            handleA.className = 'mv-loop-handle is-a';
            const handleB = document.createElement('span');
            handleB.className = 'mv-loop-handle is-b';
            loopRegion.append(handleA, handleB);
            seekbar.appendChild(loopRegion);

            // How far through the loop we are, as a fraction of the band.
            const paintLoopProgress = (l) => {
                if (!l) return;
                const span = l.b - l.a;
                const frac = span > 0 ? (effectivePlayhead(video, id) - l.a) / span : 0;
                loopFill.style.transform = 'scaleX(' + Math.max(0, Math.min(1, frac)) + ')';
            };

            // Repaint the loop chrome. `preview` overrides the stored loop while
            // a mark is being dragged.
            const syncLoop = (preview) => {
                const l = preview || (filterBackedCells.has(id) ? null : getLoop(id));
                cell.classList.toggle('mv-looping', !!l);
                const duration = sceneDuration(id, video);
                if (l && duration) {
                    loopRegion.style.display = 'block';
                    loopRegion.style.left = (100 * Math.max(0, Math.min(1, l.a / duration))) + '%';
                    loopRegion.style.width = (100 * Math.max(0, Math.min(1, (l.b - l.a) / duration))) + '%';
                    paintLoopProgress(l);
                } else {
                    loopRegion.style.display = 'none';
                }
                if (l) {
                    loopBadgeText.textContent = fmtTime(l.a) + ' - ' + (l.half && !duration ? 'end' : fmtTime(l.b));
                    loopBtn.classList.add('is-active');
                    loopBtn.title = l.half
                        ? `Loop starts at ${fmtTime(l.a)}. Click to set the end here.`
                        : `Looping ${fmtTime(l.a)} - ${fmtTime(l.b)}. Click to clear.`;
                } else {
                    loopBadgeText.textContent = '';
                    loopBtn.classList.remove('is-active');
                    loopBtn.title = 'Loop: set the start here';
                }
            };
            cell._mvSyncLoop = syncLoop;
            let follows = isFilterBacked;
            cell._mvKind = () => {
                const now = filterBackedCells.has(id);
                paintTitle();
                if (now === follows) return;
                follows = now;
                cell.classList.toggle('mv-cell--filter', now);
                setOff(nextBtn, !now, STAYS_NO_NEXT, NEXT_TITLE);
                prevBtn.title = now ? PREV_TITLE_FOLLOWS : PREV_TITLE;
                if (!now && cell._mvAuto) { cell._mvAuto.bar?.remove(); cell._mvAuto = null; }
                applyLoopState(id, video);
                syncLoop();
            };

            // Two no-op buffer seeks in a row means this stream won't seek
            // backwards at all, so stop trying and pay for a ?start= reload.
            let loopSeekAttempts = 0;
            const enforceLoop = () => {
                const l = filterBackedCells.has(id) ? null : getLoop(id);
                if (!l) return;
                if (effectivePlayhead(video, id) < l.b - LOOP_EPSILON) {
                    loopSeekAttempts = 0;
                    return;
                }
                const how = jumpToLoopStart(id, video, l.a, loopSeekAttempts < 2);
                if (how === 'seek') loopSeekAttempts++;
                else if (how === 'reload') loopSeekAttempts = 0;
            };

            const startLoopDrag = (which, ev) => {
                if (ev.button !== 0) return;
                const l = getLoop(id);
                const duration = sceneDuration(id, video);
                if (!l || !duration) return;
                // Keep the seekbar's own click-to-seek out of this.
                ev.stopPropagation();
                ev.preventDefault();
                activeLoopDrag = { id, video, cell, which, seekbar, dur: duration, a: l.a, b: l.b, half: !!l.half };
            };
            handleA.addEventListener('mousedown', e => startLoopDrag('a', e));
            handleB.addEventListener('mousedown', e => startLoopDrag('b', e));

            // B at the end of the scene (or of a partial ?start= stream) ends
            // instead of crossing B, so restart from A here too.
            video.addEventListener('ended', () => {
                const l = filterBackedCells.has(id) ? null : getLoop(id);
                if (l) jumpToLoopStart(id, video, l.a);
            });

            const updateProgress = () => {
                if (activeSeek && activeSeek.id === id) return;
                const duration = totalDuration(id, video);
                if (duration) seekFill.style.transform = 'scaleX(' + (effectivePlayhead(video, id) / duration) + ')';
                if (!activeLoopDrag || activeLoopDrag.id !== id) paintLoopProgress(filterBackedCells.has(id) ? null : getLoop(id));
            };

            video.addEventListener('timeupdate', () => {
                if (video.seeking) return;
                enforceLoop();
                updateProgress();
            });

            // Duration is what turns marks into positions on the bar, so repaint
            // once the stream reports it (Stash usually knows it up front).
            video.addEventListener('loadedmetadata', () => syncLoop());
            syncLoop();

            // Debounced spinner: the browser fires rapid seeking/seeked
            // cycles during a buffer underrun. Showing/hiding the spinner on
            // each one produced the rapid-flashing crash look. Only show it if
            // the seek state persists past a short delay.
            let seekingSpinnerTimer = null;
            video.addEventListener('seeking', () => {
                clearTimeout(seekingSpinnerTimer);
                seekingSpinnerTimer = setTimeout(() => showSpinner(cell), SEEKING_SPINNER_DELAY_MS);
            });

            video.addEventListener('seeked', () => {
                clearTimeout(seekingSpinnerTimer);
                hideSpinner(cell);
                updateProgress();
            });

            video.addEventListener('canplay', () => {
                hideSpinner(cell);
            });

            const grabSeekbar = e => {
                const rect = seekbar.getBoundingClientRect();
                const fine = isFineSeek(e);
                const duration = totalDuration(id, video);
                // A plain grab is absolute: the bar means what it has always
                // meant, and the click jumps there. A fine grab anchors at the
                // current playhead instead, so you can inch a loop point in
                // without first losing your place.
                const originRatio = fine && duration
                    ? Math.max(0, Math.min(1, effectivePlayhead(video, id) / duration))
                    : (rect.width ? Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) : 0);
                activeSeek = {
                    seekbar, fill: seekFill, video, id,
                    ratio: originRatio, originRatio, originX: e.clientX, fine, moved: false,
                };
                seekFill.style.transform = 'scaleX(' + originRatio + ')';
                paintSeekTime(cell, rect, originRatio);
                if (!fine) commitSeek(); // immediate jump on click
            };
            seekbar.addEventListener('mousedown', e => {
                e.stopPropagation();
                if (performance.now() - touchSeekEndedAt < TAP_MOUSE_MS) return;
                grabSeekbar(e);
            });
            // A finger or a pen drags with pointer events: a touch drag sends
            // no mouse moves. The bar's touch-action keeps the page still.
            seekbar.addEventListener('pointerdown', e => {
                if (e.pointerType === 'mouse' || !e.isPrimary) return;
                grabSeekbar(e);
                activeSeek.pointerId = e.pointerId;
                setSeekZoneCell(cell);
                armTileControls();
            });

            cell.addEventListener('wheel', e => {
                if (!playerSettings.wheelSeek) return;
                // Don't hijack scrolling inside the volume popup (its slider
                // is wheel-adjustable in the browser by default).
                if (e.target.closest('.mv-vol-popup, #mv-cell-menu')) return;
                e.preventDefault();
                // Default: scroll up = forward. Invert flips it to scroll down =
                // forward (some users expect the page-scroll-down direction).
                const scrollUp = e.deltaY < 0;
                const forward = playerSettings.invertWheelSeek ? !scrollUp : scrollUp;
                const delta = (forward ? 1 : -1) * seekStepFor(e);
                if (isAllCellsSeek(e)) seekAllCells(delta);
                else if (!cell.classList.contains('mv-waiting')) scheduleWheelSeek(id, video, delta);
            }, { passive: false });

            cell.append(video, loadingDiv, overlay, popup, seekbar);

            cell.addEventListener('mouseleave', () => {
                if (openPopupId === id) closeAllPopups();
            });
            // A click on a waiting tile plays it (see playInstead); the end
            // of a drag (a swap, see SWAP_DRAG_PX) is no click.
            let pressedAt = null;
            cell.addEventListener('pointerdown', e => { pressedAt = { x: e.clientX, y: e.clientY }; });
            cell.addEventListener('click', e => {
                const dragged = pressedAt && Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) > SWAP_DRAG_PX;
                pressedAt = null;
                if (!dragged && cell.classList.contains('mv-waiting') && !e.target.closest(SWAP_EXCLUDE)) playInstead(cell);
            });

            if (unmutedIds.has(id)) cell.classList.add('audio-active');

            insertCell(cell, id, idx);
            created.push(video);

            // Start the stream, staggered, if it has a turn (see videoCap; a
            // ready video has one already), else wait for one. The cell is in
            // the DOM and fully wired by now; if it's torn down during its
            // delay (queue changed), _mvCleanup sets cellTornDown and we skip
            // starting a dead stream.
            if (warmVideo || freeTurns > 0) {
                if (!warmVideo) freeTurns--;
                cell._mvGo(staggerSlot * STREAM_STAGGER_MS);
            } else {
                cell._mvWait();
            }
        });

        // A scene went up that a video got ready ahead (multiViewPreload)
        // wasn't for (that one takes it over above): it is no use now.
        if (warm && addedCells) dropWarm();

        // Remove cells no longer in queue. Walk the real DOM (not the id-keyed
        // `existing` map) so any stray duplicate-id cell is also torn down and
        // can't leak its <video>/watchdog. Keep only the canonical cell per id.
        // One scene replacing the only one, with a picture to fade from:
        // a crossfade (see crossfadeOut).
        const incoming = created.length === 1 && grid.children.length === 2 ? created[0] : null;
        const fadeMs = crossfadeMs();
        for (const cell of Array.from(grid.children)) {
            const cid = cell.dataset.sceneId;
            if (cid && queueSet.has(cid) && existing.get(cid) === cell) continue;
            const v = cell.querySelector('video');
            if (fadeMs && incoming && cell === soleOld && v && v.readyState >= 2 && !isImageKey(cid)) {
                crossfadeOut(cid, v, incoming, fadeMs);
                cell.remove();
                continue;
            }
            // The tile a crossfade is fading into, going before it showed:
            // on into the one replacing it, waiting for that one now. Else
            // the crossfade ends with it.
            if (leaving && leaving.el.parentNode === cell) {
                if (incoming && !leaving.started) fadeWhenReady(leaving, incoming); else finishLeaving();
            }
            removeCell(cell);
        }

        refreshPlayPauseAllBtn();
        updateMuteAllBtn();

        // Re-run layout now that removed cells are actually gone, so the
        // remaining ones expand to fill the gaps instead of leaving them.
        detectAndApplyOrientation();
        // A tile gone leaves its turn to the next one waiting.
        queueBalance();
    }

    function applyQualityToAllCells() {
        document.querySelectorAll('.mv-cell').forEach(cell => {
            const id = cell.dataset.sceneId;
            const video = cell.querySelector('video');
            if (!video || isImageKey(id)) return;

            const optimalSrc = pickStream(id);
            const currentSrc = video.getAttribute('src') || '';
            const baseSrc = stripStart(currentSrc);

            if (!baseSrc || baseSrc === optimalSrc) return;

            const currentTime = effectivePlayhead(video, id);
            const wasPlaying = !video.paused;
            const isTranscode = isTranscodeUrl(optimalSrc);

            showSpinner(cell);

            if (isTranscode && currentTime > 0) {
                seekBases.set(id, currentTime);
                video.src = withStart(optimalSrc, currentTime);
            } else {
                seekBases.set(id, 0);
                video.src = optimalSrc;
                const onMeta = () => {
                    if (currentTime > 0) video.currentTime = currentTime;
                    video.removeEventListener('loadedmetadata', onMeta);
                };
                video.addEventListener('loadedmetadata', onMeta);
            }
            if (wasPlaying || video.autoplay) video.play();
        });
    }

    // �"?�"? Cross-tab sync �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    // Same-origin cross-tab: the local cache changed in another tab.
    window.addEventListener('storage', e => {
        if (e.key !== STORAGE_KEY) return;
        resyncFromCache();
    });

    // Cross-CLIENT: the queue can change from the Stash scene-list plugin,
    // binge web, or binge-iOS. Poll config while visible (and on becoming
    // visible) and re-resolve only when it actually changed — so the wall
    // tracks the live queue without churning playback. Skips while our own
    // write is in flight so it can't revert it.
    setInterval(async () => {
        if (document.visibilityState !== 'visible' || pendingConfigWrites > 0) return;
        if (await seedCacheFromConfig()) resyncFromCache();
    }, 5000);
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState !== 'visible' || pendingConfigWrites > 0) return;
        if (await seedCacheFromConfig()) resyncFromCache();
    });

    // ── Add panel ───────────────────────────────────────────────────────
    // Getting tiles onto the wall from here: what the new tiles follow
    // (performers, tags and studios, found by one search; any scene when
    // none is chosen), Unplayed only, and how many. Add puts them in the
    // room left. Replace gives every tile that follows a source this one
    // instead, in its place, and never touches the tiles that stay. Clear
    // the wall is at its foot. It opens under its button in the top bar
    // (a sheet on a phone), and the empty wall shows it in place of its
    // paragraph. Tiles made here are shuffled; a Stash list in its own
    // order comes from Stash, with its Multiview button.

    // Scenes never played, as a c-param (the iPhone app's is the same).
    const UNPLAYED_C = '("type":"play_count","modifier":"EQUALS","value":("value":0))';
    const ADD_KINDS = ['performer', 'tag', 'studio'];
    const ADD_KIND_WORD = { performer: 'Performer', tag: 'Tag', studio: 'Studio' };
    const WALL_FULL_ADD = `The wall is full at ${MAX_TILES}. Replace, or remove a tile.`;
    const NOTHING_FOLLOWS = 'Nothing on the wall follows a source.';

    // The panel's choice: { performer, tag, studio: {id, name} | null,
    // unplayed }, kept from one visit to the next.
    function loadAddWant() {
        const none = { performer: null, tag: null, studio: null, unplayed: false };
        try {
            const w = JSON.parse(localStorage.getItem(ROULETTE_WANT_KEY) || '{}');
            const named = x => x && x.id ? { id: String(x.id), name: String(x.name || '') } : null;
            return { performer: named(w.performer), tag: named(w.tag), studio: named(w.studio), unplayed: !!w.unplayed };
        } catch { return none; }
    }

    function saveAddWant(w) {
        try { localStorage.setItem(ROULETTE_WANT_KEY, JSON.stringify(w)); } catch {}
    }

    // What new tiles follow: random scenes, of what is chosen, never
    // played with Unplayed only.
    function addItem(w) {
        const filter = {};
        for (const kind of ADD_KINDS) if (w[kind]) filter[MORE_OF_KEY[kind]] = w[kind].id;
        if (w.unplayed) filter.c = [UNPLAYED_C];
        return { type: 'filter', filter };
    }
    const cloneItem = item => ({ type: 'filter', filter: JSON.parse(JSON.stringify(item.filter)) });

    function rememberWant(w) {
        for (const kind of ADD_KINDS) if (w[kind]?.name) rememberName(kind, w[kind].id, w[kind].name);
    }

    // The source in words without Unplayed only, or '' for any scene.
    function sourceWords(item) {
        const f = item.filter || {};
        return filterName({ ...f, c: (f.c || []).filter(c => c !== UNPLAYED_C) });
    }
    const isUnplayed = item => (item.filter?.c || []).includes(UNPLAYED_C);

    // "that follow Anna", "that play any unplayed scene": what a note says
    // new tiles do. `one`: of a single tile.
    function thatFollow(item, one) {
        if (!sourceWords(item)) return `that play${one ? 's' : ''} any ${isUnplayed(item) ? 'unplayed ' : ''}scene`;
        return `that follow${one ? 's' : ''} ${sourceLabel(item)}`;
    }

    // Why a search for new tiles found none (or, `more`, too few).
    function noScenesWhy(item, more = false) {
        const what = sourceWords(item);
        return `No ${more ? 'more ' : ''}${isUnplayed(item) ? 'unplayed ' : ''}scenes${what ? ' of ' + what : ''} that aren't on the wall already.`;
    }

    // Room for new tiles: 16 in all, less every stored entry (one whose
    // source finds nothing keeps its place, dark).
    const addRoom = () => Math.max(0, MAX_TILES - getQueue().length);
    // What Replace takes: every tile that follows a source, dark ones too.
    const followingTiles = () => queue.filter(id => filterBackedCells.has(id) && !isImageKey(id));

    // A write that did not land: the cache goes back to what it was, the
    // wall to what is stored, and a note says so.
    function unlessStored(wrote, cacheBefore, failedText, changedText) {
        wrote.then(st => {
            if (st === 'written') return;
            if (st === 'failed') saveQueue(cacheBefore);
            resyncFromCache();
            showUndo(st === 'failed' ? failedText : changedText, null);
        });
    }

    // Add: `count` new tiles at the end of the wall, as room allows.
    // Returns why none came, or null.
    async function addTiles(count, want) {
        const item = addItem(want);
        rememberWant(want);
        if (Math.min(count, addRoom()) <= 0) return WALL_FULL_ADD;
        const found = await resolveFilterScenes(item, Math.min(count, addRoom()), new Set([...queue.map(sceneOf), ...pickedAhead()]), { strict: true });
        const ids = found.filter(id => !onWall(id));
        if (!ids.length) return noScenesWhy(item);
        const done = { at: -1, k: 0, after: null };
        const change = items => {
            const k = Math.min(ids.length, MAX_TILES - items.length);
            if (k <= 0) return null;
            done.at = items.length;
            done.k = k;
            for (let i = 0; i < k; i++) items.push(cloneItem(item));
            done.after = JSON.stringify(items);
            return items;
        };
        const cacheBefore = getQueue();
        const raw = change(getQueue());
        if (!raw) return WALL_FULL_ADD;
        const added = ids.slice(0, done.k);
        saveQueue(raw);
        const wrote = mutateConfigQueue(change);
        queue = [...queue, ...added];
        for (const id of added) filterBackedCells.set(id, item);
        await loadSceneMeta(added);
        render();
        const one = added.length === 1;
        showUndo(`Added ${one ? 'a tile' : added.length + ' tiles'} ${thatFollow(item, one)}.`, async () => {
            const no = await undoStored(wrote, () => done.after, items => { items.splice(done.at, done.k); return items; });
            if (no) return no;
            if (added.every(id => queue.includes(id) && sameFilter(filterBackedCells.get(id), item))) {
                queue = queue.filter(id => !added.includes(id));
                for (const id of added) { filterBackedCells.delete(id); unmutedIds.delete(id); tileHistory.delete(id); }
                render();
            } else resyncFromCache();
            return one ? 'The tile is off the wall again.' : 'The tiles are off the wall again.';
        });
        unlessStored(wrote, cacheBefore, `Stash did not answer, so the new tile${one ? ' is' : 's are'} not on the wall.`,
            'The wall changed meanwhile, so nothing was added.');
        return null;
    }

    // Replace: each tile that follows a source follows this one now, in its
    // place, with a new scene. Tiles that stay, and image clips, stay.
    // Returns why none changed, or null.
    async function replaceFollowing(want) {
        const item = addItem(want);
        rememberWant(want);
        const olds = followingTiles();
        if (!olds.length) return NOTHING_FOLLOWS;
        const found = await resolveFilterScenes(item, olds.length, new Set([...queue.map(sceneOf), ...pickedAhead()]), { strict: true });
        const ids = found.filter(id => !onWall(id));
        if (!ids.length) return noScenesWhy(item);
        // The tiles still up and following, as many as there are scenes.
        const pairs = [];
        for (const old of olds) {
            if (pairs.length === ids.length) break;
            if (queue.includes(old) && filterBackedCells.has(old) && !advancing.has(old)) {
                pairs.push({ old, neu: ids[pairs.length], was: filterBackedCells.get(old) });
            }
        }
        if (!pairs.length) return 'The wall changed meanwhile. Try again.';
        // Their stored slots, every one found before any is written over.
        const refs = pairs.map(p => slotRefOf(p.old));
        const done = { was: [], after: null };
        const change = items => {
            done.was = [];
            for (const r of refs) {
                const k = slotIndexFor(items, r.id, r.filterItem, r.rank);
                if (k >= 0 && !done.was.some(([j]) => j === k)) done.was.push([k, items[k]]);
            }
            if (!done.was.length) return null;
            for (const [k] of done.was) items[k] = cloneItem(item);
            done.after = JSON.stringify(items);
            return items;
        };
        const cacheBefore = getQueue();
        const raw = change(getQueue());
        if (raw) saveQueue(raw);
        const wrote = mutateConfigQueue(change);
        for (const p of pairs) {
            retile(p.old, p.neu, false);
            filterBackedCells.set(p.neu, item);
            tileHistory.delete(p.neu);
        }
        await loadSceneMeta(pairs.map(p => p.neu));
        render();
        const k = pairs.length, one = k === 1;
        const text = k === olds.length
            ? `Replaced ${one ? 'a tile' : k + ' tiles'}. ${one ? 'It' : 'They'} ${thatFollow(item, one).replace(/^that /, '')} now.`
            : `Replaced ${k} of ${olds.length} tiles.` + (ids.length < olds.length ? ' ' + noScenesWhy(item, true) : '');
        showUndo(text, async () => {
            const no = await undoStored(wrote, () => done.after, items => { for (const [j, v] of done.was) items[j] = v; return items; });
            if (no) return no;
            const back = pairs.filter(p => queue.includes(p.neu) && !onWall(p.old) && sameFilter(filterBackedCells.get(p.neu), item));
            for (const p of back) {
                retile(p.neu, p.old, false);
                filterBackedCells.set(p.old, p.was);
                tileHistory.delete(p.old);
            }
            if (back.length === pairs.length) {
                await loadSceneMeta(back.map(p => p.old));
                render();
            } else resyncFromCache();
            return one ? 'The tile is back as it was.' : 'The tiles are back as they were.';
        });
        unlessStored(wrote, cacheBefore, 'Stash did not answer, so the tiles follow what they did.',
            'The wall changed meanwhile, so nothing was replaced.');
        return null;
    }

    // One search for performers, tags and studios together, ranked as
    // Stash's own pickers rank: names that start with what's typed first,
    // then by how many scenes they have.
    const PICK_SHOWN = 8;
    async function searchSources(q) {
        const res = await fetch('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                query: 'query($f: FindFilterType) {'
                    + ' findPerformers(filter: $f) { performers { id name disambiguation scene_count } }'
                    + ' findTags(filter: $f) { tags { id name scene_count } }'
                    + ' findStudios(filter: $f) { studios { id name scene_count } } }',
                variables: { f: { q, per_page: 25, sort: 'scenes_count', direction: 'DESC' } }
            })
        });
        const d = (await res.json())?.data || {};
        const all = [
            ...(d.findPerformers?.performers || []).map(it => ({ ...it, kind: 'performer' })),
            ...(d.findTags?.tags || []).map(it => ({ ...it, kind: 'tag' })),
            ...(d.findStudios?.studios || []).map(it => ({ ...it, kind: 'studio' })),
        ];
        const lq = q.trim().toLowerCase();
        const rank = it => {
            const n = it.name.toLowerCase();
            return n === lq ? 0 : n.startsWith(lq) ? 1 : n.split(/\s+/).some(w => w.startsWith(lq)) ? 2 : 3;
        };
        return all.map(it => ({ it, r: lq ? rank(it) : 0 }))
            .sort((a, b) => a.r - b.r || (b.it.scene_count || 0) - (a.it.scene_count || 0))
            .slice(0, PICK_SHOWN).map(x => x.it);
    }

    // The Follow field: what is chosen as chips (one performer, one tag,
    // one studio; a new one of a kind takes the old one's place), and the
    // search under them. Empty, the tiles play any scene. With `onPick`, a
    // pick goes there instead of becoming a chip (a dark tile's More of).
    function makeSourcePicker(want, onChange, onPick = null) {
        const wrap = document.createElement('div');
        wrap.className = 'mv-pick';
        const chips = document.createElement('div');
        chips.className = 'mv-pick-chips';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'mv-pick-input';
        input.spellcheck = false;
        input.autocomplete = 'off';
        input.setAttribute('aria-label', 'Follow a performer, tag or studio');
        const list = document.createElement('div');
        list.className = 'mv-pick-list';
        let timer = 0, asked = 0, active = -1, shown = [];

        const chipWords = (kind, v) => kind === 'performer' ? v.name : `${ADD_KIND_WORD[kind]}: ${v.name}`;
        const paintChips = () => {
            chips.replaceChildren();
            for (const kind of ADD_KINDS) {
                const v = want[kind];
                if (!v) continue;
                const chip = document.createElement('div');
                chip.className = 'mv-pick-chip';
                chip.dataset.kind = kind;
                const name = document.createElement('span');
                name.className = 'mv-pick-name';
                name.textContent = name.title = chipWords(kind, v);
                const clear = document.createElement('button');
                clear.type = 'button';
                clear.className = 'mv-pick-clear';
                clear.innerHTML = ICON_REMOVE;
                clear.title = 'Remove';
                clear.setAttribute('aria-label', `Remove ${chipWords(kind, v)}`);
                clear.addEventListener('click', () => { want[kind] = null; paintChips(); onChange(); input.focus(); });
                chip.append(name, clear);
                chips.appendChild(chip);
            }
            chips.hidden = !chips.childElementCount;
            input.placeholder = chips.childElementCount ? 'And a performer, tag or studio...' : 'Performer, tag or studio...';
        };
        const close = () => { list.classList.remove('is-open'); input.setAttribute('aria-expanded', 'false'); };
        const choose = it => {
            input.value = '';
            shown = [];
            active = -1;
            close();
            if (onPick) { onPick(it); return; }
            want[it.kind] = { id: String(it.id), name: it.name };
            paintChips();
            onChange();
        };
        const paint = () => {
            list.replaceChildren();
            shown.forEach((it, i) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'mv-pick-item' + (i === active ? ' is-active' : '');
                const nm = document.createElement('span');
                nm.className = 'mv-pick-item-name';
                nm.textContent = it.name + (it.disambiguation ? ` (${it.disambiguation})` : '');
                const kd = document.createElement('span');
                kd.className = 'mv-pick-kind';
                kd.textContent = ADD_KIND_WORD[it.kind];
                const ct = document.createElement('span');
                ct.className = 'mv-pick-count';
                ct.textContent = it.scene_count;
                b.append(nm, kd, ct);
                // mousedown, so it lands before the field's blur closes the list.
                b.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); choose(it); });
                list.appendChild(b);
            });
            const open = shown.length > 0 && document.activeElement === input;
            list.classList.toggle('is-open', open);
            input.setAttribute('aria-expanded', String(open));
        };
        const search = () => {
            const n = ++asked;
            searchSources(input.value).then(items => {
                if (n !== asked) return;
                shown = items;
                active = items.length ? 0 : -1;
                paint();
            }).catch(() => {});
        };
        input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 200); });
        // The list opens on a press or on typing, not when the panel
        // focuses the field, so it never covers the buttons unasked.
        input.addEventListener('click', () => { if (!list.classList.contains('is-open')) search(); });
        input.addEventListener('blur', close);
        input.addEventListener('keydown', e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (!list.classList.contains('is-open')) { search(); return; }
                if (!shown.length) return;
                active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
                paint();
            } else if (e.key === 'Enter' && shown[active] && list.classList.contains('is-open')) {
                e.preventDefault();
                choose(shown[active]);
            } else if (e.key === 'Escape' && list.classList.contains('is-open')) {
                e.stopPropagation();
                close();
            } else if (e.key === 'Backspace' && !input.value) {
                const last = [...ADD_KINDS].reverse().find(kind => want[kind]);
                if (last) { want[last] = null; paintChips(); onChange(); }
            }
        });
        paintChips();
        wrap.append(chips, input, list);
        return wrap;
    }

    // The panel itself: `inline` on the empty wall, else in #mv-menu-panel.
    // `_mvPaint` brings its counts up to date; render() calls it.
    function buildAddPanel(inline) {
        const section = document.createElement('div');
        section.className = 'mv-menu-section mv-add' + (inline ? ' mv-add--inline' : '');
        const head = document.createElement('div');
        head.className = 'mv-add-head';
        const heading = document.createElement('span');
        heading.className = 'mv-menu-heading';
        heading.textContent = 'Add tiles';
        const fill = document.createElement('span');
        fill.className = 'mv-add-fill';
        head.append(heading, fill);

        const want = loadAddWant();
        const followLabel = document.createElement('span');
        followLabel.className = 'mv-add-label';
        followLabel.textContent = 'Follow';
        const picker = makeSourcePicker(want, () => { saveAddWant(want); quiet(); paint(); });

        const unplayedRow = document.createElement('label');
        unplayedRow.className = 'mv-menu-check';
        const unplayedBox = document.createElement('input');
        unplayedBox.type = 'checkbox';
        unplayedBox.className = 'mv-toggle';
        unplayedBox.checked = want.unplayed;
        unplayedBox.addEventListener('change', () => { want.unplayed = unplayedBox.checked; saveAddWant(want); quiet(); });
        const unplayedText = document.createElement('span');
        unplayedText.textContent = 'Unplayed only';
        unplayedRow.append(unplayedText, unplayedBox);

        // How many: 1 up to the room left.
        let count = Math.min(MAX_TILES, Math.max(1, parseInt(localStorage.getItem(ROULETTE_COUNT_KEY) || '4', 10) || 4));
        const tilesRow = document.createElement('div');
        tilesRow.className = 'mv-add-tiles';
        const tilesWord = document.createElement('span');
        tilesWord.className = 'mv-add-label';
        tilesWord.textContent = 'Tiles';
        const step = (text, label, by) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'mv-add-step';
            b.textContent = text;
            b.title = label;
            b.setAttribute('aria-label', label);
            b.addEventListener('click', () => {
                count = Math.max(1, Math.min(addRoom() || MAX_TILES, shownCount() + by));
                try { localStorage.setItem(ROULETTE_COUNT_KEY, String(count)); } catch {}
                quiet();
                paint();
            });
            return b;
        };
        const minus = step('−', 'Fewer tiles', -1);
        const plus = step('+', 'More tiles', 1);
        const countEl = document.createElement('span');
        countEl.className = 'mv-menu-count';
        countEl.setAttribute('aria-live', 'polite');
        const roomEl = document.createElement('span');
        roomEl.className = 'mv-add-room';
        tilesRow.append(tilesWord, minus, countEl, plus, roomEl);

        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'mv-menu-roll-btn mv-add-go';
        const fullEl = document.createElement('div');
        fullEl.className = 'mv-add-full';
        fullEl.textContent = WALL_FULL_ADD;
        const replaceBtn = document.createElement('button');
        replaceBtn.type = 'button';
        replaceBtn.className = 'mv-add-replace';
        const hint = document.createElement('div');
        hint.className = 'mv-menu-hint';
        hint.setAttribute('role', 'status');
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'mv-add-clear';
        clearBtn.textContent = 'Clear the wall';
        clearBtn.title = 'Take every tile off the wall, with Undo';
        clearBtn.addEventListener('click', () => { closeMenuPanel(); clearWall(); });

        let busy = null;
        const shownCount = () => { const room = addRoom(); return room > 0 ? Math.max(1, Math.min(count, room)) : count; };
        const quiet = () => { hint.textContent = ''; hint.classList.remove('is-note'); };
        // Hovering or focusing Replace outlines the tiles it takes.
        const outline = on => {
            for (const cell of document.querySelectorAll('#mv-grid > .mv-cell--replacing')) cell.classList.remove('mv-cell--replacing');
            if (on && !isOff(replaceBtn)) for (const id of followingTiles()) cellFor(id)?.classList.add('mv-cell--replacing');
        };
        const paint = () => {
            const stored = getQueue().length, room = addRoom(), empty = !queue.length && !stored, n = shownCount();
            const m = followingTiles().length;
            fill.textContent = `${stored} of ${MAX_TILES}`;
            countEl.textContent = n;
            minus.disabled = room <= 0 || n <= 1;
            plus.disabled = room <= 0 || n >= room;
            roomEl.textContent = room > 0 ? `room for ${room}` : 'no room';
            addBtn.hidden = room <= 0;
            fullEl.hidden = room > 0;
            addBtn.disabled = !!busy;
            addBtn.textContent = busy === 'add' ? (empty ? 'Starting…' : 'Adding…')
                : `${empty ? 'Play' : 'Add'} ${n} tile${n === 1 ? '' : 's'}`;
            replaceBtn.hidden = clearBtn.hidden = empty;
            replaceBtn.textContent = busy === 'replace' ? 'Replacing…'
                : m ? `Replace ${m} following tile${m === 1 ? '' : 's'}` : 'Replace following tiles';
            setOff(replaceBtn, !m, NOTHING_FOLLOWS, `Each tile that follows a source follows this instead. Tiles that stay are left as they are.`);
            if (!m) outline(false);
        };
        const go = async kind => {
            if (busy) return;
            busy = kind;
            quiet();
            paint();
            let why = null;
            try { why = kind === 'add' ? await addTiles(shownCount(), want) : await replaceFollowing(want); }
            catch { why = 'Stash did not answer. Try again.'; }
            busy = null;
            outline(false);
            if (!why && !inline) { closeMenuPanel(); return; }
            if (why) { hint.textContent = why; hint.classList.add('is-note'); }
            paint();
        };
        addBtn.addEventListener('click', () => go('add'));
        replaceBtn.addEventListener('click', () => {
            if (isOff(replaceBtn)) showHint(replaceBtn, NOTHING_FOLLOWS);
            else go('replace');
        });
        replaceBtn.addEventListener('pointerenter', () => outline(true));
        replaceBtn.addEventListener('pointerleave', () => outline(false));
        replaceBtn.addEventListener('focus', () => outline(true));
        replaceBtn.addEventListener('blur', () => outline(false));

        const buttons = document.createElement('div');
        buttons.className = 'mv-add-buttons';
        buttons.append(addBtn, fullEl, replaceBtn);
        section.append(head, followLabel, picker, unplayedRow, tilesRow, buttons, hint, clearBtn);
        section._mvPaint = paint;
        paint();
        return section;
    }

    // ── Menu panel ──────────────────────────────────────────────────────

    // + Add in the top bar. On the empty wall, whose panel shows already,
    // it goes to that panel's search instead.
    function openMenuPanel() {
        if (closeMenuPanel()) return;
        const btn = document.getElementById('mv-roulette-btn');
        const inline = document.querySelector('#mv-empty-add .mv-pick-input');
        if (inline && !queue.length) { inline.focus(); return; }
        const panel = document.createElement('div');
        panel.id = 'mv-menu-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', 'Add tiles');
        const section = buildAddPanel(false);
        panel.appendChild(section);
        panel._mvPaint = section._mvPaint;
        if (asSheet()) panel.classList.add('mv-sheet');
        document.body.appendChild(panel);
        // Under the button, kept on screen.
        if (!asSheet() && btn) {
            const r = btn.getBoundingClientRect();
            panel.style.top = Math.round(r.bottom + 6) + 'px';
            panel.style.right = 'auto';
            panel.style.left = Math.round(Math.max(8, Math.min(window.innerWidth - panel.offsetWidth - 8, r.left))) + 'px';
            panel.querySelector('.mv-pick-input')?.focus();
        }
        btn?.setAttribute('aria-expanded', 'true');
        setTimeout(() => {
            document.addEventListener('mousedown', onMenuOutsideClick);
        }, 0);
    }

    // The empty wall's own Add panel: up while the wall is empty.
    function mountEmptyAdd(on) {
        const host = document.getElementById('mv-empty-add');
        if (!host) return;
        if (!on) { if (host.firstChild) host.replaceChildren(); return; }
        if (host.firstChild) host.firstChild._mvPaint?.();
        else host.appendChild(buildAddPanel(true));
    }

    function closeMenuPanel() {
        document.removeEventListener('mousedown', onMenuOutsideClick);
        for (const cell of document.querySelectorAll('#mv-grid > .mv-cell--replacing')) cell.classList.remove('mv-cell--replacing');
        const panel = document.getElementById('mv-menu-panel');
        if (!panel) return false;
        panel.remove();
        document.getElementById('mv-roulette-btn')?.setAttribute('aria-expanded', 'false');
        return true;
    }

    function onMenuOutsideClick(e) {
        // A press on something the panel has just replaced is still inside it.
        if (!e.target.isConnected) return;
        if (!e.target.closest('#mv-menu-panel') && !e.target.closest('#mv-roulette-btn')) {
            closeMenuPanel();
        }
    }

    // �"?�"? Idle auto-hide �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    let idleHideTimer = null;
    function markPointerActive() {
        document.body.classList.remove('mv-idle');
        clearTimeout(idleHideTimer);
        idleHideTimer = setTimeout(() => { if (!isTouchUi()) document.body.classList.add('mv-idle'); }, IDLE_HIDE_MS);
    }

    // �"?�"? Init �"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?�"?

    async function init() {
        const savedSettings = (() => {
            try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); }
            catch { return {}; }
        })();
        playerSettings = loadPlayerSettings(savedSettings);
        if (savedSettings.directPlay === false && !savedSettings.directPlay317) {
            savePlayerSettings();
            showDirectPlayNote();
        }
        // The wall is always laid out to its videos' shapes, edge to edge,
        // the bar showing while the pointer moves (what was Focus Mode).
        document.body.classList.add('mv-focus');

        // Seed the local cache from the authoritative config before
        // resolving the wall, so the player opens on the live queue.
        await seedCacheFromConfig();
        queue = await resolveQueue(getQueue());

        document.getElementById('mv-playpause-all-btn').addEventListener('click', playPauseAll);
        document.getElementById('mv-mute-all-btn').addEventListener('click', toggleMuteAll);
        document.getElementById('mv-o-all-btn').addEventListener('click', incrementAllO);
        document.getElementById('mv-fullscreen-btn').addEventListener('click', toggleFullscreen);
        document.getElementById('mv-settings-btn').addEventListener('click', openSettingsModal);
        document.getElementById('mv-roulette-btn').addEventListener('click', openMenuPanel);
        document.getElementById('mv-shuffle-btn')?.addEventListener('click', e => {
            if (isOff(e.currentTarget)) showHint(e.currentTarget, NEXT_ALL_NONE);
            else shuffleWall();
        });
        document.getElementById('mv-auto-btn')?.addEventListener('click', openAutoMenu);
        document.getElementById('mv-overflow-btn')?.addEventListener('click', openOverflow);
        syncAutoUi();
        // Touch or mouse: the last pointer decides; a phone starts on touch.
        if (window.matchMedia('(hover: none)').matches) setTouchUi(true);
        document.addEventListener('pointerdown', e => setTouchUi(e.pointerType !== 'mouse'), true);
        document.addEventListener('pointermove', e => {
            if (e.pointerType === 'mouse' && (e.movementX || e.movementY)) setTouchUi(false);
        }, true);
        document.addEventListener('click', onTouchTap, true);
        new MutationObserver(syncScrim).observe(document.body, { childList: true });
        PHONE_MQ.addEventListener?.('change', closeSheets);
        setInterval(autoTick, AUTO_TICK_MS);
        setInterval(balanceStreams, BALANCE_MS);
        document.addEventListener('fullscreenchange', applyFullscreenIcon);
        applyFullscreenIcon();
        document.addEventListener('keydown', e => {
            // Let modified chords (Ctrl/Cmd/Alt) and typing in fields pass through,
            // and stand down while a rebind capture is grabbing the next key.
            if (keybindCaptureActive) return;
            if (swapDrag?.active && e.key === 'Escape') { endSwapDrag(false); return; }
            if (e.key === 'Escape' && closeOverflow()) { document.getElementById('mv-overflow-btn')?.focus(); return; }
            if (e.key === 'Escape' && document.getElementById('mv-cell-menu')) { closeCellMenu(); return; }
            if (e.key === 'Escape' && closeAutoMenu()) { document.getElementById('mv-auto-btn')?.focus(); return; }
            if (e.key === 'Escape' && closeMenuPanel()) { document.getElementById('mv-roulette-btn')?.focus(); return; }
            const tag = e.target.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable) return;
            const binding = normalizeKey(e.key);
            // The one exception: a modifier the user has given a seek role,
            // pressed with a key bound to a seek action, is ours. runBinding
            // calls preventDefault, which is also what stops Alt+Left from
            // navigating back. Every other chord still belongs to the browser.
            if ((e.ctrlKey || e.metaKey || e.altKey) && !isSeekChord(e, binding)) return;
            runBinding(binding, e);
        });

        // Mouse-button shortcuts. Never hijack the left button; skip links and
        // controls so they keep their native click. preventDefault on mousedown
        // suppresses the middle-button autoscroll puck (it arms on press).
        // Capture phase so a cell/seekbar stopPropagation can't swallow it.
        document.addEventListener('mousedown', e => {
            if (keybindCaptureActive || e.button === 0) return;
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.target.closest(MOUSE_BIND_EXCLUDE)) return;
            runBinding('Mouse' + e.button, e);
        }, true);
        // If the right button is bound, swallow the context menu it would open.
        // A long press on a tile lifts it, so no menu there either.
        document.addEventListener('contextmenu', e => {
            if (isTouchUi() && e.target.closest('#mv-grid')) { e.preventDefault(); return; }
            if (keybindCaptureActive || e.target.closest(MOUSE_BIND_EXCLUDE)) return;
            const rightBound = KEYBIND_ACTIONS.some(a => playerSettings.keybinds[a.id] === 'Mouse2');
            if (rightBound) e.preventDefault();
        });
        window.addEventListener('resize', () => applyJustifiedLayout());

        document.addEventListener('pointerdown', startSwapDrag);
        document.addEventListener('pointermove', moveSwapDrag);
        document.addEventListener('pointerup', e => {
            if (swapDrag && e.pointerId === swapDrag.pointerId) swappedByPointer = endSwapDrag(true);
        });
        document.addEventListener('pointercancel', e => {
            if (swapDrag && e.pointerId === swapDrag.pointerId) endSwapDrag(false);
        });
        // A lifted tile follows the finger: the page must not take the move
        // for a scroll or a pull to refresh, which would cancel the drag.
        document.addEventListener('touchmove', e => { if (swapDrag?.active) e.preventDefault(); }, { passive: false });
        window.addEventListener('blur', () => endSwapDrag(false));
        document.addEventListener('mousemove', e => {
            updateSeekFill(e);
            updateLoopDrag(e);
            if (!swapDrag?.active) queueSeekZone(e);
        });
        // A finger or a pen on a seek bar.
        document.addEventListener('pointermove', e => {
            if (activeSeek?.pointerId !== e.pointerId) return;
            updateSeekFill(e);
            armTileControls();
        });
        const endTouchSeek = (e, commit) => {
            if (activeSeek?.pointerId !== e.pointerId) return;
            if (commit) commitSeek();
            activeSeek = null;
            touchSeekEndedAt = performance.now();
            setSeekZoneCell(null);
        };
        document.addEventListener('pointerup', e => endTouchSeek(e, true));
        document.addEventListener('pointercancel', e => endTouchSeek(e, false));
        document.addEventListener('mouseup', e => {
            const swapped = swappedByPointer;
            swappedByPointer = false;
            commitSeek();
            activeSeek = null;
            commitLoopDrag();
            // The drag was holding the zone open; hand it back to the pointer.
            // After a swap the tile under it is the other one.
            queueSeekZone(swapped
                ? { target: document.elementFromPoint(e.clientX, e.clientY), clientX: e.clientX, clientY: e.clientY }
                : e);
        });

        // Idle auto-hide: any pointer/keyboard activity keeps the chrome up and
        // re-arms the hide timer; stillness hides it after IDLE_HIDE_MS.
        ['mousemove', 'mousedown', 'wheel', 'keydown'].forEach(ev =>
            document.addEventListener(ev, markPointerActive, { passive: true }));
        markPointerActive();

        // Close popup when clicking anywhere outside a popup or its trigger button
        document.addEventListener('mousedown', e => {
            if (!e.target.closest('.mv-vol-popup') && !e.target.closest('.mv-cell-audio-btn')) {
                closeAllPopups();
            }
        });

        await loadSceneMeta(queue);
        render();
        startProgressSaveLoop();
    }

    document.addEventListener('DOMContentLoaded', init);
})();
