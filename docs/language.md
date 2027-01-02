# Language guide

A program is one file, or a folder of `.agua` files that share their names. Folders inside it are [modules](#modules). It
holds functions, types, services, layers and tests, in any order. Types and variants start with a capital letter; everything else starts lowercase. A new line
ends a statement, and `;` does too.

## Values

| Type | Example |
|---|---|
| `Int` | `42`, `1_000`, `-7` (64 bits; overflow stops the program) |
| `Float` | `0.25`, `-2.3e+4`, `5e-324` (finite binary64) |
| `decimal::Decimal` | `decimal::parse("19.95")?` (exact base ten, up to 18 digits) |
| `Bool` | `true` |
| `Str` | `"hi ${name}"` (`\$` writes a dollar) |
| `List<T>` | `[1, 2]`, `xs[0]`, `xs ++ ys` |
| `Map<K, V>` | `map().put("a", 1)`; keys can be of any type and keep their order |
| `Option<T>` | `Some(3)`, `None` |
| `Bytes` | any data, built with `empty_bytes()` and `push_bytes` |
| `Unit` | `()`, which a function without `->` returns |

Nothing can be changed after it is made. `let` names a value; a later `let` may reuse the name.

```rust
struct Point { x: Int, y: Int }
enum Shape { Dot, Circle(Int), Box(Point, Point) }

let p = Point { x: 1, y: 2 }
let q = Point { ..p, y: 5 }
```

`==`, `!=` and `"${..}"` work on every type. `<`, `<=`, `>` and `>=` work on `Int`, `Float` and `Str`. `++` joins texts or lists.

`embed "notes.txt"` is the text of a file next to the source, read when the program is compiled.
The compiler rejects a NUL byte in the file name before opening the file.

### Fractions and math

`1 / 2` is still `0`. `1.0 / 2.0` is `0.5`. Mixing `Int` and `Float` is a type error. `to_float(n)` rounds an integer
to the nearest binary64 value, so above 2^53 adjacent integers can coincide. `math::trunc(x)?` discards the fraction
toward zero and fails with `math::OutOfRange` outside the range of `Int`.

`+`, `-`, `*` and `/` on floats round to nearest, ties to even. Overflow and division by zero stop the program at the
expression. There are no infinities or NaNs. Underflow can produce a subnormal or zero. Both signs of zero give the
same bits, including as map keys. `float_bits(x)` gives those bits as an `Int`. Interpolation writes up to 17 significant
digits so that `math::parse` can recover them. For example, `0.1 + 0.2` prints `0.30000000000000004`.

`math::abs`, `floor`, `ceil` and `round` return floats. `round` takes ties away from zero. `math::pi()` and `math::e()`
return constants. The following functions in `math` return `Float` and declare `fails math::Problem`:

- `sqrt(x)` rejects negatives and `log(x)` takes the natural logarithm of a positive number. Both report `Domain`.
- `pow(x, n)` takes an `Int` exponent. Zero to a negative power fails with `Domain`. A zero exponent gives `1.0`.
  The repeated multiplications and reciprocal have the usual overflow checks.
- `exp(x)` reports `OutOfRange` on overflow. `sin(x)` and `cos(x)` take radians and report `OutOfRange` at
  magnitudes of 536870912 or more, where the current angle reduction loses precision.
- `parse(s)` accepts decimal digits with an optional minus, fraction and signed `e` or `E` exponent. It rejects malformed
  text, more than 1024 bytes before the exponent and overflow with `InvalidNumber`.

### Exact decimals

```rust
fn total() -> Str fails decimal::Problem {
  let a = decimal::parse("0.10")?
  let b = decimal::parse("0.20")?
  decimal::format(decimal::add(a, b)?) // "0.3"
}
```

`decimal::make(coefficient, scale)?` divides the integer coefficient by ten raised to `scale` (0 to 36), removing
trailing fractional zeros. The result must fit 18 coefficient digits and 0 to 18 fractional places. `decimal::parse`
accepts the same decimal notation as `math::parse`, plus a leading point as in `.5`. It never rounds. `decimal::format`
writes ordinary decimal digits without an exponent. Equal values have one representation, so `1.00` and `1` are one key.

`decimal::add`, `subtract` and `multiply` are exact. `decimal::divide(a, b, places, mode)?` and
`decimal::round(a, places, mode)?` take 0 to 18 fractional places. Choose `decimal::Exact` to reject discarded nonzero
digits, `decimal::HalfEven` for nearest with ties to even or `decimal::TowardZero` to truncate. Failures are
`decimal::InvalidNumber`, `OutOfRange`, `Inexact` or `DivisionByZero`.

JSON still keeps the text of `json::Number(s)`. Choose `decimal::parse(s)?` for exact prices or `math::parse(s)?` for
approximate measurements. Keep `s` to reproduce the original spelling, including `-0` and trailing zeros.

## Functions

The last expression is the result. `f(x, y)` can also be written `x.f(y)`. A type parameter goes after the name.

```rust
fn first_or<T>(xs: List<T>, default: T) -> T {
  xs.get(0).or(default)
}
```

A function that ends by calling itself runs as a loop and does not use up the stack, unless it has an `ensures`.

## Control flow

`if` and `match` are expressions. A `match` must cover every case.

```rust
match shape {
  Dot => 0
  Circle(0) => 0
  Circle(r) => 3 * r * r
  Box(a, b) => (b.x - a.x) * (b.y - a.y)
}
```

`for` repeats an action. With `with`, it carries a value: each pass returns the next one, and the loop returns the last.

```rust
for line in lines { Console.print(line) }
let sum = for n in 1..11 with sum = 0 { sum + n }   // 55; the end is not included
```

`parallel for` returns the list of what its passes return, in order. Native programs can spread long loops over the
cores outside a [process scope](processes.md). Inside one, the owner runs every pass so that step counts repeat.
A pass sees only values from outside the loop: it cannot use services from outside,
`fail` or `become`. If several passes have a mistake, the first one in order is reported.

```rust
let sizes = parallel for path in paths { measure(path) }
```

## Failures

`fails E` says how a function can fail. `fail` ends it. Every call that can fail must say what happens then: `?` passes
the failure on, and `catch` handles it.

```rust
fn port(text: Str) -> Int fails ConfigError {
  match text.parse_int() {
    Some(n) => n
    None => fail BadPort(text)
  }
}

let n = port(text) catch { BadPort(_) => 80 }
```

Mistakes in the program itself stop it: overflow, a bad index, a broken contract, a failed `assert` or `trap("why")`.
The exit status is 101. A failure that `main` passes on exits with 1.

## Contracts

`requires` is what callers must ensure. `ensures` is what the function promises, about `result`. `where` holds for every
value of a struct. All three are checked whenever the program runs, and cannot have effects.

`agua test` also calls each function that has a contract, or that takes or returns a struct with `where`, with generated
inputs. It skips functions that are generic or have `needs`. Generated numbers stay mostly small and within about 32 bits.

## Proofs

`agua prove` tries to show that contracts hold for every input, including in functions that are generic or have `needs`.
It covers each `ensures`, each `assert`, the `where` of every struct a function makes, and the `requires` of every
function it calls. A test with parameters is proved like a function.

```
proved      withdraw
proved      deposit
  It can still stop:
  bank.agua:25:33: `account.balance + amount` could overflow
not proved  find
  bank.agua:30:11: `ensures accounts[result].owner == owner` could be false
```

- **`proved`** means that whenever the function returns, its promise was kept. It does not say that the function ends.
- **It can still stop** lists the overflows, indexes, divisions and `trap`s that it could not rule out. A `requires` that
  limits the inputs usually removes them.
- **`not proved`** does not mean wrong. Run `agua test` to look for a counterexample.

The exit status is 0 when everything is proved, and 1 otherwise.

A function is followed branch by branch, with sums, comparisons, division by constants, structs, enums, lists, maps and
the lengths of lists and texts. Of a loop, the prover only finds out how the number or the length it carries grows. To
prove more about a loop, write it as a function that calls itself, with a contract: calls rely on the contract of what
they call. The code of layers is not checked.

## Services

A function that touches the outside world says so with `needs`, and so do its callers. `main` can need these:

| Service | Operations |
|---|---|
| `Console` | `print(line)`, `print_error(line)`, `read_line() -> Option<Str>` |
| `Files` | `read(path) -> Str`, `read_bytes(path) -> Bytes`, `write(path, text)`, `replace(path, bytes)`, `write_program(path, bytes)`, `write_at(path, at, bytes)`, `list(folder) -> List<Str>`, `remove(path)`; all `fails FileError` |
| `FileSystem` | `start(request: FileRequest) -> Ticket`, `collect(ticket: Ticket) -> Option<FileResult>`, `cancel(ticket: Ticket)`; all `fails AsyncError` |
| `Async` | `ready(tickets: List<Ticket>, wait: Bool) -> Option<Ticket> fails AsyncError` |
| `Timer` | [`after(ms) -> Ticket`, `collect(ticket) -> Bool`, `cancel(ticket)`](files.md#stop-waiting-after-a-while); all `fails AsyncError` |
| `Signals` | [`next(signals: List<Signal>) -> Ticket`, `collect(ticket) -> Option<Signal>`, `cancel(ticket)`](files.md#end-in-good-order); all `fails AsyncError` |
| `Clock` | `now_ms() -> Int`, `monotonic_ms() -> Int`, `pause(ms)` |
| `SecureRandom` | [`bytes(count) -> Bytes fails RandomError`](#randomness) |
| `Process` | `args() -> List<Str>`, `program() -> Str`, `variable(name) -> Option<Str>`, `run(command) -> Int`, `start(command) -> Int`, `ended(id) -> Option<Int>`, `is_running(id) -> Bool`, `exit(code)`, `platform() -> Str`, `temp_dir() -> Str` |
| `Subprocess` | `start(commands, input, folder) -> Ticket fails SubprocessError`, `collect(ticket) -> Option<SubprocessOutput> fails SubprocessError`, `cancel(ticket) fails AsyncError`, `stop(ticket) fails AsyncError` |
| `Edits` | `loaded() -> Int`, `next(seen) -> Option<Int>` |

`Files.replace` creates the folders it needs, and others see the old file or the new one, never a part of it.
`Files.write_at` changes a part of a file that exists.

`Files` waits for each operation. With [`FileSystem` and `Async`](files.md), you can start several operations and
collect whichever finishes first. The built-in `paths` module joins and cleans Unix and Windows paths without any service.
The built-in `walk` module [finds the files of a project](files.md#find-the-files-of-a-project) that its ignore files leave.

`Clock.now_ms()` counts milliseconds since 1970-01-01 at midnight UTC. It can move backwards when the system adjusts
its clock. To measure elapsed time, subtract two `Clock.monotonic_ms()` readings in the same program. They can be equal.
The starting point is unspecified, and whether sleep of the machine counts depends on the system. For calendar dates
and timestamps, see [the time gota](#dates-and-times).

`Process.run` waits for a program and returns its exit status: 127 if it could not start, 128 + n if signal n ended it.
`Process.start` returns the number of the new program at once. `Process.ended` gives its exit status, or `None` while it runs.

Use `Subprocess` to capture a command or to connect commands with pipes. For example, on Linux or macOS:

```rust
fn main() needs Subprocess, Async, Console fails SubprocessError {
  let input = empty_bytes().push_text("pear\napple\npear\n")
  let job = Subprocess.start([["sort"], ["uniq", "-c"]], input, None)?
  let _ = Async.ready([job], true) catch { _ => trap("invalid ticket") }
  match Subprocess.collect(job)? {
    Some(out) => Console.print(out.stdout.copy_text(0, out.stdout.byte_count()))
    None => trap("lost completion")
  }
}
```

Each command is a program followed by its arguments. Use one inner list for a single program. Neither service adds a
shell. On Windows, pass an executable, not a `.bat` or `.cmd` file. To use shell syntax, name the shell explicitly and
keep untrusted data out of its script. `Some(folder)` sets the working directory of every stage without changing the
parent's. `None` inherits it. Use absolute executable paths when changing directories: search rules vary by system.

`start` returns a ticket or fails with `JobQueueFull` if all 64 shared slots are taken. A dedicated worker feeds
`input` to the first stage, closes stdin at the end and drains the last stage's `stdout` and all stages' shared
`stderr` into separate `Bytes`, even if you never poll. A stage can close stdin early.
Use this for output that fits in memory. A descendant holding a pipe open can delay completion.

Replace `collect(job, false)` with `Subprocess.collect(job)` and `collect(job, true)` with the wait and collection
above. `None` means pending. `Some(out)` consumes the ticket. `out.statuses` lists exit statuses in command order,
using `Process.run`'s conventions, including 127 for a missing executable or working directory.

`Subprocess.cancel(job)` prevents a queued job from starting. If it fails with `TooLate`, `Subprocess.stop(job)`
can still stop a running pipeline and the programs that its stages started. It fails with `TooLate` if
the worker is already finishing. Collect even after cancellation: a successful cancellation or stop discards the
output and collection fails with `JobCancelled`. An unknown or consumed ticket fails with `UnknownJob` on collection.

On Unix, each stage leads a process group of its own. Ctrl-C therefore reaches only this program. If it, a request to end or a
hangup ends this program, the running stages end too, unless the program [takes that signal](files.md#end-in-good-order) and
decides for itself. A stage cannot read from the terminal: one that asks for a password there waits until it is stopped. Use `Process.run`
for such a program. A program that leaves its group, as a daemon does, goes on. Windows uses a job for each stage instead.

To run many commands with a time limit, use [`batch::run`](files.md#run-many-programs).

`InvalidCommand` rejects empty pipelines, empty stages, empty program or folder names and embedded NULs before launch.
`CannotStart` means the system could not set up the pipeline. `PipeError` means a transfer failed and the job was cancelled.

`Edits` tells a program about the edits that `agua dev` loads into it. `loaded` counts them, and `next` waits until the count is
no longer `seen`. In a released program the count stays 0, and `next(0)` is `None` at once.
[Hot reloading](reloading.md#telling-the-program) shows how to use it.

You can declare your own with `service`. A `layer` implements a service, and `provide` puts it in place for a block. A
layer can hold state, which `become` replaces and the block can read.

```rust
layer Recorder(lines: List<Str>) for Console {
  fn print(line: Str) { become lines = lines.push(line) }
  fn print_error(line: Str) {}
  fn read_line() -> Option<Str> { None }
}

test "greets" {
  provide Recorder([]) {
    greet("Ada")
    assert Recorder.lines == ["hello, Ada"]
  }
}
```

Put `needs` on the layer, after the service it implements. For example, `layer Logged for Store needs Console`
lets its operations call `Console`. Whoever writes `provide Logged` must supply `Console` or declare it in `needs`.
The layer keeps the provider it was given even if another provider shadows it later. Agua rejects unused dependencies
and cycles between services across all layer declarations, even if the layers appear in different tests.

## Processes

`provide process Recorder([]) capacity 32 { ... }` gives a layer a bounded mailbox. Only its handlers can access
its fields. An ordinary call waits for earlier messages and its own reply. `send Console.print("hello")?` queues
an operation with no result or declared failure. It fails with `MailboxFull` or `MailboxClosed` (`SendError`).

The block drains accepted work on normal exit. `cancel Console` discards pending work and closes nested processes.
A trap escapes by default. [Processes](processes.md) describes layer dependencies, optional restart and step limits,
call deadlines and schedule search. Process layers require a native build without live reload.

## Modules

A folder inside the folder of a program is a module, with names of its own. Other code writes the name of the folder in
front, as in `web::route`, and there is nothing to import.

```rust
// shop/web/pages.agua
pub enum Page { Home, Missing(Str) }

pub fn route(path: Str) -> Page { if path == "/" { Home } else { Missing(clean(path)) } }

fn clean(path: Str) -> Str { path.trim() }

// shop/main.agua
fn title(page: web::Page) -> Str {
  match page {
    web::Home => "Shop"
    web::Missing(path) => "Nothing at ${path}"
  }
}
```

- `pub` goes before `fn`, `struct`, `enum`, `service` or `layer`, and lets other modules use it. The variants of an enum and
  the fields of a struct follow their type. What a `pub` declaration mentions has to be `pub` too.
- Code in a module sees the names of the module, the built-in ones and the `pub` names of other modules. It never sees the
  program around it, so a module works the same in every program.
- A module cannot reuse a built-in name, such as `len` or `Some`.
- Modules do not nest, and their names start with a lowercase letter.
- Only modules that the code mentions are read, so a mistake or a test in any other folder goes unnoticed. A program that
  is one file has no modules.

## Gotas

A gota is a package: a folder of `.agua` files that a program uses as a module. It comes from the registry or from a folder on
the same machine. The program lists its gotas in `gotas.txt`, next to its `.agua` files:

```
# name, where it comes from, and the services it may use
web agua-lang/web 1.2.0 needs Clock, Console
text ../text
```

- **A gota uses only the services after `needs`.** If any of its functions needs another one, the program does not compile.
- That includes the [services of a Worker](#databases-files-email-and-other-servers), such as `needs worker::Database`.
- A gota sees the other gotas in a `gotas.txt` of its own, which the program has to list too. It sees no module of the
  program, folders inside it are not modules, and it can only `embed` files from its own folder.
- `agua lock FOLDER` writes the hash of each gota into `gotas.lock`, which belongs in version control. `agua build` refuses
  a gota that changed since then or was never locked. The other commands take a gota from a folder as it is, so that you can
  work on it and a program together.
- `agua test` and `agua prove` leave out the tests and contracts of gotas. Run them on the folder of the gota.

A program that is one file has no gotas.

### From the registry

The [registry](registry.md) is at https://agua-lang.org/gotas. To try one that runs on your machine, set `AGUA_REGISTRY` to its address, such
as `http://localhost:8787/gotas`.

- `agua add agua-lang/web FOLDER` adds a line to `gotas.txt` and locks the gota. It takes the newest version that has been
  public for three days, since most stolen releases are noticed by then. For a newer one, write its number into `gotas.txt`
  and run `agua lock FOLDER`.
- The files are in `gotas/NAME` inside the program, where you can read them. **No command takes them when they are not what
  `gotas.lock` says.** To change a gota, copy it to a folder of your own and list that one.
- You can leave `gotas/` out of version control: every command first fetches what is missing, and checks its hash. A build
  needs no network when nothing is missing.
- `agua lock` also says when there is a newer version, and when one you use was withdrawn. A withdrawn version still builds
  where it is locked, but nobody can add it. One that does harm can be blocked, and then nobody can fetch it any more.

Agua uses its own HTTP client to reach the registry. `agua offer` [publishes a gota](registry.md#from-a-pipeline).

## Native networking

On Linux, macOS and Windows, `net::send` starts one HTTP/1.1 request and returns a ticket. A redirect or error
status is a reply. Agua never follows a redirect. Bodies are bytes. Use `Header { name: "Accept", value: "text/html" }`
in the `headers` list to request HTML. `Header` comes from the prelude.

```rust
fn main() needs Console, Async fails net::Problem {
  provide net::SystemTcp {
    provide net::SystemTls {
      let call = net::Call { method: "GET", url: "https://agua-lang.org/gotas", headers: [], body: empty_bytes() }
      let ticket = net::send(call, 5000, 1048576)?
      let _ = Async.ready([ticket], true) catch { _ => fail net::WrongTicket }
      match net::collect(ticket)? {
        Some(reply) => Console.print("${reply.status}: ${reply.body.byte_count()} bytes")
        None => trap("lost completion")
      }
    }
  }
}
```

`net::collect` returns `None` while pending. Collect a ready ticket once, including on failure. `net::cancel` can
cancel queued work (`Aborted` on collection). Once a worker starts, cancellation fails with `AlreadyStarted`.
Only `main` can install the system layers. Other functions declare `needs net::Tcp, net::Tls` and `Async` to wait. Grant those names in
`gotas.txt` for a gota that uses them. Tests can supply their own layers, as in [the networking tests](../tests/network.agua).
`net::SystemTls` checks the certificate chain and host name through OpenSSL 3 on Linux, CFNetwork on macOS or Schannel
on Windows. No fallback to plaintext. Linux programs using `net` need glibc 2.34 or newer. The C output of `agua emit`
does not implement networking.

Pass a positive timeout in milliseconds and a maximum reply body size in bytes. The deadline covers the connection,
handshake and transfers. A blocking system lookup or certificate check can outlast it. The client connects directly,
without proxy settings. Supply a percent-encoded ASCII URL and leave Host, Connection and framing headers to Agua.
Headers are limited to 32 KiB. The reader accepts Content-Length and chunked bodies without extensions or trailers.
It rejects conflicting lengths, informational responses and protocol upgrades. `send`, `stream` and `upload` each
open a new connection. Use `net::pooled` to reuse connections between separate calls, or `net::session` for one
sequence of calls to the same host.

Use `net::stream` to read a response without keeping the whole body. It waits internally and calls `head` once
after validating the headers and any applicable length limit. Each `chunk` gets nonempty body bytes. A piece can
split a character, line or HTTP chunk. Agua waits for the consumer before reading again.

```agua
layer FirstPiece(first: Bytes) for net::Consumer {
  fn head(status: Int, headers: List<Header>) -> net::Flow fails net::Problem {
    if status == 200 { net::Continue } else { net::Stop }
  }
  fn chunk(data: Bytes) -> net::Flow fails net::Problem {
    become first = data
    net::Stop
  }
}

fn main() needs Async, Process, Console fails net::Problem {
  let call = net::Call { method: "GET", url: Process.args()[0], headers: [], body: empty_bytes() }
  provide net::SystemTcp {
    provide net::SystemTls {
      provide FirstPiece(empty_bytes()) {
        let end = net::stream(call, 5000, 1048576)?
        Console.print("${end}: ${FirstPiece.first.byte_count()} bytes")
      }
    }
  }
}
```

Pass a URL as the first argument. `net::Finished(n)` means the response ended correctly. `net::Stopped(n)` means
the consumer chose to stop after receiving `n` bytes, including the last piece. Stopping in `head` delivers zero bytes.
Agua closes the connection on either result or a failure. A malformed or truncated response can fail **after** the
consumer has acted on a prefix. Wait for `Finished` before committing a download. The timeout covers network operations
and does not interrupt the consumer. `net::stream` takes the request body as a single `Bytes` value.

For sequential HTTP(S) requests, supply the first `Call`, a `Consumer` for all replies and a `NextCall` layer.
This example asks for a second page only if the first reply finishes and the server allows reuse.

```agua
layer PageTwo(second: net::Call) for net::NextCall {
  fn next(received: Int) -> Option<net::Call> fails net::Problem { Some(second) }
}

layer Pages(count: Int) for net::Consumer {
  fn head(status: Int, headers: List<Header>) -> net::Flow fails net::Problem {
    become count = count + 1
    if status == 200 { net::Continue } else { net::Stop }
  }
  fn chunk(data: Bytes) -> net::Flow fails net::Problem { net::Continue }
}

fn main() needs Async, Process, Console fails net::Problem {
  let first = net::Call { method: "GET", url: Process.args()[0], headers: [], body: empty_bytes() }
  let second = net::Call { ..first, url: Process.args()[1] }
  provide net::SystemTcp {
    provide net::SystemTls {
      provide PageTwo(second) {
        provide Pages(0) {
          let end = net::session(first, 5000, 1048576, 2)?
          Console.print("${Pages.count} replies, last: ${end}")
        }
      }
    }
  }
}
```

Pass two URLs with the same scheme and exactly the same host and port spelling. Agua rejects a change before
writing the next request. The five-second network deadline covers the entire connection. Each response gets
its own 1 MiB limit. The positive request cap includes the first call. Request bodies are `Bytes`.

`next` receives the completed body's byte count. Return `None` to finish. Agua skips `next` at the cap, on
`Stop`, on HTTP/1.0 or close-delimited replies, or when any `Connection` option is not `keep-alive`.
The result describes the **last** response, so count replies if you need to know how many arrived. Reset
per-response state in `head`. Agua rejects excess bytes in the same read before reuse. It does not watch the
socket while `next` runs. Use one session per trust context. A failed request may already have reached the
server. Agua closes the connection on exit and never reconnects or retries a request.

Use `net::pooled` when calls to the same hosts come from different places. It streams a reply like `net::stream`, but
takes an idle connection from a `net::Pool` if there is one, and returns it after a complete reply. This mostly pays
for HTTPS, where a new connection costs several round trips. Each call has its own `Consumer`, limit and deadline:

```agua
layer Body(data: Bytes) for net::Consumer {
  fn head(status: Int, headers: List<Header>) -> net::Flow fails net::Problem {
    if status == 200 { net::Continue } else { net::Stop }
  }
  fn chunk(part: Bytes) -> net::Flow fails net::Problem {
    become data = data.push_all(part)
    net::Continue
  }
}

fn fetched(url: Str) -> Str needs net::Pool, Async, net::Tcp, net::Tls, Clock fails net::Problem {
  let call = net::Call { method: "GET", url, headers: [], body: empty_bytes() }
  provide Body(empty_bytes()) {
    let end = net::pooled(call, 5000, 1048576)?
    "${end}, ${Body.data.byte_count()} bytes"
  }
}

fn main() needs Async, Process, Console, Clock {
  provide net::SystemTcp {
    provide net::SystemTls {
      provide net::Idle([]) {
        for url in Process.args() {
          let line = fetched(url) catch { e => "${e}" }
          Console.print("${url}: ${line}")
        }
        net::Pool.close_idle()
      }
    }
  }
}
```

**Call `close_idle` before leaving the block.** Agua does not close idle connections on its own there. `net::Idle`
keeps at most 8 connections to one scheme, host and port and 64 in all, closing the oldest first. It never reuses one
after 30 seconds, but closes it only when a later call uses the pool. Provide a pool of its own for each trust
context. Any function or test can provide `net::Idle`, or its own layer for `net::Pool`.

Before reuse, Agua checks that the server has not hung up or sent anything unasked. On macOS the check misses part of a
TLS record that came together with the previous reply, and such a call usually ends in `Timeout`. A server can also hang
up just as the request leaves. Then Agua sends a `GET` or `HEAD` once more on a new connection, within the same
deadline, if no byte of a reply arrived. Any other method fails, usually with `net::Truncated`, `net::Io` or
`net::TlsFailed`, and may have reached the server. Nothing else is retried.

Use `net::upload` to produce the request body one piece at a time. Supply a `net::Producer` and the same
`net::Consumer` as above. For example, this producer sends numbered lines without building a whole file:

```agua
layer Lines(at: Int, end: Int) for net::Producer {
  fn next() -> Bytes fails net::Problem {
    if at == end { empty_bytes() } else {
      let data = empty_bytes().push_text("${at}\n")
      become at = at + 1
      data
    }
  }
}

fn upload_lines(url: Str) -> net::StreamEnd needs Async, net::Tcp, net::Tls, net::Consumer fails net::Problem {
  let call = net::Upload { method: "PUT", url, headers: [], body: net::Chunked(65536) }
  provide Lines(0, 10000) { net::upload(call, 5000, 1048576)? }
}
```

`net::Length(n)` sends `Content-Length` and stops asking for pieces at exactly `n` bytes. An empty piece before
then fails with `net::Truncated`. `net::Chunked(limit)` sends one HTTP chunk per nonempty piece, up to 65,536
chunks and `limit` payload bytes. Return empty bytes to end it, even at the limit. Either mode rejects a piece
that would exceed the byte budget with `net::TooLarge` before writing it. Keep pieces small: the producer chooses
their size and a chunked write also holds a framed copy.

Agua waits for each write before calling `next` again. Fail with `net::Aborted` to cancel. The network deadline
does not interrupt `next`. Agua reads the response only after sending the body, so an early server rejection can
surface as a write error or timeout. The last argument and the result count **response** bytes. On failure Agua
closes without retrying. The server may already have acted on some or all of the request.

To serve HTTP, provide a handler and call `net::serve_one` once for each connection:

```rust
layer Hello for net::Handler {
  fn respond(request: net::Incoming) -> net::Reply {
    net::Reply { status: 200, headers: [], body: empty_bytes().push_text(request.target) }
  }
}

fn main() needs Async fails net::Problem {
  provide net::SystemTcp {
    let ticket = net::Tcp.listen("127.0.0.1", 8080)?
    let _ = Async.ready([ticket], true) catch { _ => fail net::WrongTicket }
    let listener = match net::Tcp.collect(ticket)? { Some(net::Opened(id)) => id, _ => fail net::Io }
    provide Hello {
      net::serve_one(listener, 30000, 1048576) catch { e => { net::Tcp.close(listener)?; fail e } }
    }
    net::Tcp.close(listener)?
  }
}
```

The server accepts one HTTP/1.1 request, writes the reply and closes the connection. It does not terminate TLS.
Pass port zero to let the system choose, then read `net::Tcp.port(listener)?`. `serve_one` waits internally.

For a large upload or a generated reply, replace the `provide Hello` block with
`provide Receipt(empty_bytes()) { net::serve_stream(listener, 30000, 134217728)? }`, keeping the listener
cleanup on failure. This handler replies with the byte count without storing the upload:

```agua
layer Receipt(message: Bytes) for net::StreamHandler {
  fn head(method: Str, target: Str, headers: List<Header>) -> net::Flow fails net::Problem {
    if method == "POST" { net::Continue } else { net::Stop }
  }
  fn chunk(data: Bytes) -> net::Flow fails net::Problem { net::Continue }
  fn respond(end: net::StreamEnd) -> net::StreamReply fails net::Problem {
    match end {
      net::Stopped(_) => net::StreamReply { status: 403, headers: [], body: net::Length(0) }
      net::Finished(n) => {
        become message = empty_bytes().push_text("Received ${n} bytes")
        net::StreamReply { status: 200, headers: [], body: net::Length(message.byte_count()) }
      }
    }
  }
  fn next() -> Bytes fails net::Problem { message }
}
```

`serve_stream` handles one HTTP/1.1 request and closes the connection, including on failure. The last argument caps
request bytes. Agua rejects an excessive declared length before `head`. Without a length or chunked framing the
request body is empty. `chunk` receives nonempty pieces and finishes before the next read. Treat those bytes as
provisional until `respond` receives `Finished(n)`: a later framing error closes the connection without a reply.
Returning `Stop` from `head` or `chunk` skips the remaining reads and calls `respond` with `Stopped(n)`, counting
only delivered bytes. A client still uploading may miss that early reply.

The reply starts after consumption stops. `next` follows the same length, chunk and write rules as `upload`.
Agua skips `next` for HEAD, 204, 205 and 304. A failed write or handler failure can leave a partial reply.
The socket deadline covers both directions but cannot interrupt handler code. There is no CONNECT tunnel,
protocol upgrade or server-side TLS.

For HTTP/1.1 keep-alive, use `net::serve_connection(listener, 30000, 134217728, 100)` in the same block.
It accepts one connection and serves up to 100 requests in order. The 128 MiB limit applies to each request.
The accepted socket has one 30-second deadline, including idle time, which does not reset between requests.
The request cap must be positive. A cap of one gives the same behavior as `serve_stream`.

The same `StreamHandler` receives every request. Reset per-request state in `head`, including any credentials
or body bytes. Agua finishes writing each reply before it handles the next request, even when both arrived
in one read. `Stop`, the cap, or any `Connection` option other than `keep-alive` makes this the last reply.
Agua closes on failure. EOF between requests ends the scope normally. EOF during a request fails with `Truncated`.
The caller still owns the listener.

For raw streams collect tickets with `net::Tcp.collect` or `net::Tls.collect`, matching the service that started
the work. `listen`, `connect` and `accept` yield `Opened(id)`. `connect` resolves the name and tries the returned
addresses. `accept` gives the new stream a fresh deadline. `read` yields `Read(bytes)` with up to 48 KiB for plain TCP
or 16 KiB for TLS. A read can return fewer bytes, and an empty read means EOF. `write` yields `Written` after
sending all bytes. A mismatched or consumed ticket fails with `WrongTicket`.
Collect before starting another operation on that handle or closing it, or you get `Busy`. `renew(id, timeout_ms)` is
immediate: it gives an idle stream a new deadline and returns `true`, or returns `false` if its time has run out or if
EOF or unread bytes wait. Close each handle on
success and failure. The system layers run up to 16 network operations at once. `Full` means all workers or all
shared tickets are in use.

## Reading lines across chunks

The [io gota](../packages/io) reads raw bytes without a service. In a folder next to `packages`, put
`io ../packages/io` in `gotas.txt` and run `agua lock` with the folder name. Start with `io::lines(limit)`
and byte offset zero. The nonnegative limit counts bytes in one line, excluding LF or CRLF.

```agua
fn consume(reader: io::Lines, chunk: Bytes, from: Int) -> io::Lines needs Console fails io::Problem {
  let limit = reader.limit
  match io::next_line(reader, chunk, from)? {
    io::Line(body, next) => {
      Console.print("${body.byte_count()} bytes")
      consume(io::lines(limit), chunk, next)?
    }
    io::More(rest) => rest
  }
}
```

Pass the returned reader to `consume` with the next chunk and offset zero. It holds at most `limit` bytes
and one possible CR. An empty chunk does not end the stream. At `FileEnd` or TCP EOF, call `io::finish(reader)?`
once. It returns `Some(body)` for a final unterminated line, including any lone CR, or `None` for empty input
or after a final LF. Empty lines are real lines. Neither operation decodes UTF-8. Both fail with
`io::TooLong(limit)` as soon as the body must exceed the limit. Stop reading that stream on failure.

## Buffering output

The same `io` gota groups small byte chunks before you write them. Start with `empty_bytes()` and carry
the returned bytes into the next call. Here `Sink` is a service your program supplies:

```rust
service Sink { fn write(data: Bytes) fails FileError }

fn append(pending: Bytes, chunk: Bytes) -> Bytes needs Sink fails FileError {
  match io::buffer(pending, chunk, 65536) {
    io::Buffered(rest) => rest
    io::Flush(data) => { Sink.write(data)?; empty_bytes() }
    io::FlushBoth(first, second) => { Sink.write(first)?; Sink.write(second)?; empty_bytes() }
  }
}
```

Write any nonempty remainder once at the end or when you need to flush. The threshold is a byte count,
not a maximum write size. Two smaller chunks can cross it in one batch. A chunk at least as large as the
threshold goes straight through, after any pending bytes. Zero passes every nonempty chunk through.
`io::buffer` does no I/O. Wait for each write to succeed before starting the next. If a write fails without
reporting progress, stop: replaying the batch might duplicate bytes.

## Reading binary fields at byte offsets

The [io gota](../packages/io) reads a complete field from `Bytes` at a zero-based offset. No call changes
the offset. For example, a packet with a two-byte big-endian length followed by a payload can use:

```agua
fn payload(packet: Bytes) -> Bytes fails io::FieldError {
  let length = io::u16_be(packet, 0)?
  io::take(packet, 2, length)?
}
```

Use `u8` or `i8` for one byte. For 16, 32 and 64 bits, choose `u` for unsigned or `i` for signed
two's complement, then `_le` for little-endian or `_be` for big-endian, as in `io::i32_le(data, at)`.
All return `Int` except `u64_le` and `u64_be`, which return `io::U64` with nonnegative `high` and `low`
32-bit halves. `high` always holds the most significant half, even when it comes last in the input.

`io::boolean(data, at)` accepts only 0 and 1. `io::take(data, at, width)` copies exactly `width` bytes.
`io::skip(data, at, width)` returns the next offset after checking the same bounds. Both allow zero bytes
at the end. `BadOffset(at)` and `BadLength(width)` report invalid arguments. `ShortField(at, width, available)`
means the offset was valid but there were too few bytes. `BadBool(at, byte)` reports an invalid boolean.

## Media types from names and bytes

The [mime gota](../packages/mime) returns a bare media type without a charset. In a folder next to
`packages`, put `mime ../packages/mime` in `gotas.txt` and run `agua lock` with the folder name.
No lookup reads a file or uses the host's media type database.

```agua
let by_name = mime::from_path("icons/logo.PNG") // Some("image/png")
let by_ext = mime::from_extension(".js") // Some("text/javascript")
let data = empty_bytes().push_text("<svg>")
let guess = mime::sniff(data) // "text/plain"
let trusted = mime::sniff_trusted(data) // "image/svg+xml"
```

`from_extension` ignores ASCII case and accepts one optional leading dot. `from_path` uses
`paths::Windows` on every host, so it understands both slash styles, drive letters and network shares.
Pass a file path, not a URL. Only the final extension counts: `archive.tar.gz` gives `application/gzip`.
A directory ending in a separator, `.html` on its own and unknown extensions give `None`.

`sniff` checks at most the first 512 bytes for image, audio, video, archive, font, PDF and WebAssembly
signatures. It falls back to `text/plain` for empty or text-like data and `application/octet-stream`
for other binary data. Only `sniff_trusted` recognizes HTML, XML, SVG and PostScript from bytes.
Filename lookup can return those types regardless of the contents. Neither a filename nor a signature
validates an upload. For untrusted downloads, use `Content-Disposition: attachment`,
`Content-Type: application/octet-stream` and `X-Content-Type-Options: nosniff`.

## Routes

The [route gota](../packages/route) finds which route of a table answers a request, in a native server or a Worker. It
opens no connection and needs no services. In a folder next to `packages`, list `route ../packages/route` and
`encoding ../packages/encoding` on separate lines in `gotas.txt`, then run `agua lock` with the folder name.

```rust
enum Page { Home, User, AddUser, Asset }

fn pages() -> route::Table<Page> fails route::Problem {
  route::table([
    route::on("GET", "/", Home),
    route::on("GET", "/users/{id}", User),
    route::on("POST", "/users", AddUser),
    route::on("GET", "/assets/{path...}", Asset),
  ])?
}

fn answer(table: route::Table<Page>, method: Str, target: Str) -> net::Reply {
  match route::find(table, method, target) {
    route::Found(page, params) => match page {
      Home => text(200, "home")
      User => text(200, "user ${route::param(params, "id")}")
      AddUser => text(201, "added")
      Asset => text(200, "file ${route::param(params, "path")}")
    }
    route::WrongMethod(allow) => net::Reply { ..text(405, ""), headers: [Header { name: "allow", value: allow }] }
    route::Missing => text(404, "")
  }
}

fn text(status: Int, body: Str) -> net::Reply {
  net::Reply { status, headers: [], body: empty_bytes().push_text(body) }
}
```

A route leads to a value of your own type. With an enum, leaving out a page in the `match` is a compile error. Make the
table once, before the server starts. `table` fails with `BadRoute(route)` for a path or method it does not accept, or
with `Clash(first, second)` if two routes with one method accept the same paths.

`{id}` stands for one segment and `{path...}`, only at the end, for one or more. Names have ASCII letters, digits and
`_`. Write fixed segments as plain text without escapes. Parts of a segment, as in `{name}.json`, are not supported.

Pass the `target` of a `net::Incoming` or the `path` of a `Request`. `find` ignores a `?` and what follows. From the
left, a fixed segment goes before `{id}`, and that before `{path...}`, whatever the order in the table. The path decides
before the method: with `GET /users/me` and `POST /users/{id}`, a `POST` to `/users/me` gives `WrongMethod`, whose text
is the value of the `Allow` header. A `GET` route also answers `HEAD` unless the path has a `HEAD` route of its own.

`/users` and `/users/` are different. Escapes are decoded before comparing, so `/%75sers` is `/users`, and parameters
arrive decoded. They are never empty, `.` or `..`, and neither is a segment within `{path...}`. A path with an encoded
slash, a backslash, a control character, a malformed escape or invalid UTF-8 is `Missing`. `route::param` stops the
program if the route has no parameter of that name, so test each route once.

## HTTP and HTTPS URLs

The [url gota](../packages/url) parses links without opening a connection. In a folder next to `packages`,
list `url ../packages/url` and `encoding ../packages/encoding` on separate lines in `gotas.txt`, then run
`agua lock` with the folder name. Neither gota needs services.

```rust
let base = url::parse("HTTPS://Example.org:443/docs/start")?
let link = url::resolve(base, "../search?q=a%2Fb#top")?
let text = url::render(link) // https://example.org/search?q=a%2Fb#top
let target = url::request_target(link) // /search?q=a%2Fb
```

`parse` and `resolve` fail with `url::Problem`. `BadScheme`, `BadHost`, `BadPort`, `BadCharacter`, `BadEscape`
and `EncodedDot` carry a zero-based byte offset in the input or reference. `Url` holds `scheme` (`Http` or `Https`),
lowercase `host` (including IPv6 brackets), effective `port` (1 through 65535), absolute `path`, and `query` and
`fragment` as `Option<Str>`. `None` means absent and `Some("")` means the delimiter was present with no value.
Rendering omits default ports. Only `request_target` drops the fragment. Neither function validates hand-built fields.

Use ASCII DNS labels without a trailing dot, four decimal IPv4 octets without leading zeros, or bracketed IPv6.
The parser rejects credentials, raw whitespace, backslashes, non-ASCII input and malformed escapes. It resolves
literal `.` and `..` segments, rejects their percent-encoded equivalents, and preserves other escapes without
decoding them. Encode individual components first. An absolute reference or `//host/path` can change the destination.
Check the resolved destination against your own policy before connecting, including after redirects.

## URL components, form queries and binary encodings

The [encoding gota](../packages/encoding) needs no services. In a folder next to `packages`, put
`encoding ../packages/encoding` in `gotas.txt` and run `agua lock` with the folder name. Use a component for a
single path segment, not a whole URL. A query has no leading `?`.

```rust
let segment = encoding::percent("a/b +", encoding::Component) // a%2Fb%20%2B
let params = encoding::query([encoding::Pair { name: "q", value: "C++ & café" }]) // q=C%2B%2B+%26+caf%C3%A9
let token = encoding::base64(empty_bytes().push_text("hi"), encoding::UrlNoPad) // aGk
```

`Component` leaves letters, digits and `-._~` alone. `Form` uses `-._*` instead and writes spaces as `+`.
Only `Form` reads `+` as space. `from_query` reads form pairs in order, including repeated names. It skips empty
fields between `&` and reads a bare name as an empty value. `from_percent` and `from_query` fail with
`BadEscape(i)` at the `%` or `InvalidUtf8(i)` at the start of the affected field. Offsets count input bytes from
zero. For arbitrary bytes use `percent_bytes` and `from_percent_bytes` instead of decoding to text.

| Encode `Bytes` to `Str` | Choose a spelling | Decode `Str` to `Bytes` |
|---|---|---|
| `base64(data, kind)` | `Standard`, `StandardNoPad`, `Url`, `UrlNoPad` | `from_base64(s, kind)` |
| `base32(data, kind)` | `Classic`, `ClassicNoPad`, `ExtendedHex`, `ExtendedHexNoPad` | `from_base32(s, kind)` |
| `hex(data, style)` | `Lower`, `Upper` | `from_hex(s)` accepts either case |

These decoders `fail` with an `Int` byte offset, which can equal the input length for a length error.
Base32 and Base64 require the selected RFC 4648 alphabet and padding, reject whitespace and require zero
unused bits. Base32 uses uppercase letters. No decoder repairs invalid input or returns a partial result.

## Randomness

For a secret, ask the system for bytes. A gota needs permission to use `SecureRandom`.

```rust
fn token() -> Bytes needs SecureRandom fails RandomError {
  SecureRandom.bytes(32)?
}
```

`SecureRandom.bytes(count)` returns exactly `count` bytes. Zero returns empty bytes without a system call.
Counts outside 0 through 16,777,216 (16 MiB) fail with `InvalidByteCount`. If the system cannot fill the whole
request, the call fails with `RandomUnavailable`. It never substitutes a seeded generator or returns partial data.
Agua uses `getrandom` on Linux and Android, `getentropy` on Apple systems, `ProcessPrng` on Windows and WASI
`random_get` on WebAssembly. Workers supply `random_get` through Web Crypto.

For repeatable tests and simulations, use the built-in `seeded` module. **Never use it for secrets.**

```rust
fn main() {
  let first = seeded::xoshiro256pp(0)
  let second = seeded::next(first)
  assert seeded::value(first) == 5987356902031041503
  assert seeded::value(second) == 7051070477665621255
}
```

`value` reads the current word without advancing. `next` returns a new `seeded::Generator` and leaves the old one
unchanged. The same `Int` seed gives the same sequence across targets and Agua releases. Four successive SplitMix64
words initialize xoshiro256++. Seeds and outputs use all 64 bits, interpreted as signed `Int` in Agua.

## Collections and Unicode text

The local `collections` and `text` gotas need no services. Add their paths to `gotas.txt` as in
[the tests](../tests/collections/gotas.txt) and lock the program. Neither is published yet.

```rust
fn main() needs Console fails Int {
  let names = text::split_whitespace("café  水　café")?
  let unique = collections::from_list(names).keys()
  Console.print(collections::sort_by_text(unique, unique).join(", ")) // café, 水
}
```

`collections::sort` orders integers from least to greatest. `sort_by_text(items, labels)` orders items by
their `Str` labels using `<`, keeping ties in input order. `filter(items, mask)` keeps each item whose
corresponding `Bool` is true. Both require lists of equal length. `compact` drops `None` and unwraps
`Some` values. `flatten` joins a list of lists. Both preserve order.

`from_list` makes a set, a `Map<T, Unit>`. Use `put(x, ())` to add an element, `has(x)` for membership and
`keys()` to list elements in first-seen order. Equality ignores order. `intersection` and `difference` keep
the left set's order. `union` appends new elements in the right set's order.

`text::scalars` returns Unicode scalar values as integers. `scalar_count` counts them without building a list.
A combining mark counts separately. `is_whitespace` tests the Unicode White_Space property. `trim_whitespace`
removes it from both ends, and `split_whitespace` returns nonempty runs between separators. All four operations
on `Str` validate UTF-8 and fail with the zero-based byte offset of the first malformed sequence.

## Dates and times

The [time gota](../packages/time) needs no services. For a program in a folder next to `packages`, put
`time ../packages/time` in `gotas.txt` and lock the program. The gota is not published yet.

```rust
fn main() needs Console fails Str {
  let t = time::parse("2024-03-01T05:44:59.500+05:45")?
  let later = time::add(t, time::milliseconds(500))?
  Console.print(time::format(later, 0)?) // 2024-03-01T00:00:00Z
}
```

- `date(year, month, day)?` checks a Gregorian date in years 0000 through 9999. `leap(year)` tests the leap-year rule.
  `weekday(date)` counts Monday as 1 through Sunday as 7. `add_days(date, n)?` shifts a date by calendar days.
  `days_between(start, end)` counts days from start to end, negative when end comes first.
- `parse_date(text)?` and `format_date(date)` read and write exactly `YYYY-MM-DD`. `add_months(date, n)?` keeps
  the day when possible and otherwise uses the last day of the destination month. January 31 plus one month
  lands on February 28 or 29. `nth_weekday(year, month, weekday, n)?` finds, for example, the second Tuesday
  with weekday 2 and n = 2. It fails if the requested occurrence does not exist.
- `epoch_days(date)` counts days since 1970-01-01. `ordinal(date)` counts from January 1 as day 1.
  Convert back with `from_epoch_days(days)?` or `from_ordinal(year, day)?`. `iso_week(date)` returns an
  `IsoWeek` with `year` and `week`. Weeks start on Monday, and week 1 contains January 4. Use
  `from_iso_week(year, week, weekday)?` to get the date. The ISO year can differ from the calendar year:
  0000-01-01 is Saturday of week 52 of ISO year −1.
- `milliseconds(n)`, `microseconds(n)` and `nanoseconds(n)` make signed durations. For example,
  `nanoseconds(-1)` has `seconds` −1 and `nanos` 999999999.
- `from_unix_ms(Clock.now_ms())?` makes a `Timestamp`. `unix_ms(t)` rounds down to milliseconds, even before 1970.
  `between(start, end)` gives a signed `Duration`. Both types store whole `seconds` rounded down and `nanos` from
  0 through 999999999. `add(t, duration)?` fails outside the timestamp range, which includes one extra UTC day at
  each end so that every four-digit local year fits.
- `local_time(date, hour, minute, second, nanos)?` checks a local date and time. `at(local, offset_minutes)?` turns it
  into a timestamp. `local(t, offset_minutes)?` goes the other way. Offsets are fixed, in minutes east of UTC, from
  −1439 to 1439. They do not identify a region or account for daylight saving changes.
- `parse(text)?` reads RFC 3339 with `T` or `t` and a required `Z`, `z` or numeric offset. It keeps the instant only,
  so `-00:00` and `Z` give the same result. It rejects leap seconds and fractions that cannot be represented exactly
  in nanoseconds. `format(t, offset_minutes)?` writes `Z` for UTC and uses 0, 3, 6 or 9 fractional digits. Conversion
  fails if the requested local year needs more than four digits. All these failures carry a `Str`.

For named zones and daylight saving changes, add `tzdata ../packages/tzdata` to `gotas.txt` too.
See [time zones](time.md) for how to handle a skipped or repeated hour.

## Settings from flags, variables and files

The [cli gota](../packages/cli) reads the settings of a program from its arguments, the environment and a settings file,
and writes its help. In a folder next to `packages`, list `cli ../packages/cli needs Process` and `toml ../packages/toml` on
separate lines in `gotas.txt`, then run `agua lock` with the folder name.

```rust
enum Key { Port, Verbose, Token, Paths }
struct Settings { port: Int, verbose: Bool, token: Bytes, paths: List<Str> }

fn program() -> cli::Command<Key> {
  cli::Command { ..cli::program("serve", "Serves files.", [
    cli::Setting { ..cli::value(Port, "port", "N", "Port to listen on"), short: "p", env: "PORT", file: "server.port", default: Some("8080") },
    cli::flag(Verbose, "verbose", "Say more"),
    cli::secret(Token, "API_TOKEN", "Token for uploads"),
    cli::Setting { ..cli::argument(Paths, "FILE", "Files to serve"), optional: true, many: true },
  ]), version: "1.2.0" }
}

fn settings(inputs: List<cli::Input<Key>>) -> Settings fails cli::Problem {
  for i in inputs with s = (Settings { port: 0, verbose: false, token: empty_bytes(), paths: [] }) {
    match i.to {
      Port => Settings { ..s, port: cli::int(i)? }
      Verbose => Settings { ..s, verbose: true }
      Token => Settings { ..s, token: i.data }
      Paths => Settings { ..s, paths: s.paths.push(cli::text(i)) }
    }
  }
}

fn start(file: Str) -> Str needs Process fails cli::Problem {
  match cli::read(program(), Process.args(), cli::environment(program()), file)? {
    cli::Run(inputs) => "${settings(inputs)?}"
    cli::Show(text) => text
  }
}

fn main() needs Process, Console {
  Console.print(start("") catch { p => { Console.print_error(cli::explain(program(), p)); Process.exit(2); "" } })
}
```

Each setting leads to a value of your own type. With an enum, leaving one out of the `match` is a compile error. An argument
goes before a variable, that before the settings file, and that before the default. `file` is the text of the file in TOML, or
empty. A name in it that no setting has is an error, and so is an unknown flag. An empty variable counts as absent.

`Show` has the text for `--help`, `-h`, `--version` and `--completions bash`, `zsh` or `fish`. Print it and end. The script for
a shell asks the program on your `PATH` what can come next, so it never goes out of date.

Make a command with `cli::command(Build, "build", "Builds it.", settings)` and put it into `commands` of the program. Its
value comes first in `Run`. A setting is required unless it has a `default` or is `optional`, and comes once unless it is
`many`. A flag with an `env` or a `file` also has `--no-NAME`. `choices` lists the only values there are.

A `secret` comes only from a variable or the file, never from an argument, which every user of the machine could see. Its
`data` prints as a length, and `cli::text` refuses it. No `Problem` holds a value. `read` stops the program if the settings
contradict each other, such as two with one name, so call it once in a test.

## TOML and YAML

The [toml](../packages/toml) and [yaml](../packages/yaml) gotas read TOML 1.1 and YAML 1.2 with the same functions. List
`toml ../packages/toml` or `yaml ../packages/yaml` in `gotas.txt` and run `agua lock`.

```rust
fn port(text: Str) -> Int fails yaml::Problem {
  match yaml::field(yaml::parse(text)?, "server") { Some(s) => yaml::int_field(s, "port").or(8080), None => 8080 }
}
```

`field`, `text_field`, `int_field` and `bool_field` look a name up, `items` gives the values of a list, and `count` says how many
a list or map has. They return `None` if there is no such value or it has another type. Only what you ask for is decoded. `value`
decodes everything into a `toml::Toml` or `yaml::Yaml` to `match` over. A `Problem` has a `line`, a `column` in bytes and `why`.

Numbers that are not whole stay texts, as `Real`, since a `Float` would change some. In TOML, dates do too. `toml::write` turns a
`toml::Toml` into text. It does not keep comments. YAML can only be read.

`yaml::parse` refuses a second document, and `yaml::documents` reads them all. `no`, `on` and `12:30` are texts, as YAML 1.2
says. A name that is there twice, a `<<` that would merge maps, and tags other than `!!str` and the like are errors. Neither
format can nest more than 64 levels, and aliases can stand for at most 4 million values.

## Tables in CSV

The [csv gota](../packages/csv) reads and writes CSV, and TSV with `csv::tsv()`. List `csv ../packages/csv` in `gotas.txt` and
run `agua lock`.

```rust
fn total(data: Bytes) -> Int fails csv::Problem {
  let table = csv::parse(data, csv::csv())?
  let amount = csv::column(table, "amount").or(0)
  for row in 1..csv::height(table) with sum = 0 { sum + csv::text(table, row, amount).or("").parse_int().or(0) }
}
```

`column` finds a name in the first row. `text` and `field` copy one field out, as a `Str` or as `Bytes`, and are `None` if the row is
too short. Nothing checks that a field is UTF-8. Rows can have different widths, and a blank line is a row of width 0.

For a stream, start with `csv::reader(csv::csv())` and pass each chunk to `csv::feed`. It returns the rows that end in the chunk as a
`table`, and the `reader` for the next one. At the end, `csv::finish` has the last row if nothing ended it. A row can have 16 MiB
unless you change `limit` in the `Format`.

A quote inside a field without quotes, or text after a closing quote, is a `Problem` and never a guess.
`csv::write(out, ["a", "b"], csv::csv())` adds a row to `out` with the quotes it needs. Spreadsheets run a field that starts with
`=`, `+`, `-` or `@` as a formula, which `write` does not prevent.

## Versions

The [semver gota](../packages/semver) reads versions such as `1.4.0-rc.1` and ranges as Cargo writes them. List
`semver ../packages/semver` in `gotas.txt` and run `agua lock`.

```rust
fn pick(wanted: Str, all: List<Str>) -> Option<semver::Version> fails semver::Problem {
  let versions = for v in all with out = [] { out.push(semver::parse(v)?) }
  semver::newest(versions, semver::range(wanted)?)
}
```

`compare` orders two versions, `allows` says if a range has one, and `format` writes one. `1.2` means `^1.2`. A range allows a
version such as `1.3.0-rc.1` only if it names a preview of `1.3.0` itself. Each number can have 18 digits.

## Tests

A test has no access to the outside world, so it must `provide` every service it uses. A test with parameters runs with
generated inputs.

```rust
test "reversing twice changes nothing" (xs: List<Int>) {
  assert xs.reverse().reverse() == xs
}
```

### Reusable mocks

Add `mock ../packages/mock` to `gotas.txt` (adjust the path to your checkout). Each `provide` starts with the
values you give it, even inside another test layer or on a new generated input.

```rust
test "reading a blank line is different from reaching EOF" {
  provide mock::Capture([""], 0, []) {
    assert Console.read_line() == Some("")
    assert Console.read_line() == None
    assert mock::Capture.events == [mock::Read(Some("")), mock::Read(None)]
  }
}
```

`Capture` takes input lines, a starting index and an event list. `Out` and `Err` appear alongside `Read` in call
order. `provide mock::ManualClock(100, 7, [])` starts wall time at 100 ms and monotonic time at 7 ms. Each
nonnegative pause advances both without sleeping and appends its duration to `mock::ManualClock.pauses`.

For a fixed reply, a small layer that records calls is often enough. For a sequence of replies, give the layer a
list of `mock::Step` values and a count starting at zero. `mock::reply(steps, used, call)` checks the call and
returns its reply. Advance `used` once before returning or failing. Only the count changes, so nested fakes can
replay the same list independently. Wrong and extra calls stop the test immediately. Call `mock::verify` to
catch missing calls. Agua does not run this check automatically.

To check ordering across services, give the layers one `mock::Recorder`. Separate lists cannot tell you whether
a pause came before or after the next call. `mock::PauseLog` records pauses as `"pause N"` and rejects time reads.

```rust
service Queue { fn poll(id: Int) -> Bool }
layer Fake(steps: List<mock::Step<Int, Bool>>, used: Int) for Queue needs mock::History {
  fn poll(id: Int) -> Bool {
    mock::History.record("poll")
    let reply = mock::reply(steps, used, id)
    become used = used + 1
    reply
  }
}

test "wait between polls" {
  let steps = [mock::Step { call: 4, reply: false }, mock::Step { call: 4, reply: true }]
  provide mock::Recorder([]) {
    provide mock::PauseLog {
      provide Fake(steps, 0) {
        if !Queue.poll(4) { Clock.pause(5) }
        assert Queue.poll(4)
        mock::verify(Fake.steps, Fake.used)
      }
    }
    assert mock::Recorder.events == ["poll", "pause 5", "poll"]
  }
}
```

For several methods, use an enum for calls and keep arguments typed. If a missing value has a fallback, test a
present value equal to that fallback too. See [a scripted failure](../tests/mocks/services.agua).

### Selecting and reporting tests

`agua test examples/bank.agua --affected` lists the tests and contract searches that would run, with their source
locations. It checks the program but does not link or run the test executable or save results. An empty list means
there is nothing to rerun. A successful preview says nothing about whether the selected cases pass.

`agua test examples/bank.agua --explain` runs the search and prints `run` or `reuse` for each case before the usual
results. When only bodies changed, it shows edited items each selected case reaches, including indirect calls.
If declarations changed, Agua can still select cases without knowing which source edit to name.

Both flags use the [same cache](design.md#how-results-are-cached) as an ordinary run, not a Git diff. Use the same
`--runs N` for the preview and the run. Without cached passes, Agua selects everything. Failures always run again.

### JSON Lines for test tools

Add `--json` to write one JSON object per line on stdout. Read `event` to tell the records apart. Each case has a
`kind` (`test` or `contract`), `name` and `source` with `path`, `line` and `column` starting at one.

| Command | Events in order |
|---|---|
| `agua test examples/bank.agua --list --json` | One `case` per test or contract, including cached passes. No execution. |
| `agua test examples/bank.agua --affected --json` | One `selection` per case that would run. No execution. |
| `agua test examples/bank.agua --explain --json` | A `selection` for every case, then the normal JSON results. |
| `agua test examples/bank.agua --json` | One `result` per case, then a `summary` with `passed` and `failed` counts. |

`selection` is `run` or `reuse`. The `reason` is `cache_disabled`, `no_previous_results`, `no_matching_pass`,
`dependency_changed` or `matching_pass`. `changed_dependencies` lists reachable edits when Agua can identify them.

A `result` gives `status` (`passed` or `failed`), `cached` and `inputs`. The count includes the failing input, excludes
shrinking attempts and comes from the original run for a cached pass. A `failure` gives `message` and `at`, plus a
`counterexample` array for a minimized input. When the failure involves scheduling choices, `schedule` holds the
minimized draws. Comparison assertions include `operator`. For `==`, `actual` is the left
operand and `expected` the right. Other comparisons use `left` and `right`. Operands and arguments are strings in
Agua's display format, so even large integers keep their digits. Invalid UTF-8 is replaced with `�`.

An empty listing prints nothing. Running an empty suite returns 1 with `error: "nothing_to_test"` in the summary.
Test failures return 1. Usage and compilation errors return 2 with diagnostics on stderr. A missing summary on a run
means the run did not finish normally.

## Servers

A server is a program with `respond` instead of `main`. It is a function like any other, so tests call it and
`agua test` searches its contracts, without a network.

```rust
fn respond(request: Request) -> Response {
  if request.path == "/" {
    Response { status: 200, headers: [Header { name: "content-type", value: "text/plain" }], body: "hello" }
  } else {
    Response { status: 404, headers: [], body: "" }
  }
}
```

A `Request` has a `method`, `path`, `query`, `headers` and `body`. The `path` is as the browser sent it, so special
characters are still encoded. A `Response` has a `status` from 200 to 599, `headers` and a `body`. A `Header` has a `name`
and a `value` on one line each.

`agua build FILE --worker -o FOLDER` writes a Cloudflare Worker, which `npx wrangler deploy` in that folder puts online. Each
request runs on its own with fresh memory. What `respond` prints with `Console` goes to the Worker's log. A trap goes there
too, and the visitor gets status 500. `Clock.now_ms()` and `Clock.monotonic_ms()` work, but time may stand still between
I/O events. Compare monotonic readings only within one request. `Process.variable` reads the settings and secrets of the
Worker that are texts, but there are no files and no other programs. [`site`](../site) is a small example, and
[`registry`](../registry) one that uses everything below.

A request of more than 16 MiB gets the answer 413 before the program runs.

### Databases, files, email and other servers

The module `worker` is part of Agua. A server that declares its services in `needs` can use them, and each call waits for its
answer while other requests go on:

| Service | Operations | Name in `wrangler.jsonc` |
|---|---|---|
| `worker::Database` | `query(sql, values) -> List<List<worker::Value>>`, `change(statements)` | `DATABASE`, a D1 database |
| `worker::Bucket` | `read(key) -> Option<Bytes>`, `write(key, data)`, `create(key, data) -> Bool`, `remove(key)`, `list(prefix, after) -> List<Str>` | `BUCKET`, an R2 bucket |
| `worker::Http` | `send(call) -> Response` | |
| `worker::Email` | `send(message)` | `EMAIL`, Cloudflare's Email Service |
| `worker::Limiter` | `allow(key, cost) -> Bool` | `LIMITER`, a rate limit |
| `worker::Crypto` | `random(count) -> Bytes`, `sha256(data) -> Bytes`, `verify(key, data, signature) -> Bool` | |

```rust
fn title(id: Int) -> Option<worker::Value> needs worker::Database fails worker::Problem {
  let rows = worker::Database.query("SELECT title FROM posts WHERE id = ?", [worker::Number(id)])?
  if rows == [] { None } else { rows[0].get(0) }
}
```

- All of them have `fails worker::Problem`, except `random` and `sha256`. The problem is `Conflict(message)` when a rule of
  the database refuses a change, such as `UNIQUE`, and `Failed(message)` otherwise.
- A `worker::Value` is `Null`, `Number(Int)`, `Text(Str)` or `Data(Bytes)`. The D1 adapter still accepts only whole
  numbers within the safe integer range. Other numbers fail instead of rounding.
- `Database.change` makes all of its changes or none. `Bucket.create` writes only if the key is new, and says whether it did.
- `Bucket.list` returns some of the keys after `after`. Ask again with the last one until the list is empty.
- `Http.send` does not follow redirects.
- `Limiter.allow` says whether `key` has something left of its share, and then takes `cost` from it. `wrangler.jsonc` says how
  much each key gets in a minute. Cloudflare counts in each of its locations and not exactly.
- `Crypto.random` gives bytes that nobody can guess, for tokens and sessions. `digest` is no replacement for `sha256`.
- `Crypto.verify` takes a `worker::Rsa(modulus, exponent)`, `worker::P256(x, y)` or `worker::Ed25519(x)`, which are the keys of
  `RS256`, `ES256` and `EdDSA`. A wrong signature is `false`. What cannot be a key is `Failed`, and so is an RSA key below
  2048 bits. `verify` checks a signature and nothing else, so who a token is for and when it ends is up to you.

`worker::to_base64url` and `worker::from_base64url` turn bytes into the text that tokens, passkeys and their keys use, and back.
Passkeys send signatures of `P256` in another form, which `worker::from_der` turns into the one for `verify`. They need no
service, and the last two return `None` for anything that is not in that form.

The first `--worker` build writes the names into `wrangler.jsonc`. Later ones leave that file alone and say what it lacks.
Native programs do not have these services. A test uses a `layer` of its own, as for any other service, and
`npx wrangler dev` runs the Worker with a local database, bucket and mailbox.

## Views

The module `ui` describes a screen as a value, finds out where everything is and what a touch does, and draws an image of it.
On a Mac it also shows it in a [window](#windows). A program that does not mention `ui::` does not contain it.

```rust
enum Msg { Add, Reset }

fn view(count: Int) -> ui::View<Msg> {
  ui::Column(8, [ui::Text("Count ${count}"), ui::Row(4, [ui::Button("Add", Add), ui::Button("Reset", Reset)])])
}

test "Add sends its message" {
  let screen = ui::Screen { width: 320, height: 200, scale: 2 }
  assert ui::press(ui::lay_out(view(1), screen, None), "Add") == Some(Add)
}
```

| View | Shows |
|---|---|
| `Text(text)` | Text, which breaks into lines where it has to |
| `Button(text, message)` | A button that sends the message |
| `Row(gap, views)`, `Column(gap, views)` | Views next to each other, centered on a line, or below each other from the left |
| `Box(look, view)` | A view with a `Look`: `pad`, `fill`, `edge`, `radius`, and the `ink` and `size` of the text in it |
| `Space` | Nothing. It takes the room that the others leave in its row or column |

- `ui::lay_out(view, screen, held)` returns a `Scene`. Its `parts` are the texts and buttons with their places, and its
  `shapes` are what to draw. Places are in points, and `scale` says how many pixels a point has in each direction.
- `ui::press(scene, "Add")` returns what that button sends, or `None` if nobody could press it, as when it is off the screen.
- `ui::touched(scene, held, touch)` takes one `Down(x, y)`, `Up(x, y)` or `Cancel`. It returns what that sends, and which
  button is `held`, for the next touch and the next `lay_out`.
- `ui::draw(scene)` returns an `Image`, with the same bytes on every system. `ui::row(image, y)` has three bytes for each
  pixel. The only font is `6x13`, which has the characters of ASCII and shows a box for all others.

### Windows

A program that has no `main` but these three functions runs in a window:

```rust
struct State { count: Int }
enum Msg { Add }

fn start() -> State { State { count: 0 } }
fn view(state: State) -> ui::View<Msg> { ui::Button("Count ${state.count}", Add) }
fn update(state: State, message: Msg) -> State { State { count: state.count + 1 } }
```

`start` is the first state, `view` shows a state, and `update` makes the next one from the message of a button. The program ends
when the window closes. [`examples/counter`](../examples/counter) is a whole one. `agua dev` loads edits while the window is
open, and keeps the state.

- **Only macOS has windows so far.** Elsewhere such a program does not build, while `agua check` and `agua test` work.
- **`view` and `update` cannot need services**, so a window cannot read a file or wait for a server yet.
- There is no keyboard, no scrolling, nothing for a screen reader, and only the font `6x13`. While someone drags the edge of a
  window, it shows what it had until they let go.

## Built-in functions

| On | Functions |
|---|---|
| Lists | `len`, `push`, `set(index, x)`, `get(index) -> Option`, `contains`, `reverse`, `join(separator)` |
| Text | `chars`, `split(separator)`, `trim`, `parse_int -> Option<Int>`, `starts_with`, `ends_with` |
| Text, by byte | `size`, `byte(index)`, `slice(from, to)`, `has_at(index, part)`, `find_text(part, from) -> Option<Int>`, `scan_ascii(stops, from) -> Int` |
| Maps | `put(key, value)`, `lookup(key) -> Option`, `has(key)`, `keys` |
| Options | `or(default)` |
| Bytes | `push_bytes(value, width)`, `set_bytes(index, value, width)`, `push_text`, `push_all`, `byte_count`, `byte_at(index)`, `number_at(index, width)`, `copy_bytes(from, to)`, `copy_text(from, to)`, `digest(seed) -> Int` |
| Bits of an `Int` | `bit_and`, `bit_or`, `bit_xor`, `shift_left`, `shift_right`, which fills with zeros |

`text.scan_ascii(stops, from)` returns the first byte index at or after `from` where the byte is in `stops` or outside
printable ASCII (32 through 126). If none matches, it returns `text.size()`. The starting byte can be anywhere from
zero through `text.size()` inclusive. Other positions trap. The scan does not validate UTF-8.

Numbers in `Bytes` are written lowest byte first, `width` bytes wide. `digest` tells different data apart, but does not
resist someone who looks for two that match.
