import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aplicarSellos } from '../src/lib/sellos.js';

const v1 = { id: 'v1', sellosTotal: 5, premios: [{ enSello: 3, descripcion: 'Galleta' }, { enSello: 5, descripcion: 'Café' }] };
const v2 = { id: 'v2', sellosTotal: 4, premios: [{ enSello: 1, descripcion: 'Dulce' }] };

test('un sello suma sin completar ni premiar', () => {
  assert.deepEqual(aplicarSellos({ sellos: 0, version: v1, vigente: v1, cantidad: 1 }), {
    sellos: 1, version: v1, completadas: 0, ganados: [],
  });
});

test('al llegar a la posición de un premio lo gana', () => {
  const r = aplicarSellos({ sellos: 2, version: v1, vigente: v1, cantidad: 1 });
  assert.deepEqual(r.ganados, ['Galleta']);
});

test('al completar vuelve a cero y suma una tarjeta completada', () => {
  const r = aplicarSellos({ sellos: 4, version: v1, vigente: v1, cantidad: 1 });
  assert.deepEqual([r.sellos, r.completadas, r.ganados], [0, 1, ['Café']]);
});

test('el sobrante de un sello doble pasa a la tarjeta nueva con la versión vigente', () => {
  const r = aplicarSellos({ sellos: 4, version: v1, vigente: v2, cantidad: 2 });
  assert.deepEqual([r.sellos, r.version.id, r.completadas, r.ganados], [1, 'v2', 1, ['Café', 'Dulce']]);
});
