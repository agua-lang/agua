-- People choose the name of an organization themselves, so nothing about names on GitHub is kept any more.

ALTER TABLE sessions DROP COLUMN names;

-- SQLite cannot drop a column that is unique, so the table is made again. This stops if a gota exists, and changes nothing then.
CREATE TABLE old_members (organization INTEGER NOT NULL, account INTEGER NOT NULL);
INSERT INTO old_members SELECT organization, account FROM members;
DELETE FROM members;
CREATE TABLE old_organizations (id INTEGER NOT NULL, name TEXT NOT NULL, created INTEGER NOT NULL);
INSERT INTO old_organizations SELECT id, name, created FROM organizations;
DROP TABLE organizations;

CREATE TABLE organizations (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL
);
-- `agua-lang` and `agualang` are too easy to mix up.
CREATE UNIQUE INDEX organizations_look_different ON organizations (replace(name, '-', ''));

INSERT INTO organizations SELECT id, name, created FROM old_organizations;
INSERT INTO members SELECT organization, account FROM old_members;
DROP TABLE old_organizations;
DROP TABLE old_members;
