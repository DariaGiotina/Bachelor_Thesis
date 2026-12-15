"""Parity test (Task D3.6): the numbered queries that exist in both implementations return the same rows.

Oracle runs the SQL of each number from db/oracle/queries.sql as SKINCARE; MongoDB loads db/mongo/queries.js
in mongosh and passes the result arrays back as EJSON. Rows are compared in order, column by column, after
normalising: UUIDs and dates to text (UTC), numbers rounded to 4 decimals, Oracle NULL = MongoDB null.
The four views are compared by row count.

Skipped when Oracle cannot be reached. Environment variables:
  ORACLE_PASSWORD    password of the SKINCARE user (required, otherwise the test is skipped)
  ORACLE_DSN         default localhost:1521/FREEPDB1
"""
from __future__ import annotations

import base64
import datetime as dt
import os
import re
import uuid
from decimal import Decimal
from pathlib import Path

import pytest

from conftest import mongosh_json

oracledb = pytest.importorskip("oracledb")
DB = Path(__file__).resolve().parents[1]
NUMBERS = sorted(set(re.findall(r'show\("(Q\d\d)"', (DB / "mongo" / "queries.js").read_text(encoding="utf-8"))))
VIEWS = ["v_analysis_result", "v_prediction_rank", "v_user_profile", "v_product_safety"]


def oracle_sql(no: str) -> str:
    text = (DB / "oracle" / "queries.sql").read_text(encoding="utf-8")
    m = re.search(rf"^-- {no} \(.*?\n(.*?);\s*$", text, re.S | re.M)
    assert m, f"{no} not found in queries.sql"
    return "\n".join(line for line in m.group(1).splitlines() if not line.startswith("--"))


def norm(v):
    if isinstance(v, dict) and "$date" in v:
        v = v["$date"]
        return v.replace(".000", "").replace("+00:00", "Z") if isinstance(v, str) else v
    if isinstance(v, dict) and v.get("$binary", {}).get("subType") == "04":
        return str(uuid.UUID(bytes=base64.b64decode(v["$binary"]["base64"])))
    if isinstance(v, dict) and "$numberLong" in v:
        return float(v["$numberLong"])
    if isinstance(v, dt.datetime):
        if v.tzinfo:
            v = v.astimezone(dt.timezone.utc)
        return v.strftime("%Y-%m-%dT%H:%M:%SZ")
    if isinstance(v, (int, float, Decimal)) and not isinstance(v, bool):
        return round(float(v), 4)
    return v


@pytest.fixture(scope="module")
def oracle():
    password = os.environ.get("ORACLE_PASSWORD")
    if not password:
        pytest.skip("ORACLE_PASSWORD not set")
    try:
        conn = oracledb.connect(user="skincare", password=password,
                                dsn=os.environ.get("ORACLE_DSN", "localhost:1521/FREEPDB1"))
    except oracledb.Error as e:
        pytest.skip(f"Oracle not reachable: {e}")
    yield conn
    conn.close()


@pytest.fixture(scope="module")
def mongo_results(ro_db):
    names = ", ".join(f"{n}: q{n[1:]}" for n in NUMBERS)
    return mongosh_json(ro_db.name, f"{{{names}}}", prelude="load('functions.js'); load('queries.js');")


def test_eighteen_mirrored_queries():
    assert len(NUMBERS) == 18


@pytest.mark.parametrize("no", NUMBERS)
def test_query_same_rows_as_oracle(oracle, mongo_results, no):
    cur = oracle.cursor()
    cur.execute(oracle_sql(no))
    ora = [[norm(x) for x in row] for row in cur.fetchall()]
    mongo = [[norm(x) for x in d.values()] for d in mongo_results[no]]
    assert mongo == ora


def test_views_same_row_counts(oracle, ro_db):
    cur = oracle.cursor()
    for view in VIEWS:
        cur.execute(f"SELECT COUNT(*) FROM {view}")
        assert ro_db[view].count_documents({}) == cur.fetchone()[0], view
