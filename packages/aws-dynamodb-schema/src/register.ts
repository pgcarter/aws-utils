/**
 * Loads `.dynamo` files in Node, as their entities map:
 * `node --import @bm8/aws-dynamodb-schema/register app.js`. It works with
 * `tsx` too, before or after `--import tsx`.
 */
import { register } from 'node:module';

register('./hooks.js', import.meta.url);
