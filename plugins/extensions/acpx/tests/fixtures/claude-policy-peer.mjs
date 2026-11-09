import readline from 'node:readline';

const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', line => {
  const request = JSON.parse(line);
  if (request.id !== undefined)
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { method: request.method, params: request.params } })}\n`,
    );
});
input.on('close', () => process.exit(0));
