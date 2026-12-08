import { createServer } from 'node:http';
import { MAX_SOCKET_MESSAGE_BYTES, RealtimeIoAdapter } from './realtime-io.adapter.js';

/** socket.io keeps the options it was built with in a private field. */
const optionsOf = (server: unknown) =>
  (server as { _opts: { maxHttpBufferSize?: number; cors?: { origin: string[] } } })._opts;

describe('RealtimeIoAdapter', () => {
  const build = () => {
    const http = createServer();
    const adapter = new RealtimeIoAdapter(http as never, ['https://app.example.com']);
    return { server: adapter.createIOServer(0), adapter };
  };

  it('refuses socket messages above about 1 KB (the messages are tiny room requests)', async () => {
    const { server, adapter } = build();
    expect(MAX_SOCKET_MESSAGE_BYTES).toBe(1024);
    expect(optionsOf(server).maxHttpBufferSize).toBe(1024);
    await adapter.dispose();
  });

  it('keeps the CORS origins it was given', async () => {
    const { server, adapter } = build();
    expect(optionsOf(server).cors?.origin).toEqual(['https://app.example.com']);
    await adapter.dispose();
  });
});
