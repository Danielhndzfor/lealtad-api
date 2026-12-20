import nodemailer from 'nodemailer';

// Sin SMTP configurado (solo en desarrollo) el correo se muestra en la consola.
export function crearMail({ smtp, mailFrom }) {
  const transporte = smtp && nodemailer.createTransport(smtp);
  return {
    // No se espera la entrega: así la respuesta tarda igual exista o no la cuenta.
    async enviar({ to, subject, text }) {
      if (!transporte) return console.log(`\n--- Correo para ${to}: ${subject} ---\n${text}\n`);
      transporte
        .sendMail({ from: mailFrom, to, subject, text })
        .catch((err) => console.error('No se pudo enviar el correo:', err.message));
    },
  };
}
