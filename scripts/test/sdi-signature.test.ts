import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('JDK XMLDSig verifies both SdI transforms and refuses untrusted, altered, expired, wrapped and partial signatures', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'openfatture-signatures-'));
  const root = fileURLToPath(new URL('../../apps/sdi-signature/', import.meta.url));
  const password = randomBytes(16).toString('hex');
  try {
    const keytool = (...args: string[]) => execFileSync('keytool', [...args, '-keystore', 'fixture.p12', '-storetype', 'PKCS12', '-storepass', password], { cwd, stdio: 'pipe' });
    const create = (name: string, subject: string, extension: string) => keytool('-genkeypair', '-alias', name, '-keyalg', 'RSA', '-keysize', '2048', '-dname', subject, '-ext', extension);
    create('ca', 'CN=Synthetic Receipt Test', 'bc=ca:true');
    create('signer', 'CN=Sistema Interscambio Fattura PA,OU=Servizi Telematici,O=Agenzia delle Entrate,C=IT', 'ku=nonRepudiation');
    keytool('-certreq', '-alias', 'signer', '-file', 'fixture.csr');
    keytool('-gencert', '-alias', 'ca', '-infile', 'fixture.csr', '-outfile', 'leaf.cer', '-ext', 'ku=nonRepudiation');
    execFileSync('javac', ['-source', '17', '-target', '17', '-proc:none', '-d', cwd, join(root, 'src/SdiSignature.java'), join(root, 'test/SignatureCheck.java')], { cwd });
    execFileSync('java', ['-cp', cwd, 'SignatureCheck', password], { cwd });
  } finally { rmSync(cwd, { force: true, recursive: true }); }
});
