import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeCommand, jsonConfig, maskedKey, mcpBaseUrl, mcpEndpoint } from '../src/lib/mcpConnect.js';

const KEY = 'qnk_abcDEF123-_';

test('the endpoint is the tunnel when set, else this computer', () => {
  assert.equal(mcpBaseUrl({ port: 7820, publicUrl: '' }), 'http://127.0.0.1:7820');
  assert.equal(mcpBaseUrl({ port: 7820, publicUrl: 'https://box.tail1.ts.net//' }), 'https://box.tail1.ts.net');
  assert.equal(mcpEndpoint({ port: 9000 }, KEY), 'http://127.0.0.1:9000/mcp');
  assert.equal(mcpEndpoint({ port: 9000, keyInPath: true }, KEY), `http://127.0.0.1:9000/mcp/${KEY}`);
});

test('client setups carry the key in a header, or in the path when asked', () => {
  const config = { port: 7820, publicUrl: 'https://box.tail1.ts.net' };
  assert.equal(
    claudeCommand(config, KEY),
    `claude mcp add --transport http quicknote https://box.tail1.ts.net/mcp --header "Authorization: Bearer ${KEY}"`
  );
  assert.equal(claudeCommand({ ...config, keyInPath: true }, KEY), `claude mcp add --transport http quicknote https://box.tail1.ts.net/mcp/${KEY}`);
  assert.deepEqual(JSON.parse(jsonConfig(config, KEY)), {
    mcpServers: { quicknote: { type: 'http', url: 'https://box.tail1.ts.net/mcp', headers: { Authorization: `Bearer ${KEY}` } } }
  });
  assert.equal(JSON.parse(jsonConfig({ ...config, keyInPath: true }, KEY)).mcpServers.quicknote.headers, undefined);
});

test('a masked key shows only its prefix', () => {
  assert.equal(maskedKey(KEY).startsWith('qnk_•'), true);
  assert.equal(maskedKey(KEY).includes('abc'), false);
  assert.equal(maskedKey(''), '');
});
