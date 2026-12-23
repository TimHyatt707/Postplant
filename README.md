# Postplant

Review CS2 demos on a top-down map and turn the moments you find into in-game video clips. Postplant
combines the clip recorder from [CS2 Democlip](https://github.com/noman1000/CS2-Democlip) with the
[CS2 2D Replay Viewer](https://github.com/TimHyatt707/cs2-2d-viewer) in a single Windows app and local
browser interface. Demos are read from your PC and the 2D viewer parses them in a Web Worker.

There's a **Windows app** (`desktop/`) with its own window and tray icon that watches your folders
in the background, and the same page runs from source in your browser. Clips are made for the
linked account (the one last logged in to Steam on this PC), and optionally for other players.

## Run it

Needs Node 22.18+ and pnpm 10.26+. Recording also needs CS2 and Steam. Postplant can install
[HLAE and ffmpeg](#hlae) for recording.

```sh
git submodule update --init                           # the match bot (match-bot/)
npm ci --omit=dev --prefix match-bot                  # its packages, to run it in Postplant
pnpm install
pnpm start        # http://127.0.0.1:8741 (or double-click start.cmd)
pnpm typecheck
pnpm test
```

The page only answers this PC. Closing the browser tab doesn't stop it; close its console window.

- **Clips**: everything recorded, by match and player; filter by kind or to your own clips, show
  a clip in its folder or delete it.
- **2D Replay**: open it from a demo in **Demos** to review player movement, utility, kills,
  economy, and duels. Select a player on the map and click **Clip this moment** to draft a POV
  clip at the current tick. Adjust its timing in **Highlights**, then click **Record selected**
  to record. Open **2D Replay** from **Highlights** to start at the selected clip or round and
  return to the same editing session.
- **Demos**: the demos in your folders with map and status. **Highlights…** opens a demo's
  highlights for one player (you first; pick anyone else or **All players**) with a timeline:
  rounds along the top, and the chosen round with every kill and death on it. Click a kill or
  death to clip it, drag a clip to move it or its edges to trim it (or type the times), then
  **Record selected**. **Recording settings** there changes resolution, encoding, size, music,
  hiding CS2 or what's on screen for that job only: changed settings are highlighted, the rest
  faded, and **Reset to saved settings** goes back. **Auto-clip** records the best ones as the
  watcher would.
  **Open another demo…** works for a demo anywhere.
- **Settings**: highlights, recording, what shows on screen, clips folder, match bot. Changes save
  on their own; **Reset to defaults** (click twice) puts everything back except the match bot link.
- **Watch** (top right): clip new demos as they show up. **Stop** ends the run after the current
  clip.

Plan or record one demo from the command line:

```sh
pnpm plan path\to\match.dem [--all-kills] [--lowlights] [--others] [--player <steamid64>] [--max N] [--round N] [--out plan.json]
pnpm record path\to\match.dem [same options]
pnpm watch [--backlog N]      # watch the folders without the page
pnpm con "<command>"          # send a console command to a running CS2 (debugging)
```

## Windows app

- [**Download for Windows (x64)**](https://github.com/TimHyatt707/Postplant/releases/latest/download/Postplant-Setup.exe)
  installs for your user, with a Start menu entry and an uninstaller.
- [**Portable ZIP**](https://github.com/TimHyatt707/Postplant/releases/latest/download/Postplant-Portable.zip)
  can be extracted anywhere. Run `Postplant.exe` from the extracted folder.
  Settings, watch state, cache, HLAE and ffmpeg stay in that folder (`data\`, `tools\`);
  `portable.txt` is what makes it portable.

Both need WebView2, which Windows 10 and 11 already have. The app is a
[Tauri 2](https://v2.tauri.app) shell around the same page and ships its own Node, so nothing else
needs installing besides CS2. Closing the window keeps it in the tray, watching; **Quit** in the
tray menu stops it. To make the close button quit instead, untick **Settings → App → Closing the
window keeps Postplant running in the tray**.

Build it yourself (needs Rust, the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
and Node 22.18+; `node.exe` is copied from the Node doing the build):

```sh
git submodule update --init
pnpm install
pnpm --filter postplant-desktop build
```

The build writes the installer and portable ZIP under `desktop/src-tauri/target/release/bundle`.

The installed app keeps its settings, watch state and parse cache in
`%APPDATA%\com.cs2tools.postplant` (with the service's `service.log`), HLAE and ffmpeg in
`%LOCALAPPDATA%\com.cs2tools.postplant\tools`, and its clips in
`Videos\Postplant` unless you pick another folder. When run from source, data is stored in the
project folder. The desktop app runs its own local service on port 8742 so its update controls
are available while a source preview is running on port 8741. On first start the installed app
copies settings, watch state, and parse cache from Democlip or CS2 Autoclip if present.

Postplant checks GitHub Releases automatically when it starts and then daily. **Update now**
downloads and verifies the new build, installs it, and restarts Postplant. The portable updater
replaces the EXE and `service` folder and keeps `data` and `tools`. Run from source, update with
`git pull`.

GitHub Actions builds pull requests for review. Successful builds of `main`, including PR merges,
publish a new version to [GitHub Releases](https://github.com/TimHyatt707/Postplant/releases).
The download links above always point to the latest published Windows build.

## HLAE

[HLAE](https://github.com/advancedfx/advancedfx) records CS2 frame by frame and ffmpeg encodes
what it records. On first start Postplant downloads the latest HLAE release and an ffmpeg build
([BtbN's](https://github.com/BtbN/FFmpeg-Builds), GPL, so it has x264/x265; a 200 MB download of
which only `ffmpeg.exe` is kept), checks each against the SHA-256 that GitHub publishes for it, and
puts ffmpeg in `HLAE\ffmpeg\bin`, where HLAE looks for it.

It then checks for a new HLAE once a day (CS2 updates often need one) and installs it between jobs,
never while CS2 is open. The new copy is unpacked next to the old one and swapped in when complete;
the ffmpeg already set up is kept. **Settings → HLAE** shows the version, has **Check for updates**
and an install/update button, and **Keep HLAE installed and up to date** (on by default) turns the
automatic part off.

An HLAE you already have in `%USERPROFILE%\Tools\HLAE`, or in a folder set in Settings, is used
instead (and kept up to date the same way). An `ffmpeg.ini` in its `ffmpeg` folder works too.

## Match bot: clip your matchmaking demos automatically

The optional [match bot](https://github.com/noman1000/cs2-match-bot) downloads your Premier and
competitive demos as soon as Valve has them, using a Steam bot account. In **Settings → Match bot**:

- **Built in**: follow the three steps there (a Steam Web API key, the bot's Steam account, the
  players to follow); each has a button for its Steam page. The API key's account needs at least $5
  spent on Steam and the Steam Guard Mobile Authenticator turned on; your main account's key is fine. Postplant runs the bot while it's open
  (also in the tray), on 127.0.0.1 only; its login and match list are in `bot-home` next to the
  settings.
- **Separate**: one running all the time in Docker on a server or PC (see the bot's
  [install guide](https://github.com/noman1000/cs2-match-bot/blob/main/INSTALL-DOCKER.md)). Enter
  its address and `BOT_TOKEN` and click **Test**; logging in and players are managed the same way.
  **Fetch** (newest 5, 10, 25 or all) downloads older matches it has. The connection is encrypted with
  a key made from the token; a bot from before that works too, but Postplant won't send it a Steam
  login over the network until it's updated.

The API key and `BOT_TOKEN` are encrypted in `config.json` by Windows for your account, and so is the
built-in bot's Steam login. On another PC or Windows account (the portable app on a USB stick, say)
the keys have to be entered and the bot logged in again.

Demos land in `bot-demos` next to the settings. While Watch is on, matches played after it was
turned on are clipped like any other demo; older ones show up under **Demos** to clip by hand. Tick
**Delete demos once they're clipped** to save space, or **Delete demos after X days** (off by default)
to drop the bot's demos that long after they were downloaded, clipped or not. Neither touches your
other demo folders or your clips. A match whose demo is already on disk isn't downloaded again.

The bot's code is the `match-bot` submodule, pinned to one commit of its repository; the build
bundles it with its runtime packages.

## Open in CS2

**Open in CS2** on a demo, in its highlights or in the 2D replay plays it in the game: from the start
following the linked account, or from the moment you're at and the player you've selected. CS2 starts
through Steam without HLAE, in its `-insecure` mode, which can't join VAC-secured matches, and it
closes as soon as you leave the demo; Postplant then comes back to the front, unless you'd already
switched to another window. Close CS2 first if it's already open. Recordings wait until
the demo is closed.

## Highlights

Per round, for the linked account (every player with **Clip other players** / `--others`):

| Kind | What counts |
| --- | --- |
| Multi-kill over a round | `minMultiKill`+ kills in a round, however far apart (default 3) |
| Quick multi-kill | `minQuickKill`+ kills (default 3), each within `quickKillSec` seconds (default 6) of the last (off by default) |
| Clutch | last alive against `minClutch`+ enemies (default 2), round won |
| Special | wallbang, through smoke, noscope, while blind, knife, zeus; a player's special kills in a round share one clip |
| Kill | every kill (off by default) |
| Lowlight | team kill, suicide or fall, bomb, died blind, knifed, tased (off by default) |

To join other clips of the same player in a round, tick them in the highlights and click **Combine**
under the timeline; **Separate again** undoes it.

For fast kills only, turn on **Quick multi-kills** and turn off **Multi-kills over a round**. With both
on, a round that has enough kills overall is one clip; quick ones are found in the other rounds.

Smaller moments inside a multi-kill or clutch become tags of that clip. Moments further apart than
the stitch gap are recorded as separate parts and joined into one clip.

## Recording

- **Resolution**: your own in-game resolution, or a fixed size for recording. Frame rate 30, 60 or 120.
- **Stretch**: off by default, so 4:3 clips stay 4:3. HLAE saves the frame as CS2 draws it, before the
  graphics card stretches it, so ffmpeg stretches the clip instead: to your main monitor's size, or to
  16:9, 16:10 or 21:9. Works with any resolution. Custom ffmpeg options with a filter of their own
  (`-vf`) aren't stretched.
- **Codec and encoder**: H.264 plays everywhere; H.265 gives smaller files at the same quality;
  AV1 (experimental) smaller still, but fewer players and editors open it, and GPUs need to be recent.
  CPU (x264/x265/SVT-AV1) or an AMD, NVIDIA or Intel GPU's encoder; only the ones that work on this PC are
  offered. **Size control**: constant quality (CRF, one quality scale for all encoders; size
  follows the action), a target bitrate (predictable size per minute) or a **file size limit**: each
  clip gets the video bitrate that fits its length into the size (5–500 MB) with the chosen audio
  bitrate, and a clip that still comes out over it is re-encoded to fit. Audio bitrate 96–320 kbps.
- **Hide CS2 while recording**: CS2 starts in a borderless window that's kept off-screen and can't
  take focus, and it's muted in the Windows volume mixer (HLAE records the game's own mix, so clips
  keep their sound). The window and the mixer are put back before CS2 quits.
- **Music kit audio**: on by default (round start and end music, MVP anthems, as in the match);
  off mutes it (`snd_musicvolume 0` while recording, set back afterwards). **Round-winning kills:
  keep the music and let it play out** makes a clip with the kill that wins the round run on to the
  next round's start, music on, so the MVP anthem is heard, even with music kit audio off.
- **File size estimate**: per minute and for a typical clip. Exact for a target bitrate; for CRF
  it's scaled from your own clips recorded with the same encoder (each clip's size and settings are
  kept in `clips.json`), or a rough guess from typical CS2 footage until there are some. HLAE
  records at a constant frame rate, so stitched clips are covered the same way.
- **On screen in clips**: HUD, radar, kill feed, crosshair, grenade (lineup) crosshair, weapon, teammate names, target name,
  x-ray outlines, FPS/ping and the demo playback bar, each on or off, with presets *As in game*,
  *Kill feed only* and *Clean*. The kill feed can keep kills up for the whole clip and show only
  the clipped player's kills, outlined as theirs.
- **Viewmodel**: where the gun sits in clips. Each player's own as the demo has it, CS2's *Desktop* or
  *Classic* preset, or your own field of view, offsets and gun hand (HLAE's `mirv_viewmodel`).
- **TrueView**: off by default. CS2's TrueView replays the player's own inputs to get closer to what they
  saw, but it can play weapon switches twice. Your own CS2 setting is put back afterwards.
- **Clips folder**: anywhere, with a subfolder per match or all clips in one folder with the date
  and map in their names. Each folder's `clips.json` lists its clips.
- **Recording a clip again**: with the same settings it replaces the old clip; with different ones it's
  saved next to it, as "… (2).mp4". **Replace a clip when I record it again** overwrites the old one
  instead: for every recording in Settings, or just for one where you pick the highlights.
- **Play clips as soon as I open them**: on by default; off, a clip waits for you to press play.
- **Advanced**: your own ffmpeg video options instead of codec, encoder and quality (no double
  quotes: write `{QUOTE}`; the output file is added), and extra CS2 launch options.

## Finding demos and clips

**Demos** and **Clips** both have a search box (map, date, name; for clips also player and tags) and
filters for map and when the match was played. Demos can also be filtered by status and source, clips
by player and kind. The green clip count on a demo opens that demo's clips. From Clips, **2D Replay** opens a match's
replay, or a clip's round just before its moment with the player selected, while the demo is still there.

## Watch folders

Every few minutes it looks for new `.dem` files in each watched folder and its `replays`
subfolder, as the viewer does. Without folders it watches CS2's own folder (found through Steam's registry entry and library
list, in whichever library CS2 is installed), where demos downloaded
in the game end up.

- Demos already there when watching starts are skipped (use Auto-clip or Highlights… for those).
- It never starts CS2 while you're playing: it waits until CS2 closes.
- A demo changed in the last minute is left until it has finished downloading or copying.
- A demo that fails is retried up to 3 times. Progress is kept in `watch-state.json`.
- **Max clips per match** keeps only the best N clips of each demo.

## Layout

| Path | What it is |
| --- | --- |
| `src/parse.ts` | Reads a demo with [demoparser2](https://github.com/LaihoE/demoparser): rounds, kills, players, positions. Results are cached in `cache/`. |
| `src/highlights.ts`, `src/plan.ts` | Finds the highlights per round and turns them into clips: start and end ticks, parts to stitch, names and tags. |
| `src/record.ts` | Starts or reuses CS2 through HLAE, plays the demo over the remote console, records each part and joins them with ffmpeg. |
| `src/stretch.ts` | The size clips are stretched to, and the monitor's size. |
| `src/encode.ts` | ffmpeg options for each codec and encoder, and which encoders work on this PC. |
| `src/hlae.ts` | Installs and updates HLAE and ffmpeg from their GitHub releases, checking each download's SHA-256. |
| `src/hide.ts` | Hiding CS2 while it records: off-screen window, no focus, muted in the Windows mixer. |
| `src/update.ts` | Updates Postplant from its GitHub releases (installer or portable ZIP). |
| `src/netcon.ts`, `src/console.ts` | CS2's remote console (`-netconport`). |
| `src/engine.ts` | The watcher and job queue: folders, watch state, clip library. |
| `src/bot.ts` | Talking to the match bot: status, management, fetching demos. |
| `src/app-window.ts` | Brings the app's window up, and opens links in the default browser. |
| `src/open-cs2.ts` | "Open in CS2": plays a demo in the game and closes it afterwards. |
| `src/bot-connection.ts` | The encrypted connection to the bot. |
| `src/bot-host.ts` | Running the match bot inside Postplant. |
| `src/server.ts`, `ui/` | The local service on 127.0.0.1:8741 and the main interface. |
| `replay/` | The React and PixiJS replay interface, parser worker, radar assets, and replay format. Vite builds it into `ui/replay/` for the local service and Windows bundle. |
| `src/config.ts` | Settings (`config.json`), defaults and where data lives. |
| `desktop/` | The Windows app: Tauri config, icons, splash page and the Rust side that runs the bundled service. `scripts/prepare-service.mjs` stages Node and the service for it; `scripts/make-portable.mjs` packs the portable zip. |

## How it works

1. demoparser2 reads the demo's game events (rounds, kills, deaths, bomb) and player state, and
   the highlight finder scores each round for the linked account (or every player).
2. Each highlight becomes a clip: a few seconds before the first moment to a few after the last,
   split into parts where moments are further apart than the stitch gap.
3. CS2 starts through HLAE with `-insecure` (VAC off for that session only) and a remote console
   port. The recorder plays the demo, jumps to each part, follows the player and has HLAE record
   it frame by frame, so clips are smooth whatever the PC's speed.
4. ffmpeg adds the sound and joins the parts into one MP4.

Each native parse starts a fresh process inside a Windows Less Privileged AppContainer. The
launcher passes a read-only handle to the selected demo, and Windows grants the worker read access
to its runtime and the system resources required to start Node. The worker has no network
capabilities and cannot launch other processes. A sandbox failure stops native parsing. The 2D
viewer parses with its WebAssembly worker in the browser. Run `node scripts/test-parser-sandbox.mjs`
from a regular Windows terminal to check the isolation with synthetic files.

What shows on screen is set with console settings, changed only through the console and set back
the same way before CS2 quits. CS2 saves its settings on quit and Steam Cloud syncs some of them
(the crosshair), so editing the files afterwards would be undone by the cloud. If a recording is
cut off, the values still to set back are kept in `cs2-settings-to-restore.json` and set back at
the start of the next recording. CS2's video settings are put back after it quits.

## Updating after a CS2 patch

- **Demo won't parse**: update `@laihoe/demoparser2` (`pnpm update @laihoe/demoparser2`).
- **2D replay won't parse after a game update**: update the pinned parser revision in
  `replay/crates/parser-wasm/build.sh` and rebuild the WASM parser.
- **Radar is outdated**: run `node replay/scripts/update-maps.mjs`.
- **Recording fails or HLAE won't start CS2**: a new HLAE usually follows within a few days, and
  Postplant installs it on its own (or **Settings → HLAE → Check for updates**).

## Credits

Clipping and the desktop shell come from [Noman’s CS2 Democlip](https://github.com/noman1000/CS2-Democlip).
The 2D replay implementation comes from [TimHyatt707/cs2-2d-viewer](https://github.com/TimHyatt707/cs2-2d-viewer).
Radar images and game icons are © Valve Corporation, sourced through
[cs2-map-icons](https://github.com/MurkyYT/cs2-map-icons) and
[counter-strike-icons](https://github.com/Juknum/counter-strike-icons).

Parsing by [demoparser2](https://github.com/LaihoE/demoparser) (MIT). Recording by
[HLAE](https://github.com/advancedfx/advancedfx) and [FFmpeg](https://ffmpeg.org) (builds by
[BtbN](https://github.com/BtbN/FFmpeg-Builds)), downloaded from their own releases, not bundled.
Not affiliated with Valve. This is a free, non-commercial tool.

## License

[MIT](LICENSE).
