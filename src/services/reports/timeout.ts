/** Se agotó un plazo (descarga o generación del reporte). */
export class TimeoutError extends Error {
  constructor(what: string, ms: number) {
    super(`${what}: se agotó el plazo de ${ms} ms`);
    this.name = "TimeoutError";
  }
}

/**
 * La promesa o, si tarda más de `ms`, lo que devuelva `onTimeout` (o su error si lanza). El temporizador se
 * limpia al terminar. No cancela el trabajo de fondo: quien llama decide qué hacer con él (p. ej. una señal).
 */
export function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      try {
        resolve(onTimeout());
      } catch (e) {
        reject(e);
      }
    }, ms);
  });
  return Promise.race([p, expiry]).finally(() => clearTimeout(timer));
}
