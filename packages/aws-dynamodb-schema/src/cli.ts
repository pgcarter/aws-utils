#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { parseArgs } from 'node:util';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { syncMetadata } from '@bm8/aws-dynamodb';
import { check, formatFindings } from './check.js';

const USAGE = `Usage:
  dynamo check <file.dynamo>
  dynamo sync <file.dynamo> --table <name> [--actor <id>] [--endpoint <url>] [--prune]`;

const usage = (message?: string): never => {
  if (message) console.error(message);
  console.error(USAGE);
  process.exit(2);
};

const { positionals, values } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        table: { type: 'string' },
        actor: { type: 'string' },
        endpoint: { type: 'string' },
        prune: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    return usage((error as Error).message);
  }
})();
const [command, file, ...extra] = positionals;
if (!file || extra.length) usage();
if (command === 'check' && (values.table || values.actor || values.endpoint || values.prune)) {
  usage('`dynamo check` takes only a file');
}
if (command === 'sync' && !values.table) usage('`dynamo sync` needs `--table <name>`');
if (command !== 'check' && command !== 'sync') usage();

let source: string;
try {
  source = readFileSync(file!, 'utf8');
} catch (error) {
  console.error(`${file}: ${(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'no such file' : (error as Error).message}`);
  process.exit(1);
}

const { schema, findings, definitions } = check(source);
for (const line of formatFindings(file!, source, findings)) console.error(line);
const errors = findings.filter(({ severity }) => severity === 'error').length;
const warnings = findings.length - errors;
const count = (n: number, noun: string, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;

if (command === 'check') {
  const summary = count(schema.entities.length, 'entity', 'entities');
  console.log(
    findings.length
      ? `${file}: ${summary}, ${count(errors, 'error')}, ${count(warnings, 'warning')}`
      : `${file}: ${summary}, no problems`,
  );
  process.exit(errors ? 1 : 0);
}

if (errors) {
  console.error(`${file}: ${count(errors, 'error')}, so nothing was synced`);
  process.exit(1);
}

// The region and credentials come from the environment, as for any AWS SDK client.
const client = new DynamoDBClient(values.endpoint ? { endpoint: values.endpoint } : {});
try {
  const { written, removed } = await syncMetadata({
    tableName: values.table!,
    entities: definitions,
    client,
    // As `dynamodb-migrate` names whoever runs it.
    getActor: () => ({ id: values.actor ?? `${userInfo().username}@${hostname()}` }),
    prune: values.prune,
  });
  for (const SK of written) console.log(`wrote ${SK}`);
  for (const SK of removed) console.log(`removed ${SK}`);
} catch (error) {
  const { message } = error as Error;
  // Without `prune`, syncMetadata refuses to remove an entity's metadata, and names the entities.
  const stale = /describes entities that weren't given: (.*)\. Nothing was written/.exec(message)?.[1];
  if (stale) {
    console.error(`${values.table} has metadata for entities that aren't in ${file}:`);
    for (const SK of stale.split(', ')) console.error(`  ${SK}`);
    console.error('Nothing was written. Pass --prune to remove them.');
  } else {
    console.error(message.replace(/^syncMetadata: /, ''));
  }
  process.exitCode = 1;
} finally {
  client.destroy();
}
