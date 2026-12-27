<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.png">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/logo.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.webp">
  <img src="docs/assets/logo.webp" alt="Agua: a square glass with a wave of blue water" width="440">
</picture>

# Agua

Agua is a pure, compiled language. A function's signature says what it needs, how it can fail and what it promises.
`agua prove` shows that a promise holds for every input, and `agua test` looks for inputs that break it.

```rust
struct Account { owner: Str, balance: Int } where balance >= 0

fn withdraw(account: Account, amount: Int) -> Account
  fails BankError
  requires amount > 0
  ensures result.balance == account.balance - amount
{
  if amount > account.balance + 1 {
    fail Overdrawn(amount - account.balance)
  }
  Account { ..account, balance: account.balance - amount }
}
```

Nobody wrote a test for this function. `agua test` finds the mistake anyway:

```
FAIL  withdraw
  counterexample: withdraw(Account { owner: "", balance: 0 }, 1)
  `Account` broke `where balance >= 0`
    at bank.agua:18:3
```

It can do this because the function is pure. The compiler may call it with any input, as often as it likes, and nothing
outside changes.

With the mistake fixed, `agua prove` shows that there is no such input left:

```
proved      withdraw
```

> [!WARNING]
> Agua is an experiment at version 0.1. Expect everything to change.

## Try it

Install the latest [release](https://github.com/agua-lang/agua/releases) with [mise](https://mise.jdx.dev). There are
binaries for Linux on x86-64 and ARM64, and for macOS on Apple silicon. Then try an example from this repository:

```sh
mise use -g github:agua-lang/agua
agua run examples/bank.agua
agua test examples/bank.agua
```

Agua writes executables without a C compiler or linker, and signs those for macOS. So each of these machines builds for every
target with nothing else installed, and all of them write the same bytes. Only `--optimize` needs other tools:

| Target | `--optimize` needs |
|---|---|
| This machine | clang |
| `linux-x64`, `linux-arm64` from another machine | clang, with the C library and a linker for that system, such as `gcc-aarch64-linux-gnu` on Ubuntu. A Mac has neither |
| `macos-arm64` | A Mac, since Apple's SDK may only be used on one |
| `ios-arm64`, `ios-sim-arm64` | A Mac with Xcode |
| `android-arm64` | The Android NDK on a Mac or on Linux x86-64, with `ANDROID_NDK_HOME` set to its folder |
| `wasm` | `wasm-opt`, from Binaryen |
| `windows-x64` | Not possible yet |

To build Agua itself, see [below](#work-on-the-compiler).

| Command | What it does |
|---|---|
| `agua check FILE` | Reports errors without running anything |
| `agua run FILE [ARGS..]` | Compiles and runs `main` |
| `agua dev FILE [ARGS..]` | Runs `main`, and loads every edit into the running program |
| `agua eval FILE EXPRESSION` | Prints a value from the program that `agua dev` runs |
| `agua test FILE [--runs N]` | Runs tests, and searches every contract with N inputs (default 500) |
| `agua prove FILE` | Shows that contracts hold for every input, or says where it could not |
| `agua build FILE [-o OUTPUT]` | Writes a small native executable, quickly |
| `agua build FILE --optimize` | Lets clang or `wasm-opt` optimize it: slower to build, usually faster to run |
| `agua build FILE --target linux-arm64` | Builds for another machine, also `linux-x64`, `macos-arm64`, `ios-arm64`, `ios-sim-arm64`, `android-arm64`, `windows-x64` or `wasm` |
| `agua add ORG/NAME FOLDER` | Uses a [gota](docs/language.md#gotas), a package, from the [registry](https://agua-lang.org/gotas) |
| `agua lock FOLDER` | Fetches the gotas of a program, and accepts them as they are now |
| `agua offer FOLDER ORG/NAME VERSION` | Offers a gota to the registry, from a pipeline |
| `agua build FILE --worker` | Writes a folder with a Cloudflare Worker that serves the program |
| `agua emit [--test] FILE` | Prints the C a program becomes |
| `agua version` | Prints which release this is, or `dev` |

`FILE` is one `.agua` file, or a folder whose `.agua` files make up one program, with a module in each folder inside it. Native builds use all cores and keep what
they compiled in `~/.cache/agua`. `agua test` and `agua prove` keep results there too, and only repeat what an edit can
change. Set `AGUA_CACHE` to another folder, or to nothing to turn this off.

The [language guide](docs/language.md) covers all of the syntax. The [design notes](docs/design.md) explain what Agua
takes from [Alien](https://github.com/alienlang/alien) and [Blood](https://github.com/anomalyco/blood), and why. The [roadmap](docs/roadmap.md)
covers WebAssembly, the web, mobile and packages. [Hot reloading](docs/reloading.md) says how `agua dev` works, and
[processes](docs/processes.md) describes the planned concurrency model.

## Work on the compiler

[`AGENTS.md`](AGENTS.md) has the principles behind the language and the rules for working on it.

The compiler is in [`compiler/`](compiler/). Its runtimes and prelude are in [`runtime/`](runtime/).

`build.sh` needs clang. It compiles `bootstrap/agua.c`, the C that an earlier Agua emitted for itself, uses that to build
the current sources, and checks that the result reproduces itself.

```sh
./build.sh
build/agua run tests/run.agua build/agua
```

The sources must build with the checked-in `bootstrap/agua.c`. To use a new language feature in the compiler, first
implement it, run `./build.sh --seed` to update that file, and then use it.

## License

[MIT](LICENSE)
