import './helpers/env.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { buildMcpServer } from '../src/mcp.js';

const principal = (scopes, role = 'user') => ({
  username: 'uji',
  tokenId: 1,
  scopes,
  role,
  ip: null,
});

async function connect(scopes, role = 'user') {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = buildMcpServer(principal(scopes, role));
  const client = new Client({ name: 'uji', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, server };
}

test('tools/list hanya berisi tool yang sesuai scope', async () => {
  const readOnly = await connect(['read']);
  try {
    const { tools } = await readOnly.client.listTools();
    const names = tools.map((t) => t.name).sort();
    // Akun non-developer tidak mendapat tool SQL bebas (run_read_query, run_write_query).
    assert.deepEqual(names, ['describe_table', 'list_projects', 'sample_rows', 'search_schema']);
  } finally {
    await readOnly.client.close();
    await readOnly.server.close();
  }

  const writable = await connect(['read', 'write']);
  try {
    const { tools } = await writable.client.listTools();
    assert.ok(!tools.some((t) => t.name === 'run_write_query'));
  } finally {
    await writable.client.close();
    await writable.server.close();
  }
});

test('developer mendapat tool SQL bebas sesuai scope', async () => {
  const dev = await connect(['read', 'write'], 'developer');
  try {
    const names = (await dev.client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['describe_table', 'list_projects', 'run_read_query', 'run_write_query', 'sample_rows', 'search_schema']);
  } finally {
    await dev.client.close();
    await dev.server.close();
  }
});
