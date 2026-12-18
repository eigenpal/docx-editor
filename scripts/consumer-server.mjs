import { once } from 'node:events';
import { createServer } from 'node:net';

// Let the OS choose a loopback port for each packed Next.js consumer.
export async function availablePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  socket.close();
  await once(socket, 'close');
  return port;
}

// Wait before replacing a build or removing the isolated app.
export async function stopServer(server) {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  const timeout = setTimeout(() => server.kill('SIGKILL'), 10_000);
  try {
    await exited;
  } finally {
    clearTimeout(timeout);
  }
}
