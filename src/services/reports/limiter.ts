/** Devuelve el hueco tomado; llamarla más de una vez no hace nada. */
export type Release = () => void;

/** Semáforo por proceso: `acquire` espera un hueco como máximo `waitMs`; null si no lo hubo a tiempo. */
export type Limiter = { acquire(waitMs: number): Promise<Release | null> };

/** Semáforo de `slots` huecos (mínimo 1) con cola en orden de llegada. */
export function createLimiter(slots: number): Limiter {
  const size = Math.max(1, Math.floor(slots));
  let active = 0;
  const queue: { grant: () => void }[] = [];

  const releaser = (): Release => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const next = queue.shift();
      // El hueco pasa directo al siguiente de la cola; si no hay nadie, queda libre.
      if (next) next.grant();
      else active--;
    };
  };

  return {
    acquire(waitMs) {
      if (active < size) {
        active++;
        return Promise.resolve(releaser());
      }
      return new Promise<Release | null>((resolve) => {
        const waiter = {
          grant: () => {
            clearTimeout(timer);
            resolve(releaser());
          },
        };
        const timer = setTimeout(() => {
          const i = queue.indexOf(waiter);
          if (i >= 0) queue.splice(i, 1);
          resolve(null);
        }, waitMs);
        queue.push(waiter);
      });
    },
  };
}

/** Huecos de generación del proceso: `REPORTS_MAX_CONCURRENT` (entero >= 1); por defecto 1. */
export function maxConcurrentFromEnv(value: string | undefined = process.env.REPORTS_MAX_CONCURRENT): number {
  const n = Number(value?.trim());
  return value?.trim() && Number.isInteger(n) && n >= 1 ? n : 1;
}
