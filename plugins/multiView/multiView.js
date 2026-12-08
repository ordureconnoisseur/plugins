(function () {
    'use strict';

    if (window.multiViewLoaded) return;
    window.multiViewLoaded = true;

    const STORAGE_KEY = 'stash-multiview-queue';
    // + on cards: the add button on each scene card and image clip. Its
    // name is from when it was picking mode.
    const MODE_STORAGE_KEY = 'stash-multiview-picking-mode';
    const PLAYER_URL = '/plugin/multiView/assets/index.html';

    function getPickingMode() {
        return localStorage.getItem(MODE_STORAGE_KEY) === 'true';
    }

    function setPickingMode(on) {
        if (getPickingMode() === !!on) return;
        localStorage.setItem(MODE_STORAGE_KEY, on ? 'true' : 'false');
        applyPickingMode();
    }

    function applyPickingMode() {
        document.body.classList.toggle('mv-picking-mode', getPickingMode());
        injectImageCardButtons();
        paintSendPanel();
        announce();
    }

    const MAX_QUEUE = 16;

    // A queued image clip: {type: 'image', id, filter}. The filter matches no
    // scene (performer 0), so a player that predates image entries skips the
    // slot instead of filling it with a random scene.
    const isImageEntry = it => !!it && typeof it === 'object' && it.type === 'image';
    const imageEntry = id => ({ type: 'image', id: String(id), filter: { performerId: '0' } });
    const hasImage = (items, id) => items.some(it => isImageEntry(it) && String(it.id) === String(id));

    // ── Queue storage ────────────────────────────────────────────────
    // The queue is SHARED across four clients (this plugin, the player,
    // binge web, binge-iOS, multiview-ios). The single source of truth is
    // Stash's plugin config (configuration.plugins.multiView.queue);
    // localStorage is only a fast local cache, always reconciled FROM
    // config. Every mutation is a read-modify-write of config so a
    // concurrent change from another client is never clobbered.

    // Fast synchronous read of the local cache — for rendering buttons.
    // A queue edited by hand can hold a null: it is skipped.
    const withoutNulls = q => Array.isArray(q) ? q.filter(it => it != null) : q;

    function getQueue() {
        try { return withoutNulls(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')); }
        catch { return []; }
    }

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

    // Reflect a queue into the local cache + refresh all UI.
    function reflectQueue(q) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(q));
        refreshUi();
    }

    // The card buttons, the Multiview button and its panel, and the event
    // for themes all say what the cache holds.
    function refreshUi() {
        updateAllButtons();
        updateSendBtn();
        paintSendPanel();
        announce();
    }

    // Tell themes and other plugins that the wall or the picking preference
    // changed, so none has to poll: a `multiview:change` event on window,
    // once per change, with both in its detail.
    let announced = null;
    function announce() {
        const now = (localStorage.getItem(STORAGE_KEY) || '[]') + '|' + getPickingMode();
        if (now === announced) return;
        announced = now;
        window.dispatchEvent(new CustomEvent('multiview:change', { detail: { queue: getQueue(), picking: getPickingMode() } }));
    }

    // Pull the authoritative queue from config into the local cache.
    // Cheap; called on load, on a poll, on visibility, and on the
    // cross-tab storage event so the buttons always reflect reality.
    //
    // As in the player: no sync starts while a write of ours is out, and one
    // whose read was out when a write began drops what it read, which can be
    // the queue from before the change. Reflected, that queue undid the
    // change on every button until the next poll.
    let syncing = false;
    let pendingConfigWrites = 0;
    let configWritesBegun = 0;
    async function syncFromConfig() {
        if (syncing || pendingConfigWrites > 0) return;
        syncing = true;
        const begun = configWritesBegun;
        try {
            const q = await fetchConfigQueue();
            if (configWritesBegun !== begun || pendingConfigWrites > 0) return;
            if (JSON.stringify(q) !== localStorage.getItem(STORAGE_KEY)) reflectQueue(q);
        } catch { /* offline / transient — keep the cache */ }
        finally { syncing = false; }
    }

    // Apply a mutation to the LIVE config queue. `mutator(items)` returns
    // the new array, or null to abort (already-satisfied / rejected). For
    // scene toggles, pass {verify, want} to read back and retry if a
    // concurrent writer clobbered our intent — idempotent set intents
    // converge. configurePlugin is last-write-wins with no CAS, so this
    // read-back-and-retry is what makes concurrency safe.
    // Returns 'written', 'skipped' (the mutator aborted) or 'failed'.
    async function mutateConfigQueue(mutator, opts) {
        pendingConfigWrites++;
        configWritesBegun++;
        try { return await writeThroughConfig(mutator, opts); }
        finally { pendingConfigWrites--; }
    }

    async function writeThroughConfig(mutator, opts) {
        opts = opts || {};
        for (let attempt = 0; attempt < 4; attempt++) {
            let items;
            try { items = await fetchConfigQueue(); }
            catch { return 'failed'; }
            const next = mutator(items.slice());
            if (next === null) { reflectQueue(items); return 'skipped'; }
            try { await writeConfigQueue(next); }
            catch { return 'failed'; }
            if (!('verify' in opts)) { reflectQueue(next); return 'written'; }
            let after;
            try { after = await fetchConfigQueue(); }
            catch { reflectQueue(next); return 'written'; }
            const present = typeof opts.verify === 'function' ? opts.verify(after) : after.includes(opts.verify);
            if (present === opts.want) { reflectQueue(after); return 'written'; }
            // Clobbered — loop and re-apply against the now-current queue.
        }
        try { reflectQueue(await fetchConfigQueue()); } catch { /* keep cache */ }
        return 'failed';
    }

    // A tile that follows a source (in order or shuffled), as against one
    // that stays on a scene or an image clip.
    const isFollowing = it => !!it && typeof it === 'object' && !isImageEntry(it);

    function parseCurrentFilter() {
        const path = window.location.pathname;
        const params = new URLSearchParams(window.location.search);
        const f = {};

        // Entity-scoped scene pages. On these routes Stash injects the
        // entity as an implicit criterion via its useXxxFilterHook —
        // there's no c-param, so we have to add it ourselves.
        const performerMatch = path.match(/^\/performers\/(\d+)\/scenes/);
        const tagMatch       = path.match(/^\/tags\/(\d+)\/scenes/);
        const studioMatch    = path.match(/^\/studios\/(\d+)\/scenes/);
        const groupMatch     = path.match(/^\/groups\/(\d+)\/scenes/);
        if (performerMatch) f.performerId = performerMatch[1];
        if (tagMatch)       f.tagId       = tagMatch[1];
        if (studioMatch)    f.studioId    = studioMatch[1];
        if (groupMatch)     f.groupId     = groupMatch[1];

        // Query-string filters (scenes browse page)
        if (params.get('q')) f.q = params.get('q');
        const cParams = params.getAll('c');
        if (cParams.length) f.c = cParams;

        return Object.keys(f).length ? f : null;
    }

    // This list's search as a filter: its criteria and text, and the
    // performer, studio, tag or group whose page it is on (the bare page
    // too, whose first tab is its scenes).
    function sceneFilterHere() {
        return Object.assign({}, bareEntityFilter(), parseCurrentFilter());
    }

    // One tile that follows this list, shuffled (window.multiView).
    function addFilterSlot() {
        const f = sceneFilterHere();
        if (!Object.keys(f).length) return Promise.resolve('skipped');
        if (getQueue().length >= MAX_QUEUE) { alert('The Multiview wall is full: 16 tiles at most.'); return Promise.resolve('skipped'); }
        // Read-modify-write config so a concurrent change isn't clobbered.
        return mutateConfigQueue(items => {
            if (items.length >= MAX_QUEUE) return null;
            items.push({ type: 'filter', filter: f });
            return items;
        });
    }

    function isQueued(id) {
        return getQueue().includes(String(id));
    }

    function toggleScene(id) {
        id = String(id);
        const q0 = getQueue();
        const want = !q0.includes(id);   // intent = the inverse of what the user saw
        if (want && q0.length >= MAX_QUEUE) { alert('The Multiview wall is full: 16 tiles at most.'); return Promise.resolve('skipped'); }
        // Optimistic cache flip for instant button feedback.
        const q = q0.slice();
        // Off takes every tile of the scene off (the wall can show one
        // scene on two tiles, each with its own loop).
        if (want) q.push(id); else for (let i; (i = q.indexOf(id)) >= 0;) q.splice(i, 1);
        reflectQueue(q);
        // Apply the set intent to the live config, verifying it stuck.
        return mutateConfigQueue(items => {
            const present = items.includes(id);
            if (want === present) return null;             // already satisfied
            if (want) { if (items.length >= MAX_QUEUE) return null; items.push(id); }
            else for (let k; (k = items.indexOf(id)) >= 0;) items.splice(k, 1);
            return items;
        }, { verify: id, want });
    }

    // Remove the item the caller saw at `index`. Matched by value, not by
    // place alone, so a change from the player, binge or the iOS app in
    // between cannot make it remove a different item.
    function removeAt(index) {
        const seen = getQueue()[index];
        if (seen === undefined) return Promise.resolve('skipped');
        const key = JSON.stringify(seen);
        return mutateConfigQueue(items => {
            const k = JSON.stringify(items[index]) === key ? index : items.findIndex(x => JSON.stringify(x) === key);
            if (k < 0) return null;
            items.splice(k, 1);
            return items;
        });
    }

    function isImageQueued(id) {
        return hasImage(getQueue(), id);
    }

    // As toggleScene, for an image clip.
    function toggleImage(id) {
        id = String(id);
        const q0 = getQueue();
        const want = !hasImage(q0, id);
        if (want && q0.length >= MAX_QUEUE) { alert('The Multiview wall is full: 16 tiles at most.'); return; }
        const dropImage = items => items.filter(it => !(isImageEntry(it) && String(it.id) === id));
        reflectQueue(want ? [...q0, imageEntry(id)] : dropImage(q0));
        mutateConfigQueue(items => {
            if (want === hasImage(items, id)) return null;
            if (!want) return dropImage(items);
            if (items.length >= MAX_QUEUE) return null;
            items.push(imageEntry(id));
            return items;
        }, { verify: items => hasImage(items, id), want });
    }

    // Which images are clips (a video file, GIFs included), by image id. Only
    // clips get a button: a still has nothing to play. Looked up in one
    // request per batch of new cards.
    const clipStatus = new Map();   // image id -> true / false
    const clipPending = new Set();

    async function lookupClips(ids) {
        const want = [...new Set(ids)].filter(id => /^\d+$/.test(id) && !clipStatus.has(id) && !clipPending.has(id));
        if (!want.length) return;
        want.forEach(id => clipPending.add(id));
        let data = null;
        try {
            const query = '{ ' + want.map(id => `i${id}: findImage(id: "${id}") { visual_files { __typename } }`).join(' ') + ' }';
            const r = await fetch('/graphql', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ query })
            });
            data = (await r.json())?.data || null;
        } catch { /* no buttons for these; a reload asks again */ }
        want.forEach(id => {
            clipPending.delete(id);
            clipStatus.set(id, data?.['i' + id]?.visual_files?.[0]?.__typename === 'VideoFile');
        });
        injectImageCardButtons();
        paintSendPanel();
    }

    // ── Card buttons ────────────────────────────────────────────────────

    function injectCardButtons() {
        document.querySelectorAll('.scene-card').forEach(card => {
            if (card.querySelector('.mv-add-btn')) return;

            const link = card.querySelector('a[href*="/scenes/"]');
            if (!link) return;
            const match = link.getAttribute('href').match(/\/scenes\/(\d+)/);
            if (!match) return;
            const id = match[1];

            const btn = document.createElement('button');
            btn.className = 'mv-add-btn' + (isQueued(id) ? ' mv-queued' : '');
            btn.dataset.sceneId = id;
            btn.title = isQueued(id) ? ON_WALL_TITLE : ADD_TITLE;
            btn.innerHTML = isQueued(id) ? CHECK_SVG : PLUS_ICON_SVG;

            btn.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                toggleScene(id);
                btn.innerHTML = isQueued(id) ? CHECK_SVG : PLUS_ICON_SVG;
                btn.classList.toggle('mv-queued', isQueued(id));
            });

            card.style.position = 'relative';
            card.appendChild(btn);
        });
    }

    // Image cards get the same button, on clips only. The lookup waits for
    // + on cards, so browsing images otherwise costs no extra requests.
    function injectImageCardButtons() {
        if (!getPickingMode()) return;
        const unknown = [];
        document.querySelectorAll('.image-card').forEach(card => {
            if (card.querySelector('.mv-add-btn')) return;
            const link = card.querySelector('a[href*="/images/"]');
            const match = link && link.getAttribute('href').match(/\/images\/(\d+)/);
            if (!match) return;
            const id = match[1];
            const clip = clipStatus.get(id);
            if (clip === undefined) { unknown.push(id); return; }
            if (!clip) return;

            const btn = document.createElement('button');
            btn.className = 'mv-add-btn' + (isImageQueued(id) ? ' mv-queued' : '');
            btn.dataset.imageId = id;
            btn.title = isImageQueued(id) ? ON_WALL_TITLE : ADD_TITLE;
            btn.innerHTML = isImageQueued(id) ? CHECK_SVG : PLUS_ICON_SVG;
            btn.addEventListener('click', e => {
                e.preventDefault();
                e.stopPropagation();
                toggleImage(id);   // reflectQueue() refreshes this button
            });

            card.style.position = 'relative';
            card.appendChild(btn);
        });
        if (unknown.length) lookupClips(unknown);
    }

    // ── This scene, this clip ───────────────────────────────────────────
    // A scene's own page, or an image's when it is a clip: the panel offers
    // to put that one on the wall, or take it off.

    function sceneHere() {
        const m = window.location.pathname.match(/^\/scenes\/(\d+)/);
        return m && !window.location.pathname.includes('/edit') ? m[1] : null;
    }

    function currentImageId() {
        const m = window.location.pathname.match(/^\/images\/(\d+)/);
        return m && !window.location.pathname.includes('/edit') ? m[1] : null;
    }

    // ── Update all existing card buttons ────────────────────────────────

    function updateAllButtons() {
        document.querySelectorAll('.mv-add-btn').forEach(btn => {
            const queued = btn.dataset.imageId ? isImageQueued(btn.dataset.imageId) : isQueued(btn.dataset.sceneId);
            btn.innerHTML = queued ? CHECK_SVG : PLUS_ICON_SVG;
            btn.classList.toggle('mv-queued', queued);
            const title = queued ? ON_WALL_TITLE : ADD_TITLE;
            if (btn.title !== title) btn.title = title;
        });
    }

    // ── The wall ────────────────────────────────────────────────────────

    // Cache-bust the HTML itself so a stale cached index.html can't keep
    // pointing at old ?v= asset versions (browsers cache the navigation
    // document). Each launch fetches fresh markup.
    function openWall() {
        return window.open(PLAYER_URL + '?t=' + Date.now(), '_blank');
    }

    // Every tile off, with Undo in a note (for window.multiView; the wall
    // has its own Clear). Undo puts them back only while the wall is still
    // empty.
    async function clearWall() {
        let cleared = null;
        const res = await mutateConfigQueue(items => {
            if (!items.length) return null;
            cleared = items;
            return [];
        });
        if (res === 'failed') { alert('Stash did not answer, so the Multiview wall was not cleared.'); return res; }
        if (res !== 'written' || !cleared) return res;
        showWallToast(`Cleared the wall: ${cleared.length} tile${cleared.length === 1 ? '' : 's'}.`, { previous: cleared, written: [] });
        return res;
    }

    // Writing text, even the same text, swaps the text node: a change the
    // page's MutationObserver sees, which runs the inject functions (and so
    // this) again, forever.
    function setText(el, text) {
        if (el.textContent !== text) el.textContent = text;
    }

    // ── This list ───────────────────────────────────────────────────────
    // What the Multiview panel sends: a scenes list (the scenes page, and
    // the scenes of a performer, studio, tag or group), the scenes ticked
    // on it, or this list as a tile's source, in its own order from the
    // page on screen, or shuffled.

    // The entity of a bare entity page (/performers/2), whose first tab is
    // its scenes; parseCurrentFilter covers /performers/2/scenes.
    function bareEntityFilter() {
        const m = window.location.pathname.match(/^\/(performers|studios|tags|groups)\/(\d+)\/?$/);
        if (!m) return null;
        const key = { performers: 'performerId', studios: 'studioId', tags: 'tagId', groups: 'groupId' }[m[1]];
        return { [key]: m[2] };
    }

    function isPlayListAllowedHere() {
        const p = window.location.pathname;
        if (/^\/scenes\/?$/.test(p) || /^\/(performers|studios|tags|groups)\/\d+\/scenes\/?$/.test(p)) return true;
        // A bare entity page counts while it is showing scene cards.
        return !!bareEntityFilter() && !!document.querySelector('.scene-card')
            && !document.querySelector('.image-card, .gallery-card, .performer-card');
    }

    // Scenes ticked on the page, in the order shown: Refract's scene grid,
    // Stash's own cards, or the list view's rows.
    function selectedSceneIds() {
        const ids = [];
        const add = el => {
            const href = el?.querySelector('a[href*="/scenes/"]')?.getAttribute('href') || '';
            const m = href.match(/\/scenes\/(\d+)/);
            if (m && !ids.includes(m[1])) ids.push(m[1]);
        };
        document.querySelectorAll('.scene-card').forEach(card => {
            if (card.querySelector('.refract-scenegrid-check[aria-checked="true"], input.card-check:checked')) add(card);
        });
        document.querySelectorAll('tr').forEach(row => {
            if (row.querySelector('td input[type="checkbox"]:checked')) add(row);
        });
        return ids;
    }

    // The count of tiles to add, shared with the wall's Add panel. Its
    // name is from when that was Roulette.
    const ROULETTE_COUNT_KEY = 'stash-multiview-roulette-count';

    function listCount() {
        const n = parseInt(localStorage.getItem(ROULETTE_COUNT_KEY) || '4', 10);
        return Math.max(1, Math.min(MAX_QUEUE, n || 4));
    }

    // This list played in order: its search (as sceneFilterHere), its sort
    // and where the page on screen starts. Stash leaves sortdir out of the
    // URL when it is the sort's default (descending for date, else
    // ascending), and perPage when it is 40. A tag, studio or group page
    // takes in the scenes of its sub-tags (and so on) only when its
    // "include sub-... content" switch is on, kept in Stash's UI settings.
    function currentListSlot(ui) {
        const params = new URLSearchParams(window.location.search);
        const f = Object.assign({}, bareEntityFilter(), parseCurrentFilter());
        const sortby = params.get('sortby') || 'date';
        const sortdir = params.get('sortdir');
        f.sort = sortby;
        f.dir = sortdir ? (sortdir === 'desc' ? 'DESC' : 'ASC') : (sortby === 'date' ? 'DESC' : 'ASC');
        const page = Math.max(1, parseInt(params.get('p'), 10) || 1);
        const per = Math.max(1, parseInt(params.get('perPage'), 10) || 40);
        f.from = (page - 1) * per;
        const sub = f.tagId ? ui?.showChildTagContent : f.studioId ? ui?.showChildStudioContent : f.groupId ? ui?.showChildGroupContent : undefined;
        if (f.tagId || f.studioId || f.groupId) f.depth = sub ? -1 : 0;
        return f;
    }

    async function fetchUiConfig() {
        const r = await fetch('/graphql', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: '{ configuration { ui } }' })
        });
        const j = await r.json();
        if (!r.ok || j?.errors?.length) throw new Error('multiView: ui config read failed');
        return j?.data?.configuration?.ui || {};
    }

    // The player keeps where each list has got to in this browser
    // (`stash-multiview-cursor`, keyed by the list). A list sent again
    // starts from the page it was sent from, not where the wall had got to.
    function forgetListPlace(slot) {
        if (!slot) return;
        try {
            const places = JSON.parse(localStorage.getItem('stash-multiview-cursor') || '{}');
            if (!places || typeof places !== 'object' || !(JSON.stringify(slot) in places)) return;
            delete places[JSON.stringify(slot)];
            localStorage.setItem('stash-multiview-cursor', JSON.stringify(places));
        } catch { /* nothing kept, or no storage */ }
    }

    // ── This list in words ──────────────────────────────────────────────
    // The words a tile's label will use (sourceLabel in the player): "Tag:
    // Outdoor", "Rating over 4 stars", "Search: beach", and for a list
    // played in order, its order ("newest first"). Names of performers,
    // tags, studios and groups come from the names the player keeps in this
    // browser (`mv.entityNames`), or from one query for those it lacks.
    const NAMES_KEY = 'mv.entityNames';
    const NAMES_MAX = 400;
    const NAME_QUERY = { performer: 'findPerformer', tag: 'findTag', studio: 'findStudio', group: 'findGroup', like: 'findScene' };
    const NAME_FIELDS = { like: 'name: title files { basename }' };
    const namesAsked = new Set();

    function knownNames() {
        try { return JSON.parse(localStorage.getItem(NAMES_KEY) || '{}') || {}; }
        catch { return {}; }
    }

    // Newest last, as the player keeps them, the oldest dropped past the cap.
    function rememberNames(found) {
        const names = knownNames();
        for (const [k, name] of Object.entries(found)) { delete names[k]; names[k] = name; }
        const keys = Object.keys(names);
        for (const k of keys.slice(0, Math.max(0, keys.length - NAMES_MAX))) delete names[k];
        try { localStorage.setItem(NAMES_KEY, JSON.stringify(names)); } catch {}
    }

    // One query per kind, so a kind this Stash can't look up (or an error
    // in one) doesn't cost the others their names. `done` once any came.
    // A name not found is asked for again the next time the panel opens.
    async function fetchNames(keys, done) {
        keys = [...new Set(keys)].filter(k => !namesAsked.has(k));
        if (!keys.length) return;
        keys.forEach(k => namesAsked.add(k));
        const byKind = new Map();
        for (const k of keys) {
            const kind = k.split(':')[0];
            if (!byKind.has(kind)) byKind.set(kind, []);
            byKind.get(kind).push(k);
        }
        const found = {};
        await Promise.all([...byKind].map(async ([kind, some]) => {
            const fields = some.map((k, i) => `n${i}: ${NAME_QUERY[kind]}(id: "${k.split(':')[1]}") { ${NAME_FIELDS[kind] || 'name'} }`);
            let data = null;
            try {
                const r = await fetch('/graphql', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ query: `{ ${fields.join(' ')} }` })
                });
                data = (await r.json())?.data || null;
            } catch {}
            some.forEach((k, i) => {
                const name = data?.['n' + i]?.name || data?.['n' + i]?.files?.[0]?.basename;
                if (name) found[k] = name;
            });
        }));
        if (Object.keys(found).length) { rememberNames(found); done(); }
    }

    // Mirrors Stash's translateJSON (ui/v2.5/src/models/list-filter/filter.ts):
    // c-params are JSON with `{` ↔ `(` outside strings.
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

    // The parts of a filter, each { kind, name }. An id whose name is not
    // known yet goes into `missing` ("performer:12").
    function filterParts(f, missing) {
        const parts = [];
        const add = (kind, name, plain) => { if (name) parts.push({ kind, name, plain: !!plain }); };
        const named = (kind, id, fallback) => {
            const name = knownNames()[kind + ':' + id];
            if (!name && /^\d+$/.test(String(id))) missing.push(kind + ':' + id);
            return name || fallback;
        };
        if (f.likeId) add('like', named('like', f.likeId, 'a scene'));
        if (f.performerId) add('performer', named('performer', f.performerId, 'Performer'));
        if (f.tagId) add('tag', named('tag', f.tagId, '...'));
        if (f.studioId) add('studio', named('studio', f.studioId, '...'));
        if (f.groupId) add('group', named('group', f.groupId, '...'));
        for (const raw of (f.c || [])) {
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
    function filterName(f, missing) {
        const parts = filterParts(f, missing);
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

    // This list in words, played in order ("Tag: Outdoor, newest first",
    // with where it starts when that is not the top) or shuffled ("Tag:
    // Outdoor"). Nothing searched: "All scenes" in order, "Any scene"
    // shuffled, as the tiles' labels say.
    function sendWords(order, missing) {
        if (order === 'shuffled') return filterName(sceneFilterHere(), missing) || 'Any scene';
        const slot = currentListSlot(null);
        const how = /^random/.test(slot.sort) ? 'shuffled' : sortWords(slot.sort, slot.dir);
        return `${filterName(slot, missing) || 'All scenes'}, ${how}` + (slot.from ? `, starting at ${(slot.from + 1).toLocaleString()}` : '');
    }

    // ── The Multiview button ────────────────────────────────────────────
    // One button, in Stash's top bar, on every page: the only way in. It
    // says "Multiview", with how many tiles are on the wall when there are
    // any ("Multiview 9"; a phone shows the mark and the number), and opens
    // the panel below. A theme that draws its own Multiview button in the
    // top bar (Refract) opens the panel with window.multiView.openPanel,
    // and this one stays out of its way.
    const ADD_TITLE = 'Add to Multiview';
    const ON_WALL_TITLE = 'On the wall. Press to take it off.';
    const WALL_FULL = `The wall is full at ${MAX_QUEUE}. Replace, or remove a tile.`;
    const NOTHING_FOLLOWS = 'Nothing on the wall follows a source.';
    const ALL_ON = 'The ticked scenes are on the wall already.';
    const NO_ANSWER = 'Stash did not answer, so the wall was not changed. Try again.';

    // 'list' on a list of scenes the panel can send (the scenes page, and
    // the scenes of a performer, studio, tag or group); 'cards' on another
    // list with scene or image cards, where the panel has the + on cards
    // switch; else null. A scene's or an image's own page has its own
    // button.
    function sendKind() {
        const p = window.location.pathname;
        if (/^\/(scenes|images)\/\d+/.test(p)) return null;
        if (isPlayListAllowedHere()) return 'list';
        if (/^\/images\/?$/.test(p) || /^\/(performers|studios|tags)\/\d+\/images\/?$/.test(p)) return 'cards';
        return document.querySelector('.scene-card, .image-card') ? 'cards' : null;
    }

    const themeDoor = () => document.getElementById('refract-mvwall-item');

    function injectSendBtn() {
        let btn = document.getElementById('mv-send-btn');
        const bar = themeDoor() ? null : document.querySelector('nav.top-nav .navbar-buttons');
        if (!bar) {
            if (btn) { if (sendPanel?.anchor === btn) closeSendPanel(); btn.remove(); }
            return;
        }
        // First in the bar's buttons, put in once (Stash keeps the top bar
        // from page to page).
        if (!btn || btn.parentNode !== bar) {
            btn?.remove();
            btn = makeSendBtn();
            bar.insertBefore(btn, bar.firstChild);
        }
        updateSendBtn();
    }

    function makeSendBtn() {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'mv-send-btn';
        // Not `nav-utility`: Stash hides those on a phone.
        btn.className = 'btn btn-primary minimal mv-send-btn';
        btn.setAttribute('aria-haspopup', 'dialog');
        // Stash can draw its toolbar again under an open panel.
        btn.setAttribute('aria-expanded', String(!!sendPanel));
        btn.innerHTML = GRID_ICON_SVG + '<span class="mv-send-word">Multiview</span><span class="mv-send-count" hidden></span>';
        btn.addEventListener('click', e => {
            e.preventDefault();
            togglePanel(btn);
        });
        return btn;
    }

    function updateSendBtn() {
        const btn = document.getElementById('mv-send-btn');
        if (!btn) return;
        const n = getQueue().length;
        const count = btn.querySelector('.mv-send-count');
        setText(count, n ? String(n) : '');
        count.hidden = !n;
        const title = n ? `Multiview: ${n} tile${n === 1 ? '' : 's'} on the wall` : 'Multiview: the wall is empty';
        if (btn.title !== title) {
            btn.title = title;
            btn.setAttribute('aria-label', title);
        }
    }

    // ── The Multiview panel ─────────────────────────────────────────────
    // On a scene's page (or a clip's): that one, onto the wall or off it.
    // On a list of scenes: Play from (this list in words, or the scenes
    // ticked on it), Order (in this order, or shuffled), Tiles (how many,
    // and the room left), then Add and Replace; on an empty wall one
    // button, Play, which opens the wall as well. Everywhere: what is on
    // the wall, each with a button to take it off, the + on cards switch,
    // and Open the wall. Under the button; on a phone, a sheet from the
    // bottom.
    let sendPanel = null;   // { el, anchor, kind, ticked, order, busy, note, error, hint, ui }
    const SHEET_MQ = window.matchMedia('(max-width: 576px)');

    const SEND_PANEL_HTML = `
        <div class="mv-send-head"><strong>Multiview</strong><span class="mv-send-fill"></span></div>
        <div class="mv-send-this"><span class="mv-send-this-what"></span><button type="button" class="mv-send-this-btn"></button></div>
        <div class="mv-send-list">
            <div class="mv-send-row"><span class="mv-send-label">Play from</span><span class="mv-send-from"></span></div>
            <div class="mv-send-row mv-send-order"><span class="mv-send-label" id="mv-send-order-label">Order</span><span class="mv-send-seg" role="group" aria-labelledby="mv-send-order-label"><button type="button" data-order="order">In this order</button><button type="button" data-order="shuffled">Shuffled</button></span></div>
            <div class="mv-send-row mv-send-tiles"><span class="mv-send-label">Tiles</span><button type="button" class="mv-send-step" data-step="-1" aria-label="One tile fewer">&minus;</button><span class="mv-send-n"></span><button type="button" class="mv-send-step" data-step="1" aria-label="One tile more">+</button><span class="mv-send-room"></span></div>
            <div class="mv-send-buttons"><button type="button" class="mv-send-add"></button><p class="mv-send-full"></p><button type="button" class="mv-send-replace"></button></div>
            <p class="mv-send-hint"></p>
        </div>
        <p class="mv-send-cards">With <strong>+ on cards</strong> on, each scene card and image clip has a <strong>+</strong> that puts it on the wall.</p>
        <div class="mv-send-wall"><span class="mv-send-label">On the wall</span><ul class="mv-send-tiles-on"></ul></div>
        <p class="mv-send-note" role="status"></p>
        <div class="mv-send-foot"><button type="button" class="mv-send-switch" role="switch" title="A + on each scene card and image clip puts that one on the wall"><span class="mv-send-knob" aria-hidden="true"></span>+ on cards</button><button type="button" class="mv-send-open">Open the wall</button></div>`;

    // How many tiles Add makes: the count kept (shared with the wall's Add
    // panel), within the room left.
    const shownCount = room => room > 0 ? Math.max(1, Math.min(listCount(), room)) : listCount();

    // The button that opened it closes it again.
    function togglePanel(anchor) {
        if (sendPanel && sendPanel.anchor === anchor) { closeSendPanel(); return false; }
        closeSendPanel();
        openSendPanel(anchor);
        return true;
    }

    function openSendPanel(anchor) {
        const btn = anchor || document.getElementById('mv-send-btn');
        const kind = sendKind();
        if (!btn) return;
        namesAsked.clear();
        const el = document.createElement('div');
        el.id = 'mv-send-panel';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-label', 'Multiview');
        el.tabIndex = -1;
        el.innerHTML = SEND_PANEL_HTML;
        const st = {
            el, anchor: btn, kind, busy: null, note: '', error: false, hint: '', ui: null,
            ticked: kind === 'list' ? selectedSceneIds() : [],
            // A list in Stash's random order is shuffled already.
            order: /^random/.test(new URLSearchParams(window.location.search).get('sortby') || '') ? 'shuffled' : 'order',
        };
        sendPanel = st;
        for (const b of el.querySelectorAll('[data-order]')) {
            b.addEventListener('click', () => { st.order = b.dataset.order; st.note = ''; paintSendPanel(); });
        }
        for (const b of el.querySelectorAll('[data-step]')) {
            b.addEventListener('click', () => {
                const room = MAX_QUEUE - getQueue().length;
                const n = Math.max(1, Math.min(room, shownCount(room) + Number(b.dataset.step)));
                localStorage.setItem(ROULETTE_COUNT_KEY, String(n));
                paintSendPanel();
            });
        }
        const press = how => e => {
            const why = e.currentTarget.dataset.why;
            if (why) {
                // Said already, by the hint: no need to say it twice.
                if (why !== st.hint) { st.note = why; st.error = false; paintSendPanel(); }
                return;
            }
            sendTo(how);
        };
        el.querySelector('.mv-send-this-btn').addEventListener('click', () => {
            const scene = sceneHere(), clip = currentImageId();
            const full = getQueue().length >= MAX_QUEUE;
            if (scene) { if (!isQueued(scene) && full) { st.note = WALL_FULL; paintSendPanel(); return; } toggleScene(scene); }
            else if (clip) { if (!isImageQueued(clip) && full) { st.note = WALL_FULL; paintSendPanel(); return; } toggleImage(clip); }
        });
        // What is on the wall: a tile's own button takes it off (matched by
        // what was shown, so a change from elsewhere can't take the wrong one).
        el.querySelector('.mv-send-tiles-on').addEventListener('click', e => {
            const x = e.target.closest('[data-at]');
            if (!x) return;
            const i = Number(x.dataset.at), seen = getQueue()[i];
            if (seen === undefined) return;
            const q = getQueue().slice();
            q.splice(i, 1);
            reflectQueue(q);
            removeAt(i).then(res => { if (res === 'failed') { st.note = NO_ANSWER; st.error = true; syncFromConfig(); paintSendPanel(); } });
        });
        el.querySelector('.mv-send-add').addEventListener('click', press('add'));
        el.querySelector('.mv-send-replace').addEventListener('click', press('replace'));
        el.querySelector('.mv-send-switch').addEventListener('click', () => setPickingMode(!getPickingMode()));
        el.querySelector('.mv-send-open').addEventListener('click', () => { closeSendPanel(true); openWall(); });
        document.body.appendChild(el);
        if (SHEET_MQ.matches) {
            el.classList.add('mv-sheet');
            const scrim = document.createElement('div');
            scrim.id = 'mv-send-scrim';
            scrim.addEventListener('click', () => closeSendPanel());
            document.body.appendChild(scrim);
        }
        paintSendPanel();
        placeSendPanel();
        btn.setAttribute('aria-expanded', 'true');
        el.focus({ preventScroll: true });
        document.addEventListener('pointerdown', onSendOutside, true);
        document.addEventListener('keydown', onSendKey, true);
        window.addEventListener('resize', placeSendPanel);
    }

    // `focusBack`: to the button, for the keyboard.
    function closeSendPanel(focusBack = false) {
        const st = sendPanel;
        if (!st) return false;
        sendPanel = null;
        st.el.remove();
        document.getElementById('mv-send-scrim')?.remove();
        document.removeEventListener('pointerdown', onSendOutside, true);
        document.removeEventListener('keydown', onSendKey, true);
        window.removeEventListener('resize', placeSendPanel);
        st.anchor?.setAttribute('aria-expanded', 'false');
        if (focusBack && st.anchor?.isConnected) st.anchor.focus({ preventScroll: true });
        return true;
    }

    function onSendOutside(e) {
        const t = e.target;
        if (sendPanel?.el.contains(t) || sendPanel?.anchor?.contains(t) || t.closest?.('#mv-send-scrim')) return;
        closeSendPanel();
    }

    function onSendKey(e) {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        closeSendPanel(true);
    }

    // Under the button, its right edge with the button's; above it when
    // there is no room below. Kept on screen.
    function placeSendPanel() {
        const st = sendPanel;
        if (!st || st.el.classList.contains('mv-sheet')) return;
        const btn = st.anchor;
        if (!btn?.isConnected) { closeSendPanel(); return; }
        const r = btn.getBoundingClientRect(), w = st.el.offsetWidth, h = st.el.offsetHeight;
        const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
        const top = r.bottom + 6 + h > window.innerHeight - 8 && r.top - 6 - h >= 8 ? r.top - 6 - h : r.bottom + 6;
        st.el.style.left = Math.round(left + window.scrollX) + 'px';
        st.el.style.top = Math.round(top + window.scrollY) + 'px';
    }

    // Greyed out with the reason, which a press says.
    function setOff(btn, why, onTitle) {
        btn.classList.toggle('mv-off', !!why);
        if (why) {
            btn.setAttribute('aria-disabled', 'true');
            btn.dataset.why = why;
        } else {
            btn.removeAttribute('aria-disabled');
            delete btn.dataset.why;
        }
        const title = why || onTitle || '';
        if (btn.title !== title) btn.title = title;
    }

    // Writes only what changed: the panel's text is in the page the
    // MutationObserver watches.
    function paintSendPanel() {
        const st = sendPanel;
        if (!st) return;
        const el = st.el, q = getQueue(), stored = q.length;
        const room = Math.max(0, MAX_QUEUE - stored), empty = !stored;
        const following = q.filter(isFollowing).length;
        const $ = sel => el.querySelector(sel);
        const s = k => k === 1 ? '' : 's';
        setText($('.mv-send-fill'), empty ? 'The wall is empty' : `${stored} tile${s(stored)} on the wall`);
        $('.mv-send-switch').setAttribute('aria-checked', String(getPickingMode()));
        $('.mv-send-list').hidden = st.kind !== 'list';
        $('.mv-send-cards').hidden = st.kind === 'list';
        const note = $('.mv-send-note');
        setText(note, st.note);
        note.hidden = !st.note;
        note.classList.toggle('is-error', st.error);
        paintThis(st, q);
        paintOnWall(st, q);
        placeSendPanel();
        if (st.kind !== 'list') return;

        const ticked = st.ticked, fresh = ticked.filter(id => !q.includes(id));
        let n, hint = '';
        if (ticked.length) {
            setText($('.mv-send-from'), `${ticked.length} ticked scene${s(ticked.length)}`);
            // None new: the buttons say what they would do, greyed, and why.
            n = fresh.length ? Math.min(fresh.length, room) : ticked.length;
            const on = ticked.length - fresh.length;
            if (!fresh.length) hint = ALL_ON;
            else if (on) hint = `${on} of them ${on === 1 ? 'is' : 'are'} on the wall already.`;
            if (room > 0 && fresh.length > room) hint += (hint ? ' ' : '') + `Room for ${room}: the first ${room} go on.`;
        } else {
            const missing = [];
            setText($('.mv-send-from'), sendWords(st.order, missing));
            if (missing.length) fetchNames(missing, paintSendPanel);
            n = shownCount(room);
        }
        $('.mv-send-order').hidden = $('.mv-send-tiles').hidden = !!ticked.length;
        for (const b of el.querySelectorAll('[data-order]')) b.setAttribute('aria-pressed', String(b.dataset.order === st.order));
        setText($('.mv-send-n'), String(n));
        const [minus, plus] = el.querySelectorAll('.mv-send-step');
        minus.disabled = !!st.busy || room <= 0 || n <= 1;
        plus.disabled = !!st.busy || room <= 0 || n >= room;
        setText($('.mv-send-room'), room > 0 ? `room for ${room}` : 'no room');
        const hintEl = $('.mv-send-hint');
        st.hint = hint;
        setText(hintEl, hint);
        hintEl.hidden = !hint;

        const add = $('.mv-send-add'), replace = $('.mv-send-replace'), full = $('.mv-send-full');
        add.hidden = room <= 0;
        full.hidden = room > 0;
        setText(full, WALL_FULL);
        const k = Math.max(n, 1);
        setText(add, st.busy === 'add' ? (empty ? 'Starting…' : 'Adding…') : `${empty ? 'Play' : 'Add'} ${k} tile${s(k)}`);
        setOff(add, ticked.length && !fresh.length ? ALL_ON : '',
            empty ? 'Put these tiles on the wall and open it' : 'Put new tiles on the wall, in the room left');
        replace.hidden = empty;
        setText(replace, st.busy === 'replace' ? 'Replacing…'
            : following ? `Replace ${following} following tile${s(following)}` : 'Replace following tiles');
        setOff(replace, !following ? NOTHING_FOLLOWS : ticked.length && !fresh.length ? ALL_ON : '',
            ticked.length ? 'The ticked scenes take the places of the tiles that follow a source. Tiles that stay are left as they are.'
                : 'Each tile that follows a source follows this list instead. Tiles that stay are left as they are.');
        add.disabled = replace.disabled = !!st.busy;
    }

    // This scene (or clip): onto the wall, or off it.
    function paintThis(st, q) {
        const $ = sel => st.el.querySelector(sel);
        const scene = sceneHere(), image = currentImageId();
        let clip = false;
        if (image) {
            clip = clipStatus.get(image);
            if (clip === undefined) lookupClips([image]);
        }
        const box = $('.mv-send-this');
        box.hidden = !scene && !clip;
        if (box.hidden) return;
        const on = scene ? q.includes(scene) : hasImage(q, image);
        setText($('.mv-send-this-what'), on ? `This ${scene ? 'scene' : 'clip'} is on the wall` : `This ${scene ? 'scene' : 'clip'}`);
        setText($('.mv-send-this-btn'), on ? 'Take it off' : 'Put it on the wall');
        $('.mv-send-this-btn').classList.toggle('is-on', on);
    }

    // What is on the wall, in its order: a scene by its title, a clip, or
    // what a tile follows. Titles are looked up once and kept.
    const titles = new Map();   // 'scene:<id>' or 'image:<id>' -> title
    let titlesAsking = false;
    function askTitles(keys) {
        if (titlesAsking || !keys.length) return;
        titlesAsking = true;
        const query = '{ ' + keys.slice(0, 40).map(k => {
            const [kind, id] = k.split(':');
            return kind === 'scene'
                ? `s${id}: findScene(id: "${id}") { title files { basename } }`
                : `i${id}: findImage(id: "${id}") { title visual_files { ... on VideoFile { basename } ... on ImageFile { basename } } }`;
        }).join(' ') + ' }';
        fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) })
            .then(r => r.json())
            .then(j => {
                for (const k of keys.slice(0, 40)) {
                    const [kind, id] = k.split(':');
                    const d = j?.data?.[(kind === 'scene' ? 's' : 'i') + id];
                    const file = kind === 'scene' ? d?.files?.[0]?.basename : d?.visual_files?.[0]?.basename;
                    titles.set(k, d ? (d.title || (file || '').replace(/\.[^.]+$/, '') || `${kind === 'scene' ? 'Scene' : 'Clip'} ${id}`) : `${kind === 'scene' ? 'Scene' : 'Clip'} ${id} (gone)`);
                }
            })
            .catch(() => { for (const k of keys) if (!titles.has(k)) titles.set(k, k.replace(':', ' ')); })
            .finally(() => { titlesAsking = false; paintSendPanel(); });
    }

    function paintOnWall(st, q) {
        const list = st.el.querySelector('.mv-send-tiles-on');
        st.el.querySelector('.mv-send-wall').hidden = !q.length;
        const want = [], missing = [];
        const rows = q.map((it, i) => {
            let words;
            if (isImageEntry(it)) {
                const k = 'image:' + it.id;
                if (!titles.has(k)) want.push(k);
                words = 'Clip: ' + (titles.get(k) || '…');
            } else if (it && typeof it === 'object') {
                words = 'Follows ' + (filterName(it.filter || {}, missing) || 'any scene');
            } else {
                const k = 'scene:' + String(it).replace(/~\d+$/, '');
                if (!titles.has(k)) want.push(k);
                words = titles.get(k) || '…';
            }
            return `<li><span class="mv-send-on-what">${escapeHtml(words)}</span><button type="button" class="mv-send-on-x" data-at="${i}" aria-label="Take ${escapeHtml(words)} off the wall" title="Take it off the wall">&times;</button></li>`;
        }).join('');
        if (list.dataset.html !== rows) { list.dataset.html = rows; list.innerHTML = rows; }
        if (want.length) askTitles([...new Set(want)]);
        if (missing.length) fetchNames(missing, paintSendPanel);
    }

    function escapeHtml(t) {
        return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    // What a press sends: the ticked scenes, or this list as a tile's
    // source, in order (its search, sort and the page it starts at) or
    // shuffled (its search). Either way a tag, studio or group page whose
    // sub-content is off leaves it out on the wall too (depth 0).
    async function sendPlan(st) {
        if (st.ticked.length) return { ticked: st.ticked.slice() };
        const inOrder = st.order === 'order';
        if (!st.ui) st.ui = fetchUiConfig();
        let slot;
        try { slot = currentListSlot(await st.ui); }
        catch (e) { st.ui = null; throw e; }
        const filter = inOrder ? slot : sceneFilterHere();
        if (!inOrder && slot.depth === 0) filter.depth = 0;
        return { item: { type: 'filter', filter }, inOrder, words: sendWords(st.order, []), count: shownCount(MAX_QUEUE - getQueue().length) };
    }

    // The plan applied to the wall as stored now. Add puts tiles in the
    // room left. Replace changes only the tiles that follow a source, each
    // in its own place: tiles that stay, stay. Ticked scenes take those
    // places in order; more of them go on at the end while there is room,
    // fewer and the rest of those places go.
    function applySend(items, how, plan) {
        const room = MAX_QUEUE - items.length;
        const following = items.filter(isFollowing).length;
        const copy = x => JSON.parse(JSON.stringify(x));
        if (how === 'replace' && !following) return { why: NOTHING_FOLLOWS };
        if (plan.ticked) {
            const fresh = plan.ticked.filter(id => !items.includes(id));
            const on = plan.ticked.length - fresh.length;
            if (!fresh.length) return { why: ALL_ON };
            if (how === 'add') {
                if (room <= 0) return { why: WALL_FULL };
                const put = fresh.slice(0, room);
                return { items: [...items, ...put], added: put.length, on, cut: fresh.length - put.length };
            }
            const out = [];
            let k = 0;
            for (const it of items) {
                if (!isFollowing(it)) out.push(it);
                else if (k < fresh.length) out.push(fresh[k++]);
            }
            while (k < fresh.length && out.length < MAX_QUEUE) out.push(fresh[k++]);
            return { items: out, replaced: following, added: k, on, cut: fresh.length - k };
        }
        if (how === 'add') {
            if (room <= 0) return { why: WALL_FULL };
            const n = Math.min(plan.count, room);
            return { items: [...items, ...Array.from({ length: n }, () => copy(plan.item))], added: n };
        }
        return { items: items.map(it => isFollowing(it) ? copy(plan.item) : it), replaced: following };
    }

    // The note's words are the button's: "Add 4 tiles", "Added 4 tiles".
    function sendNote(how, plan, done) {
        const s = k => k === 1 ? '' : 's';
        if (plan.ticked) {
            let text = how === 'add'
                ? `Added ${done.added} ticked scene${s(done.added)}.`
                : `Replaced ${done.replaced} following tile${s(done.replaced)} with ${done.added} ticked scene${s(done.added)}.`;
            if (done.on) text += ` ${done.on} ${done.on === 1 ? 'was' : 'were'} on the wall already.`;
            if (done.cut) text += ` ${done.cut} did not fit.`;
            return text;
        }
        const any = plan.words === 'Any scene';
        if (how === 'add') {
            const one = done.added === 1;
            return `Added ${one ? 'a tile' : done.added + ' tiles'} ${any ? `that play${one ? 's' : ''} any scene` : 'from ' + plan.words}.`;
        }
        const one = done.replaced === 1;
        return `Replaced ${one ? 'a tile' : done.replaced + ' tiles'}. ${one ? 'It' : 'They'} ${any ? `play${one ? 's' : ''} any scene` : `follow${one ? 's' : ''} ${plan.words}`} now.`;
    }

    async function sendTo(how) {
        const st = sendPanel;
        if (!st || st.busy) return;
        const play = how === 'add' && !getQueue().length;
        // Play opens the wall's tab now, while the press still lets it, and
        // points it at the wall once the tiles are written. Blocked, the
        // note says so and keeps its Open the wall.
        const tab = play ? window.open('', '_blank') : null;
        st.busy = how;
        st.note = '';
        st.error = false;
        paintSendPanel();
        let res = 'failed', plan = null, done = null;
        try {
            plan = await sendPlan(st);
            res = await mutateConfigQueue(items => {
                done = applySend(items.slice(), how, plan);
                done.before = items;
                return done.items || null;
            });
        } catch { res = 'failed'; }
        st.busy = null;
        const stillOpen = sendPanel === st;
        if (res !== 'written') {
            tab?.close();
            const why = res === 'skipped' && done?.why ? done.why : NO_ANSWER;
            if (stillOpen) {
                st.note = why;
                st.error = res !== 'skipped';
                paintSendPanel();
            } else {
                showWallToast(why, {});
            }
            return;
        }
        // A list sent again starts from the page it was sent from, unless
        // tiles on the wall were following it already and go on.
        if (plan.inOrder) {
            const key = JSON.stringify(plan.item.filter);
            if (how === 'replace' || !done.before.some(it => isFollowing(it) && JSON.stringify(it.filter) === key)) forgetListPlace(plan.item.filter);
        }
        if (stillOpen) closeSendPanel(true);
        const url = PLAYER_URL + '?t=' + Date.now();
        if (tab) tab.location.href = url;
        showWallToast(sendNote(how, plan, done), { previous: done.before, written: done.items, open: true, blocked: play && !tab });
    }

    let toastTimer = 0;
    // A note at the bottom right after the Multiview panel sends tiles, or
    // the wall is cleared. `previous`: the queue Undo puts back, but only
    // over `written`, the queue the action wrote: a queue changed since (in
    // the player, or another tab) is left as it is. `open`: it offers Open
    // the wall. `blocked`: the browser blocked the wall's tab, so the note
    // says so and stays until closed.
    function showWallToast(text, { previous = null, written = null, open = false, blocked = false }) {
        document.getElementById('mv-toast')?.remove();
        clearTimeout(toastTimer);
        const toast = document.createElement('div');
        toast.id = 'mv-toast';
        toast.setAttribute('role', 'status');
        const msg = document.createElement('span');
        msg.className = 'mv-toast-text';
        msg.textContent = blocked ? text + ' The browser blocked the new tab.' : text;
        toast.appendChild(msg);
        if (open || blocked) {
            const link = document.createElement('a');
            link.className = 'mv-toast-open';
            link.href = PLAYER_URL + '?t=' + Date.now();
            link.target = '_blank';
            link.textContent = 'Open the wall';
            link.addEventListener('click', () => {
                link.href = PLAYER_URL + '?t=' + Date.now();
                setTimeout(() => toast.remove(), 0);
            });
            toast.appendChild(link);
        }
        if (previous) {
            const undo = document.createElement('button');
            undo.type = 'button';
            undo.className = 'mv-toast-undo';
            undo.textContent = 'Undo';
            undo.addEventListener('click', async () => {
                undo.disabled = true;
                const was = JSON.stringify(written);
                const done = await mutateConfigQueue(items => JSON.stringify(items) === was ? previous.slice() : null);
                msg.textContent = done === 'written' ? 'The wall is back as it was.'
                    : done === 'skipped' ? 'The wall has changed since, so Undo left it as it is.'
                    : 'Stash did not answer, so the wall was not put back.';
                undo.remove();
                toast.querySelector('.mv-toast-open')?.remove();
                clearTimeout(toastTimer);
                toastTimer = setTimeout(() => toast.remove(), 3000);
            });
            toast.appendChild(undo);
        }
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'mv-toast-close';
        close.title = 'Close';
        close.setAttribute('aria-label', 'Close');
        close.innerHTML = '&times;';
        close.addEventListener('click', () => toast.remove());
        toast.appendChild(close);
        document.body.appendChild(toast);
        if (!blocked) toastTimer = setTimeout(() => toast.remove(), 10000);
    }

    // ── Icons ───────────────────────────────────────────────────────────

    const GRID_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="10" height="12" rx="2.25"></rect><rect x="14.5" y="2.5" width="7" height="7" rx="2"></rect><rect x="14.5" y="11.5" width="7" height="10" rx="2"></rect><rect x="2.5" y="16.5" width="10" height="5" rx="2"></rect></svg>`;

    const PLUS_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 12H18M12 6V18"/></svg>`;

    const CHECK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12L10 17L19 8"/></svg>`;

    // ── Init & navigation ───────────────────────────────────────────────

    function injectAll() {
        injectCardButtons();
        injectImageCardButtons();
        injectSendBtn();
    }

    let injectDebounce = null;
    const observer = new MutationObserver(() => {
        clearTimeout(injectDebounce);
        injectDebounce = setTimeout(injectAll, 50);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    function onNavigate() {
        closeSendPanel();
        setTimeout(() => {
            applyPickingMode();
            injectAll();
            updateAllButtons();
        }, 400);
    }

    SHEET_MQ.addEventListener?.('change', () => closeSendPanel());

    // Cross-tab: another tab changed the local cache (e.g. the player
    // removed a tile), or turned + on cards on or off.
    window.addEventListener('storage', e => {
        if (e.key === STORAGE_KEY) refreshUi();
        if (e.key === MODE_STORAGE_KEY) applyPickingMode();
    });

    // Cross-CLIENT: the queue can change from binge web, binge-iOS, the
    // player, or multiview-ios. Poll config while the tab is visible, and
    // re-sync the moment it becomes visible, so the buttons never show a
    // stale queue. (storage events only fire same-origin across tabs.)
    setInterval(() => {
        if (document.visibilityState === 'visible') syncFromConfig();
    }, 5000);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') syncFromConfig();
    });

    if (typeof PluginApi !== 'undefined' && PluginApi?.Event?.addEventListener) {
        PluginApi.Event.addEventListener('stash:location', onNavigate);
    }

    // ── For themes and other plugins ─────────────────────────────────
    // Refract's Multiview tray uses these in place of clicking the plugin's
    // buttons. Every call goes through the same read-modify-write paths as
    // the plugin's own buttons. The ones that change the wall return a
    // promise of 'written', 'skipped' or 'failed'. With `multiview:change`
    // (see announce) no caller has to poll. `getPicking` and `setPicking`
    // are the + on cards switch; `addFilterSlot` adds one tile that
    // follows this list, shuffled.
    window.multiView = {
        version: 2,
        getQueue: () => getQueue(),
        getPicking: () => getPickingMode(),
        setPicking: on => setPickingMode(!!on),
        toggleScene: id => toggleScene(id),
        removeAt: index => removeAt(index),
        addFilterSlot: () => addFilterSlot(),
        canAddFilter: () => sendKind() === 'list' && Object.keys(sceneFilterHere()).length > 0,
        clear: () => clearWall(),
        open: () => openWall(),
        // The Multiview panel, under a theme's own button (`anchor`): opens
        // it, or closes it when it is open from that button. Returns true
        // when it opened.
        openPanel: anchor => togglePanel(anchor || null),
    };

    // Seed the local cache from the authoritative config on load, then
    // render.
    syncFromConfig();
    onNavigate();
})();
