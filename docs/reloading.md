# Hot reloading

`agua dev FILE` will keep a program running and load each edit into it. **None of this is built yet.** The aim is the
feedback of Clojure, without the ways in which a Clojure program and its source drift apart.

## What others do

| | How new code is reached | What goes wrong |
|---|---|---|
| Clojure | Every call reads the function from a var | A kept function value stays old, deleted functions live on, old records break, and nothing checks callers |
| Erlang | Calls that name the module go to its newest version | Processes that still run the version before last are killed, and nobody checks the code that converts state |
| Zig | Writes the new function elsewhere and puts a jump over the old one | It picks no safe moment and leaves state alone |
| Dart | Swaps classes and carries fields over by name | Ignores a changed field type, and `main` and initial values do not run again |

## Two kinds of edits

The compiler already knows which kind an edit is, because the build cache asks the same question: did any declaration
change?

**Only bodies changed: load at once.** Every signature, type and contract is what it was, so old and new functions can call
each other safely, and there is no need to wait. All functions of one edit switch together.

- Calls that are already running finish with the old code. Calls that start later get the new code.
- A function that ends by calling itself gets the new code at its next pass. That is how a main loop picks up edits. A
  `for` loop finishes with the old code.
- A layer keeps its state, since its type is the same.

**A declaration changed: wait for a safe moment.** A changed struct can be in any variable, so no function that uses it may be
running. Between two messages of a [process](processes.md), nothing is. Then the state moves:

- A field that kept its name and type carries over. A new field needs a default or a function that makes it from the
  old state, and the edit is refused without one.
- Each `where` is checked on the new state first. Values never change, so the old state is still there if a check
  fails, and the program goes on as before.

Until processes exist, such an edit starts the program again, and says so.

**An edit that does not check is never loaded.** The old code keeps running.

## How it works

- **A table of functions, only in programs that `agua dev` starts.** Calls go through it, so replacing a function means
  writing one address. Released programs keep their direct calls and pay nothing.
- **The compiler stays in memory** and puts new code into memory it shares with the program. It needs no debugger rights and
  never writes over code that is running.
- **Only edited functions are compiled.** A cached unit does not contain what it calls, only the names, so it fits
  into a running program as it is.

This also makes building faster. Of the 13 ms that a build takes after an edit to the compiler, about 8 go to reading and
parsing files, declaring what is in them, and writing the cache. A compiler that stays in memory has most of that already.

## What an agent sees

One line for each edit, which says what happened to the running program:

```
loaded     total, Ledger.withdraw
refused    bank.agua:12:3: `total` returns `Int`, not `Str`; the old code is still running
restarted  the struct `Account` changed
```

## The first version

Linux, programs without processes, and body edits. A changed declaration restarts the program.

**Done when** saving a change to one function shows its effect in under 10 ms in a program the size of the compiler, and a
test that makes random edits finds that a reloaded program behaves like one started with the new code and the same state.

## What we decided against

- **Loading whole modules**, as Clojure and Erlang do. It throws away what the compiler knows about each function.
- **Waiting for a safe moment on every edit.** Edits to bodies do not need it, and a program busy in a long loop would seem
  to ignore them.
- **Jumps over old functions**, as Zig does. They need code that can be written while it runs, and other instructions for
  every processor.
