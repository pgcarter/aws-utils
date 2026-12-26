// Imports the broken schema, so `tsc` checks it.
import portfolios from './missing-type.dynamo';

export const all = { ...portfolios };
