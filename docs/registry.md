# The registry of gotas

[`registry`](../registry) is a server in Agua for Cloudflare Workers. It is not online yet.

A pipeline can only **offer** a release. It becomes public when a member of its organization confirms it with a passkey, and
from then on it never changes. There are no publishing tokens, so none can be stolen.

## Publishing

1. Sign in with GitHub and make a passkey.
2. Create an organization. Every gota belongs to one, as in `agua-lang/json`. Its name is yours on GitHub, or that of an
   organization you run there, so nobody can take the name of someone else.
3. Trust a pipeline: a repository and a workflow file on GitHub or GitLab. This creates the gota.
4. The pipeline [offers a version](#from-a-pipeline) with `agua offer`.
5. The members get an email, and one of them reads what changed since the last version and publishes it.

GitHub alone lets nobody change anything. Each change needs a passkey, which signs a number that belongs to that one change.
So neither a stolen cookie nor a stolen GitHub account can publish or trust a pipeline.

Every member of an organization can publish, trust pipelines, and add or remove members. The others hear of each change by
email. The last member cannot be removed.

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
      aud: https://gotas.agua-lang.org
  script:
    - agua test . && agua offer . agua-lang/web "$CI_COMMIT_TAG"
```

Neither has run on GitHub or GitLab yet, since the registry is not online.

## What an offer has to be

`agua offer` sends the package to `POST /offer/ORGANIZATION/NAME/VERSION`, with the token as `Authorization: Bearer TOKEN`. The
audience of the token is the address of the registry.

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
| `/versions/ORGANIZATION/NAME` | One line for each version, the newest first: version, `sha256-` and hash, `public` or `withdrawn`, the time it became public, and why it was withdrawn |
| `/files/ORGANIZATION/NAME/VERSION` | The package. Offered ones are not there |
| `/image/ORGANIZATION/NAME/VERSION.png` | The picture that other sites show next to a link to the gota |
| `/log?after=NUMBER` | Up to 1000 entries: number, hash and entry |

A withdrawn version keeps its file, so that programs with it in `gotas.lock` still build.

A `GET` of a package counts as a download. The page of a gota shows those of today and the six days before.

The log holds every organization, trusted pipeline, release and withdrawal. The hash of an entry is the SHA-256 of
`NUMBER BEFORE ENTRY`, where `BEFORE` is the hash of the entry before it, or `-` for the first. Whoever keeps the last hash
notices if anything before it changes.

## Running it

```sh
agua build registry --worker -o build/registry
cd build/registry
npx wrangler d1 execute registry --local --file ../../registry/schema.sql
npx wrangler dev
```

It needs three settings, for example in `.dev.vars`: `ORIGIN`, the address with `https://` and nothing after the name, and
`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` of an OAuth app on GitHub whose callback is `ORIGIN/signed-in`. Emails come from
`gotas@` and the name of the server.

`tests/registry.mjs` plays visitors, pipelines and attackers against it, and runs the commands of `agua` with it.
