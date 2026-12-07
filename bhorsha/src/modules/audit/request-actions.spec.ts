import { RequestMethod } from '@nestjs/common';
import { actionOf, REQUEST_ACTIONS } from './request-actions.js';

// AppModule validates the environment when it is imported; unit tests may run without a .env.
process.env.DB_HOST ??= 'localhost';
process.env.DB_USER ??= 'bhorsha';
process.env.DB_NAME ??= 'bhorsha';
const { AppModule } = await import('../../app.module.js');

type Class = abstract new (...args: never[]) => unknown;

/** "METHOD /path" for every route of every controller AppModule registers (Nest's own metadata). */
function registeredRoutes(): string[] {
  const modules = [AppModule, ...((Reflect.getMetadata('imports', AppModule) ?? []) as unknown[])].filter(
    (item): item is Class => typeof item === 'function',
  );
  const routes: string[] = [];
  for (const module of modules) {
    for (const controller of (Reflect.getMetadata('controllers', module) ?? []) as Class[]) {
      const prefix = String(Reflect.getMetadata('path', controller) ?? '');
      const prototype = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[name];
        if (typeof handler !== 'function') {
          continue;
        }
        const method = Reflect.getMetadata('method', handler) as number | undefined;
        if (method === undefined) {
          continue;
        }
        const path = [prefix, String(Reflect.getMetadata('path', handler) ?? '')]
          .flatMap((part) => part.split('/'))
          .filter(Boolean)
          .join('/');
        routes.push(`${RequestMethod[method]} /${path}`);
      }
    }
  }
  return routes;
}

describe('REQUEST_ACTIONS', () => {
  it('has plain words for every registered route, and nothing for routes that are gone', () => {
    const routes = registeredRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(64);
    expect(routes.filter((route) => !(route in REQUEST_ACTIONS))).toEqual([]);
    expect(Object.keys(REQUEST_ACTIONS).filter((route) => !routes.includes(route))).toEqual([]);
  });
});

describe('actionOf', () => {
  it('reads the route without the /api/v1 prefix', () => {
    expect(actionOf('POST', '/api/v1/rides')).toBe('Booked a ride');
    expect(actionOf('POST', '/api/v1/rides/:id/accept')).toBe('Accepted the ride');
    expect(actionOf('GET', '/api/v1')).toBe('Health check');
  });

  it('treats HEAD like GET', () => {
    expect(actionOf('HEAD', '/api/v1/rides/:id')).toBe('Looked at the ride');
  });

  it('says so when no route matched, and falls back to the method and route', () => {
    expect(actionOf('GET', null)).toBe('Called an address that does not exist');
    expect(actionOf('POST', '/api/v1/teleport')).toBe('POST /teleport');
  });
});
