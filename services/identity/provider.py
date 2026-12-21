"""Narrow Stripe Identity client. No callback, file download, redirects or user-selected endpoints."""
from __future__ import annotations

import http.client
import json
import re
from datetime import date
from urllib.parse import urlencode

from contracts import LINK, REQUEST, SESSION, Unavailable, fingerprint, normal, require, valid

VERSION = "2026-09-30.endive"
ROOT = "/v1/identity/verification_sessions"
DOCUMENTS = ("id_card", "passport", "driving_license")
PURPOSE = "openfatture-rf19-v1"
REPORT = re.compile(r"vr_[a-zA-Z0-9]{6,80}")


class StripeIdentity:
    def __init__(self, key, live, return_url):
        prefix = "rk_live_" if live else "rk_test_"
        require(isinstance(key, str) and key.startswith(prefix) and re.fullmatch(r"[a-zA-Z0-9_]{24,256}", key))
        require(valid(re.compile(r"https://[a-z0-9.-]+/"), return_url))
        self.key = key
        self.live = live
        self.return_url = return_url

    def _api(self, method, path, params=(), *, idempotency=None):
        headers = {"Authorization": "Bearer " + self.key, "Stripe-Version": VERSION, "Accept": "application/json"}
        data = urlencode(params)
        if method == "POST":
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            if idempotency:
                headers["Idempotency-Key"] = idempotency
        elif data:
            path += "?" + data
        # The path is fixed here, never a document, browser or provider URL.
        connection = http.client.HTTPSConnection("api.stripe.com", timeout=4)
        try:
            connection.request(method, ROOT + path, data if method == "POST" else None, headers)
            reply = connection.getresponse()
            require(reply.status == 200 and reply.getheader("Content-Type", "").split(";")[0] == "application/json")
            blob = reply.read(131073)
            require(len(blob) <= 131072)
            result = json.loads(blob)
            require(isinstance(result, dict))
            return result
        except Exception:
            raise Unavailable() from None
        finally:
            connection.close()

    def create(self, request, correlation):
        require(valid(REQUEST, request))
        return self._api("POST", "", [
            ("type", "document"), ("client_reference_id", request), ("return_url", self.return_url),
            ("metadata[purpose]", PURPOSE), ("options[document][require_live_capture]", "true"),
            ("options[document][require_matching_selfie]", "true"),
            *(("options[document][allowed_types][]", document) for document in DOCUMENTS)
        ], idempotency="identity-" + correlation)

    def fetch(self, session, *, results=False):
        require(valid(SESSION, session))
        # DOB access is a separate provider permission. Do not fetch images or document numbers.
        params = [("expand[]", path) for path in ("verified_outputs", "verified_outputs.dob",
                  "last_verification_report", "last_verification_report.document.dob",
                  "last_verification_report.document.expiration_date")] if results else []
        return self._api("GET", "/" + session, params)

    def bound(self, row, request, session=None):
        require(row.get("object") == "identity.verification_session" and row.get("livemode") is self.live)
        require(valid(SESSION, row.get("id")) and (session is None or session == row["id"]))
        require(row.get("client_reference_id") == request and row.get("metadata", {}).get("purpose") == PURPOSE)
        require(row.get("type") == "document")
        return row["id"]

    def inspect(self, row, event, clock):
        sid = self.bound(row, event["request"], event.get("session"))
        require(row.get("redaction") is None)
        opts = row.get("options", {}).get("document", {})
        require(opts.get("require_matching_selfie") is True and opts.get("require_live_capture") is True)
        require(set(opts["allowed_types"]) == set(DOCUMENTS))
        status = row.get("status")
        if status == "requires_input" and not row.get("last_error"):
            link = row.get("url")
            require(valid(LINK, link) and len(link) <= 2048)
            return {"status": "capture", "session": sid, "url": link}
        require(sid == event.get("session"))
        if status == "processing":
            return {"status": "processing", "session": sid}
        if status in ("requires_input", "canceled"):
            return {"status": "mismatch", "session": sid}
        require(status == "verified" and not row.get("last_error"))
        report = row.get("last_verification_report")
        require(isinstance(report, dict) and report.get("object") == "identity.verification_report")
        require(valid(REPORT, report.get("id")) and report.get("livemode") is self.live)
        require(report.get("verification_session") == sid and report.get("type") == "document")
        require(report.get("client_reference_id") in (None, event["request"]))
        document, selfie = report.get("document"), report.get("selfie")
        require(isinstance(document, dict) and isinstance(selfie, dict))
        require(document.get("status") == "verified" and not document.get("error") and document.get("type") in DOCUMENTS)
        require(selfie.get("status") == "verified" and not selfie.get("error"))
        outputs = row.get("verified_outputs")
        require(isinstance(outputs, dict))
        dob = full_date(outputs.get("dob"))
        expires = full_date(document.get("expiration_date"))
        require(dob < clock.date() and full_date(document.get("dob")) == dob)
        if expires < clock.date():
            return {"status": "mismatch", "session": sid}
        first, last = normal(outputs.get("first_name")), normal(outputs.get("last_name"))
        require(normal(document.get("first_name")) == first and normal(document.get("last_name")) == last)
        return {"status": "checked", "session": sid, "report": report["id"],
                "token": fingerprint(event["request"], last, first, dob.strftime("%y-%m-%d"))}

    def redact(self, request, sid):
        require(valid(REQUEST, request) and valid(SESSION, sid))
        row = self.fetch(sid)
        require(row.get("id") == sid and row.get("object") == "identity.verification_session" and row.get("livemode") is self.live)
        if (row.get("redaction") or {}).get("status") in ("processing", "redacted"):
            return
        self.bound(row, request, sid)
        require(row.get("status") in ("verified", "requires_input", "canceled"))
        result = self._api("POST", "/" + sid + "/redact", idempotency="erase-" + sid)
        require(result.get("id") == sid and result.get("livemode") is self.live)
        require((result.get("redaction") or {}).get("status") in ("processing", "redacted"))

    def purge(self, request):
        require(valid(REQUEST, request))
        # The fallback is scheduled before creation. Recover lost responses without persisting a URL.
        page = self._api("GET", "", [("client_reference_id", request), ("limit", "10")])
        require(page.get("object") == "list" and page.get("has_more") is False and isinstance(page.get("data"), list))
        for row in page["data"]:
            if (row.get("redaction") or {}).get("status") in ("processing", "redacted"):
                continue
            self.redact(request, self.bound(row, request))


def full_date(value):
    require(isinstance(value, dict) and all(type(value.get(k)) is int for k in ("year", "month", "day")))
    return date(value["year"], value["month"], value["day"])
