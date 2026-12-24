import { canMatchSortKey, OPERATION_NAMES } from '@bm8/aws-dynamodb';
import { attributeType, compileEntity } from './compile.js';
import type { AttributeNode, EntityNode, KeyNode, QueryNode, SchemaError, TemplateNode, Token } from './parse.js';

/** A broken rule in a schema that parses, at the place it was broken. */
export interface Problem extends SchemaError {
  /** Set for a placeholder that names no attribute, for which TypeScript can suggest the one meant. */
  unknownAttribute?: true;
}

const at = (token: Token, message: string): Problem => ({ message, start: token.start, length: token.text.length });

const isOpaque = ({ type }: AttributeNode) => {
  const runtime = attributeType(type.text);
  return typeof runtime === 'object' && 'opaque' in runtime;
};

/** A query condition's templates: one, two for `between`, or none. */
export const conditionTemplates = ({ condition }: QueryNode): TemplateNode[] =>
  !condition ? [] : condition.kind === 'between' ? [condition.from, condition.to] : [condition.template];

/**
 * Checks a parsed entity's templates and queries against the rules
 * `defineEntity` applies to them, so each problem can be shown where it is in
 * the `.dynamo` file. Managed and reserved names are left to `defineEntity`.
 * At most one problem per token, in source order.
 */
export const validate = (entity: EntityNode): Problem[] => {
  const problems: Problem[] = [];
  const attributes = new Map(entity.attributes.map((node) => [node.name.text, node]));
  const { config } = compileEntity(entity);

  /** Whether all of a template's placeholders are attributes that can be in it. */
  const checkTemplate = ({ placeholders }: TemplateNode, sparse: boolean, isKey: boolean) => {
    let fine = true;
    for (const placeholder of placeholders) {
      const attribute = attributes.get(placeholder.text);
      const problem = !attribute
        ? { ...at(placeholder, `\`${placeholder.text}\` is not an attribute`), unknownAttribute: true as const }
        : isKey && isOpaque(attribute)
          ? at(placeholder, `\`${placeholder.text}\` is opaque, so it can't be part of a key`)
          : attribute.optional && !sparse
            ? at(placeholder, `\`${placeholder.text}\` is optional, so it can only be part of a sparse index`)
            : undefined;
      if (problem) problems.push(problem);
      fine &&= !problem;
    }
    return fine;
  };

  const keys: KeyNode[] = [entity.key!, ...entity.indexes];
  const fineKeys = new Set(
    keys.filter((node) =>
      [checkTemplate(node.PK, node.sparse, true), checkTemplate(node.SK, node.sparse, true)].every(Boolean),
    ),
  );

  for (const query of entity.queries) {
    const { name, params, index, condition } = query;
    if (OPERATION_NAMES.some((operation) => operation === name.text)) {
      problems.push(at(name, `\`${name.text}\` is an operation, so it can't name a query`));
    }
    const node = keys.find((key) => key.index.text === index.text);
    if (!node) problems.push(at(index, `${entity.name.text} has no ${index.text}`));
    // A query's parameters are always given, so they can be optional attributes.
    const bounds = conditionTemplates(query);
    const fineCondition = bounds.map((template) => checkTemplate(template, true, false)).every(Boolean);
    if (!node) continue;

    const needed = new Set(
      [node.PK, ...bounds].flatMap(({ placeholders }) => placeholders.map(({ text }) => text)),
    );
    const missing = [...needed].filter((param) => attributes.has(param) && !params.some(({ text }) => text === param));
    if (missing.length) {
      const list = missing.map((param) => `\`${param}\``).join(', ');
      problems.push(at(name, `${name.text} needs the parameter${missing.length > 1 ? 's' : ''} ${list}`));
    }
    for (const param of params) {
      if (!needed.has(param.text)) problems.push(at(param, `\`${param.text}\` isn't used by ${name.text}`));
    }

    if (!condition || !fineCondition || !fineKeys.has(node)) continue;
    const compiled = config.queries![name.text]!;
    const templates = { PK: node.PK.text, SK: node.SK.text };
    if (!canMatchSortKey(compiled, templates, config.attributes)) {
      const sortKey = `${index.text}'s sort key, \`${node.SK.text}\``;
      if (condition.kind === 'between') {
        const { from, to } = condition;
        problems.push({
          message: `\`${from.text}\` to \`${to.text}\` can never match ${sortKey}`,
          start: from.start,
          length: to.start + to.text.length - from.start,
        });
      } else {
        problems.push(at(condition.template, `\`${condition.template.text}\` can never match ${sortKey}`));
      }
    }
  }

  const sorted = problems.sort((a, b) => a.start - b.start);
  return sorted.filter((problem, i) => i === 0 || problem.start !== sorted[i - 1]!.start);
};
