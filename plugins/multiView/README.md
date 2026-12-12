# Multi-View Player

A wall of up to 16 scenes from your Stash, playing at once, in a player built for it from the ground up.

Each tile is the browser's own video element, not a copy of Stash's player, so a full wall stays light. **Direct Play** is on by default, so your files play as they are: HEVC (10-bit too), AV1, VP9 and H.264, decoded by your graphics card wherever the browser uses it, while Stash only sends the files. A tile whose file your browser can't play switches to Stash's transcode by itself, at the same place. Turn Direct Play off in Settings to always use Stash's transcode, which uses less bandwidth away from home.

- **Next** swaps a tile in about a tenth of a second, and **Auto** gets each tile's next scene ready in the background, so the change is a cut.
- **Moving tiles** follow a search, a performer, a tag or a list, and go on to the next scene when each one ends. **Your picks** stay put.
- **Loops, stepping and seeking**: loop any stretch of a scene, step through it, or seek every tile at once.
- **Fitted to each video**: the wall lays itself out to each video's shape, portrait and wide alike, and any tile can be rotated, flipped or swapped.
- **One sound at a time**, with a volume for each tile.

Over plain http, which is how Stash serves by default, browsers play 5 tiles at once. See [More than 5 tiles](#more-than-5-tiles).

## Requirements

- [Stash](https://stashapp.cc) v0.27+

## Installation

### Option 1 — Automatic (recommended)

1. In Stash go to **Settings → Plugins → Add Source** and enter:
   ```
   https://ordureconnoisseur.github.io/plugins/main/index.yml
   ```
2. Find **Multi-View Player** in the plugin browser and click **Install**

### Option 2 — Manual

1. Download this repository (Code → Download ZIP) and extract it
2. Place the `multiView` folder inside a category subfolder of your Stash plugins directory:
   - **Linux/Mac:** `~/.stash/plugins/Utilities/multiView/`
   - **Windows:** `%USERPROFILE%\.stash\plugins\Utilities\multiView\`

   > The plugin must be **two levels deep** inside the plugins directory — `plugins/Category/Plugin/`. Placing it directly under `plugins/` will cause it not to appear in Stash.

3. In Stash, go to **Settings → Plugins** and click **Reload Plugins**
4. Enable **Multi-View Player**

## Usage

### The Multiview Button

Stash's top bar has a **Multiview** button on every page, with how many tiles are on the wall (on a phone it is in the bar at the bottom, as the mark and the number). It is the only way in: press it for the Multiview panel. On a list of scenes (the scenes page, and the Scenes tab of a performer, studio, tag or group) the panel sends that list to the wall:

- **Play from** says what it will send, in the words the tiles will be labelled with: the list, as in **Tag: Outdoor, newest first, starting at 21**, or **3 ticked scenes** when you have ticked scenes with Stash's checkboxes.
- **Order**: **In this order** plays the list as it is sorted, starting with the first scene on the page you are on, and each tile that moves on takes the next scene down the list. **Shuffled** plays the list's scenes in random order. A list sorted at random starts on Shuffled.
- **Tiles**: how many to add, with **−** and **+**, and how much room is left. The player's Add panel uses the same count.
- **Add 4 tiles** puts new moving tiles at the end of the wall. On an empty wall it says **Play 4 tiles** and opens the wall in a new tab too. When the wall is full (16 tiles) the panel says so instead.
- **Replace 3 following tiles** makes every moving tile follow this list, each in its own place. Your picks and image clips stay as they are. It is greyed out while no tile follows anything.
- **+ on cards** turns on the **+** on each card (see below), and **Open the wall** opens the player in a new tab.

With scenes ticked, **Add** puts the ones that are not on the wall yet at the end of it, as your picks, while there is room. **Replace** puts them in the moving tiles' places, in order: if there are more of them, the rest go on at the end, and if there are fewer, the moving tiles left over come off. The panel says when some are on the wall already.

A note at the bottom right says what changed, with **Open the wall** and **Undo**. Undo leaves the wall alone if it has changed since (a tile removed in the player, say). If the browser blocks the new tab, the note says so and stays until you close it.

On every page the panel also lists what is on the wall, each tile with a button to take it off, and has **+ on cards** and **Open the wall**. On a scene's own page (or a clip's) it offers that one: **Put it on the wall**, or **Take it off**. Escape, a press outside the panel, or the button again closes it. On a phone it opens from the bottom of the screen.

### + on Cards

Turn on **+ on cards** in the Multiview panel and each scene card gets a **+** button: press it to put that scene on the wall, and again to take it off. It turns the accent colour (purple, or your theme's) with a ✓ while the scene is on the wall. On image pages, **image clips** get it too (see [Image Clips](#image-clips)). The switch is remembered in your browser.

### Moving Tiles

The scenes you add one by one are **your picks**: they stay on the wall until you take them off. A **moving tile** follows a search instead. When the player opens it picks a scene matching that search, and when the scene ends it goes on to another, so it keeps a stream from that search running next to your picks. Tiles from the **Multiview** button, from **+ Add** and from **More of** are all moving tiles.

A moving tile's label says what it follows, with the scene's title under it in smaller type:

| Label | Follows |
|---|---|
| The performer's name, **Tag: Outdoor**, or **Studio:** and the studio's name | A performer, tag or studio (from **More of** or **+ Add**, or **Shuffled** from the **Multiview** button on its page) |
| **Similar to** and a scene's title | Scenes like that one (**Similar scenes** in **More of**, see [Similar Scenes](#similar-scenes)) |
| **Search: beach** | A search by text |
| **Rating over 4 stars** | A filter from a list in Stash, in words |
| **Any scene** | **+ Add** with nothing picked to follow |
| **Tag: Outdoor, newest first, 21 of 140** | A list sent **In this order** from the **Multiview** button: the list, its sort, and where this tile's scene is in it |

**, unplayed** ends the label when the tile plays only scenes you haven't played. A search with more in it shows its first two parts, as in **Tag: Outdoor · Search: beach**, then a count of the rest (**+2**). Performer, tag and studio names are fetched together in one request and remembered in your browser.

A list remembers its place in your browser: open the wall again and its tiles go on from there. Sent again from the **Multiview** button, it starts from the page you sent it from, unless tiles on the wall already follow it: then they go on.

If what a tile follows finds nothing, or every match is already on another tile, the tile stays, dark, and says so, with **More of** and **Remove**. **More of** opens a search for performers, tags and studios, as in the Add panel: pick one and the tile follows it instead, with **Undo**. When Stash did not answer, the tile has **Try again** as well.

### Adding Tiles

In the player, **+ Add** in the top bar opens the Add panel. On an empty wall the panel is in the middle of the screen instead.

- **Follow**: one search box for performers, tags and studios. Type a few letters and pick one from the list, which says whether each is a performer, tag or studio and how many scenes it has. You can pick one of each, say a performer and a tag, for that performer's scenes with the tag. The **×** on a chosen one takes it off. Pick nothing and the tiles play any scene.
- **Unplayed only**: only scenes with a play count of 0.
- **Tiles**: how many to add, with **−** and **+**. The panel says how many tiles the wall has (**9 of 16**) and how many more fit.
- **Add 4 tiles** puts that many new moving tiles at the end of the wall. On an empty wall it says **Play 4 tiles**. When the wall is full it says so instead.
- **Replace 3 following tiles** makes every moving tile follow what you picked, each in its own place. Your picks and image clips stay as they are. Point at the button to see which tiles it changes. It is greyed out while no tile follows anything. If there are fewer new scenes than moving tiles, the rest keep what they follow and the note says how many changed.
- **Clear the wall** takes every tile off, with **Undo**.

The panel remembers the count and what you picked. If nothing matches (say every unplayed scene is already on the wall), it stays open and says so.

The new tiles are moving tiles. Each is labelled with what it follows, or **Any scene** (with **unplayed** when Unplayed only is on), and goes on to a fresh scene of the same kind when the current one ends, with no repeats. **Undo** in the note at the bottom takes added tiles off again, or puts replaced ones back as they were.

### Scene Detail Page

On a scene's own page the Multiview panel offers that scene: **Put it on the wall**, or **Take it off** while it is on.

### Image Clips

Clips that Stash keeps as images (animated GIFs, and short videos in image galleries) can go on the wall next to your picks. With **+ on cards** on, clip cards on the images list, in a gallery or on a performer's images tab get the same **+** button, and on a clip's own page the Multiview panel offers that clip. Still images don't get a button: there is nothing to play.

In the player a clip loops on its own, muted, with no seekbar. Its **O** button adds to the image's O counter, and **✕** takes it off the wall. Clips never add plays or watch time. They count toward the 16 tiles like scenes do.

### Opening the Wall

**Open the wall** in the Multiview panel, or in the note after you send tiles, opens the player in a new tab. **Play** on an empty wall opens it too.

The wall is shared across tabs: a change on one shows on the others at once.

![Player](screenshot-player.png)

### Player Controls

| Control | Action |
|---|---|
| Play button (middle of a tile) | Play / pause that scene |
| Middle-click a tile | Mute / unmute that scene |
| Drag a tile onto another | Swap the two (see [Rearranging Tiles](#rearranging-tiles)) |
| Scroll wheel over a tile | Skip by the seek step, 5 seconds by default (enable **Scroll-Wheel Seek** in Settings first) |
| Seekbar (bottom of tile) | Scrub to any position (see [Seeking](#seeking)) |
| Volume button | Open the tile's volume slider |
| Mute All (top bar) | Mute / unmute all scenes simultaneously |
| **⏮** button | Back to the start of the scene. On a moving tile, in the first 3 seconds (so also when pressed twice), back to the scene it showed before, as in a music player |
| **⏭** button | On a moving tile: go on to the next scene. Greyed on your picks, which stay on their scene. **Hold it** or **Shift+click** it on any tile for a scene like this one (see [Similar Scenes](#similar-scenes)) |
| **O** button | Increment the scene's O counter |
| Loop button | Set the loop start, then the loop end, then clear (see [A/B Loops](#ab-loops)) |
| **⋯** button | Tile menu: Keep this scene, Rotate, Flip, More of and Remove tile (see [Tile Menu](#tile-menu)) |
| **O All** (top bar) | Add an O to every scene on the wall (see [Undo](#undo)) |
| **✕** button | Take the tile off the wall |
| Pause All (top bar) | Play / pause all scenes simultaneously |
| **Next all** button (top bar) | Move every moving tile on to its next scene at once (see [Next all](#next-all)) |
| **Auto** button (top bar) | Off, 30s, 1m, 2m or 5m (see [Auto](#auto)). Always shows the setting: `Auto off`, `Auto 1m` |
| **+ Add** (top bar) | Add tiles that follow a performer, tag or studio, or make the moving tiles follow one (see [Adding Tiles](#adding-tiles)) |
| Settings (top bar) | Quality and display preferences |
| **Undo** (note at the bottom) | Undo the last ✕, swap, Add, Replace, Next all or O All (see [Undo](#undo)) |
| `F` key | Full screen |
| `A` / `B` keys | Mark the loop start / end on the tile under the cursor. `Shift+A`: another tile of this scene, its loop starting here |
| `N` key | A scene like this one on the tile under the cursor |
| `L` key | Clear the loop on the tile under the cursor |
| `←` / `→` keys | Step the tile under the cursor back / forward |
| `R` key | Rotate the tile under the cursor |

The tile with active audio is highlighted with an outline in the accent colour.

### On a Phone

On a touch screen each tile shows its label, and a tap brings up the rest of its controls; tap again to use one. They fade after 3 seconds, or tap the picture to put them away. A tile narrower than 200 pixels keeps only **⋯** and the volume button in its row; its **O** and loop are at the top of its menu, and **Remove tile** is at the foot of every tile's menu.

On a phone the top bar keeps **+ Add**, **Auto** and **⋯**. **⋯** holds the rest: Pause all, Mute all, Next all, O all, Full screen (where the browser allows it), Settings and **Clear the wall**, which takes every tile off with **Undo** for a few seconds. Menus open from the bottom of the screen.

To rearrange tiles, press and hold one until it lifts, then drag it onto another.

### The Wall's Layout

The wall fills the window edge to edge, every pixel going to video. There is one view (what was Focus Mode): no grid to switch to.

- The top bar shows while you move the mouse and fades when you leave it still; it stays while the pointer is on it (on a touch screen, tap a tile)
- A tile's seek bar shows while the pointer is on the tile
- Videos tile edge-to-edge in rows, each tile in its video's own shape. Of every way to split the wall into rows (two landscapes can stack beside a portrait), the wall takes the one that crops least while keeping tiles close in size (the biggest about 4 times the smallest's area at most). What crop is left is shared evenly and taken from the edges, so the middle of every picture stays

![The wall](screenshot-focus.png)

### Seeking

Bring the pointer near the bottom of a tile and its seekbar grows into a proper target, the controls row lifts out of the way, and a readout above the bar shows the time you are pointing at against the scene length. Clicking the bar jumps there, exactly as before.

For anything finer, hold the **fine modifier** (**Shift** by default):

- **Shift while dragging the bar** scales your movement down to a fifth, so a seekbar that was worth about six seconds per pixel becomes worth about one. Press or release Shift mid-drag and it picks up from wherever you are rather than jumping.
- **Shift+click** on the bar starts refining from the *current* position instead of jumping to the pointer, so you can inch a loop point in without losing your place.
- **Shift+←/→** and **Shift+scroll** use the fine step instead of the normal one.

Both steps are set in **Settings → Seeking**, along with which modifier keys do what.

The arrow keys step the tile under the cursor and work **while paused**, which is the easy way to line up a loop: pause, walk the playhead onto the frame you want, then press `A` or `B`.

Every step with the keys or the scroll wheel shows the time it lands on above the bar for a moment, wherever the pointer is. Once **A** is marked it also shows how far past A you are, as `(A + 0:31)`, which is how long the loop will be if you press `B` there.

Hold the **all-tiles modifier** (**Alt** by default) with the arrow keys or the scroll wheel to move *every* tile by the same amount at once.

> Every tile playing a **transcoded** stream has to re-request it from Stash to move its playhead, so a grid-wide seek asks your server for up to 16 fresh encodes. Repeated presses are collapsed into one seek per tile and the requests are spread out, but stepping around a transcoded grid is never going to feel instant. **Direct Play** makes all of it immediate wherever your files play natively.
>
> **Ctrl** can be picked as either modifier but is neither default, because Ctrl+scroll is the browser's own zoom gesture.

### A/B Loops

Any tile can replay a chosen range of its scene instead of the whole thing. Give each tile its own range and the grid becomes a wall of hand-picked clips, every one looping independently.

Set a range in either of two ways:

- **Loop button** in the tile controls. First click marks the start (**A**) at the current position, second click marks the end (**B**), third click clears the loop.
- **`A` and `B` keys** with the cursor over a tile. `L` clears it. All three are rebindable in Settings.

Once a range is set:

- The tile's seekbar re-centres on the loop: the looped stretch is drawn in the accent colour with a **draggable mark at each end** so you can nudge the range while it plays, the brighter part of it shows how far through the loop you are, and everything outside the range dims out of the way
- The range is shown as `0:41 - 1:12` next to the tile controls
- The tile restarts from **A** every time it reaches **B**, forever, independent of every other tile
- Only marking **A** loops from there to the end of the scene, so you can set a start and refine the end later

To loop another part of the same scene, press the **+** at the end of the loop's range (`0:41 - 1:12 +`). It adds a tile of the same scene after this one, starting where this loop ends, for a loop of its own: mark its **A** and **B** there. **`Shift+A`** over a tile does the same in one go: a new tile of the scene with its loop starting at the current position. Either is undone with **Undo** in the note at the bottom, and does nothing on a full wall (16).

Loops are saved per tile in your browser and come back when you reopen the player, so a wall you set up once can be reopened as-is. The same scene on two tiles keeps a loop for each, and each loop stays with its tile when you drag the tiles round. A looping tile always reopens at **A** rather than at a saved resume position. **Settings → Saved A/B Loops** shows how many loops are saved and can clear them all at once.

A loop is for staying, so setting one on a moving tile keeps its scene first, as **Keep this scene** does, with the note "Kept this scene for its loop." **Undo** there clears the loop and lets the tile move on again.

> Looping a **transcoded** stream normally reuses what the browser has already buffered, which costs nothing. If the stream can't seek backwards, the tile has to re-request the transcode at **A** on every pass, and that is rate-limited to avoid hammering your server: a very short loop may overshoot its end slightly. **Direct Play** avoids this entirely where your files play natively.

### Rearranging Tiles

Drag a tile onto another one and the two swap places (on a touch screen, press and hold a tile until it lifts first). The tile you drag dims and the one it will swap with gets an outline; let go to swap, or press Esc to cancel. Both keep playing where they were. **Undo** in the note at the bottom swaps them back.

The new order is saved, so it is the order you get the next time you open the player, and the order other devices see. The tiles are laid out again in the new order.

### Tile Menu

The **⋯** button on each tile opens its menu, for the things you do less often. From the top:

- The scene's title, which opens it in Stash, and on a moving tile what it follows.
- On a tile too narrow for its row: its **O** and its loop.
- **Keep this scene** (moving tiles only): the tile stops moving on and stays on the scene it shows, as one of your picks. **Undo** in the note at the bottom lets it move on again.
- **Rotate** and **Flip** (see below).
- **More of** shows the scene's performers (with their photos), studio (with its logo), groups and tags as chips, first of all **Similar scenes** (see [Similar Scenes](#similar-scenes)). Tap one and this tile follows it: it plays on, and when the scene ends it goes on through that name's scenes. On an image clip, one of their scenes takes the clip's place at once. The **+** at the end of a chip adds a new tile after this one that follows it instead, and is greyed when the wall is full (16). Either is saved with the wall, and **Undo** in the note at the bottom puts it back.
- **Remove tile** at the foot.

### Similar Scenes

A tile can follow **scenes like this one** rather than one performer or tag. Similar scenes share the most with the scene: a performer in common counts most, then its tags, a rare tag far more than one most of your library has, and then its studio. Each next scene is drawn from the closest dozen not on the wall, so a tile doesn't play them in the same order every time, and a copy of the scene itself (the same video from another source) is left out.

- **Similar scenes** at the top of **More of**: tap it and the tile follows scenes like the one it shows, labelled **Similar to** and the scene's title; its **+** adds a new tile that does.
- **Hold ⏭**, **Shift+click** it, or press **`N`** over a tile: the tile goes on to one scene like what it's showing now. A moving tile keeps following what it followed, and **⏮** goes back as after any **⏭**. On your picks, which have no next scene of their own, the new scene takes the pick's place, with **Undo**.

### Next all

The **Next all** button in the top bar (⏭ over three dots) moves every moving tile on to its next scene at once, with no repeats. Your picks and image clips stay. It is greyed out when no tile on the wall moves on; press it anyway and it says why. You can bind it to a key in Settings. **Undo** in the note at the bottom puts the old scenes back on the tiles that haven't moved on since.

### Rotate and Flip

For a clip filmed sideways or mirrored, a tile's menu (**⋯**) has **Rotate**, which turns its picture 90° clockwise per click, and **Flip**, which mirrors it left to right. The menu stays open, so you can click Rotate again. `R` rotates the tile under the cursor. Rotate and Flip light up while a tile is turned or flipped; rotate it back round, or flip it again, to undo.

A tile turned on its side counts as the shape you see: a landscape scene turned upright is a portrait tile when the wall is laid out. Turns are saved per scene (and per clip) in your browser, so a sideways video comes back the right way up next time.

### Auto

Moving tiles go on by themselves when their scene ends. With **Auto** they also go on after 30s, 1m, 2m or 5m of play, so one long scene doesn't hold a tile for an hour. Set it with the **Auto** button in the top bar, which always shows the setting (`Auto off`, `Auto 1m`; on a phone, a clock and `off` or `1m`), or in **Settings → Auto**. Each tile's turn is a little shorter or longer than the setting, so the tiles don't all change at once. Only play time counts: a paused tile waits, and so does every tile after **Pause All**. Your picks and image clips stay where they are.

A thin white line along the top of each moving tile fills up as its turn runs out, and the **⏭** button's tooltip says how long is left. A few seconds before the end, the next scene is picked and loaded out of sight, so the tile cuts straight to a picture instead of a spinner.

### Undo

After you take a tile off with **✕**, swap two by dragging, **Add** or **Replace** tiles, press **Next all** or **O All**, a note at the bottom says what happened, with **Undo**, for about 6 seconds. Pointing at the note keeps it there. Only the latest of these can be undone: a new one takes the note's place.

- **✕**: the same scene comes back in its place.
- **Swap**: the two tiles change back.
- **Add**: the added tiles come off again.
- **Replace**: the tiles follow what they followed before, with the scenes they were playing.
- **Next all**: the tiles that haven't moved on since go back to their old scenes.
- **O All**: the note says how many scenes got an O, and Undo takes exactly those Os off again, leaving any others the scenes have. If one was already taken off in Stash, the note says so and takes no other in its place.

The wall is shared with your other tabs and devices, so Undo only changes it while it is still as the action left it. If something else has changed it since, the note says so and leaves it alone.

### Play Counts

Scenes you watch on the wall count like they do in Stash's own player: the first play adds a play, and the time each tile spends playing is added to the scene's watch time. Turn off **Settings → Count Plays** to keep the wall out of play counts and history. It never writes a resume point to Stash either way. O counts are separate and always go through.

### Shortcuts

Every shortcut is **rebindable to a keyboard key _or_ a mouse button**. Open **Settings**, expand the collapsible **Shortcuts** section, click the binding next to an action, then press the key or mouse button you want (middle, right, back, and forward buttons are supported). Backspace clears a binding, Esc cancels.

| Action | Default | Notes |
|---|---|---|
| Mute / Unmute (hovered) | Middle Click | Acts on the scene under the cursor |
| Play / Pause (hovered) | _unbound_ | Acts on the scene under the cursor |
| O counter (hovered) | _unbound_ | Acts on the scene under the cursor |
| Loop: set A (hovered) | `A` | Marks the loop start at the current position. With Shift: another tile of this scene, its loop starting there |
| Loop: set B (hovered) | `B` | Marks the loop end at the current position |
| Loop: clear (hovered) | `L` | Removes that scene's loop |
| Next, a similar scene (hovered) | `N` | A scene like the one under the cursor (see [Similar Scenes](#similar-scenes)) |
| Seek back (hovered) | `←` | Hold the fine modifier for the fine step, the all-tiles modifier to move every tile |
| Seek forward (hovered) | `→` | As above |
| Rotate (hovered) | `R` | Turns the picture 90° clockwise |
| Flip (hovered) | _unbound_ | Mirrors the picture left to right |
| Toggle Full Screen | `F` | |
| Open the Add panel | _unbound_ | |
| Next all | _unbound_ | Moves every moving tile on at once |

The grid-wide **Mute All**, **Pause All**, and **O All** actions live as buttons in the top bar.

## More than 5 tiles

Over plain http, a browser opens at most 6 connections to one server, and each playing tile holds one. So over http the player plays 5 tiles at once and keeps the sixth connection for its own controls, or **Next** and **+ Add** would stop working. The other tiles show their picture and wait, and tapping a waiting tile swaps it in. When a playing tile comes off, the next one starts.

To play up to 16 tiles, open Stash through a reverse proxy that speaks HTTP/2, which carries every stream over one connection. Any of these will do:

- [Caddy](https://caddyserver.com), which speaks HTTP/2 out of the box:
  ```
  stash.example.com {
      reverse_proxy localhost:9999
  }
  ```
- nginx, with `http2 on;` in the server block
- a Cloudflare Tunnel

Turning on HTTPS in Stash itself doesn't help: Stash turns HTTP/2 off on its own HTTPS.

**Firefox** has its own way round: in `about:config`, set `network.http.max-persistent-connections-per-server` to 20. Then, in the player's Settings, set **Videos at Once over HTTP/1.1** to **No limit**.

What to expect over HTTP/2:

- **Firefox** played all 16 tiles. A wall of 4K files needs a strong PC, and 60 fps tiles dropped some frames.
- **Chrome, Edge and other Chromium browsers** start all 16, but several tiles kept pausing and the buttons were slow to answer. Fewer tiles play more smoothly there.

Windows and macOS weren't tested.

## For theme and plugin authors

On Stash's pages, multiView offers `window.multiView`, so a theme can show the wall in its own way without clicking hidden buttons:

| Call | Does |
|---|---|
| `getQueue()` | The wall as stored: scene id strings and filter objects |
| `getPicking()`, `setPicking(on)` | Read or set **+ on cards** (the switch in the Multiview panel, once called picking mode) |
| `toggleScene(id)` | Puts a scene on the wall, or takes it off |
| `removeAt(index)` | Removes the item seen at `index`, matched by value, so a change from another device in between never removes a different one |
| `canAddFilter()`, `addFilterSlot()` | Whether this page is a list of scenes with a search, and adds one moving tile that follows it, shuffled |
| `clear()` | Clears the wall, with a note that offers **Undo** |
| `open()` | Opens the player in a new tab |

The calls that change the wall return a promise of `'written'`, `'skipped'` or `'failed'`. A `multiview:change` event on `window` follows every change to the wall or to **+ on cards**, with `{ queue, picking }` in its `detail`.

## Support

Free, and staying that way. If it has earned a place in your setup and you feel like
chipping in, there is [GitHub Sponsors](https://github.com/sponsors/ordureconnoisseur)
and [Ko-fi](https://ko-fi.com/ordureconnoisseur).

The Apple Developer Program membership that the iOS ports needed is now paid for. A
public TestFlight beta of the iPhone and iPad app is being prepared, and the link will
be here once Apple has approved it.

