import { Info } from 'lucide-react';
import { ACCURACY_FORMULA_NOTE } from '../chess/reviewEngine';

export function AboutPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <section className="rounded-xl border border-border-subtle bg-surface-panel p-6 sm:p-8 space-y-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Info className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-ink-primary">
              About Chess Park
            </h1>
            <p className="text-xs text-ink-secondary">
              Fast, self-hosted chess for friends and communities
            </p>
          </div>
        </div>

        <div className="space-y-4 text-sm leading-relaxed text-ink-secondary">
          <div>
            <h2 className="text-sm font-semibold text-ink-primary">
              Guest Identity &amp; Discord Browser
            </h2>
            <p className="mt-1">
              On your first visit, Chess Park creates a guest identity stored in
              an HttpOnly session cookie (6-month sliding expiry). You can claim
              a permanent username with an optional password at any time — no
              email required. If you open a link inside Discord&apos;s mobile
              in-app browser, cookies are isolated to that browser, so claiming
              a username lets you sign in from anywhere.
            </p>
          </div>

          <div>
            <h2 className="text-sm font-semibold text-ink-primary">
              Client-Side Stockfish WASM
            </h2>
            <p className="mt-1">
              All 8 bot levels and post-game Move Review run locally in your
              browser using single-threaded Stockfish WebAssembly in a Web
              Worker. The server never runs Stockfish.
            </p>
          </div>

          <div>
            <h2 className="text-sm font-semibold text-ink-primary">
              Ratings &amp; Accuracy
            </h2>
            <p className="mt-1">
              Multiplayer bullet, blitz, and rapid ratings use standard Elo
              (K=32 provisional under 30 games, K=20 standard). Aborted games
              (&lt;2 plies) and bot games are unrated.
            </p>
            <p className="mt-1 text-xs text-ink-muted">
              {ACCURACY_FORMULA_NOTE}
            </p>
          </div>

          <div className="border-t border-border-subtle pt-4">
            <h2 className="text-sm font-semibold text-ink-primary">
              Open-Source Licenses
            </h2>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-ink-muted">
              <li>
                <strong>Stockfish WASM</strong> (v19.0.2, nmrugg/stockfish.js) —
                GPL-3.0
              </li>
              <li>
                <strong>Chessground</strong> — GPL-3.0
              </li>
              <li>
                <strong>Lichess chess-openings</strong> (3,865 ECO lines) —
                CC0-1.0
              </li>
              <li>
                <strong>chess.js</strong> — BSD-2-Clause
              </li>
              <li>
                <strong>React, Vite, Tailwind CSS, Lucide</strong> — MIT
              </li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
