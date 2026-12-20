/**
 * Aplica `cantidad` sellos a una tarjeta, uno por uno.
 * Al llenarla vuelve a cero y la siguiente usa la versión vigente del programa.
 */
export function aplicarSellos({ sellos, version, vigente, cantidad }) {
  let actual = version;
  let completadas = 0;
  const ganados = [];

  for (let i = 0; i < cantidad; i++) {
    sellos += 1;
    const premio = actual.premios.find((p) => p.enSello === sellos);
    if (premio) ganados.push(premio.descripcion);
    if (sellos >= actual.sellosTotal) {
      sellos = 0;
      completadas += 1;
      actual = vigente;
    }
  }

  return { sellos, version: actual, completadas, ganados };
}
