import { env } from './config/env';
import { createDatabase } from './db/database';
import { createApp } from './app';
import { hashPassword, newId } from './utils/crypto';

async function main() {
  const db = await createDatabase(env.databaseUrl);

  // Optional bootstrap from environment variables (never hardcoded)
  if (env.bootstrapAdminEmail && env.bootstrapAdminPassword) {
    const existing = await db.get('SELECT id FROM users WHERE email = ?', [env.bootstrapAdminEmail.toLowerCase()]);
    if (!existing) {
      const { hash, salt } = hashPassword(env.bootstrapAdminPassword);
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO users (id, email, name, role, password_hash, password_salt, active, created_at, updated_at)
         VALUES (?, ?, 'Platform Super Admin', 'SUPER_ADMIN', ?, ?, 1, ?, ?)`,
        [newId('usr'), env.bootstrapAdminEmail.toLowerCase(), hash, salt, now, now]
      );
      console.log(`Bootstrapped SUPER_ADMIN from environment: ${env.bootstrapAdminEmail}`);
    }
  }

  const app = createApp(db);
  app.listen(env.port, () => {
    console.log(JSON.stringify({ ts: new Date().toISOString(), event: 'server_started', port: env.port, dialect: db.dialect }));
  });
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
