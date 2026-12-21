"""Private, synchronous broker. The browser only chooses to start, check or withdraw."""
from __future__ import annotations

import hmac
import json
import logging
import math
import os
import re
from functools import lru_cache

from contracts import DIGEST, REQUEST, SESSION, Mismatch, fingerprint, now, require, valid, valid_request
from provider import StripeIdentity

MAX_DELAY = 900
VISIBILITY = 6 * 3600


@lru_cache(maxsize=4)
def client(service):
    import boto3
    from botocore.config import Config
    return boto3.client(service, config=Config(connect_timeout=2, read_timeout=10 if service == "lambda" else 3,
                                                retries={"total_max_attempts": 1}))


def provider():
    env = os.environ["STAGE"]
    require(env in ("prod", "dev"))
    key = client("secretsmanager").get_secret_value(SecretId=os.environ["PROVIDER_SECRET"], VersionStage="AWSCURRENT")
    return StripeIdentity(key["SecretString"], env == "prod", os.environ["RETURN_URL"])


def verify_certificate(event):
    arn = os.environ["CERTIFICATE_ARN"]
    require(re.fullmatch(r"arn:aws:lambda:eu-south-1:[0-9]{12}:function:openfatture-(?:prod|dev)-identity-certificate:[1-9][0-9]*", arn))
    require(arn.split(":")[4] == os.environ["ACCOUNT"] and ":openfatture-" + os.environ["STAGE"] + "-" in arn)
    minimal = {k: v for k, v in event.items() if k != "session"}
    result = client("lambda").invoke(FunctionName=arn, InvocationType="RequestResponse", Payload=json.dumps(minimal).encode())
    require(result.get("StatusCode") == 200 and not result.get("FunctionError"))
    with result["Payload"] as body:
        raw = body.read(1025)
    require(len(raw) <= 1024)
    return json.loads(raw)


def schedule(request, due):
    # Schedule before creating a session. No provider identifier, URL, token or document goes on SQS.
    delay = min(MAX_DELAY, max(0, due - int(now().timestamp())))
    sent = client("sqs").send_message(QueueUrl=os.environ["CLEANUP_QUEUE"], DelaySeconds=delay,
                                      MessageBody=json.dumps({"request": request, "due": due}))
    require(sent.get("MessageId"))


def cleanup(event):
    require(len(event["Records"]) == 1)
    row = event["Records"][0]
    require(row["eventSource"] == "aws:sqs" and row["eventSourceARN"] == os.environ["CLEANUP_ARN"])
    payload = json.loads(row["body"])
    require(payload.keys() == {"request", "due"} and valid(REQUEST, payload["request"]) and type(payload["due"]) is int)
    remaining = payload["due"] - int(now().timestamp())
    if remaining > 0:
        # Keep the original encrypted message. Do not create a recursive queue of delayed copies.
        require(remaining <= 86520)
        client("sqs").change_message_visibility(QueueUrl=os.environ["CLEANUP_QUEUE"], ReceiptHandle=row["receiptHandle"],
                                               VisibilityTimeout=min(remaining, VISIBILITY))
        return {"batchItemFailures": [{"itemIdentifier": row["messageId"]}]}
    provider().purge(payload["request"])
    return {"batchItemFailures": []}


def erase(event):
    require(event.keys() == {"action", "request", "session"})
    require(valid(REQUEST, event["request"]) and valid(SESSION, event["session"]))
    try:
        provider().redact(event["request"], event["session"])
    except Exception:
        # A session still processing cannot be redacted. Retry promptly, keeping the expiry fallback too.
        schedule(event["request"], int(now().timestamp()) + 60)
        raise
    return {"redaction_requested": True}  # Stripe accepted redaction. Its final physical purge is asynchronous.


def check(event):
    clock = now()
    expiry = valid_request(event, clock)
    request, correlation, session = event["request"], event["correlation"], event.get("session")
    base = {"request": request, "correlation": correlation}
    if session:
        base["session"] = session

    def verdict(ok, report=""):
        status = "verified" if ok else "mismatch"
        digest = fingerprint("selfie-v1", correlation, event["file"]["sha256"], session or "", report, status)
        return {**base, "status": status, "evidence": digest}

    cert = verify_certificate(event)
    require(isinstance(cert, dict) and cert.get("request") == request and cert.get("correlation") == correlation)
    if cert.get("status") == "mismatch":
        return verdict(False)
    require(cert.keys() == {"status", "token", "request", "correlation"} and cert.get("status") == "match")
    require(valid(DIGEST, cert["token"]))
    require(now() < expiry)
    stripe = provider()
    if session:
        row = stripe.fetch(session, results=True)
    else:
        schedule(request, math.ceil(expiry.timestamp()) + 60)
        require(now() < expiry)
        row = stripe.create(request, correlation)
    try:
        answer = stripe.inspect(row, event, now())
    except Mismatch:
        require(session is not None)
        return verdict(False)
    require(now() < expiry)
    if answer["status"] in ("capture", "processing"):
        return {**base, **answer}
    require(session and session == answer["session"])
    if answer["status"] == "mismatch":
        return verdict(False)
    require(answer["status"] == "checked")
    return verdict(hmac.compare_digest(answer["token"], cert["token"]), answer["report"])


def handler(event, context):
    logging.disable(logging.CRITICAL)
    try:
        if "Records" in event:
            return cleanup(event)
        if event.get("action") == "erase":
            return erase(event)
        return check(event)
    except Exception:
        if isinstance(event, dict) and "Records" in event:
            # SQS retains the record on failure. Never include a provider error, request or receipt handle.
            raise RuntimeError("Identity cleanup deferred") from None
        print("IdentityServiceUnavailable")
        return {"status": "unavailable"}
