# Hot reloading

`agua dev FILE` keeps a program running and loads each edit into it. `agua eval FILE EXPRESSION` prints a value from inside
it. The aim is the feedback of Clojure, without the ways in which a Clojure program and its source drift apart. It works on
Linux and macOS, and [Windows](#macos-and-windows) comes next.

```
$ agua dev shop.agua
loaded     show
loaded     Item, serve
refused    the old code keeps running
error[unknown_name]: there is no `summ` here
still old  `Drawer`: `name` is new, and `Str` has no empty value to start with; `Option` has
```

## What others do

| | How new code is reached | What goes wrong |
|---|---|---|
| Clojure | Every call reads the function from a var | A kept function value stays old, deleted functions live on, old records break, and nothing checks callers |
| Erlang | Calls that name the module go to its newest version | Processes that still run the version before last are killed, and nobody checks the code that converts state |
| Zig | Writes the new function elsewhere and puts a jump over the old one | It picks no safe moment and leaves state alone |
| Dart | Swaps classes and carries fields over by name | Ignores a changed field type, and `main` and initial values do not run again |

## Every edit loads at once

A Clojure program stays alive while its author changes anything about it. Agua should too, so no edit starts the program
again. What makes this safe is that a function is known by more than its name:

**The identity of a function** is its name together with everything its declaration depends on: its own signature and
contracts, and the declarations of all types in them. The build cache already computes this. Every identity has one entry,
and all calls go through entries.

- **The identity stayed the same**, as it does for an edit to a body. The entry now leads to the new code. Old and new
  functions agree about every value they exchange, so they can call each other.
- **The identity changed**, because a signature or a type did. The new function gets an entry of its own, and everything that
  calls it is compiled again to use that. Code that is still running keeps calling the old entry, so it never meets a
  value it does not understand.

Calls that are running finish with the code they started with. A function that ends by calling itself goes through its
entry at every pass, so a main loop picks up edits. A `for` loop finishes with the old code.

**An edit that does not check is never loaded.** The old code keeps running.

## State moves to new types

A main loop holds its state in its parameters. If their type changes, the loop would keep running the old code. So the old
entry then leads to an adapter, which converts the arguments and goes on in the new function:

- A field or variant that kept its name carries over, and what is inside it is converted in the same way.
- A new field starts as `None`, `[]` or an empty map. If its type has no such value, the compiler says which field is
  missing one, and the loop stays with the old code until the next edit.
- Each `where` and `requires` is checked on the new values. If one is broken, the program stops, as it does anywhere else.

An adapter is Agua code that the compiler writes and then checks like the rest of the program. It needs the function to
return the same type as before, since the old caller still waits for that, and services that did not change.

A layer in place gets the same treatment: its state is converted, and a new layer takes over from the old one. The block
that provides it still sees the old state when it reads that directly, and an operation that is running finishes on the
old one.

## Telling the program

New code runs the next time it is called, so a web server answers its next request with it and needs to do nothing. What is
already on a screen, in a cache or in a browser stays old until something makes it again. For that a program can ask the
service `Edits`:

```rust
fn show(state: State, seen: Int) needs Edits, View {
  View.draw(state)
  match Edits.next(seen) {
    Some(now) => show(state, now)
    None => ()
  }
}
```

- **It is a number and not an event**, so nobody can miss an edit. If one loads while `draw` runs, `next` returns at once.
  Several parts of a program can each remember the number they saw, and a cache can make it part of its key.
- **It only knows about edits.** It says nothing about input, screens or requests, so any kind of program can use it.
- **The new state comes first.** Layers in place have moved to their new types before the number changes. An edit that was
  refused does not count, and neither does `agua eval`.
- **Whoever waits finishes in the code it had**, and calls the new code from there.
- **Released programs keep the same meaning.** No edit can come, so `next` is `None` and the loop ends. A program that does
  not use `Edits` is the same to the byte as before.
- **Tests can provide a layer for it**, like for every service.

| | How a program hears of new code | What we do differently |
|---|---|---|
| [ClojureScript](https://shadow-cljs.github.io/docs/UsersGuide.html#_lifecycle_hooks) | The tool calls functions marked `:dev/after-load`, which usually draw again | No code runs behind the program's back |
| [Clojure](https://github.com/clojure/tools.namespace) | `refresh` calls the function named in `:after`. Ring's `wrap-reload` loads changed files before each request | The same for requests, without a wrapper |
| [Erlang](https://www.erlang.org/doc/apps/stdlib/sys.html) | A release upgrade suspends a process and calls its `code_change` to convert the state | The compiler writes the conversion |
| [Phoenix](https://github.com/phoenixframework/phoenix_live_reload) | A message over a WebSocket makes the browser load the page again | A web framework can build this on `Edits` |

A program can wait for one thing at a time, so one that waits for a line of input does not hear of an edit until the line
comes. [Processes](processes.md) will solve this for every kind of input: one process waits for edits and sends a message
to the one that draws. On phones and in browsers the system calls the program, so there the part that loads the code can
ask for a new drawing, with the same number.

## Looking inside, like a REPL

`agua eval FILE 'EXPRESSION'` runs an expression inside the running program and prints its value. It is checked first, as if
it stood in the source, and can use every function and every service that is in place at that moment. With a layer `Ledger`
running, `agua eval bank.agua 'Bank.balance()'` prints the balance it holds now. An expression can also change that state.
If it traps, only the expression ends.

## How it works

- **Entries exist only in programs that `agua dev` starts.** The linker adds them. Released programs keep their direct calls
  and pay nothing.
- **An edit makes a complete new image of the program**, next to the older ones in memory. Images only share the globals and
  the entries. An entry is an address next to the globals, and code jumps to whatever it says. So code never has to
  change, and an image works wherever there is room for it. That keeps the linker simple, and an image of a small program is a few kilobytes.
- **The program loads it itself**, at the next pass of a function that calls itself, or while it waits for input. It needs
  no debugger rights and never writes over code that is running.

From saving a file to its effect, median on 16 x86-64 cores:

| Program | Edited body | Changed type | `agua eval` |
|---|---|---|---|
| 15 lines | 12 ms | 15 ms | 14 ms |
| The size of the compiler | 35 ms | 140 ms | 76 ms |

About 5 ms of that is the wait until `agua dev` looks at the files again, which it does every 10 ms.

## What is missing

- **Faster edits in large programs.** All files are read and parsed again for each edit. The aim is 10 ms.
- **Old code that is still running stays old** in a `for` loop, in a function that calls itself with more than 8 parameters
  or with an `ensures`, and in a caller that waits for a loop to end.
- **Waiting for an edit and for something else** at the same time, which needs processes.
- **Conversions of generic types**, and conversions that the author writes.
- **Old images stay in memory** until the program ends.
- **Windows**, as the next part says.

## macOS and Windows

`agua dev` and `agua eval` do the same on Linux and macOS, and should on Windows. How entries, identities and conversions work does
not depend on the system. What does is how a program gets new code into memory, and how `agua dev` starts and watches it:

| | Linux | macOS | Windows |
|---|---|---|---|
| Memory for new code | Maps the image's file, fills in its addresses, then makes it executable | Never both at once on Apple silicon: write first, then make it executable | The same, with `VirtualAlloc` and `VirtualProtect` |
| Before new code runs | Nothing | Clear the instruction cache | Clear the instruction cache |
| Where code is | The system picks for images; the program itself is below 4 GB | The system picks, above 4 GB | The system picks on ARM64, and can on x86-64 |
| Word that announces an image | A page in a shared file | The same | A named file mapping |
| Waiting for input or an image | `ppoll` | `select`, since `poll` never says that a named pipe has ended | Waits differently for a console and for a pipe |
| Starting and watching the program | `clone`, `waitid`, `kill` | The same, through the system library | `CreateProcess` and what it returns |

So most of the work was to stop relying on what only Linux allows. The first three steps did that on Linux:

1. **Keep addresses apart from code.** Done: no memory of a running program is both writable and executable.
2. **Let code run at any address.** Done for images: their code counts from where it is, and the program fills in the
   addresses in their constants when it loads them. The same code for ARM64 runs on macOS. Released programs for Linux
   keep fixed addresses, since that makes them smaller on x86-64.
3. **Start and watch programs without a shell.** Done, with new operations in `Process`, `Clock` and `Files`.
4. **macOS**, together with its native backend. Done: the whole test suite passes on macOS 27.
5. **Windows**, together with its native backend. Edits load under Wine; Windows itself comes next.

A new backend is only done when `agua dev` works on it. The reloading checks in `tests/run.agua` then run on every system
that we release for. The checks themselves still start programs through a shell, which has to change for Windows.

This is only about development. Released programs have no entries and never load code, so a program that Apple has to
approve needs no permission for it. Phones do not allow it either, so there we reload WebAssembly while developing, as the
[roadmap](roadmap.md#5-the-web-and-phones) says.

We have only tried reloading under Wine so far. The Windows column comes from what
[Microsoft](https://learn.microsoft.com/en-us/windows/win32/api/memoryapi/nf-memoryapi-virtualalloc) documents and from that.
In a Windows console, an edit waits while someone types a line, until they press Enter.

## What we decided against

- **Loading whole modules**, as Clojure and Erlang do. It throws away what the compiler knows about each function.
- **Starting again when a declaration changes**, or waiting until nothing uses the old one. The first loses the state that
  reloading is meant to keep, and the second may never come.
- **Jumps over old functions**, as Zig does. They need code that can be written while it runs, and other instructions for
  every processor.
