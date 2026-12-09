// multiView's queue without the page: what the stored queue holds, where a
// tile's slot is in it, the changes made to it, and how they reach Stash's
// plugin config. Nothing here touches the DOM. The one file runs in three
// places:
// - the player (index.html loads it before multiView-player.js) and the
//   Stash pages (multiView.yml loads it before multiView.js), as the one
//   global `multiViewQueue`;
// - Stash's own JavaScript engine, as the plugin's backend (multiView.yml's
//   `exec`): runPluginOperation applies one change to the stored queue
//   there, in one request (serve, below);
// - the tests (test/queue.test.js), which require it.
(function () {
    'use strict';

    // The most tiles on a wall: scenes, filter slots and clips together.
    const MAX_TILES = 16;

    // ── Items and tile keys ─────────────────────────────────────────────
    // The stored queue (configuration.plugins.multiView.queue, a JSON
    // string) holds scene ids as strings, filter slots
    // {type: 'filter', filter: {...}} and image clips. On the wall each item
    // is a tile, and each tile has a key.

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
    // sceneOf gives the scene (or image, or nothing) behind any key.
    const sceneOf = key => String(key).replace(/~\d+$/, '');
    const copyKey = (id, n) => n > 1 ? `${id}~${n}` : String(id);

    // A source that finds nothing keeps its tile, dark, keyed `none:<n>`,
    // which no scene id can be. The player numbers them.
    const NONE_KEY_PREFIX = 'none:';
    const isNoneKey = id => typeof id === 'string' && id.startsWith(NONE_KEY_PREFIX);

    // ── Reading and writing the stored queue ────────────────────────────
    // A queue edited by hand can hold a null: it is skipped.
    const withoutNulls = q => Array.isArray(q) ? q.filter(it => it != null) : q;

    // The stored queue from its JSON text. No text, text that isn't JSON
    // and JSON that isn't a list are all an empty queue.
    function parseQueue(raw) {
        try { const a = JSON.parse(raw || '[]'); return Array.isArray(a) ? withoutNulls(a) : []; }
        catch { return []; }
    }

    // The queue in Stash's answer to `{ configuration { plugins } }`. A
    // failed read must not look like an empty queue: callers write their
    // change on top of it (wiping the queue) or render it (an empty wall).
    // So it throws, and they keep the cache and skip the write. A config
    // that has no queue in it yet is an empty queue.
    function queueFromReply(ok, reply) {
        const plugins = reply?.data?.configuration?.plugins;
        if (!ok || reply?.errors?.length || !plugins) throw new Error('multiView: config read failed');
        return parseQueue(plugins.multiView?.queue);
    }

    // Throws when Stash refused the write, so no caller takes it as done.
    function checkWriteReply(ok, reply) {
        if (!ok || !reply || reply.errors?.length) throw new Error('multiView: config write failed');
    }

    // The stored queue read and written over Stash's GraphQL with
    // `request`, the page's fetch (a fake one in the tests). `change(c)`
    // asks the backend to make change `c` (see applyChange) and gives its
    // answer, the queue parsed: {status, items, hit}. It throws when the
    // backend failed (nothing was written), and throws with `unsupported`
    // set when Stash didn't run it at all (a Stash without JavaScript
    // plugins): sendChange then makes the change here instead.
    function configIO(request) {
        const post = body => request('/graphql', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        let unsupported = false;
        return {
            async change(c) {
                if (unsupported) throw Object.assign(new Error('multiView: no backend'), { unsupported: true });
                const r = await post({
                    query: 'mutation($args: Map) { runPluginOperation(plugin_id: "multiView", args: $args) }',
                    variables: { args: { change: JSON.stringify(c) } }
                });
                const j = await r.json().catch(() => null);
                const out = j?.data?.runPluginOperation;
                if (r.ok && j && !j.errors?.length && out && typeof out.queue === 'string') return answerOf(out);
                const errors = (j?.errors || []).map(e => String(e.message));
                const why = errors.join('; ');
                // Our backend's own failures start with BACKEND_ERROR; anything
                // else from Stash ("empty exec value" from an install without
                // the backend) means it didn't run. No answer is a failure.
                if (!r.ok || !j || errors.some(e => e.startsWith(BACKEND_ERROR))) throw new Error(why || 'multiView: no answer');
                unsupported = true;
                throw Object.assign(new Error(why || 'multiView: no backend'), { unsupported: true });
            },
            async read() {
                const r = await post({ query: '{ configuration { plugins } }' });
                return queueFromReply(r.ok, await r.json());
            },
            async write(q) {
                const r = await post({
                    query: 'mutation($input: Map!) { configurePlugin(plugin_id: "multiView", input: $input) }',
                    variables: { input: { queue: JSON.stringify(q) } }
                });
                checkWriteReply(r.ok, await r.json().catch(() => null));
            },
        };
    }

    // ── The store ───────────────────────────────────────────────────────
    // The queue is shared with the Stash scene-list plugin, binge web,
    // binge-iOS, and multiview-ios. Config is authoritative; the cache
    // (localStorage, in the player) is a local copy. The player seeds the
    // cache from config on load, polls it, and sends its own changes to the
    // backend, which makes each on the stored queue as it is then, so none
    // clobbers a concurrent change from another client.
    // `read()` gives the stored queue, and throws when the read failed.
    // `write(q)` throws when Stash refused it. `change(c)` is configIO's.
    // `cache` has get() and set(text) for the cache's JSON text.
    function createStore({ read, write, change: send, cache }) {
        // Writes in flight: a seed skips while there are any, so it can't
        // put a not-yet-committed config in the cache and revert our own
        // just-made change. `begun` counts every one ever started, so a seed
        // whose read was already out when one began drops what it read:
        // that can be the queue from before the change.
        let pending = 0;
        let begun = 0;

        // The cache, read on every change and render.
        function cached() {
            try { return withoutNulls(JSON.parse(cache.get() || '[]')); }
            catch { return []; }
        }

        function saveCached(q) {
            cache.set(JSON.stringify(q));
        }

        // Change `c` (see applyChange) made to the stored queue (sendChange).
        // The cache gets the queue it left. Gives {status, items, hit}:
        // status 'written', 'skipped' (it didn't apply: the cache gets the
        // stored queue) or 'failed' (nothing written, the cache as it was).
        async function change(c) {
            pending++;
            begun++;
            try {
                const r = await sendChange({ read, write, change: send }, c);
                if (r.status !== 'failed') saveCached(r.items);
                return r;
            } finally { pending--; }
        }

        // Seed or refresh the cache from config. True if the cache changed
        // (so the caller can re-resolve and re-render the wall). A failed
        // read keeps the cache, and so does one that crossed a write.
        async function seed() {
            const at = begun;
            try {
                const q = await read();
                if (begun !== at || pending > 0) return false;
                const next = JSON.stringify(q);
                if (next !== cache.get()) {
                    cache.set(next);
                    return true;
                }
            } catch { /* offline: keep the cache */ }
            return false;
        }

        return { read, cached, saveCached, change, seed, busy: () => pending > 0 };
    }

    // ── Slots ───────────────────────────────────────────────────────────
    // What makes two slots the same: the filter. `roll`, which 3.16 wrote on
    // Roulette's slots, is still read but means nothing: those tiles label
    // as any other with the same filter.
    function slotKey(item) {
        return JSON.stringify(item.filter || {});
    }

    // Same slot? Compared by slotKey, as planPreserving does.
    function sameFilter(a, b) {
        return !!a && !!b && slotKey(a) === slotKey(b);
    }

    // `queue` below is the wall: its tile keys in order. `backing` is the
    // tiles that follow a source: tile key -> the filter item it follows.

    // Which of its scene's tiles that stay this one is, in wall order, from 0.
    function copyRank(queue, backing, id) {
        const s = sceneOf(id);
        let n = 0;
        for (const k of queue) {
            if (k === id) return n;
            if (typeof k === 'string' && !backing.has(k) && sceneOf(k) === s) n++;
        }
        return 0;
    }

    // A tile's slot, as slotIndexFor finds it in a stored queue: the tile's
    // key, the filter item it follows (undefined for a tile that stays) and
    // its rank among the tiles that match the same stored items.
    function slotRef(queue, backing, id) {
        const filterItem = backing.get(id);
        const idx = queue.indexOf(id);
        const rank = filterItem
            ? queue.slice(0, idx).filter(q => sameFilter(backing.get(q), filterItem)).length
            : copyRank(queue, backing, id);
        return { id, filterItem, rank };
    }

    // Where a tile's slot (a slotRef) sits in a stored queue (the local cache
    // or config), or -1. A scene id matches by value. A filter-backed tile
    // matches the n-th slot with its filter, n being its rank among the
    // tiles sharing that filter: identical slots are interchangeable, but
    // their order is the wall's order. The tile's own index on the wall is
    // no use here: Add adds tiles before the cache catches up, and another
    // client can change the stored queue, so the two drift apart.
    // A scene on more than one tile is matched the same way: the n-th
    // stored copy for its n-th tile that stays (copyRank).
    function slotIndexFor(items, { id, filterItem, rank }) {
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

    // ── Changes ─────────────────────────────────────────────────────────
    // Each changes `items`, a stored queue, in place (a mutator for
    // mutate() gets a copy of its own) and gives what it did, for Undo, or
    // null when it can't: the tile's slot isn't there, or the wall is full.
    // A tile's slot is its slotRef.

    // The tile's slot goes. Gives where it was and what it held.
    function removeSlot(items, ref) {
        const at = slotIndexFor(items, ref);
        if (at < 0) return null;
        const entry = items[at];
        items.splice(at, 1);
        return { at, entry };
    }

    // Two tiles' slots change places. Gives the two places.
    function swapSlots(items, a, b) {
        const ka = slotIndexFor(items, a);
        const kb = slotIndexFor(items, b);
        if (ka < 0 || kb < 0 || ka === kb) return null;
        [items[ka], items[kb]] = [items[kb], items[ka]];
        return [ka, kb];
    }

    // `entry` over the tile's slot. Gives where, and what was there.
    function writeSlot(items, ref, entry) {
        const at = slotIndexFor(items, ref);
        if (at < 0) return null;
        const was = items[at];
        items[at] = entry;
        return { at, was };
    }

    // `make()` over each tile's slot, every one found before any is written
    // over. Gives [where, what was there] for each place, none twice: an
    // empty list when no slot was there.
    function writeSlots(items, refs, make) {
        const was = [];
        for (const r of refs) {
            const k = slotIndexFor(items, r);
            if (k >= 0 && !was.some(([j]) => j === k)) was.push([k, items[k]]);
        }
        for (const [k] of was) items[k] = make();
        return was;
    }

    // The tile's slot becomes two of `scene`: the tile, staying on it now,
    // and another tile of it after. Gives where, and what was there.
    function copySlot(items, ref, scene) {
        if (items.length >= MAX_TILES) return null;
        const at = slotIndexFor(items, ref);
        if (at < 0) return null;
        const was = items[at];
        items.splice(at, 1, scene, scene);
        return { at, was };
    }

    // `entry` after the tile's slot, or at the end when it isn't there.
    // Gives where it went.
    function insertAfterSlot(items, ref, entry) {
        if (items.length >= MAX_TILES) return null;
        const k = slotIndexFor(items, ref);
        const at = k < 0 ? items.length : k + 1;
        items.splice(at, 0, entry);
        return { at };
    }

    // Up to `count` new slots, `make()` each, at the end, as room allows.
    // Gives where they start and how many went in.
    function appendSlots(items, count, make) {
        const k = Math.min(count, MAX_TILES - items.length);
        if (k <= 0) return null;
        const at = items.length;
        for (let i = 0; i < k; i++) items.push(make());
        return { at, k };
    }

    // ── Resolving the wall ──────────────────────────────────────────────
    // A stored queue becomes the wall's tile keys in two steps: these plan
    // which item gets which key, and the player then finds scenes for the
    // filter slots left (fillFilterSlots, which asks Stash). Each gives
    // `out`, a key for each item (null for a filter slot still to fill),
    // and `slots`, the places of those.

    // A wall from scratch: a scene on more than one tile is numbered in
    // order (copyKey).
    function planResolve(rawQueue) {
        const seen = new Map();
        const out = rawQueue.map(item => {
            if (typeof item !== 'string') return fixedKeyOf(item);
            const n = (seen.get(item) || 0) + 1;
            seen.set(item, n);
            return copyKey(item, n);
        });
        const slots = rawQueue.map((item, i) => fixedKeyOf(item) !== null ? -1 : i).filter(i => i >= 0);
        return { out, slots };
    }

    // Like planResolve, but reuses the wall's keys (`queue`, with its
    // `backing`) for the items still stored, so adding a scene from Stash
    // doesn't interrupt videos already playing. Gives `backing` too, the
    // new one for the filter slots it kept.
    function planPreserving(rawQueue, queue, backing) {
        // The pools go in wall order, so the n-th slot with a filter keeps
        // the n-th tile showing it, and render(), which never moves a tile,
        // agrees with `queue`. The backing's own order drifts: a tile that
        // moves on goes to its end, and a swap leaves it alone.
        const available = new Map();
        for (const id of new Set(queue)) {
            const item = backing.get(id);
            if (!item) continue;
            const key = slotKey(item);
            if (!available.has(key)) available.set(key, []);
            available.get(key).push(id);
        }
        const newBacking = new Map();
        const out = rawQueue.map(fixedKeyOf);
        // A scene on more than one tile: its tiles keep their keys in wall
        // order, as moving tiles do, and a new one gets a key no tile has
        // (so it is never taken for another's tile).
        const kept = new Map();
        for (const id of queue) {
            if (typeof id !== 'string' || isImageKey(id) || isNoneKey(id) || backing.has(id)) continue;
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
            const moving = queue.find(k => backing.has(k) && !turned.has(k) && sceneOf(k) === item);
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
                newBacking.set(id, item);
                out[i] = id;
            } else {
                slots.push(i);
            }
        });
        return { out, slots, backing: newBacking };
    }

    // ── Changes as data ─────────────────────────────────────────────────
    // A change to the stored queue, as an object that can be sent: {op, ...}.
    // applyChange makes it on `items` in place and gives `hit`, what it did
    // (for Undo); null, or {skip: true, why}, when it doesn't apply, and
    // nothing is written then. Entries in a change are copied, so one entry
    // put in several places is several entries.
    const copyOf = x => JSON.parse(JSON.stringify(x));
    const isFollowing = it => !!it && typeof it === 'object' && !isImageItem(it);
    const hasImage = (items, id) => items.some(it => isImageItem(it) && String(it.id) === String(id));
    const imageEntry = id => ({ type: 'image', id: String(id), filter: { performerId: '0' } });
    function applyChange(items, c) {
        switch (c && c.op) {
            // A tile's slot (a slotRef): see the functions above.
            case 'removeSlot': return removeSlot(items, c.ref);
            case 'swapSlots': return swapSlots(items, c.a, c.b);
            case 'writeSlot': return writeSlot(items, c.ref, copyOf(c.entry));
            case 'writeSlots': { const was = writeSlots(items, c.refs, () => copyOf(c.entry)); return was.length ? was : null; }
            case 'copySlot': return copySlot(items, c.ref, String(c.scene));
            case 'insertAfterSlot': return insertAfterSlot(items, c.ref, copyOf(c.entry));
            case 'appendSlots': return appendSlots(items, c.count, () => copyOf(c.entry));
            // Every tile off. Gives what was there.
            case 'clear': return items.length ? { cleared: items.splice(0) } : null;
            // The queue becomes `items`: only while it is `expect` (its JSON),
            // when that is given. Undo puts a queue back this way, so not
            // over a change made since.
            case 'replace': {
                if (c.expect != null && JSON.stringify(items) !== c.expect) return null;
                items.splice(0, items.length, ...withoutNulls(copyOf(c.items || [])));
                return {};
            }
            // A scene on (at the end, as room allows) or off (every tile of
            // it): `want`. Not when it is so already.
            case 'toggleScene': {
                const id = String(c.id);
                if (c.want === items.includes(id)) return null;
                if (c.want) { if (items.length >= MAX_TILES) return null; items.push(id); return {}; }
                for (let k; (k = items.indexOf(id)) >= 0;) items.splice(k, 1);
                return {};
            }
            // The same for an image clip.
            case 'toggleImage': {
                if (c.want === hasImage(items, c.id)) return null;
                if (c.want) { if (items.length >= MAX_TILES) return null; items.push(imageEntry(c.id)); return {}; }
                for (let k = items.length - 1; k >= 0; k--) if (isImageItem(items[k]) && String(items[k].id) === String(c.id)) items.splice(k, 1);
                return {};
            }
            // The item a list showed at `index` (`item`, its JSON) goes.
            // Matched by value, not by place alone, so a change elsewhere in
            // between can't make it take another.
            case 'removeItem': {
                const k = JSON.stringify(items[c.index]) === c.item ? c.index : items.findIndex(x => JSON.stringify(x) === c.item);
                if (k < 0) return null;
                return { at: k, entry: items.splice(k, 1)[0] };
            }
            // Every tile of scene `id` goes.
            case 'removeScene': {
                const id = String(c.id), at = [];
                for (let k = items.length - 1; k >= 0; k--) if (items[k] === id) { items.splice(k, 1); at.unshift(k); }
                return at.length ? { at } : null;
            }
            // Scene `id`'s first tile becomes `entry`, and its others go.
            case 'replaceScene': {
                const id = String(c.id);
                const first = items.indexOf(id);
                if (first < 0) return null;
                for (let k = items.length - 1; k > first; k--) if (items[k] === id) items.splice(k, 1);
                items[first] = copyOf(c.entry);
                return { at: first };
            }
            // `count` tiles: fewer drops the last ones, more adds `entry`s.
            case 'resize': {
                const n = Math.max(0, Math.min(MAX_TILES, c.count));
                if (n === items.length) return null;
                if (n < items.length) return { dropped: items.splice(n) };
                const at = items.length;
                while (items.length < n) items.push(copyOf(c.entry));
                return { at, k: n - at };
            }
            // The Multiview panel's Add or Replace on a Stash list.
            case 'send': return sendSlots(items, c.how, c.plan);
            default: throw new Error(`${BACKEND_ERROR} no such change: ${c && c.op}`);
        }
    }

    // The Multiview panel's change: `how` 'add' or 'replace', `plan` the
    // ticked scenes ({ticked: [ids]}) or `count` tiles that follow `item`.
    // Replace puts them in place of the tiles that follow something (the
    // ones that show a scene or a clip stay). Its hit has the counts and
    // `before`, the queue it changed. Skipped with `why`: 'nothingFollows',
    // 'allOn' or 'wallFull'.
    function sendSlots(items, how, plan) {
        const room = MAX_TILES - items.length;
        const following = items.filter(isFollowing).length;
        const before = items.slice();   // for Undo
        const put = out => items.splice(0, items.length, ...out);
        if (how === 'replace' && !following) return { skip: true, why: 'nothingFollows' };
        if (plan.ticked) {
            const fresh = plan.ticked.map(String).filter(id => !items.includes(id));
            const on = plan.ticked.length - fresh.length;
            if (!fresh.length) return { skip: true, why: 'allOn' };
            if (how === 'add') {
                if (room <= 0) return { skip: true, why: 'wallFull' };
                const add = fresh.slice(0, room);
                put([...items, ...add]);
                return { added: add.length, on, cut: fresh.length - add.length, before };
            }
            const out = [];
            let k = 0;
            for (const it of items) {
                if (!isFollowing(it)) out.push(it);
                else if (k < fresh.length) out.push(fresh[k++]);
            }
            while (k < fresh.length && out.length < MAX_TILES) out.push(fresh[k++]);
            put(out);
            return { replaced: following, added: k, on, cut: fresh.length - k, before };
        }
        if (how === 'add') {
            if (room <= 0) return { skip: true, why: 'wallFull' };
            const n = Math.min(plan.count, room);
            put([...items, ...Array.from({ length: n }, () => copyOf(plan.item))]);
            return { added: n, before };
        }
        put(items.map(it => isFollowing(it) ? copyOf(plan.item) : it));
        return { replaced: following, before };
    }

    // The backend's answer as the clients take it. Queue and hit go as JSON
    // text: Stash's GraphQL would hand objects back with their keys sorted,
    // and a queue compared by its JSON (Undo's `expect`) would never match.
    function answerOf(out) {
        return { status: out.status, items: parseQueue(out.queue), hit: out.hit ? JSON.parse(out.hit) : null };
    }

    // Change `c` made to the stored queue: by the backend, in one request,
    // or (a Stash that doesn't run it) read, changed and written here, in
    // one pass, as before there was a backend. `io` is configIO's.
    // Gives {status: 'written' | 'skipped' | 'failed', items, hit}: items
    // is the stored queue it left (the one read, when skipped).
    async function sendChange(io, c) {
        if (io.change) {
            try { return await io.change(c); }
            catch (e) { if (!e.unsupported) return { status: 'failed', items: null, hit: null }; }
        }
        let items;
        try { items = await io.read(); }
        catch { return { status: 'failed', items: null, hit: null }; }
        const work = items.slice();
        const hit = applyChange(work, c);
        if (!hit || hit.skip) return { status: 'skipped', items, hit: hit || null };
        try { await io.write(work); }
        catch { return { status: 'failed', items: null, hit: null }; }
        return { status: 'written', items: work, hit };
    }

    // ── The backend ─────────────────────────────────────────────────────
    // runPluginOperation(plugin_id: "multiView", args: {change: <JSON>})
    // runs this file in Stash's own JavaScript engine (multiView.yml's
    // `exec`). serve reads the stored queue, makes the change, saves it and
    // gives the queue it left, all in that one request, so clients no longer
    // read, change and write over each other across the network. A read
    // that fails throws, and nothing is written.
    // Stash runs requests side by side and has no lock round its config,
    // and configurePlugin replaces the plugin's whole config: two changes
    // could still each read the queue, and the later save drop the other's
    // change. So a change takes a lock first, `queueLock` in that config
    // ("<who>@<ms>"), the way Fischer's algorithm does with one register:
    // only when it's free, then waits LOCK_SETTLE and takes it as its own
    // only if it still says so (another taking it at the same moment wrote
    // after). It is let go in the save that makes the change. A lock older
    // than LOCK_HOLD was left by a change that died, and is free.
    // `gqlDo(query, variables)` gives the data, and throws when Stash does;
    // `sleep(ms)` waits; `now()` is the clock.
    const BACKEND_ERROR = 'multiView:';
    const READ = '{ configuration { plugins } }';
    const SAVE = 'mutation($input: Map!) { configurePlugin(plugin_id: "multiView", input: $input) }';
    const LOCK_SETTLE = 40, LOCK_HOLD = 3000, LOCK_WAIT = 10000;
    function readStored(gqlDo) {
        const d = gqlDo(READ, {});
        const plugins = d && d.configuration && d.configuration.plugins;
        if (!plugins) throw new Error(`${BACKEND_ERROR} config read failed`);
        const config = plugins.multiView || {};
        return { config, items: parseQueue(config.queue) };
    }
    function save(gqlDo, config, values) {
        gqlDo(SAVE, { input: Object.assign({}, config, values) });
    }
    function lockHolder(stored, now) {
        const m = /^(.+)@(\d+)$/.exec(stored.config.queueLock || '');
        return m && now() - Number(m[2]) < LOCK_HOLD ? m[1] : null;
    }
    // `fn(stored, saveAndRelease)` with the lock held: `stored` read once it
    // was, `saveAndRelease(values)` saves those over it and lets the lock go.
    function withLock(gqlDo, who, sleep, now, fn) {
        const until = now() + LOCK_WAIT;
        while (now() < until) {
            const seen = readStored(gqlDo);
            const holder = lockHolder(seen, now);
            if (holder && holder !== who) { sleep(5 + Math.floor(Math.random() * 20)); continue; }
            save(gqlDo, seen.config, { queueLock: `${who}@${now()}` });
            sleep(LOCK_SETTLE);
            const mine = readStored(gqlDo);
            if (lockHolder(mine, now) !== who) continue;
            let let_go = false;
            try {
                return fn(mine, values => { save(gqlDo, mine.config, Object.assign({}, values, { queueLock: '' })); let_go = true; });
            } finally {
                if (!let_go) {
                    try { const x = readStored(gqlDo); if (lockHolder(x, now) === who) save(gqlDo, x.config, { queueLock: '' }); }
                    catch (e) { /* it runs out by itself */ }
                }
            }
        }
        throw new Error(`${BACKEND_ERROR} the queue stayed busy, so the change was not made`);
    }
    // The plugin's hooks (multiView.yml): a scene or an image clip deleted
    // in Stash comes off the wall, every tile of it. Null for any other.
    function hookChange(hook) {
        const type = hook.type || hook.Type;
        const id = hook.id || hook.ID || (hook.input && hook.input.id);
        if (!id) return null;
        if (type === 'Scene.Destroy.Post') return { op: 'removeScene', id: String(id) };
        if (type === 'Image.Destroy.Post') return { op: 'toggleImage', id: String(id), want: false };
        return null;
    }
    function serve(args, gqlDo, who, sleep, now) {
        sleep = sleep || (() => {});
        now = now || Date.now;
        const hook = args.hookContext;
        const c = hook ? hookChange(hook) : typeof args.change === 'string' ? JSON.parse(args.change) : args.change;
        if (hook && !c) return { status: 'skipped', queue: null, hit: null };
        const answer = (status, items, hit) => ({ status, queue: JSON.stringify(items), hit: hit ? JSON.stringify(hit) : null });
        const first = readStored(gqlDo);
        if (!c) return answer('read', first.items, null);
        // It doesn't apply to the queue as it is: nothing to lock or save.
        const trial = applyChange(first.items.slice(), c);
        if (!trial || trial.skip) return answer('skipped', first.items, trial);
        return withLock(gqlDo, who, sleep, now, (stored, saveAndRelease) => {
            const work = stored.items.slice();
            const hit = applyChange(work, c);
            if (!hit || hit.skip) { saveAndRelease({}); return answer('skipped', stored.items, hit); }
            saveAndRelease({ queue: JSON.stringify(work) });
            return answer('written', work, hit);
        });
    }
    // Stash's side: `input.Args`, `gql.Do`, `util.Sleep`. The answer is
    // {Output} or {Error}.
    function serveStash(input, gql) {
        try {
            const args = (input && (input.Args || input.args)) || {};
            const sleep = typeof util !== 'undefined' && util.Sleep ? ms => util.Sleep(ms)
                : ms => { const t = Date.now() + ms; while (Date.now() < t) { /* no Sleep: wait here */ } };
            const who = Math.random().toString(36).slice(2) + Date.now().toString(36);
            return { Output: serve(args, (q, v) => gql.Do(q, v || {}), who, sleep, Date.now) };
        } catch (e) {
            const why = String((e && e.message) || e);
            return { Error: why.startsWith(BACKEND_ERROR) ? why : `${BACKEND_ERROR} ${why}` };
        }
    }

    const api = Object.freeze({
        MAX_TILES, NONE_KEY_PREFIX,
        isImageItem, isImageKey, imageKey, imageIdOf, fixedKeyOf, sceneOf, copyKey, isNoneKey,
        parseQueue, queueFromReply, checkWriteReply, configIO, createStore,
        slotKey, sameFilter, copyRank, slotRef, slotIndexFor,
        removeSlot, swapSlots, writeSlot, writeSlots, copySlot, insertAfterSlot, appendSlots,
        applyChange, sendSlots, sendChange, answerOf, hookChange, serve, serveStash,
        planResolve, planPreserving,
    });
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else globalThis.multiViewQueue = api;
})();

// In Stash's engine (no window; `input` and `gql` given), this file's last
// value is the backend's answer.
typeof window === 'undefined' && typeof input !== 'undefined' && typeof gql !== 'undefined'
    ? multiViewQueue.serveStash(input, gql) : undefined;
