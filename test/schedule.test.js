import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS as S, localNow, minutesUntil, occupancy, slotKind, startsFor } from '../src/schedule.js';

test('horarios por defecto: la sesión de 1 hora cabe completa antes del cierre', () => {
  for (const d of ['2026-12-21', '2026-12-22', '2026-12-25']) // 08:00 a 11:30, cada 30 minutos
    assert.deepEqual(startsFor(d, S), [480, 510, 540, 570, 600, 630, 660, 690]);
  assert.deepEqual(startsFor('2026-12-26', S), []); // sábado
  assert.deepEqual(startsFor('2026-12-21', { ...S, step: 60 }), [480, 540, 600, 660]);
});
test('ocupación con sesiones que se cruzan', () => {
  assert.equal(occupancy(540, [480, 600]), 0);
  assert.equal(occupancy(510, [480]), 1);
  assert.equal(occupancy(510, [480, 540]), 1); // se tocan, no se superponen entre sí
  assert.equal(occupancy(540, [540, 540]), 2);
});
test('hora de Chile en verano e invierno', () => {
  assert.deepEqual(localNow(new Date('2026-12-21T02:30:00Z'), 'America/Santiago'), { date: '2026-12-20', min: 1410 });
  assert.equal(localNow(new Date('2026-07-01T12:00:00Z'), 'America/Santiago').min, 480);
  assert.equal(minutesUntil({ date: '2026-12-20', min: 1410 }, '2026-12-21', 480), 510);
});
test('el estado del horario manda sobre el del día', () => {
  const ex = [{ date: 'x', start_min: null, kind: 'closed' }, { date: 'x', start_min: 540, kind: 'guided' }];
  assert.equal(slotKind(ex, 'x', 480), 'closed');
  assert.equal(slotKind(ex, 'x', 540), 'guided');
});
