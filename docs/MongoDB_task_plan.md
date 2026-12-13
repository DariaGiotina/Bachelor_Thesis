# MongoDB task plan (written 2026-11-28, 30.11-27.12.2026)

Four-week schedule for implementing in MongoDB what Phase O implemented in Oracle (`db/oracle/`): the same schema v1 (18 entities, 27 tables), the same seed data, the same numbered queries and the same functions. It turns Tasks D2.1-D2.3, D3.1 (local part), D3.2 and D3.3 of `docs/DB_task_plan.md` into dated work. The backend data layer, the product import, the tests against the API and the backups (D3.4-D3.7) stay in that plan and run later with Task 5.1. Status legend: DONE, TODO, OPTIONAL. Hours are estimates.

## Minimum result (must exist by Sunday 13.12)

The plan front-loads these four results. Nothing from week 3 starts before all four run from an empty database.

- [x] **Structure:** every collection created with its `$jsonSchema` validator, its indexes and the views of the derived attributes (`db/mongo/setup.js`, `db/mongo/schema/*.json`). Tasks M3-M4.
- [x] **Data:** the shared seed loaded with the same keys as Oracle (`db/mongo/seed.js`). Task M5.
- [x] **Queries:** at least 10 numbered queries, each with its Romanian statement and the same expected count as the Oracle query of the same number (`db/mongo/queries.js`). Task M6.
- [x] **Function:** `exportUserJson(userId)`, the MongoDB counterpart of the PL/SQL function `export_user_json` (`db/mongo/functions.js`). Task M7.

## Decisions taken before the work starts

- **Server:** Docker `mongo:8.0`, the version Atlas Free runs, started as a single-member replica set (`--replSet rs0`, then `rs.initiate()`), because multi-document transactions need a replica set. The image already contains `mongosh`, so nothing else is installed: scripts run with `docker exec`. Compass is optional, for screenshots.
- **Keys:** `_id` holds the same UUID values as the Oracle keys, stored as BSON binary subtype 4 (`UUID("...")` in mongosh). Reference data keeps its natural key as `_id` (`concern_code`, `zone_code`, `field_key`). The checker compares keys as text.
- **Where the function lives:** Atlas Free runs no server-side JavaScript, and `$function`, `$accumulator` and `$where` are deprecated since MongoDB 8.0 ([8.0 release notes](https://www.mongodb.com/docs/manual/release-notes/8.0/)). So the function is a JavaScript function in a mongosh script, loaded with `load("functions.js")`. Its work is one aggregation pipeline that runs entirely on the server; the function only passes the parameter and returns the result. The backend later calls the same pipeline from Python (D3.4).
- **How a query is counted:** a MongoDB query matches its Oracle twin when it returns the same number of rows (documents after the last stage) and the same values. Embedded arrays are `$unwind`-ed when the Oracle query returns one row per child row.
- **Script language:** identifiers in English, comments and query statements in Romanian, as in the Oracle scripts.
- **Checking tools** (runner, seed generator, checker) live outside the repository, next to the Oracle tools; only the scripts they produce or check are committed.

## Week 1 (30.11-06.12): design and structure - about 12 h

**Task M1: Local server and runner - DONE 28.11.2026 (2 h)**
- Container `skincare-mongo` from `mongo:8.0` with a named volume and port 27017; replica set initiated once.
- A runner outside the repository with the same steps as the Oracle one: `up`, `version`, `setup`, `seed`, `functions`, `queries`, `dml`, `check`, `all`.
- **Done when:** `rs.status().ok` is 1, `db.version()` starts with 8.0 and a test transaction commits.
- **Result:** Docker Desktop 29.7.2, MongoDB 8.0.38, container `skincare-mongo` started as replica set `rs0` (one member, `localhost:27017`), data in the named volume `skincare-mongo-data`, port published on 127.0.0.1 only (no authentication on this local, fictitious-data server), `db/` mounted read-only at `/opt/skincare`. Check: `rs.status().ok = 1`, version 8.0.38, a two-insert transaction commits and a transaction aborted on purpose leaves nothing behind (scratch database dropped afterwards). The replica set configuration survives removing and re-creating the container. The runner has all eight steps; steps whose scripts do not exist yet print "skipped", so `all` already runs end to end and grows with M3-M10.

**Task M2: Workload and collection mapping (D2.1 + D2.2) - DONE 28.11.2026 (4 h)**
- List the operations of the app screens (login, refresh, new analysis, history, barcode lookup, product search, routine of the day, tick a product, calendar, progress photos, export, account deletion) and the entities each one reads together.
- Map each of the 27 tables to one collection or to an array inside one, using the list of D2.2: `users` (with `skin_profile` and `reminders`), `consents`, `one_time_tokens`, `refresh_tokens`, `skin_analyses` (with `answers`, `predictions`, `zone_assessments`), `photos` (both subclasses, field `kind`), `questions` (with options), `skin_concerns`, `face_zones`, `products` (ordered `ingredients`, computed `safety_score`), `ingredients` (with `functions` and `flags`), `routines` (with `steps`; ROUTINE_SOURCE becomes the optional field `source_analysis_id`), `daily_logs` (with `product_uses`).
- For each copied value: what is copied, why, how it stays correct and which BCNF decision it relaxes.
- **Deliverable:** section "MongoDB mapping" in `db/data_dictionary.md`.
- **Done when:** every table appears exactly once in the mapping, and every array has an upper bound.
- **Result:** section "MongoDB mapping" in `db/data_dictionary.md`: 17 app operations with the entities read together, the collections touched and the serving index (reads outnumber writes about 10 to 1); 27 of 27 tables mapped once into 13 collections, every array bounded (the bound becomes `maxItems` in M3). The skin columns of APP_USER become the subdocument `skin_profile`, the account columns `account_status`, reminders an array of at most 2; TOKEN_FAMILY folds into `refresh_tokens` (`family_id` and `family_created_at` in each token; every seed family has a token, and a family is created with its first token, so none is lost). The seed will give 227 documents holding all 917 rows (the other 690 rows are array elements and embedded fields). Six deliberate copies, each with its reason, how it stays correct and the normalization rule it relaxes (`user_id` in photos and tokens, `inci_name` in products, product name and brand in routine steps, `safety_score` and `flag_summary`, photo references in analyses and log days); question text is not copied into answers. Two additions to the M4 index list: `consents {user_id: 1, consent_type: 1}` for the consent check before a photo upload. Thesis 4.1: one paragraph on the document model and the local server, two MongoDB manual references; 62 pages.

**Task M3: Validators (D2.3, first half) - DONE 28.11.2026 (4 h)**
- One file per collection, `db/mongo/schema/<collection>.json`: `bsonType`, `required`, `enum`, `minimum` / `maximum`, `pattern`, `minItems` / `maxItems`, `additionalProperties: false` at the top level, `oneOf` for the two photo kinds, a `description` on each rule.
- Every value set and range of `db/data_dictionary.md` is written once, here.
- Rules a validator cannot express (age at least 18, at most 3 photos per analysis, one active refresh token per family) are listed with the place that enforces them: the function, the transaction of M9 or the backend.
- **Done when:** each `CHECK` of `db/oracle/skincare.sql` has a validator rule or a line in that list.
- **Result:** 13 files `db/mongo/schema/<collection>.json` (bare `$jsonSchema` objects, English descriptions shown in the error). Of the Oracle CHECKs, 49 have a validator rule (31 on the account, analysis and photo collections, 18 on the reference, routine and log collections); of the other 3, `d_utc_ts` needs no rule because a BSON date is always UTC, and the two day-only checks (`ck_app_user_dob_day`, `ck_daily_log_day`) are in `db/mongo/schema/not_in_validators.md`. That file has 44 rules in all, each with the place that enforces them (unique index, backend, transaction or seed check): foreign keys, UUID subtype 4, age at least 18, time order between two fields, photo cap of 3, probability sum. Both ends were tested on a scratch database: every collection accepted a valid sample and rejected 44 invalid ones with error 121. Decisions: `oneOf` with `not` separates the two photo kinds; the AM/PM reminder windows are a `oneOf` in the array element; `predictions` must have exactly 4 items; `uniqueItems` is used on the value-set arrays (MongoDB 8.0 supports it, although it is outside the subset of D2.3); `inci_name` upper case is approximated by the pattern `^[^a-z]+$`, because `$jsonSchema` has no case test.

**Task M4: Setup script (D3.2, first half) - DONE 28.11.2026 (2 h)**
- `db/mongo/setup.js`, safe to run twice: create each collection with its validator (`collMod` if it exists), `validationLevel: "strict"`, `validationAction: "error"`.
- Indexes of D2.3, each with the query it serves: unique e-mail, unique `token_hash`, TTL on `expires_at`, `skin_analyses {user_id: 1, created_at: -1}`, unique barcode with a partial filter, text index on product name and brand, unique `inci_name`, `routines {user_id: 1, period: 1}`, unique `daily_logs {user_id: 1, log_date: 1}`, `photos {user_id: 1, kind: 1}`, unique `object_key`.
- Views that mirror the Oracle views: `v_analysis_result`, `v_prediction_rank`, `v_user_profile`, `v_product_safety` (`db.createView`).
- **Done when:** two runs in a row on an empty database finish without errors, and three invalid sample documents are rejected with error 121 (`DocumentValidationFailure`).
- **Result:** `db/mongo/setup.js` (13 collections created or updated with `collMod`, 20 indexes by explicit name, 4 views) and `db/mongo/validator_samples.js` (four invalid documents, each wrong in one value, all rejected with 121). The runner ran `setup.js` twice in a row on an empty database without errors. The two TTL indexes (`expires_at`, `expireAfterSeconds: 0`) are created only when `withTtl` is not false: the seed tokens expire before today, so on the demonstration database the TTL monitor would delete them and the row counts would drift; the runner checks that the two TTL indexes exist on a scratch database and drops it. Index differences from the plan: the routine index is `{user_id, period, created_at: -1}` (serves the latest-routine read), the ingredient name index uses a case-insensitive collation (strength 2), and two partial unique indexes on `photos` (`log_id`, `heatmap_key`) replace the Oracle unique constraints. The views mirror the four Oracle views: `v_user_profile` uses `$$NOW` and counts completed years, `v_product_safety` reads the scores from `ingredients` with `$lookup`, so it stays correct when the stored `safety_score` is stale.

## Week 2 (07.12-13.12): data, queries, function - about 14 h

**Task M5: Seed (D3.2, second half) - DONE 30.11.2026 (4 h)**
- Extend the seed generator so it also writes `db/mongo/seed.js` from `db/seed/seed_data.yaml`: nested documents built from the child rows, the same UUIDs, dates in UTC.
- **Done when:** the seed loads into the empty database with no validation error, and a count table shows for every Oracle table that its rows equal the documents or array elements of its collection (917 in total).
- **Result:** the seed generator (outside the repository) has a MongoDB writer next to the Oracle one and writes `db/mongo/seed.js` from the same expanded rows, so `db/oracle/seed.sql` and `db/postgres/seed.sql` are unchanged byte for byte. Every value carries an explicit BSON type (`NumberInt`, `Double`, `ISODate`, `UUID`), because mongosh would otherwise store whole numbers as doubles and the validators would reject them. The stored copies are filled by the generator: `inci_name` in products, product name and brand in routine steps, `user_id` in photos and tokens, `family_created_at`, `photo_ids`, `progress_photo_id`, and `safety_score` + `flag_summary` with the rule of `v_product_safety` (Oracle rounding, halves away from zero). The generator refuses a token family without a token, since families exist only inside token documents. `seed.js` empties the 13 collections, inserts 227 documents and prints the count table: all 27 Oracle tables match, 917 of 917 rows, no validation error on the first load. On the loaded data the four views return the Oracle row counts (8, 32, 7, 15) and the stored safety scores and band counts equal the view for all 15 products. `REMINDER.reminder_id` is not kept: inside `users.reminders` the period is the key (one reminder per period).

**Task M6: First 10 queries (D3.3, first half) - DONE 30.11.2026 (6 h)**
- `db/mongo/queries.js`, numbered like `db/oracle/queries.sql`, with the Oracle statement and expected count above each query. The 10 below are chosen so each uses a different MongoDB construct:

| No. | Question | MongoDB construct | Expected |
|---|---|---|---|
| Q01 | distinct product brands, alphabetical | `$group` + `$sort` | 14 |
| Q02 | products whose name contains "micell", any case | `$regex` with `i`, `$ifNull` | 6 |
| Q03 | analyses with an unusual-photo score in 0.30-0.40 and status `answered` or `uncertain` | range + `$in` + sort | 4 |
| Q04 | users who have not verified their e-mail | `null` / `$exists` | 1 |
| Q07 | answers of a user's first analysis, with question text and option label | `$unwind` + `$lookup` | 7 |
| Q11 | every user with their number of analyses, zero included | `$lookup` + `$size` | 7 |
| Q12 | ingredients used by no product | `$lookup` + empty array | 1 |
| Q17 | products with at least one fragrance ingredient | `$lookup` + `$elemMatch` | 9 |
| Q25 | per category: count, mean, minimum, maximum of probabilities, mean above 0.20 | `$group` + `$match` (HAVING) | 3 |
| Q33 | longest run of consecutive log days per user | `$setWindowFields` | 5 |

- The reference date stays 01.11.2026, as in Oracle, so the counts do not drift.
- **Done when:** the 10 counts match the table and no result is empty.
- **Result:** `db/mongo/queries.js`: each query carries the Romanian statement and expected count of its Oracle twin, prints its rows and OK or DIFERIT, and the script ends with `QUERIES OK 10/10` (exit code 1 otherwise). All 10 counts match, no result is empty; for Q01, Q11, Q25 and Q33 the values and row order were also compared with Oracle and are identical. Constructs: `$group` + `$sort` (DISTINCT), `$regex` with `i` + `$ifNull` (LIKE, NVL), range + `$in` (BETWEEN, IN), `{field: null}` (IS NULL), `$lookup` with a pipeline + `$unwind` + `$filter` on embedded options (four-table join with a MIN subquery), `$lookup` + `$size` (LEFT JOIN + COUNT), `$lookup` + empty array (RIGHT JOIN + IS NULL), `$lookup` + `$elemMatch` (IN subquery), `$unwind` + `$group` + `$match` (GROUP BY + HAVING), `$setWindowFields` with `$documentNumber` and `$dateSubtract` (ROW_NUMBER, gaps and islands). Fixed on the way: the runner crashed on the Windows console when printing Romanian text; it now writes UTF-8.

**Task M7: The function (counterpart of `export_user_json`) - DONE 30.11.2026 (4 h)**
- `db/mongo/functions.js`: `exportUserJson(userId)` returns one document with the profile, consents, reminders, analyses (predictions, answers, photo keys), routines with steps and log days with products, without password or token hashes, as the Oracle function does.
- Input checked first: a missing or malformed `userId` throws an error with a clear message, like `RAISE_APPLICATION_ERROR` in Oracle.
- **Done when:** for two seed users (one with all data, one with none), the output has the same keys and values as `export_user_json` in Oracle after both are normalized (key order, dates as ISO text).
- **Result:** `db/mongo/functions.js`: `exportUserJson(userId)` accepts a UUID string or a `UUID("...")` value, checks it first and throws a clear error for a missing, malformed or non-text value and for an unknown user (the message matches Oracle's ORA-20008). Its work is one aggregation on `users` with `$lookup` into consents, analyses (with questions and photos), routines and log days (with products and photos); it leaves out the password hash, the token hashes and the account status, as Oracle does; moments are ISO text in UTC, days `YYYY-MM-DD`, keys text through `$convert` with `format: "uuid"`. A comparison script outside the repository calls both functions: all 7 seed users give the same keys, key order and values as Oracle (ignoring `exported_at`), including the user with all data (4 consents, 2 reminders, 3 analyses, 2 routines, 18 log days) and the one with none. Detail: `$project` must use `"$field"` expressions to keep Oracle's key order, because `field: 1` keeps the order of the input document.

**Checkpoint, Sunday 13.12 (reached 30.11.2026: the runner builds everything from a dropped database with `all`, and setup, validator samples, seed 917/917, function and queries 10/10 pass):** the runner builds everything from an empty database (`setup`, `seed`, `functions`, `queries`) with one command, and the four boxes at the top are ticked. If something is missing, week 3 finishes it first.

## Week 3 (14.12-20.12): complete and verify - about 12 h

**Task M8: Remaining queries (D3.3, second half) - DONE 01.12.2026 (4 h)**
- At least 8 more, so the script covers the other constructs: Q14 (`$unionWith`, UNION), Q16 (MINUS), Q21 (`>= ALL`, maximum then match), Q26 (`$dateToString` + `$group`), Q30 (`$bucket` or `$switch`, the CASE bands), Q31 (relational division with `$setIsSubset`), Q32 (latest analysis per user, `$top`), Q34 (top 5 by safety score, `$sort` + `$limit`). More from Q01-Q37 only if time remains.
- **Deliverable:** comparison table for the thesis: query number, SQL construct, MongoDB construct.
- **Result:** the 8 queries are added to `db/mongo/queries.js`, each in the section of its Oracle twin; the runner prints `QUERIES OK 18/18`. A comparison script outside the repository runs the SQL of each number from `db/oracle/queries.sql` and the MongoDB query and compares the rows in order, column by column (dates as UTC text, numbers to 4 decimals, keys as UUID text): all 18 give the same values as Oracle, including the six M6 queries that had only been checked by count. Comparison table:

| No. | SQL construct | MongoDB construct |
|---|---|---|
| Q01 | `SELECT DISTINCT` + `ORDER BY` | `$group` on the brand + `$sort` |
| Q02 | `LOWER(...) LIKE`, `NVL` | `$regex` with option `i`, `$ifNull` |
| Q03 | `BETWEEN`, `IN`, `ORDER BY ... DESC` | `find` with `$gte` / `$lte`, `$in`, `sort` |
| Q04 | `IS NULL` | `{field: null}` (missing or null) |
| Q07 | four-table join + scalar subquery `MIN` | `$lookup` with a pipeline (`$sort` + `$limit`), `$unwind`, `$filter` on embedded options |
| Q11 | `LEFT JOIN` + `COUNT` + `GROUP BY` | `$lookup` (keeps empty lists) + `$size` |
| Q12 | `RIGHT JOIN` + `IS NULL` | `$lookup` + `$match` on an empty array |
| Q14 | `UNION` | `$unionWith` + `$group` (removes duplicates) |
| Q16 | `MINUS` | `$addToSet` + `$setDifference` |
| Q17 | `IN` with a subquery | `$lookup` + `$elemMatch` |
| Q21 | `>= ALL` (subquery) | maximum from an uncorrelated `$lookup`, then `$match` with `$expr` |
| Q25 | `GROUP BY` + `HAVING` | `$unwind` + `$group` + `$match` after the group |
| Q26 | `TO_CHAR(date, 'YYYY-MM')` + `GROUP BY` | `$dateToString` (UTC) + `$group` on two keys |
| Q30 | `CASE` in `GROUP BY` | `$switch` + `$group` |
| Q31 | relational division (`NOT EXISTS` ... `MINUS`) | `$setIsSubset` of the routine's products in the ticked products |
| Q32 | `WITH` + `ROW_NUMBER() ... = 1` over a view | `$group` with `$top` over the view `v_analysis_result` |
| Q33 | `ROW_NUMBER() OVER (PARTITION BY ...)`, gaps and islands | `$setWindowFields` with `$documentNumber` + `$dateSubtract` |
| Q34 | `FETCH FIRST 5 ROWS ONLY` over a view, `LISTAGG` | `$sort` + `$limit` over `v_product_safety`, `$reduce` joins the flags |

**Task M9: Data changes, transactions and a second function - DONE 03.12.2026 (4 h)**
- `db/mongo/dml.js`, the counterpart of `db/oracle/dml.sql`, on a temporary user erased at the end: `insertOne`, `insertMany`, updates with `$set`, `$inc`, `$push` (`$each`, `$slice`), `$pull`, `$addToSet`, the positional operator and `arrayFilters`, an upsert for the daily log (the `MERGE` of Oracle), `deleteMany`.
- Statements that must fail, each in `try` / `catch` that prints the expected error: duplicate e-mail (E11000), probability 1.2 (validator), a second log on the same day (E11000), a fourth photo on one analysis, a progress photo without its log day.
- Transactions (`session.withTransaction`): refresh-token rotation; reuse of a revoked token revokes the whole family.
- Second function in `functions.js`: `eraseUser(userId)`, the counterpart of `erase_user`: marks the account, then deletes all of the user's documents in every collection in one transaction.
- **Done when:** every expected failure prints OK and no document of the temporary user is left.
- **Result:** `db/mongo/dml.js` follows the sections of `db/oracle/dml.sql` on the same temporary user and keys: `insertOne`, `insertMany` (consents), `$push` with `$each` and `$slice` (reminders), an aggregation with `$merge` as the counterpart of `INSERT ... SELECT` (routine copied from a seed routine), an update with a pipeline and `$switch` (routine level from the number of steps), `arrayFilters` (reminder time per period), the positional `$`, `$inc`, an upsert run twice for the daily log (inserted, then updated: the `MERGE`), `$addToSet` (the same mask added twice is stored once), `$pull` and `deleteMany`. Expected failures, all shown: duplicate e-mail and second log on the same day (E11000), probability 1.2, a PROGRESS photo with an analysis field and a photo whose kind changes (validator, 121), a fourth photo on one analysis (-20003) and a progress photo without its log day (-20002), and a second active refresh token in one family (E11000). Transactions: token rotation, reuse of a revoked token revoking the whole family, and an aborted transaction that leaves neither of its two writes (MongoDB has no savepoints). New in `functions.js`: `addAnalysisPhoto` and `addProgressPhoto` (counterparts of `photo_api`; the photo document and its reference are written in one transaction, and the limit of 3 is the condition of the update itself, so two parallel requests cannot exceed it) and `eraseUser` (counterpart of `erase_user`: the deletion marker is written and committed first, so an interrupted job can resume, then every document of the user in the 8 owned collections is deleted in one transaction; returns the number of photos and their object keys for the object store). New index in `setup.js`: `uq_refresh_tokens_active_family`, unique on `family_id` only where `revoked: false`, so the database itself allows one active token per family (the job of Oracle's compound trigger); 21 indexes in all. At the end no document of the temporary user is left and the shared data is back to 7 users and 14 photos. The full chain (`all`) ran twice in a row from a dropped database; afterwards the 18 queries and the export still match Oracle. Not mirrored, by the nature of MongoDB: deleting an ingredient in use and the minimum age (no foreign keys or cross-field checks: backend rules), the application user's missing privileges (no authentication on the local container; on Atlas the application user gets `readWrite` on `skincare` only). Fixed on the way: Docker Desktop does not start with Windows on this machine, so the runner now starts it and waits for the engine.

**Task M10: Index use and full check - DONE (2026-12-09)**
- `explain("executionStats")` for 3-4 queries: plan stage `IXSCAN`, keys examined close to documents returned.
- Checker outside the repository: runs the whole chain from an empty database, compares every count with the expected one and, when the Oracle container is up, compares the results of the mirrored queries with Oracle (the parity check of D3.6).
- **Done when:** the full run passes twice in a row.
- **Result:** `db/mongo/explain.js` runs `explain("executionStats")` for five lookups: user by e-mail (`uq_users_email`), refresh token by hash (`uq_refresh_tokens_hash`), the 20 latest analyses of a user (`ix_skin_analyses_user_created`, read in index order, so no `SORT` stage), product by barcode (`uq_products_barcode`) and a user's daily logs for October (`uq_daily_logs_user_date`). Each must show `IXSCAN`, no `COLLSCAN`, return at least one document and examine no more keys and documents than it returns; it prints `EXPLAIN OK 5/5`. The checker (outside the repository) drops the database, runs the whole chain and then checks: rows per Oracle table, 917 of 917 in 27 tables, also after `dml.js`; every expected count of `queries.js` equals the count of the Oracle query with the same number; with the Oracle container up, the 4 views give the same row counts, the 18 queries the same rows and values, and `exportUserJson` the same document for all 7 users. The full run passed twice in a row. Bug fixed on the way: the barcode lookup scanned the whole collection, because the partial filter of `uq_products_barcode` was `{$type: "string"}` and the planner uses a partial index only when the query implies its filter, which an equality does not; the filter is now `{$gt: ""}` (still only real barcodes, so many products may have none), `setup.js` replaces an index whose options changed, and `dml.js` now checks that a duplicate barcode is refused and a second product without a barcode is accepted (9 expected failures).

## Week 4 (21.12-27.12): documentation and buffer - about 8 h

**Task M11: `db/README.md` - DONE (2026-12-09)**
- MongoDB section: files, version, how to start the container, run order (`setup.js`, `seed.js`, `functions.js`, `queries.js`, `dml.js`), the rules a validator cannot express and where they are enforced.
- **Result:** `db/README.md` has a MongoDB section before the Oracle one: version (8.0.38, one-member replica set `rs0` for transactions), the 9 files of `db/mongo/`, the `docker run` and `rs.initiate` commands, the run order with what each script prints, the rules a validator cannot express grouped by where they are enforced (indexes, transactions in `functions.js`, backend), with a pointer to the full list of 44, and the error codes shared with Oracle.

**Task M12: Thesis section 4.3 "Modelul fizic al datelor (MongoDB)" (part of D4.1) - DONE (2026-12-13)**
- Mapping table from tables to collections, embedding versus references, the copied values compared with BCNF, validation and indexes, the function, the query comparison table (shortened), the check results.
- At most 3 pages; every new term (document, collection, embedding, validator, index, aggregation pipeline, replica set, transaction) explained where it first appears; references to the MongoDB manual.
- **Result:** section 4.3 of the thesis, about 3 pages: the terms (document, collection, embedding, reference, replica set, validator, index, partial and TTL index, aggregation pipeline, execution plan) explained where they first appear; Table 4.2 maps the 27 tables to the 13 collections; the six copied values and the BCNF decisions they relax; validators, the 44 rules enforced elsewhere, 21 indexes and 4 views; the functions with transactions (`addAnalysisPhoto`, `eraseUser`, `exportUserJson`); Table 4.3 with 8 of the 18 query pairs; the check results, including the barcode index bug. The long MongoDB paragraph of 4.1 moved into 4.3, so 4.1 keeps only the overview. Four references to the MongoDB manual added (schema validation, indexes, aggregation, explain results); thesis 63 -> 65 pages.

**Task M13: Close the month - DONE (2026-12-13)**
- Mark D2.1-D2.3, D3.1 (local part), D3.2 and D3.3 as DONE in `docs/DB_task_plan.md`, each with a short result; journal entry; commit.
- Remaining hours are buffer for anything that slipped.
- **Result:** D2.1, D2.2, D2.3, D3.1 (local part), D3.2 and D3.3 marked DONE in `docs/DB_task_plan.md`, each with its result and the M task it came from. Still open: the Atlas part of D3.1 and the fourth diagram page (both optional here).

## OPTIONAL (only after all of the above)

- Run `setup.js`, `seed.js`, `functions.js` and `queries.js` on an Atlas Free cluster in an EU region (the Atlas part of D3.1). The function works there too, because it runs in mongosh, not on the server.
- Fourth page "Document model" in the diagram file (deliverable of D2.2), for a figure in section 4.3.

## Order and total

- M1 -> M2 -> M3 -> M4 -> M5 -> M6 and M7 -> checkpoint -> M8, M9, M10 -> M11, M12, M13.
- Total about 46 h: week 1 12 h, week 2 14 h, week 3 12 h, week 4 8 h.
