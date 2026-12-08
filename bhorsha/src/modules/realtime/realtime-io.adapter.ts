import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';

/** The only messages are ride:join / ride:leave: a few dozen bytes. Anything bigger is refused. */
export const MAX_SOCKET_MESSAGE_BYTES = 1024;

/**
 * Socket.IO setup for main.ts: CORS for the browser apps, and with REDIS_URL the Redis adapter, so a
 * room event reaches sockets connected to any API instance. Without Redis it is plain Socket.IO.
 * (Tests that build AppModule use Nest's default adapter, so they open no Redis connection.)
 */
export class RealtimeIoAdapter extends IoAdapter {
  private clients: Redis[] = [];

  constructor(
    app: ConstructorParameters<typeof IoAdapter>[0],
    private readonly origins: string[],
    private readonly redisUrl?: string,
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: Partial<ServerOptions>): Server {
    const server: Server = super.createIOServer(port, {
      ...options,
      cors: { origin: this.origins, credentials: true },
      maxHttpBufferSize: MAX_SOCKET_MESSAGE_BYTES,
    } as ServerOptions);
    if (this.redisUrl) {
      const pub = new Redis(this.redisUrl);
      const sub = pub.duplicate();
      for (const client of [pub, sub]) {
        client.on('error', () => undefined); // ioredis keeps retrying; the API stays up
      }
      this.clients = [pub, sub];
      server.adapter(createAdapter(pub, sub));
    }
    return server;
  }

  override async dispose(): Promise<void> {
    await super.dispose();
    await Promise.allSettled(this.clients.map((client) => client.quit()));
  }
}
