// No necesita base de datos ni R2: revisa firmas de archivo, URL firmada y documentación.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { crearAlmacen, TIPOS } from '../src/lib/almacen.js';

describe('almacén de imágenes', () => {
  test('reconoce PNG, JPG y WebP por sus primeros bytes', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const webp = Buffer.from('RIFF\0\0\0\0WEBP', 'ascii');
    assert.ok(TIPOS['image/png'].firma(png));
    assert.ok(TIPOS['image/jpeg'].firma(jpg));
    assert.ok(TIPOS['image/webp'].firma(webp));
    assert.ok(!TIPOS['image/png'].firma(Buffer.from('<svg xmlns=...>')));
    assert.ok(!TIPOS['image/jpeg'].firma(png));
  });

  test('sin R2 configurado responde IMG-001', async () => {
    await assert.rejects(() => crearAlmacen(null).firmarSubida({}), { codigo: 'IMG-001' });
  });

  test('la URL firmada apunta al bucket, vence y fija tipo y tamaño', async () => {
    const almacen = crearAlmacen({ cuenta: 'cuenta1', accessKeyId: 'k', secretAccessKey: 's', bucket: 'lealtad', urlPublica: 'https://img.ejemplo.mx/' });
    const { clave, url, vence } = await almacen.firmarSubida({ negocioId: 'n1', tipo: 'logo', contentType: 'image/png', tamano: 1234 });
    assert.match(clave, /^negocios\/n1\/logo-[0-9a-f-]{36}\.png$/);
    const u = new URL(url);
    assert.equal(u.host, 'cuenta1.r2.cloudflarestorage.com');
    assert.ok(u.pathname.startsWith('/lealtad/negocios/n1/'));
    assert.equal(u.searchParams.get('X-Amz-Expires'), String(vence));
    assert.match(u.searchParams.get('X-Amz-SignedHeaders'), /content-length/);
    assert.equal(almacen.urlPublica(clave), `https://img.ejemplo.mx/${clave}`);
  });
});
