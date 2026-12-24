import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { type Cursor, LanguageServer, type Range, type TextEdit } from './languageServer.js';

const fixture = fileURLToPath(new URL('..', import.meta.url));
const app = `${fixture}editor-app`;
const tsc = fileURLToPath(new URL('../node_modules/.bin/tsc', import.meta.url));
const schema = 'schema.dynamo';

let server: LanguageServer;

beforeAll(async () => {
  // The workspace holds the mapper package too: the server loads no mapper from outside it.
  server = await LanguageServer.start(app, fileURLToPath(new URL('../..', import.meta.url)));
  server.open('app.ts');
  server.open(schema);
});

afterAll(() => server?.stop());

const hover = async (cursor: Cursor) =>
  (await server.ask<{ contents: { value: string } } | null>('textDocument/hover', cursor))?.contents.value;

test('hovering an entity in the schema shows its comment', async () => {
  expect(await hover(server.at(schema, 'entity Group|Member'))).toContain("A user's membership of a watchlist group");
});

test('hovering an attribute in the schema shows its comment', async () => {
  expect(await hover(server.at(schema, 'user|Id   string'))).toContain('Who joined the group');
});

test('hovering a query in the schema shows its comment', async () => {
  expect(await hover(server.at(schema, 'query for|User'))).toContain('The groups a user belongs to');
});

/** Where a location is, as `file:line`, counting lines from 1. */
const place = ({ uri, range }: { uri: string; range: Range }) => `${server.file(uri)}:${range.start.line + 1}`;

test('go-to-definition from a query call in a .ts file lands on the query in the schema', async () => {
  const locations = await server.ask<{ uri: string; range: Range }[]>(
    'textDocument/definition',
    server.at('app.ts', 'GroupMember.for|User('),
  );
  // The query, and the library's call signature for it.
  expect(locations.map(place)).toContain('schema.dynamo:12');
});

test("completion inside {} offers the entity's attribute names, and only the parser reports the {}", async () => {
  const text = readFileSync(`${app}/${schema}`, 'utf8');
  server.change(schema, text.replace('MEMBER#{userId}', 'MEMBER#{}'));
  try {
    const completion = await server.ask<{ items: { label: string }[] }>(
      'textDocument/completion',
      server.at(schema, 'MEMBER#{|}'),
    );
    expect(completion.items.map(({ label }) => label).sort()).toEqual(['groupId', 'role', 'userId']);
    expect(await server.diagnostics(schema)).toEqual(['8:39: Expected an attribute name inside `{}`']);
  } finally {
    server.change(schema, text);
  }
});

/** Applies a rename's edits to a copy of the app, and type-checks the copy. */
const renameAndCheck = async (cursor: Cursor, newName: string) => {
  const { changes } = await server.ask<{ changes: Record<string, TextEdit[]> }>('textDocument/rename', cursor, {
    newName,
  });
  // A sibling of the app, so its tsconfig and packages resolve as the app's do.
  const copy = mkdtempSync(`${fixture}renamed-app-`);
  try {
    cpSync(app, copy, { recursive: true });
    for (const [uri, edits] of Object.entries(changes)) {
      const file = `${copy}/${server.file(uri)}`;
      writeFileSync(file, applyEdits(readFileSync(file, 'utf8'), edits));
    }
    const renamed = Object.fromEntries(
      Object.keys(changes).map((uri) => [server.file(uri), readFileSync(`${copy}/${server.file(uri)}`, 'utf8')]),
    );
    const checked = await promisify(execFile)(tsc, ['-p', copy, '--runExternalCode', '--pretty', 'false'], {
      cwd: copy,
    }).then(
      () => 'type-checks',
      (error: { stdout: string }) => error.stdout.trim(),
    );
    return { renamed, checked };
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
};

const applyEdits = (text: string, edits: TextEdit[]) => {
  const lineStarts = [0, ...[...text.matchAll(/\n/g)].map((match) => match.index + 1)];
  const offset = ({ line, character }: { line: number; character: number }) => lineStarts[line]! + character;
  // From the end, so each edit leaves the offsets of those before it alone.
  return [...edits]
    .sort((a, b) => offset(b.range.start) - offset(a.range.start))
    .reduce(
      (result, { range, newText }) => result.slice(0, offset(range.start)) + newText + result.slice(offset(range.end)),
      text,
    );
};

test('renaming an attribute updates the schema and its callers, which still type-check', async () => {
  const { renamed, checked } = await renameAndCheck(server.at(schema, 'user|Id   string'), 'memberId');
  expect(checked).toBe('type-checks');
  expect(renamed[schema]).not.toContain('userId');
  expect(renamed['app.ts']).toContain('db.GroupMember.forUser({ memberId: userId })');
}, 60_000);

test('renaming an attribute the client returns updates its reads, which still type-check', async () => {
  const { renamed, checked } = await renameAndCheck(server.at(schema, 'pk GROUP#{group|Id}  sk MEMBER'), 'listId');
  expect(checked).toBe('type-checks');
  expect(renamed[schema]).not.toContain('groupId');
  expect(renamed['app.ts']).toContain('member.listId');
}, 60_000);

test('renaming an attribute from the app updates the schema too, which still type-checks', async () => {
  const { renamed, checked } = await renameAndCheck(server.at('app.ts', 'member.group|Id'), 'listId');
  expect(checked).toBe('type-checks');
  expect(renamed[schema]).toContain('key   pk GROUP#{listId}  sk MEMBER#{userId}');
  expect(renamed['app.ts']).toContain('get({ listId: groupId, userId })');
}, 60_000);

test('renaming a query updates the schema and its callers, which still type-check', async () => {
  const { renamed, checked } = await renameAndCheck(server.at(schema, 'query for|User'), 'ofUser');
  expect(checked).toBe('type-checks');
  expect(renamed[schema]).toContain('query ofUser(userId)');
  expect(renamed['app.ts']).toContain('db.GroupMember.ofUser(');
}, 60_000);

test('renaming an entity in the schema updates its callers and type imports, which still type-check', async () => {
  const { renamed, checked } = await renameAndCheck(server.at(schema, 'entity Group|Member'), 'Membership');
  expect(checked).toBe('type-checks');
  expect(renamed[schema]).toContain('entity Membership "GROUP_MEMBER"');
  expect(renamed['app.ts']).not.toContain('GroupMember');
}, 60_000);
