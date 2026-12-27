# The registry of gotas

[`registry`](../registry) is a server in Agua for Cloudflare Workers. It is not online yet.

A pipeline can only **offer** a release. It becomes public when its owner confirms it with a passkey, and from then on it
never changes. There are no publishing tokens, so none can be stolen.

## Publishing

1. Sign in with GitHub and make a passkey. The account gets the name of the GitHub account.
2. Trust a pipeline: a repository and a workflow file on GitHub or GitLab. This creates the gota.
3. The pipeline sends the package with its OIDC token, whose audience is the address of the registry:
   `POST /offer/OWNER/NAME/VERSION`.
4. The owner gets an email, reads what changed since the last version and publishes it.

GitHub alone lets nobody change anything. Each change needs a passkey, which signs a number that belongs to that one change.
So neither a stolen cookie nor a stolen GitHub account can publish or trust a pipeline.

## What an offer has to be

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
| `/versions/OWNER/NAME` | One line for each version, the newest first: version, `sha256-` and hash, `public` or `withdrawn`, the time it became public, and why it was withdrawn |
| `/files/HASH` | The package. Offered ones are not there |
| `/log?after=NUMBER` | Up to 1000 entries: number, hash and entry |

A withdrawn version keeps its file, so that programs with it in `gotas.lock` still build.

The log holds every trusted pipeline, release and withdrawal. The hash of an entry is the SHA-256 of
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

`tests/registry.mjs` plays visitors, pipelines and attackers against it.
