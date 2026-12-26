#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check, formatFindings } from './check.js';

const USAGE = 'Usage: dynamo check <file.dynamo>';

const usage = (message?: string): never => {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
};

const { positionals } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: {} });
  } catch (error) {
    return usage((error as Error).message);
  }
})();
const [command, file, ...extra] = positionals;
if (command !== 'check' || !file || extra.length) usage();

let source: string;
try {
  source = readFileSync(file!, 'utf8');
} catch (error) {
  console.error(`${file}: ${(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (error as Error).message}`);
  process.exit(1);
}

const { schema, findings } = check(source);
for (const line of formatFindings(file!, source, findings)) console.error(line);
const errors = findings.filter(({ severity }) => severity === 'error').length;
const warnings = findings.length - errors;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const entities = count(schema.entities.length, 'entity').replace(/entitys$/, 'entities');
console.log(
  findings.length
    ? `${file}: ${entities}, ${count(errors, 'error')}, ${count(warnings, 'warning')}`
    : `${file}: ${entities}, no problems`,
);
process.exitCode = errors ? 1 : 0;
