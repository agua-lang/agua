# How Agua's pages look

The site is one dive. A diving bell hangs on a cable, the sky is yellow, and the sea below it gets darker with depth.
[`site/style.css`](site/style.css) is the design system. The registry loads it too, and
[`registry/style.css`](registry/style.css) holds only what the registry needs on top.

## The sea

[`site/descent.js`](site/descent.js) draws it with WebGL 2. On the front page each `.stop` is a figure in the sea, and the
window follows the bell from one to the next. A figure is as deep as it says: a meter is a millisecond at 49 m, an input at
500 m and a byte at 5,579 m. The last stop is the bottom of the sea, where people start. So when a measurement changes, its
stop does too. Every other page has its title at a depth of its own, which `data-depth` gives in stops, and the chapters of
the guide go down one after the other.

The picture is as sharp as the device can draw 30 times a second. Pixels come before frames down to 1.5 for each point.

## Colors

| Name | Value | Where |
|---|---|---|
| `--sky` | `#ffce28` | The header, buttons, the changed line, the focus ring, keywords in code |
| `--sun` | `#ff5a1f` | The bell, and one plate that asks for something |
| `--paper`, `--foam` | `#fffaec`, `#fff1cf` | Pages to read; plates, and text in the sea |
| `--ink`, `--soft` | `#041e5c`, `#3d5284` | Text, and text that matters less |
| `--deep`, `--abyss` | `#041e5c`, `#020a2c` | Code and dark plates; output and the footer |
| `--blue`, `--aqua` | `#0054a0`, `#28d6cc` | Links; what went well in a terminal |
| `--line` | `#e6d6a8` | Between rows |
| `--red` | `#b3260a` | Failures, and versions that nobody should use |

## Type

Shrikhand for figures, titles and the word `agua`, never for sentences. Archivo for everything people read. Sometype Mono only for
code, hashes and output. All are in [`site/font.css`](site/font.css), with only the characters of English and Spanish.

## Rules

- **Every page has the same header**, which is the sky: Guide, Playground, Gotas, Changelog. What matters less is in the footer.
- On the front page, what takes more than a few lines lies on a plate with round corners. The sea waits while it passes.
- What people can try shows real output for each state, and everything can be read without JavaScript.
- **Motion shows something**: how deep the page is, a session at the pace it had, an edit that arrives. Parts of a page never fade
  or slide in just because someone scrolls.
- What plays on its own starts once it is seen, waits for the reader and ends. The session can be skipped and played again.
- Whoever asks for less motion gets every page complete and still. Without WebGL or JavaScript the style sheet paints the water and
  the figures are text.
- Words in the sea have a dark glow, since fish swim behind them. Nothing else has a shadow.
- Pages of the registry, the guide and the changelog have their title in the sea and then plain text and rows on paper.
- Say what happened and what to do next, in the words of the program. Numbers on a page were measured.
