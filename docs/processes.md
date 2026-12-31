# Processes

A process is a layer with a bounded mailbox. Only its handlers can read and replace its state. The service
defines the messages, so the compiler checks arguments, replies and failures just as it does for an ordinary layer.

```rust
service Audit {
  fn record(text: Str)
  fn entries() -> List<Str>
}

layer Log(lines: List<Str>) for Audit {
  fn record(text: Str) { become lines = lines.push(text) }
  fn entries() -> List<Str> { lines }
}

fn main() fails SendError {
  provide process Log([]) capacity 32 {
    send Audit.record("opened")?
    assert Audit.entries() == ["opened"]
  }
}
```

## A call waits behind earlier messages

`send` returns as soon as the mailbox accepts the message. Only an operation with no result and no `fails` can
be sent. `capacity` counts waiting messages, excluding the one being handled. A full mailbox refuses a send with
`MailboxFull`. A closed one returns `MailboxClosed`. These are the two cases of `SendError`.

An ordinary call waits for earlier messages and then runs its handler. No later sender can take its place.
It returns the operation's declared result or failure. A declared failure does not restart a process.

A helper can declare `needs Audit` and use either form. If its caller supplies an ordinary layer, a call works
as usual and a send returns `MailboxClosed`. The checker rejects a send to a visibly ordinary provider.

To call an older process from a handler, declare the dependency on the layer:

```rust
service Forward { fn write(text: Str) }
layer Relay for Forward needs Audit {
  fn write(text: Str) { Audit.record(text) }
}
```

Provide `Relay` as a process inside the block providing `Audit` as a process. The relay keeps that binding even
if another `Log` shadows it later. Handlers cannot call their own service, capture ordinary layer state or start a
new process. Calls through helpers still require the same services. This keeps the chain of waits acyclic.

## Leaving a block drains its mailbox

Normal exit waits for accepted work. Passing a failure out of the block discards pending work. The providing
block can also write `cancel Audit` to close that process and all processes nested inside it. Cancellation needs no
mailbox space. Repeating it does nothing. Calling a cancelled process traps because the service has no reply to give.
Neither cancellation nor a restart undoes an operation that another process completed.

## Restart only state you can afford to lose

By default a trap stops the program, or fails the current test attempt. For disposable state the owner can write
`provide process Log([]) capacity 32 restarts 2 steps 1000 deadline 5000 { ... }`.

- `restarts 2` lets two **queued** handlers trap over the lifetime of the block. Each time, the process drops that
  message, restores its initial fields and keeps the rest of its queue in order. A third trap escapes. A synchronous
  handler's trap always escapes to the waiting caller.
- `steps 1000` limits each handler to 1,000 function entries and loop passes. The default is 1,000,000.
- `deadline 5000` limits a synchronous call to 5,000 steps, including earlier queued work and nested calls. The
  earliest active deadline wins. Expiry traps the caller even if the receiver has restarts left. By default there is
  no additional call deadline.

Write options in that order. Limits are positive integer literals up to 2,147,483,647, except that `restarts` may
also be zero. Steps are a virtual clock. They cannot interrupt a blocking system operation.

## One owner runs the handlers

Native builds share the async runtime's owner. It rotates between runnable mailboxes at message boundaries,
checks for work every 256 owner steps, and runs queued work before sleeping in `Async.ready`. Neither an idle
process nor a queued message takes a file ticket. The owner cannot cancel a handler in mid-instruction.
While a process scope is active, `parallel for` runs on the owner so that worker timing cannot change step
limits or mailbox order. Run pure loops outside the scope to use multiple cores. Process layers do not yet
support WebAssembly or live reload.

`agua test` varies the choice between ready mailboxes and shrinks those choices with the input. A failure reports
the schedule draws. Each attempt leaves its providers before the next one starts. This searches for counterexamples;
`agua prove` does not prove mailbox order or model handler state.

[The process tests](../tests/processes.agua) adapt bounded channels and deterministic tasks from Blood (6455fa3),
Rust 1.101.0's `mpsc_sync` and scoped threads, Tokio 1.55.1's `sync_mpsc` and `task_join_set`, and Erlang/OTP
28.5.0.11's `gen_server` and `supervisor` cases. Agua has no detached sender handles, multiple receivers,
zero-capacity rendezvous or externally delivered late replies. Tests for those interfaces do not apply.
