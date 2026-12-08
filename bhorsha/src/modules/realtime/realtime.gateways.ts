import { Inject } from '@nestjs/common';
import { type OnGatewayInit, WebSocketGateway } from '@nestjs/websockets';
import type { Namespace } from 'socket.io';
import { SocketHubService } from './socket-hub.service.js';

/*
 * Socket.IO namespaces (README §10). Global HTTP guards do not run here: the handshake is
 * checked in SocketHubService with the same rules, and the gateways take no @SubscribeMessage.
 * Cross-origin access is set once for all namespaces in RealtimeIoAdapter (main.ts).
 */

/** /driver: drivers only. Joins driver:{id} on connect; may ask for ride:{id}. */
@WebSocketGateway({ namespace: '/driver' })
export class DriverGateway implements OnGatewayInit<Namespace> {
  constructor(@Inject(SocketHubService) private readonly hub: SocketHubService) {}
  afterInit(namespace: Namespace): void {
    this.hub.attach('driver', namespace);
  }
}

/** /rider: riders only. May ask for ride:{id} of their own rides. */
@WebSocketGateway({ namespace: '/rider' })
export class RiderGateway implements OnGatewayInit<Namespace> {
  constructor(@Inject(SocketHubService) private readonly hub: SocketHubService) {}
  afterInit(namespace: Namespace): void {
    this.hub.attach('rider', namespace);
  }
}

/** /ops: Support and Admin only. Joins ops:{city} on connect. */
@WebSocketGateway({ namespace: '/ops' })
export class OpsGateway implements OnGatewayInit<Namespace> {
  constructor(@Inject(SocketHubService) private readonly hub: SocketHubService) {}
  afterInit(namespace: Namespace): void {
    this.hub.attach('ops', namespace);
  }
}
