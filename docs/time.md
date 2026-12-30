# Time zones

Only `Clock` reads the system. The [time gota](language.md#dates-and-times) does calendar arithmetic and
handles fixed offsets. Add the separate [tzdata gota](../packages/tzdata) for names like `Europe/Madrid`.
That keeps the tables out of programs that just need timestamps. A locked copy gives the same results on
every host, even when the host has no time zone files. Neither gota infers the user's location.

Put both paths in `gotas.txt` as in [the tests](../tests/dates/gotas.txt), adjusting them relative to your
program. Load a zone once and reuse it. Names are case sensitive. An unknown name fails with a `Str`.

```rust
fn main() needs Console fails Str {
  let z = tzdata::zone("Europe/Madrid")?
  let t = time::parse("2024-10-27T01:30:00Z")?
  let offset = tzdata::offset_seconds(z, t.seconds)
  if offset % 60 != 0 { fail "RFC 3339 cannot express this historical offset" }
  Console.print(time::format(t, offset / 60)?) // 2024-10-27T02:30:00+01:00

  let local = time::local_time(time::date(2024, 10, 27)?, 2, 30, 0, 0)?
  let wall = time::at(local, 0)?
  let choices = tzdata::resolve(z, wall.seconds)?
  Console.print("${choices}") // [1729989000, 1729992600]
}
```

`resolve` takes the local clock reading encoded as if it were UTC, in years 0000 through 9999. It returns
Unix seconds in chronological order. A skipped time has no answer, an ordinary time has one, and a repeated
time has two. Let the caller choose. Keep `wall.nanos` when constructing the chosen `time::Timestamp`.
Offsets are seconds east of UTC, including historical offsets that are not whole minutes. To get local fields
in those cases, add the offset as a duration and call `time::local` with offset zero.

`tzdata::version()` reports the embedded IANA release, currently 2026f. Future dates follow that release's
predictions. Update the gota and lock again when rules change. These are IANA's default histories, without
optional `backzone` records or leap seconds. Before the first change the initial offset applies. From 2500
onward the 2100–2499 rules repeat every 400 years.

## Regenerating the tables

Start with fresh `build/tzsrc` and `build/tzdb` directories. The input is the public-domain IANA data.
The following uses Bash and glibc `zic` 2.39. Expand open-ended rules through 2501 so the generator can
read a full cycle without interpreting POSIX footer strings. The generator discards changes from 2500 on.

```bash
mkdir -p build/tzsrc
curl -fSsL https://data.iana.org/time-zones/releases/tzdata2026f.tar.gz -o build/tzdata.tar.gz
echo '01b4a91cec5167ed48c11e8ab78f2048cead78ce94b0cafcad0ae8c5a3044d3d  build/tzdata.tar.gz' | sha256sum -c -
tar -xzf build/tzdata.tar.gz -C build/tzsrc
cat build/tzsrc/{africa,antarctica,asia,australasia,europe,northamerica,southamerica,etcetera,backward} |
  sed -E '/^Rule[[:space:]]/s/[[:space:]]+max[[:space:]]+/ 2501 /' >build/zones.zi
zic -b fat -d build/tzdb build/zones.zi
find build/tzdb -type f -printf '%P\n' | LC_ALL=C sort >build/names
build/agua run tools/tzdata.agua
build/agua test packages/tzdata
build/agua test tests/dates
```
