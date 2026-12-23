import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { crearMail } from '../src/mail.js';

describe('correo por la API de Hostinger', () => {
  test('envía por HTTPS con el token, el buzón y el nombre del remitente', async () => {
    const llamadas = [];
    const http = async (url, op) => { llamadas.push({ url, op }); return { ok: true, status: 204, text: async () => '' }; };
    const mail = crearMail({ mailFrom: 'Lealtad darel <noreply@darel.mx>', hostingerMail: { token: 'tok', mailboxId: 'mbx 1' } }, { http });
    await mail.enviar({ to: 'ana@correo.mx', subject: 'Tu código', text: '123456' });
    await new Promise((r) => setImmediate(r));
    assert.equal(llamadas.length, 1);
    assert.equal(llamadas[0].url, 'https://api.mail.hostinger.com/api/v1/mailboxes/mbx%201/send');
    assert.equal(llamadas[0].op.headers.Authorization, 'Bearer tok');
    assert.deepEqual(JSON.parse(llamadas[0].op.body), { to: ['ana@correo.mx'], displayName: 'Lealtad darel', subject: 'Tu código', text: '123456' });
  });

  test('un fallo de la API se registra y no tumba a quien envía', async () => {
    const errores = [];
    const original = console.error;
    console.error = (...a) => errores.push(a.join(' '));
    try {
      const http = async () => ({ ok: false, status: 401, text: async () => 'no autorizado' });
      const mail = crearMail({ mailFrom: 'x <a@b.mx>', hostingerMail: { token: 't', mailboxId: 'm' } }, { http });
      await mail.enviar({ to: 'a@b.mx', subject: 's', text: 't' });
      await new Promise((r) => setTimeout(r, 10));
    } finally { console.error = original; }
    assert.match(errores.join('\n'), /No se pudo enviar el correo: API de Hostinger respondió 401/);
  });
});
