# The registry of gotas

[`registry`](../registry) is a server in Agua for Cloudflare Workers. It is a part of
https://agua-lang.org: one Worker serves [the site](../site) and the registry, which is under `/gotas`.

A pipeline can only **offer** a release. It becomes public when a member of its organization confirms it with a passkey, and
from then on it never changes. There are no publishing tokens, so none can be stolen.

## Publishing

1. Sign in with GitHub.
2. Create an organization, which also makes your first passkey. Every gota belongs to one, as in `agua-lang/tzdata`. You
   choose its name, and whoever comes first gets it. So a name does not show who is behind it: the page of a gota says which
   repository it comes from. A name that differs from another one only in its hyphens is refused.
3. Trust a pipeline: a repository and a workflow file on GitHub or GitLab. This creates the gota.
4. The pipeline [offers a version](#from-a-pipeline) with `agua offer`.
5. The members get an email, and one of them reads what changed since the last version and publishes it.

GitHub alone lets nobody change what is published. Each change needs a passkey, which signs a number that belongs to that one change.
So neither a stolen cookie nor a stolen GitHub account can publish or trust a pipeline.

Every member of an organization can publish, trust pipelines, and add or remove members. The others hear of each change by
email. The last member cannot be removed.

## Losing every passkey

Someone who has none of their passkeys any more signs in with GitHub and makes a new one. It counts for nothing yet:

- The registry writes to this person and to every member of their organizations at once.
- After seven days the new passkey can replace all others. That ends their other sessions and is written into the log.
- Until then, anyone signed in to the account can stop it, and any use of an old passkey stops it too.
- A new passkey that nobody puts to use within another 30 days is dropped.

So whoever takes over a GitHub account needs a week in which neither its owner nor anyone in the same organizations reads
their email. The others can remove that person from the organization in the meantime.

## Withdrawing and blocking

A member **withdraws** a version that nobody should start to use. Programs that have it in `gotas.lock` still build.

A version that does harm can be **blocked**. Nobody can download it any more, not even for a program that has it in
`gotas.lock`, and `agua lock` refuses it. Files that are on a machine already stay there. Only members of the organization
in the setting `KEEPERS` can block, each with a passkey. It cannot be undone, and it is in the log like everything else.

## Limits

| What | At most |
|---|---|
| Offers of one gota that wait | 5 |
| New offers of one organization in a day | 50 |
| New organizations of one person in a day | 5 |
| Things that one person starts to confirm in a day | 200 |
| Requests from one address in a minute | 600, where an offer counts as 20 and a picture or a sign-in as 10 |
| One request | 16 MiB |

Days begin at midnight UTC. Cloudflare counts the minutes, separately in each of its locations and not exactly.

## From a pipeline

`agua offer FOLDER ORGANIZATION/NAME VERSION` checks that the gota compiles, then sends the files that a program would use:
its `.agua` files and what they embed. A gota cannot use other gotas yet. This works only in a pipeline.

On GitHub, `id-token: write` lets the job ask for a token:

```yaml
on:
  push:
    tags: ['*.*.*']
jobs:
  offer:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@v7
      - uses: jdx/mise-action@v5
        with:
          tool_versions: github:agua-lang/agua latest
      - run: agua test . && agua offer . agua-lang/web "$GITHUB_REF_NAME"
```

On GitLab, the job gets it in `AGUA_TOKEN`:

```yaml
offer:
  rules:
    - if: $CI_COMMIT_TAG
  id_tokens:
    AGUA_TOKEN:
      aud: https://agua-lang.org/gotas
  script:
    - agua test . && agua offer . agua-lang/web "$CI_COMMIT_TAG"
```

Neither has run on GitHub or GitLab yet.

## What an offer has to be

`agua offer` sends the package to `POST /gotas/offer/ORGANIZATION/NAME/VERSION`, with the token as `Authorization: Bearer TOKEN`. The
audience of the token is the address of the registry, as in `https://agua-lang.org/gotas`.

- **The token** is signed by GitHub or GitLab with RS256, is meant for this registry and has not expired.
- **The pipeline** is the trusted one: provider, repository and workflow file. From the first offer on, the repository's
  permanent number counts too, so that a new repository of the same name is not trusted.
- **Its start** was a push, a release or a person. Pull requests cannot offer anything.
- **The version** is three numbers and new. Offering the same files again changes nothing.
- **The package** is at most 2 MiB of text, with file names that work on every system and no characters that nobody can see.

A package has for each file its name and its text, each after its size in 8 bytes, lowest byte first, in the order of the
names. `agua lock` hashes exactly these bytes.

## For programs

| Address | Answer |
|---|---|
| `/gotas/versions/ORGANIZATION/NAME` | One line for each version, the newest first: version, `sha256-` and hash, `public`, `withdrawn` or `blocked`, the time it became public, and why it no longer is |
| `/gotas/files/ORGANIZATION/NAME/VERSION` | The package. Offered and blocked ones are not there |
| `/gotas/image/ORGANIZATION/NAME/VERSION.png` | The picture that other sites show next to a link to the gota |
| `/gotas/image/org/ORGANIZATION.png` | The picture for an organization |
| `/gotas/image/changelog/SLUG.png` | The same for an update in the [changelog](../site/changelog.agua) of the site |
| `/gotas/log?after=NUMBER` | Up to 1000 entries: number, hash and entry |

A withdrawn version keeps its file, so that programs with it in `gotas.lock` still build.

People read the pages `/@ORGANIZATION` and `/@ORGANIZATION/NAME`. `AGUA_REGISTRY` points `agua` to another registry, as in
`http://localhost:8787/gotas`.

A `GET` of a package counts as a download. The page of a gota shows those of today and the six days before.

The log holds every organization, trusted pipeline, release, withdrawal, blocked version and replaced passkey. The hash of an entry is the SHA-256 of
`NUMBER BEFORE ENTRY`, where `BEFORE` is the hash of the entry before it, or `-` for the first. Whoever keeps the last hash
notices if anything before it changes.

## Running it

```sh
agua build registry --worker -o build/registry
sh tools/assets.sh
cd build/registry
cp -r ../../registry/migrations migrations
npx wrangler d1 migrations apply registry --local
npx wrangler dev
```

The site is a gota of the registry that may use no services, so nothing in it can reach accounts or releases. After a change to
it, run `agua lock registry`.

`sh tools/assets.sh` uses `build/agua` and `jq` to build the files that Cloudflare serves before the Worker runs: the pages of
the guide from `docs/language.md`, the sitemap, the Wasm lexer, the compiler for the playground and the 1200×630 PNGs for shared
links. Run it again after changing `site/` too, since the guide names the style sheet by what is in it. Add each new public page
to `cards` in `site/preview.agua`, use its card in the page head, and add its path to `sitemap` in `site/guide.agua`. Organizations and packages come from the database, so the Worker draws those on request.

In changelog entries, wrap escaped Agua source in `<code class="language-agua">` inside a `<pre class="panel" tabindex="0">`
or inline. The text stays readable without JavaScript. Leave shell commands and output unmarked.

It needs these settings, for example in `.dev.vars`. Emails come from `gotas@` and the name of the server.

| Setting | What it is |
|---|---|
| `ORIGIN` | The address of the site, with `https://` and nothing after the name |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | An OAuth app on GitHub whose callback is `ORIGIN/gotas/signed-in` |
| `KEEPERS` | The organization in this registry whose members can block versions. Without it nobody can |

## Putting it online

[`deploy.yml`](../.github/workflows/deploy.yml) deploys every push to `main`, after the tests pass. Nobody deploys from their own
machine. It also runs the files in `registry/migrations` that the database has not seen, so a change to its tables is a new file there.

What it needs exists already, made by hand and only once. The token of the workflow cannot reach the files, so whoever steals it
cannot unlock them:

- On GitHub, an OAuth app that belongs to the organization `agua-lang`.
- On Cloudflare, a D1 database and an R2 bucket, both called `registry`. The bucket has a lock without end on `gotas/`, so nobody can
  delete or replace a file. Email Sending knows `agua-lang.org`.
- On GitHub, an environment `production` that only `main` can use:

| Name | Kind | What it is |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Secret | May write Workers Scripts and D1, and for `agua-lang.org` write Workers Routes and read the zone |
| `OAUTH_CLIENT_SECRET` | Secret | From the OAuth app |
| `OAUTH_CLIENT_ID` | Variable | From the OAuth app |
| `DATABASE_ID` | Variable | The number of the database |

Passkeys and tokens count for one address only, so `ORIGIN` must not change once someone has signed up. Create the
organization before you name it in `KEEPERS`: anyone can take a name that is still free, and would then look after the registry.

`tests/registry.mjs` plays visitors, pipelines and attackers against it, and runs the commands of `agua` with it.
