// Ciclos en segundo plano de Captación (barrido, bandeja de ClickUp, envíos) con tiempo máximo.
//
// El 03/12/2026 un barrido se quedó esperando para siempre sin dar error. Como cada ciclo nuevo se salta mientras otro
// está en curso, no salió ningún aviso en cuatro días. Ahora cada ciclo tiene un tiempo máximo: al superarlo se aborta
// (la tarea recibe la señal y deja de pedir lotes), se libera el bloqueo, se registra el error y el siguiente corre a
// su hora. Si el colgado despierta tarde, no suelta el bloqueo del que lo sustituyó ni vuelve a informar.
// Que dos ciclos se solapen no duplica avisos: cada entrada bloquea la fila del lead y compara fechas
// (solicitudes.ts), y los envíos se reparten con FOR UPDATE SKIP LOCKED.

/** Tiempo máximo de un ciclo: menos que los 5 min entre barridos, para que el siguiente salga a su hora. */
export const TIEMPO_MAXIMO_CICLO_MS = 4 * 60_000;

export type ResultadoCiclo = {
  nombre: string;
  /** Terminó por sí mismo sin error. */
  ok: boolean;
  /** Superó el tiempo máximo y se abortó: no terminó por sí mismo. */
  colgado: boolean;
  error: string | null;
  inicio: Date;
  fin: Date;
};

export type OpcionesCiclo = {
  maxMs?: number;
  ahora?: () => number;
  /** Se llama una sola vez por ciclo, al terminar, al fallar o al abortarse. */
  alTerminar?: (resultado: ResultadoCiclo) => void;
};

/** Devuelve una función que lanza `tarea` si no hay otro ciclo en curso. */
export function crearCiclo(nombre: string, tarea: (signal: AbortSignal) => Promise<unknown>, opciones: OpcionesCiclo = {}): () => void {
  const maxMs = opciones.maxMs ?? TIEMPO_MAXIMO_CICLO_MS;
  const ahora = opciones.ahora ?? Date.now;
  let enCurso = false;
  return () => {
    if (enCurso) return;
    enCurso = true;
    const inicio = ahora();
    const control = new AbortController();
    // Una sola vez por ciclo: si el abortado despierta tarde, no suelta el bloqueo del siguiente ni informa otra vez.
    let terminado = false;
    const terminar = (ok: boolean, colgado: boolean, error: string | null) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(limite);
      enCurso = false;
      if (error) console.error(`[captacion] Error en ${nombre}: ${error}`);
      try {
        opciones.alTerminar?.({ nombre, ok, colgado, error, inicio: new Date(inicio), fin: new Date(ahora()) });
      } catch (fallo) {
        console.error(`[captacion] Error al registrar el fin de ${nombre}:`, (fallo as Error).message);
      }
    };
    const limite = setTimeout(() => {
      const mensaje = `${nombre} superó ${Math.round(maxMs / 60_000)} min sin terminar: se aborta y el siguiente ciclo sale a su hora`;
      control.abort(new Error(mensaje));
      terminar(false, true, mensaje);
    }, maxMs);
    limite.unref?.();
    Promise.resolve()
      .then(() => tarea(control.signal))
      .then(() => terminar(true, false, null), (error) => terminar(false, false, (error as Error)?.message ?? String(error)));
  };
}
