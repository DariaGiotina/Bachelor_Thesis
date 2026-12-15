"""Database tests of the MongoDB implementation (Task D3.6), against a real mongod.

Covered here: the validators of all 13 collections, the unique and partial unique indexes, the TTL
indexes, token rotation and reuse detection in transactions, account erasure, data export, the row
count of every relational table, and index use (explain). Owner isolation through the repository
methods is tested with the backend data layer (Task D3.4); parity with Oracle is in test_parity_oracle.py.
"""
from __future__ import annotations

import copy
import json
import re
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from pymongo.errors import DuplicateKeyError, WriteError

from conftest import ANA, ANA_EMAIL, build, mongosh, mongosh_json

MONGO = Path(__file__).resolve().parents[1] / "mongo"
SCHEMAS = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in sorted((MONGO / "schema").glob("*.json"))}
USER_COLLECTIONS = ["photos", "consents", "one_time_tokens", "refresh_tokens", "skin_analyses",
                    "routines", "daily_logs"]


def test_thirteen_collections_with_validators(ro_db):
    assert len(SCHEMAS) == 13
    infos = {c["name"]: c for c in ro_db.list_collections() if c.get("type") == "collection" and not c["name"].startswith("system.")}
    assert set(infos) == set(SCHEMAS)
    for name, info in infos.items():
        opts = info["options"]
        assert opts["validationLevel"] == "strict" and opts["validationAction"] == "error", name
        assert opts["validator"] == {"$jsonSchema": SCHEMAS[name]}, f"{name}: validator differs from schema/{name}.json"


# ---------------------------------------------------------------------------------------------------------------
# Validators: for every collection, a missing required field, a wrong type and a value outside its set are refused
# ---------------------------------------------------------------------------------------------------------------
def _required_field(schema):
    return next(f for f in schema["required"] if f not in ("_id", "schema_version"))


def _wrong_type(schema, field):
    t = schema["properties"][field].get("bsonType")
    return 12345 if t == "string" or (isinstance(t, list) and "string" in t) else "not the right type"


def _enum_field(schema):
    return next((f for f, rule in schema["properties"].items() if "enum" in rule and f != "_id"), None)


def _refused(coll, doc_id, update):
    with pytest.raises(WriteError) as e:
        coll.update_one({"_id": doc_id}, update)
    assert e.value.code == 121, e.value.details   # DocumentValidationFailure


@pytest.mark.parametrize("name", sorted(SCHEMAS))
def test_validator_refuses_invalid_documents(rw_db_module, name):
    schema, coll = SCHEMAS[name], rw_db_module[name]
    doc = coll.find_one()
    assert doc is not None, f"the seed has no document in {name}"
    field = _required_field(schema)
    _refused(coll, doc["_id"], {"$unset": {field: ""}})
    _refused(coll, doc["_id"], {"$set": {field: _wrong_type(schema, field)}})
    enum = _enum_field(schema)
    _refused(coll, doc["_id"], {"$set": {enum: "value-outside-the-set"}})
    assert coll.find_one({"_id": doc["_id"]}) == doc   # nothing was changed


@pytest.fixture(scope="module")
def rw_db_module(client):
    d = build(client, "skincare_test_valid")
    yield d
    client.drop_database(d.name)


# ---------------------------------------------------------------------------------------------------------------
# Unique, partial unique and TTL indexes
# ---------------------------------------------------------------------------------------------------------------
def _copy(doc, **changes):
    d = copy.deepcopy(doc)
    d.update(_id=uuid.uuid4(), **changes)
    return d


def test_unique_indexes(rw_db):
    db = rw_db
    with pytest.raises(DuplicateKeyError, match="uq_users_email"):
        db.users.insert_one(_copy(db.users.find_one({"email": ANA_EMAIL})))
    log = db.daily_logs.find_one({"user_id": ANA})
    with pytest.raises(DuplicateKeyError, match="uq_daily_logs_user_date"):
        db.daily_logs.insert_one(_copy(log, product_uses=[]))
    with_code = db.products.find_one({"barcode": {"$type": "string"}})
    with pytest.raises(DuplicateKeyError, match="uq_products_barcode"):
        db.products.insert_one(_copy(with_code))
    without = db.products.find_one({"barcode": None})
    before = db.products.count_documents({"barcode": None})
    db.products.insert_many([_copy(without, name="Test A"), _copy(without, name="Test B")])
    assert db.products.count_documents({"barcode": None}) == before + 2   # many products may have no barcode
    ingredient = db.ingredients.find_one()
    with pytest.raises(DuplicateKeyError, match="uq_ingredients_inci"):
        db.ingredients.insert_one(_copy(ingredient))
    progress = db.photos.find_one({"kind": "PROGRESS"})
    with pytest.raises(DuplicateKeyError, match="uq_photos_log"):   # one progress photo per log day
        db.photos.insert_one(_copy(progress, object_key=f"photos/{uuid.uuid4()}"))
    analysis_photo = db.photos.find_one({"heatmap_key": {"$gt": ""}})
    with pytest.raises(DuplicateKeyError, match="uq_photos_heatmap"):
        db.photos.insert_one(_copy(analysis_photo, object_key=f"photos/{uuid.uuid4()}"))
    no_heatmap = db.photos.find_one({"kind": "ANALYSIS", "heatmap_key": None})
    db.photos.insert_one(_copy(no_heatmap, object_key=f"photos/{uuid.uuid4()}"))   # many photos without a heat map


def test_ttl_indexes(client):
    db = build(client, "skincare_test_ttl", seed=False, ttl=True)
    try:
        for coll in ("one_time_tokens", "refresh_tokens"):
            ttl = [i for i in db[coll].index_information().values() if "expireAfterSeconds" in i]
            assert len(ttl) == 1, coll
            assert ttl[0]["key"] == [("expires_at", 1)] and ttl[0]["expireAfterSeconds"] == 0, coll
    finally:
        client.drop_database(db.name)


def test_seeded_database_has_no_ttl_index(ro_db):
    for coll in ("one_time_tokens", "refresh_tokens"):
        assert not any("expireAfterSeconds" in i for i in ro_db[coll].index_information().values())


# ---------------------------------------------------------------------------------------------------------------
# Refresh tokens: rotation and reuse detection in multi-document transactions
# ---------------------------------------------------------------------------------------------------------------
def _new_token(old):
    now = datetime.now(timezone.utc).replace(microsecond=0)
    return _copy(old, token_hash=secrets.token_hex(32), revoked=False, expires_at=now + timedelta(days=30),
                 **({"created_at": now} if "created_at" in old else {}))


def test_token_rotation_and_reuse_detection(client, rw_db):
    db = rw_db
    old = db.refresh_tokens.find_one({"user_id": ANA, "revoked": False})
    family = old["family_id"]
    with client.start_session() as s:
        def rotate(session):
            db.refresh_tokens.update_one({"_id": old["_id"], "revoked": False}, {"$set": {"revoked": True}}, session=session)
            db.refresh_tokens.insert_one(_new_token(old), session=session)
        s.with_transaction(rotate)
    assert db.refresh_tokens.count_documents({"family_id": family, "revoked": False}) == 1

    # a second active token in the same family breaks the partial unique index; the whole transaction is undone
    marker = _new_token(old) | {"revoked": True}
    with client.start_session() as s, pytest.raises(DuplicateKeyError, match="uq_refresh_tokens_active_family"):
        def second_active(session):
            db.refresh_tokens.insert_one(marker, session=session)
            db.refresh_tokens.insert_one(_new_token(old), session=session)
        s.with_transaction(second_active)
    assert db.refresh_tokens.count_documents({"_id": marker["_id"]}) == 0

    # the revoked token is presented again: the whole family is revoked
    reused = db.refresh_tokens.find_one({"_id": old["_id"]})
    assert reused["revoked"] is True
    db.refresh_tokens.update_many({"family_id": reused["family_id"]}, {"$set": {"revoked": True}})
    assert db.refresh_tokens.count_documents({"family_id": family, "revoked": False}) == 0


# ---------------------------------------------------------------------------------------------------------------
# Photos: at most 3 per analysis, written with their reference in one transaction
# ---------------------------------------------------------------------------------------------------------------
def test_photo_limit_per_analysis(rw_db):
    db = rw_db
    analysis = db.skin_analyses.find_one({"user_id": ANA})
    free = 3 - len(analysis.get("photo_ids", []))
    aid = str(analysis["_id"])
    for _ in range(free):
        mongosh_json(db.name, f"addAnalysisPhoto('{aid}', 'front', 'image/jpeg')")
    assert len(db.skin_analyses.find_one({"_id": analysis["_id"]})["photo_ids"]) == 3
    before = db.photos.count_documents({})
    out = mongosh(db.name, f"load('functions.js'); try {{ addAnalysisPhoto('{aid}', 'front', 'image/jpeg'); "
                           f"print('ADDED'); }} catch (e) {{ print('CODE ' + e.code); }}")
    assert "CODE -20003" in out
    assert db.photos.count_documents({}) == before   # the photo of the refused call was rolled back


# ---------------------------------------------------------------------------------------------------------------
# GDPR: erasure leaves nothing of the user, export contains every collection of the user
# ---------------------------------------------------------------------------------------------------------------
def test_erase_user_leaves_nothing(rw_db):
    db = rw_db
    keys = sorted(p["object_key"] for p in db.photos.find({"user_id": ANA}))
    others = {c: db[c].count_documents({"user_id": {"$ne": ANA}}) for c in USER_COLLECTIONS}
    result = mongosh_json(db.name, f"eraseUser('{ANA}')")
    assert sorted(result["object_keys"]) == keys and result["photos"] == len(keys)
    assert db.users.count_documents({"_id": ANA}) == 0
    for c in USER_COLLECTIONS:
        assert db[c].count_documents({"user_id": ANA}) == 0, c
        assert db[c].count_documents({}) == others[c], f"{c}: documents of other users were deleted"
    out = mongosh(db.name, f"load('functions.js'); try {{ eraseUser('{ANA}'); }} catch (e) {{ print('CODE ' + e.code); }}")
    assert "CODE -20008" in out   # a second erasure finds no user


def test_export_contains_every_collection_of_the_user(ro_db):
    e = mongosh_json(ro_db.name, f"exportUserJson('{ANA}')")
    assert set(e) == {"exported_at", "user", "consents", "reminders", "analyses", "routines", "daily_logs"}
    assert e["user"]["email"] == ANA_EMAIL
    assert "password_hash" not in json.dumps(e)   # secrets are never exported
    for key, coll in (("consents", "consents"), ("analyses", "skin_analyses"), ("routines", "routines"),
                      ("daily_logs", "daily_logs")):
        assert len(e[key]) == ro_db[coll].count_documents({"user_id": ANA}), key
    text = json.dumps(e)
    keys = [p["object_key"] for p in ro_db.photos.find({"user_id": ANA})]
    assert len(keys) == 6 and all(k in text for k in keys)   # every photo of the user is listed


# ---------------------------------------------------------------------------------------------------------------
# Seed, queries and index use
# ---------------------------------------------------------------------------------------------------------------
def test_seed_rows_per_relational_table(ro_db):
    out = mongosh(ro_db.name, "load('seed.js');")   # seed.js reloads and prints its own count table
    assert "SEED OK: 917 rows in 227 documents" in out


def test_queries_return_expected_counts(ro_db):
    out = mongosh(ro_db.name, "load('functions.js'); load('queries.js');")
    assert "QUERIES OK 18/18" in out, out[-3000:]


def test_main_lookups_use_an_index(ro_db):
    out = mongosh(ro_db.name, "load('explain.js');")
    assert "EXPLAIN OK 7/7" in out, out[-3000:]
    assert not re.search(r"COLLSCAN", out)


def test_expected_counts_equal_oracle_headers():
    mongo = dict(re.findall(r'show\("(Q\d\d)", (\d+),', (MONGO / "queries.js").read_text(encoding="utf-8")))
    oracle = dict(re.findall(r"^-- (Q\d\d) \(rânduri așteptate: (\d+)\)",
                             (MONGO.parent / "oracle" / "queries.sql").read_text(encoding="utf-8"), re.M))
    assert len(mongo) == 18
    assert {q: oracle.get(q) for q in mongo} == mongo
