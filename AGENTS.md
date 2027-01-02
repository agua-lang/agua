# Agua

Agua is a pure, compiled language, written in itself. Its main users are coding agents, and the people who read what
agents write.

## How to decide

**Choose what works best for agents.** Ideas from Alien, Blood, Clojure and Erlang are inspiration, not requirements,
and so are the ideas in an issue or a chat. Take the problem an idea solves, then find the best solution to it. When
that differs from what was suggested, say so and why.

An agent works by editing, checking and reading the result. A design is good for agents when:

- **A signature tells the truth.** Effects, failures and promises are in it, so a caller never has to read the body.
- **Mistakes surface early and precisely.** Prefer an error at compile time to one in a test, and one in a test to one
  in production. A report names the place, the reason and the smallest input that shows it.
- **Results repeat.** The same program and input give the same output, including test searches and schedules.
- **There is one way to do it.** A second spelling costs every reader and gives an agent one more thing to get wrong.
- **Feedback is fast.** Every millisecond between an edit and its result is paid thousands of times.

When two principles conflict, correctness wins over speed, and speed of feedback wins over speed of the program.

## Principles

1. **Values never change.** So they form no cycles, need no collector, and can be sent anywhere without locks.
2. **Effects are declared.** Code reaches the outside world only through a service named in `needs`.
3. **Failures are typed, bugs trap.** `fails` is for what a caller can handle. A broken contract stops the work at once.
4. **Contracts are proved where possible, and searched everywhere.** `agua prove` shows that a contract holds for every
   input. `agua test` looks for counterexamples without anyone writing a test; never call that proof. The prover may give
   up, but it must never claim something false.
5. **Concurrency is isolated processes**, after Erlang: each owns its state and handles one message at a time. No shared
   memory, no locks, no unbounded queues, no process without an owner. See [`docs/processes.md`](docs/processes.md).
6. **Code reloads while it runs**, as well as in Clojure, but an edit that does not check is never loaded. The goal is
   that an agent can also look into any running program and repair it there, as in Erlang. See
   [`docs/roadmap.md`](docs/roadmap.md#7-looking-into-a-running-program-and-repairing-it).
7. **The compiler and linker aim to be the fastest.** Agua writes final executables itself. Measure before and after a
   change to the compiler, and do not claim a comparison nobody ran.
8. **Compiling is a graph of pure steps.** Each function, type and constant compiles on its own from declared inputs into
   a relocatable piece. So pieces can be cached by the hash of their inputs, locally or remotely, and compiled in
   parallel. Never let a piece depend on something it does not declare, such as the order of files, a global counter, the
   clock or an absolute path. A piece that shifts to another line should not have to be compiled again.
9. **Binaries are as small as possible.** A program contains only what it uses.
10. **Agua is built with Agua.** Do not add another implementation language. The C runtime and clang are temporary.
11. **One program, every target:** native ARM64 and x86-64 first, then WebAssembly, the web and phones. Behavior is the
    same on each.

A new feature should reuse an existing idea before adding one. Processes, for example, are layers that run on their own.

## Working here

- `compiler/` is the compiler, in the order the files run: `source`, `lexer`, `parser`, `check` (which produces the
  typed tree in `tree`) and `lastuse`. `gotas` reads packages and locks them. `prove` and `solve` prove contracts on the typed tree. `units` splits a program
  into units, looks them up in the cache and compiles the rest in parallel. For that, `native` and `values` write machine
  code through the layers in `machine`, and link it (`macho` for macOS, `pe` for Windows, `wasm` for WebAssembly, with its layer), while `emit` writes C. `live` makes the images
  that `dev` loads into a running program. `main` is the command line.
- `runtime/` holds the prelude, the runtime of native programs in Agua, and the C runtime for `agua emit`, which `build.sh` starts from. `native.agua` is
  written for Linux's system calls, which Android shares. For macOS and iOS, each number it uses needs an `rt_system_NUMBER` in `macos.agua`,
  and for Windows an `rt_windows_NUMBER` in `windows.agua`, and for WebAssembly an `rt_web_NUMBER` in `web.agua`. `server.agua`
  and `worker.js` make a Cloudflare Worker of `respond`, and `worker.agua` is the module `worker`, whose requests `worker.js` answers; `site/` is Agua's own site, built that way.
  `ui.agua` is the module `ui`: views, layout, touch, and the drawing that every GPU has to match. `gpu.agua` is the part of it
  that draws with a GPU and opens windows, through Metal and AppKit in `macos.agua`; `tests/gpu.agua` compares the two drawings on a Mac.
  `with_window` in `compiler/main.agua` adds the `main` of a program with a window.
  [`DESIGN.md`](DESIGN.md) says how its pages and those of `registry/` look. `tools/assets.sh` makes the pages of the guide from `docs/language.md`.
- `./build.sh` builds `build/agua` and checks that it reproduces itself. `build/agua run tests/run.agua build/agua` runs
  every check. Run both after changing the compiler or runtime.
- The sources must compile with the checked-in `bootstrap/agua.c`. Add a language feature, run `./build.sh --seed`, and
  only then use it in the compiler.
- A folder inside a program is a module. The parser gives its items their full names, `meant` in `check` finds what a name
  stands for, and `named_in` in `units` must look names up in the same way, or the cache serves old code.
- The standard library is modules inside the compiler, in `runtime/NAME/`, with their tests and the licenses of ported ones in `tests/NAME/`.
  To add one, list it in `built_in_modules` in `compiler/tree.agua` and its files in `built_in` in `compiler/main.agua`, test both folders in
  `tests/run.agua`, and describe it in `docs/language.md`. Its name is then taken in every program. What changes more often than the
  language, such as `tzdata`, stays a gota in `packages/`.
- To add a runtime function, declare it in `runtime/prelude.agua`, write `rt_NAME` in both `runtime/native.agua` and
  `runtime/runtime.c`, and list it in `is_builtin` in `compiler/check.agua`.
- Before adding an API to the standard library, read how the standard libraries of other languages solve it: their code,
  their edge cases and the bugs they had. Turn what they guarantee into `ensures` and tests with parameters, and run
  `agua prove` on them. Say which ones are proved and which `agua test` only searched. Take the API that serves agents
  best, which may be none of theirs.
- To check ARM64 code on x86-64, install `qemu-user`, build with `--target linux-arm64` and run `qemu-aarch64 PROGRAM`.
  `tests/run.agua` runs `tests/phone.agua` in an iPhone simulator if one has started, and as an Android program on ARM64 Linux.
  The compiler built that way must produce the same bytes as the x86-64 one.
- `build/agua run tests/bench.agua build/agua` compares the speed of programs with what clang makes of them. Run it before and after a
  change to the runtime or to the code that Agua writes.
- `tests/cross.agua` checks that a machine builds the same programs for every target as another one, without other tools, and runs
  those from there. CI does that between Linux, macOS and Windows. Wine is not enough for Windows: it allows calls with a stack
  that is not aligned to 16 bytes.
- `compiler/prove.agua` must follow exactly what a running program does. Whatever it does not know has to become an
  unknown value, never a guess. When you change it or the meaning of the language, add a false claim that a wrong version
  would accept to `proofs` in `tests/run.agua`.
- Anything new that a unit's code depends on belongs in its mark in `compiler/units.agua`, and in `heads` or `base` there if
  it can change without the item's own text. When a build looks stale,
  compare it with one made with `AGUA_CACHE=`, which turns the cache off.
- `agua test` and `agua prove` reuse results. What a search depends on belongs in the mark that `judge` in `compiler/units.agua` makes,
  and what a proof depends on in `relied_on` in `compiler/prove.agua`.
- Holding a second reference to a value makes its next edit copy it. Look there first when the compiler gets slow.
- Start commit titles with `feat:`, `fix:`, `perf:`, `docs:`, `test:`, `ci:`, `refactor:` or `chore:`. Never flag a
  change as breaking, neither with `!` nor with `BREAKING CHANGE`: Agua is below 1.0, where anything may change.
  `git-cliff` reads the titles. After every push to `main`, `.github/workflows/release.yml` runs
  the tests and publishes a release if there is a feature, a fix or a speedup since the last one. The
  number is written into `compiler/version.txt` while building and never committed.
- When a change matters to people who use Agua, publish an update in https://agua-lang.org/changelog with it: a new command, target
  or feature, something that now works differently, or a fix or speedup that they would notice. Not every `feat:` or `fix:` is worth
  one, since the notes of each release list them all. Leave out refactors, tests, docs, and what nobody can use yet.
  - Add an `Update` at the top of `updates` in `site/changelog.agua`, and its text in `site/changelog/SLUG.html`. Say what people
    can do now and what does not work yet. Run every command you show, and measure every number.
  - `version` is what `mise exec -- git cliff --bumped-version` prints once the change is committed. Ask again after a rebase.
  - Run `agua lock registry`, as after any change to `site/`, then `agua test site` and `agua test registry`.
- `docs/language.md` describes only what works today. Plans belong in `docs/roadmap.md`, and reasons in `docs/design.md`.
