// How an agent connects to Quicknote's MCP server (Settings → Agents): its
// address and ready-to-paste client setups. Pure, no Tauri or DOM imports,
// so Node can test it.

export const MCP_SERVER_NAME = 'quicknote';

// The tunnel's public address when there is one, else the local one (fine
// for agents on this computer).
export function mcpBaseUrl(config) {
  const url = String(config?.publicUrl || '').trim().replace(/\/+$/, '');
  return url || `http://127.0.0.1:${config?.port || 7820}`;
}

// The endpoint, with the key in the path when the server takes it there.
export function mcpEndpoint(config, key) {
  const base = `${mcpBaseUrl(config)}/mcp`;
  return config?.keyInPath ? `${base}/${key}` : base;
}

// Shown with the key masked unless revealed; copied with the real one.
export function maskedKey(key) {
  return key ? `${key.slice(0, 4)}${'•'.repeat(20)}` : '';
}

function shellQuote(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

// `claude mcp add` for Claude Code (local or in a cloud environment).
export function claudeCommand(config, key) {
  const parts = ['claude', 'mcp', 'add', '--transport', 'http', MCP_SERVER_NAME, shellQuote(mcpEndpoint(config, key))];
  if (!config?.keyInPath) parts.push('--header', `"Authorization: Bearer ${key}"`);
  return parts.join(' ');
}

// The `mcpServers` entry most clients read (.mcp.json, Claude Desktop, Cursor…).
export function jsonConfig(config, key) {
  const server = { type: 'http', url: mcpEndpoint(config, key) };
  if (!config?.keyInPath) server.headers = { Authorization: `Bearer ${key}` };
  return JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: server } }, null, 2);
}
