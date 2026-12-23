"""Synthetic fixtures only. No account, external requests or face images are required."""
from __future__ import annotations

import json
import os
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock, patch

import broker
from certificate import birth_suffix, holder_token
from contracts import Mismatch, Unavailable, fingerprint
from provider import DOCUMENTS, PURPOSE, StripeIdentity

NOW = datetime(2026, 12, 21, 12, tzinfo=timezone.utc)
REQUEST = "vfy_01JZ8X2Q4M7N3P5R6S7T8V9W0X"
SESSION = "vs_test123456789"
LINK = "https://verify.stripe.com/start/synthetic_token#demo"
# Dates, identifiers and spellings below are synthetic. Profile checksums belong to the domain package.
CF = "TSTDMO90A41Z999X"
VAT = "00000000000"
LAST, FIRST = "DE TEST", "DEMO ROSA"
HOLDER = fingerprint(REQUEST, VAT, CF, LAST, FIRST)
FIELDS = [CF + " " + VAT, LAST + " " + FIRST, "ACTIVITY", "ADDRESS", "CITY",
          CF + " TITOLARE", LAST + " " + FIRST, "01/12/2026"]
EVENT = {"action": "check", "request": REQUEST, "correlation": "1" * 64, "holder": HOLDER,
         "expires": "2026-12-22T11:00:00.000Z",
         "file": {"slot": "certificate", "content_type": "application/pdf", "sha256": "2" * 64, "bytes": 2000}}
TOKEN = fingerprint(REQUEST, LAST, FIRST, "90-01-01")
CERT = {"status": "match", "request": REQUEST, "correlation": EVENT["correlation"], "token": TOKEN}


def stripe():
    return StripeIdentity("rk_test_" + "Z" * 36, False, "https://test.example.org/")


def row(status="verified"):
    return {"id": SESSION, "object": "identity.verification_session", "status": status, "livemode": False,
            "client_reference_id": REQUEST, "metadata": {"purpose": PURPOSE}, "url": LINK, "type": "document",
            "options": {"document": {"require_matching_selfie": True, "require_live_capture": True,
                                     "allowed_types": list(DOCUMENTS)}},
            "verified_outputs": {"first_name": FIRST, "last_name": LAST, "dob": {"year": 1990, "month": 1, "day": 1}},
            "last_verification_report": {
                "id": "vr_example123456", "object": "identity.verification_report", "livemode": False,
                "verification_session": SESSION, "type": "document", "selfie": {"status": "verified"},
                "document": {"status": "verified", "type": "id_card", "first_name": FIRST, "last_name": LAST,
                             "dob": {"year": 1990, "month": 1, "day": 1},
                             "expiration_date": {"year": 2032, "month": 12, "day": 1}}}}


class Flow(unittest.TestCase):
    def setUp(self):
        self.provider = stripe()
        self.api = self.provider._api = Mock()
        self.schedule = Mock()
        self.verify = Mock(return_value=CERT.copy())
        for patcher in [patch.object(broker, "now", return_value=NOW), patch.object(broker, "provider", return_value=self.provider),
                        patch.object(broker, "verify_certificate", self.verify), patch.object(broker, "schedule", self.schedule)]:
            patcher.start()
            self.addCleanup(patcher.stop)

    def invoke(self, bound=False, **changes):
        return broker.handler({**EVENT, **({"session": SESSION} if bound else {}), **changes}, None)

    def test_create_and_check(self):
        self.assertEqual(holder_token(REQUEST, HOLDER, FIELDS, NOW), TOKEN)
        self.api.return_value = row("requires_input")
        start = self.invoke()
        self.assertEqual(start["status"], "capture")
        self.assertEqual(start["url"], LINK)
        self.schedule.assert_called_once_with(REQUEST, int(NOW.timestamp()) + 23 * 3600 + 60)
        method, path, params = self.api.call_args.args
        self.assertEqual((method, path), ("POST", ""))
        self.assertEqual(dict(params)["options[document][require_matching_selfie]"], "true")
        self.assertEqual(dict(params)["options[document][require_live_capture]"], "true")
        self.assertEqual(dict(params)["client_reference_id"], REQUEST)
        self.assertEqual(self.api.call_args.kwargs["idempotency"], "identity-" + EVENT["correlation"])
        for secret in (CF, VAT, HOLDER, FIRST, LAST, EVENT["file"]["sha256"]):
            self.assertNotIn(secret, repr(params))
        self.api.return_value = row()
        result = self.invoke(bound=True)
        self.assertEqual(result["status"], "verified")
        self.assertEqual(sorted(result), ["correlation", "evidence", "request", "session", "status"])
        self.assertEqual(len(result["evidence"]), 64)
        self.assertNotIn(TOKEN, str(result))
        self.assertNotIn("files", repr(self.api.call_args))
        self.assertIn("verified_outputs.dob", repr(self.api.call_args))
        self.assertEqual(self.verify.call_count, 2)

    def test_no_session_no_success(self):
        self.api.return_value = row()
        self.assertEqual(self.invoke(), {"status": "unavailable"})
        self.schedule.side_effect = OSError("private")
        self.api.reset_mock()
        self.assertEqual(self.invoke(), {"status": "unavailable"})
        self.api.assert_not_called()

    def test_certificate_failure_precedes_capture(self):
        self.verify.return_value = {**CERT, "status": "mismatch"}
        self.assertEqual(self.invoke()["status"], "mismatch")
        self.verify.return_value = {**CERT, "correlation": "8" * 64}
        self.assertEqual(self.invoke(), {"status": "unavailable"})
        self.api.assert_not_called()
        self.schedule.assert_not_called()

    def test_rejects_bad_requests_before_any_processing(self):
        for change in ({"action": "complete"}, {"session": "/vs_other"}, {"file": {**EVENT["file"], "bytes": True}},
                       {"request": REQUEST + "/../"}, {"expires": "2026-12-21T11:30:00.000Z"},
                       {"expires": "2026-12-24T11:30:00.000Z"}, {"approved": True}, {"holder": "a" * 65},
                       {"file": {**EVENT["file"], "slot": "front"}}, {"file": {**EVENT["file"], "bytes": 6_000_000}}):
            self.assertEqual(self.invoke(**change), {"status": "unavailable"})
        self.verify.assert_not_called()
        self.api.assert_not_called()

    def test_fail_closed_on_mixed_provider_results(self):
        for key, value in [
            ("id", "vs_unrelated"), ("livemode", True), ("client_reference_id", "other"), ("metadata.purpose", "other"),
            ("redaction", {"status": "processing"}), ("type", "id_number"), ("verified_outputs", None),
            ("last_verification_report.livemode", True), ("last_verification_report.verification_session", "vs_other"),
            ("last_verification_report.selfie.status", "unverified"), ("last_verification_report.selfie", None),
            ("last_verification_report.document.status", "unverified"), ("last_verification_report.document.error", "failed"),
            ("last_verification_report.document.type", "other"), ("last_verification_report.document.first_name", "OTHER"),
            ("options.document.require_matching_selfie", False), ("options.document.require_live_capture", False),
            ("verified_outputs.dob.day", None), ("verified_outputs.dob.month", 14),
            ("last_verification_report.document.expiration_date", None),
            ("last_verification_report.document.dob", None), ("last_verification_report.document.dob.year", 1890),
        ]:
            with self.subTest(field=key):
                record = self.api.return_value = row()
                parts = key.split(".")
                for part in parts[:-1]:
                    record = record[part]
                record[parts[-1]] = value
                self.assertEqual(self.invoke(bound=True), {"status": "unavailable"})

    def test_wrong_document_or_selfie_is_not_approval(self):
        for status in ("requires_input", "canceled", "processing"):
            self.api.return_value = {**row(status), "last_error": {"reason": "private"}}
            result = self.invoke(bound=True)
            self.assertEqual(result["status"], "processing" if status == "processing" else "mismatch")
            self.assertNotIn("private", str(result))
        for key in ("first_name", "last_name", "dob", "expiration_date"):
            r = self.api.return_value = row()
            doc = r["last_verification_report"]["document"]
            if key == "expiration_date":
                doc[key]["year"] = 2024
            elif key == "dob":
                doc["dob"]["day"] = r["verified_outputs"]["dob"]["day"] = 2
            else:
                r["verified_outputs"][key] = doc[key] = "OTHER"
            self.assertEqual(self.invoke(bound=True)["status"], "mismatch")

    def test_never_returns_a_foreign_url(self):
        for url in ("http://verify.stripe.com/start/x", LINK + "?next=evil", "https://verify.stripe.com.evil/start/x",
                    "https://verify.stripe.com/start/../q", "https://verify.stripe.com/start/a%0d"):
            self.api.return_value = {**row("requires_input"), "url": url}
            self.assertEqual(self.invoke(), {"status": "unavailable"})

    def test_withdrawal_and_deferred_cleanup(self):
        event = {"action": "erase", "request": REQUEST, "session": SESSION}
        result = {**row(), "redaction": {"status": "processing"}}
        self.api.side_effect = [row("requires_input"), result]
        self.assertEqual(broker.handler(event, None), {"redaction_requested": True})
        self.assertEqual(self.api.call_args.args[1], "/" + SESSION + "/redact")
        self.api.side_effect = [row("processing")]
        self.assertEqual(broker.handler(event, None), {"status": "unavailable"})
        self.schedule.assert_called_once()
        self.api.side_effect = [result]
        self.assertEqual(broker.handler(event, None), {"redaction_requested": True})
        self.api.side_effect = [{**row(), "client_reference_id": "unexpected"}]
        self.assertEqual(broker.handler(event, None), {"status": "unavailable"})
        self.assertEqual(self.api.call_args.args[0], "GET")

    def test_errors_are_opaque(self):
        self.api.side_effect = RuntimeError("sensitive provider message " + CF)
        self.assertEqual(self.invoke(bound=True), {"status": "unavailable"})


class Controls(unittest.TestCase):
    def test_compound_names_and_omocodia(self):
        self.assertEqual(birth_suffix(CF), "90-01-01")
        self.assertEqual(birth_suffix("TSTDMOVLA4MZVVVX"), "90-01-01")
        self.assertEqual(holder_token(REQUEST, HOLDER, FIELDS, NOW), TOKEN)
        for index, value in [(0, CF + " 00000000001"), (1, "OTHER"), (5, CF + " ALTRO"), (6, "OTHER"),
                             (7, "04/01/2030"), (7, "31/02/2026")]:
            changed = FIELDS.copy()
            changed[index] = value
            with self.assertRaises(Mismatch):
                holder_token(REQUEST, HOLDER, changed, NOW)
        for code in ("", "TSTDMO90A81Z999X", "TSTDMO90B31Z999X"):
            with self.assertRaises(Mismatch):
                birth_suffix(code)

    @patch.dict(os.environ, CLEANUP_ARN="queue", CLEANUP_QUEUE="url")
    def test_cleanup_retries_without_requeue_and_checks_scope(self):
        message = {"eventSource": "aws:sqs", "eventSourceARN": "queue", "receiptHandle": "receipt", "messageId": "id"}
        def go(seconds):
            body = json.dumps({"request": REQUEST, "due": int(NOW.timestamp()) + seconds})
            return broker.handler({"Records": [{**message, "body": body}]}, None)
        with patch.object(broker, "client") as client, patch.object(broker, "provider") as provider, patch.object(broker, "now", return_value=NOW):
            self.assertEqual(go(60000), {"batchItemFailures": [{"itemIdentifier": "id"}]})
            client.return_value.change_message_visibility.assert_called_once_with(
                QueueUrl="url", ReceiptHandle="receipt", VisibilityTimeout=21600)
            self.assertEqual(go(0), {"batchItemFailures": []})
            provider.return_value.purge.assert_called_once_with(REQUEST)
            message["eventSourceARN"] = "another"
            with self.assertRaisesRegex(RuntimeError, "^Identity cleanup deferred$"):
                go(0)

    def test_fallback_only_redacts_our_request(self):
        p = stripe()
        listing = {"object": "list", "has_more": False, "data": [row()]}
        p._api = Mock(side_effect=[listing, row(), {**row(), "redaction": {"status": "processing"}}])
        p.purge(REQUEST)
        self.assertIn(("client_reference_id", REQUEST), p._api.call_args_list[0].args[2])
        self.assertEqual(p._api.call_count, 3)
        p._api = Mock(return_value={**listing, "data": [{**row(), "client_reference_id": "different"}]})
        with self.assertRaises(Unavailable):
            p.purge(REQUEST)
        self.assertEqual(p._api.call_count, 1)

    @patch("provider.http.client.HTTPSConnection")
    def test_exact_provider_endpoint_and_no_redirects(self, connection):
        p = stripe()
        resp = connection.return_value.getresponse.return_value
        resp.status = 302
        with self.assertRaises(Unavailable):
            p.fetch(SESSION)
        connection.assert_called_once_with("api.stripe.com", timeout=4)
        resp.status = 200
        resp.getheader.return_value = "application/json"
        resp.read.return_value = json.dumps(row()).encode()
        self.assertEqual(p.fetch(SESSION)["id"], SESSION)
        with self.assertRaises(Unavailable):
            StripeIdentity(p.key, True, p.return_url)
        with self.assertRaises(Unavailable):
            p.fetch("vs_a/b")
