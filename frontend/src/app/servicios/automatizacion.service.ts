import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { RespuestaApi, EstadoAutomatizacion, ProgresoAutomatizacion, InicioAutomatizacion, EjecucionBusqueda, ProgresoTandaAcotada, CapturaCiegaTandaAcotada } from '../modelos/respuesta-api.model';

const CLAVE_TANDA_CIEGA_PENDIENTE = 'busca_empleos_tanda_ciega_pendiente_v1';
const PATRON_TANDA_ID_CIEGA = /^[a-zA-Z0-9_-]{1,100}$/;

// Persisto únicamente el UUID opaco de la tanda pendiente de revelar (nunca textos, decisiones ni credenciales).
export function leerTandaCiegaPendiente(): string | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        const valor = localStorage.getItem(CLAVE_TANDA_CIEGA_PENDIENTE);
        return typeof valor === 'string' && PATRON_TANDA_ID_CIEGA.test(valor) ? valor : null;
    } catch {
        return null;
    }
}

export function guardarTandaCiegaPendiente(tandaId: string): void {
    try {
        if (typeof localStorage === 'undefined' || !PATRON_TANDA_ID_CIEGA.test(tandaId)) return;
        localStorage.setItem(CLAVE_TANDA_CIEGA_PENDIENTE, tandaId);
    } catch {
        // Sin almacenamiento disponible en este entorno.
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
    ejecutarTandaAcotada(termino?: string): Observable<RespuestaApi<ProgresoTandaAcotada>> {
        return this.http.post<RespuestaApi<ProgresoTandaAcotada>>(
            `${this.urlBase}/tanda-acotada`,
            termino ? { termino } : {}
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
