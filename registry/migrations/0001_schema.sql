-- The tables of the registry. What must never change is refused here too, not only by the program.

CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  github INTEGER NOT NULL UNIQUE, -- the number that GitHub never gives to anyone else
  name TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  created INTEGER NOT NULL
);

CREATE TABLE passkeys (
  id BLOB PRIMARY KEY,
  account INTEGER NOT NULL REFERENCES accounts (id),
  kind TEXT NOT NULL,
  a BLOB NOT NULL, -- x of P256, or the modulus of an RSA key
  b BLOB NOT NULL, -- y, or the exponent
  created INTEGER NOT NULL
);

-- New passkeys of people who lost all of theirs. Each one waits, so that the owner has time to stop it.
CREATE TABLE recoveries (
  account INTEGER PRIMARY KEY REFERENCES accounts (id),
  passkey BLOB NOT NULL,
  kind TEXT NOT NULL,
  a BLOB NOT NULL,
  b BLOB NOT NULL,
  ready INTEGER NOT NULL -- when it can replace the others
);

CREATE TABLE sessions (
  id BLOB PRIMARY KEY, -- the hash of the cookie, so that this table opens no session
  github INTEGER NOT NULL,
  login TEXT NOT NULL,
  email TEXT NOT NULL,
  names TEXT NOT NULL, -- what this person may call an organization, as in `1:ada 55:agua-lang`
  expires INTEGER NOT NULL
);

-- What someone asked for and has not confirmed with a passkey yet. The number is the challenge that the passkey signs.
CREATE TABLE intents (
  id BLOB PRIMARY KEY,
  session BLOB NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TABLE organizations (
  id INTEGER PRIMARY KEY,
  github INTEGER NOT NULL UNIQUE, -- the number of the person or organization on GitHub that has this name
  name TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL
);

CREATE TABLE members (
  organization INTEGER NOT NULL REFERENCES organizations (id),
  account INTEGER NOT NULL REFERENCES accounts (id),
  PRIMARY KEY (organization, account)
);
CREATE INDEX members_by_account ON members (account);

CREATE TABLE gotas (
  id INTEGER PRIMARY KEY,
  organization INTEGER NOT NULL REFERENCES organizations (id),
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  repository TEXT NOT NULL,
  workflow TEXT NOT NULL,
  repository_id TEXT, -- known from the first offer on, so that a new repository of the same name is not trusted
  UNIQUE (organization, name)
);

CREATE TABLE releases (
  gota INTEGER NOT NULL REFERENCES gotas (id),
  version TEXT NOT NULL,
  hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('offered', 'public', 'withdrawn', 'blocked')),
  source TEXT NOT NULL, -- the commit
  run TEXT NOT NULL, -- the address of the pipeline that offered it
  changed INTEGER NOT NULL, -- when it was offered, then when it became public
  why TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (gota, version)
);

-- How often each version was downloaded on each day, which is counted from 1970.
CREATE TABLE downloads (
  gota INTEGER NOT NULL,
  version TEXT NOT NULL,
  day INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (gota, version, day),
  FOREIGN KEY (gota, version) REFERENCES releases (gota, version)
);

-- How often someone did something on a day that has a limit.
CREATE TABLE uses (
  what TEXT NOT NULL,
  day INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (what, day)
);

CREATE TRIGGER releases_stay_the_same BEFORE UPDATE ON releases
WHEN new.gota <> old.gota OR new.version <> old.version OR new.hash <> old.hash OR new.source <> old.source OR new.run <> old.run
  OR NOT (old.state = 'offered' AND new.state = 'public' OR old.state = 'public' AND new.state = 'withdrawn'
    OR old.state IN ('public', 'withdrawn') AND new.state = 'blocked')
BEGIN SELECT RAISE(ABORT, 'constraint failed: a release stays what it is'); END;

CREATE TRIGGER releases_stay BEFORE DELETE ON releases WHEN old.state <> 'offered'
BEGIN SELECT RAISE(ABORT, 'constraint failed: a release stays'); END;

-- Everything that became public. Each hash covers the entry and the hash before it.
CREATE TABLE log (
  id INTEGER PRIMARY KEY,
  entry TEXT NOT NULL,
  hash TEXT NOT NULL
);

CREATE TRIGGER log_stays_the_same BEFORE UPDATE ON log BEGIN SELECT RAISE(ABORT, 'constraint failed: the log only grows'); END;
CREATE TRIGGER log_stays BEFORE DELETE ON log BEGIN SELECT RAISE(ABORT, 'constraint failed: the log only grows'); END;
CREATE TRIGGER log_has_no_gaps BEFORE INSERT ON log WHEN new.id <> (SELECT COALESCE(MAX(id), 0) + 1 FROM log)
BEGIN SELECT RAISE(ABORT, 'constraint failed: the log has no gaps'); END;
