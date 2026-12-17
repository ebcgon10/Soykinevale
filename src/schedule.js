// Reglas de agenda. Funciones puras: no tocan la base de datos.
export const DURATION = 60; // minutos por sesión

export const DEFAULT_SETTINGS = {
  name: 'SOYKINEVALE',
  // Lunes a viernes de 08:00 a 12:30: la última sesión parte a las 11:30.
  hours: Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, { open: 480, close: 750 }])),
  step: 30, // cada cuántos minutos puede comenzar una sesión
  capacity: 3, // personas atendidas al mismo tiempo
  horizonDays: 14, // con cuántos días de anticipación se puede reservar
  cancelMinutes: 60, // plazo mínimo para anular
  signupCode: '', // si tiene texto, se pide al crear una cuenta
};

const asUTC = (date) => Date.parse(date + 'T00:00:00Z');
export const addDays = (date, n) =>
  new Date(asUTC(date) + n * 864e5).toISOString().slice(0, 10);
export const weekday = (date) => new Date(asUTC(date)).getUTCDay();
export const isDate = (s) =>
  typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  !Number.isNaN(asUTC(s)) && addDays(s, 0) === s;

/** Fecha y minuto del día en la zona horaria del centro. */
export function localNow(now, tz) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(now).map((x) => [x.type, x.value]),
  );
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    min: +p.hour * 60 + +p.minute + +p.second / 60,
  };
}

/** Minutos que faltan para una sesión (negativo si ya comenzó). */
export const minutesUntil = (local, date, start) =>
  (asUTC(date) - asUTC(local.date)) / 6e4 + start - local.min;

/** Horas de inicio de un día: la sesión completa debe caber antes del cierre. */
export function startsFor(date, settings) {
  const h = settings.hours[weekday(date)];
  const out = [];
  if (h) for (let s = h.open; s + DURATION <= h.close; s += settings.step) out.push(s);
  return out;
}

/** Máximo de personas simultáneas durante la sesión que parte en `start`. */
export function occupancy(start, bookedStarts) {
  const near = bookedStarts.filter((b) => Math.abs(b - start) < DURATION);
  const points = [start, ...near.filter((b) => b > start)];
  return Math.max(...points.map((t) => near.filter((b) => b <= t && t < b + DURATION).length));
}

/** Estado de un horario: 'open' | 'guided' | 'closed'. El horario manda sobre el día. */
export function slotKind(exceptions, date, start) {
  const mine = exceptions.filter((e) => e.date === date);
  return (mine.find((e) => e.start_min === start) ??
    mine.find((e) => e.start_min === null))?.kind ?? 'open';
}
