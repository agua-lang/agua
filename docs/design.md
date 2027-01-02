# Design

Agua starts from one observation about its two inspirations: some of their hardest problems disappear when their ideas
are combined.

## Two consequences of immutable values

**Memory needs no collector and no ownership rules.** A value can only refer to values that already existed, so values
never form a cycle. Reference counting therefore frees everything. The compiler moves a value at its last use, and the
runtime edits a list, text or struct in place when it has one owner. `for x in xs with out = [] { out.push(x) }` takes
linear time. A field moves out of a struct in the same way, so `State { ..s, xs: s.xs.push(x) }` edits the list in place.

A native program keeps a text of up to 7 bytes in the one word that would hold its address: the lowest bit says so, since
addresses are even. 86% of the texts that the compiler makes are that short. Room for 15 bytes would hold 95% of them, but then every
text would take two words in lists, maps and calls. The order in which a call reads variables is free, because nothing can see
it, so the compiler reads them last. A variable that another argument reads too can then still move.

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
| Contracts | Proved with Lean or a native verifier; checked at run time only on request | Checked when the program runs; the compiler proves bounds and overflow checks away | Checked when it runs, proved by `agua prove`, and searched by `agua test` |
| Test doubles | | Layers for a service | Layers for a service |
| Syntax | S-expressions | Braces | Braces |

## Decisions worth questioning

- **Searching is not proving.** "Held for 500 inputs" means exactly that. Agua searches everything and proves what it can,
  so a contract costs nothing beyond writing it, and says which evidence it has.
- **There is no proof language.** Alien can send a contract to Lean, where people write the harder proofs by hand. In Agua,
  a proof that needs help gets it from another contract, which also runs and is searched.
- **Contracts always run**, also in optimized builds. An expensive `ensures` slows the program down.
- **`needs` is exact.** Declaring a service and not using it is an error.
- **A failure has one type** per function. Combining errors takes an explicit `catch`.
- **Agua writes machine code itself**, one function at a time and without optimizing across them. A function keeps its busiest variables in
  registers. Builds are fast and programs small, and no benchmark takes more than 1.5 times as long as
  through clang. So `agua build` never runs clang. For WebAssembly, `--optimize` runs `wasm-opt` on Agua's own code, which makes it smaller and faster.
- **The native runtime is written in Agua**, in [`runtime/native.agua`](../runtime/native.agua), with a few functions that
  read and write raw memory. It is written for the system calls of Linux, and [`runtime/macos.agua`](../runtime/macos.agua)
  does each of them with the C library of macOS, since Apple supports no other way. Programs share that set of names, so avoid names that start with `rt_` or `host_`.

## How the search works

An input is built from a tape of random choices. To shrink a failure, the search deletes and lowers choices on the tape
and rebuilds the input, so one shrinker handles every type. It prefers small values, repeats values within an input so
lookups succeed, and tries numbers and texts from the code that the tested function can reach, which finds branches such as
`if amount == 4242`. It uses a fixed seed, so results repeat. An edit elsewhere does not change what is tried.

A run counts only if it reaches the `ensures`. Inputs that break `requires` or end in a failure do not count, and a
contract no input could reach is reported as failing.

## How builds are cached

A build is split into units: one function, layer or test each. A unit's key is a digest of everything its code depends
on: its own text, what the names in it declare, the target, the services provided, the embedded files, and the compiler
itself. It leaves out the line a unit is on, so moving a function does not compile it again. A name that is only
mentioned in a comment counts too, which at worst compiles something once too often.

Three shortcuts keep small edits quick, and none of them changes what is built:

- **Nothing changed.** The cache also has the finished program, under a digest of the files. Such a build only copies it.
- **No declaration changed.** Then only the items whose own text changed can differ, and no other key has to be computed.
- **The edited items refer to the same names as before.** Then the program has the same pieces in the same order, and
  the linker does not have to find them again.

Function bodies are only parsed when they are compiled. Linking reads units as they lie in the cache file.

Zig changes the old executable in place after an edit. We do not, since the result would then depend on the edits that
led to it, and the same program must always give the same bytes.

Units found in the cache are neither checked nor compiled. The rest are compiled with `parallel for`, and the linker puts
all of them together, so a cached build writes the same bytes as one from scratch. There is one cache file for each
program and target, and one with the finished program, in `~/.cache/agua` or the folder in `AGUA_CACHE`. `AGUA_CACHE=`
turns the cache off.

## How results are cached

`agua test` and `agua prove` print the same with the cache as without it. They only leave out work that cannot turn out
differently.

- **A test or contract that held** is not searched again while the machine code it can reach stays the same, with the types
  of its inputs and the numbers and texts it tries. A changed comment or a moved function changes none of that. A failure
  is never kept, so its counterexample always comes from a new run.
- **A verdict of `agua prove`** counts as long as the text of the function stays the same, and that of every function, type
  and service it relies on. Unlike for units, the names come from the checked program, so a variable that is called like a
  function does not count.

The marks of units do not work here. They only cover what other items declare, while a result also depends on their bodies.

## How `parallel for` runs

The first process starts the passes in order. When enough work is left to be worth it, it forks copies of itself, which
share all values without copying them and hand their results back through shared memory. A copy that is done takes the
next passes that nobody has, so one slow pass does not hold up the others. The first process repeats, in order, whatever
a copy did not deliver, for example because of a mistake. So splitting changes neither the result nor which mistake is
reported. Programs built through clang run the loop in order.

## How proofs work

`agua prove` runs a function on unknown inputs and follows every branch. To prove a condition, it takes each path on which
the condition is false and shows that the facts on that path contradict each other. Facts about numbers are sums that are
at least zero; [`solve.agua`](../compiler/solve.agua) combines them until one says that a negative number is not negative.
It uses no outside solver.

**Contracts that always run make proofs simpler.** Once a call has returned, its `ensures` was checked, so a proof can
rely on it even if nobody proved it. The same holds for the `where` of any struct. That is also why a function that calls
itself may rely on its own contract. Alien leaves contracts out of ordinary builds, and Agua keeps them. Leaving out the
checks that were proved is a next step, and would make proofs pay for themselves.

What the prover does not understand becomes an unknown value, which can only make a proof fail. The danger is a rule that
is almost right. For example, two maps can be equal and still list their keys in different orders, so the prover may not
swap one for the other. Unlike Alien's verifier, this one does not check its reasoning a second time with a small kernel
yet.

## Why modules work this way

**The full name stands where it is used.** An agent that reads `web::route(path)` knows where the function comes from without
reading the top of the file, and moving code needs no edit to a list of imports.

**A module does not see the program around it.** Otherwise a name added to the program could change what a module does, and
a [gota](roadmap.md#6-gotas) could work in one program and break in the next. For the same reason, a name is looked up in
one order, and a module cannot give a built-in name another meaning.

**Private is the default.** Whatever other modules can use is a promise to them, and `pub` marks the few lines where a change
can break someone else's code.

## Why the standard library is in the compiler

An agent guesses `json::parse` before it looks for a package. When the modules come with the compiler, that guess works in a
program of one file, and there is no version to choose, no lock to update and nobody else's code to trust. They can also use
each other, as `cli` uses `toml`. A program that mentions none of them builds to the same bytes as before.

This has two costs. Each name, such as `json` or `time`, is taken in every program, so the compiler refuses a folder or a
gota with that name instead of choosing between the two. And a fix reaches people only with a new compiler. That is why
`tzdata` is a gota: governments change clocks more often than people update a compiler.

## Why a gota cannot do more than the program allows

Every effect is in a signature, so the compiler compares the signatures of a gota with the line in `gotas.txt`. Nothing has
to be watched while the program runs. This only holds if there is no way around a signature. So a program cannot call the
functions of the runtime, which reach the system without saying so, and a gota cannot `embed` a file from outside its folder,
which would read it while compiling.

What remains is what the program allowed: a gota with `Files` can use every file.

## Why nothing in Agua is `async`

A Worker gets answers from databases and other servers as JavaScript promises. In most languages, a function that waits then
has another type, and so do all its callers. In Agua, `needs worker::Database` already says that a call reaches outside, so a
second mark would repeat it. WebAssembly can suspend a whole program until a promise is settled, so the code calls the
database like any other function. Each request runs in memory of its own, and others go on in the meantime.

These services live in a module and not among the built-in names, so a program can still have a type named `Email`. A program
that does not mention `worker::` does not contain them.

## What is missing

- Functions as values, which `map` and `filter` need
- Removing a key from a map
- Layers that use other services
- A formatter and editor support

The [roadmap](roadmap.md) covers speed, hot reloading, processes, and the web and mobile targets.
