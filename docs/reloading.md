# Hot reloading

`agua dev FILE` keeps a program running and loads each edit into it. `agua eval FILE EXPRESSION` prints a value from inside
it. The aim is the feedback of Clojure, without the ways in which a Clojure program and its source drift apart. It works on
Linux so far.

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

## Looking inside, like a REPL

`agua eval FILE 'EXPRESSION'` runs an expression inside the running program and prints its value. It is checked first, as if
it stood in the source, and can use every function and every service that is in place at that moment. With a layer `Ledger`
running, `agua eval bank.agua 'Bank.balance()'` prints the balance it holds now. An expression can also change that state.
If it traps, only the expression ends.

## How it works

- **Entries exist only in programs that `agua dev` starts.** The linker adds them. Released programs keep their direct calls
  and pay nothing.
- **An edit makes a complete new image of the program**, next to the older ones in memory. Images only share the globals and
  the entries. That keeps the linker simple, and an image of a small program is a few kilobytes.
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
- **Conversions of generic types**, and conversions that the author writes.
- **Old images stay in memory** until the program ends.
- **macOS**, which needs a native backend first.

## What we decided against

- **Loading whole modules**, as Clojure and Erlang do. It throws away what the compiler knows about each function.
- **Starting again when a declaration changes**, or waiting until nothing uses the old one. The first loses the state that
  reloading is meant to keep, and the second may never come.
- **Jumps over old functions**, as Zig does. They need code that can be written while it runs, and other instructions for
  every processor.
