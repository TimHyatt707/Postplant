# cs2-autoclip

Finds highlights in CS2 demos and (next) records them as in-game video clips.

It reuses the parser and replay format of the CS2 2D viewer (`../cs2-2d-viewer`, set `viewerDir`
in `config.json`), and reads the match bot's `state.json` for the linked account, which clips
focus on.

## Plan clips

    pnpm install
    cp config.example.json config.json
    pnpm plan path/to/match.dem [--all-kills] [--lowlights] [--others] [--player <steamid64>] [--out plan.json]

Highlights, per round:

- **multikill**: 3+ kills (`minMultiKill`)
- **clutch**: last alive vs 2+ (`minClutch`) and the round won
- **special**: wallbang, through smoke, noscope, while blind, knife, zeus
- **kill**: every kill (off by default, `allKills`)
- **lowlight**: team kill, suicide/fall, died blind, knifed, tased, bomb (off by default)

Smaller moments inside a multikill or clutch become tags of that clip. Moments further apart than
`stitchGapSec` become separate parts of one clip, to be stitched together when recorded.
Parsed demos are cached in `cache/`.

## Record clips (Windows)

Needs CS2, Steam running, and [HLAE](https://github.com/advancedfx/advancedfx/releases) unpacked
to `%USERPROFILE%\Tools\HLAE` (or set `record.hlaeDir`), with an `ffmpeg.exe` copied to
`HLAE\ffmpeg\bin\`.

    pnpm record path/to/match.dem [same options as plan] [--max N] [--round N]

It starts CS2 through HLAE with `-insecure` (VAC off for that session only) and a remote console
port, plays the demo, follows the player of each clip and records it with HLAE. Each part is
recorded with sound and the parts are joined into one MP4 under `clips/<demo>/`. CS2's video
settings are backed up first and put back after it closes.

`record.resolution`: `"game"` records at your own in-game resolution and aspect ratio (4:3
stretched and so on); `"fixed"` switches to `record.width` x `record.height` for the recording.

CS2 doesn't need focus while it records. If CS2 is already running with HLAE on the console
port, it is reused and left open.

## Clip new matches automatically

    pnpm watch [--once] [--backlog N]

Follows the CS2 2D viewer's match bot and records clips of every new match it downloads. In
`config.json`, set `watch.botUrl` and `watch.botToken` to the same address and token the viewer's
**Match bot → On another computer** uses (`BOT_TOKEN` in the bot's `.env`; or set the
`AUTOCLIP_BOT_TOKEN` environment variable instead). The bot can be in Docker on a server, a script
install, or the one inside the viewer app. Demos are fetched over its API, so the clipper needs no
access to the bot's files. `watch.folders` can list demo folders to watch as well.

- The linked account is the bot's first followed player, unless `linkedSteamId` is set.
  `watch.clipAllFollowed` also clips the friends the bot follows who were in the match.
- Matches from before the first run are skipped; `--backlog N` clips the newest N of them.
- It never starts CS2 while CS2 is already open (you playing): it waits for the next check.
- A match that fails is retried on the next checks, up to 3 times. Progress is kept in
  `watch-state.json`; delete an entry to clip that match again.
- `watch.maxClipsPerMatch` keeps only the best N per player; `watch.deleteDownloadedDemos`
  removes the downloaded copy once its clips are recorded.
