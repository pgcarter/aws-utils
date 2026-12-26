import { type ChildProcess, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface TextEdit {
  range: Range;
  newText: string;
}

/** Where a cursor is: a file in the app, and an offset in its text. */
export interface Cursor {
  file: string;
  position: Position;
}

// The script itself, not the `.bin` shim, as it's run with node.
const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));

/**
 * The real TypeScript 7 language server, run over an app directory, as an
 * editor runs it: JSON-RPC with `Content-Length` headers over stdio.
 */
export class LanguageServer {
  readonly root: string;
  private readonly server: ChildProcess;
  private readonly pending = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>();
  private readonly texts = new Map<string, string>();
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private version = 1;

  private constructor(root: string) {
    this.root = root;
    this.server = spawn(process.execPath, [tsc, '--lsp', '--stdio'], { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] });
    this.server.stdout!.on('data', (chunk: Buffer) => this.receive(chunk));
  }

  /**
   * Starts a server over the app in `root`, letting it run content mappers.
   * The server loads only mappers inside the open workspace, so `workspace`
   * must contain the mapper package's real path, not just the app.
   */
  static async start(root: string, workspace: string) {
    const server = new LanguageServer(root);
    await server.request('initialize', {
      processId: process.pid,
      rootUri: pathToFileURL(workspace).href,
      capabilities: {
        textDocument: { hover: { contentFormat: ['markdown'] }, rename: { prepareSupport: true } },
        workspace: { workspaceEdit: { documentChanges: true }, configuration: true },
      },
      initializationOptions: { runExternalCode: true },
    });
    server.notify('initialized', {});
    return server;
  }

  uri = (file: string) => pathToFileURL(`${this.root}/${file}`).href;

  file = (uri: string) => fileURLToPath(uri).slice(this.root.length + 1);

  /** Opens a file of the app, as it is on disk or with `text`. */
  open(file: string, text = readFileSync(`${this.root}/${file}`, 'utf8')) {
    this.texts.set(file, text);
    const languageId = file.endsWith('.ts') ? 'typescript' : 'dynamo';
    this.notify('textDocument/didOpen', { textDocument: { uri: this.uri(file), languageId, version: 1, text } });
  }

  /** Replaces an open file's text, as typing would. */
  change(file: string, text: string) {
    this.texts.set(file, text);
    this.notify('textDocument/didChange', {
      textDocument: { uri: this.uri(file), version: ++this.version },
      contentChanges: [{ text }],
    });
  }

  /** The place of the `|` in `needle`, which is found in the open file without it. */
  at(file: string, needle: string): Cursor {
    const text = this.texts.get(file)!;
    const found = text.indexOf(needle.replace('|', ''));
    if (found === -1) throw new Error(`${needle} isn't in ${file}`);
    const lines = text.slice(0, found + needle.indexOf('|')).split('\n');
    return { file, position: { line: lines.length - 1, character: lines.at(-1)!.length } };
  }

  ask = <T>(method: string, { file, position }: Cursor, params: object = {}) =>
    this.request<T>(method, { textDocument: { uri: this.uri(file) }, position, ...params });

  /** The errors in an open file, as `line:column: message`, counting from 1. */
  async diagnostics(file: string) {
    const { items } = await this.request<{ items: { range: Range; message: string }[] }>('textDocument/diagnostic', {
      textDocument: { uri: this.uri(file) },
    });
    return items.map(({ range: { start }, message }) => `${start.line + 1}:${start.character + 1}: ${message}`);
  }

  stop() {
    this.server.kill();
  }

  private request<T>(method: string, params: object) {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result as T)));
      this.send({ id, method, params });
    });
  }

  private notify(method: string, params: object) {
    this.send({ method, params });
  }

  private send(message: object) {
    const body = JSON.stringify({ jsonrpc: '2.0', ...message });
    this.server.stdin!.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  private receive(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const length = Number(/Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, headerEnd).toString())![1]);
      const bodyStart = headerEnd + 4;
      if (this.buffer.length < bodyStart + length) return;
      const message = JSON.parse(this.buffer.subarray(bodyStart, bodyStart + length).toString());
      this.buffer = this.buffer.subarray(bodyStart + length);
      if (message.method && message.id !== undefined) {
        // A request from the server. It asks for settings, which the defaults answer.
        const result = message.method === 'workspace/configuration' ? message.params.items.map(() => null) : null;
        this.send({ id: message.id, result });
      } else if (message.id !== undefined) {
        this.pending.get(message.id)?.(message);
        this.pending.delete(message.id);
      }
    }
  }
}
