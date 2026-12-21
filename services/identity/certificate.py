"""Verify the one-page AdE individual allocation certificate in an isolated, read-only function."""
from __future__ import annotations

import base64
import hashlib
import hmac
import io
import logging
import os
import re
import warnings
from datetime import datetime
from functools import lru_cache

from contracts import DIGEST, MAX_FILE, Mismatch, fingerprint, match, normal, now, require, valid, valid_request


def birth_suffix(code):
    """The CF carries a two-digit year. Normalize omocodia only in numeric positions."""
    match(re.fullmatch(r"[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]", code))
    numeric = code.translate(str.maketrans("LMNPQRSTUV", "0123456789"))
    month = 1 + "ABCDEHLMPRST".index(code[8])
    day = int(numeric[9:11])
    if day > 40:
        day -= 40
    try:
        # The provider validates the full Gregorian date. The century is absent from the CF.
        datetime(2000 + int(numeric[6:8]), month, day)
    except ValueError:
        raise Mismatch() from None
    return f"{numeric[6:8]}-{month:02d}-{day:02d}"


def holder_token(request, expected, fields, clock):
    """Two copies of the name and CF must agree. Resolve compound names using the exact profile."""
    match(len(fields) == 8)
    taxpayer, name, activity, address, city, capacity, holder, issued = fields
    match(len(taxpayer.split()) == 2 and activity and address and city)
    cf, vat = taxpayer.split()
    match(re.fullmatch("[0-9]{11}", vat) and capacity.split() == [cf, "TITOLARE"] and normal(name) == normal(holder))
    match(re.fullmatch(r"[0-9]{2}/[0-9]{2}/[0-9]{4}", issued))
    try:
        date = datetime.strptime(issued, "%d/%m/%Y").date()
    except ValueError:
        raise Mismatch() from None
    match(date <= clock.date())
    dob = birth_suffix(cf)
    parts = normal(holder).split()
    matches = []
    for i in range(1, len(parts)):
        last, first = " ".join(parts[:i]), " ".join(parts[i:])
        if hmac.compare_digest(fingerprint(request, vat, cf, last, first), expected):
            matches.append(fingerprint(request, last, first, dob))
    match(len(matches) == 1)
    return matches[0]


def fields_from_pdf(content):
    from pypdf import PdfReader

    pdf = PdfReader(io.BytesIO(content), strict=True)
    match(not pdf.is_encrypted and len(pdf.pages) == 1)
    page = pdf.pages[0]
    match(not any(key in page for key in ("/AA", "/Annots")))
    match(not any(key in pdf.trailer["/Root"] for key in ("/OpenAction", "/AA", "/Names", "/XFA", "/Perms")))
    # In this issuer template captions are rendered separately from eight variable lines.
    def lines(mode):
        return [" ".join(s.split()).upper() for s in page.extract_text(extraction_mode=mode).splitlines() if s.strip()]
    plain = lines("plain")
    layout = lines("layout")
    match(len(plain) == 22 and len(layout) == 8 and plain[14:] == layout)
    expected = {
        0: "CERTIFICATO DI ATTRIBUZIONE DEL NUMERO DI PARTITA IVA",
        1: "(IMPRESA INDIVIDUALE / LAVORATORE AUTONOMO)",
        3: "DATI RELATIVI AL TITOLARE/RAPPRESENTANTE",
        5: "DENOMINAZIONE O COGNOME E NOME",
        8: "CODICE FISCALE PARTITA IVA",
        9: "CODICE FISCALE CARICA",
        10: "DENOMINAZIONE O COGNOME E NOME",
        11: "DATA",
        12: "TIPO ATTIVITÀ",
        13: "DOMICILIO FISCALE: INDIRIZZO",
    }
    match(all(plain[i] == caption for i, caption in expected.items()))
    return layout


def authenticate(content, ca_bytes, crl_bytes, ca_pin, signers, clock):
    """No fetching URLs from untrusted input. Deployment owns both the trust anchor and signer list."""
    from asn1crypto import x509 as asn1
    from cryptography import x509
    from cryptography.exceptions import InvalidSignature
    from pyhanko.pdf_utils.misc import PdfReadError
    from pyhanko.pdf_utils.reader import PdfFileReader
    from pyhanko.sign.validation.errors import SignatureValidationError
    from pyhanko.sign.validation import validate_pdf_signature
    from pyhanko.sign.validation.status import SignatureCoverageLevel
    from pyhanko_certvalidator import ValidationContext

    require(valid(DIGEST, ca_pin) and hmac.compare_digest(hashlib.sha256(ca_bytes).hexdigest(), ca_pin))
    require(signers and all(valid(DIGEST, pin) for pin in signers))
    ca = x509.load_der_x509_certificate(ca_bytes)
    require(ca.extensions.get_extension_for_class(x509.BasicConstraints).value.ca)
    require(ca.not_valid_before_utc <= clock < ca.not_valid_after_utc)
    crl = x509.load_der_x509_crl(crl_bytes)
    require(crl.issuer == ca.subject and crl.is_signature_valid(ca.public_key()))
    require(crl.next_update_utc and crl.last_update_utc <= clock < crl.next_update_utc)
    match(content.startswith(b"%PDF-") and content.rstrip().endswith(b"%%EOF"))
    try:
        pdf = PdfFileReader(io.BytesIO(content), strict=True)
        match(len(pdf.embedded_signatures) == 1)
        signature = pdf.embedded_signatures[0]
        leaf = signature.signer_cert.dump()
        match(hashlib.sha256(leaf).hexdigest() in signers)
        signer = x509.load_der_x509_certificate(leaf)
        signer.verify_directly_issued_by(ca)
        match(signer.not_valid_before_utc <= clock < signer.not_valid_after_utc)
        match(signature.self_reported_timestamp and signer.not_valid_before_utc <= signature.self_reported_timestamp <= clock)
        match("non_repudiation" in signature.signer_cert.key_usage_value.native)
        match(crl.get_revoked_certificate_by_serial_number(signer.serial_number) is None)
        context = ValidationContext(trust_roots=[asn1.Certificate.load(ca_bytes)], allow_fetching=False,
                                    revocation_mode="require", crls=[crl_bytes])
        status = validate_pdf_signature(signature, signer_validation_context=context)
        match(status.bottom_line and status.valid and status.intact and status.trusted
              and status.coverage == SignatureCoverageLevel.ENTIRE_FILE)
    except (ValueError, KeyError, TypeError, IndexError, PdfReadError, SignatureValidationError, InvalidSignature):
        raise Mismatch() from None


def read_object(s3, bucket, key, limit, descriptor=None):
    response = s3.get_object(Bucket=bucket, Key=key, ExpectedBucketOwner=os.environ["ACCOUNT"], ChecksumMode="ENABLED")
    body = response["Body"]
    try:
        require(0 < response["ContentLength"] <= limit)
        if descriptor:
            require(response["ContentLength"] == descriptor["bytes"] and response["ContentType"] == "application/pdf")
            require(response["ServerSideEncryption"] == "AES256")
            require(response.get("ChecksumSHA256") == base64.b64encode(bytes.fromhex(descriptor["sha256"])).decode())
        raw = body.read(limit + 1)
        require(len(raw) == response["ContentLength"])
        if descriptor:
            require(hmac.compare_digest(hashlib.sha256(raw).hexdigest(), descriptor["sha256"]))
        return raw
    finally:
        body.close()


@lru_cache(maxsize=1)
def storage():
    import boto3
    from botocore.config import Config
    return boto3.client("s3", config=Config(connect_timeout=2, read_timeout=4, retries={"total_max_attempts": 1}))


def verify(event, s3, clock):
    valid_request(event, clock, allow_session=False)
    request = event["request"]
    base = {"request": request, "correlation": event["correlation"]}
    raw = read_object(s3, os.environ["INBOX"], "proof/" + request + "/certificate", MAX_FILE, event["file"])
    trust = os.environ["TRUST_BUCKET"]
    ca = read_object(s3, trust, "identity/authority.der", 64 * 1024)
    crl = read_object(s3, trust, "identity/current.crl", 32 * 1024 * 1024)
    from pypdf.errors import PdfReadError
    try:
        authenticate(raw, ca, crl, os.environ["AUTHORITY_SHA256"], os.environ["ISSUER_SHA256"].split(","), clock)
        name_token = holder_token(request, event["holder"], fields_from_pdf(raw), clock)
    except (Mismatch, PdfReadError):
        return {**base, "status": "mismatch"}
    return {**base, "status": "match", "token": name_token}


def handler(event, context):
    # PDF library warnings can contain untrusted text. Return a fixed, non-identifying failure.
    logging.disable(logging.CRITICAL)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return verify(event, storage(), now())
    except Exception:
        print("IdentityServiceUnavailable")
        return {"status": "unavailable"}
