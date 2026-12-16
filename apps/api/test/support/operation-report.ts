import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { parse } from 'yaml';

type Contract = { paths: Record<string, Record<string, { responses: Record<string, unknown> }>> };

export default function setup(project: TestProject) {
  const contract: Contract = parse(readFileSync(new URL('../../../../openapi/openapi.v1.yaml', import.meta.url), 'utf8'));
  const directory = mkdtempSync(join(tmpdir(), 'openfatture-operations-'));
  project.provide('operationDirectory', directory);
  return () => {
    try {
      const seen = new Set(readdirSync(directory).flatMap(name => readFileSync(join(directory, name), 'utf8').split('\n')));
      const gaps: string[] = [];
      let operations = 0;
      for (const [path, methods] of Object.entries(contract.paths)) {
        for (const [method, operation] of Object.entries(methods)) {
          if (!operation.responses) continue;
          operations++;
          const route = method.toUpperCase() + ' ' + path;
          const statuses = [...seen].filter(hit => hit.startsWith(route + ' ')).map(hit => hit.slice(route.length + 1)).sort();
          const expected = Object.keys(operation.responses).filter(code => /^[23]\d\d$/.test(code));
          for (const code of expected) if (!statuses.includes(code)) gaps.push(route + ' ' + code);
          if (!statuses.some(code => code.startsWith('4'))) gaps.push(route + ' 4xx');
          console.info(route, statuses.join(' '));
        }
      }
      if (!operations || gaps.length) throw new Error('Missing API test coverage for ' + (gaps.join(', ') || 'all operations'));
      console.info(`Visited ${operations} operations across ${Object.keys(contract.paths).length} paths with documented successes and client errors.`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
}
