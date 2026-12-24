// Type-checked by `pnpm typecheck:tests`, never run: the import's types come
// from the content mapper, and must match the hand-written definitions'.
import { expectTypeOf } from 'vitest';
import type { Page } from '@bm8/aws-dynamodb';
import type { Holding } from '../src/types.js';
import { handwritten } from '../src/handwritten.js';
import entities, { type ClosingPrice, type Valuation, type WatchlistGroupMembership } from '../src/table.dynamo';
import { makeDb } from './client.js';

expectTypeOf(entities).toEqualTypeOf(handwritten);

expectTypeOf<WatchlistGroupMembership>().toEqualTypeOf<{
  groupId: string;
  userId: string;
  role: 'owner' | 'member';
}>();
expectTypeOf<Valuation>().toEqualTypeOf<{
  portfolioId: string;
  year: number;
  final: boolean;
  basis: 'cost' | 'market';
  level?: 1 | 2 | 3;
  mood?: 'calm' | "it's" | 'say "hi"' | '// not a comment';
  holdings: Holding[];
  tags: Record<string, string | null>;
}>();
expectTypeOf<ClosingPrice['source']>().toEqualTypeOf<string | undefined>();

const db = makeDb(entities);
const byHand = makeDb(handwritten);

expectTypeOf(db.WatchlistGroupMembership.forUser).toEqualTypeOf(byHand.WatchlistGroupMembership.forUser);
expectTypeOf(db.ClosingPrice.upTo.page).toEqualTypeOf(byHand.ClosingPrice.upTo.page);
expectTypeOf(db.WatchlistGroupMembership.forUser).parameter(0).toEqualTypeOf<{ userId: string }>();
expectTypeOf(db.ClosingPrice.fromSource.page({ source: 'ASX' }, { limit: 10 })).resolves.toMatchTypeOf<
  Page<ClosingPrice>
>();
