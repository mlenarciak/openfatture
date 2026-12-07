"""The SdICoop TEST sender, offline: its dry-run output against the official XSDs, with lxml. Never sends anything."""
import base64
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import importlib.util

ROOT = Path(__file__).resolve().parents[2]
REFERENCES = ROOT / 'apps/sdi-gateway/references'
FIXTURES = ROOT / 'tests/integration/fixtures'
HAS_LXML = importlib.util.find_spec('lxml') is not None
SPEC = importlib.util.spec_from_file_location('sdi_preflight', ROOT / 'scripts/sdi-preflight.py')
preflight = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preflight)
SOAP = '{http://schemas.xmlsoap.org/soap/envelope/}'
TYPES = '{http://www.fatturapa.gov.it/sdi/ws/trasmissione/v1.0/types}'
XOP = '{http://www.w3.org/2004/08/xop/include}'


def schema(path: Path):
    from lxml import etree
    parser = etree.XMLParser(no_network=True, resolve_entities=False, load_dtd=False)
    return etree.XMLSchema(etree.parse(str(path), parser))


def body_child(document):
    """The single child of the SOAP 1.1 Body, as its own document."""
    from lxml import etree
    body = document.find(f'{SOAP}Body')
    (child,) = list(body)
    return etree.fromstring(etree.tostring(child))


@unittest.skipUnless(HAS_LXML, 'Install scripts/sdi-requirements.txt for actual XSD validation')
class SdiTestSenderTests(unittest.TestCase):
    def test_dry_run_files_and_envelopes_validate_against_the_official_schemas(self):
        from lxml import etree
        transmission = schema(REFERENCES / 'TrasmissioneTypes_v1.0.xsd')
        pins, _ = preflight.load_pins(ROOT)
        invoices = [preflight.compile_schema(ROOT, profile, pins) for profile in ('fatturapa-1.2.3', 'fatturapa-1.2.4')]
        wsdl = (REFERENCES / 'SdIRiceviFile_v1.0.wsdl').read_text()
        for scenario in ('wst01', 'wst02', 'wst04'):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as directory:
                out = Path(directory)
                journal = out / 'journal.jsonl'
                run = subprocess.run([str(ROOT / 'node_modules/.bin/tsx'), 'scripts/sdi-test-send.ts', '--scenario', scenario, '--out', str(out / 'call'), '--journal', str(journal)], cwd=ROOT, capture_output=True, timeout=120)
                self.assertEqual(run.returncode, 0, run.stderr.decode())
                self.assertFalse(journal.exists(), 'a dry run writes no journal')
                (summary_file,) = (out / 'call').glob('*.call.json')
                summary = json.loads(summary_file.read_text())
                invoice = (out / 'call' / summary['file_name']).read_bytes()
                # WST01 must still pass both XSDs: SdI rejects it for 00403, a content check.
                for xsd in invoices:
                    self.assertTrue(xsd.validate(etree.fromstring(invoice)), xsd.error_log)
                self.assertIn(f'soapAction="{json.loads(summary["call"]["soapAction"])}"', wsdl)
                envelope = etree.fromstring((out / 'call' / f'{summary["file_name"]}.envelope.xml').read_bytes())
                request = body_child(envelope)
                self.assertEqual(request.tag, f'{TYPES}fileSdIAccoglienza')
                # XOP reconstitution (the MTOM attachment back in File as base64), then the official XSD.
                include = request.find(f'File/{XOP}Include')
                self.assertEqual(include.get('href'), f'cid:{summary["call"]["contentId"]}')
                file_element = request.find('File')
                file_element.remove(include)
                file_element.text = base64.b64encode(invoice).decode()
                self.assertTrue(transmission.validate(request), transmission.error_log)

    def test_response_fixtures_are_valid_rispostaSdIRiceviFile(self):
        from lxml import etree
        transmission = schema(REFERENCES / 'TrasmissioneTypes_v1.0.xsd')
        for name in ('sdi-ricevi-file-risposta.xml', 'sdi-ricevi-file-risposta-ei02.xml'):
            with self.subTest(fixture=name):
                response = body_child(etree.fromstring((FIXTURES / name).read_bytes()))
                self.assertEqual(response.tag, f'{TYPES}rispostaSdIRiceviFile')
                self.assertTrue(transmission.validate(response), transmission.error_log)
        fault = etree.fromstring((FIXTURES / 'sdi-ricevi-file-fault.xml').read_bytes())
        self.assertEqual(body_child(fault).tag, f'{SOAP}Fault')


if __name__ == '__main__':
    unittest.main()
