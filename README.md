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

## Watch folders (the main way)

    pnpm watch [--once] [--backlog N]

Every `watch.pollMinutes` it looks for new `.dem` files in each folder of `watch.folders` and its
`replays` subfolder (as the CS2 2D viewer does). Without folders it watches CS2's own folder, where
demos downloaded in the game end up.

- Demos already there on the first run are skipped; `--backlog N` clips the newest N of them.
- It never starts CS2 while CS2 is open (you playing): it waits for the next check.
- A demo changed in the last minute is left until it has finished downloading or copying.
- A demo that fails is retried on the next checks, up to 3 times. Progress is kept in
  `watch-state.json`; delete an entry to clip that demo again.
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
into one MP4 under `clips\<demo>\`. The demo bar and spectator x-ray are hidden while recording.
CS2's video settings and your x-ray setting are put back afterwards.

- `record.resolution`: `"game"` records at your own in-game resolution and aspect ratio (4:3
  stretched and so on); `"fixed"` switches to `record.width` x `record.height` for the recording.
- `record.crf`: quality (lower = better, bigger files); `record.fps`: frame rate.
- If CS2 is already running with HLAE on the console port (`record.netconPort`), it is reused and
  left open. `pnpm con "<command>"` sends a console command to it, for debugging.
