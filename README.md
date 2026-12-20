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
