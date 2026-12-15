# Database

The app stores its data in MongoDB (Atlas, EU region). The same design, schema v1 (18 entities, 27 tables in Boyce-Codd normal form), is also implemented in Oracle as a relational reference implementation. It checks the constraints and the queries of the design on the same seed data, and the MongoDB document model is derived from it.

| Path | Content |
|---|---|
| `data_dictionary.md` | Every table and column: PostgreSQL, Oracle and BSON types, ranges, defaults, origin, GDPR class, value sets, derived values, retention |
| `data_sources.md` | Sources and licences of the reference data (Open Beauty Facts, CosIng) |
| `seed/seed_data.yaml` | Single source of the seed data (fictitious users, `example.com` addresses, no real photos) |
| `mongo/` | MongoDB implementation, the physical model of the app (run order below) |
| `oracle/` | Oracle reference implementation (run order below) |
| `postgres/seed.sql` | The same seed rows in PostgreSQL syntax (the first relational target, kept for comparison) |

## MongoDB implementation

**Version:** MongoDB 8.0.38 (official image `mongo:8.0`), shell `mongosh`. Locally the server runs as a one-member replica set `rs0`, because multi-document transactions need a replica set; Atlas clusters are replica sets already. Database `skincare`: 13 collections, each with a `$jsonSchema` validator, 21 indexes and 4 views. The UUID keys are the same values as in Oracle, stored as BSON binary subtype 4.

| Path | Content |
|---|---|
| `mongo/schema/<collection>.json` | the 13 validators (`$jsonSchema`) |
| `mongo/schema/not_in_validators.md` | every rule a validator cannot express and the place that enforces it |
| `mongo/setup.js` | creates the collections with their validators (or updates them with `collMod`), the indexes and the views; can be run again |
| `mongo/validator_samples.js` | four invalid documents, each refused with error 121 |
| `mongo/seed.js` | the 917 seed rows of `seed/seed_data.yaml` as 227 documents, with a count per Oracle table at the end |
| `mongo/functions.js` | `exportUserJson`, `addAnalysisPhoto`, `addProgressPhoto`, `eraseUser` (counterparts of the Oracle PL/SQL) |
| `mongo/queries.js` | 18 queries mirroring Oracle queries with the same numbers, each with its expected count |
| `mongo/dml.js` | inserts, updates, upserts, deletes, 9 writes that must fail, transactions; works on a temporary user that it erases at the end |
| `mongo/explain.js` | `explain("executionStats")` for 7 lookups: each must use its index and examine no more keys than it returns |
| `tests/` | pytest suite against the local server, with the parity test against Oracle (see *Tests*) |

**Starting the container:**

```
docker run -d --name skincare-mongo -p 127.0.0.1:27017:27017 \
  -v skincare-mongo-data:/data/db -v <repo>/db:/opt/skincare:ro \
  mongo:8.0 mongod --replSet rs0 --bind_ip_all
docker exec skincare-mongo mongosh --quiet --eval \
  "rs.initiate({_id: 'rs0', members: [{_id: 0, host: 'localhost:27017'}]})"
```

The replica set is initiated once; its configuration is kept in the volume. The port is published on 127.0.0.1 only, since this local server has no authentication and holds only fictitious data.

**Run order** (each script from `/opt/skincare/mongo`, so that `load()` finds its neighbours):

| Step | Script | Content |
|---|---|---|
| 1 | `setup.js` | collections, validators, indexes, views; `var withTtl = false` before it skips the TTL index on token expiry, otherwise the expired seed tokens would be deleted |
| 2 | `seed.js` | empties each collection and inserts its seed documents (the validators check every one), prints `SEED OK`; can be run again |
| 3 | `functions.js` | defines the four functions in the shell session; load it before steps 4 and 5 |
| 4 | `queries.js` | 18 queries, prints `QUERIES OK 18/18` |
| 5 | `dml.js` | data changes and expected failures, prints `DML OK`; the seed data is unchanged afterwards |

Example: `docker exec -w /opt/skincare/mongo skincare-mongo mongosh --quiet mongodb://localhost:27017/skincare --eval "var withTtl = false; load('setup.js')"`, then `load('seed.js')`, and `load('functions.js'); load('queries.js')`, `load('functions.js'); load('dml.js')` the same way.

**Tests** (`db/tests/`, pytest, against the real server, never a mock, because a mock does not reproduce validators, unique and TTL indexes or transactions). Each test database is built by `setup.js` and `seed.js` themselves and dropped at the end; the shared `skincare` database is not touched.

```
pip install -r db/tests/requirements.txt
cd db/tests && pytest -q
```

They check: the validator of each of the 13 collections against its `schema/*.json` file and that each refuses a missing required field, a wrong type and a value outside its set; every unique and partial unique index (and that many products without a barcode and many photos without a heat map are allowed); the TTL options; token rotation and reuse detection in transactions; the limit of 3 photos per analysis; that `eraseUser` leaves nothing of the user and nothing of other users is lost; that the export lists every collection and photo of the user; the seed row counts, the 18 queries and the index plans. With `ORACLE_PASSWORD` set (and optionally `ORACLE_DSN`), `test_parity_oracle.py` also compares the 18 queries row by row and the 4 views with Oracle; without it those tests are skipped. Variables `MONGO_URI` and `MONGO_CONTAINER` override the defaults of the container above.

**Rules a validator cannot express** (a validator checks one document at a time against fixed values; the full list of 44 rules is in `mongo/schema/not_in_validators.md`):

- *Uniqueness* (e-mail, token hashes, one daily log per user and day, one progress photo per log day, barcode when present, one active refresh token per session): unique and partial unique indexes in `setup.js`.
- *References between documents* (MongoDB has no foreign keys) and values copied from another document: the backend, and the transactions in `functions.js`, which write a photo and its reference together.
- *Specialization of photos* (each photo is either an analysis photo or a progress photo, and the kind never changes): the validator's `oneOf` checks the fields of each kind; `addAnalysisPhoto` and `addProgressPhoto` check that the analysis or log day exists.
- *At most 3 photos per analysis*: the update that adds the photo id matches only while the analysis has fewer than 3, in the same transaction as the photo, so two parallel requests cannot exceed it.
- *Deleting an account*: `eraseUser` writes the deletion marker first, so an interrupted deletion can be resumed, then deletes the user's documents in 8 collections in one transaction and returns the photo object keys for the object store.
- *Rules that compare two fields or use the clock* (minimum age, `expires_at > created_at`, probabilities adding up to 1, answer options of the question): the backend and the seed generator.

**Error codes** thrown by `functions.js`, the same numbers as in Oracle: -20001 analysis not found, -20002 log day not found, -20003 more than 3 photos per analysis, -20008 user not found.

## Oracle reference implementation

**Version:** Oracle AI Database 26ai Free, Release 23.26.4.0.0 (official container image `container-registry.oracle.com/database/free`), pluggable database `FREEPDB1`. Features used from 23ai on: SQL domains, the `BOOLEAN` type, `IF [NOT] EXISTS` in DDL, multi-row `VALUES`; from 23.26 on: SQL assertions.

**Users:**

| User | Role | Privileges |
|---|---|---|
| `SKINCARE` | owns the schema | create session, table, view, sequence, procedure, trigger, domain, assertion; quota on `USERS` |
| `SKINCARE_APP` | the backend | `CREATE SESSION`; read-only on the reference tables, read-write on the user tables, no `INSERT` on the three photo tables, `EXECUTE` on `photo_api`, `erase_user` and `export_user_json`; a logon trigger sets `CURRENT_SCHEMA = SKINCARE` |

**Run order** (SQL*Plus or SQLcl; client character set UTF-8, for example `NLS_LANG=AMERICAN_AMERICA.AL32UTF8`, otherwise accented letters are stored wrongly):

| Step | Script | Connected as | Content |
|---|---|---|---|
| 1 | `oracle/00_users.sql <pwd_skincare> <pwd_app> <connect>` | SYSTEM | drops and recreates both users, checks that the app user cannot create a table |
| 2 | `oracle/skincare.sql` | SKINCARE | 6 domains, 27 tables with named keys and checks, 18 indexes, schema-change examples, grants, comments (idempotent) |
| 3 | `oracle/plsql.sql` | SKINCARE | 2 assertions (total specialization of PHOTO), 4 triggers, package `photo_api`, functions `erase_user` and `export_user_json` |
| 4 | `oracle/seed.sql` | SKINCARE | 917 seed rows in 27 tables, one transaction |
| 5 | `oracle/dml.sql <pwd_app> <connect>` | SKINCARE, then SKINCARE_APP | inserts, updates, `MERGE`, deletes, 12 statements that must fail, transactions; works on a temporary user that it erases at the end, so the seed data stays unchanged |
| 6 | `oracle/queries.sql` | SKINCARE | 5 views for the derived attributes, 37 numbered queries with their expected row counts, an updatable view `WITH CHECK OPTION`, `DROP VIEW` |

Example with Docker:

```
docker run -d --name skincare-oracle -p 1521:1521 -e ORACLE_PWD=<system password> \
  -v <repo>/db/oracle:/opt/skincare:ro container-registry.oracle.com/database/free:latest
docker exec -e NLS_LANG=AMERICAN_AMERICA.AL32UTF8 skincare-oracle \
  sqlplus -s system/<system password>@//localhost:1521/FREEPDB1 \
  @/opt/skincare/00_users.sql <pwd_skincare> <pwd_app> //localhost:1521/FREEPDB1
docker exec -e NLS_LANG=AMERICAN_AMERICA.AL32UTF8 skincare-oracle \
  sqlplus -s skincare/<pwd_skincare>@//localhost:1521/FREEPDB1 @/opt/skincare/skincare.sql
```

and the same for `plsql.sql`, `seed.sql`, `dml.sql <pwd_app> //localhost:1521/FREEPDB1` and `queries.sql`.

**Integrity rules that need more than a constraint:**

- *Specialization of PHOTO (disjoint, total).* A trigger on each subclass checks `PHOTO.photo_kind`, and a third one forbids changing it. Two deferred SQL assertions reject at commit any photo without its subclass row. The app inserts photos only through `photo_api`, which writes both rows in one call.
- *Deleting an analysis or an account.* `PHOTO` has no foreign key to the user, so a cascade from `APP_USER` would leave photo rows behind, and the assertions refuse that commit. `photo_api.delete_analysis` and `erase_user` delete the photos first. `erase_user` also sets `deletion_requested_at` first, so an interrupted deletion can be resumed.
- *At most one active refresh token per session.* A compound trigger checks each family after the statement (a row trigger cannot count rows of its own table) and locks the family row, so two concurrent rotations cannot both pass.

**Error codes** raised by the PL/SQL code: -20001 analysis not found, -20002 log day not found, -20003 more than 3 photos per analysis, -20004 subclass does not match `photo_kind`, -20005 `photo_kind` changed, -20006 photo not found, -20007 second active refresh token in a family, -20008 user not found.
