# Streaming a 5D tournament with OBS

5D Chess Lab has a broadcast overlay like the ones on chess.com's event streams: player cards
with flags, photos, ratings and match score, clocks, an eval bar, the top three Kairos moves, the
latest actions, camera frames for the casters, a ticker, and full-screen scenes (Starting soon,
Matchup, Break, Ending). You drive it from a control panel.

| Page | What it is |
| --- | --- |
| `broadcast.html` | **Control panel**: you click here during the stream |
| `overlay.html?room=…` | **Overlay**: what viewers see. Goes into OBS. Never click in it |
| `#/analysis` + **Cast** button | Optional source: the board you enter moves on yourself |

Live: <https://fireplank.github.io/5d-chess-lab/broadcast.html>

![Game scene](streaming/game.png)

More views: [result banner](streaming/game-result.png) · [Starting soon](streaming/starting.png) ·
[Matchup](streaming/matchup.png) · [Break](streaming/break.png) · [Ending](streaming/ending.png).
Add `&scene=<name>` to an overlay URL to pin it to one scene (`starting`, `matchup`, `game`,
`break`, `ending`), for example to give each scene its own OBS source.

## One-time setup (about 5 minutes)

1. Install **OBS Studio** (free, obsproject.com). On first run, choose *Optimize for streaming*,
   set the canvas to **1920×1080** and connect your Twitch/YouTube account in
   *Settings → Stream*.
2. Open `broadcast.html` in Chrome. The panel creates a **room** for you (top bar). Click
   **Copy overlay URL**.
3. In OBS: *Sources → + → Browser*. Name it "Overlay". Paste the URL, then set
   **Width 1920, Height 1080**, and leave *Shutdown source when not visible* unticked.
   Drag it to fill the canvas.
4. Webcams (optional): add *Video Capture Device* sources and drag them **below** "Overlay"
   in the Sources list. In the panel, under Casters, tick **Transparent camera frames**: the two
   frames on the right become see-through windows. Position each camera inside its frame.
   (Remote co-caster? Bring them in with VDO.Ninja as a Browser source, the same way.)
5. Audio: OBS picks up your microphone (*Mic/Aux*) and desktop sound by default.

That is all: one OBS scene with one browser source. The *scenes* (Starting soon, Game, …) switch
inside the overlay, so you never have to touch OBS while live.

Optional: put the panel inside OBS with *Docks → Custom Browser Docks* (name "5D control",
URL `…/broadcast.html?room=<your room code>`, so it joins the same room). A dock is a separate
browser: open the Analysis board in your normal browser from the panel's link (see below).

## The board: where the moves come from

Pick one under **Board source**:

- **Online game**: the game is played on 5D Chess Lab. Paste the game link (`…#/game/abc123`)
  and click **Follow**. Moves, clocks, names and ratings come in by themselves. Kairos analyses every
  position (three lines) in the panel's browser tab, so keep that tab open. With *Show the result
  when the game ends*, the result banner comes up by itself.
- **Analysis board**: the game is played anywhere else (the Steam game, over the board…). Click
  **Open the Analysis board** in the panel: it opens already casting to your room (the **Cast**
  button on the engine panel, the screen-with-waves icon, is red; click it to stop or start
  again). Turn the engine on (E) and set *Lines* to 3 in engine settings. Enter each move as it is
  played. Anything you show there goes on stream, variations included; to get back to the game,
  return to the main line. Clocks: run them from the panel's **Clocks** card (▶ White / ▶ Black
  after each move). On another computer, open the same link there (right-click → copy link).
  The Cast button only appears in browsers that have a room, so normal users never see it.

## During the stream

- **Scenes**: keys **1–5** in the panel (Starting soon, Matchup, Game, Break, Ending). The live
  one is red. Countdowns for Starting soon and Break are under *Texts*.
- **E** hides and shows the engine: commentators often hide it to think out loud first.
- **Camera**: *Present* (default) keeps the boards of the present large. *Follow* moves to each
  action. *Show all* fits the whole multiverse. The buttons move it once. *Black at the bottom*
  flips everything.
- **Result**: choose 1–0 / ½–½ / 0–1, type the reason, then **Show result**. Use **Add to match
  score** to update the PTS on the player cards.
- The **preview** at the top of the panel is the real overlay, so what you see there is what
  goes out.

## Fair play

The broadcast tools give nobody an engine they did not already have: the Analysis board shows
Kairos to anyone. They are held to the same fair-play rules as the Analysis board:

- While a browser plays an online game against a person, the engine refuses to run in its other
  tabs. That covers the Analysis board and the control panel's Follow mode.
- Analysis and Follow report the board position hash, browser fingerprint and whether engine
  output was available. A match with a live human game by account or browser is private
  [review evidence](FAIR_PLAY.md). A shared setup or a similar fingerprint could also match.
  Keep caster accounts and browsers separate from player accounts.
- Follow mode suppresses engine output on eligible live human games by default, including studio
  variations. Keep that setting for live broadcasts. Only enable the delayed-broadcast option
  after setting up the actual delay in OBS. The checkbox does not add a delay.
- No site can stop a *different* person or device from feeding a player moves. The stream itself
  is the obvious leak: a player could watch the eval and top moves live. For online games with
  something at stake, set a **stream delay** in OBS (*Settings → Advanced → Stream Delay*,
  2–5 minutes, as online events do), or hide the engine (E) while the game is live.

## Good to know

- Anyone with the room code can control your overlay, so keep it private. Use ⋯ → empty for a
  new room (then update the URL in OBS).
- A co-producer on another computer can open `broadcast.html?room=<your code>`. Both panels drive
  the same overlay.
- Player photos and the event logo are image URLs. Flags are two-letter country codes
  (`fi`, `us`, `in`…).
- The overlay needs the internet only for flags and photos, and for panels on other machines. In
  the same browser, panel and overlay also talk directly.
