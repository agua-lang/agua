# Processes

This is the plan for concurrency. Only `parallel for` is implemented so far.

Agua takes its model from Erlang: isolated processes that own their state, exchange messages, and are restarted when they
crash. It changes what an agent would struggle with. In Erlang the types of messages are not checked, mailboxes grow
without limit, two processes can wait for each other forever, and a race shows up only when the timing is right.

## A process is a layer that runs on its own

A layer already owns state, replaces it with `become`, and answers the operations of a service. A process adds a mailbox.

```rust
layer Ledger(balance: Int) for Bank {
  fn withdraw(amount: Int) -> Int fails BankError {
    if amount > balance { fail Overdrawn(amount - balance) }
    become balance = balance - amount
    balance
  }
}

provide process Ledger(100) {
  serve()
}
```

`provide process` starts it, and the end of the block stops it. Code that says `needs Bank` does not change, so a test can
provide the same layer without a process. The service is the protocol: its operations are the only messages, and the
compiler checks their types.

A process handles one message at a time, from start to end. There is no way to pick a message out of the middle of the
mailbox, so the order of handling is the order of arrival.

## What is safe, and why

| Danger | Why it cannot happen, or how it is contained |
|---|---|
| Data races | Values never change, and only its own process can read or replace a state |
| Deadlock between calls | Calls only go towards processes that started earlier, so they cannot form a circle |
| Unbounded mailboxes | Every mailbox has a limit; a full one delays a call and refuses a `send` |
| Leaked processes | A process ends with the block that started it |
| A crash that spreads | A trap ends the message being handled and leaves the state as it was before |
| Races in the logic | The compiler cannot rule them out; `agua test` searches the schedules for them |

**Calls and sends.** `Bank.withdraw(5)` waits for the answer. `send Bank.note("hi")` does not wait, and works for operations
that return nothing. A process may call only services that existed when it started. It may send to any address it was
given, including a newer process or itself. A `send` can fail with `Full`, and the sender must handle that as it handles
every failure. If it waited instead, two processes with full mailboxes could block each other.

This is stricter than Erlang, where any process may call any other. A reply to a newer process has to be a `send`. In
return, no program that compiles can end up with processes calling each other in a circle.

A call can still take forever if the code it calls does. Calls therefore have a deadline, and missing it is a trap.

**Crashes.** `become` takes effect when the handler returns. If it traps, the process drops the message and keeps its old
state, which still exists because values never change. The caller traps too, up to the first process that was not waiting
for an answer. Anything already done outside, such as a file that was written or a call another process completed, stays
done.

The old state may itself cause the crash. A process that keeps trapping restarts from its first state, and if that does not
help, it stops and the block that started it traps. This gives a supervision tree without separate supervisors: it is the
nesting of the blocks.

## Races are searched like contracts

In a test, all processes run on one thread, and a generated list of choices decides which message is handled next. That
list is an input like any other: a failing schedule is repeated exactly and shrunk to a short one. The clock is part of
the test too, so a deadline passes without waiting.

We tried this by hand with today's `agua test`. Two clerks share an account holding 10. Each asks for the balance, then
withdraws 10 if there was enough. With the order of their steps as a `List<Bool>`, the search reported:

```
counterexample: ([true, false, true, false])
assert end.balance >= 0
  left:  -10
```

Both clerks ask before either withdraws. When checking and withdrawing are one message, the test held for all 500 orders.
As with contracts, this is a search and not a proof.

## Parallel work without processes

A pure function gives the same result wherever it runs. `parallel for` spreads its passes over cores, and its result is
the same as if they had run in order. Processes are for state that lives over time, and `parallel for` is for speed.

## Hot reloading

Between two messages, nothing is running that depends on the old code. The runtime swaps the code there, carries the state
over by field name, and checks each `where` first. [Hot reloading](reloading.md) has the details.

## Decisions still to test

- **Reference counts are not atomic**, so a message is copied when it moves to a process on another core. Constants are
  shared. We have to measure this against atomic counts, which would slow down every program.
- **Many processes of one kind**, such as one per chat room, need addresses with keys. They may send to each other but not
  call each other, which keeps the rule about circles simple.
- **How to stop a handler that never ends.** Every function entry and loop pass already runs a check for stack depth; the
  same check can hand over to another process.
