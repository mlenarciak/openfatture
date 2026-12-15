import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import {
  checkAdrs,
  checkTables,
  expectedFindingIds,
  extractLinks,
  findSensitive,
  githubSlug,
  headingAnchors,
  missingFindings,
  listMarkdown,
  reviewFindingIds,
  runChecks,
  runSensitiveChecks,
} from './check-docs.js';

describe('githubSlug', () => {
  test('matches the anchors GitHub generates', () => {
    assert.equal(githubSlug('4.5 DynamoDB key design (ARCH-02)'), '45-dynamodb-key-design-arch-02');
    assert.equal(githubSlug('PR-01: Plan v2, ADRs, decision proposals and deployment-record fixes'), 'pr-01-plan-v2-adrs-decision-proposals-and-deployment-record-fixes');
    assert.equal(githubSlug('2.1.2 Onboarding fork: "Chi emette le fatture? / Who issues the invoices?"'), '212-onboarding-fork-chi-emette-le-fatture--who-issues-the-invoices');
    assert.equal(githubSlug('Sintesi in **italiano**: `perché` [vedi](x.md)'), 'sintesi-in-italiano-perché-vedi');
    assert.equal(githubSlug('snake_case stays'), 'snake_case-stays');
  });

  test('numbers duplicate headings and reads explicit ids, but not headings inside code fences', () => {
    const anchors = headingAnchors('# Title\n\n## Notes\n\n## Notes\n\n```md\n## Not a heading\n```\n\nSetext\n------\n\n<a id="custom"></a>\n');
    assert.deepEqual([...anchors].sort(), ['custom', 'notes', 'notes-1', 'setext', 'title']);
  });
});

describe('extractLinks', () => {
  test('finds inline links, images and reference definitions outside code', () => {
    const links = extractLinks([
      'See [the plan](roadmap.md#81-milestones "title") and ![logo](img/logo.png).',
      'Inline `[not](a-link.md)` code is ignored.',
      '```',
      '[also](ignored.md)',
      '```',
      '[ref]: <docs/a b.md>',
      'A [link](<with space.md>) too.',
    ].join('\n'));
    assert.deepEqual(links, [
      { target: 'roadmap.md#81-milestones', line: 1 },
      { target: 'img/logo.png', line: 1 },
      { target: 'docs/a b.md', line: 6 },
      { target: 'with space.md', line: 7 },
    ]);
  });
});

describe('checkTables', () => {
  test('flags a pipe inside a code span that splits a cell, and accepts the escaped form', () => {
    const broken = '| Area | Spec |\n| --- | --- |\n| Mode | `test|live` |\n';
    assert.equal(checkTables(broken).length, 1);
    assert.equal(checkTables(broken)[0]!.line, 3);
    assert.deepEqual(checkTables('| Area | Spec |\n| --- | --- |\n| Mode | `test\\|live` |\n'), []);
  });

  test('checks indented tables and the delimiter row', () => {
    assert.equal(checkTables('  | A | B |\n  | --- |\n  | 1 | 2 |\n').length, 1);
  });
});

describe('findSensitive', () => {
  test('flags account IDs and ARNs but not P.IVA numbers or dates', () => {
    assert.equal(findSensitive('account 123456789012 here').length, 1);
    assert.equal(findSensitive('arn:aws:acm:us-east-1:x:certificate/y').length, 1);
    assert.equal(findSensitive('a CloudFormation arn:${AWS::Partition}:iam::role/x').length, 1);
    assert.equal(findSensitive('GovCloud arn:aws-us-gov:s3:::b and China arn:aws-cn:s3:::b').length, 1);
    assert.deepEqual(findSensitive('What we learn: nothing'), []);
    assert.deepEqual(findSensitive('IdTrasmittente IT01879020517, 2026-11-30, 10,000/year, 1.123456789012'), []);
  });
});

describe('ADR checks', () => {
  const sections = '\n## Context\n\nx\n\n## Decision\n\nx\n\n## Consequences\n\nx\n\n## Sintesi (IT)\n\nx\n';
  const adr = (number: string, status = '- **Status:** Accepted\n', body = sections) => `# ADR-${number}: Title\n\n${status}${body}`;

  test('accepts a contiguous, indexed set', () => {
    const adrs = new Map([['0001-first.md', adr('0001')], ['0002-second.md', adr('0002')]]);
    assert.deepEqual(checkAdrs(adrs, '[1](0001-first.md) [2](./0002-second.md#context)'), []);
  });

  test('reports gaps, bad titles, missing status lines and unindexed records', () => {
    const adrs = new Map([
      ['0001-first.md', adr('0001', '')],
      ['0003-third.md', adr('0002')],
      ['Bad_Name.md', 'x'],
    ]);
    const messages = checkAdrs(adrs, '[1](0001-first.md)').map((problem) => `${problem.file}: ${problem.message}`);
    assert.ok(messages.some((message) => message.startsWith('Bad_Name.md: ADR file names')));
    assert.ok(messages.some((message) => message.startsWith('0001-first.md: missing a "- **Status:** ..." line')));
    assert.ok(messages.some((message) => message.startsWith('0003-third.md: ADR numbers must be contiguous')));
    assert.ok(messages.some((message) => message.startsWith('0003-third.md: the title must start with "# ADR-0003: "')));
    assert.ok(messages.some((message) => message === 'README.md: the index does not link 0003-third.md'));
  });

  test('requires the Context, Decision or Proposal, Consequences and Sintesi (IT) sections', () => {
    const proposal = sections.replace('## Decision', '## Proposal');
    assert.deepEqual(checkAdrs(new Map([['0001-first.md', adr('0001', undefined, proposal)]]), '[1](0001-first.md)'), []);
    const incomplete = '\n## Context\n\nx\n\n## Proposal\n\nx\n\n## Sintesi\n\n```md\n## Consequences\n```\n';
    const messages = checkAdrs(new Map([['0001-first.md', adr('0001', undefined, incomplete)]]), '[1](0001-first.md)').map((problem) => problem.message);
    assert.deepEqual(messages.sort(), ['missing the "## Consequences" section', 'missing the "## Sintesi (IT)" section']);
  });
});

describe('review findings', () => {
  test('the canonical set is the 60 IDs of the review', () => {
    const ids = expectedFindingIds();
    assert.equal(ids.length, 60);
    for (const id of ['SEC-01', 'SEC-12', 'API-10', 'UX-11', 'FISC-12', 'ARCH-10', 'ROAD-05']) assert.ok(ids.includes(id), id);
    for (const id of ['SEC-13', 'UX-12', 'ROAD-06', 'ROAD-00']) assert.ok(!ids.includes(id), id);
  });

  test('reads IDs from the first table column and reports the ones missing from the corpus', () => {
    const response = '| ID | Decision |\n| --- | --- |\n| **SEC-01** | Accepted |\n| UX-03 | Partially |\n| Mentions ARCH-09 inline | x |\n';
    assert.deepEqual(reviewFindingIds(response), ['SEC-01', 'UX-03']);
    assert.deepEqual(missingFindings(['SEC-01', 'UX-03'], 'covers SEC-01 and UX-030'), ['UX-03']);
  });
});

describe('runChecks', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'check-docs-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const write = (relative: string, content: string) => {
    mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
    writeFileSync(path.join(root, relative), content);
  };

  test('an export without Git checks Markdown and MDX sources, skipping build copies', () => {
    write('export/apps/docs/src/content/docs/it/api/reference.mdx', '# API');
    write('export/README.md', '# OpenFatture');
    write('export/infra/cdk.out/asset/legal/terms.md', '[link](/privacy)');
    write('export/apps/web/dist/legal/terms.md', '[link](/privacy)');
    assert.deepEqual(listMarkdown(path.join(root, 'export')), ['README.md', 'apps/docs/src/content/docs/it/api/reference.mdx']);
  });

  test('reports broken links, missing anchors, leaks and uncovered findings', () => {
    write('README.md', '[ok](docs/roadmap.md#goals) [dir](docs) [web](https://example.com/x) [mail](mailto:a@example.com) [self](#top)\n# Top\n');
    write('docs/roadmap.md', '# Goals\n\nCovers SEC-01. Account 123456789012.\n[gone](missing.md) [anchor](../README.md#nowhere) [out](../../outside.md)\n');
    write('docs/roadmap-review-response.md', '| ID | Decision |\n| --- | --- |\n| SEC-01 | Accepted |\n| API-02 | Accepted |\n| API-99 | Accepted |\n');
    write('docs/adr/README.md', '[ADR-0001](0001-first.md)\n');
    write('docs/adr/0001-first.md', '# ADR-0001: First\n\n- **Status:** Accepted\n\nAlso arn:aws:iam::x:role/y\n\n## Context\n\n## Decision\n\n## Consequences\n\n## Sintesi (IT)\n');
    const files = ['README.md', 'docs/adr/0001-first.md', 'docs/adr/README.md', 'docs/roadmap-review-response.md', 'docs/roadmap.md'];
    const problems = runChecks(root, files, { expectedFindings: ['API-02', 'SEC-01', 'UX-01'] }).map((problem) => `${problem.file}:${problem.line}: ${problem.message}`);
    assert.deepEqual(problems.sort(), [
      'docs/adr/0001-first.md:5: contains an AWS ARN',
      'docs/roadmap-review-response.md:1: review finding API-02 appears neither in docs/roadmap.md nor in an ADR',
      'docs/roadmap-review-response.md:1: review finding UX-01 appears neither in docs/roadmap.md nor in an ADR',
      'docs/roadmap-review-response.md:1: review finding UX-01 has no row in the review response',
      'docs/roadmap-review-response.md:1: unknown review finding API-99: not one of the 3 expected IDs',
      'docs/roadmap.md:3: looks like an AWS account ID (12 digits)',
      'docs/roadmap.md:4: broken link: missing.md',
      'docs/roadmap.md:4: link leaves the repository: ../../outside.md',
      'docs/roadmap.md:4: missing anchor #nowhere in README.md',
    ]);
  });

  test('docs-site pages keep their site-path links for docs:site, but their tables are still checked', () => {
    write('apps/docs/src/content/docs/en/guide.md', '[site](/docs/en/other/) [gone](missing.md)\n\n| a | b |\n| --- | --- |\n| `x|y` | z |\n');
    write('docs/index.md', '[guide](../apps/docs/src/content/docs/en/guide.md) [moved](../apps/docs/src/content/docs/en/gone.md)\n');
    const problems = runChecks(root, ['apps/docs/src/content/docs/en/guide.md', 'docs/index.md']).map((problem) => `${problem.file}:${problem.line}: ${problem.message}`);
    assert.deepEqual(problems, [
      'apps/docs/src/content/docs/en/guide.md:5: table row has 3 cells, header has 2; escape pipes inside code spans as \\|',
      'docs/index.md:1: broken link: ../apps/docs/src/content/docs/en/gone.md',
    ]);
  });

  test('legal texts link by the web app paths, which the web tests check; their README is an ordinary document', () => {
    write('legal/terms.en.md', '# Terms\n\n[privacy](/privacy) [status](/status)\n');
    write('legal/README.md', '[terms](terms.en.md) [gone](gone.md)\n');
    const problems = runChecks(root, ['legal/terms.en.md', 'legal/README.md']).map((problem) => `${problem.file}:${problem.line}: ${problem.message}`);
    assert.deepEqual(problems, ['legal/README.md:1: broken link: gone.md']);
  });

  test('the sensitive check alone reports only account IDs and ARNs in the roadmap and the ADRs', () => {
    write('docs/other.md', 'Account 123456789012 in an operator record is out of scope.\n');
    const files = ['README.md', 'docs/adr/0001-first.md', 'docs/other.md', 'docs/roadmap.md'];
    const problems = runSensitiveChecks(root, files).map((problem) => `${problem.file}:${problem.line}: ${problem.message}`);
    assert.deepEqual(problems.sort(), [
      'docs/adr/0001-first.md:5: contains an AWS ARN',
      'docs/roadmap.md:3: looks like an AWS account ID (12 digits)',
    ]);
  });
});
