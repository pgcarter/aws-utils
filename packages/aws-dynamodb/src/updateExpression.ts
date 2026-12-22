export interface UpdateExpressionResult {
  UpdateExpression: string;
  ExpressionAttributeNames: Record<string, string>;
  ExpressionAttributeValues?: Record<string, unknown>;
}

export interface AuditPayload {
  actor: object;
  now: string;
}

export const buildUpdateExpression = (
  patch: Record<string, unknown>,
  remove?: readonly string[],
  audit?: AuditPayload,
  add: Record<string, unknown> = {},
): UpdateExpressionResult => {
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  const sets: string[] = [];
  const removes: string[] = [];
  const adds: string[] = [];
  let i = 0;
  for (const [attr, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const nameKey = `#a${i}`;
    const valueKey = `:a${i}`;
    names[nameKey] = attr;
    values[valueKey] = value;
    sets.push(`${nameKey} = ${valueKey}`);
    i += 1;
  }
  for (const attr of remove ?? []) {
    const nameKey = `#a${i}`;
    names[nameKey] = attr;
    removes.push(nameKey);
    i += 1;
  }
  for (const [attr, amount] of Object.entries(add)) {
    const nameKey = `#a${i}`;
    const valueKey = `:a${i}`;
    names[nameKey] = attr;
    values[valueKey] = amount;
    adds.push(`${nameKey} ${valueKey}`);
    i += 1;
  }
  if (audit) {
    const auditFields: Array<readonly [string, unknown, boolean]> = [
      ['createdAt', audit.now, true],
      ['createdBy', audit.actor, true],
      ['modifiedAt', audit.now, false],
      ['modifiedBy', audit.actor, false],
    ];
    for (const [attr, value, ifNotExists] of auditFields) {
      const nameKey = `#a${i}`;
      const valueKey = `:a${i}`;
      names[nameKey] = attr;
      values[valueKey] = value;
      sets.push(
        ifNotExists
          ? `${nameKey} = if_not_exists(${nameKey}, ${valueKey})`
          : `${nameKey} = ${valueKey}`,
      );
      i += 1;
    }
  }
  const clauses: string[] = [];
  if (sets.length) clauses.push(`SET ${sets.join(', ')}`);
  if (removes.length) clauses.push(`REMOVE ${removes.join(', ')}`);
  if (adds.length) clauses.push(`ADD ${adds.join(', ')}`);
  return {
    UpdateExpression: clauses.join(' '),
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: sets.length || adds.length ? values : undefined,
  };
};
