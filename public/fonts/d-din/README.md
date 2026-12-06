# D-DIN

Anvil's title and label face: D-DIN and D-DIN Condensed, regular and bold, as web fonts (WOFF2).

- Copyright 2017 Datto Inc. A digital interpretation of DIN 1451.
- Licence: SIL Open Font License 1.1, in `COPYING.txt` next to the fonts. "D-DIN", "D-DIN Condensed" and "D-DIN Expanded" are Reserved Font Names, so a modified copy must be renamed.
- Source: Datto's release at https://github.com/amcchord/datto-d-din (Datto's own page, datto.com/fonts/d-din, is gone). Downloaded 2026-12-06 and left unmodified.

| File | Bytes | SHA-256 |
| --- | --- | --- |
| D-DIN.woff2 | 20744 | 41b210fad6e9eaa120e032bb945a2e4cf30dece4de3657ec0dc42732ba472740 |
| D-DIN-Bold.woff2 | 22052 | 9007288706aafe9616f96be4e856fe91722056c40ea579bbfcd95993a6e82e34 |
| D-DINCondensed.woff2 | 20708 | 662bb4d950dbe9772c180362867645a5100ee98599495354d006d84063dd1f96 |
| D-DINCondensed-Bold.woff2 | 21176 | ba78aaedb4ff282c63c1aa5e35a5fcfff69b1a349bba6dc7c040631069b4bc29 |
| COPYING.txt | 4624 | 59e505e11e6da3ac3020eb6b4163f4d0382524183db660bf52a08234c764b2e5 |

The stylesheet (`src/styles.css`) declares them with `@font-face`. D-DIN leads `--din-display` (page titles and the rig line on Home) and D-DIN Condensed leads `--din-label` (column and group labels). D-DIN's figures are proportional only, so `--din` (measurements) keeps the system DIN cuts with tabular figures first and uses D-DIN where those are missing. This folder is served as is, so the licence ships inside the app with the fonts.
