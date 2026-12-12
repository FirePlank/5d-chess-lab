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
```

- `sid` is the page's session id (letters and digits) and `id` numbers its searches.
- `position` is a 5DUCI position argument: what follows `position ` in the 5DUCI command.
- `depth` and `nodes` may be null. `movetime` is in milliseconds; pages send a day, so the
  depth ends the search.
- `threads` and `hash` are what the page wants, within the limits from pairing.

## Messages from the provider

```js
{ t: 'status', role: 'provider', name, engine, maxThreads, maxHash, busy }
{ t: 'info', sid, id, lines }
{ t: 'done', sid, id, bestmove }
{ t: 'error', sid, id, message }
```

- Answer `hello` with `status`, and send it again when the limits change.
- `lines` are 5DUCI info lines without the leading `info`, as Kairos writes them. Pages read the
  lines that have a `pv`. Send at most a few `info` messages a second. When lines pile up,
  keep the last complete MultiPV set and anything after it.
- `bestmove` is the 5DUCI best move, or null when the search was stopped before it had one.

The provider runs one search at a time. A `go` from any page stops the running search. That
search ends with its own `done`, and the new search starts after it.
