"""Lab 4, variant 4: "latest wins" upsert from S3 files into DynamoDB.

Input file (incoming/*.json): a JSON array of records, each with
"id" and "updatedAt" (ISO 8601 UTC, e.g. "2026-11-23T10:00:00Z") plus any data fields.
"""
import json
import os
import time
import urllib.parse
from datetime import datetime, timezone
from decimal import Decimal

import boto3
from botocore.exceptions import ClientError

IDEMP_TTL_SEC = 3 * 24 * 3600          # idempotency records live 3 days
STAT_PK = "STAT#rejected_updates"       # counter of updates rejected by the condition

s3 = boto3.client("s3")
table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])


def log(level, msg, **fields):
    print(json.dumps({"level": level, "msg": msg, **fields}, ensure_ascii=False, default=str))


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------- 1. Event parsing: the only place that knows the S3 event format ----------

def parse_event(event):
    """Return a list of plain dicts, one per S3 record in the event."""
    result = []
    for rec in event.get("Records", []):
        s3info = rec["s3"]
        obj = s3info["object"]
        result.append({
            "bucket": s3info["bucket"]["name"],
            "key": urllib.parse.unquote_plus(obj["key"]),
            "version": obj.get("versionId") or obj.get("eTag", ""),
            "size": obj.get("size", 0),
            "event_time": rec.get("eventTime"),
        })
    return result


# ---------- 2. Business logic: knows nothing about S3 events ----------

def upsert_latest(tbl, item):
    """Write item only if it is new or newer than the stored one.
    Returns "written" or "rejected"."""
    try:
        tbl.put_item(
            Item=item,
            ConditionExpression="attribute_not_exists(PK) OR updatedAt < :u",
            ExpressionAttributeValues={":u": item["updatedAt"]},
        )
        return "written"
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
        return "rejected"


def count_rejected_naive(tbl, n):
    """WRONG on purpose (read-modify-write), only for the experiment.
    Enable with env var COUNTER_MODE=naive."""
    cur = tbl.get_item(Key={"PK": STAT_PK}).get("Item", {}).get("count", 0)
    time.sleep(1)  # widen the race window so the lost update is visible
    tbl.put_item(Item={"PK": STAT_PK, "count": cur + n, "updatedAt": now_iso()})


def count_rejected(tbl, n):
    """Atomic counter, no prior read."""
    if n and os.environ.get("COUNTER_MODE") == "naive":
        count_rejected_naive(tbl, n)
    elif n:
        tbl.update_item(
            Key={"PK": STAT_PK},
            UpdateExpression="ADD #c :n SET updatedAt = :now",
            ExpressionAttributeNames={"#c": "count"},
            ExpressionAttributeValues={":n": n, ":now": now_iso()},
        )


def process_records(tbl, records, source):
    """records: list of dicts with id, updatedAt and data fields."""
    stats = {"written": 0, "rejected": 0, "invalid": 0}
    for r in records:
        if not isinstance(r, dict) or not r.get("id") or not isinstance(r.get("updatedAt"), str):
            stats["invalid"] += 1
            log("WARN", "invalid record skipped", record=r, source=source)
            continue
        item = {k: v for k, v in r.items() if k != "id"}
        item["PK"] = f"REC#{r['id']}"
        item["sourceFile"] = source
        outcome = upsert_latest(tbl, item)
        stats[outcome] += 1
        log("INFO", f"record {outcome}", id=r["id"], updatedAt=r["updatedAt"], source=source)
    count_rejected(tbl, stats["rejected"])
    return stats


# ---------- 3. Idempotency ----------

def claim(tbl, idem_key):
    """True on first processing of this upload, False for a duplicate event."""
    try:
        tbl.put_item(
            Item={"PK": f"IDEMP#{idem_key}", "processedAt": now_iso(),
                  "ttl": int(time.time()) + IDEMP_TTL_SEC},
            ConditionExpression="attribute_not_exists(PK)",
        )
        return True
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
        return False


# ---------- Handler: glue only ----------

def lambda_handler(event, context):
    log("INFO", "event received", event=event)
    for obj in parse_event(event):
        idem_key = f"{obj['bucket']}/{obj['key']}#{obj['version']}"
        # Read and parse BEFORE claiming: a broken file raises here, is retried
        # and lands in the on-failure destination instead of being marked done.
        body = s3.get_object(Bucket=obj["bucket"], Key=obj["key"])["Body"].read()
        records = json.loads(body, parse_float=Decimal)
        if not isinstance(records, list):
            raise ValueError("file must contain a JSON array")
        if not claim(table, idem_key):
            log("INFO", "duplicate, skipped", key=idem_key)
            continue
        stats = process_records(table, records, obj["key"])
        log("INFO", "file processed", key=idem_key, size=obj["size"], **stats)
    return {"ok": True}
