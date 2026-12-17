import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { checkPassword, hashPassword, tx } from './db.js';
import {
  DURATION, addDays, isDate, localNow, minutesUntil, occupancy, slotKind, startsFor, weekday,
} from './schedule.js';

class Fail extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const need = (cond, msg, status = 400) => { if (!cond) throw new Fail(status, msg); };
const text = (v, max, label, required = false) => {
  const s = String(v ?? '').trim();
  need(!required || s, `Falta completar: ${label}.`);
  need(s.length <= max, `${label}: máximo ${max} caracteres.`);
  return s;
};
const int = (v, min, max, label) => {
  const n = Number(v);
  need(v !== '' && v !== null && Number.isInteger(n) && n >= min && n <= max, `${label}: usa un número entre ${min} y ${max}.`);
  return n;
};
const idOf = (v) => int(v, 1, 2147483647, 'Identificador');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const SESSION_DAYS = 60;

export function createApp({ pool, now = () => new Date(), tz = process.env.APP_TZ || 'America/Santiago' }) {
  const app = express();
  const prod = process.env.NODE_ENV === 'production';
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Railway pone un proxy delante
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    if (prod) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.get('/health', async (_q, res) => { await pool.query('SELECT 1'); res.json({ ok: true }); });
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  const api = express.Router();
  app.use('/api', api);
  api.use(express.json({ limit: '200kb' }));
  api.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Toda escritura debe ser JSON: un formulario de otro sitio no puede enviarlo.
    if (req.method !== 'GET') {
      need(req.is('application/json'), 'Solicitud no válida.', 415);
      req.body ??= {};
    }
    const token = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
    if (token) {
      req.tokenHash = sha(token);
      const { rows } = await pool.query(
        `SELECT u.id,u.name,u.email,u.phone,u.role FROM sessions s JOIN users u ON u.id=s.user_id
         WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active`, [req.tokenHash]);
      req.user = rows[0];
    }
    next();
  });

  const getSettings = async (db = pool) => (await db.query('SELECT data FROM settings WHERE id=1')).rows[0].data;
  const local = () => localNow(now(), tz);
  const auth = (req, _res, next) => { need(req.user, 'Inicia sesión para continuar.', 401); next(); };
  const admin = (req, _res, next) => {
    need(req.user, 'Inicia sesión para continuar.', 401);
    need(req.user.role === 'admin', 'Solo el administrador puede hacer esto.', 403);
    next();
  };

  // ---------- Cuentas ----------
  const attempts = new Map();
  const throttle = (key, max) => {
    const t = Date.now();
    if (attempts.size > 5000) for (const [k, a] of attempts) if (a.until < t) attempts.delete(k);
    const a = attempts.get(key);
    if (!a || a.until < t) attempts.set(key, { n: 1, until: t + 15 * 6e4 });
    else need(++a.n <= max, 'Demasiados intentos. Espera 15 minutos y vuelve a probar.', 429);
  };
  const cookie = { httpOnly: true, sameSite: 'lax', secure: prod, path: '/' };
  const openSession = async (res, userId) => {
    const token = randomBytes(32).toString('hex');
    await pool.query(`INSERT INTO sessions VALUES ($1,$2,now()+make_interval(days=>$3))`, [sha(token), userId, SESSION_DAYS]);
    res.cookie('sid', token, { ...cookie, maxAge: SESSION_DAYS * 864e5 });
  };
  const password = (v) => {
    need(typeof v === 'string' && v.length >= 8 && v.length <= 200, 'La contraseña debe tener al menos 8 caracteres.');
    return v;
  };

  api.get('/me', async (req, res) => {
    const s = await getSettings();
    res.json({ user: req.user ?? null, name: s.name, needsCode: !!s.signupCode });
  });
  api.post('/signup', async (req, res) => {
    throttle('s' + req.ip, 20);
    const s = await getSettings();
    const name = text(req.body.name, 80, 'Nombre', true);
    const email = text(req.body.email, 120, 'Correo', true).toLowerCase();
    need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Revisa el correo: no parece válido.');
    const phone = text(req.body.phone, 25, 'Teléfono', true);
    need(phone.replace(/\D/g, '').length >= 8, 'Revisa el teléfono: faltan dígitos.');
    const pw = password(req.body.password);
    if (s.signupCode) need(String(req.body.code ?? '').trim() === s.signupCode, 'El código de registro no coincide. Pídeselo a tu kine.');
    const { rows } = await pool.query(
      `INSERT INTO users (name,email,phone,pass_hash) VALUES ($1,$2,$3,$4)
       ON CONFLICT (email) DO NOTHING RETURNING id`, [name, email, phone, await hashPassword(pw)]);
    need(rows[0], 'Ese correo ya tiene una cuenta. Inicia sesión.', 409);
    await openSession(res, rows[0].id);
    res.status(201).json({ ok: true });
  });
  const dummyHash = hashPassword(randomBytes(16).toString('hex'));
  api.post('/login', async (req, res) => {
    const email = String(req.body.email ?? '').trim().toLowerCase();
    throttle('i' + req.ip, 40);
    throttle('l' + req.ip + email, 10);
    const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    const ok = await checkPassword(String(req.body.password ?? ''), rows[0]?.pass_hash ?? await dummyHash);
    need(ok && rows[0], 'Correo o contraseña incorrectos.', 401);
    need(rows[0].active, 'Tu cuenta está pausada. Contacta a tu kine.', 403);
    attempts.delete('l' + req.ip + email);
    await openSession(res, rows[0].id);
    res.json({ ok: true });
  });
  api.post('/logout', async (req, res) => {
    if (req.tokenHash) await pool.query('DELETE FROM sessions WHERE token_hash=$1', [req.tokenHash]);
    res.clearCookie('sid', cookie).json({ ok: true });
  });
  api.post('/password', auth, async (req, res) => {
    throttle('p' + req.user.id, 10);
    const pw = password(req.body.next);
    const { rows } = await pool.query('SELECT pass_hash FROM users WHERE id=$1', [req.user.id]);
    need(await checkPassword(String(req.body.current ?? ''), rows[0].pass_hash), 'La contraseña actual no coincide.');
    await pool.query('UPDATE users SET pass_hash=$1 WHERE id=$2', [await hashPassword(pw), req.user.id]);
    await pool.query('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2', [req.user.id, req.tokenHash]);
    res.json({ ok: true });
  });

  // ---------- Agenda ----------
  const loadRange = async (db, from, to) => ({
    bookings: (await db.query(
      `SELECT b.id,b.date,b.start_min,b.user_id,u.name,u.phone FROM bookings b JOIN users u ON u.id=b.user_id
       WHERE b.status='active' AND b.date BETWEEN $1 AND $2 ORDER BY b.start_min,b.id`, [from, to])).rows,
    exceptions: (await db.query('SELECT date,start_min,kind FROM exceptions WHERE date BETWEEN $1 AND $2', [from, to])).rows,
  });
  const lockDay = (c, date) => c.query('SELECT pg_advisory_xact_lock(2, $1)', [Date.parse(date) / 864e5]);

  api.get('/availability', auth, async (req, res) => {
    const s = await getSettings();
    const L = local();
    const last = addDays(L.date, s.horizonDays);
    const { bookings, exceptions } = await loadRange(pool, L.date, last);
    const days = [];
    for (let d = L.date; d <= last; d = addDays(d, 1)) {
      const booked = bookings.filter((b) => b.date === d);
      const slots = startsFor(d, s).filter((st) => minutesUntil(L, d, st) > 0).map((start) => {
        const kind = slotKind(exceptions, d, start);
        const mine = booked.find((b) => b.user_id === req.user.id && b.start_min === start);
        const free = kind === 'closed' ? 0 : Math.max(0, s.capacity - occupancy(start, booked.map((b) => b.start_min)));
        return { start, kind, free, mine: mine?.id ?? null, late: minutesUntil(L, d, start) < s.cancelMinutes };
      });
      if (slots.length) days.push({ date: d, slots, hasMine: booked.some((b) => b.user_id === req.user.id) });
    }
    res.json({ today: L.date, days, capacity: s.capacity, cancelMinutes: s.cancelMinutes });
  });

  api.post('/bookings', auth, async (req, res) => {
    const { date } = req.body;
    need(isDate(date), 'Fecha no válida.');
    const start = int(req.body.start, 0, 1439, 'Hora');
    const isAdmin = req.user.role === 'admin';
    const userId = isAdmin ? idOf(req.body.user_id) : req.user.id;
    const id = await tx(pool, async (c) => {
      await lockDay(c, date); // dos personas no pueden tomar el último cupo a la vez
      const s = await getSettings(c);
      const L = local();
      need(startsFor(date, s).includes(start), 'Ese horario no existe en la agenda.');
      need(minutesUntil(L, date, start) > 0, 'Ese horario ya comenzó. Elige otro.');
      need(isAdmin || date <= addDays(L.date, s.horizonDays), `Puedes reservar hasta ${s.horizonDays} días adelante.`);
      const { rows } = await c.query(`SELECT 1 FROM users WHERE id=$1 AND role='client' AND active`, [userId]);
      need(rows[0], 'Ese cliente no está activo.');
      const { bookings, exceptions } = await loadRange(c, date, date);
      need(slotKind(exceptions, date, start) !== 'closed', 'Ese horario está cerrado. Elige otro.', 409);
      need(!bookings.some((b) => b.user_id === userId), 'Ya hay una sesión reservada ese día. Anúlala primero para cambiar la hora.', 409);
      need(occupancy(start, bookings.map((b) => b.start_min)) < s.capacity, 'Ese horario se acaba de ocupar. Elige otro.', 409);
      return (await c.query('INSERT INTO bookings (user_id,date,start_min) VALUES ($1,$2,$3) RETURNING id', [userId, date, start])).rows[0].id;
    });
    res.status(201).json({ id });
  });

  api.get('/bookings', auth, async (req, res) => {
    const s = await getSettings();
    const L = local();
    const { rows } = await pool.query(
      `SELECT id,date,start_min,status,cancelled_by FROM bookings WHERE user_id=$1 ORDER BY date DESC,start_min DESC,id DESC LIMIT 60`, [req.user.id]);
    const ex = (await pool.query('SELECT date,start_min,kind FROM exceptions WHERE date>=$1', [L.date])).rows;
    const routines = await routinesFor(req.user.id);
    const all = rows.map((b) => {
      const left = minutesUntil(L, b.date, b.start_min);
      const guided = slotKind(ex, b.date, b.start_min) === 'guided';
      return {
        ...b, left, guided, canCancel: left >= s.cancelMinutes,
        routine_id: guided ? (routines.find((r) => r.date === b.date) ?? routines.find((r) => !r.date))?.id ?? null : null,
      };
    });
    const upcoming = all.filter((b) => b.left > -DURATION && (b.status === 'active' || b.cancelled_by === 'admin')).reverse();
    res.json({
      upcoming,
      past: all.filter((b) => !upcoming.includes(b)).slice(0, 20),
      cancelMinutes: s.cancelMinutes,
    });
  });

  api.delete('/bookings/:id', auth, async (req, res) => {
    const id = idOf(req.params.id);
    const isAdmin = req.user.role === 'admin';
    const { rows } = await pool.query(`SELECT * FROM bookings WHERE id=$1 AND status='active'`, [id]);
    need(rows[0] && (isAdmin || rows[0].user_id === req.user.id), 'Esa reserva no existe o ya fue anulada.', 404);
    if (!isAdmin) {
      const s = await getSettings();
      need(minutesUntil(local(), rows[0].date, rows[0].start_min) >= s.cancelMinutes,
        `El plazo para anular terminó: se puede hasta ${s.cancelMinutes} minutos antes.`, 409);
    }
    await pool.query(`UPDATE bookings SET status='cancelled',cancelled_by=$2,cancelled_at=now() WHERE id=$1 AND status='active'`, [id, isAdmin ? 'admin' : 'client']);
    res.json({ ok: true });
  });

  // ---------- Clases guiadas ----------
  const ROUTINES = `
    SELECT r.id,r.title,r.notes,r.date,r.for_all,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('exercise_id',i.exercise_id,'name',e.name,'category',e.category,
        'equipment',e.equipment,'muscles',e.muscles,'sets',i.sets,'reps',i.reps,'weight',i.weight,'rest',i.rest,'note',i.note) ORDER BY i.pos)
        FROM routine_items i JOIN exercises e ON e.id=i.exercise_id WHERE i.routine_id=r.id),'[]') AS items`;
  const routinesFor = async (userId) => (await pool.query(
    `${ROUTINES} FROM routines r WHERE r.for_all OR EXISTS
       (SELECT 1 FROM routine_clients rc WHERE rc.routine_id=r.id AND rc.user_id=$1)
     ORDER BY r.for_all, r.date DESC NULLS LAST, r.id DESC LIMIT 60`, [userId])).rows;

  api.get('/routines', auth, async (req, res) => {
    const list = await routinesFor(req.user.id);
    res.json({ today: local().date, routines: list.map(({ for_all, ...r }) => r) });
  });

  // ---------- Administración ----------
  const adm = express.Router();
  api.use('/admin', admin, adm);

  adm.get('/agenda', async (req, res) => {
    const s = await getSettings();
    const L = local();
    const base = isDate(req.query.from) ? req.query.from : L.date;
    const from = addDays(base, -((weekday(base) + 6) % 7)); // lunes de esa semana
    const { bookings, exceptions } = await loadRange(pool, from, addDays(from, 6));
    const routines = (await pool.query(
      `SELECT r.id,r.date,r.for_all,ARRAY(SELECT user_id FROM routine_clients rc WHERE rc.routine_id=r.id) AS clients
       FROM routines r WHERE r.date IS NULL OR r.date BETWEEN $1 AND $2 ORDER BY r.for_all, r.date NULLS LAST, r.id DESC`, [from, addDays(from, 6)])).rows;
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(from, i);
      const booked = bookings.filter((b) => b.date === d);
      // Incluye reservas hechas antes de un cambio de horario, para que no se pierdan de vista.
      const starts = [...new Set([...startsFor(d, s), ...booked.map((b) => b.start_min)])].sort((a, b) => a - b);
      if (!starts.length) continue;
      days.push({
        date: d,
        kind: exceptions.find((e) => e.date === d && e.start_min === null)?.kind ?? 'open',
        slots: starts.map((start) => ({
          start,
          kind: slotKind(exceptions, d, start),
          past: minutesUntil(L, d, start) <= 0,
          free: Math.max(0, s.capacity - occupancy(start, booked.map((b) => b.start_min))),
          bookings: booked.filter((b) => b.start_min === start).map((b) => ({
            id: b.id, user_id: b.user_id, name: b.name, phone: b.phone,
            routine_id: routines.find((r) => (!r.date || r.date === d) && (r.for_all || r.clients.includes(b.user_id)))?.id ?? null,
          })),
        })),
      });
    }
    res.json({ today: L.date, from, days });
  });

  adm.put('/exception', async (req, res) => {
    const { date, kind, force } = req.body;
    need(isDate(date), 'Fecha no válida.');
    need(['open', 'closed', 'guided'].includes(kind), 'Estado no válido.');
    const start = req.body.start == null ? null : int(req.body.start, 0, 1439, 'Hora');
    const cancelled = await tx(pool, async (c) => {
      await lockDay(c, date);
      let hit = [];
      if (kind === 'closed') {
        const L = local();
        const { bookings } = await loadRange(c, date, date);
        hit = bookings.filter((b) => (start === null || b.start_min === start) && minutesUntil(L, date, b.start_min) > 0);
        if (hit.length && force !== true)
          throw new Fail(409, 'Hay reservas en ese horario.', { affected: hit.map((b) => b.name) });
        await c.query(`UPDATE bookings SET status='cancelled',cancelled_by='admin',cancelled_at=now() WHERE id=ANY($1)`, [hit.map((b) => b.id)]);
      }
      if (start === null) await c.query('DELETE FROM exceptions WHERE date=$1', [date]);
      else await c.query('DELETE FROM exceptions WHERE date=$1 AND start_min=$2', [date, start]);
      const day = (await c.query('SELECT kind FROM exceptions WHERE date=$1 AND start_min IS NULL', [date])).rows[0]?.kind ?? 'open';
      if (kind !== (start === null ? 'open' : day))
        await c.query('INSERT INTO exceptions (date,start_min,kind) VALUES ($1,$2,$3)', [date, start, kind]);
      return hit.length;
    });
    res.json({ cancelled });
  });

  adm.get('/clients', async (_q, res) => {
    const { rows } = await pool.query(
      `SELECT u.id,u.name,u.email,u.phone,u.active,
        (SELECT count(*)::int FROM bookings b WHERE b.user_id=u.id AND b.status='active' AND b.date<$1) AS done,
        (SELECT to_char(min(b.date),'YYYY-MM-DD') FROM bookings b WHERE b.user_id=u.id AND b.status='active' AND b.date>=$1) AS next
       FROM users u WHERE role='client' ORDER BY lower(u.name)`, [local().date]);
    res.json({ clients: rows });
  });
  adm.patch('/clients/:id', async (req, res) => {
    const id = idOf(req.params.id);
    need(typeof req.body.active === 'boolean', 'Estado no válido.');
    await tx(pool, async (c) => {
      const r = await c.query(`UPDATE users SET active=$2 WHERE id=$1 AND role='client'`, [id, req.body.active]);
      need(r.rowCount, 'Ese cliente no existe.', 404);
      if (!req.body.active) {
        await c.query('DELETE FROM sessions WHERE user_id=$1', [id]);
        const L = local();
        await c.query(`UPDATE bookings SET status='cancelled',cancelled_by='admin',cancelled_at=now()
          WHERE user_id=$1 AND status='active' AND (date>$2 OR (date=$2 AND start_min>$3))`, [id, L.date, Math.floor(L.min)]);
      }
    });
    res.json({ ok: true });
  });
  adm.post('/clients/:id/reset', async (req, res) => {
    const id = idOf(req.params.id);
    const temp = randomBytes(5).toString('hex');
    const r = await pool.query(`UPDATE users SET pass_hash=$2 WHERE id=$1 AND role='client'`, [id, await hashPassword(temp)]);
    need(r.rowCount, 'Ese cliente no existe.', 404);
    await pool.query('DELETE FROM sessions WHERE user_id=$1', [id]);
    res.json({ password: temp });
  });

  const exerciseBody = (b) => [
    text(b.name, 120, 'Ejercicio', true), text(b.category, 80, 'Categoría', true), text(b.muscles, 120, 'Musculatura'),
    text(b.equipment, 80, 'Equipamiento'), text(b.sets, 40, 'Series'), text(b.reps, 60, 'Repeticiones'), text(b.rest, 40, 'Pausa'),
  ];
  adm.get('/exercises', async (_q, res) =>
    res.json({ exercises: (await pool.query('SELECT * FROM exercises ORDER BY id')).rows }));
  adm.post('/exercises', async (req, res) => {
    const { rows } = await pool.query(
      `INSERT INTO exercises (name,category,muscles,equipment,sets,reps,rest) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, exerciseBody(req.body));
    res.status(201).json(rows[0]);
  });
  adm.put('/exercises/:id', async (req, res) => {
    const r = await pool.query(
      `UPDATE exercises SET name=$1,category=$2,muscles=$3,equipment=$4,sets=$5,reps=$6,rest=$7,active=$8 WHERE id=$9`,
      [...exerciseBody(req.body), req.body.active !== false, idOf(req.params.id)]);
    need(r.rowCount, 'Ese ejercicio no existe.', 404);
    res.json({ ok: true });
  });

  adm.get('/routines', async (_q, res) => {
    const { rows } = await pool.query(
      `${ROUTINES}, ARRAY(SELECT user_id FROM routine_clients rc WHERE rc.routine_id=r.id) AS clients
       FROM routines r ORDER BY r.date DESC NULLS FIRST, r.id DESC LIMIT 200`);
    res.json({ today: local().date, routines: rows });
  });
  const saveRoutine = (id, b) => {
    const title = text(b.title, 100, 'Nombre de la clase', true);
    const notes = text(b.notes, 1000, 'Indicaciones');
    const date = b.date || null;
    need(date === null || isDate(date), 'Fecha no válida.');
    const forAll = b.for_all === true;
    const clients = forAll ? [] : [...new Set((Array.isArray(b.clients) ? b.clients : []).map(idOf))];
    need(forAll || clients.length, 'Elige al menos un cliente, o marca "Todos los clientes".');
    need(Array.isArray(b.items) && b.items.length && b.items.length <= 60, 'Agrega entre 1 y 60 ejercicios.');
    const items = b.items.map((i, pos) => [pos, idOf(i.exercise_id), text(i.sets, 40, 'Series'), text(i.reps, 60, 'Repeticiones'),
      text(i.weight, 40, 'Peso'), text(i.rest, 40, 'Pausa'), text(i.note, 300, 'Nota')]);
    return tx(pool, async (c) => {
      const { rows } = id
        ? await c.query('UPDATE routines SET title=$1,notes=$2,date=$3,for_all=$4 WHERE id=$5 RETURNING id', [title, notes, date, forAll, id])
        : await c.query('INSERT INTO routines (title,notes,date,for_all) VALUES ($1,$2,$3,$4) RETURNING id', [title, notes, date, forAll]);
      need(rows[0], 'Esa clase ya no existe.', 404);
      const rid = rows[0].id;
      await c.query('DELETE FROM routine_clients WHERE routine_id=$1', [rid]);
      await c.query('DELETE FROM routine_items WHERE routine_id=$1', [rid]);
      await c.query(`INSERT INTO routine_clients SELECT $1,id FROM users WHERE id=ANY($2) AND role='client'`, [rid, clients]);
      for (const it of items)
        await c.query('INSERT INTO routine_items (routine_id,pos,exercise_id,sets,reps,weight,rest,note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [rid, ...it]);
      return rid;
    });
  };
  adm.post('/routines', async (req, res) => res.status(201).json({ id: await saveRoutine(null, req.body) }));
  adm.put('/routines/:id', async (req, res) => res.json({ id: await saveRoutine(idOf(req.params.id), req.body) }));
  adm.delete('/routines/:id', async (req, res) => {
    await pool.query('DELETE FROM routines WHERE id=$1', [idOf(req.params.id)]);
    res.json({ ok: true });
  });

  adm.get('/settings', async (_q, res) => res.json(await getSettings()));
  adm.put('/settings', async (req, res) => {
    const b = req.body;
    const hours = {};
    for (let d = 0; d < 7; d++) {
      const h = b.hours?.[d];
      if (!h) continue;
      const open = int(h.open, 0, 1439, 'Hora de apertura');
      const close = int(h.close, 1, 1440, 'Hora de cierre');
      need(close - open >= DURATION, 'Cada día abierto debe tener al menos una hora entre apertura y cierre.');
      hours[d] = { open, close };
    }
    const step = int(b.step, 15, 60, 'Inicio de sesiones');
    need([15, 30, 60].includes(step), 'Inicio de sesiones no válido.');
    const data = {
      name: text(b.name, 40, 'Nombre del centro', true), hours, step,
      capacity: int(b.capacity, 1, 50, 'Cupos'),
      horizonDays: int(b.horizonDays, 1, 90, 'Días de anticipación'),
      cancelMinutes: int(b.cancelMinutes, 0, 2880, 'Plazo para anular'),
      signupCode: text(b.signupCode, 30, 'Código de registro'),
    };
    await pool.query('UPDATE settings SET data=$1 WHERE id=1', [data]);
    res.json({ ok: true });
  });

  api.use((_q, _s, next) => next(new Fail(404, 'No encontrado.')));
  app.use((err, _req, res, _next) => {
    if (err instanceof Fail) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err.code === '23505') return res.status(409).json({ error: 'Ya hay una sesión reservada ese día.' });
    if (err.code === '23503') return res.status(400).json({ error: 'Uno de los ejercicios ya no existe.' });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Solicitud no válida.' });
    console.error(err);
    res.status(500).json({ error: 'Algo falló en el servidor. Vuelve a intentarlo.' });
  });
  return app;
}
