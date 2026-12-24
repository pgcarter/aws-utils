// Imports the broken schema, so `tsc` checks it.
import groups, { type WatchlistGroup } from './syntax.dynamo';

// Neither import is reported: the schema's syntax error is enough.
export const group: WatchlistGroup = groups.WatchlistGroup.anything;
