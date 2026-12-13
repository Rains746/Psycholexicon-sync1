import fs from 'fs';
import path from 'path';
import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import { Pool } from 'pg';

export interface DbRow {
  [key: string]: unknown;
}

export interface DatabaseAdapter {
  dialect: 'sqlite' | 'postgresql';
  all<T = DbRow>(sql: string, params?: unknown[]): Promise<T[]>;
  get<T = DbRow>(sql: string, params?: unknown[]): Promise<T | undefined>;
  run(sql: string, params?: unknown[]): Promise<{ changes: number }>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

function toPgPlaceholders(sql: string): string {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

class PostgresAdapter implements DatabaseAdapter {
  dialect: 'postgresql' = 'postgresql';
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString });
  }

  async all<T = DbRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return res.rows as T[];
  }

  async get<T = DbRow>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return res.rows[0] as T | undefined;
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const res = await this.pool.query(toPgPlaceholders(sql), params);
    return { changes: res.rowCount ?? 0 };
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class SqliteAdapter implements DatabaseAdapter {
  dialect: 'sqlite' = 'sqlite';
  private db: SqlJsDatabase;
  private filePath: string | null;

  constructor(db: SqlJsDatabase, filePath: string | null) {
    this.db = db;
    this.filePath = filePath;
  }

  private persist(): void {
    if (!this.filePath) return;
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const data = this.db.export();
    fs.writeFileSync(this.filePath, Buffer.from(data));
  }

  async all<T = DbRow>(sql: string, params: unknown[] = []): Promise<T[]> {
    const stmt = this.db.prepare(sql);
    stmt.bind(params as (string | number | null | Uint8Array)[]);
    const rows: T[] = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T);
    }
    stmt.free();
    return rows;
  }

  async get<T = DbRow>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const rows = await this.all<T>(sql, params);
    return rows[0];
  }

  async run(sql: string, params: unknown[] = []): Promise<{ changes: number }> {
    const stmt = this.db.prepare(sql);
    stmt.bind(params as (string | number | null | Uint8Array)[]);
    stmt.step();
    stmt.free();
    const changes = this.db.getRowsModified();
    this.persist();
    return { changes };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
    this.persist();
  }

  async close(): Promise<void> {
    this.persist();
    this.db.close();
  }
}

export async function createDatabase(databaseUrl: string): Promise<DatabaseAdapter> {
  let adapter: DatabaseAdapter;
  if (databaseUrl.startsWith('postgres://') || databaseUrl.startsWith('postgresql://')) {
    adapter = new PostgresAdapter(databaseUrl);
  } else {
    const SQL = await initSqlJs();
    const isMemory = databaseUrl === 'sqlite::memory:' || databaseUrl === ':memory:';
    const filePath = isMemory ? null : databaseUrl.replace(/^sqlite:/, '');
    if (filePath && fs.existsSync(filePath)) {
      const buf = fs.readFileSync(filePath);
      adapter = new SqliteAdapter(new SQL.Database(buf), filePath);
    } else {
      adapter = new SqliteAdapter(new SQL.Database(), filePath);
    }
  }

  await runMigrations(adapter);
  return adapter;
}

export async function runMigrations(db: DatabaseAdapter): Promise<void> {
  const migrationsDir = path.resolve(__dirname, '../../migrations');
  if (!fs.existsSync(migrationsDir)) return;
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
    await db.exec(sql);
    const existing = await db.get<{ id: string }>('SELECT id FROM schema_migrations WHERE id = ?', [file]);
    if (!existing) {
      await db.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', [file, new Date().toISOString()]);
    }
  }
}
