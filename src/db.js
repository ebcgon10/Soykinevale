import { readFileSync } from 'node:fs';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import { DEFAULT_SETTINGS } from './schedule.js';

pg.types.setTypeParser(1082, (v) => v); // DATE como 'AAAA-MM-DD', sin zonas horarias
const scryptAsync = promisify(scrypt);

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scryptAsync(pw, salt, 64)).toString('hex')}`;
}
export async function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':').map((x) => Buffer.from(x, 'hex'));
  return timingSafeEqual(hash, await scryptAsync(pw, salt, 64));
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE,
  phone text NOT NULL DEFAULT '', pass_hash text NOT NULL,
  role text NOT NULL DEFAULT 'client' CHECK (role IN ('client','admin')),
  active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL);
ALTER TABLE users ADD COLUMN IF NOT EXISTS env_mark text;
CREATE TABLE IF NOT EXISTS settings (id int PRIMARY KEY CHECK (id = 1), data jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS bookings (
  id serial PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE,
  date date NOT NULL, start_min int NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  cancelled_by text CHECK (cancelled_by IN ('client','admin')),
  created_at timestamptz NOT NULL DEFAULT now(), cancelled_at timestamptz);
CREATE INDEX IF NOT EXISTS bookings_date ON bookings (date) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS one_per_day ON bookings (user_id, date) WHERE status = 'active';
CREATE TABLE IF NOT EXISTS exceptions (
  id serial PRIMARY KEY, date date NOT NULL, start_min int,
  kind text NOT NULL CHECK (kind IN ('open','closed','guided')));
CREATE UNIQUE INDEX IF NOT EXISTS one_exception ON exceptions (date, COALESCE(start_min, -1));
CREATE TABLE IF NOT EXISTS exercises (
  id serial PRIMARY KEY, code text UNIQUE, name text NOT NULL, category text NOT NULL,
  muscles text NOT NULL DEFAULT '', equipment text NOT NULL DEFAULT '', role text NOT NULL DEFAULT '',
  sets text NOT NULL DEFAULT '', reps text NOT NULL DEFAULT '', rpe text NOT NULL DEFAULT '',
  rest text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS routines (
  id serial PRIMARY KEY, title text NOT NULL, notes text NOT NULL DEFAULT '', date date,
  for_all boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS routine_clients (
  routine_id int NOT NULL REFERENCES routines ON DELETE CASCADE,
  user_id int NOT NULL REFERENCES users ON DELETE CASCADE, PRIMARY KEY (routine_id, user_id));
CREATE TABLE IF NOT EXISTS routine_items (
  id serial PRIMARY KEY, routine_id int NOT NULL REFERENCES routines ON DELETE CASCADE,
  pos int NOT NULL, exercise_id int NOT NULL REFERENCES exercises,
  sets text NOT NULL DEFAULT '', reps text NOT NULL DEFAULT '', weight text NOT NULL DEFAULT '',
  rest text NOT NULL DEFAULT '', note text NOT NULL DEFAULT '');
`;

export function createPool(url) {
  return new pg.Pool({ connectionString: url, max: 10 });
}

/** Ejecuta fn dentro de una transacción. */
export async function tx(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Aplica ADMIN_EMAIL y ADMIN_PASSWORD solo cuando su valor cambió desde la última vez.
 * Así sirven para corregir o recuperar el acceso, y un reinicio no pisa la
 * contraseña que el administrador haya cambiado en "Mi cuenta".
 */
async function syncAdmin(c, rawEmail, password) {
  const email = (rawEmail ?? '').trim().toLowerCase();
  const { rows } = await c.query(`SELECT id, env_mark FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`);
  const current = rows[0];
  if (current && !password) return; // variable borrada: se mantiene la cuenta
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || (password ?? '').length < 8) {
    const msg = 'ADMIN_EMAIL debe ser un correo real y ADMIN_PASSWORD tener 8 caracteres o más.';
    if (!current) throw new Error(msg);
    console.warn(`${msg} No se cambió la cuenta del administrador.`);
    return;
  }
  const secret = `${email}\n${password}`;
  if (current?.env_mark && await checkPassword(secret, current.env_mark)) return;
  const values = [email, await hashPassword(password), await hashPassword(secret)];
  // Si ese correo ya se había registrado como cliente, esa cuenta pasa a ser la del administrador.
  const same = (await c.query('SELECT id FROM users WHERE email = $1', [email])).rows[0];
  const id = same?.id ?? current?.id;
  if (id) {
    await c.query(`UPDATE users SET email=$1, pass_hash=$2, env_mark=$3, role='admin', active=true WHERE id=$4`, [...values, id]);
    await c.query(`DELETE FROM users WHERE role='admin' AND id<>$1`, [id]);
    await c.query('DELETE FROM sessions WHERE user_id=$1', [id]);
  } else {
    await c.query(`INSERT INTO users (name,email,pass_hash,env_mark,role) VALUES ('Administrador',$1,$2,$3,'admin')`, values);
  }
  console.log('Cuenta del administrador actualizada desde las variables.');
}

/** Crea tablas, ajustes, biblioteca y administrador. Se puede repetir sin duplicar. */
export async function migrate(pool, { adminEmail, adminPassword } = {}) {
  await tx(pool, async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(1)');
    await c.query(SCHEMA);
    await c.query('INSERT INTO settings VALUES (1, $1) ON CONFLICT DO NOTHING', [DEFAULT_SETTINGS]);
    const { rows } = await c.query('SELECT 1 FROM exercises LIMIT 1');
    if (!rows.length) {
      const seed = readFileSync(new URL('../data/ejercicios.json', import.meta.url), 'utf8');
      await c.query(
        `INSERT INTO exercises (code,name,category,muscles,equipment,role,sets,reps,rpe,rest)
         SELECT code,name,category,muscles,equipment,role,sets,reps,rpe,rest
         FROM jsonb_to_recordset($1::jsonb) AS x(code text,name text,category text,muscles text,
           equipment text,role text,sets text,reps text,rpe text,rest text) ORDER BY code`, [seed]);
    }
    await syncAdmin(c, adminEmail, adminPassword);
    await c.query('DELETE FROM sessions WHERE expires_at < now()');
  });
}
