# Roadmap

These goals shape what comes next: the fastest compiler and linker, hot reloading as good as Clojure's, the smallest
binaries, safe processes, builds that are cached and spread over machines, and programs that run on the web and on
phones.

## Where we are

On Linux, Agua writes x86-64 and ARM64 executables itself, without a C compiler, an assembler or a linker. Measured on a
16-core x86-64 machine, against the same programs built through clang 18 with `--optimize`:

| Build | Native | Through clang |
|---|---|---|
| `hello` | 12 ms | 80 ms |
| The compiler | 0.23 s | 4.3 s |

| Executable | x86-64 | ARM64 | x86-64 through clang |
|---|---|---|---|
| `hello` | 4,456 bytes | 5,168 bytes | 10,096 bytes |
| The compiler | 453,784 bytes | 492,460 bytes | 560,312 bytes |

Programs built natively run slower than clang's: the compiler takes 1.3 times as long, and loops over lists or programs
that mostly allocate take about 3 times as long. ARM64 has only run under emulation so far. We have not compared build
times with other languages, so "fastest" is a goal and not a claim.

Next for the native backend:

- **Faster small builds.** Most of the 12 ms for `hello` goes to checking the runtime again. Its pieces should be cached.
- **macOS**, which needs another file format and a signature. It goes through clang for now.
- **`agua test`**, whose search is still C, and then removing the C runtime and clang.
- **Faster code**: values in registers instead of memory, and fewer changes to owner counts.

## 1. WebAssembly

The code generator talks to a processor through the `Machine` service, which has one layer for x86-64 and one for ARM64.
WebAssembly has no registers or jumps to labels, so it needs a layer that keeps the structure of `if` and loops. One
backend then serves the browser, servers and hot reloading during development.

**Done when** the test suite passes on WebAssembly.

## 2. Hot reloading

`agua dev` keeps the program running and replaces the functions that changed. In a test, replacing a function in a
running WebAssembly program took 0.02 ms (median of 200) and kept the program's state.

Agua can be stricter than Clojure here, because types, effects and contracts say what a change affects:

- **An edit that does not check is never loaded.** The old code keeps running, and the error shows up beside it.
- **State moves by field name.** When a struct changes, fields that kept their name and type carry over. A new field
  needs a default or a migration function.
- **Contracts guard the swap.** Each `where` is checked on the migrated state first. If one breaks, nothing changes.
- **Only affected tests run**, since a pure function's result depends on nothing but its code and inputs.

**Done when** saving a change to one function shows its effect in under 10 ms, in a program the size of the compiler.

## 3. Processes, from Erlang

A process is a layer with a mailbox: it owns its state and handles one message at a time. That gives reloading a safe
moment, between two messages. [Processes](processes.md) describes the model, why it is safe, and how `agua test` searches
for races.

## 4. Caching and parallel builds, after Bazel

The compiler already turns each function, type and constant into a relocatable piece on its own, and the linker places
the pieces. Caching and parallel compiling are not built yet. A piece should depend only on its own typed source, the
signatures and types it mentions, the target and the compiler version. The hash of those inputs is its key.

- **Local cache:** an edit recompiles the functions it touched, and callers only when a signature changed.
- **Parallel:** independent pieces compile on all cores with `parallel for`.
- **Remote cache:** machines share pieces by key, so a branch another machine built only needs linking.
- **Remote execution:** a function compiles faster than a network round trip, so only batches of pieces and searches by
  `agua test` are worth sending. A contract's result can be cached too, since the search is deterministic.

**Done when** a build after a one-function edit compiles only what depends on that edit, and two machines produce the
same bytes.

## 5. The web and phones

- **Web:** the `.wasm` file plus a small JavaScript file that provides services such as `Console`. A page is a function
  from state to a view, so reloading applies to it unchanged.
- **Agua's own site** is the first real project for this target, written in Agua.
- **Phones, while developing:** the same WebAssembly inside a web view, reloaded over the network.
- **Phones, when shipping:** native ARM64 code. Apple does not
  let ordinary apps generate machine code while they run, so iOS needs code compiled ahead of time.
