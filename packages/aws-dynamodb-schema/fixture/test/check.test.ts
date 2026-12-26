import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const fixture = fileURLToPath(new URL('..', import.meta.url));
// pnpm links a workspace package's bin at install, before its dist is built, so CI has no .bin link for it.
const cli = fileURLToPath(new URL('../node_modules/@bm8/aws-dynamodb-schema/dist/cli.js', import.meta.url));

/** Runs `dynamo check` in the fixture, and returns its exit code and output. */
const check = async (file: string) => {
  const result: { code?: number; stdout: string; stderr: string } = await promisify(execFile)(
    process.execPath,
    [cli, 'check', file],
    { cwd: fixture },
  ).catch((error) => error);
  return { code: result.code ?? 0, stdout: result.stdout, stderr: result.stderr.trim().split('\n').filter(Boolean) };
};

test('a clean schema passes, with nothing on stderr', async () => {
  const { code, stdout, stderr } = await check('src/table.dynamo');
  expect(stderr).toEqual([]);
  expect(stdout).toBe('src/table.dynamo: 4 entities, no problems\n');
  expect(code).toBe(0);
});

test('broken rules are errors at their place in the file, and fail the check', async () => {
  const file = 'broken-apps/rules/rules.dynamo';
  const error = (place: string, message: string) => `${file}:${place}: error: ${message}`;
  const { code, stdout, stderr } = await check(file);
  // The same places `tsc` reports them at.
  expect(stderr).toEqual([
    error('9:19', '`nickname` is optional, so it can only be part of a sparse index'),
    error('9:34', "`joined` is opaque, so it can't be part of a key"),
    error('13:38', "`ADMIN#` can never match key's sort key, `MEMBER#{userId}`"),
    error('14:9', "`get` is an operation, so it can't name a query"),
    error('15:9', 'inGroup needs the parameter `groupId`'),
    error('16:26', "`userId` isn't used by members"),
    error('17:39', "`OWNER#` to `OWNER#~` can never match key's sort key, `MEMBER#{userId}`"),
    error('23:18', '`groupd` is not an attribute'),
    error('24:28', 'Group has no GSI1'),
    error('32:39', "`VALUE#{date}` can never match key's sort key, `PRICE#{date}`"),
    error('33:48', '`dat` is not an attribute'),
    error('34:26', "`colour` isn't used by bySymbol"),
  ]);
  expect(stdout).toBe(`${file}: 3 entities, 12 errors, 0 warnings\n`);
  expect(code).toBe(1);
});

test('syntax errors fail the check, with what was expected', async () => {
  const file = 'broken-apps/syntax/syntax.dynamo';
  const { code, stderr } = await check(file);
  expect(stderr).toEqual([`${file}:3:26: error: Expected \`sk\` and the sort key template`]);
  expect(code).toBe(1);
});

test("rules only defineEntity knows are errors at the entity's name", async () => {
  const file = 'test/check/managed.dynamo';
  const { code, stderr } = await check(file);
  expect(stderr).toEqual([`${file}:1:8: error: "createdAt" is managed by the library (in NOTE)`]);
  expect(code).toBe(1);
});

test('overlapping keys and queries that can return other entities are warnings, which pass the check', async () => {
  const file = 'test/check/overlap.dynamo';
  const warning = (place: string, message: string) => `${file}:${place}: warning: ${message}`;
  const { code, stdout, stderr } = await check(file);
  expect(stderr).toEqual([
    warning('5:9', 'profile can return Share items too'),
    warning('12:3', "Share's key can be the same as Profile's, so either can overwrite the other"),
    warning('13:9', 'forUser can return Profile and Setting items too'),
    warning('32:9', 'since can return Payment items too'),
  ]);
  expect(stdout).toBe(`${file}: 6 entities, 0 errors, 4 warnings\n`);
  expect(code).toBe(0);
});
