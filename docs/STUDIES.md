# Studies

Shared analysis boards, modelled on lichess's studies: a study has chapters, a chapter has a start
position and a tree of actions with comments, glyphs, drawings and variations. Everything is saved
as it is made and shown live to everyone who has the study open.

## Who can do what

| | owner | contributor | member (reader) | anyone else |
|---|---|---|---|---|
| public | everything | write, add and edit chapters | read, chat | read; it is listed |
| unlisted (new studies) | same | same | same | read, with the link |
| invite only (`private`) | same | same | same | nothing |

Admins can open every study and list the closed ones (`?kind=closed`), to look only: `study_look` is
asked by `study_load` alone, so in an invite-only study they can't edit, like, clone, export or chat.

Only the owner invites, changes roles, removes people, edits the settings and deletes the study.
Settings say who may use the engine, the book, cloning, export and the chat. Limits: 64 chapters,
30 members, and a size limit on a chapter's tree. All of this is checked in the database functions
(`study_*`), never only in the page: the tables are in `private` and have no direct access.

## How a chapter is kept

One flat JSON tree per chapter (format at the top of `study-tree.js`). An action's id is a hash of
its parent's id and its moves, so two people who play the same action at once get the same node.

An edit is a list of small operations (`study_op`): add, comment, glyphs, marks, order, force,
delete. The server applies them to the row, raises `rev` and broadcasts them. A page that sees a
gap in `rev`, or reconnects, reloads the chapter. Edits made while offline wait in the page and are
sent when the server answers again; an operation on a node that is gone does nothing.

## SYNC and REC

SYNC: the page follows the shared position, and a contributor's steps move it. A reader who steps
away leaves SYNC, sees how many steps they are behind, and presses it to return. REC off: what a
contributor tries stays in their page; turning it on again reloads the saved chapter.

## Chapter modes

- Normal.
- Hide next moves: a reader sees the main line only as far as they have stepped.
- Interactive lesson: the reader finds the main line's actions; variations are the known wrong
  answers and their comments say why; each position can have a hint and an answer to anything else.
  Once finished, or its solution looked at, the chapter's moves and 5dpgn are open to that reader for
  good (Analyse): `private.study_lessons`, a guest's by browser, moved to the account they sign in to.

## Files

- `study.js` a study on the analysis board; `study-lesson.js` lessons; `study-forms.js` dialogs and
  import; `studies.js` the list; `study-tree.js` the tree, without page code.
- `tests/studies-sql.mjs` the database functions, `tests/studies.mjs` the tree and 5dpgn.
- `data/studies/openings.txt` the opening studies as text; `scripts/studies.mjs` checks every line and
  turns them into chapters for `study_create`.
