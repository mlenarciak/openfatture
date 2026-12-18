"""The CI oracle of packages/fatturapa (PR-13): Python lxml, through scripts/sdi-preflight.py, must give every
committed fixture the schema verdict its manifest declares. The vitest suite checks the libxml2 WebAssembly
validator against the same manifest, so both engines agree on every fixture. Offline only."""
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest
import unittest.mock

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('sdi_preflight', ROOT / 'scripts/sdi-preflight.py')
preflight = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preflight)
HAS_LXML = importlib.util.find_spec('lxml') is not None
MANIFEST = ROOT / 'packages/fatturapa/test/fixtures/manifest.json'


class FatturapaOracleTests(unittest.TestCase):
    def test_vendored_references_are_pinned_and_byte_identical_to_the_docs_copy(self):
        report = preflight.build_report(ROOT)
        ids = {check['id']: check['status'] for check in report['checks']}
        for name in ('Schema_VFPR12_v1.2.3.xsd', 'Schema_VFPR12_v1.2.4.xsd', 'Schema_VFSM10v_1.0.2.xsd', 'Schema_VFSM10_v1.0.3.xsd', 'MessaggiTypes_v1.1.xsd', 'MessaggiFatturaTypes_v1.0.xsd', 'xmldsig-core-schema.xsd'):
            self.assertEqual(ids.get(f'checksum:packages/fatturapa/{name}'), 'pass', name)
        for name in ('Schema_VFPR12_v1.2.3.xsd', 'xmldsig-core-schema.xsd'):
            self.assertEqual((ROOT / 'docs/references/fatturapa' / name).read_bytes(), (ROOT / 'packages/fatturapa/references' / name).read_bytes(), name)

    @unittest.skipUnless(HAS_LXML, 'Install scripts/sdi-requirements.txt for actual XSD validation')
    def test_every_schema_compiles_offline(self):
        report = preflight.build_report(ROOT)
        for profile in ('fatturapa-1.2.3', 'fatturapa-1.2.4', 'fsm-1.0.2', 'fsm-1.0.3', 'receipts-pa-1.1', 'receipts-b2b-1.0'):
            self.assertIn({'id': f'xsd-compile:{profile}', 'status': 'pass'}, report['checks'])

    @unittest.skipUnless(HAS_LXML, 'Install scripts/sdi-requirements.txt for actual XSD validation')
    def test_january_2027_preserves_the_existing_invoice_grammar(self):
        """Check all declarations and constraints, including those outside our fixtures."""
        from lxml import etree
        xs = '{http://www.w3.org/2001/XMLSchema}'

        def schema(filename):
            parser = etree.XMLParser(remove_comments=True, remove_blank_text=True, no_network=True, resolve_entities=False)
            root = etree.parse(str(ROOT / 'packages/fatturapa/references' / filename), parser).getroot()
            del root.attrib['version']
            for note in list(root.iter(xs + 'annotation')):
                note.getparent().remove(note)
            return root

        for before, after in (
            ('Schema_VFPR12_v1.2.3.xsd', 'Schema_VFPR12_v1.2.4.xsd'),
            ('Schema_VFSM10v_1.0.2.xsd', 'Schema_VFSM10_v1.0.3.xsd'),
        ):
            with self.subTest(schema=after):
                old, new = schema(before), schema(after)
                added, = new.findall(f"{xs}simpleType[@name='RegimeFiscaleType']/{xs}restriction/{xs}enumeration[@value='RF21']")
                added.getparent().remove(added)
                if 'VFSM10' in before:
                    # The superseded declaration has no references in the simplified schema.
                    unused, = old.findall(f"{xs}simpleType[@name='Art73Type']")
                    old.remove(unused)
                    self.assertNotIn(b'Art73Type', etree.tostring(old))
                self.assertEqual(etree.tostring(old, method='c14n'), etree.tostring(new, method='c14n'))

    @unittest.skipUnless(HAS_LXML, 'Install scripts/sdi-requirements.txt for actual XSD validation')
    def test_lxml_reproduces_every_declared_verdict(self):
        report = preflight.build_report(ROOT, fixtures=MANIFEST)
        oracle = [check for check in report['checks'] if check['id'].startswith('oracle:')]
        fixtures = json.loads(MANIFEST.read_text())['fixtures']
        self.assertEqual(len(oracle), sum(len(fixture['schemas']) for fixture in fixtures))
        self.assertEqual([check for check in oracle if check['status'] != 'pass'], [])
        # The goldens pass both invoice schemas; RF21 is the one file where 1.2.3 and 1.2.4 disagree.
        verdicts = {check['id']: check['actual'] for check in oracle}
        for fixture in fixtures:
            if fixture['kind'] == 'golden' and 'fatturapa-1.2.3' in fixture['schemas']:
                self.assertTrue(verdicts[f"oracle:{fixture['file']}:fatturapa-1.2.3"] and verdicts[f"oracle:{fixture['file']}:fatturapa-1.2.4"], fixture['file'])
        self.assertEqual((verdicts['oracle:schema/rf21.xml:fatturapa-1.2.3'], verdicts['oracle:schema/rf21.xml:fatturapa-1.2.4']), (False, True))
        self.assertEqual((verdicts['oracle:fsm/rf21.xml:fsm-1.0.2'], verdicts['oracle:fsm/rf21.xml:fsm-1.0.3']), (False, True))

    @unittest.skipUnless(HAS_LXML, 'Install scripts/sdi-requirements.txt for actual XSD validation')
    def test_a_wrong_declaration_fails_the_oracle(self):
        with tempfile.TemporaryDirectory() as directory:
            fixtures = Path(directory) / 'fixtures'
            shutil.copytree(MANIFEST.parent, fixtures, ignore=shutil.ignore_patterns('*.ts'))
            manifest = json.loads((fixtures / 'manifest.json').read_text())
            manifest['fixtures'] = [entry for entry in manifest['fixtures'] if entry['file'] == 'schema/rf21.xml']
            manifest['fixtures'][0]['schemas']['fatturapa-1.2.3'] = True
            (fixtures / 'manifest.json').write_text(json.dumps(manifest))
            report = preflight.build_report(ROOT, fixtures=fixtures / 'manifest.json')
            self.assertEqual(report['status'], 'fail')
            self.assertIn({'id': 'oracle:schema/rf21.xml:fatturapa-1.2.3', 'status': 'fail', 'expected': True, 'actual': False}, report['checks'])

    def test_a_fixture_outside_the_manifest_directory_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest = Path(directory) / 'manifest.json'
            manifest.write_text(json.dumps({'fixtures': [{'file': '../../etc/hostname', 'schemas': {'fatturapa-1.2.4': True}}]}))
            report = preflight.build_report(ROOT, fixtures=manifest)
            self.assertEqual(report['status'], 'fail')

    def test_the_oracle_fails_without_lxml_instead_of_passing_unchecked(self):
        report = preflight.build_report(ROOT, fixtures=MANIFEST)
        oracle = [check for check in report['checks'] if check['id'].startswith('oracle:')]
        fixtures = json.loads(MANIFEST.read_text())['fixtures']
        self.assertEqual(len(oracle), sum(len(fixture['schemas']) for fixture in fixtures))
        self.assertNotIn('not_run', {check['status'] for check in oracle})
        with unittest.mock.patch.object(preflight.importlib.util, 'find_spec', lambda name, *args: None if name == 'lxml' else importlib.util.find_spec(name, *args)):
            without = preflight.build_report(ROOT, fixtures=MANIFEST)
        self.assertEqual(without['status'], 'fail')
        self.assertIn({'id': 'oracle:golden/srl-22.xml:fatturapa-1.2.4', 'status': 'fail', 'detail': 'lxml is required for the oracle'}, without['checks'])


if __name__ == '__main__':
    unittest.main()
