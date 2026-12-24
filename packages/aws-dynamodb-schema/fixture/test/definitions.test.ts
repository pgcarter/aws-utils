import { expect, test } from 'vitest';
import { handwritten } from '../src/handwritten.js';
import entities from '../src/table.dynamo';

test('a .dynamo file gives the same definitions as writing them by hand', () => {
  expect(entities).toEqual(handwritten);
});
