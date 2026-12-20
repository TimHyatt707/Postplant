# cs2-autoclip

Watches your CS2 demo folders, finds the highlights in each new demo and records them as in-game
video clips (CS2 + HLAE), from the player's own view, with sound. Windows only (recording needs
CS2 and HLAE). Demos are read with [demoparser2](https://github.com/LaihoE/demoparser) (MIT).

## Setup

- CS2 and Steam.
- [HLAE](https://github.com/advancedfx/advancedfx/releases) unpacked to `%USERPROFILE%\Tools\HLAE`
  (or set `record.hlaeDir`), with an `ffmpeg.exe` copied to `HLAE\ffmpeg\bin\`.
- Node 22+ and pnpm, then `pnpm install` and `copy config.example.json config.json`.

Clips focus on the account last logged in to Steam on this PC; set `linkedSteamId` to pick another.

## The app

    pnpm start

(or double-click `start.cmd`) runs the clipper on this PC and opens it in your browser at
<http://127.0.0.1:8740>. Closing the browser tab doesn't stop it; close its console window to stop.

- **Clips**: everything recorded, by match, with a player; filter by kind or to only your clips,
  show a clip in its folder or delete it.
- **Demos**: the demos in your folders with their map and status. **Highlights…** lists every
  highlight in a demo to pick from and record; **Auto-clip** records the best ones as the watcher
  would. **Open another demo…** works for a demo anywhere.
- **Settings**: everything in `config.json`, with a folder picker.
- **Watch** (top right): clip new demos as they show up. The bar shows what it is doing and
  **Stop** ends the run after the current clip.

The page only answers this PC (127.0.0.1).

## Match bot

Optional (Settings → Match bot): give the address and BOT_TOKEN of the match bot the CS2 2D viewer
sets up (on another computer, or the viewer's built-in one at http://127.0.0.1:8731). While Watch
is on, matches the bot downloads that were played after Watch was turned on are fetched into
`bot-demos` (next to the settings) and clipped like any other demo. **Test** checks the address
and token before saving. Fetched demos are deleted once clipped unless you untick that; the bot
keeps its own copy either way.

## Encoding

Settings → Recording picks the codec (H.264 plays everywhere; H.265 gives smaller files at the same
quality), the encoder (CPU x264/x265, or an AMD, NVIDIA or Intel GPU's; only the ones that work on
this PC are offered) and the quality (one scale for every encoder). Under Advanced, your own ffmpeg
video options can replace all three (no double quotes: write `{QUOTE}`; the output file is added),
and extra CS2 launch options are added when the clipper starts CS2. Slow ffmpeg settings are fine:
the clipper waits for the encoder to finish each take.

## Desktop app

The Windows app (Tauri) wraps the same page in its own window with a tray icon. It ships its own
Node, so it runs without Node or pnpm installed. Closing the window keeps it in the tray, watching
folders; **Quit** in the tray menu stops it.

    cd desktop
    pnpm install
    pnpm build

needs Rust and Node 22.18+ (the service runs on Node's type stripping, and `node.exe` is copied
from the Node doing the build). The installer lands in
`desktop/src-tauri/target/release/bundle/nsis/`.

The installed app keeps its settings, watch state and parse cache in `%APPDATA%\com.cs2tools.autoclip`
(the service's log is `service.log` there) and its clips in `Videos\CS2 Autoclip` unless you pick
another folder. Run from source, all of that stays in the project folder as before. If the clipper
is already running from source when the app starts, the app shows that one instead of starting its own.

## Watch folders

Every `watch.pollMinutes` it looks for new `.dem` files in each folder of `watch.folders` and its
`replays` subfolder (as the CS2 2D viewer does). Without folders it watches CS2's own folder, where
demos downloaded in the game end up. `pnpm watch [--backlog N]` does the same without the app.

- Demos already there when watching starts are skipped (use Auto-clip or Highlights… for those).
- It never starts CS2 while CS2 is open (you playing): it waits until it closes.
- A demo changed in the last minute is left until it has finished downloading or copying.
- A demo that fails is retried on the next checks, up to 3 times. Progress is kept in
  `watch-state.json`.
- `watch.maxClipsPerMatch` keeps only the best N clips of each demo.

## One demo by hand

    pnpm plan path\to\match.dem [--all-kills] [--lowlights] [--others] [--player <steamid64>] [--max N] [--round N] [--out plan.json]
    pnpm record path\to\match.dem [same options]

`plan` lists the clips; `record` records them.

## Highlights

Per round, for the linked account (all players with `clipOthers` / `--others`):

- **multikill**: `minMultiKill`+ kills (default 3)
- **clutch**: last alive against `minClutch`+ enemies (default 2), round won
- **special**: wallbang, through smoke, noscope, while blind, knife, zeus
- **kill**: every kill (off by default, `include.allKills`)
- **lowlight**: team kill, suicide/fall, bomb, died blind, knifed, tased (off by default, `include.lowlights`)

Smaller moments inside a multikill or clutch become tags of that clip. Moments further apart than
`stitchGapSec` are recorded as separate parts and joined into one clip.

## Recording

CS2 is started through HLAE with `-insecure` (VAC off for that session only) and a remote console
port; the recorder plays the demo, follows each clip's player, records each part and joins them
into one MP4 under `clips\<demo>\`, listed in that folder's `clips.json`.

**On screen in clips** (Settings) picks what of CS2's screen shows: HUD (scoreboard bar, health,
money, weapon list), radar, kill feed (optionally with kills that stay up for the whole clip, and
only the clipped player's kills, via HLAE's `mirv_deathmsg`), crosshair, weapon, teammate names, target name, x-ray
outlines, FPS/ping (with the TrueView notice and build info) and the demo playback bar, with
presets *As in game*, *Kill feed only* and *Clean*. These are console settings, changed only
through the console and set back the same way before CS2 quits: CS2 saves its settings on quit
and Steam Cloud syncs some of them (the crosshair), so editing the files afterwards would be undone
by the cloud. If a recording is cut off, the values still to set back are kept in
`cs2-settings-to-restore.json` and set back at the start of the next recording.
CS2's video settings are put back after it quits.

- `record.resolution`: `"game"` records at your own in-game resolution and aspect ratio (4:3
  stretched and so on); `"fixed"` switches to `record.width` x `record.height` for the recording.
- `record.crf`: quality (lower = better, bigger files); `record.fps`: frame rate.
- If CS2 is already running with HLAE on the console port (`record.netconPort`), it is reused and
  left open. `pnpm con "<command>"` sends a console command to it, for debugging.
