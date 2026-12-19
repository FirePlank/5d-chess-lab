# Online play: the Supabase backend

`supabase/migrations/` holds the database: seeks (the lobby and private challenges), live games,
their clocks and presence, chat, the permanent `games` records, and the functions every page
calls (anonymous players pass their token; the database stores only its SHA-256). A pg_cron job
runs the timers every 10 s. `supabase/functions/game/` is the edge function that checks new
games and every action with the Kairos rules core (it fetches the published `kairos-server.wasm`)
before the database applies it. The Supabase GitHub integration deploys both on a push to `main`.

The rule variants (4-player, Duck, Fog of war) play online through their own table and the
same edge function, checked with the plain-JS rules core: see
[rule_variants.md, section 4](design/rule_variants.md#4-online-play).

## How an action travels, and the clocks

- **One write per action.** `game_apply_move` works out the action, its clock, the game's end
  and the rating changes first and writes the live row once: realtime sends each page watching
  the game one message per action.
- **Broadcast first.** The mover's page also broadcasts the action on the game's realtime
  channel, signed with a key made for the game (`static/js/movesign.js`: ECDSA P-256, the
  private half never leaves the page, the public half is on the row via `game_key`). The other
  pages check the signature and that the action is legal, and show it at once, before the
  database has it; a reply to it is sent the moment the database confirms it, and if the
  database has another action instead the game is read afresh.
- **Lag compensation (lila's).** The page sends how long the player thought, as it measured it;
  the server's elapsed time (from the action reaching the edge function) beyond that is lag,
  given back from a quota that grows by a gain per action (1 s in long games down to 0.2 s in the
  fastest) up to 7 gains. A page that lies gets at most the gain per action. A flag falls after
  a grace of the side's quota (2 s at most), and an action that comes in time with its lag given
  back is taken.
- **A hidden lobby follows nothing** (no realtime messages, and its connection closes) unless
  your seek waits for an opponent; shown again, it reads the lobby at once. Game pages, for
  players and spectators, stay subscribed.

## Accounts (Supabase Auth)

Signing in links the browser's player token to the account (`account_link`), so every call keeps
working by player id. Two providers need setting up once, in the Supabase dashboard
(Authentication → Sign In / Providers), with this callback URL at both providers:
`https://iazwinlpwqcdamnybzll.supabase.co/auth/v1/callback`.

- **Discord**: discord.com/developers → New Application → OAuth2: add the callback URL as a
  redirect, copy the Client ID and Client Secret into Supabase's Discord provider.
- **Google**: console.cloud.google.com → APIs & Services → Credentials → Create OAuth client ID
  (Web application; consent screen first): the callback URL under "Authorized redirect URIs",
  then the Client ID and Client Secret into Supabase's Google provider.
- **Lichess** needs no setup: Supabase Auth has no Lichess provider, so the page runs the OAuth
  PKCE flow with lichess.org itself (no registered app, the `email:read` scope; back to
  `lichess.html`) and the `lichess` edge function exchanges the code, reads the account and its
  email, gives the token back and signs the page in to the account's Supabase user (the one with
  that Lichess id in its app metadata, else the one with that email, else a new one) through a
  one-time magic-link token. Supabase links Discord and Google by email the same way, so one
  email is one account. The Email provider must stay enabled for that token to work (no email
  is ever sent).
- **URL configuration** (Authentication → URL Configuration): Site URL
  `https://fireplank.github.io/5d-chess-lab/`, and that URL in Redirect URLs (plus
  `http://localhost:8091/` to sign in from a local server).

The community ratings: `python scripts/import_ratings.py ratings.csv > import.sql` (columns
`discord_id, rating` and optionally `name, rd, vol, games`), then run `import.sql` in the SQL
editor. Keep the list and the SQL out of the repository. A player claims their rating at their
first sign-in with that Discord account (or the next visit, if they signed in before the import),
as long as they haven't played a rated game yet.

## Profiles and the community

A profile (`#/player/<id>`, after lichess's) shows the ratings, the rating history over a chosen
period, the bio, when the player joined and was last seen, and their activity (each day's games and
puzzles) or games. Players edit their name (once every 30 days; their games follow) and bio, or
close their account, from Edit profile; from another player's profile they send a challenge, which
that player sees in the header (the crossed swords) and accepts or declines. Community →
Players lists everyone (online first) and Community → Leaderboard ranks the rated players. The
header's account menu holds the profile links, preferences, sound, theme, board colours and
signing out.

## Admins and fair play

Admins review fair-play cases at `#/admin` and can make other accounts admins or ban them from
their profile pages; the owner's account is an admin from its first sign-in. When a guest signs
in, their games and puzzle history from that browser move into the account. Standard-rule games
between people, including casual and private challenges and excluding checkmate practice,
are analysed after they end by `private review service` on GitHub Actions, started by
the database only when such games are waiting. How it works and its one-time setup (a detector
key, a GitHub token and the admins' Discord webhook): [docs/FAIR_PLAY.md](FAIR_PLAY.md).

## How the site is published

`.github/workflows/pages.yml` builds the browser engine, runs the checks, assembles the site
with `scripts/build_pages.sh` and deploys it to GitHub Pages:

- on every push to `main`, with the engine commit `Cargo.lock` pins;
- when the engine changes: the engine repository notifies this one (`repository_dispatch`,
  if it has a `SITE_DISPATCH_TOKEN` secret), and an hourly check catches anything missed. The
  workflow moves the pin to the engine's latest commit (`cargo update -p kairos`), and only if
  the build and checks pass, commits the new `Cargo.lock` ("Engine abc1234") and deploys;
- by hand, from the Actions tab (Run workflow).

The header shows the site's commit; its tooltip, and every game saved in the browser, name the
engine commit.
