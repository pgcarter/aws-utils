// Imports the broken schema, so `tsc` checks it.
import entities, { type Member } from './rules.dynamo';

// The row type survives the schema's mistakes.
export const member: Member = { groupId: 'g', userId: 'u', joined: new Date(), role: 'owner' };
export const definition = entities.Member;
