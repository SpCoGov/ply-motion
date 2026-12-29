import net from 'node:net';
import { pathToFileURL } from 'node:url';
import { MCP_TOOLS, validateMcpArguments } from './mcp-tools.mjs';
import { MAX_REQUEST_BYTES, SIZE_ERROR, readRequests } from './mcp-input.mjs';

export function editorPort(args) {
  if (!args.length) return 4174;
  if (args.length !== 2 || args[0] !== '--port' || !/^\d{1,5}$/.test(args[1]) || +args[1] < 1 || +args[1] > 65535) {
    throw new Error('Usage: node mcp.mjs [--port 1-65535]');
  }
  return Number(args[1]);
}

// Tool calls use short-lived sockets. Keep one separate presence connection
// for the lifetime of an initialized stdio client, even between calls.
function trackClient(input, port) {
  let socket, retry;
  function connect() {
    if (input.destroyed || input.readableEnded) return;
    socket = net.createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => socket.write('{"name":"client_connected","arguments":{}}\n'));
    socket.on('error', () => { /* The editor may be off. Retry until stdin closes. */ });
    socket.on('close', () => { if (!input.destroyed && !input.readableEnded) retry = setTimeout(connect, 3000).unref(); });
    socket.resume();
    socket.unref();
  }
  function stop() { clearTimeout(retry); socket?.destroy(); }
  input.once('end', stop);
  input.once('close', stop);
  connect();
}

function callEditor(name, args, port) {
  const request = JSON.stringify({ name, arguments: args });
  if (Buffer.byteLength(request) > MAX_REQUEST_BYTES) throw new Error(SIZE_ERROR);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let data = '', bytes = 0, connected = false;
    const fail = error => { socket.destroy(); reject(error); };
    socket.setTimeout(12000, () => fail(new Error('PlyMotion request timed out')));
    socket.on('error', error => fail(new Error(connected ? `PlyMotion connection failed: ${error.code} (${bytes} bytes received)` : `Open PlyMotion and enable MCP on port ${port} in the toolbar`)));
    socket.on('connect', () => { connected = true; socket.write(request + '\n'); });
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 64 * 1024 * 1024) return fail(new Error('PlyMotion response is too large'));
      const end = chunk.indexOf('\n');
      if (end === -1) data += chunk;
      else {
        try { const result = JSON.parse(data + chunk.slice(0, end)); socket.destroy(); resolve(result); }
        catch { fail(new Error('Invalid PlyMotion response')); }
      }
    });
    socket.on('end', () => fail(new Error(`PlyMotion closed the connection before a complete response (${bytes} bytes received)`)));
  });
}

export function startAdapter(input, output, invoke = callEditor, port = 4174) {
  let initialized = false, ready = false, pending = 0;
  const write = message => output.write(JSON.stringify(message) + '\n');
  async function handle(line) {
    let message;
    try { message = JSON.parse(line); }
    catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); return; }
    const id = message?.id ?? null;
    const error = (code, text) => write({ jsonrpc: '2.0', id, error: { code, message: text } });
    if (!message || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' || ('id' in message && typeof message.id !== 'string' && !(typeof message.id === 'number' && Number.isFinite(message.id)))) return error(-32600, 'Invalid request');
    if (!('id' in message)) {
      if (message.method === 'notifications/initialized' && initialized && !ready) {
        ready = true;
        if (invoke === callEditor) trackClient(input, port);
      }
      return;
    }
    let result;
    if (message.method === 'ping') result = {};
    else if (message.method === 'initialize') {
      if (initialized) return error(-32600, 'Already initialized');
      const { protocolVersion, clientInfo, capabilities } = message.params || {};
      if (typeof protocolVersion !== 'string' || typeof clientInfo?.name !== 'string' || typeof clientInfo?.version !== 'string' || !capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) return error(-32602, 'Invalid initialization parameters');
      initialized = true;
      const versions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
      result = { protocolVersion: versions.includes(message.params.protocolVersion) ? message.params.protocolVersion : '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'plymotion', version: '0.1.0' }, instructions: 'Enable MCP in the running PlyMotion desktop editor. Each request is limited to 4 MiB of UTF-8 JSON, including any base64 data. Read get_project before editing and use its revision. Changes remain unsaved until the user saves in the app.' };
    } else if (!ready) return error(-32600, 'Initialize the MCP session first');
    else if (message.method === 'tools/list') result = { tools: MCP_TOOLS };
    else if (message.method === 'tools/call') {
      const { name, arguments: args = {} } = message.params || {};
      try { validateMcpArguments(name, args); }
      catch (caught) { return error(-32602, caught.message); }
      if (pending >= 8) return error(-32000, 'PlyMotion is busy. Retry after an outstanding call finishes.');
      pending++;
      try {
        const response = await invoke(name, args, port);
        result = response.error ? { isError: true, content: [{ type: 'text', text: response.error }] } : { content: [{ type: 'text', text: JSON.stringify(response.result) }], structuredContent: response.result };
      } catch (caught) { result = { isError: true, content: [{ type: 'text', text: caught.message }] }; }
      finally { pending--; }
    } else return error(-32601, 'Method not found');
    write({ jsonrpc: '2.0', id, result });
  }

  readRequests(input, line => {
    void handle(line).catch(() => write({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'MCP request failed' } }));
  }, id => write({ jsonrpc: '2.0', id, error: { code: -32600, message: SIZE_ERROR } }));
}

if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  process.stdout.on('error', () => process.exit(0));
  startAdapter(process.stdin, process.stdout, callEditor, editorPort(process.argv.slice(2)));
}
