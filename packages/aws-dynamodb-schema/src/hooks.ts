import type { LoadHook } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadDynamo } from './load.js';

/** Node's module hook, registered by `register.js`, that serves `.dynamo` files. */
export const load: LoadHook = async (url, context, nextLoad) =>
  url.startsWith('file:') && url.endsWith('.dynamo')
    ? { format: 'module', source: loadDynamo(fileURLToPath(url)), shortCircuit: true }
    : nextLoad(url, context);
