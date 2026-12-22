import nodemailer from 'nodemailer';

// Sin SMTP configurado (solo en desarrollo) el correo se muestra en la consola.
export function crearMail({ smtp, mailFrom }) {
  const transporte = smtp && nodemailer.createTransport(smtp);
  return {
    /** Al arrancar: dice en el log si el correo funciona o por qué no. */
    verificar() {
      if (!transporte) return console.log('Correo: sin SMTP_HOST, los correos solo se muestran en la consola');
      transporte.verify().then(
        () => console.log(`Correo: conexión SMTP lista (${smtp.host}:${smtp.port})`),
        (err) => console.error(`Correo: NO se pudo conectar a ${smtp.host}:${smtp.port} (${err.code ?? ''} ${err.message}). Los correos no saldrán.`),
      );
    },
    // No se espera la entrega: así la respuesta tarda igual exista o no la cuenta.
    async enviar({ to, subject, text }) {
      if (!transporte) return console.log(`\n--- Correo para ${to}: ${subject} ---\n${text}\n`);
      transporte
        .sendMail({ from: mailFrom, to, subject, text })
        .catch((err) => console.error('No se pudo enviar el correo:', err.message));
    },
  };
}
