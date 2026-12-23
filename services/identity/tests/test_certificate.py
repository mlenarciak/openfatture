"""An ephemeral test CA and a blank synthetic PDF. No real identities or network calls."""
import hashlib
import io
import base64
import os
import unittest
from datetime import timedelta
from unittest.mock import Mock, patch

from asn1crypto import keys, x509 as asn1
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat
from pyhanko.pdf_utils import generic
from pyhanko.pdf_utils.incremental_writer import IncrementalPdfFileWriter
from pyhanko.pdf_utils.writer import PdfFileWriter, PageObject
from pyhanko.sign import signers
from pyhanko_certvalidator.registry import SimpleCertificateStore

from certificate import authenticate, fields_from_pdf, read_object
from contracts import Mismatch, Unavailable, now


def digest(data):
    return hashlib.sha256(data).hexdigest()


def key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def name(label):
    return x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, label)])


def issue(subject, public, issuer, authority, root=False):
    usage = x509.KeyUsage(True, not root, False, False, False, root, root, False, False)
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(issuer)
            .not_valid_before(now() - timedelta(days=1)).not_valid_after(now() + timedelta(days=30))
            .serial_number(x509.random_serial_number()).public_key(public)
            .add_extension(x509.BasicConstraints(ca=root, path_length=None), critical=True)
            .add_extension(usage, critical=True)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(public), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(authority.public_key()), critical=False))
    if not root:
        point = x509.DistributionPoint([x509.UniformResourceIdentifier("https://offline.invalid/test.crl")],
                                       None, None, None)
        cert = cert.add_extension(x509.CRLDistributionPoints([point]), critical=False)
    return cert.sign(authority, hashes.SHA256())


def revocations(issuer, authority, revoked=None, stale=False):
    crl = (x509.CertificateRevocationListBuilder().issuer_name(issuer).last_update(now() - timedelta(days=1))
           .next_update(now() + timedelta(hours=-1 if stale else 12))
           .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(authority.public_key()), critical=False))
    if revoked:
        rev = (x509.RevokedCertificateBuilder().serial_number(revoked.serial_number)
               .revocation_date(now() - timedelta(hours=6)).build())
        crl = crl.add_revoked_certificate(rev)
    return crl.sign(authority, hashes.SHA256()).public_bytes(Encoding.DER)


def page():
    pdf = PdfFileWriter()
    contents = pdf.add_object(generic.StreamObject(stream_data=b"% synthetic content\n"))
    pdf.insert_page(PageObject(contents, [0, 0, 500, 500]))
    return pdf


class Certificate(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        issuer, authority, private = name("Synthetic authority"), key(), key()
        cls.ca = issue(issuer, authority.public_key(), issuer, authority, True).public_bytes(Encoding.DER)
        leaf = issue(name("Synthetic issuer"), private.public_key(), issuer, authority)
        der = leaf.public_bytes(Encoding.DER)
        cls.pin = digest(der)
        cls.crl = revocations(issuer, authority)
        cls.stale = revocations(issuer, authority, stale=True)
        cls.revoked = revocations(issuer, authority, revoked=leaf)
        cls.untrusted = revocations(issuer, private)
        signer = signers.SimpleSigner(
            asn1.Certificate.load(der),
            keys.PrivateKeyInfo.load(private.private_bytes(Encoding.DER, PrivateFormat.PKCS8, NoEncryption())),
            SimpleCertificateStore())
        cls.content = signers.sign_pdf(page(), signers.PdfSignatureMetadata(field_name="Proof"), signer).getvalue()

    def check(self, content=None, crl=None, ca_pin=None, signer=None):
        authenticate(content or self.content, self.ca, crl or self.crl, ca_pin or digest(self.ca),
                     [signer or self.pin], now())

    def test_entire_file_and_current_offline_crl_required(self):
        self.check()
        for crl in (self.stale, self.untrusted):
            with self.assertRaises(Unavailable):
                self.check(crl=crl)
        with self.assertRaises(Unavailable):
            self.check(ca_pin="0" * 64)
        with self.assertRaises(Mismatch):
            self.check(crl=self.revoked)
        with self.assertRaises(Mismatch):
            self.check(signer="0" * 64)

    def test_malformed_unsigned_and_modified_files_fail(self):
        unsigned = io.BytesIO()
        page().write(unsigned)
        changed = self.content.replace(b"synthetic content", b"untrusted content")
        self.assertNotEqual(changed, self.content)
        extra = IncrementalPdfFileWriter(io.BytesIO(self.content))
        extra.root[generic.pdf_name("/Changed")] = generic.BooleanObject(True)
        extra.update_root()
        revised = io.BytesIO()
        extra.write(revised)
        for data in (b"other", b"%PDF-1.7\n%%EOF", unsigned.getvalue(), changed, revised.getvalue()):
            with self.subTest(length=len(data)), self.assertRaises(Mismatch):
                self.check(content=data)

    def test_a_valid_signature_alone_does_not_make_an_allocation_certificate(self):
        with self.assertRaises(Mismatch):
            fields_from_pdf(self.content)

    def test_recheck_the_uploaded_bytes_and_close_even_on_failure(self):
        raw = self.content
        descriptor = {"sha256": digest(raw), "bytes": len(raw)}
        fields = {"ContentType": "application/pdf", "ContentLength": len(raw),
                  "ServerSideEncryption": "AES256",
                  "ChecksumSHA256": base64.b64encode(hashlib.sha256(raw).digest()).decode()}
        with patch.dict(os.environ, ACCOUNT="000000000000"):
            for change in ({}, {"ContentLength": 0}, {"ContentType": "text/plain"},
                           {"ServerSideEncryption": None}, {"ChecksumSHA256": ""},
                           {"Body": io.BytesIO(b"X" * len(raw))}):
                storage = Mock()
                response = {**fields, "Body": io.BytesIO(raw), **change}
                storage.get_object.return_value = response
                def read():
                    return read_object(storage, "private", "proof", len(raw), descriptor)
                if change:
                    with self.assertRaises(Unavailable):
                        read()
                else:
                    self.assertEqual(read(), raw)
                self.assertTrue(response["Body"].closed)
                storage.get_object.assert_called_once_with(
                    Bucket="private", Key="proof", ExpectedBucketOwner="000000000000", ChecksumMode="ENABLED")
