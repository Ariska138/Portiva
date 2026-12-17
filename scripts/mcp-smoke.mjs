// Uji cepat endpoint MCP memakai token yang dibuat di halaman Akun.
// Pemakaian:
//   MCP_TOKEN=mcp_... node scripts/mcp-smoke.mjs
//   MCP_TOKEN=mcp_... MCP_URL=http://127.0.0.1:4010/mcp node scripts/mcp-smoke.mjs
// Script ini hanya membaca (tools/list dan list_projects), tidak mengubah data.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const token = process.env.MCP_TOKEN?.trim();
if (!token) {
  console.error('MCP_TOKEN wajib diisi. Buat token di halaman Akun → MCP untuk agent AI.');
  process.exit(1);
}

const url = process.env.MCP_URL ?? 'https://cloud.finlup.id/mcp';
const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
});
const client = new Client({ name: 'finlupdb-smoke', version: '1.0.0' });

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log('Terhubung:', url);
  console.log('Tool:', tools.map((t) => t.name).sort().join(', '));

  const result = await client.callTool({ name: 'list_projects', arguments: {} });
  if (result.isError) {
    console.error('list_projects gagal:', result.content[0]?.text);
    process.exitCode = 1;
  } else {
    console.log('Project:', result.content[0]?.text);
  }
} catch (err) {
  console.error('Gagal terhubung ke MCP:', err.message);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => {});
}
