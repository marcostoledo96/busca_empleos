import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { RespuestaApi, EstadoAutomatizacion, ProgresoAutomatizacion, InicioAutomatizacion, EjecucionBusqueda, ProgresoTandaAcotada, CapturaCiegaTandaAcotada } from '../modelos/respuesta-api.model';

export const CLAVE_TANDA_CIEGA_PENDIENTE = 'busca_empleos_tanda_ciega_pendiente_v1';
const PATRON_TANDA_ID_CIEGA = /^[a-zA-Z0-9_-]{1,100}$/;

export type MarcaTandaCiega =
    | { estado: 'confirmada'; tandaId: string }
    | { estado: 'inicio_incierto'; solicitudId: string };

export function generarSolicitudIdTanda(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `sol-${crypto.randomUUID()}`;
    }
    return `sol-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

// Persisto únicamente metadatos opacos de estado ciego (tandaId o solicitudId; nunca textos, decisiones ni credenciales).
function interpretarMarcaTandaCiega(bruto: string | null): MarcaTandaCiega | null {
    if (!bruto) return null;
    if (PATRON_TANDA_ID_CIEGA.test(bruto)) return { estado: 'confirmada', tandaId: bruto };
    try {
        const parsed = JSON.parse(bruto) as Partial<MarcaTandaCiega> | null;
        if (parsed?.estado === 'confirmada' && typeof parsed.tandaId === 'string' && PATRON_TANDA_ID_CIEGA.test(parsed.tandaId)) {
            return { estado: 'confirmada', tandaId: parsed.tandaId };
        }
        if (parsed?.estado === 'inicio_incierto' && typeof parsed.solicitudId === 'string' && PATRON_TANDA_ID_CIEGA.test(parsed.solicitudId)) {
            return { estado: 'inicio_incierto', solicitudId: parsed.solicitudId };
        }
    } catch {
        // Ignoro formatos que no corresponden a la marca.
    }
    return null;
}

export function leerEstadoTandaCiega(): { marca: MarcaTandaCiega | null; revision: string | null | undefined } {
    try {
        const revision = localStorage.getItem(CLAVE_TANDA_CIEGA_PENDIENTE);
        return { marca: interpretarMarcaTandaCiega(revision), revision };
    } catch {
        return { marca: null, revision: undefined };
    }
}

export function leerMarcaTandaCiega(): MarcaTandaCiega | null {
    return leerEstadoTandaCiega().marca;
}

export function mismaMarcaTandaCiega(a: MarcaTandaCiega | null, b: MarcaTandaCiega | null): boolean {
    if (!a || !b) return a === b;
    return a.estado === 'confirmada'
        ? b.estado === 'confirmada' && a.tandaId === b.tandaId
        : b.estado === 'inicio_incierto' && a.solicitudId === b.solicitudId;
}

export async function conControlTandaCiega(usar: (soltar: () => void) => void, signal?: AbortSignal): Promise<void> {
    // El navegador libera el control al cerrar la pestaña; la marca permite recuperar sin otro POST.
    await navigator.locks.request(CLAVE_TANDA_CIEGA_PENDIENTE, signal ? { signal } : { ifAvailable: true }, bloqueo => {
        if (bloqueo) return new Promise<void>(soltar => usar(soltar));
        return;
    });
}

// Las escrituras del panel se hacen bajo el Web Lock y sobre la marca exacta que recibió.
function cambiarMarcaTandaCiega(esperada: MarcaTandaCiega | null, siguiente: object): boolean {
    try {
        const { marca, revision } = leerEstadoTandaCiega();
        if (revision === undefined || !mismaMarcaTandaCiega(marca, esperada)) return false;
        const serializado = JSON.stringify(siguiente);
        localStorage.setItem(CLAVE_TANDA_CIEGA_PENDIENTE, serializado);
        return localStorage.getItem(CLAVE_TANDA_CIEGA_PENDIENTE) === serializado;
    } catch {
        return false;
    }
}

export function guardarInicioInciertoTandaCiega(): Extract<MarcaTandaCiega, { estado: 'inicio_incierto' }> | null {
    const marca = { estado: 'inicio_incierto', solicitudId: generarSolicitudIdTanda() } as const;
    return cambiarMarcaTandaCiega(null, marca) ? marca : null;
}

export function guardarTandaCiegaPendiente(tandaId: string, esperada: MarcaTandaCiega | null): boolean {
    return PATRON_TANDA_ID_CIEGA.test(tandaId) && cambiarMarcaTandaCiega(esperada, { estado: 'confirmada', tandaId });
}

export function limpiarTandaCiegaPendiente(esperada: MarcaTandaCiega): boolean {
    // No queda una tanda pendiente, pero cambia la revisión incluso si la otra pestaña aún no recibió los eventos.
    return cambiarMarcaTandaCiega(esperada, { revision: generarSolicitudIdTanda() });
}

@Injectable({ providedIn: 'root' })
export class AutomatizacionService {

    private readonly http = inject(HttpClient);
    private readonly urlBase = `${environment.urlApi}/automatizacion`;

    obtenerHistorial(): Observable<RespuestaApi<EjecucionBusqueda[]>> {
        return this.http.get<RespuestaApi<EjecucionBusqueda[]>>(`${this.urlBase}/historial`);
    }

    // Consulta si el cron está activo, cuándo fue la última ejecución, etc.
    obtenerEstado(): Observable<RespuestaApi<EstadoAutomatizacion>> {
        return this.http.get<RespuestaApi<EstadoAutomatizacion>>(`${this.urlBase}/estado`);
    }

    // Programa el cron para que se ejecute periódicamente.
    iniciarCron(expresionCron?: string): Observable<RespuestaApi<EstadoAutomatizacion>> {
        const body = expresionCron ? { expresionCron } : {};
        return this.http.post<RespuestaApi<EstadoAutomatizacion>>(`${this.urlBase}/iniciar`, body);
    }

    // Detiene el cron activo.
    detenerCron(): Observable<RespuestaApi<EstadoAutomatizacion>> {
        return this.http.post<RespuestaApi<EstadoAutomatizacion>>(`${this.urlBase}/detener`, {});
    }

    // Ejecuta un ciclo completo manualmente (o subconjunto de fuentes / solo extracción).
    ejecutarCiclo(opciones?: { fuentes?: string[]; incluirEvaluacion?: boolean }): Observable<RespuestaApi<InicioAutomatizacion>> {
        const body: { fuentes?: string[]; incluirEvaluacion?: boolean } = {};
        if (opciones?.fuentes?.length) body.fuentes = [...opciones.fuentes];
        if (opciones?.incluirEvaluacion !== undefined) body.incluirEvaluacion = opciones.incluirEvaluacion;
        return this.http.post<RespuestaApi<InicioAutomatizacion>>(`${this.urlBase}/ejecutar`, body);
    }

    // Consulta el progreso en tiempo real del ciclo completo (para polling).
    obtenerProgreso(): Observable<RespuestaApi<ProgresoAutomatizacion>> {
        return this.http.get<RespuestaApi<ProgresoAutomatizacion>>(`${this.urlBase}/progreso`);
    }

    // Inicia la tanda acotada de Computrabajo (1 término, pág. 1, máx. 5 altas nuevas, tope IA en servidor).
    ejecutarTandaAcotada(opciones?: string | { termino?: string; solicitudId?: string }): Observable<RespuestaApi<ProgresoTandaAcotada>> {
        const cuerpo = typeof opciones === 'string'
            ? (opciones ? { termino: opciones } : {})
            : {
                ...(opciones?.termino ? { termino: opciones.termino } : {}),
                ...(opciones?.solicitudId ? { solicitudId: opciones.solicitudId } : {}),
            };
        return this.http.post<RespuestaApi<ProgresoTandaAcotada>>(
            `${this.urlBase}/tanda-acotada`,
            cuerpo
        );
    }

    // Consulta el progreso y el resumen de conciliación de la tanda acotada.
    obtenerProgresoTandaAcotada(): Observable<RespuestaApi<ProgresoTandaAcotada>> {
        return this.http.get<RespuestaApi<ProgresoTandaAcotada>>(`${this.urlBase}/tanda-acotada`);
    }

    // Descarga la captura ciega temporal de textos enviados a DeepSeek para una tanda acotada (#171).
    obtenerCapturaCiegaTandaAcotada(tandaId?: string): Observable<RespuestaApi<CapturaCiegaTandaAcotada>> {
        const params = tandaId ? { tandaId } : undefined;
        return this.http.get<RespuestaApi<CapturaCiegaTandaAcotada>>(
            `${this.urlBase}/tanda-acotada/captura-ciega`,
            params ? { params } : {}
        );
    }
}
