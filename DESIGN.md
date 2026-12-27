# How Agua's pages look

The site and the registry of gotas are a tiled swimming pool, seen from above: a white deck around it, tiles, and water only
where there is a pool. [`site/style.css`](site/style.css) is the design system. The registry loads it too, and
[`registry/style.css`](registry/style.css) holds only what the registry needs on top.

## Colors

| Name | Value | Where |
|---|---|---|
| `--deck` | `#ffffff` | Every page |
| `--ink`, `--soft` | `#0d1f63`, `#475890` | Text, and text that matters less |
| `--cobalt`, `--night` | `#1437b8`, `#0a228a` | Links, buttons, dark tiles, and what the pointer is on |
| `--aqua`, `--shallow`, `--joint` | `#8fdbe2`, `#e3f5f6`, `#c5e6e9` | Light tiles, panels behind code, lines between rows |
| `--yellow` | `#ffc61a` | The one thing to look at, such as the changed line, and the focus ring |
| `--red` | `#c2300f` | Failures, and versions that nobody should use |

## Type

National Park for everything people read, Sometype Mono only for code, hashes and output. Both are in
[`site/font.css`](site/font.css), with only the characters of English and Spanish.

## Rules

- **Tiles and the lane rope are the only ornaments**, and on the front page they mean something: a tile is a function or 1,100 bytes, and
  the rope is a program that keeps running while edits land on it. Only the title of a page may lie on tiles just for looks.
- What people read on tiles lies on a white slab, except for the title.
- Parts of a page differ in how they are built and in the color behind them, which goes from one side of the window to the other.
- What people can try shows real output for each state, and everything can be read without JavaScript.
- **Motion shows something**: a session at the pace it had, an edit that lands on its tile, two programs laid equally fast. Dry
  tiles only light up around a drop or the pointer. Parts of a page never fade or slide in just because someone scrolls.
- What plays on its own starts once it is seen, waits for the reader and ends. The session can be skipped and played again.
- Water is on the front page only. Whoever asks for less motion gets every page complete and still. Without WebGL there are
  dry tiles, and without JavaScript the plain wordmark.
- Pages of the registry and the changelog have their title on tiles and then rows, so that people can scan them.
- Corners have a radius of 6 pixels. There are no shadows, colors that fade into each other, bubbles, cards in a grid, or small labels above headings.
- Say what happened and what to do next, in the words of the program. Numbers on a page were measured.
