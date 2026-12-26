# Design

Agua starts from one observation about its two inspirations: some of their hardest problems disappear when their ideas
are combined.

## Two consequences of immutable values

**Memory needs no collector and no ownership rules.** A value can only refer to values that already existed, so values
never form a cycle. Reference counting therefore frees everything. The compiler moves a value at its last use, and the
runtime edits a list, text or struct in place when it has one owner. `for x in xs with out = [] { out.push(x) }` takes
linear time. A field moves out of a struct in the same way, so `State { ..s, xs: s.xs.push(x) }` edits the list in place.

**Contracts can be searched without setup.** A function without `needs` cannot touch the outside world. The compiler can
build inputs from the parameter types and call it thousands of times. Any broken promise is a real bug, with an input
that shows it.

## What came from where

| | Alien | Blood | Agua |
|---|---|---|---|
| Values | Immutable | Mutable, with checked borrows | Immutable |
| Memory | Garbage collector, arenas, unique types | Ownership | Reference counts, edited in place when unshared |
| Effects | Capability tags such as `!net` | `needs { Service }` | `needs Service` |
| Errors | `Option`, `Result`, `!try` | `fails { E }`, `?`, `catch` | `fails E`, `?`, `catch` |
| Contracts | Proved with Lean or a native verifier | Checked when the program runs | Checked when it runs, and searched by `agua test` |
| Test doubles | | Layers for a service | Layers for a service |
| Syntax | S-expressions | Braces | Braces |

## Decisions worth questioning

- **Searching is not proving.** "Held for 500 inputs" means exactly that. Alien's proofs cover every input. Agua accepts
  weaker evidence so that contracts cost nothing beyond writing them.
- **Contracts always run**, also in optimized builds. An expensive `ensures` slows the program down.
- **`needs` is exact.** Declaring a service and not using it is an error.
- **A failure has one type** per function. Combining errors takes an explicit `catch`.
- **Agua writes machine code itself**, one function at a time and without optimizing across them. Builds are fast and
  programs small, but they run slower than clang's. `agua build --optimize` still goes through C and clang, as do
  `agua test` and macOS.
- **The native runtime is written in Agua**, in [`runtime/native.agua`](../runtime/native.agua), with a few functions that
  read and write raw memory. Programs share that set of names, so avoid names that start with `rt_` or `host_`.

## How the search works

An input is built from a tape of random choices. To shrink a failure, the search deletes and lowers choices on the tape
and rebuilds the input, so one shrinker handles every type. It prefers small values, repeats values within an input so
lookups succeed, and tries numbers and texts that appear in the program, which reaches branches such as
`if amount == 4242`. It uses a fixed seed, so results repeat.

A run counts only if it reaches the `ensures`. Inputs that break `requires` or end in a failure do not count, and a
contract no input could reach is reported as failing.

## How builds are cached

A build is split into units: one function, layer or test each. A unit's key is a digest of everything its code depends
on: its own text, what the names in it declare, the target, the services provided, the embedded files, and the compiler
itself. It leaves out the line a unit is on, so moving a function does not compile it again. A name that is only
mentioned in a comment counts too, which at worst compiles something once too often.

Units found in the cache are neither checked nor compiled. The rest are compiled with `parallel for`, and the linker puts
all of them together, so a cached build writes the same bytes as one from scratch. There is one cache file for each
program and target, in `~/.cache/agua` or the folder in `AGUA_CACHE`. `AGUA_CACHE=` turns it off.

## How `parallel for` runs

The first process starts the passes in order. When enough work is left to be worth it, it forks copies of itself, which
share all values without copying them and hand their results back through shared memory. The first process repeats, in
order, whatever a copy did not deliver, for example because of a mistake. So splitting changes neither the result nor
which mistake is reported. Programs built through clang run the loop in order.

## What is missing

- Functions as values, which `map` and `filter` need
- Modules: a program can have many files, but they share one set of names
- Floating-point numbers, and removing a key from a map
- Layers that use other services
- A formatter and editor support

The [roadmap](roadmap.md) covers speed, hot reloading, processes, and the web and mobile targets.
