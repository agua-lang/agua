# Paths and asynchronous files

`paths` works on text. Pass `paths::Unix` or `paths::Windows` even when preparing paths for another machine.

| Expression | Result |
|---|---|
| `paths::join_path(paths::Windows, "C:", "notes")` | `"C:notes"` (relative to the current directory on C) |
| `paths::join_path(paths::Windows, "C:/work", "/notes")` | `"C:/notes"` |
| `paths::parent(paths::Unix, "notes")` | `Some("")` |
| `paths::parent(paths::Windows, "//host/share")` | `None` |
| `paths::extension(paths::Unix, "a.tar.gz")` | `Some("gz")` |
| `paths::extension(paths::Unix, ".env")` | `None` |
| `paths::normalize(paths::Windows, "C:/work/../notes")` | `"C:/notes"` |

A name with its own drive or share replaces the base. Joining an empty name adds a missing separator except after a
bare drive like `C:`. Parent and extension skip trailing separators and `.` components. Windows accepts both separators
except in verbatim paths starting with `\\?\`, where only `\` separates components. Normalization uses `/`, leaves
Windows device paths alone, removes `.` and cancels ordinary names against `..`. A relative path can keep leading `..`;
an empty result becomes `.`. Neither joining nor cleaning checks where a link leads. Do not use them to confine a path.

## Start work before waiting

`FileSystem.start` schedules a request on a native worker and returns a ticket. For example, this function lets two
metadata requests overlap. It collects both before propagating a failure so that neither ticket stays in the queue.

```agua
fn inspect(a: Str, b: Str) -> List<FileResult> needs FileSystem, Async fails AsyncError {
  let first = FileSystem.start(FileStat(a))?
  let second = FileSystem.start(FileStat(b)) catch { e => {
    let _ = finish(first)?
    fail e
  } }
  let left = finish(first) catch { e => {
    let _ = finish(second)?
    fail e
  } }
  [left, finish(second)?]
}

fn finish(ticket: Ticket) -> FileResult needs FileSystem, Async fails AsyncError {
  let _ = Async.ready([ticket], true)?
  match FileSystem.collect(ticket)? { Some(value) => value, None => trap("lost completion") }
}
```

Use `Async.ready([first, second], false)` to check without waiting, or `true` to sleep until either finishes.
You can mix file, [network](language.md#native-networking) and subprocess tickets in one list. Collect the result
with the service that started it, for example `FileSystem.collect`, `net::collect` for HTTP or `Subprocess.collect`.
`Async.ready` returns the first ready ticket in list order and leaves the result available. An empty list or any stale ticket
fails with `InvalidTicket`. `collect` returns `None` while pending. Collect each success or failure exactly once.
Tickets and handles belong to this runtime. Keep the values it gives you rather than constructing them from IDs.

| Request | Successful result |
|---|---|
| `FileStat(path)` | `FileMetadata(info)` with `is_directory`, `is_link`, `size` in bytes and `modified_ms` since the Unix epoch. A link reports its own metadata. |
| `MakeDirectory(path)` | `FileChanged`. The parent must exist and the new name must be free. |
| `RenameFile(from, to)` | `FileChanged`. The system can replace an existing file. There is no copy across volumes. |
| `ReadFolder(path)` | `FolderEntries(entries)`, in byte order of their names. Each has its `name` without the path and a `kind`: `EntryFile`, `EntryFolder`, `EntryLink` or `EntryOther`. A link is not followed, and Windows reparse points count as links. |
| `ResolvePath(path)` | `ResolvedPath(path)`, absolute and without links. The path must exist. |
| `OpenReader(path)` or `OpenWriter(path)` | `FileOpened(handle)`. A writer creates or truncates the file when opened. Use `Files.replace` for atomic replacement. |
| `ReadChunk(handle, limit)` | `FileChunk(bytes)` with up to `limit` bytes, or `FileEnd`. A short read alone does not mean EOF. |
| `WriteChunk(handle, bytes)` or `CloseFile(handle)` | `FileChanged`. A failed write can leave a prefix. Collect the close even after a read or write fails. |

## Find the files of a project

The module `walk` finds the files in a folder that its ignore files leave.

```agua
fn sources() -> List<Str> needs Async, Console, Files, FileSystem fails walk::Problem {
  let options = walk::Options { hidden: false, ignore_files: true, skip: ["*.snap", "/vendor/"], limit: 100000 }
  let found = walk::files("src", options)?
  for e in found.unread { Console.print_error("not read: ${e}") }
  found.files
}
```

`files` has the path of each regular file with the root in front, or without it if the root is `.`, in order of their bytes.
Links are neither listed nor followed, except a root that is a link. **Look at `unread`**: it has each folder and ignore file
that could not be read, so a list with something in `unread` may lack files or have too many.

With `ignore_files`, the walk leaves out `.git` and follows `.gitignore`, `.ignore` and, where `.git` is a folder,
`.git/info/exclude`. `.ignore` wins over `.gitignore`, which wins over `exclude`. Among files of one kind the deeper one
wins, and in one file the last line that matches. Inside a repository, the files of the folders around the root count
too, up to the one with `.git`. The Git rules of a repository end where another one starts inside it. Without a repository,
the ignore files in the root and below it still count.

Patterns mean what [Git's manual](https://git-scm.com/docs/gitignore) says. The walk never reads the ignore file in your
home folder, so it gives the same on each machine. Case always matters. An ignore file that is a link does not count.

`skip` has lines of the same kind for the root. They win over every file, so `"!keep.log"` brings back what an ignore
file leaves out. It cannot bring back `.git`, or a hidden file while `hidden` is false. The walk fails with:

- `BadPattern(line)` if a line of `skip` can never match. Lines in ignore files that cannot match do nothing, as in Git.
- `TooMany(limit)` if there are more files than `limit`.
- `NoRoot(error)` if the root cannot be read.
- `NotStarted(error)` if the system takes no requests, such as when other work holds all of the queue.

## Stop waiting after a while

`Timer.after(ms)` returns a ticket that gets ready once that many milliseconds have passed. Put it last, so that work
that has finished wins a tie:

```agua
// Runs a command for at most `ms` milliseconds. None says that it took longer and was stopped.
fn run_for(command: List<Str>, ms: Int) -> Option<SubprocessOutput> needs Subprocess, Timer, Async fails SubprocessError {
  let job = Subprocess.start([command], empty_bytes(), None)?
  let timer = Timer.after(ms) catch { e => trap("no timer: ${e}") }
  let first = Async.ready([job, timer], true) catch { e => trap("${e}") }
  if first == Some(timer) { Subprocess.cancel(job) catch { _ => Subprocess.stop(job) catch { _ => () } } }
  Timer.cancel(timer) catch { e => trap("${e}") }
  let _ = Async.ready([job], true) catch { e => trap("${e}") }
  Subprocess.collect(job) catch { JobCancelled => None, e => fail e }
}
```

A timeout only ends the wait. The work goes on until you stop or cancel it, and you still collect it. `Timer.collect`
returns `false` while the time has not passed. `true` uses up the ticket, and so does `Timer.cancel` at any time. A timer
takes one of the 64 shared tickets but no worker. Zero is ready at once. A negative time or one above 2,147,483,647 fails
with `InvalidRequest`. Timers use the same clock as `Clock.monotonic_ms()`.

## Run many programs

`batch::run(commands, width, timeout_ms)` runs each command, up to `width` at a time, and returns how each one ended, in the
order of the commands. Nothing that happens to one of them stops the others:

```agua
fn main() needs Async, Console, Subprocess, Timer {
  let commands = [["git", "--version"], ["sleep", "60"], ["no-such-program"]]
  for end in batch::run(commands, 8, 5000) {
    Console.print(match end {
      batch::Finished(out) => "ended with ${out.statuses[0]}"
      batch::TimedOut => "took too long"
      batch::NotRun(error) => "did not run: ${error}"
    })
  }
}
```

A program that the system cannot find counts as `Finished` with status 127, as with `Process.run`. `TimedOut` means that it took
longer than `timeout_ms` and was stopped, together with the programs that it started. Commands get no input. A program is not
finished while another one that it started still holds its output open.

Each program takes two of the 64 shared tickets, so at most 32 run at the same time even if `width` is larger. If other work
holds every ticket, a command ends as `NotRun(JobQueueFull)`.

## End in good order

`Signals.next([Interrupt, Terminate])` returns a ticket for the next of these signals, so a program can clean up before it
ends. Wait for it together with the work:

```agua
// Runs a command. None says that someone asked this program to end, and that the command was stopped.
fn run_until_asked(command: List<Str>) -> Option<SubprocessOutput> needs Subprocess, Signals, Async fails SubprocessError {
  let asked = Signals.next([Interrupt, Terminate]) catch { e => trap("no signals: ${e}") }
  let job = Subprocess.start([command], empty_bytes(), None) catch { e => {
    Signals.cancel(asked) catch { _ => () }
    fail e
  } }
  let first = Async.ready([job, asked], true) catch { e => trap("${e}") }
  if first == Some(asked) { Subprocess.cancel(job) catch { _ => Subprocess.stop(job) catch { _ => () } } } else { Signals.cancel(asked) catch { _ => () } }
  let _ = Async.ready([job], true) catch { e => trap("${e}") }
  Subprocess.collect(job) catch { JobCancelled => None, e => fail e }
}
```

| Signal | When it comes |
|---|---|
| `Interrupt` | Someone pressed Ctrl-C. |
| `Terminate` | Another program, such as a supervisor, asks this one to end. |
| `Hangup` | The terminal went away. |
| `Resume` | The program goes on after a pause. |
| `Resize` | The terminal has a new size. |

**A ticket takes one signal.** Without a ticket that wants it, a signal does what it does in any program: the first three end
it, and the others do nothing. So a second Ctrl-C ends a program that hangs while it cleans up. Ask again with
`next` to get another one. For `Resize`, ask again before you read the size, so that no change is missed. Cancel a ticket you no longer need, or it swallows the next signal.

Ask before the work starts, since a signal that comes earlier ends the program. Two tickets cannot want the same signal: the
second fails with `StreamBusy`. An empty list fails with `InvalidRequest`. `cancel` fails with `TooLate` if the signal
came already, and then you still collect it. Programs that this one starts do not inherit any of this, and while a ticket
wants a signal, it does not reach the children of `Subprocess`: stop them yourself. Windows and WebAssembly
have no signals, so `next` fails with `WorkerUnavailable` there.

## Limits and failures

The native runtime starts up to four file workers. A blocked system call occupies its worker. `cancel` prevents work
that a worker has yet to claim. Collect `Cancelled` when the worker reaches it. `TooLate` means you still need to
collect the actual outcome. No timeout interrupts a running call. `FileFailure(error)` carries a `FileError`.

- `QueueFull` means the runtime has no room. Collect completed tickets or close unused handles. There are 64 shared
  tickets, at most 16 uncollected file requests and 64 open or opening streams.
- One operation per handle can be outstanding. A second fails with `StreamBusy`. A completed close retires the handle
  even if the system reports an error. Cancelling a queued close leaves the handle open.
- `InvalidRequest` covers stale handles, the wrong direction, empty paths, embedded NULs, paths over 65,535 bytes,
  malformed UTF-8 on Windows, reads below one byte and chunks over 1 MiB. The system may impose shorter paths.
- `ReadFolder` returns a whole folder or fails; it never returns part of one. It is not a snapshot: a name that comes or
  goes meanwhile may be missing or present.
- `WorkerUnavailable` means a worker could not start or the target has no native filesystem workers, as on WebAssembly.
