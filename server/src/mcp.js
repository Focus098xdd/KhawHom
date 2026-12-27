const CONNECT_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 60_000;

// Model tool names allow only [A-Za-z0-9_-]{1,64}.
export const mcpToolName = (server, tool) => `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);

export class McpManager {
  constructor({ getConfig, secrets, registry, log, onChange }) {
    Object.assign(this, { getConfig, secrets, registry, log, onChange });
    this.servers = new Map(); // name -> { status, error, toolCount, client }
  }

  status() {
    return [...this.servers].map(([name, { status, error, toolCount }]) => ({ name, status, error, toolCount }));
  }

  async reload() {
    await this.close();
    for (const name of this.servers.keys()) this.registry.replaceSource(`mcp:${name}`, []);
    this.servers.clear();
    const entries = Object.entries(this.getConfig().mcpServers);
    for (const [name, cfg] of entries) this.servers.set(name, { status: cfg.enabled === false ? 'disabled' : 'connecting', toolCount: 0 });
    await Promise.all(entries.filter(([, cfg]) => cfg.enabled !== false).map(([name, cfg]) => this.#connect(name, cfg)));
  }

  async #connect(name, cfg) {
    const state = this.servers.get(name);
    try {
      const client = await this.#open(cfg);
      // reload() may have replaced this server while it was still starting.
      if (this.servers.get(name) !== state) { await client.close(); return; }
      Object.assign(state, { client, status: 'connected', error: null });
      client.onclose = () => {
        if (state.client !== client) return;
        Object.assign(state, { client: null, status: 'disconnected' });
        this.log?.warn('mcp.closed', { server: name });
        this.onChange?.();
      };
      const { tools } = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS });
      state.toolCount = tools.length;
      this.registry.replaceSource(`mcp:${name}`, tools.map((t) => ({
        name: mcpToolName(name, t.name),
        description: (t.description ?? t.title ?? t.name).slice(0, 1000),
        parameters: t.inputSchema,
        run: (args, { signal }) => this.#call(name, cfg, t.name, args, signal),
      })));
      this.log?.info('mcp.connected', { server: name, tools: tools.length });
    } catch (err) {
      Object.assign(state, { status: 'error', error: err.message });
      this.log?.warn('mcp.failed', { server: name, error: err.message });
    }
    this.onChange?.();
  }

  // The SDK is loaded only when a server is configured, to keep the idle app small.
  async #open(cfg) {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const connect = async (transport) => {
      const client = new Client({ name: 'khawhom', version: '0.1.0' });
      try { await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS }); } catch (err) { await client.close().catch(() => {}); throw err; }
      return client;
    };
    const expand = (o = {}) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, this.secrets.expand(v)]));
    if (cfg.command) {
      const { StdioClientTransport, getDefaultEnvironment } = await import('@modelcontextprotocol/sdk/client/stdio.js');
      return connect(new StdioClientTransport({ command: cfg.command, args: cfg.args, cwd: cfg.cwd, env: { ...getDefaultEnvironment(), ...expand(cfg.env) }, stderr: 'ignore' }));
    }
    const url = new URL(cfg.url);
    const options = { requestInit: { headers: expand(cfg.headers) } };
    const sse = async () => connect(new (await import('@modelcontextprotocol/sdk/client/sse.js')).SSEClientTransport(url, options));
    if (cfg.transport === 'sse') return sse();
    try {
      return await connect(new (await import('@modelcontextprotocol/sdk/client/streamableHttp.js')).StreamableHTTPClientTransport(url, options));
    } catch (err) {
      if (cfg.transport === 'http') throw err;
      return sse().catch(() => { throw err; }); // older servers speak SSE only
    }
  }

  async #call(name, cfg, tool, args, signal) {
    if (!this.servers.get(name)?.client) await this.#connect(name, cfg);
    const { client, error } = this.servers.get(name) ?? {};
    if (!client) throw new Error(`MCP ${name} ต่อไม่ได้: ${error ?? 'ถูกปิด'}`);
    const result = await client.callTool({ name: tool, arguments: args }, undefined, { signal, timeout: CALL_TIMEOUT_MS });
    const text = (result.content ?? []).map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n') || JSON.stringify(result.structuredContent ?? {});
    if (result.isError) throw new Error(text);
    return text;
  }

  async close() {
    await Promise.all([...this.servers.values()].map((s) => { const c = s.client; s.client = null; return c?.close().catch(() => {}); }));
  }
}
