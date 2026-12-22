// Almacenamiento de imágenes en Cloudflare R2 (compatible con S3).
// El archivo no pasa por la API: la API firma una URL de subida de corta vida
// y después comprueba lo que quedó guardado antes de aceptarlo.
import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { BusinessException } from '../errors.js';

export const TIPOS = {
  'image/png': { ext: 'png', firma: (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/jpeg': { ext: 'jpg', firma: (b) => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', firma: (b) => b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
};

/** Tamaño máximo en bytes por clase de imagen. */
export const LIMITES = { logo: 1_000_000, foto: 3_000_000 };

const VIGENCIA_URL = 300; // segundos

export function crearAlmacen(r2) {
  if (!r2) {
    const falta = async () => { throw new BusinessException('IMG-001'); };
    return { activo: false, firmarSubida: falta, verificar: falta, leer: async () => null, borrar: async () => {}, urlPublica: falta };
  }
  const s3 = new S3Client({
    region: 'auto',
    endpoint: r2.endpoint ?? `https://${r2.cuenta}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey },
    forcePathStyle: true,
    // R2 no admite las sumas de verificación automáticas del SDK en URLs firmadas.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const Bucket = r2.bucket;
  const base = r2.urlPublica.replace(/\/+$/, '');
  const urlPublica = (clave) => `${base}/${clave}`;

  return {
    activo: true,
    urlPublica,
    /** Devuelve la URL para subir (PUT) exactamente un archivo de ese tipo y tamaño. */
    async firmarSubida({ negocioId, tipo, contentType, tamano }) {
      const clave = `negocios/${negocioId}/${tipo}-${randomUUID()}.${TIPOS[contentType].ext}`;
      const url = await getSignedUrl(
        s3,
        new PutObjectCommand({ Bucket, Key: clave, ContentType: contentType, ContentLength: tamano, CacheControl: 'public, max-age=31536000, immutable' }),
        { expiresIn: VIGENCIA_URL, signableHeaders: new Set(['content-type', 'content-length']) },
      );
      return { clave, url, vence: VIGENCIA_URL };
    },
    /** Comprueba tamaño, tipo y los primeros bytes. Si algo no cuadra, borra el archivo. */
    async verificar({ clave, tipo }) {
      let cabeza;
      try {
        cabeza = await s3.send(new HeadObjectCommand({ Bucket, Key: clave }));
      } catch {
        throw new BusinessException('IMG-002');
      }
      const def = TIPOS[cabeza.ContentType];
      let valida = Boolean(def) && cabeza.ContentLength > 0 && cabeza.ContentLength <= LIMITES[tipo];
      if (valida) {
        const parte = await s3.send(new GetObjectCommand({ Bucket, Key: clave, Range: 'bytes=0-11' }));
        valida = def.firma(Buffer.from(await parte.Body.transformToByteArray()));
      }
      if (!valida) {
        await s3.send(new DeleteObjectCommand({ Bucket, Key: clave })).catch(() => {});
        throw new BusinessException('IMG-003');
      }
      return urlPublica(clave);
    },
    /** Lee una imagen para servirla. Devuelve null si no existe. */
    async leer(clave) {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket, Key: clave }));
        return { cuerpo: r.Body, tipo: r.ContentType, tamano: r.ContentLength };
      } catch (err) {
        if (err.name === 'NoSuchKey' || err.$metadata?.httpStatusCode === 404) return null;
        throw err;
      }
    },
    async borrar(url) {
      if (!url?.startsWith(`${base}/`)) return;
      await s3.send(new DeleteObjectCommand({ Bucket, Key: url.slice(base.length + 1) })).catch((e) => console.error('No se pudo borrar la imagen:', e.message));
    },
  };
}
