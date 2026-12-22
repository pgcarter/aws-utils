import type { _Record } from '@aws-sdk/client-dynamodb-streams';
import type { EntityDefinition, StoredRow } from '@bm8/aws-dynamodb/next';

export type DynamoDBRecord = _Record;

export type StreamEvent = 'INSERT' | 'MODIFY' | 'REMOVE';

/** The same entities given to `createDynamoClient`. */
export type EntityMap = Record<string, EntityDefinition>;

export interface RecordMeta {
  /** The item's table key, as stored. */
  key: { PK: string; SK: string };
  eventID: string;
  sequenceNumber: string;
  approximateCreationDateTime?: Date;
}

export interface InsertArg<
  D extends EntityDefinition,
  Actor extends object = object,
> extends RecordMeta {
  entity: StoredRow<D, Actor>;
}

export interface ModifyArg<
  D extends EntityDefinition,
  Actor extends object = object,
> extends RecordMeta {
  oldEntity: StoredRow<D, Actor>;
  newEntity: StoredRow<D, Actor>;
}

export interface RemoveArg<
  D extends EntityDefinition,
  Actor extends object = object,
> extends RecordMeta {
  entity: StoredRow<D, Actor>;
}

export type HandlerArg<
  Event extends StreamEvent,
  Entities extends EntityMap,
  Name extends keyof Entities,
  Actor extends object = object,
> = Event extends 'INSERT'
  ? InsertArg<Entities[Name], Actor>
  : Event extends 'MODIFY'
    ? ModifyArg<Entities[Name], Actor>
    : Event extends 'REMOVE'
      ? RemoveArg<Entities[Name], Actor>
      : never;

export type Handler<
  Event extends StreamEvent,
  Entities extends EntityMap,
  Name extends keyof Entities,
  Actor extends object = object,
> = (arg: HandlerArg<Event, Entities, Name, Actor>) => void | Promise<void>;

export interface BatchItemFailure {
  itemIdentifier: string;
}

export interface ProcessResult {
  batchItemFailures: BatchItemFailure[];
}
