import { openDb, type DB } from '../../src/db/index.js';
import { migrate } from '../../src/db/migrate.js';

/**
 * Fresh in-memory database with every migration applied and one user, so tests
 * can call the route-level helpers (createTrip, createItem, ...) directly.
 * openDb caches one handle per path: call closeDb() in afterEach.
 */
export function freshDb(): { db: DB; userId: number } {
  const db = openDb(':memory:');
  migrate(db);
  const info = db
    .prepare(
      'INSERT INTO users (email, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)',
    )
    .run('test@example.com', 'Person 1', 'not-a-real-hash', new Date().toISOString());
  return { db, userId: Number(info.lastInsertRowid) };
}
