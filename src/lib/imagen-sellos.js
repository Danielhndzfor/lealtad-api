// Sellos del pase, como fila que va arriba del QR. Se dibuja en SVG y se entrega en PNG.
// El fondo es el color de la tarjeta para que no se note el borde de la imagen.
// La tipografía viene de dejavu-fonts-ttf porque la imagen de Docker no trae fuentes instaladas.
import { Resvg } from '@resvg/resvg-js';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const fuentes = join(dirname(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const FONT_FILES = [join(fuentes, 'DejaVuSans-Bold.ttf')];

// Tamaño que Google pide para ocupar todo el ancho arriba del QR (20:1).
const ANCHO = 1600;
const ALTO = 80;

// Trazos en una caja de 24 × 24, uno por icono que admite el editor. Los que faltan usan la palomita.
const TRAZOS = {
  circulo: 'M20 6L9 17l-5-5',
  estrella: 'M12 3l2.7 5.6 6.1.8-4.5 4.2 1.2 6-5.500-3-5.500 3 1.200-6-4.500-4.200 6.100-.8z',
  corazon: 'M12 20S3.500 14.500 3.500 8.800C3.500 6 5.600 4.500 7.800 4.500c1.800 0 3.300 1 4.200 2.500.9-1.500 2.400-2.500 4.200-2.500 2.200 0 4.300 1.500 4.300 4.300C20.500 14.500 12 20 12 20z',
  cafe: 'M4 9h13v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5zM17 10h1.500a2.500 2.500 0 0 1 0 5H17M8 3v3M12 3v3',
  tijeras: 'M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.100 8.100L20 20M20 4L8.100 15.900',
};
const REGALO = 'M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7C10 2 5 4 8 7M12 7c2-5 7-3 4 0';

/** Blanco o casi negro, según cuál se lea mejor sobre el color de la tarjeta. */
export function tintaSobre(color) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#1c1c1e' : '#ffffff';
}

export function svgSellos({ color, icono, total, sellos, premios = [] }) {
  const tinta = tintaSobre(color);
  // Una sola fila centrada; la separación se ajusta para que quepan de 3 a 10 sellos.
  const paso = Math.min(ANCHO / total, 120);
  const r = 38;
  const conPremio = new Set(premios.map((p) => p.enSello));
  const trazo = (d, x, y, tam, stroke, opacidad = 1) =>
    `<path d="${d}" transform="translate(${x - tam / 2} ${y - tam / 2}) scale(${tam / 24})" fill="none" stroke="${stroke}" opacity="${opacidad}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;

  let dibujo = '';
  for (let i = 0; i < total; i++) {
    const x = ANCHO / 2 + (i - (total - 1) / 2) * paso;
    const y = ALTO / 2;
    const premio = conPremio.has(i + 1);
    if (i < sellos) {
      dibujo += `<circle cx="${x}" cy="${y}" r="${r}" fill="${tinta}"/>` + trazo(premio ? REGALO : TRAZOS[icono] ?? TRAZOS.circulo, x, y, r * 1.1, color);
    } else {
      dibujo += `<circle cx="${x}" cy="${y}" r="${r - 2}" fill="none" stroke="${tinta}" stroke-width="4" opacity="0.55"/>`;
      dibujo += premio ? trazo(REGALO, x, y, r * 1.1, tinta) : trazo(TRAZOS[icono] ?? TRAZOS.circulo, x, y, r * 1.1, tinta, 0.55);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ANCHO}" height="${ALTO}"><rect width="${ANCHO}" height="${ALTO}" fill="${color}"/>${dibujo}</svg>`;
}

export const pngSellos = (datos) =>
  new Resvg(svgSellos(datos), { font: { loadSystemFonts: false, fontFiles: FONT_FILES, defaultFontFamily: 'DejaVu Sans' } }).render().asPng();
