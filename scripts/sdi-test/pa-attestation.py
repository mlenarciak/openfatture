"""Read the two bounded files of an SdI TEST AT ZIP in memory, never extract to disk."""
import base64
import hashlib
import io
import json
import re
import stat
import sys
import zipfile


def read_attestation(raw, invoice, archive):
    if not 0 < len(raw) <= 5 * 1024 * 1024 or not raw.startswith(b'PK\x03\x04'):
        raise ValueError('bad archive size or signature')
    if not re.fullmatch(r'IT\d{11}_PA4[A-Z0-9]{2}\.xml\.p7m', invoice, re.ASCII):
        raise ValueError('unexpected invoice')
    if not re.fullmatch(re.escape(invoice[:-8]) + r'_AT_[0-9A-Za-z]{1,3}\.zip', archive):
        raise ValueError('unexpected archive name')
    xml = archive[:-4] + '.xml'
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if len(z.infolist()) != 2 or set(z.namelist()) != {invoice, xml}:
            raise ValueError('unexpected members')
        for entry in z.infolist():
            if (entry.orig_filename != entry.filename or entry.flag_bits & 1
                    or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)
                    or not 0 < entry.file_size <= (5_000_000 if entry.filename == invoice else 1_048_576)):
                raise ValueError('invalid member')
        return {'digest': hashlib.sha256(z.read(invoice)).hexdigest(),
                'receipt': base64.b64encode(z.read(xml)).decode('ascii')}


if __name__ == '__main__':
    try:
        print(json.dumps(read_attestation(sys.stdin.buffer.read(5 * 1024 * 1024 + 1), *sys.argv[1:])))
    except Exception:
        sys.exit('Unreadable SdI TEST attestation')
