import json, os, sys
import boto3, pytest
from moto import mock_aws

os.environ.update(TABLE_NAME="lab4", AWS_DEFAULT_REGION="eu-north-1",
                  AWS_ACCESS_KEY_ID="x", AWS_SECRET_ACCESS_KEY="x")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
DATA = os.path.join(os.path.dirname(__file__), "..", "testdata")
BUCKET = "lab4-test"


def s3_event(key, etag):
    return {"Records": [{"eventTime": "2026-11-23T12:00:00Z",
            "s3": {"bucket": {"name": BUCKET},
                   "object": {"key": key, "eTag": etag, "size": 100}}}]}


@pytest.fixture
def env():
    with mock_aws():
        ddb = boto3.resource("dynamodb")
        ddb.create_table(TableName="lab4", KeySchema=[{"AttributeName": "PK", "KeyType": "HASH"}],
                         AttributeDefinitions=[{"AttributeName": "PK", "AttributeType": "S"}],
                         ProvisionedThroughput={"ReadCapacityUnits": 5, "WriteCapacityUnits": 5})
        s3 = boto3.client("s3")
        s3.create_bucket(Bucket=BUCKET, CreateBucketConfiguration={"LocationConstraint": "eu-north-1"})
        for f in ("newer", "older", "broken"):
            s3.upload_file(os.path.join(DATA, f"{f}.json"), BUCKET, f"incoming/{f}.json")
        import importlib, lambda_function
        importlib.reload(lambda_function)
        yield lambda_function, ddb.Table("lab4")


def test_parse_event_handles_many_records():
    import lambda_function as lf
    ev = {"Records": s3_event("incoming/a+b.json", "e1")["Records"] * 3}
    out = lf.parse_event(ev)
    assert len(out) == 3 and out[0]["key"] == "incoming/a b.json"


def test_newer_then_older_keeps_newer(env):
    lf, t = env
    lf.lambda_handler(s3_event("incoming/newer.json", "n1"), None)
    lf.lambda_handler(s3_event("incoming/older.json", "o1"), None)
    item = t.get_item(Key={"PK": "REC#1"})["Item"]
    assert item["name"] == "Alice" and item["updatedAt"] == "2026-11-23T12:00:00Z"
    assert t.get_item(Key={"PK": "STAT#rejected_updates"})["Item"]["count"] == 2


def test_older_then_newer_overwrites(env):
    lf, t = env
    lf.lambda_handler(s3_event("incoming/older.json", "o1"), None)
    lf.lambda_handler(s3_event("incoming/newer.json", "n1"), None)
    assert t.get_item(Key={"PK": "REC#1"})["Item"]["name"] == "Alice"
    assert "Item" not in t.get_item(Key={"PK": "STAT#rejected_updates"})


def test_duplicate_event_is_skipped(env):
    lf, t = env
    ev = s3_event("incoming/older.json", "o1")
    lf.lambda_handler(ev, None)
    lf.lambda_handler(ev, None)   # same event again
    assert "Item" not in t.get_item(Key={"PK": "STAT#rejected_updates"})


def test_broken_file_raises_and_is_not_claimed(env):
    lf, t = env
    with pytest.raises(json.JSONDecodeError):
        lf.lambda_handler(s3_event("incoming/broken.json", "b1"), None)
    assert t.scan()["Count"] == 0
