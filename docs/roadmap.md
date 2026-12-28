# Roadmap

These goals shape what comes next: proofs, the fastest compiler and linker, hot reloading as good as Clojure's, the smallest
binaries, safe processes, builds that are cached and spread over machines, and programs that run on the web and on
phones.

## Where we are

On Linux, Agua writes x86-64 and ARM64 executables itself, without a C compiler, an assembler or a linker. Measured on a
16-core x86-64 machine, against the same programs built through clang 18 with `--optimize`:

| Build | Nothing cached | One function edited | All cached | Through clang |
|---|---|---|---|---|
| `hello` | 3.5 ms | | 0.5 ms | 78 ms |
| The compiler, 8,600 lines | 47 ms | 13 ms | 1.2 ms | 5.8 s |

| Executable | x86-64 | ARM64 | x86-64 through clang |
|---|---|---|---|
| `hello` | 4,665 bytes | 5,620 bytes | 10,096 bytes |
| The compiler | 742,534 bytes | 816,048 bytes | 957,744 bytes |

Small programs against Zig 0.17.1 and Blood 0.0.24 on Linux x86-64. Each language uses its standard library and its
setting for the smallest executable (`ReleaseSmall`, stripped and without threads, and `--opt z`). Memory is the peak.

| Program | Agua | Zig | Blood |
|---|---|---|---|
| Print a line: size | 4.5 KB | 160 KB | 80 KB |
| A list of a million numbers: size | 6.2 KB | 161 KB | 101 KB |
| The same: memory, time | 7.9 MB, 5 ms | 7.9 MB, 3 ms | 9.6 MB, 3 ms |
| Count 500,000 words, 50,000 of them different: size | 11 KB | 163 KB | 109 KB |
| The same: memory, time | 4.1 MB, 103 ms | 3.2 MB, 24 ms | 5.0 MB, 26 ms |

So the executables are the smallest here, but memory is not always. A Zig program that skips the standard library and
calls Linux itself is smaller still: 1.7 KB to print a line. Blood's executables also need the system's C library, and the
others need nothing.

`tests/bench.agua` compares the code that Agua writes with clang's. On the x86-64 machine it takes 0.3 times as long for
counting texts in a map, between 0.5 and 0.7 times for counting numbers, reading a text and trees, between 0.9 and 1.1 times for calls,
loops over a list and the compiler on one core, and 1.2 times for editing a list. On ARM64 with Linux it takes between 0.5 and 1.1 times as long for all of them but calls, which take 1.5 times as long. We have not compared build
times with other languages, so "fastest" is a goal and not a claim.

Next for the native backend:

- **Faster edits.** A build after an edit still reads all files, finds the declarations in them and writes the cache. That is
  about 8 of the 13 ms for the compiler, and a compiler that stays in memory would not need most of it.
- **Smaller and faster on macOS.** Printing a line takes 33 KB there, since code, constants and the signature each need pages
  of 16 KB. The compiler builds itself in about 160 ms on an M5 Pro, three times what 16 cores need on Linux.
- **Windows.** Every push runs programs for `--target windows-x64` on Windows Server 2025, where the compiler also builds for all
  targets. `agua dev` has only taken edits under Wine. The rest of the test suite expects the shell and the processes of
  Unix, so it does not run there yet. `parallel for` runs in order, since Windows cannot copy a running process, and ARM64 is
  missing.

It is done when the whole test suite passes on it, with [`agua dev`](#2-hot-reloading) included.

Also next:

- **Faster code**, with the goal of 10 times the speed of 0.11.1 where a program allows it: small functions of the runtime written in
  place, and no memory for an `Option` from other functions than `lookup` when it is taken apart at once. Counting numbers in a map
  went from 175 ms to 31 ms, and C written by hand for only that takes 6.5 ms. Counting short texts went from 522 ms to 67 ms, against
  50 ms by hand. Once no benchmark takes more than
  1.5 times as long as with clang, `--optimize` goes.
- **Smaller texts and maps**: a text of 8 bytes or more takes 33 bytes besides its characters.

## Proofs

`agua prove` handles branches, numbers, structs, enums and simple loops. In `examples/bank.agua` it proves 7 of 9
functions and tests in 15 ms, and in the compiler 8 of 47 in 0.9 s. Next, in this order:

- **What a loop keeps true:** a condition on the value a loop carries, checked like every other contract. This is what
  `find` in the bank example is missing, and most of the compiler.
- **Conditions about every item of a list**, such as "sorted" or "contains no duplicates".
- **Faster programs:** leave out a check at run time when it was proved.
- **One report:** `agua test` proves first and searches only what is left.
- **A second opinion:** the solver writes down its steps, and a much smaller program checks them.
- **Proofs that functions end**, from a number that gets smaller with each call.
- **The code of layers**, with a condition that their state always meets.

**Done when** every contract in the compiler is proved or has a stated reason why not.

## 1. WebAssembly

The code generator talks to a processor through the `Machine` service, which has one layer for x86-64 and one for ARM64.
The one for WebAssembly notes jumps and puts blocks and loops around them at the end. One backend serves the browser,
servers and hot reloading during development.

`--target wasm` works: the compiler runs as WebAssembly in Node, reproduces itself, and builds the same bytes for Linux, macOS
and Windows as the native one. `--worker` makes a [server](language.md#servers) for Cloudflare. Still missing:

- **`agua test` and `agua dev`** for programs in WebAssembly. Both have to leave a function from deep inside a call.
- **Smaller files:** `hello` takes 6.5 KB, 1.4 times its size on Linux.

**Done when** the test suite passes on WebAssembly.

## 2. Hot reloading

`agua dev` keeps a program running and loads every edit into it, also when a type or a signature changes, and
`agua eval` runs expressions inside it. [Hot reloading](reloading.md) says how it works and what is missing. Next:

- **Windows.** `agua dev` and `agua eval` come with its native backend, not after it.
  [The plan](reloading.md#macos-and-windows) says what it needs.
- **Speed:** an edit takes 12 ms in a small program, and 35 ms in one the size of the compiler.

**Done when** the same reloading checks pass on Linux, macOS and Windows, and saving a change to one
function shows its effect in under 10 ms, in a program the size of the compiler.

## 3. Processes, from Erlang

A process is a layer with a mailbox: it owns its state and handles one message at a time. That gives reloading a safe
moment, between two messages. [Processes](processes.md) describes the model, why it is safe, and how `agua test` searches
for races.

## 4. Caching and parallel builds, after Bazel

On one machine this works. Each function, layer and test is checked and compiled on its own, on all cores, and kept in a
local cache. An edit compiles again only what it touched, and callers only when a signature changed. The
[design notes](design.md#how-builds-are-cached) say what a cached unit depends on. Still to build:

- **Cached checks:** `agua test` and `agua prove` [reuse results](design.md#how-results-are-cached), but `agua check` does not
  use the cache yet, and neither does the checking that `agua prove` starts with. That is most of the time a proof still
  takes when nothing changed.
- **Remote cache:** machines share units by key, so a branch another machine built only needs linking. Keys need a
  cryptographic hash first, because today's digest does not resist someone who looks for collisions.
- **Remote execution:** a function compiles faster than a network round trip, so only batches of units and searches by
  `agua test` are worth sending.

**Done when** two machines share a cache and produce the same bytes.

## 5. The web and phones

- **Web:** the `.wasm` file plus a small JavaScript file that provides services such as `Console`. A page is a function
  from state to a view, so reloading applies to it unchanged.
- **Agua's own site** is the first real project for this target, written in Agua.
- **Phones, while developing:** the same WebAssembly inside a web view, reloaded over the network.
- **Phones, when shipping:** native ARM64 code. Apple does not let ordinary apps generate machine code while they run, so
  iOS needs code compiled ahead of time. `--target ios-arm64`, `ios-sim-arm64` and `android-arm64` write it, for programs
  without a screen. Still missing: windows, and the folder or package that a store takes.

The module [`ui`](language.md#views) is the first step to windows on macOS, iOS, Linux, Android and Windows. A view is a value,
and layout, touches and a drawing without a GPU work on every system. On macOS, a program can show itself in a
[window](language.md#windows), which Metal draws. Next:

1. In that window, the text of the system, a keyboard, scrolling and what a screen reader needs. The last one, and drawing while a
   window changes its size, need calls from the system into Agua.
2. iOS, where the system calls the program for each touch.
3. Linux and Android with Vulkan, then Windows with Direct3D.

## 6. Gotas

A package of Agua is a *gota*, Spanish for drop. One central registry, so that there is one place to look and one way to
publish. Its server is Agua compiled to
WebAssembly on Cloudflare Workers, with package files in R2 and the index in D1. It therefore needs the WebAssembly
backend first, and is the first real server written in Agua.

- **The server only stores and serves.** A published version never changes and is named by the hash of its contents.
  Choosing versions happens in the compiler, so a build works offline once its packages are there.
- **A lockfile** records the hash of every package, so two machines build the same program.
- **Packages have no hidden effects.** A package reaches the outside world only through `needs`, and the program lists the
  services each package may use, as Blood does. An update that starts to need `Files` does not build until someone allows
  it.
- **Nothing runs on install.** A package is source code and never a script.
- **Compatibility is checked.** Signatures say what a caller relies on, so the registry can refuse a minor version that
  removes a function, adds a failure or asks for more in `requires`.

[Gotas](language.md#gotas) work today from a folder on the same machine and from a registry, with the services each may use
and the lockfile. The [registry](registry.md) runs on Cloudflare's local runtime and has what it needs to
[open](registry.md#opening-it). After that come:

- **Gotas that use other gotas.**
- **Someone else who keeps the log,** so that nobody can rewrite it unseen, not even us.

**Done when** the compiler builds a program that uses a package from the registry online, and the registry runs on Agua.

### Gotas of promises

Some gotas should have no implementation: they say what functions promise, and the agent of whoever uses them writes the
code. A proof is about one piece of code, so what such a gota shares is not proofs but what has to be proved.

- **The gota** has types, tests and functions without a body: a signature with its `requires` and `ensures`. That is text like
  any other gota, so the package format and the registry's storage stay as they are. `agua check` and `agua offer` have to
  learn to take it.
- **The program** says which of its modules keeps the promises, as in `sort agua-lang/sort 1.0.0 by sorting`, and calls
  `sort::sorted(..)`. The compiler takes signature and contracts from the gota and only the body from the module, so an
  implementation cannot weaken what it has to keep.
- **`agua prove` and `agua test`** treat the promises and tests of such a gota as the program's own. What cannot be proved is
  searched and also checked while the program runs, and the report says which is which.
- **The lockfile** holds the hash of the promises, so nobody can weaken them unseen.

Two things come first. The prover has to manage more than it does now, or most promises are only searched. And a gap in a
promise lets wrong code through, so before a release the registry should show code that keeps every promise and is still
useless, such as a `sorted` that returns an empty list.

## 7. Looking into a running program, and repairing it

An Erlang system can be asked what it is doing while it does it, and new code can be loaded into it without a stop. An agent
needs this more than a person does: it cannot watch a screen, so it knows only what it can ask for. The aim is an interface
to every running Agua program through which an agent finds a problem, tries a repair and keeps it.

| | In Erlang | In Agua |
|---|---|---|
| What is running | `processes`, `process_info`, `observer` | Processes, layers in place, mailboxes, memory and the calls each one is in |
| The state of one part | `sys:get_state` | The state of a layer as a typed value. `agua eval` reads it today where the service has an operation for it |
| What happens in a function | `dbg` | Arguments, results, failures and time of the next calls, up to a given number |
| Why it crashed | Crash reports | The trap, its calls, the message and the state before it, as an input that `agua test` can repeat |
| Run code inside | A remote shell | `agua eval`, which works in programs started by `agua dev` |
| Replace a function | `code:load_file` | What `agua dev` does for each edit, for any program that was built to allow it |

What we want to do differently from Erlang:

- **A repair is checked first.** The compiler checks it against the source and the types of the program that is running, as
  `agua dev` does. The program therefore has to say exactly which source it was built from.
- **A repair can be tried before it counts.** The input that crashed runs through the new function first, and the old
  function stays ready so that one command brings it back.
- **A repair is never forgotten.** The program lists what differs from the source it was built from, because the next start
  would lose a repair that nobody wrote into the source.
- **Looking and changing are two permissions.** In Erlang, whoever has the cookie can do everything. Here nothing listens
  unless the program was built for it, and reading state is a permission too, since state can hold secrets.
- **Looking cannot bring the program down.** Every question has a limit on how much it returns and how long it takes.
- **Answers are data**, with the same fields each time, and a tool for people can be built on them.

It is one interface, used by `agua` on the command line, by editors and by programs written in Agua, where it is a service
like any other and shows up in `needs`.

Replacing functions needs calls that go through entries, which make a program larger and slower. So it is a choice when
building, and a program built without it stays the same to the byte. Native apps on iPhones may not load
machine code, and Cloudflare Workers may not load new WebAssembly, so there an agent can look but not replace.

First come programs started by `agua dev`, which already have entries and `agua eval`: list what is running, read any state,
and follow calls. [Processes](#3-processes-from-erlang) add mailboxes and a safe moment for each swap. Released programs
come last. Still open: what entries cost in size and speed, and how an agent proves who it is over a network.

**Done when** an agent that gets only the address of a running program finds a planted bug, repairs it without a restart,
and leaves the same repair in the source.

## 8. A standard library that agents can find their way in

The library will ship as source inside the compiler, after Zig, and a program will contain only what it uses. An agent does
not read a library first. It guesses a name, and today a wrong guess tells it nothing: `xs.length()` answers only that there
is no function `length`. So discovery starts where the mistake is.

- **The error answers.** It names the functions that fit: those with a similar name or a common name elsewhere, such as
  `length`, `size` and `count` for `len`, and those that take these types and return what is expected here.
- **`agua docs WORDS`** searches names, comments and signatures. `agua docs "List<T> -> Int"` searches by type, as Hoogle does
  for Haskell. The answer is short: the signature with its contracts, one sentence and an example that runs as a test.
- **It covers everything a program can call,** which is the library, its own modules and the gotas in `gotas.txt`, in exactly
  the versions it builds with. It works offline and reads the source, so it cannot be out of date.
- **One way to do it.** Two functions that do the same thing cost an agent a decision each time.

A contract is the best documentation here: `ensures result.len() == xs.len()` is shorter than a sentence, and it is checked.

**Done when** an agent that has never seen Agua writes a program with the library using only errors and `agua docs`.
