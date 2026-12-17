import { createPool, migrate } from './src/db.js';
import { createApp } from './src/app.js';

const { DATABASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, PORT = 3000 } = process.env;
if (!DATABASE_URL) {
  console.error('Falta DATABASE_URL. En Railway: agrega Postgres y referencia ${{Postgres.DATABASE_URL}}.');
  process.exit(1);
}
const pool = createPool(DATABASE_URL);
pool.on('error', (e) => console.error('Postgres:', e.message));
try {
  await migrate(pool, { adminEmail: ADMIN_EMAIL, adminPassword: ADMIN_PASSWORD });
} catch (e) {
  console.error('No se pudo iniciar:', e.message || e);
  process.exit(1);
}
const server = createApp({ pool }).listen(PORT, () => console.log(`Agenda escuchando en el puerto ${PORT}`));
process.on('SIGTERM', () => server.close(() => pool.end()));
