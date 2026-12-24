# Third-Party Licenses & Assets

Chess Park uses the following third-party open-source assets in `web/public/`:

## 1. Stockfish 19 (WASM Engine)
- **Files:** `web/public/engine/stockfish-19-lite-single.js`, `web/public/engine/stockfish-19-lite-single.wasm`
- **Package / Version:** `stockfish` `19.0.2` (single-threaded lite WASM build)
- **Source:** https://registry.npmjs.org/stockfish/-/stockfish-19.0.2.tgz (`https://github.com/nmrugg/stockfish.js`)
- **License:** GPL-3.0

## 2. Lichess Chess Openings Dataset
- **File:** `web/public/openings/eco.json` (compiled from `a.tsv`–`e.tsv`)
- **Source:** https://github.com/lichess-org/chess-openings
- **License:** CC0-1.0 (Public Domain Dedication)

## 3. Lichess Piece Sets (`merida`, `alpha`, and `maestro` as `neo`)
- **Files:** `web/public/pieces/merida/*.svg`, `web/public/pieces/alpha/*.svg`, `web/public/pieces/neo/*.svg` (`maestro`)
- **Source:** https://github.com/lichess-org/lila/tree/master/public/piece
- **License:** GNU AGPL-3.0 (Lichess `lila` repository; `merida` originally by Armando Hernandez Marroquin, `alpha` originally by Eric Bentzen, `maestro` by Lichess contributors)

## 4. Lichess Standard Sound Effects
- **Files:** `web/public/sounds/standard/Move.mp3`, `web/public/sounds/standard/Capture.mp3`, `web/public/sounds/standard/LowTime.mp3`, `web/public/sounds/standard/GenericNotify.mp3`
- **Source:** https://github.com/lichess-org/lila/tree/master/public/sound/standard
- **License:** GNU AGPL-3.0 (Lichess `lila` repository)

## 5. Game Review Architecture Note
- `web/src/chess/reviewEngine.ts` is an independent clean-room TypeScript implementation inspired by open analysis concepts. No ChessKit GPL code or assets were copied.
