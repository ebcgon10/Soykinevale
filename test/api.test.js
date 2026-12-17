// Necesita TEST_DATABASE_URL apuntando a una base vacía: se borra en cada ejecución.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createPool, migrate } from '../src/db.js';
import { createApp } from '../src/app.js';

const url = process.env.TEST_DATABASE_URL;
const opt = { skip: !url && 'sin TEST_DATABASE_URL' };
let pool, server, base, clock = new Date('2026-12-20T15:00:00Z'); // domingo 12:00 en Chile
const ADM = { adminEmail: 'admin@x.cl', adminPassword: 'clave-admin' };

const client = () => {
  let cookie = '';
  return async (method, path, body) => {
    const r = await fetch(base + path, {
      method, headers: { cookie, ...(method !== 'GET' && { 'content-type': 'application/json' }) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, ...(await r.json()) };
  };
};
const signup = async (n) => {
  const c = client();
  const r = await c('POST', '/signup', { name: n, email: `${n}@x.cl`, phone: '912345678', password: 'secreta123' });
  assert.equal(r.status, 201);
  c.id = (await c('GET', '/me')).user.id;
  return c;
};
let ana, beto, adm;
before(async () => {
  if (!url) return;
  pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(pool, ADM);
  await migrate(pool, ADM); // repetible
  server = createApp({ pool, now: () => clock }).listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  ana = await signup('ana'); beto = await signup('beto'); adm = client();
  assert.equal((await adm('POST', '/login', { email: 'ADMIN@x.cl', password: 'clave-admin' })).status, 200);
});

test('valores iniciales: máximo 3 personas a la vez, contando sesiones que se cruzan', opt, async () => {
  const d = '2026-12-24';
  const extra = await signup('caro');
  const four = await signup('dani');
  for (const c of [ana, beto, extra]) assert.equal((await c('POST', '/bookings', { date: d, start: 480 })).status, 201);
  assert.equal((await four('POST', '/bookings', { date: d, start: 480 })).status, 409);
  assert.equal((await four('POST', '/bookings', { date: d, start: 510 })).status, 409); // 08:30 se cruza con las 3
  const free = (await four('GET', '/availability')).days.find((x) => x.date === d).slots.map((s) => s.free);
  assert.deepEqual(free, [0, 0, 3, 3, 3, 3, 3, 3]);
  assert.equal((await four('POST', '/bookings', { date: d, start: 540 })).status, 201);
  // El resto de las pruebas usa 1 cupo para provocar choques con menos cuentas.
  const s = await adm('GET', '/admin/settings');
  assert.equal(s.name, 'SOYKINEVALE');
  assert.equal((await adm('PUT', '/admin/settings', { ...s, capacity: 1 })).status, 200);
});
after(async () => { server?.close(); await pool?.end(); });

test('biblioteca cargada una sola vez y agenda protegida', opt, async () => {
  assert.equal((await adm('GET', '/admin/exercises')).exercises.length, 300);
  assert.equal((await client()('GET', '/availability')).status, 401);
  assert.equal((await ana('GET', '/admin/agenda')).status, 403);
  assert.equal((await client()('POST', '/login', { email: 'ana@x.cl', password: 'mala' })).status, 401);
});
test('reservar: ocupa el cupo, uno por día y sin nombres ajenos', opt, async () => {
  assert.equal((await ana('POST', '/bookings', { date: '2026-12-21', start: 480 })).status, 201);
  assert.equal((await beto('POST', '/bookings', { date: '2026-12-21', start: 480 })).status, 409);
  assert.equal((await ana('POST', '/bookings', { date: '2026-12-21', start: 540 })).status, 409);
  assert.equal((await ana('POST', '/bookings', { date: '2026-12-21', start: 720 })).status, 400);
  assert.equal((await ana('POST', '/bookings', { date: '2026-12-26', start: 480 })).status, 400);
  assert.equal((await ana('POST', '/bookings', { date: '2027-03-01', start: 480 })).status, 400);
  const av = await beto('GET', '/availability');
  assert.equal(av.days[0].slots[0].free, 0);
  assert.ok(!JSON.stringify(av).includes('ana'));
});
test('dos personas a la vez: solo una obtiene el cupo', opt, async () => {
  const r = await Promise.all([ana, beto].map((c) => c('POST', '/bookings', { date: '2026-12-23', start: 480 })));
  assert.deepEqual(r.map((x) => x.status).sort(), [201, 409]);
});
test('anular: hasta 1 hora antes, y nunca la de otra persona', opt, async () => {
  const id = (await ana('GET', '/bookings')).upcoming.find((b) => b.date === '2026-12-21').id;
  assert.equal((await beto('DELETE', `/bookings/${id}`)).status, 404);
  clock = new Date('2026-12-21T10:00:01Z'); // 07:00:01
  assert.equal((await ana('DELETE', `/bookings/${id}`)).status, 409);
  clock = new Date('2026-12-21T10:00:00Z'); // 07:00 en punto
  assert.equal((await ana('DELETE', `/bookings/${id}`)).status, 200);
  assert.equal((await beto('POST', '/bookings', { date: '2026-12-21', start: 480 })).status, 201);
  clock = new Date('2026-12-21T11:00:00Z'); // 08:00, ya comenzó
  assert.equal((await ana('POST', '/bookings', { date: '2026-12-21', start: 480 })).status, 400);
});
test('cerrar con reservas pide confirmación y avisa al cliente', opt, async () => {
  await beto('POST', '/bookings', { date: '2026-12-22', start: 660 });
  const q = { date: '2026-12-22', kind: 'closed' };
  const r = await adm('PUT', '/admin/exception', q);
  assert.equal(r.status, 409);
  assert.deepEqual(r.affected, ['beto']);
  assert.equal((await adm('PUT', '/admin/exception', { ...q, force: true })).cancelled, 1);
  assert.equal((await ana('POST', '/bookings', { date: '2026-12-22', start: 480 })).status, 409);
  assert.equal((await beto('GET', '/bookings')).upcoming.find((b) => b.date === '2026-12-22').cancelled_by, 'admin');
  await adm('PUT', '/admin/exception', { date: '2026-12-22', start: 540, kind: 'open' });
  assert.equal((await ana('POST', '/bookings', { date: '2026-12-22', start: 540 })).status, 201);
});
test('clase guiada: solo la ve quien la tiene asignada', opt, async () => {
  await adm('PUT', '/admin/exception', { date: '2026-12-22', start: 540, kind: 'guided' });
  const r = await adm('POST', '/admin/routines', {
    title: 'Pierna', date: '2026-12-22', clients: [ana.id],
    items: [{ exercise_id: 5, sets: '3', reps: '10', weight: '20' }, { exercise_id: 1, sets: '2', reps: '12' }],
  });
  assert.equal(r.status, 201);
  const mine = (await ana('GET', '/routines')).routines;
  assert.equal(mine[0].items[0].weight, '20');
  assert.equal(mine[0].items[0].name, 'Sentadilla trasera');
  assert.equal((await beto('GET', '/routines')).routines.length, 0);
  assert.equal((await ana('GET', '/bookings')).upcoming.find((b) => b.date === '2026-12-22' ).routine_id, r.id);
  assert.equal((await adm('POST', '/admin/routines', { title: 'x', clients: [ana.id], items: [] })).status, 400);
  assert.equal((await ana('POST', '/admin/routines', {})).status, 403);
});
test('clientes: clave temporal y pausa', opt, async () => {
  const { password } = await adm('POST', `/admin/clients/${beto.id}/reset`);
  assert.equal((await beto('GET', '/bookings')).status, 401);
  assert.equal((await beto('POST', '/login', { email: 'beto@x.cl', password })).status, 200);
  await adm('PATCH', `/admin/clients/${beto.id}`, { active: false });
  assert.equal((await beto('POST', '/login', { email: 'beto@x.cl', password })).status, 403);
});
test('ajustes: más cupos, media hora y código de registro', opt, async () => {
  const s = await adm('GET', '/admin/settings');
  delete s.status;
  assert.equal((await adm('PUT', '/admin/settings', { ...s, hours: { 1: { open: 480, close: 500 } } })).status, 400);
  assert.equal((await adm('PUT', '/admin/settings', { ...s, capacity: 2, signupCode: 'SOL' })).status, 200);
  assert.equal((await client()('POST', '/signup', { name: 'c', email: 'c@x.cl', phone: '912345678', password: 'secreta123' })).status, 400);
  assert.equal((await ana('GET', '/availability')).capacity, 2);
});
test('variables del administrador: corrigen el acceso sin pisar cambios posteriores', opt, async () => {
  const login = (email, password) => client()('POST', '/login', { email, password }).then((r) => r.status);
  const good = { adminEmail: 'Vale@x.cl', adminPassword: 'clave-nueva-1' };
  // Estado real: administrador creado con textos de ejemplo por la versión anterior.
  await pool.query(`UPDATE users SET email='el correo con que entrará', env_mark=NULL WHERE role='admin'`);
  await migrate(pool, { adminEmail: 'el correo con que entrará', adminPassword: 'una contraseña de 8' });
  await migrate(pool, good);
  assert.equal(await login('vale@x.cl', 'clave-nueva-1'), 200);
  assert.equal((await adm('GET', '/admin/agenda')).status, 401); // sesión anterior cerrada
  // Cambia su contraseña en la app y el servidor se reinicia: se respeta.
  const v = client();
  await v('POST', '/login', { email: 'vale@x.cl', password: 'clave-nueva-1' });
  assert.equal((await v('POST', '/password', { current: 'clave-nueva-1', next: 'mi-clave-propia' })).status, 200);
  await migrate(pool, good);
  await migrate(pool, {});
  assert.equal(await login('vale@x.cl', 'mi-clave-propia'), 200);
  // El correo ya existía como cliente: pasa a administrador, queda uno solo.
  await migrate(pool, { adminEmail: 'dani@x.cl', adminPassword: 'clave-nueva-2' });
  assert.equal(await login('dani@x.cl', 'clave-nueva-2'), 200);
  assert.deepEqual((await pool.query(`SELECT email FROM users WHERE role='admin'`)).rows, [{ email: 'dani@x.cl' }]);
});
