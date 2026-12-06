import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createStorageManagerServer } from './server.js';

async function main() {
  const { server } = createStorageManagerServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('conversation-manager server error:', err);
  process.exit(1);
});
