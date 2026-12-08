/**
 * Data source for the TypeORM CLI: `pnpm migration:run`, `migration:revert` and `migration:show`.
 * The API doesn't import this file; it connects through TypeOrmModule in app.module.ts, with
 * the same DB_* variables. There is no ts-node here, so the scripts build first and the CLI
 * runs the compiled copy in dist/.
 *
 * The database image (2.0.0) creates the 13 tables of doc/databaseSQL.md and records its
 * baseline migration in typeorm_migrations. Everything added after it lives in
 * src/database/migrations (tables, and columns the users entity needs). The API does NOT work on
 * an image-only database: run `pnpm migration:run` after the database starts and after every pull
 * that adds a migration. Render does it on each deploy with `pnpm migration:run:prod`, which uses
 * the already-built dist/ (doc/DEPLOY.md).
 */
import { existsSync } from 'node:fs';
import { DataSource } from 'typeorm';

// The CLI has no ConfigModule, so it reads bhorsha/.env itself. A variable already set in
// the shell wins, so `DB_HOST=... DB_SSL=true pnpm migration:run` reaches another database.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set: copy .env.example to .env, or set it in the shell`);
  }
  return value;
}

export default new DataSource({
  type: 'postgres',
  host: required('DB_HOST'),
  port: Number(required('DB_PORT')),
  username: required('DB_USER'),
  password: process.env.DB_PASSWORD || '',
  database: required('DB_NAME'),
  ssl: process.env.DB_SSL === 'true',
  synchronize: false,
  extra: { connectionTimeoutMillis: Number(process.env.DB_CONNECTION_TIMEOUT_MS || 10_000) },
  // Forward slashes, so the glob also works on Windows.
  migrations: [`${import.meta.dirname.replaceAll('\\', '/')}/migrations/*.js`],
  migrationsTableName: 'typeorm_migrations',
});
