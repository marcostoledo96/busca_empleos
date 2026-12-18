import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { RespuestaApi, EstadoAutomatizacion, ProgresoAutomatizacion, InicioAutomatizacion, EjecucionBusqueda, ProgresoTandaAcotada, CapturaCiegaTandaAcotada } from '../modelos/respuesta-api.model';

const CLAVE_TANDA_CIEGA_PENDIENTE = 'busca_empleos_tanda_ciega_pendiente_v1';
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
export function leerMarcaTandaCiega(): MarcaTandaCiega | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        const bruto = localStorage.getItem(CLAVE_TANDA_CIEGA_PENDIENTE);
        if (typeof bruto !== 'string' || !bruto) return null;
        if (PATRON_TANDA_ID_CIEGA.test(bruto)) {
            return { estado: 'confirmada', tandaId: bruto };
        }
        const parsed = JSON.parse(bruto) as Partial<MarcaTandaCiega> | null;
        if (!parsed || typeof parsed !== 'object') return null;
        if (parsed.estado === 'confirmada' && typeof parsed.tandaId === 'string' && PATRON_TANDA_ID_CIEGA.test(parsed.tandaId)) {
            return { estado: 'confirmada', tandaId: parsed.tandaId };
        }
        if (parsed.estado === 'inicio_incierto' && typeof parsed.solicitudId === 'string' && PATRON_TANDA_ID_CIEGA.test(parsed.solicitudId)) {
            return { estado: 'inicio_incierto', solicitudId: parsed.solicitudId };
        }
        return null;
    } catch {
        return null;
    }
}

export function hayMarcaTandaCiegaPendiente(): boolean {
    return leerMarcaTandaCiega() !== null;
}

export function leerTandaCiegaPendiente(): string | null {
    const marca = leerMarcaTandaCiega();
    return marca?.estado === 'confirmada' ? marca.tandaId : null;
}

export function guardarInicioInciertoTandaCiega(solicitudId?: string): Extract<MarcaTandaCiega, { estado: 'inicio_incierto' }> | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        const id = typeof solicitudId === 'string' && solicitudId.length > 0 ? solicitudId : generarSolicitudIdTanda();
        if (!PATRON_TANDA_ID_CIEGA.test(id)) return null;
        const marca: Extract<MarcaTandaCiega, { estado: 'inicio_incierto' }> = {
            estado: 'inicio_incierto',
            solicitudId: id,
        };
        const serializado = JSON.stringify(marca);
        localStorage.setItem(CLAVE_TANDA_CIEGA_PENDIENTE, serializado);
        return localStorage.getItem(CLAVE_TANDA_CIEGA_PENDIENTE) === serializado ? marca : null;
    } catch {
        return null;
    }
}

export function guardarTandaCiegaPendiente(tandaId: string): boolean {
    try {
        if (typeof localStorage === 'undefined' || !PATRON_TANDA_ID_CIEGA.test(tandaId)) return false;
        const serializado = JSON.stringify({ estado: 'confirmada', tandaId });
        localStorage.setItem(CLAVE_TANDA_CIEGA_PENDIENTE, serializado);
        return localStorage.getItem(CLAVE_TANDA_CIEGA_PENDIENTE) === serializado;
    } catch {
        return false;
    }
}

export function limpiarTandaCiegaPendiente(): void {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.removeItem(CLAVE_TANDA_CIEGA_PENDIENTE);
    } catch {
        // Sin almacenamiento disponible en este entorno.
    }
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

    // Ejecuta un ciclo completo manualmente (sin esperar al cron).
    ejecutarCiclo(): Observable<RespuestaApi<InicioAutomatizacion>> {
        return this.http.post<RespuestaApi<InicioAutomatizacion>>(`${this.urlBase}/ejecutar`, {});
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
