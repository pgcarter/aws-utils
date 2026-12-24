// TypeScript 7.1 launches this process to read `.dynamo` files: JSON-RPC
// messages with `Content-Length` headers, over stdin and stdout.
import { parse } from './parse.js';
import { toVirtual } from './virtual.js';

/** The code TypeScript shows a syntax error with, after the `diagnosticSource`. */
const SYNTAX_ERROR = 1;

const handlers: Record<string, (params: { content?: string }) => unknown> = {
  initialize: () => ({ positionEncoding: 'utf-16', diagnosticSource: 'dynamo' }),
  openProject: () => ({}),
  closeProject: () => null,
  transform: ({ content = '' }) => {
    const schema = parse(content);
    return {
      extension: '.ts',
      ...toVirtual(schema),
      diagnostics: schema.errors.map(({ message, start, length }) => ({
        messageText: message,
        start,
        length,
        code: SYNTAX_ERROR,
      })),
    };
  },
};

const reply = (message: { id: unknown; method: string; params: { content?: string } }) => {
  const handler = handlers[message.method];
  if (!handler) return { error: { code: -32601, message: `Unknown method ${message.method}` } };
  try {
    return { result: handler(message.params) };
  } catch (error) {
    return { error: { code: -32603, message: String(error) } };
  }
};

let buffer = Buffer.alloc(0);
process.stdin.on('end', () => process.exit(0));
process.stdin.on('data', (chunk: Buffer) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf('\r\n\r\n');
    if (headerEnd === -1) return;
    const length = Number(/Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1]);
    const bodyStart = headerEnd + 4;
    if (buffer.length < bodyStart + length) return;
    const message = JSON.parse(buffer.subarray(bodyStart, bodyStart + length).toString());
    buffer = buffer.subarray(bodyStart + length);
    // Notifications have no id and get no reply.
    if (message.id === undefined) continue;
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply(message) }));
    process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
    process.stdout.write(body);
  }
});
