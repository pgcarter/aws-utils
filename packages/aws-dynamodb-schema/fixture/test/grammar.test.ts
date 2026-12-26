import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadWASM, OnigScanner, OnigString } from 'vscode-oniguruma';
import { INITIAL, Registry, parseRawGrammar } from 'vscode-textmate';
import { beforeAll, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
// What an editor imports: the package's highlighting folder, a VS Code extension.
const extension = fileURLToPath(new URL('../node_modules/@bm8/aws-dynamodb-schema/highlighting/', import.meta.url));
const manifest = JSON.parse(readFileSync(`${extension}package.json`, 'utf8'));
const lines = readFileSync(fileURLToPath(new URL('../src/table.dynamo', import.meta.url)), 'utf8').split('\n');

interface Token {
  line: number;
  column: number;
  text: string;
  scopes: string[];
}

let tokens: Token[];

beforeAll(async () => {
  await loadWASM(readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer);
  const [contributed] = manifest.contributes.grammars;
  const registry = new Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (patterns: string[]) => new OnigScanner(patterns),
      createOnigString: (text: string) => new OnigString(text),
    }),
    loadGrammar: async (scopeName) =>
      scopeName === contributed.scopeName
        ? parseRawGrammar(readFileSync(`${extension}${contributed.path}`, 'utf8'), contributed.path)
        : null,
  });
  const grammar = (await registry.loadGrammar(contributed.scopeName))!;
  tokens = [];
  let state = INITIAL;
  for (const [i, line] of lines.entries()) {
    const result = grammar.tokenizeLine(line, state);
    for (const token of result.tokens) {
      const text = line.slice(token.startIndex, token.endIndex);
      tokens.push({ line: i + 1, column: token.startIndex + 1, text, scopes: token.scopes });
    }
    state = result.ruleStack;
  }
});

/** Scopes an editor's theme colours: not the file's own, and not `meta.*`, which only groups. */
const colouring = (scopes: string[]) => scopes.filter((scope) => scope !== 'source.dynamo' && !scope.startsWith('meta.'));

test('the extension claims .dynamo files', () => {
  expect(manifest.contributes.languages).toEqual([expect.objectContaining({ id: 'dynamo', extensions: ['.dynamo'] })]);
  expect(manifest.contributes.grammars).toEqual([expect.objectContaining({ language: 'dynamo', scopeName: 'source.dynamo' })]);
});

test('nothing in the fixture schema is left uncoloured', () => {
  const uncoloured = tokens
    .filter(({ text, scopes }) => text.trim() !== '' && colouring(scopes).length === 0)
    .map(({ line, column, text }) => `${line}:${column} ${JSON.stringify(text)}`);
  expect(uncoloured).toEqual([]);
});

/** The scopes of each token in `text`, on the first line containing `lineContaining`, after that part of it. */
const scopesOf = (text: string, lineContaining = text) => {
  const index = lines.findIndex((line) => line.includes(lineContaining));
  const start = lines[index]!.indexOf(text, lines[index]!.indexOf(lineContaining)) + 1;
  return tokens
    .filter(({ line, column, text: t }) => line === index + 1 && column < start + text.length && column + t.length > start)
    .map(({ scopes }) => colouring(scopes).join(' '));
};

test.each<[string, string, string?]>([
  ['import', 'keyword.control', 'import type'],
  ["'./types'", 'string.quoted'],
  ['/// A named list', 'comment.line.documentation'],
  ['entity', 'keyword.control', 'entity WatchlistGroup '],
  ['WatchlistGroup', 'entity.name.type', 'entity WatchlistGroup '],
  ['"WATCHLIST_GROUP"', 'string.quoted'],
  ['noaudit', 'storage.modifier', 'entity Valuation'],
  ['deletedAt', 'variable.other.property'],
  ['?', 'keyword.operator', 'deletedAt?'],
  ['string', 'support.type', 'groupId     string'],
  ['Holding', 'entity.name.type', 'Holding[]'],
  ['2', 'constant.numeric', '1 | 2 | 3'],
  ["\\'", 'string.quoted.single.dynamo constant.character.escape', "'it\\'s'"],
  ['"// not a comment"', 'string.quoted.double'],
  ['// shown in the app', 'comment.line.double-slash'],
  ['// one item per group', 'comment.line.double-slash'],
  ['key', 'keyword.other.index', 'key  pk GROUP#{groupId}  sk GROUP '],
  ['pk', 'keyword.other.key', 'key  pk GROUP#{groupId}  sk GROUP '],
  ['GROUP#', 'string.unquoted', 'key  pk GROUP#{groupId}  sk GROUP '],
  ['groupId', 'variable.other.property.placeholder', 'key  pk GROUP#{groupId}  sk GROUP '],
  ['GSI2', 'keyword.other.index', 'GSI2?'],
  ['?', 'keyword.operator', 'GSI2?'],
  ['members', 'entity.name.function', 'query members'],
  ['groupId', 'variable.parameter', 'query members(groupId)'],
  ['begins', 'keyword.control', 'query members'],
  ['equals', 'keyword.control'],
  ['between', 'keyword.control', 'query upTo'],
  ['and', 'keyword.control', 'query upTo'],
  ['~', 'string.unquoted', 'GSI2 between'],
])('%s is coloured as %s', (text, scope, lineContaining) => {
  const scopes = scopesOf(text, lineContaining);
  expect(scopes.length).toBeGreaterThan(0);
  for (const found of scopes) expect(found).toContain(scope);
});

test('the extension packages for VS Code as the README says', async () => {
  const out = mkdtempSync(join(tmpdir(), 'dynamo-vsix-'));
  try {
    const vsix = join(out, 'dynamo-schema.vsix');
    await promisify(execFile)(process.execPath, [require.resolve('@vscode/vsce/vsce'), 'package', '--skip-license', '--out', vsix], { cwd: extension });
    const { stdout } = await promisify(execFile)('unzip', ['-Z1', vsix]);
    expect(stdout.split('\n')).toEqual(
      expect.arrayContaining(['extension/package.json', 'extension/language-configuration.json', 'extension/syntaxes/dynamo.tmLanguage.json']),
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
