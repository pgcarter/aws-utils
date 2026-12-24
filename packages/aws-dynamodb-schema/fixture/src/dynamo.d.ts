// Until the content mapper types `.dynamo` imports, they are untyped entity maps.
declare module '*.dynamo' {
  import type { Entities } from '@bm8/aws-dynamodb';
  const entities: Entities;
  export default entities;
}
