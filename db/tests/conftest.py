"""Shared fixtures of the database tests: a real mongod, never a mock.

Mocks do not reproduce validators, unique and TTL indexes or transactions, so every test runs against
the local MongoDB server of db/README.md (container ``skincare-mongo``, one-member replica set ``rs0``).
Each test database is built by the repository's own scripts (``setup.js`` and ``seed.js``, run with
mongosh inside the container), so the tests check exactly what the scripts create.

Environment variables (all optional):
  MONGO_URI          default mongodb://localhost:27017/?directConnection=true
  MONGO_CONTAINER    default skincare-mongo (the container that runs mongosh, with db/ at /opt/skincare)
The tests are skipped, not failed, when the server cannot be reached.
"""
from __future__ import annotations

import json
import os
import subprocess
import uuid

import pytest
from pymongo import MongoClient
from pymongo.errors import PyMongoError

URI = os.environ.get("MONGO_URI", "mongodb://localhost:27017/?directConnection=true")
CONTAINER = os.environ.get("MONGO_CONTAINER", "skincare-mongo")
ANA = uuid.UUID("d109b953-449e-5db0-81bc-e29308531c31")   # the seed user with the most data
ANA_EMAIL = "ana.popescu@example.com"
MARK = "@@JSON@@"


def mongosh(database: str, js: str) -> str:
    """Run JavaScript in mongosh inside the container, from /opt/skincare/mongo (so load() finds the scripts)."""
    r = subprocess.run(["docker", "exec", "-w", "/opt/skincare/mongo", CONTAINER, "mongosh", "--quiet",
                        f"mongodb://localhost:27017/{database}", "--eval", js],
                       capture_output=True, encoding="utf-8", errors="replace")
    if r.returncode:
        raise AssertionError(f"mongosh failed ({r.returncode}):\n{r.stdout[-3000:]}\n{r.stderr[-3000:]}")
    return r.stdout


def mongosh_json(database: str, js_expression: str, prelude: str = "load('functions.js');"):
    """Value of a JavaScript expression, passed back as relaxed EJSON on a marked line."""
    out = mongosh(database, f"{prelude} print('{MARK}' + EJSON.stringify({js_expression}, {{relaxed: true}}));")
    line = next((l for l in out.splitlines() if l.startswith(MARK)), None)
    if line is None:
        raise AssertionError("mongosh printed no result line:\n" + out[-3000:])
    return json.loads(line[len(MARK):])


def build(client: MongoClient, name: str, *, seed: bool = True, ttl: bool = False):
    """Drop ``name`` and rebuild it with setup.js (and seed.js). TTL indexes stay off on seeded databases:
    the seed tokens expire before today and would be deleted within a minute."""
    client.drop_database(name)
    mongosh("admin", f"var targetDb = '{name}', withTtl = {'true' if ttl else 'false'}; load('setup.js');")
    if seed:
        out = mongosh(name, "load('seed.js');")
        assert "SEED OK" in out, out[-2000:]
    return client[name]


@pytest.fixture(scope="session")
def client():
    c = MongoClient(URI, uuidRepresentation="standard", tz_aware=True, serverSelectionTimeoutMS=3000)
    try:
        c.admin.command("ping")
        mongosh("admin", "db.adminCommand({ping: 1})")
    except (PyMongoError, AssertionError, FileNotFoundError) as e:
        pytest.skip(f"local MongoDB not reachable ({type(e).__name__}); start it as in db/README.md")
    yield c
    c.close()


@pytest.fixture(scope="session")
def ro_db(client):
    """Seeded database that no test changes (queries, plans, export, parity)."""
    d = build(client, "skincare_test_ro")
    yield d
    client.drop_database(d.name)


@pytest.fixture
def rw_db(client):
    """Freshly seeded database for one test that writes."""
    d = build(client, "skincare_test_rw")
    yield d
    client.drop_database(d.name)
