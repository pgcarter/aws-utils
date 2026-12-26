import { createDynamoClient } from '@bm8/aws-dynamodb';
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import entities, { type GroupMember } from './schema.dynamo';

declare const client: DynamoDBClient;

const db = createDynamoClient({ tableName: 'app', entities, client, getActor: () => ({ id: 'app' }) });

export const groupsOf = async (userId: string): Promise<string[]> =>
  (await db.GroupMember.forUser({ userId })).map((member: GroupMember) => member.groupId);

export const roleIn = async (groupId: string, userId: string) => (await db.GroupMember.get({ groupId, userId }))?.role;
