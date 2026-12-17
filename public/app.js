const $ = (s, r = document) => r.querySelector(s);
const app = $('#app'), dlg = $('#dlg');
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fmt = (d, o) => new Intl.DateTimeFormat('es-CL', { timeZone: 'UTC', ...o }).format(new Date(d + 'T00:00:00Z'));
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const longDate = (d) => cap(fmt(d, { weekday: 'long', day: 'numeric', month: 'long' }));
const shift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const span = (m) => (m % 60 ? `${m} minutos` : m === 60 ? '1 hora' : `${m / 60} horas`);
const weight = (w) => (/^\d+([.,]\d+)?$/.test(w) ? `${w} kg` : w);
const wa = (p) => { let d = p.replace(/\D/g, ''); if (d.length === 9 && d[0] === '9') d = '56' + d; if (d.length === 8) d = '569' + d; return `https://wa.me/${d}`; };

async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, {
      method, headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  } catch { throw new Error('Sin conexión. Revisa tu internet y vuelve a intentarlo.'); }
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data;
  if (r.status === 401 && S.user) { S.user = null; S.gate = 'login'; dlg.close(); drawGate(); }
  throw Object.assign(new Error(data.error || 'Algo falló. Vuelve a intentarlo.'), data, { status: r.status });
}
let toastTimer;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg; t.className = bad ? 'bad' : '';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.textContent = ''), bad ? 6000 : 3500);
}
function openDialog(html) { dlg.innerHTML = html; if (!dlg.open) dlg.showModal(); }
/** Pregunta con botones; resuelve true solo si se confirma. */
function ask(title, body, yes, bad) {
  openDialog(`<div class="stack"><h2>${esc(title)}</h2><p>${esc(body)}</p>
    <div class="row"><button class="btn ${bad ? 'bad' : 'main'}" value="1" autofocus>${esc(yes)}</button><button class="btn">Volver</button></div></div>`);
  return new Promise((ok) => {
    let answer = false;
    dlg.querySelectorAll('button').forEach((b) => (b.onclick = () => { answer = b.value === '1'; dlg.close(); }));
    dlg.addEventListener('close', () => ok(answer), { once: true });
  });
}

const S = { user: null, name: '', tab: '', gate: 'login' };
const TABS = {
  client: [['book', 'Reservar'], ['mine', 'Mis horas'], ['guided', 'Clase guiada']],
  admin: [['agenda', 'Agenda'], ['routines', 'Clases'], ['exercises', 'Ejercicios'], ['clients', 'Clientes'], ['settings', 'Ajustes']],
};

// ---------- Ingreso ----------
function drawGate() {
  const up = S.gate === 'signup';
  app.innerHTML = `<div class="gate"><section class="dawn"><p class="brand">${esc(S.name)}</p>
    <h1>Elige tu hora de la mañana</h1><p>Mira los horarios disponibles, reserva tu sesión de 1 hora y anúlala si cambian tus planes.</p></section>
    <main><form data-form="${up ? 'signup' : 'login'}"><h2>${up ? 'Crea tu cuenta' : 'Inicia sesión'}</h2>
    ${up ? `<label>Nombre y apellido<input name="name" autocomplete="name" required maxlength="80"></label>` : ''}
    <label>Correo<input name="email" type="email" autocomplete="email" required maxlength="120"></label>
    ${up ? `<label>Teléfono<input name="phone" type="tel" autocomplete="tel" placeholder="9 1234 5678" required maxlength="25"></label>` : ''}
    <label>Contraseña${up ? ' (mínimo 8 caracteres)' : ''}<input name="password" type="password" autocomplete="${up ? 'new' : 'current'}-password" required ${up ? 'minlength="8"' : ''}></label>
    ${up && S.needsCode ? `<label>Código de registro<input name="code" required maxlength="30" autocomplete="off"></label>` : ''}
    <p class="err" role="alert"></p>
    <button class="btn main">${up ? 'Crear cuenta' : 'Iniciar sesión'}</button>
    <button type="button" class="link" data-act="gate">${up ? 'Ya tengo cuenta' : 'Crear una cuenta nueva'}</button>
    ${up ? '' : '<p class="soft small">¿Olvidaste tu contraseña? Pide una temporal a tu kine.</p>'}</form></main></div>`;
}

// ---------- Estructura ----------
function shell() {
  const tabs = TABS[S.user.role];
  if (!tabs.some(([k]) => k === S.tab)) S.tab = tabs[0][0];
  document.title = S.name;
  app.innerHTML = `<div class="top"><p class="brand">${esc(S.name)}</p><button class="link" data-act="account">Mi cuenta</button></div>
    <nav class="tabs" aria-label="Secciones">${tabs.map(([k, n]) => `<button data-act="tab" data-k="${k}" ${S.tab === k ? 'aria-current="page"' : ''}>${n}</button>`).join('')}</nav>
    <main class="page"></main>`;
}
let ticket = 0;
async function show(tab = S.tab) {
  const y = tab === S.tab && !S.edit ? scrollY : 0; // al refrescar, conserva la posición
  S.tab = tab; S.edit = null;
  shell();
  const mine = ++ticket;
  try {
    const html = await VIEWS[S.tab]();
    if (mine === ticket && S.user) { paint(html); if (S.tab === 'exercises') drawLib('exlist'); scrollTo(0, y); }
  } catch (e) {
    if (mine === ticket && S.user) paint(`<div class="empty"><p>${esc(e.message)}</p><button class="btn" data-act="tab" data-k="${S.tab}">Reintentar</button></div>`);
  }
}
function paint(html) {
  const m = $('main.page');
  m.className = 'page' + (['agenda', 'routines', 'exercises'].includes(S.tab) ? ' wide' : '');
  m.innerHTML = html;
}
const empty = (msg, btn = '') => `<div class="empty"><p>${msg}</p>${btn}</div>`;

// ---------- Cliente ----------
const VIEWS = {
  async book() {
    S.av = await api('GET', '/availability');
    if (!S.av.days.some((d) => d.date === S.day))
      S.day = (S.av.days.find((d) => d.slots.some((s) => s.free)) ?? S.av.days[0])?.date;
    return bookHTML();
  },
  async mine() {
    const b = (S.mine = await api('GET', '/bookings'));
    const up = b.upcoming.map((x, i) => {
      if (x.status === 'cancelled') return `<article class="card gone"><h2>${longDate(x.date)}, ${hhmm(x.start_min)}</h2>
        <p><b>Tu kine anuló esta sesión.</b> Reserva otro horario cuando quieras.</p><div><button class="btn" data-act="tab" data-k="book">Reservar otra hora</button></div></article>`;
      const going = x.left <= 0;
      return `<article class="card ${i ? '' : 'next'}"><div><h2>${longDate(x.date)}</h2><p class="time">${hhmm(x.start_min)}</p></div>
        ${x.guided ? `<p><b>Es una clase guiada.</b> Tu kine no estará: sigue los ejercicios que te dejó.${x.routine_id ? '' : ' Todavía no los publica.'}</p>` : ''}
        <p class="soft">${going ? 'Tu sesión está en curso.' : x.canCancel ? `Puedes anular hasta ${span(b.cancelMinutes)} antes.` : `Falta menos de ${span(b.cancelMinutes)}: ya no se puede anular.`}</p>
        <div class="row">${x.routine_id ? `<button class="btn main" data-act="openRoutine" data-id="${x.routine_id}">Ver ejercicios</button>` : ''}
        ${x.canCancel ? `<button class="btn" data-act="cancel" data-id="${x.id}" data-when="${longDate(x.date)}, ${hhmm(x.start_min)}">Anular sesión</button>` : ''}</div></article>`;
    }).join('');
    return `<h1>Mis horas</h1>${up || empty('No tienes sesiones reservadas.', '<button class="btn main" data-act="tab" data-k="book">Reservar una hora</button>')}
      ${b.past.length ? `<section><h2>Anteriores</h2><ul class="plain">${b.past.map((x) => `<li class="row between"><span>${longDate(x.date)}, ${hhmm(x.start_min)}</span><span class="soft">${x.status === 'active' ? 'Realizada' : 'Anulada'}</span></li>`).join('')}</ul></section>` : ''}`;
  },
  async guided() {
    const { routines, today } = await api('GET', '/routines');
    const open = S.openRoutine ?? routines.find((r) => r.date === today)?.id ?? routines[0]?.id;
    S.openRoutine = null;
    const list = [...routines.filter((r) => r.id === open), ...routines.filter((r) => r.id !== open)];
    return `<div class="stack"><h1>Clase guiada</h1><p class="soft">Los ejercicios que debes hacer cuando tu kine no está disponible.</p></div>
      ${list.map((r) => `<details class="card" ${r.id === open ? 'open' : ''}><summary><h2>${esc(r.title)}</h2><span class="soft">${r.date ? longDate(r.date) : 'Para cualquier día'}, ${r.items.length} ${r.items.length === 1 ? 'ejercicio' : 'ejercicios'}</span></summary>
        ${r.notes ? `<p>${esc(r.notes)}</p>` : ''}<ol class="moves">${r.items.map(moveHTML).join('')}</ol></details>`).join('') || empty('Todavía no tienes clases guiadas. Aparecerán aquí cuando tu kine las publique.')}`;
  },

  // ---------- Administrador ----------
  async agenda() {
    const a = (S.ag = await api('GET', '/admin/agenda' + (S.from ? `?from=${S.from}` : '')));
    S.from = a.from;
    const end = shift(a.from, 6);
    return `<div class="row between"><h1>${fmt(a.from, { day: 'numeric', month: 'long' })} al ${fmt(end, { day: 'numeric', month: 'long' })}</h1>
      <div class="row"><button class="btn mini" data-act="week" data-n="-7">Semana anterior</button><button class="btn mini" data-act="week" data-n="0">Hoy</button><button class="btn mini" data-act="week" data-n="7">Semana siguiente</button></div></div>
      <div class="week c${a.days.length}">${a.days.map((d) => `<section class="col ${d.date === a.today ? 'today' : d.date < a.today ? 'before' : ''}"><header><h2>${cap(fmt(d.date, { weekday: 'long', day: 'numeric' }))}</h2>
        ${d.date >= a.today ? stateSelect(d.kind, d.date, '', 'Todo el día: ') : ''}</header>${d.slots.map((s) => hourHTML(d, s)).join('')}</section>`).join('') || empty('No hay días de atención en esta semana.')}</div>`;
  },
  async routines() {
    const { routines } = (S.rt = await api('GET', '/admin/routines'));
    S.clients = (await api('GET', '/admin/clients')).clients;
    const nm = Object.fromEntries(S.clients.map((c) => [c.id, c.name]));
    return `<div class="row between"><h1>Clases guiadas</h1><button class="btn main" data-act="editRoutine">Crear clase</button></div>
      <ul class="plain">${routines.map((r) => `<li class="row between"><div><h3>${esc(r.title)}</h3><p class="soft">${r.date ? longDate(r.date) : 'Para cualquier día'}, ${r.items.length} ${r.items.length === 1 ? 'ejercicio' : 'ejercicios'}</p><p class="small">${r.for_all ? 'Todos los clientes' : esc(r.clients.map((c) => nm[c]).join(', ')) || 'Sin clientes'}</p></div>
        <div class="row"><button class="btn mini" data-act="editRoutine" data-id="${r.id}">Editar</button><button class="btn mini" data-act="editRoutine" data-id="${r.id}" data-copy="1">Duplicar</button><button class="btn mini bad" data-act="delRoutine" data-id="${r.id}">Eliminar</button></div></li>`).join('')}</ul>
      ${routines.length ? '' : empty('Crea una clase con ejercicios, series, repeticiones y peso. Tus clientes la verán en su teléfono.')}`;
  },
  async exercises() {
    await loadLib(true);
    return `<div class="row between"><h1>Ejercicios</h1><button class="btn main" data-act="editEx">Agregar ejercicio</button></div>
      <div class="grid2">${libFilters('exlist')}</div><ul class="plain" id="exlist"></ul>`;
  },
  async clients() {
    S.clients = (await api('GET', '/admin/clients')).clients;
    return `<h1>Clientes</h1>${S.clients.length ? '' : empty('Aún no hay clientes. Comparte el enlace de esta página para que creen su cuenta.')}
      <ul class="plain">${S.clients.map((c) => `<li class="row between"><div><h3>${esc(c.name)}${c.active ? '' : ' (pausado)'}</h3><p class="soft small">${esc(c.email)}<br>${c.next ? `Próxima: ${longDate(c.next)}` : 'Sin próxima sesión'}. Sesiones anteriores: ${c.done}</p></div>
        <div class="row"><a class="btn mini" href="${wa(c.phone)}" target="_blank" rel="noopener">WhatsApp</a><button class="btn mini" data-act="reset" data-id="${c.id}">Clave temporal</button><button class="btn mini" data-act="pause" data-id="${c.id}">${c.active ? 'Pausar' : 'Reactivar'}</button></div></li>`).join('')}</ul>`;
  },
  async settings() {
    const s = (S.set = await api('GET', '/admin/settings'));
    const D = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const opt = (v, cur, t) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${t}</option>`;
    return `<h1>Ajustes</h1><form data-form="settings">
      <label>Nombre del centro<input name="name" value="${esc(s.name)}" required maxlength="40"></label>
      <section><h2>Horario de atención</h2><p class="soft">Cada sesión dura 1 hora y debe terminar antes del cierre.</p>
      ${[1, 2, 3, 4, 5, 6, 0].map((d) => `<div class="hoursrow"><label class="check"><input type="checkbox" name="on${d}" ${s.hours[d] ? 'checked' : ''}>${D[d]}</label>
        <div class="row"><input type="time" name="open${d}" aria-label="${D[d]}, abre" value="${hhmm(s.hours[d]?.open ?? 480)}"><span>a</span><input type="time" name="close${d}" aria-label="${D[d]}, cierra" value="${hhmm(s.hours[d]?.close ?? 720)}"></div></div>`).join('')}</section>
      <div class="grid2"><label>Las sesiones comienzan cada<select name="step">${opt(60, s.step, '1 hora')}${opt(30, s.step, '30 minutos')}${opt(15, s.step, '15 minutos')}</select></label>
      <label>Personas al mismo tiempo<input name="capacity" type="number" min="1" max="50" value="${s.capacity}" required></label>
      <label>Días de anticipación para reservar<input name="horizonDays" type="number" min="1" max="90" value="${s.horizonDays}" required></label>
      <label>Anular hasta (minutos antes)<input name="cancelMinutes" type="number" min="0" max="2880" value="${s.cancelMinutes}" required></label></div>
      <label>Código de registro (opcional)<input name="signupCode" value="${esc(s.signupCode)}" maxlength="30" autocomplete="off"><span class="soft small">Si lo completas, solo quien tenga el código podrá crear una cuenta.</span></label>
      <p class="err" role="alert"></p><div><button class="btn main">Guardar ajustes</button></div></form>`;
  },
};
function bookHTML() {
  const { days, capacity, cancelMinutes, today } = S.av;
  const day = days.find((d) => d.date === S.day);
  if (!day) return `<h1>Reserva tu sesión</h1>${empty('No hay horarios publicados por ahora. Vuelve a mirar más tarde.')}`;
  const left = (d) => (d.hasMine ? 'Tu hora' : d.slots.filter((s) => s.free).length ? `${d.slots.filter((s) => s.free).length} libres`.replace(/^1 libres/, '1 libre') : 'Sin horas');
  return `<h1>Reserva tu sesión</h1>
    <div class="days" role="group" aria-label="Elige un día">${days.map((d) => `<button class="day" data-act="day" data-d="${d.date}" aria-pressed="${d.date === S.day}" aria-label="${longDate(d.date)}, ${left(d)}"><span>${d.date === today ? 'Hoy' : cap(fmt(d.date, { weekday: 'short' }))}</span><b>${+d.date.slice(8)}</b><span class="n">${left(d)}</span></button>`).join('')}</div>
    <section class="stack"><h2>${longDate(day.date)}</h2><ul class="morning">${day.slots.map((s) => {
      const t = `<span class="time">${hhmm(s.start)}</span>`;
      const until = `Hasta las ${hhmm(s.start + 60)}`;
      if (s.mine) return `<li><button class="slot mine" data-act="tab" data-k="mine">${t}<span class="what"><b>Tu sesión</b>${until}</span></button></li>`;
      if (!s.free) return `<li><div class="slot off">${t}<span class="what">${s.kind === 'closed' ? 'Cerrado' : 'Ocupado'}</span></div></li>`;
      if (day.hasMine) return `<li><div class="slot off">${t}<span class="what">Libre</span></div></li>`;
      return `<li><button class="slot" data-act="book" data-start="${s.start}">${t}<span class="what"><b>${s.kind === 'guided' ? 'Reservar clase guiada' : 'Reservar'}</b>${s.kind === 'guided' ? 'Sin kine, con ejercicios asignados' : until}${capacity > 1 ? `, <span class="nb">${s.free} ${s.free === 1 ? 'cupo' : 'cupos'}</span>` : ''}</span></button></li>`;
    }).join('')}</ul>
    <p class="soft">${day.hasMine ? 'Ya tienes una sesión este día. Para cambiar la hora, anúlala primero en Mis horas.' : `Cada sesión dura 1 hora. Puedes anular hasta ${span(cancelMinutes)} antes.`}</p></section>`;
}
const moveHTML = (i) => `<li><div><h3>${esc(i.name)}</h3><p class="soft small">${esc([i.equipment, i.muscles].filter(Boolean).join(', '))}</p></div>
  <dl class="dose">${[['Series', i.sets], ['Repeticiones', i.reps], ['Peso', weight(i.weight)], ['Pausa', i.rest]].filter(([, v]) => v).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
  ${i.note ? `<p>${esc(i.note)}</p>` : ''}</li>`;
const stateSelect = (kind, date, start, pre = '') => `<select class="state" data-state data-date="${date}" data-start="${start}" data-was="${kind}" aria-label="Estado, ${longDate(date)} ${start === '' ? 'todo el día' : hhmm(start)}">
  ${[['open', 'Con kine'], ['guided', 'Clase guiada'], ['closed', 'Cerrado']].map(([k, n]) => `<option value="${k}" ${k === kind ? 'selected' : ''}>${pre}${pre ? n.toLowerCase() : n}</option>`).join('')}</select>`;
const hourHTML = (d, s) => `<div class="hour ${s.bookings.length ? 'busy' : ''} ${s.kind === 'closed' && !s.bookings.length ? 'closed' : ''} ${s.past ? 'past' : ''}"><div class="row between"><span class="time">${hhmm(s.start)}</span>
  ${!s.past && s.free && s.kind !== 'closed' ? `<button class="link" data-act="assign" data-d="${d.date}" data-start="${s.start}">Agendar</button>` : ''}</div>
  ${s.bookings.map((b) => `<div><p class="who">${esc(b.name)}</p><div class="row"><a class="link" href="${wa(b.phone)}" target="_blank" rel="noopener">WhatsApp</a>${s.past ? '' : `<button class="link" data-act="cancel" data-id="${b.id}" data-when="${esc(b.name)}, ${hhmm(s.start)}">Anular</button>`}
    ${s.kind === 'guided' ? `<button class="link" data-act="prep" data-id="${b.routine_id ?? ''}" data-d="${d.date}" data-user="${b.user_id}">${b.routine_id ? 'Ver clase' : 'Preparar clase'}</button>` : ''}</div></div>`).join('') || (s.kind === 'closed' ? '' : '<p class="soft small">Sin reserva</p>')}
  ${s.past ? '' : stateSelect(s.kind, d.date, s.start)}</div>`;

// ---------- Biblioteca ----------
async function loadLib(force) { if (force || !S.lib) S.lib = (await api('GET', '/admin/exercises')).exercises; }
const cats = () => [...new Set(S.lib.map((e) => e.category))].sort((a, b) => a.localeCompare(b, 'es'));
const libFilters = (target) => `<label>Buscar<input type="search" data-lib="${target}" name="q" placeholder="Nombre, músculo o equipo"></label>
  <label>Categoría<select data-lib="${target}" name="cat"><option value="">Todas</option>${cats().map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>`;
function drawLib(target) {
  const box = $('#' + target);
  if (!box) return;
  const q = plain($(`[data-lib="${target}"][name=q]`).value).split(/\s+/).filter(Boolean);
  const cat = $(`[data-lib="${target}"][name=cat]`).value;
  const manage = target === 'exlist';
  const hits = S.lib.filter((e) => (manage || e.active) && (!cat || e.category === cat) && q.every((w) => plain(`${e.name} ${e.muscles} ${e.equipment} ${e.category}`).includes(w)));
  box.innerHTML = hits.map((e) => manage
    ? `<li class="row between"><div><h3>${esc(e.name)}${e.active ? '' : ' (oculto)'}</h3><p class="soft small">${esc([e.category, e.equipment, e.sets && `${e.sets} series`, e.reps].filter(Boolean).join(', '))}</p></div><button class="btn mini" data-act="editEx" data-id="${e.id}">Editar</button></li>`
    : `<li><button type="button" data-act="addItem" data-id="${e.id}"><b>${esc(e.name)}</b><span class="soft small">${esc([e.category, e.equipment].filter(Boolean).join(', '))}</span></button></li>`).join('')
    || `<li class="soft">Ningún ejercicio coincide. Prueba con otra palabra o categoría.</li>`;
}

// ---------- Editor de clase ----------
async function openEditor({ id, copy, date, user } = {}) {
  await loadLib();
  if (!S.rt || id) S.rt = await api('GET', '/admin/routines');
  S.clients = (await api('GET', '/admin/clients')).clients;
  const r = id ? S.rt.routines.find((x) => x.id === +id) : null;
  S.tab = 'routines'; shell(); ticket++;
  S.edit = r ? { ...structuredClone(r), id: copy ? null : r.id, title: copy ? `${r.title} (copia)`.slice(0, 100) : r.title }
    : { id: null, title: '', notes: '', date: date ?? '', for_all: false, clients: user ? [+user] : [], items: [] };
  const e = S.edit;
  paint(`<div class="row between"><h1>${e.id ? 'Editar clase' : 'Nueva clase'}</h1><button class="btn" data-act="tab" data-k="routines">Salir sin guardar</button></div>
    <div class="pick"><form data-form="routine">
      <div class="grid2"><label>Nombre de la clase<input name="title" value="${esc(e.title)}" required maxlength="100" placeholder="Ej.: Tren inferior"></label>
      <label>Fecha (vacía: cualquier día)<input name="date" type="date" value="${e.date ?? ''}"></label></div>
      <label>Indicaciones generales<textarea name="notes" maxlength="1000">${esc(e.notes)}</textarea></label>
      <fieldset class="people"><legend><b>Para quién</b></legend><label class="check"><input type="checkbox" name="for_all" ${e.for_all ? 'checked' : ''}>Todos los clientes</label>
      <div id="ppl" ${e.for_all ? 'hidden' : ''}>${S.clients.filter((c) => c.active || e.clients.includes(c.id)).map((c) => `<label class="check"><input type="checkbox" name="client" value="${c.id}" ${e.clients.includes(c.id) ? 'checked' : ''}>${esc(c.name)}</label>`).join('') || '<p class="soft small">Aún no hay clientes registrados.</p>'}</div></fieldset>
      <section class="stack"><h2>Ejercicios de la clase</h2><div id="items" class="stack"></div></section>
      <p class="err" role="alert"></p><div><button class="btn main">Guardar clase</button></div></form>
    <aside class="lib"><h2>Biblioteca</h2><p class="small">Toca un ejercicio para agregarlo.</p>${libFilters('results')}<ul class="results" id="results"></ul></aside></div>`);
  drawItems(); drawLib('results');
  scrollTo(0, 0);
}
function drawItems() {
  const it = S.edit.items;
  $('#items').innerHTML = it.map((x, i) => `<div class="item"><div class="row between"><h3>${i + 1}. ${esc(x.name)}</h3><div class="row">
      <button type="button" class="btn mini" data-act="move" data-i="${i}" data-n="-1" ${i ? '' : 'disabled'} aria-label="Subir ${esc(x.name)}">Subir</button>
      <button type="button" class="btn mini" data-act="move" data-i="${i}" data-n="1" ${i < it.length - 1 ? '' : 'disabled'} aria-label="Bajar ${esc(x.name)}">Bajar</button>
      <button type="button" class="btn mini bad" data-act="dropItem" data-i="${i}" aria-label="Quitar ${esc(x.name)}">Quitar</button></div></div>
    <div class="fields">${[['sets', 'Series', 40], ['reps', 'Repeticiones', 60], ['weight', 'Peso (kg)', 40], ['rest', 'Pausa', 40]].map(([k, n, m]) => `<label>${n}<input data-item="${i}" data-f="${k}" value="${esc(x[k])}" maxlength="${m}"></label>`).join('')}</div>
    <label>Nota<input data-item="${i}" data-f="note" value="${esc(x.note)}" maxlength="300"></label></div>`).join('')
    || '<p class="empty">Agrega ejercicios desde la biblioteca.</p>';
}
const bookErr = (e) => toast(e.message, true);

// ---------- Acciones ----------
const ACT = {
  gate() { S.gate = S.gate === 'login' ? 'signup' : 'login'; drawGate(); },
  tab: (b) => show(b.dataset.k),
  day(b) {
    const x = $('.days').scrollLeft;
    S.day = b.dataset.d; paint(bookHTML());
    $('.days').scrollLeft = x; $(`[data-d="${S.day}"]`).focus({ preventScroll: true });
  },
  async book(b) {
    const start = +b.dataset.start, date = S.day;
    const slot = S.av.days.find((d) => d.date === date).slots.find((s) => s.start === start);
    const extra = slot.late ? ` Falta menos de ${span(S.av.cancelMinutes)}, así que después no podrás anularla.` : '';
    if (!(await ask('¿Reservar esta hora?', `${longDate(date)}, de ${hhmm(start)} a ${hhmm(start + 60)}.${extra}`, 'Reservar'))) return;
    try { await api('POST', '/bookings', { date, start }); toast('Sesión reservada'); } catch (e) { bookErr(e); }
    if (S.user) show('book');
  },
  async cancel(b) {
    if (!(await ask('¿Anular esta sesión?', `${b.dataset.when}. El horario quedará libre para otra persona.`, 'Anular sesión', true))) return;
    try { await api('DELETE', `/bookings/${b.dataset.id}`); toast('Sesión anulada'); } catch (e) { bookErr(e); }
    if (S.user) show();
  },
  openRoutine(b) { S.openRoutine = +b.dataset.id; show('guided'); },
  week(b) { const n = +b.dataset.n; S.from = n ? shift(S.from, n) : null; show('agenda'); },
  async assign(b) {
    const { clients } = await api('GET', '/admin/clients');
    const on = clients.filter((c) => c.active);
    if (!on.length) return toast('Primero tiene que registrarse un cliente.', true);
    openDialog(`<form data-form="assign" data-d="${b.dataset.d}" data-start="${b.dataset.start}"><h2>Agendar a un cliente</h2><p>${longDate(b.dataset.d)}, ${hhmm(+b.dataset.start)}</p>
      <label>Cliente<select name="user_id">${on.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label><p class="err" role="alert"></p>
      <div class="row"><button class="btn main">Agendar</button><button type="button" class="btn" data-act="close">Volver</button></div></form>`);
  },
  prep: (b) => openEditor(b.dataset.id ? { id: b.dataset.id } : { date: b.dataset.d, user: b.dataset.user }),
  editRoutine: (b) => openEditor({ id: b.dataset.id, copy: b.dataset.copy }),
  async delRoutine(b) {
    const r = S.rt.routines.find((x) => x.id === +b.dataset.id);
    if (!(await ask('¿Eliminar esta clase?', `"${r.title}" dejará de verse para tus clientes. No se puede recuperar.`, 'Eliminar clase', true))) return;
    await api('DELETE', `/admin/routines/${r.id}`); toast('Clase eliminada'); show();
  },
  addItem(b) {
    const e = S.lib.find((x) => x.id === +b.dataset.id);
    S.edit.items.push({ exercise_id: e.id, name: e.name, sets: e.sets, reps: e.reps, weight: '', rest: e.rest, note: '' });
    drawItems(); toast(`${e.name} agregado`);
  },
  move(b) { const a = S.edit.items, i = +b.dataset.i, j = i + +b.dataset.n; [a[i], a[j]] = [a[j], a[i]]; drawItems(); },
  dropItem(b) { S.edit.items.splice(+b.dataset.i, 1); drawItems(); },
  editEx(b) {
    const e = S.lib.find((x) => x.id === +b.dataset.id) ?? { active: true };
    const f = (n, l, r) => `<label>${l}<input name="${n}" value="${esc(e[n])}" ${r ? 'required' : ''} ${n === 'category' ? 'list="cats"' : ''}></label>`;
    openDialog(`<form data-form="exercise" data-id="${e.id ?? ''}"><h2>${e.id ? 'Editar ejercicio' : 'Agregar ejercicio'}</h2>${f('name', 'Ejercicio', 1)}${f('category', 'Categoría', 1)}
      <datalist id="cats">${cats().map((c) => `<option value="${esc(c)}">`).join('')}</datalist>${f('muscles', 'Musculatura')}${f('equipment', 'Equipamiento')}${f('sets', 'Series sugeridas')}${f('reps', 'Repeticiones sugeridas')}${f('rest', 'Pausa sugerida')}
      <label class="check"><input type="checkbox" name="active" ${e.active ? 'checked' : ''}>Disponible para nuevas clases</label><p class="err" role="alert"></p>
      <div class="row"><button class="btn main">Guardar ejercicio</button><button type="button" class="btn" data-act="close">Volver</button></div></form>`);
  },
  async reset(b) {
    const c = S.clients.find((x) => x.id === +b.dataset.id);
    if (!(await ask('¿Crear una clave temporal?', `La contraseña actual de ${c.name} dejará de funcionar.`, 'Crear clave'))) return;
    const { password } = await api('POST', `/admin/clients/${c.id}/reset`);
    openDialog(`<div class="stack"><h2>Clave temporal de ${esc(c.name)}</h2><code>${esc(password)}</code><p>Envíasela ahora: no se volverá a mostrar. Puede cambiarla en Mi cuenta.</p><div><button class="btn main" data-act="close">Listo</button></div></div>`);
  },
  async pause(b) {
    const c = S.clients.find((x) => x.id === +b.dataset.id);
    if (c.active && !(await ask(`¿Pausar a ${c.name}?`, 'No podrá entrar y sus próximas sesiones se anularán.', 'Pausar', true))) return;
    await api('PATCH', `/admin/clients/${c.id}`, { active: !c.active }); toast(c.active ? 'Cliente pausado' : 'Cliente reactivado'); show();
  },
  account() {
    openDialog(`<form data-form="password"><h2>${esc(S.user.name)}</h2><p class="soft">${esc(S.user.email)}</p>
      <label>Contraseña actual<input type="password" name="current" required autocomplete="current-password"></label><label>Contraseña nueva (mínimo 8 caracteres)<input type="password" name="next" required minlength="8" autocomplete="new-password"></label>
      <p class="err" role="alert"></p><div class="row"><button class="btn main">Cambiar contraseña</button><button type="button" class="btn" data-act="close">Volver</button></div>
      <button type="button" class="link" data-act="logout">Cerrar sesión</button></form>`);
  },
  async logout() { await api('POST', '/logout'); dlg.close(); Object.assign(S, { user: null, lib: null, rt: null, day: null, from: null, tab: '', gate: 'login' }); ticket++; drawGate(); },
  close: () => dlg.close(),
};
const FORMS = {
  async login(d) { await api('POST', '/login', d); await start(); },
  async signup(d) { await api('POST', '/signup', d); await start(); },
  async assign(d, f) { await api('POST', '/bookings', { user_id: +d.user_id, date: f.dataset.d, start: +f.dataset.start }); dlg.close(); toast('Sesión agendada'); show(); },
  async password(d) { await api('POST', '/password', d); dlg.close(); toast('Contraseña cambiada'); },
  async exercise(d, f) {
    d.active = !!d.active;
    await api(f.dataset.id ? 'PUT' : 'POST', '/admin/exercises' + (f.dataset.id ? `/${f.dataset.id}` : ''), d);
    dlg.close(); toast('Ejercicio guardado'); await loadLib(true); drawLib('exlist');
  },
  async routine(d, f) {
    const { id, items } = S.edit;
    const body = { title: d.title, notes: d.notes, date: d.date, for_all: !!d.for_all, clients: new FormData(f).getAll('client').map(Number), items };
    await api(id ? 'PUT' : 'POST', '/admin/routines' + (id ? `/${id}` : ''), body);
    toast('Clase guardada'); show('routines');
  },
  async settings(d) {
    const hours = {};
    for (let i = 0; i < 7; i++) if (d['on' + i]) hours[i] = { open: mins(d['open' + i]), close: mins(d['close' + i]) };
    const n = (k) => Number(d[k]);
    await api('PUT', '/admin/settings', { name: d.name, hours, step: n('step'), capacity: n('capacity'), horizonDays: n('horizonDays'), cancelMinutes: n('cancelMinutes'), signupCode: d.signupCode });
    S.name = d.name; toast('Ajustes guardados'); show();
  },
};
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-act]');
  if (!b || b.disabled) return;
  try { await ACT[b.dataset.act](b); } catch (e) { bookErr(e); }
});
document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  ev.preventDefault();
  const btn = $('button:not([type=button])', f), err = $('.err', f);
  err.textContent = ''; btn.disabled = true;
  try { await FORMS[f.dataset.form](Object.fromEntries(new FormData(f)), f); }
  catch (e) { err.textContent = e.message; } finally { btn.disabled = false; }
});
document.addEventListener('input', (ev) => {
  const t = ev.target;
  if (t.dataset.lib) drawLib(t.dataset.lib);
  if (t.dataset.item) S.edit.items[+t.dataset.item][t.dataset.f] = t.value;
  if (t.name === 'for_all') $('#ppl').hidden = t.checked;
});
document.addEventListener('change', async (ev) => {
  const t = ev.target;
  if (!('state' in t.dataset)) return;
  const body = { date: t.dataset.date, start: t.dataset.start === '' ? null : +t.dataset.start, kind: t.value };
  try { await api('PUT', '/admin/exception', body); toast('Agenda actualizada'); }
  catch (e) {
    if (!e.affected) bookErr(e);
    else if (await ask('¿Cerrar de todos modos?', `Se ${e.affected.length === 1 ? 'anulará la sesión' : 'anularán las sesiones'} de ${e.affected.join(', ')}. Lo verán en Mis horas, pero conviene que también les escribas.`, 'Cerrar y anular', true)) {
      try { await api('PUT', '/admin/exception', { ...body, force: true }); toast('Horario cerrado'); } catch (e2) { bookErr(e2); }
    }
  }
  if (S.user) show('agenda');
});
// Al volver a la app, refresca los horarios para no mostrar cupos ya tomados.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.user && !dlg.open && ['book', 'mine', 'agenda'].includes(S.tab)) show();
});

async function start() {
  Object.assign(S, await api('GET', '/me'));
  document.title = S.name;
  if (S.user) await show(S.tab); else drawGate();
}
start().catch((e) => { app.innerHTML = `<main class="page"><div class="empty"><p>${esc(e.message)}</p></div></main>`; });
