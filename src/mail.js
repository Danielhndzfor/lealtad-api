import nodemailer from 'nodemailer';

const API = 'https://api.mail.hostinger.com/api/v1';
// "Lealtad darel <noreply@darel.mx>" -> "Lealtad darel"
const nombreDe = (from) => from.match(/^\s*"?([^"<]*?)"?\s*</)?.[1]?.trim() || undefined;

/**
 * Tres modos, en este orden:
 * - API de Hostinger (HTTPS): para plataformas que bloquean SMTP, como Railway.
 * - SMTP con nodemailer.
 * - Sin ninguno (solo desarrollo): el correo se muestra en la consola.
 */
export function crearMail({ smtp, mailFrom, hostingerMail = null }, { http = globalThis.fetch } = {}) {
  const transporte = !hostingerMail && smtp ? nodemailer.createTransport(smtp) : null;
  const cabeceras = hostingerMail && { Authorization: `Bearer ${hostingerMail.token}`, 'Content-Type': 'application/json' };

  async function porApi({ to, subject, text }) {
    const r = await http(`${API}/mailboxes/${encodeURIComponent(hostingerMail.mailboxId)}/send`, {
      method: 'POST',
      headers: cabeceras,
      body: JSON.stringify({ to: [to], displayName: nombreDe(mailFrom), subject, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`API de Hostinger respondió ${r.status} ${(await r.text()).slice(0, 200)}`);
  }

  return {
    /** Al arrancar: dice en el log si el correo funciona o por qué no. */
    verificar() {
      if (hostingerMail) {
        http(`${API}/me`, { headers: cabeceras, signal: AbortSignal.timeout(10_000) }).then(
          async (r) => (r.ok
            ? console.log('Correo: API de Hostinger lista (HTTPS)')
            : console.error(`Correo: la API de Hostinger respondió ${r.status}; revisa HOSTINGER_MAIL_TOKEN. Los correos no saldrán.`)),
          (err) => console.error(`Correo: NO se pudo conectar a la API de Hostinger (${err.message}). Los correos no saldrán.`),
        );
      } else if (transporte) {
        transporte.verify().then(
          () => console.log(`Correo: conexión SMTP lista (${smtp.host}:${smtp.port})`),
          (err) => console.error(`Correo: NO se pudo conectar a ${smtp.host}:${smtp.port} (${err.code ?? ''} ${err.message}). Los correos no saldrán.`),
        );
      } else {
        console.log('Correo: sin configurar, los correos solo se muestran en la consola');
      }
    },
    // No se espera la entrega: así la respuesta tarda igual exista o no la cuenta.
    async enviar({ to, subject, text }) {
      if (hostingerMail) {
        porApi({ to, subject, text }).catch((err) => console.error('No se pudo enviar el correo:', err.message));
      } else if (transporte) {
        transporte.sendMail({ from: mailFrom, to, subject, text }).catch((err) => console.error('No se pudo enviar el correo:', err.message));
      } else {
        console.log(`\n--- Correo para ${to}: ${subject} ---\n${text}\n`);
      }
    },
  };
}
