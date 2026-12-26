/** A piece of the source, with its offset, so later stages can point back at it. */
export interface Token {
  text: string;
  start: number;
}

export interface TemplateNode extends Token {
  /** The attribute names inside `{}`. */
  placeholders: Token[];
}

export interface AttributeNode {
  name: Token;
  optional: boolean;
  /** A TypeScript type, as written. */
  type: Token;
  doc: string[];
}

/** The table's `key` line, or an index's. */
export interface KeyNode {
  index: Token;
  /** Written `GSI1?`: items missing an attribute it uses are left out of the index. */
  sparse: boolean;
  PK: TemplateNode;
  SK: TemplateNode;
}

export type ConditionNode =
  | { kind: 'begins' | 'equals'; template: TemplateNode }
  | { kind: 'between'; from: TemplateNode; to: TemplateNode };

export interface QueryNode {
  name: Token;
  params: Token[];
  index: Token;
  condition?: ConditionNode;
  doc: string[];
}

export interface EntityNode {
  name: Token;
  type: Token;
  audit: boolean;
  /** The `///` lines before the entity, without their slashes. */
  doc: string[];
  attributes: AttributeNode[];
  key?: KeyNode;
  indexes: KeyNode[];
  queries: QueryNode[];
}

export interface SchemaError {
  message: string;
  start: number;
  length: number;
  /**
   * Set when the statement was read anyway, so the schema can still be typed.
   * An empty placeholder is, as `{}` is typed on the way to `{name}`, and
   * completion inside it needs the entity's attributes.
   */
  recovered?: true;
}

export interface SchemaNode {
  /** `import type` lines, kept whole, for the attribute types they name. */
  imports: Token[];
  entities: EntityNode[];
  errors: SchemaError[];
}

/** A query condition's templates: one, two for `between`, or none. */
export const conditionTemplates = ({ condition }: QueryNode): TemplateNode[] =>
  !condition ? [] : condition.kind === 'between' ? [condition.from, condition.to] : [condition.template];

const ENTITY_EXAMPLE = '`entity WatchlistGroup "WATCHLIST_GROUP" {`';
const IDENTIFIER = /^[A-Za-z_]\w*$/;
const INDEX = /^(key|GSI1|GSI2)$/;

/** A statement went wrong at `at`. Thrown within a line, so parsing carries on at the next. */
class Expected extends Error {
  constructor(
    message: string,
    readonly at: Token,
  ) {
    super(message);
  }
}

/** The words of one line, read left to right. */
class Words {
  private readonly words: Token[];
  private next = 0;

  constructor(
    line: string,
    private readonly lineStart: number,
    pattern = /\S+/g,
  ) {
    this.words = [...line.matchAll(pattern)].map((found) => ({ text: found[0], start: lineStart + found.index }));
    this.end = { text: '', start: lineStart + line.trimEnd().length };
  }

  /** Where the line ends, for errors about something missing. */
  readonly end: Token;

  peek = (): Token | undefined => this.words[this.next];

  take = (): Token | undefined => this.words[this.next++];

  /** The next word, which must exist. */
  expect = (message: string): Token => this.take() ?? this.fail(message);

  /** The next word if it is `text`. */
  accept = (text: string): Token | undefined => (this.peek()?.text === text ? this.take() : undefined);

  /** Fails at the next word, or at the end of the line. */
  fail = (message: string): never => {
    throw new Expected(message, this.peek() ?? this.end);
  };

  done = (message: string) => {
    if (this.peek()) this.fail(message);
  };

  /** Everything from the next word to the end of the line, as one token. */
  rest = (line: string): Token | undefined => {
    const word = this.peek();
    if (!word) return undefined;
    this.next = this.words.length;
    return { text: line.slice(word.start - this.lineStart).trimEnd(), start: word.start };
  };
}

const PLACEHOLDER_NAME_EXPECTED = 'Expected an attribute name inside `{}`';

/** A template's placeholders. An empty one is kept, with no text, for `parse` to report. */
const template = (token: Token): TemplateNode => {
  const placeholders: Token[] = [];
  let open: number | undefined;
  for (const [i, char] of [...token.text].entries()) {
    const at = { text: char, start: token.start + i };
    if (char === '{') {
      if (open !== undefined) throw new Expected('Expected `}` to close the placeholder', { ...at, start: token.start + open });
      open = i;
    } else if (char === '}') {
      if (open === undefined) throw new Expected('Expected `{` before `}`: a placeholder is written `{attribute}`', at);
      const name = { text: token.text.slice(open + 1, i), start: token.start + open + 1 };
      if (name.text !== '' && !IDENTIFIER.test(name.text)) {
        throw new Expected(PLACEHOLDER_NAME_EXPECTED, { ...name, start: token.start + open });
      }
      placeholders.push(name);
      open = undefined;
    }
  }
  if (open !== undefined) throw new Expected('Expected `}` to close the placeholder', { text: '{', start: token.start + open });
  return { ...token, placeholders };
};

const entityHeader = (line: string, lineStart: number, doc: string[]): EntityNode => {
  // A quoted type is one word, and `{` is a word of its own even when nothing separates it.
  const words = new Words(line, lineStart, /"[^"]*"|\{|[^\s{]+/g);
  words.take();
  const name = words.expect('Expected an entity name after `entity`, like WatchlistGroup');
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name.text)) {
    throw new Expected('Expected a PascalCase entity name, like WatchlistGroup', name);
  }
  const typeMessage = 'Expected the entity\'s type in double quotes and upper case, like "WATCHLIST_GROUP"';
  const quoted = words.expect(typeMessage);
  if (!/^"[A-Z][A-Z0-9_]*"$/.test(quoted.text)) throw new Expected(typeMessage, quoted);
  const audit = !words.accept('noaudit');
  if (!words.accept('{')) words.fail(audit ? "Expected `noaudit` or `{` after the entity's type" : 'Expected `{` after `noaudit`');
  words.done('Expected the end of the line after `{`');
  return {
    name,
    type: { text: quoted.text.slice(1, -1), start: quoted.start + 1 },
    audit,
    doc,
    attributes: [],
    indexes: [],
    queries: [],
  };
};

const keyLine = (words: Words): KeyNode => {
  const word = words.take()!;
  const sparse = word.text.endsWith('?');
  const index = { text: sparse ? word.text.slice(0, -1) : word.text, start: word.start };
  if (!INDEX.test(index.text)) {
    throw new Expected('Expected `key`, `GSI1` or `GSI2`: indexes are named GSI1 or GSI2', word);
  }
  if (sparse && index.text === 'key') throw new Expected("Expected `key`: only an index can be sparse", word);
  if (!words.accept('pk')) words.fail('Expected `pk` and the partition key template');
  const PK = template(words.expect('Expected the partition key template after `pk`'));
  if (!words.accept('sk')) words.fail('Expected `sk` and the sort key template');
  const SK = template(words.expect('Expected the sort key template after `sk`'));
  words.done('Expected the end of the line after the sort key template');
  return { index, sparse, PK, SK };
};

const queryLine = (line: string, lineStart: number, doc: string[]): QueryNode => {
  // `(`, `)`, `,` and `=` are words of their own.
  const words = new Words(line, lineStart, /[(),=]|[^\s(),=]+/g);
  words.take();
  const name = words.expect('Expected a query name after `query`');
  if (!IDENTIFIER.test(name.text)) throw new Expected('Expected a query name after `query`, like forUser', name);
  if (!words.accept('(')) words.fail('Expected `(` and the parameters after the query name');
  const params: Token[] = [];
  while (!words.accept(')')) {
    if (params.length && !words.accept(',')) words.fail('Expected `,` or `)` after a parameter');
    const param = words.expect('Expected `)` to close the parameters');
    if (!IDENTIFIER.test(param.text)) throw new Expected('Expected a parameter name', param);
    params.push(param);
  }
  if (!words.accept('=')) words.fail('Expected `=` after the parameters');
  const index = words.expect('Expected `key`, `GSI1` or `GSI2` after `=`');
  if (!INDEX.test(index.text)) throw new Expected('Expected `key`, `GSI1` or `GSI2` after `=`', index);
  const query: QueryNode = { name, params, index, doc };
  const kind = words.take();
  if (!kind) return query;
  const bound = (message: string) => template(words.expect(message));
  if (kind.text === 'begins' || kind.text === 'equals') {
    query.condition = { kind: kind.text, template: bound(`Expected a template after \`${kind.text}\``) };
  } else if (kind.text === 'between') {
    const from = bound('Expected the lower bound after `between`');
    if (!words.accept('and')) words.fail('Expected `and` and the upper bound');
    query.condition = { kind: 'between', from, to: bound('Expected the upper bound after `and`') };
  } else {
    throw new Expected(`Expected \`begins\`, \`equals\` or \`between\` after \`${index.text}\``, kind);
  }
  words.done('Expected the end of the line after the condition');
  return query;
};

const attributeLine = (line: string, words: Words, doc: string[]): AttributeNode => {
  const word = words.take()!;
  const optional = word.text.endsWith('?');
  const name = { text: optional ? word.text.slice(0, -1) : word.text, start: word.start };
  if (!IDENTIFIER.test(name.text)) {
    throw new Expected('Expected an attribute, a `key` or index line, a `query` or `}`', word);
  }
  const type = words.rest(line) ?? words.fail(`Expected a type after \`${name.text}\`, like \`${name.text} string\``);
  return { name, optional, type, doc };
};

/** The line up to a `//` comment, if it has one outside a quoted string. */
const withoutComment = (line: string) => {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === '\\') i++;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '/' && line[i + 1] === '/') {
      return line.slice(0, i);
    }
  }
  return line;
};

/** `pk` after `key` is what lets an attribute also be called `key`. */
const isKeyLine = (text: string) => {
  const [first, second] = text.split(/\s+/);
  return /^GSI\d+\??$/.test(first!) || (/^key\??$/.test(first!) && second === 'pk');
};

/** Checks what can only be seen once an entity is complete. */
const finish = (entity: EntityNode, fail: (message: string, at: Token) => void, keyFailed: boolean) => {
  if (!entity.key && !keyFailed) {
    fail(`Expected a key line in ${entity.name.text}, like \`key pk GROUP#{groupId} sk GROUP\``, entity.name);
  }
  for (const names of [entity.attributes.map(({ name }) => name), entity.indexes.map(({ index }) => index), entity.queries.map(({ name }) => name)]) {
    const seen = new Set<string>();
    for (const name of names) {
      if (seen.has(name.text)) fail(`\`${name.text}\` is already defined in ${entity.name.text}`, name);
      seen.add(name.text);
    }
  }
};

/**
 * Parses a `.dynamo` file. The language is line-based: each line is one
 * statement, so a mistake is reported and parsing carries on at the next line.
 */
export const parse = (source: string): SchemaNode => {
  const schema: SchemaNode = { imports: [], entities: [], errors: [] };
  const fail = (message: string, at: Token) =>
    schema.errors.push({ message, start: at.start, length: at.text.length });
  const failEmptyPlaceholders = (templates: TemplateNode[]) => {
    for (const { start, text } of templates.flatMap(({ placeholders }) => placeholders)) {
      if (text === '') schema.errors.push({ message: PLACEHOLDER_NAME_EXPECTED, start: start - 1, length: 2, recovered: true });
    }
  };
  let entity: EntityNode | undefined;
  let doc: string[] = [];
  let lineStart = 0;

  /** Set after a failed entity header, so its body isn't reported line by line. */
  let skipping = false;
  /** Set when the entity's `key` line was reported, so it isn't also reported missing. */
  let keyFailed = false;

  const close = () => {
    finish(entity!, fail, keyFailed);
    if (schema.entities.some(({ name }) => name.text === entity!.name.text)) {
      fail(`\`${entity!.name.text}\` is already defined`, entity!.name);
    }
    schema.entities.push(entity!);
    entity = undefined;
    keyFailed = false;
  };

  for (const whole of source.split('\n')) {
    const start = lineStart;
    lineStart += whole.length + 1;
    if (whole.trim().startsWith('///')) {
      doc.push(whole.trim().slice(3).trim());
      continue;
    }
    const line = withoutComment(whole);
    const text = line.trim();
    if (text === '') continue;
    const lineDoc = doc;
    doc = [];
    const words = new Words(line, start);
    const first = words.peek()!;
    try {
      if (first.text === 'entity') {
        if (entity) {
          fail(`Expected \`}\` to close ${entity.name.text} before the next entity`, first);
          close();
        }
        entity = entityHeader(line, start, lineDoc);
      } else if (first.text === 'import' && (entity || schema.entities.length)) {
        // Imports come first, so the TypeScript the schema stands for keeps the source's order.
        words.fail('Expected `import type` lines before the first entity');
      } else if (skipping) {
        if (text === '}') skipping = false;
      } else if (!entity) {
        if (text.startsWith('import type ')) schema.imports.push({ text, start: first.start });
        else if (first.text === 'import') words.fail('Expected `import type`: a schema imports only types');
        else words.fail(`Expected an entity, like ${ENTITY_EXAMPLE}, or an \`import type\` line`);
      } else if (text === '}') {
        close();
      } else if (isKeyLine(text)) {
        const node = keyLine(words);
        failEmptyPlaceholders([node.PK, node.SK]);
        if (node.index.text !== 'key') entity.indexes.push(node);
        else if (entity.key) fail(`\`key\` is already defined in ${entity.name.text}`, node.index);
        else entity.key = node;
      } else if (first.text === 'query' && /[(=]/.test(text)) {
        const query = queryLine(line, start, lineDoc);
        failEmptyPlaceholders(conditionTemplates(query));
        entity.queries.push(query);
      } else {
        entity.attributes.push(attributeLine(line, words, lineDoc));
      }
    } catch (error) {
      if (!(error instanceof Expected)) throw error;
      fail(error.message, error.at);
      if (entity && /^key\b/.test(text)) keyFailed = true;
      // An entity that couldn't be opened: skip to its `}`.
      if (!entity && (first.text === 'entity' || text.endsWith('{'))) skipping = true;
    }
  }
  if (entity) {
    fail(`Expected \`}\` to close ${entity.name.text}`, entity.name);
    close();
  }
  return schema;
};

/** An offset in the source as a 1-based line and column. */
export const position = (source: string, offset: number) => {
  const before = source.slice(0, offset).split('\n');
  return { line: before.length, column: before.at(-1)!.length + 1 };
};

/** Errors as `file:line:column: message`, one a line. */
export const formatErrors = (file: string, source: string, errors: SchemaError[]) =>
  errors
    .map((error) => ({ error, at: position(source, error.start) }))
    .sort((a, b) => a.error.start - b.error.start)
    .map(({ error, at }) => `${file}:${at.line}:${at.column}: ${error.message}`)
    .join('\n');
