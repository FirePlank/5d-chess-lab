# External engines

The analysis board and the Broadcast panel can use an engine that runs on your own computer
instead of the WebAssembly build in the browser. The
[5D Chess Lab Engine](https://github.com/FirePlank/5d-chess-lab-engine) app does this for
Kairos. This page describes the protocol, so that another program can act as an engine
provider too.

It works like lichess's external engine API, except that the site has no engine broker of its
own: the page and the provider meet on a Supabase Realtime channel.

## Pairing

The provider makes a random id of 20 to 64 letters and digits and keeps it. The id is the only
secret: anyone who has it can use the engine. To pair, the provider opens this link in the
user's browser:

```
https://fireplank.github.io/5d-chess-lab/#/analysis?engine=<id>&name=<name>&threads=<n>&hash=<mb>
```

| Parameter | Meaning |
| --- | --- |
| `engine` | The id. |
| `name` | What the site calls the engine (at most 60 characters). |
| `threads` | The most threads a page may ask for. |
| `hash` | The most hash memory, in MB, a page may ask for. |

The page asks the user to confirm and then keeps the engine in that browser's local storage.

## The channel

Both sides join the Realtime channel `xeng-<id>` on the site's Supabase project, with the
site's publishable key (it is in `static/js/net.js`). Messages are broadcasts with the event
name `m`.

The provider tracks its presence on the channel with a payload that includes
`"role": "provider"`. Pages show the engine as connected while that presence is there. Pages
track their own presence under the key `page-<sid>`.

## Messages from a page

```js
{ t: 'hello', sid }
{ t: 'go', sid, id, position, depth, movetime, nodes, multiPv, threads, hash, newGame }
{ t: 'stop', sid, id }
{ t: 'want', sid, id }
```

- `want` is a heartbeat, sent every 5 seconds while the page is open. `id` is the search the page
  wants running, or null for none. The provider stops any other search of that page, so a lost
  `stop` costs seconds instead of the day a search asks for. A page that has sent `want` and then
  sends nothing for 90 seconds has its search stopped too (a hidden tab's timers may run only once
  a minute). Pages also send `stop` when they are closed (`pagehide`).

- `sid` is the page's session id (letters and digits) and `id` numbers its searches.
- `position` is a 5DUCI position argument: what follows `position ` in the 5DUCI command.
- `depth` and `nodes` may be null. `movetime` is in milliseconds; pages send a day, so the
  depth ends the search.
- `threads` and `hash` are what the page wants, within the limits from pairing.
- Games against Kairos add `skillLevel` (1 to 8), `book` (play opening theory) and, on a clock,
  `timeLeft`, `increment`, `delay` and `delayPerTimeline` in milliseconds with `movetime` null.
  The engine then manages its own time, as with 5DUCI's `wtime`/`winc`/`wdelay`/`wtldelay`.
  Pages take 400 ms off `timeLeft` for the relay. Pages send these only to a provider whose
  `status` has `proto` 2 or more.
- Rule variants (Atomic 5D, Duck 5D, Hex 5D on the analysis board) send
  `{ t: 'go', sid, id, variant, movetime, multiPv, threads, hash }`, where `variant` is the
  engine's `vsearch` request (`{variant, state, depth, multiPV, movetime, hashMb, skillLevel?}`:
  the position as the rules core's JSON, see the engine's `src/variant/`). The provider sends
  the engine `vsearch <variant as one line of JSON>` instead of `position` and `go`; `stop`
  works as for a search. Pages send these only to a provider whose `status` has `proto` 3 or
  more and lists the variant in `variants`.

## Messages from the provider

```js
{ t: 'status', role: 'provider', name, engine, app, proto, maxThreads, maxHash, busy, variants }
{ t: 'info', sid, id, lines }
{ t: 'done', sid, id, bestmove }      // a rule variant's: { t: 'done', sid, id, vresult }
{ t: 'error', sid, id, message }
```

- Answer `hello` with `status`, and send it again when the limits change. `proto` is 3 for a
  provider that also searches rule variants (`variants`: their ids, from the engine's 5DUCI
  option `RuleVariants`, e.g. `atomic,duck,hex`), 2 for one that plays games (above), 1 or
  missing for analysis only.
- A rule variant's progress comes as `info` lines `vinfo {...}` (the engine's
  `info string vinfo` lines, the latest only), its answer as `vresult`: the engine's JSON.
- `lines` are 5DUCI info lines without the leading `info`, as Kairos writes them. Pages read the
  lines that have a `pv`. Send at most a few `info` messages a second. When lines pile up,
  keep the last complete MultiPV set and anything after it.
- `bestmove` is the 5DUCI best move, or null when the search was stopped before it had one.

The provider runs one search at a time. A `go` from any page stops the running search. That
search ends with its own `done`, and the new search starts after it.

## Games

The game options' **Desktop engine** switch (shown once a browser is paired, on by default)
makes the desktop app play the browser's games against Kairos. When the app is not running, or
is older than 1.1, the browser's engine plays. If the app goes away during Kairos's turn, the
browser's engine searches the move again. The desktop engine takes over again from the next
search once the app is back.
