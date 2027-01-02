import { afterNextRender, afterRenderEffect, Component, computed, DestroyRef, DOCUMENT, ElementRef, HostListener, inject, Injector, input, linkedSignal, OnDestroy, OnInit, output, signal, TemplateRef, viewChild } from '@angular/core';
import { tap, MonoTypeOperatorFunction, Subscription } from 'rxjs';
import { ResultadoFuenteVista, etiquetaEstado } from './resultado-fuente';
import { JsonPipe, NgTemplateOutlet } from '@angular/common';
import { DialogModule } from 'primeng/dialog';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ButtonModule } from 'primeng/button';
import { ToastModule } from 'primeng/toast';
import { ToggleSwitchModule } from 'primeng/toggleswitch';
import { ProgressBarModule } from 'primeng/progressbar';
import { TooltipModule } from 'primeng/tooltip';
import { SelectModule } from 'primeng/select';
import { FormsModule } from '@angular/forms';
import { MessageService } from 'primeng/api';
import { ScrapingService } from '../../servicios/scraping.service';
import { EvaluacionService } from '../../servicios/evaluacion.service';
import { AutomatizacionService, CLAVE_TANDA_CIEGA_PENDIENTE, MarcaTandaCiega, conControlTandaCiega, guardarInicioInciertoTandaCiega, guardarTandaCiegaPendiente, leerEstadoTandaCiega, leerMarcaTandaCiega, limpiarTandaCiegaPendiente, mismaMarcaTandaCiega } from '../../servicios/automatizacion.service';
import { AlcanceHistorial, ProgresoAutomatizacion, ProgresoEvaluacion, ProgresoTandaAcotada, ResumenBusqueda, RespuestaApi, RespuestaScraping, ResultadoFuente, ResultadoBusqueda, EjecucionBusqueda, EstadoAutomatizacion, ErrorFuente } from '../../modelos/respuesta-api.model';
import { obtenerOpcionesScrapingPlataforma, PLATAFORMAS_ACTIVAS, PLATAFORMAS } from '../../config/plataformas';

type ErrorConConsulta = ErrorFuente & { consulta?: string | null };
type LecturaProceso = 'inicial' | 'confirmada' | 'fallida' | 'consultando';
const CLAVE_AVISO_QUITADO = 'busca-empleos.diagnosticos.aviso-quitado';
const esEstadoFallido = (estado?: string) => ['error', 'timeout', 'interrumpida'].includes(estado ?? '');
const identidadAviso = (id: unknown) => typeof id === 'number' || typeof id === 'string' ? String(id) : null;

@Component({
    selector: 'app-panel-control',
    imports: [ResultadoFuenteVista, JsonPipe, NgTemplateOutlet, DialogModule, ButtonModule, ToastModule, ToggleSwitchModule, ProgressBarModule, FormsModule, TooltipModule, SelectModule],
    providers: [MessageService],
    templateUrl: './panel-control.html',
    styleUrl: './panel-control.css'
})
export class PanelControl implements OnInit, OnDestroy {

    private readonly scrapingService = inject(ScrapingService);
    private readonly evaluacionService = inject(EvaluacionService);
    private readonly automatizacionService = inject(AutomatizacionService);
    private readonly mensajes = inject(MessageService);
    private readonly destroyRef = inject(DestroyRef);
    private readonly documento = inject(DOCUMENT);
    private destruido = false;
    readonly integradoEnMesa = input(false);
    readonly pendientesGlobales = input<number | null>(null);
    readonly accionPendientes = viewChild<TemplateRef<unknown>>('evaluarPendientes');
    readonly panelVisible = signal<'operaciones' | 'extraccion' | 'evaluar' | 'ciclo' | 'diagnosticos' | null>(null);
    readonly fuentesSeleccionadas = signal<ReadonlySet<string>>(new Set());
    readonly fuentesOperativas = computed(() => {
        const previa = this.previsualizacion();
        if (previa.length > 0) {
            return previa.map(resumen => {
                const disponible = resumen.habilitada && resumen.ejecutable && !resumen.motivoOmision;
                const terminos = resumen.terminos.slice(0, 5).join(', ');
                const detalleAlcance = [
                    terminos ? `${terminos}${resumen.terminos.length > 5 ? ` (+${resumen.terminos.length - 5} más)` : ''}` : null,
                    resumen.maxResultados !== null ? `hasta ${resumen.maxResultados} resultados` : null,
                    resumen.ventanaDias !== null ? `${resumen.ventanaDias} días` : null,
                ].filter(Boolean).join(' · ');
                return {
                    id: resumen.plataforma,
                    nombre: resumen.nombre,
                    disponible,
                    habilitada: resumen.habilitada,
                    etiquetaEstado: !resumen.habilitada
                        ? 'Deshabilitada'
                        : !disponible
                            ? 'No disponible'
                            : resumen.plataforma === 'computrabajo'
                                ? 'Extracción normal'
                                : 'Habilitada',
                    alcanceResumen: detalleAlcance || 'Según configuración guardada',
                    motivo: resumen.motivoOmision || resumen.advertencias.join(' '),
                };
            });
        }
        if (this.modoDemo()) {
            return Object.values(PLATAFORMAS).map(p => ({
                id: p.id,
                nombre: p.label,
                disponible: p.activa,
                habilitada: p.activa,
                etiquetaEstado: !p.activa
                    ? 'Deshabilitada'
                    : p.id === 'computrabajo'
                        ? 'Extracción normal'
                        : 'Habilitada',
                alcanceResumen: 'Datos sintéticos de demostración',
                motivo: p.motivo || '',
            }));
        }
        return [];
    });
    readonly fuentesHabilitadasOperativas = computed(() =>
        this.fuentesOperativas().filter(f => f.disponible)
    );
    readonly fuentesSeleccionadasDetalle = computed(() => {
        const elegidas = this.fuentesSeleccionadas();
        return this.fuentesOperativas().filter(f => elegidas.has(f.id));
    });
    readonly puedeConfirmarFuentes = computed(() => {
        const elegidas = this.fuentesSeleccionadas();
        if (elegidas.size === 0 || this.busquedaOcupada() || this.cargandoPrevisualizacion() || this.errorPrevisualizacion()) {
            return false;
        }
        const habilitadas = new Set(this.fuentesHabilitadasOperativas().map(f => f.id));
        return [...elegidas].every(id => habilitadas.has(id));
    });
    readonly esSoloExtraccionCiclo = computed(() => this.progresoCiclo()?.soloExtraccion === true);
    readonly encabezadoPanel = computed(() => {
        switch (this.panelVisible()) {
            case 'diagnosticos': return 'Diagnósticos';
            case 'extraccion': return 'Extraer ofertas';
            case 'evaluar': return 'Evaluar pendientes';
            case 'ciclo': return 'Realizar ciclo completo';
            default: return 'Más operaciones';
        }
    });
    private disparadorPanel: HTMLElement | null = null;
    private versionConfirmacionDialogo = 0;
    private revisionPendienteAlCerrar = false;
    private readonly elemento = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly inyector = inject(Injector);
    private readonly avanceMesa = viewChild<ElementRef<HTMLElement>>('avanceMesa');
    focoEnAvanceMesa = false;
    private readonly progresoOperativo = viewChild<ElementRef<HTMLDialogElement>>('progresoOperativo');
    private origenProgresoOperativo: HTMLElement | null = null;

    constructor() {
        try {
            const valor = this.documento.defaultView?.localStorage.getItem(CLAVE_AVISO_QUITADO);
            if (valor) {
                const guardado: unknown = JSON.parse(valor);
                if (Array.isArray(guardado)) {
                    const [texto, idCiclo, idIndividual] = guardado;
                    // La marca antigua era única; no la atribuyo a dos ejecuciones.
                    this.avisosEjecucionQuitados.set({
                        ciclo: idIndividual == null || String(texto).startsWith('Último ciclo: ')
                            ? identidadAviso(idCiclo) : null,
                        individual: idCiclo == null ? identidadAviso(idIndividual) : null,
                    });
                } else if (guardado && typeof guardado === 'object') {
                    const { ciclo, individual } = guardado as Record<string, unknown>;
                    this.avisosEjecucionQuitados.set({ ciclo: identidadAviso(ciclo), individual: identidadAviso(individual) });
                }
            }
        } catch {
            // Si el navegador bloquea el almacenamiento, el aviso se puede quitar en la vista actual.
        }
        afterRenderEffect({ write: () => this.sincronizarProgresoOperativo() });
        afterRenderEffect({ write: () => this.restaurarFocoTrasEvaluacion() });
    }

    salirDelAvanceMesa(evento: FocusEvent): void {
        // Al retirar el avance, el navegador puede notificar una salida sin destino.
        if (evento.relatedTarget instanceof Node && !this.avanceMesa()?.nativeElement.contains(evento.relatedTarget)) {
            this.focoEnAvanceMesa = false;
        }
    }

    private restaurarFocoTrasEvaluacion(): void {
        if (this.avanceMesa() || !this.focoEnAvanceMesa) return;
        this.focoEnAvanceMesa = false;
        if (this.documento.activeElement !== this.documento.body) return;
        const evaluar = this.documento.querySelector<HTMLButtonElement>('.indice-op .indice-op-evaluar:enabled, .mesa-frecuentes .mesa-evaluar:enabled');
        const acciones = this.documento.querySelectorAll<HTMLButtonElement>('.indice-op button:enabled, .mesa-frecuentes button:enabled');
        for (const destino of [evaluar, ...acciones]) {
            if (!destino?.getClientRects().length) continue;
            destino.focus();
            if (this.documento.activeElement === destino) break;
        }
    }

    private sincronizarProgresoOperativo(): void {
        const dialogo = this.progresoOperativo()?.nativeElement;
        const bloquear = this.mostrarOverlayIndividual() || this.mostrarOverlayCiclo() || this.mostrarOverlayTandaAcotada();
        if (!dialogo || dialogo.open === bloquear) return;
        if (bloquear) {
            // La animación de cierre de PrimeNG puede terminar antes o después del POST.
            this.origenProgresoOperativo ??= this.disparadorPanel;
            this.disparadorPanel = null;
            dialogo.showModal();
            return;
        }

        dialogo.close();
        const origen = this.origenProgresoOperativo;
        this.origenProgresoOperativo = null;
        if (!origen) return;
        const alternativas = this.integradoEnMesa()
            ? [this.documento.getElementById('btn-hamburger'),
                ...this.documento.querySelectorAll<HTMLElement>('.indice-op button, .mesa-frecuentes button')]
            : [...this.elemento.querySelectorAll<HTMLElement>('button:is(.scraping-solo-desktop, .scraping-selector-mobile__btn-extraer):enabled')];
        for (const destino of [origen, ...alternativas]) {
            if (!destino || destino === this.documento.body || !destino.getClientRects().length) continue;
            destino.focus({ preventScroll: true });
            if (this.documento.activeElement === destino) break;
        }
    }

    abrirPanel(panel: 'operaciones' | 'extraccion' | 'evaluar' | 'ciclo' | 'diagnosticos', disparador: HTMLElement): void {
        this.versionConfirmacionDialogo++;
        this.disparadorPanel = disparador;
        if (panel === 'diagnosticos') this.estadoOperativoAbierto.set(true);
        if (panel === 'extraccion' || panel === 'ciclo') {
            this.fuentesSeleccionadas.set(new Set());
            if (!this.modoDemo() && !this.previsualizacion().length && !this.cargandoPrevisualizacion()) {
                this.actualizarPrevisualizacion();
            }
        }
        this.panelVisible.set(panel);
    }

    cerrarPanel(): void {
        this.versionConfirmacionDialogo++;
        this.panelVisible.set(null);
    }

    alternarFuenteSeleccionada(id: string): void {
        if (!this.fuentesHabilitadasOperativas().some(f => f.id === id)) return;
        this.fuentesSeleccionadas.update(actual => {
            const siguiente = new Set(actual);
            if (siguiente.has(id)) siguiente.delete(id);
            else siguiente.add(id);
            return siguiente;
        });
    }

    seleccionarTodasFuentes(): void {
        this.fuentesSeleccionadas.set(new Set(this.fuentesHabilitadasOperativas().map(f => f.id)));
    }

    quitarSeleccionFuentes(): void {
        this.fuentesSeleccionadas.set(new Set());
    }

    confirmarExtraccionSeleccionada(): void {
        if (!this.puedeConfirmarFuentes()) return;
        const ids = this.fuentesSeleccionadasDetalle().map(f => f.id);
        const panelEsperado = this.panelVisible();
        const intento = ++this.versionConfirmacionDialogo;
        const esVigente = () => this.versionConfirmacionDialogo === intento && this.panelVisible() === panelEsperado;
        this.prepararBusquedaMultiple(ids, () => {
            this.cerrarPanel();
            if (ids.length === 1) {
                this.extraerFuentePorId(ids[0]);
                return;
            }
            this.iniciarCicloCompleto(ids, false);
        }, esVigente);
    }

    confirmarEvaluacionPendientes(): void {
        if (this.evaluacionBloqueada() || this.cargandoPrevisualizacion() || this.pendientesGlobales() === 0) return;
        this.cerrarPanel();
        this.ejecutarEvaluacion();
    }

    confirmarCicloSeleccionado(): void {
        if (!this.puedeConfirmarFuentes()) return;
        const ids = this.fuentesSeleccionadasDetalle().map(f => f.id);
        const panelEsperado = this.panelVisible();
        const intento = ++this.versionConfirmacionDialogo;
        const esVigente = () => this.versionConfirmacionDialogo === intento && this.panelVisible() === panelEsperado;
        this.prepararBusquedaMultiple(ids, () => {
            this.cerrarPanel();
            this.iniciarCicloCompleto(ids, true);
        }, esVigente);
    }

    devolverFocoPanel(): void {
        this.versionConfirmacionDialogo++;
        const origen = this.disparadorPanel;
        const revisar = this.revisionPendienteAlCerrar;
        this.disparadorPanel = null;
        this.revisionPendienteAlCerrar = false;
        if (this.progresoOperativo()?.nativeElement.open) return;
        if (origen) {
            const destino = origen.getClientRects().length ? origen : this.documento.getElementById('btn-hamburger');
            destino?.focus();
        }
        // La selección enfoca su título después de que PrimeNG termina de cerrar el diálogo.
        if (revisar) this.revisarFallos();
    }
    readonly resultadoIndividual = signal<ResultadoFuente | null>(null);
    private readonly idResultadoIndividual = signal<string | null>(null);
    readonly resultadoCiclo = signal<ResultadoBusqueda | null>(null);
    readonly historial = signal<EjecucionBusqueda[]>([]);
    readonly cargandoHistorial = signal(false);
    readonly errorHistorial = signal<string | null>(null);
    readonly errorCron = signal<string | null>(null);
    readonly cambiandoCron = signal(false);
    readonly zonaHoraria = signal<string | null>(null);
    readonly expresionCron = signal<string | null>(null);
    readonly etiquetaEstado = etiquetaEstado;

    actualizarHistorial(): void {
        if (this.modoDemo() || this.destruido || this.cargandoHistorial()) return;
        this.cargandoHistorial.set(true);
        this.errorHistorial.set(null);
        this.automatizacionService.obtenerHistorial().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: respuesta => {
                this.cargandoHistorial.set(false);
                if (respuesta.exito) this.historial.set(respuesta.datos.slice(0, 20));
                else this.errorHistorial.set(respuesta.error || 'No pude actualizar el historial. Conservo la lista anterior.');
            },
            error: () => {
                this.cargandoHistorial.set(false);
                this.errorHistorial.set('No pude actualizar el historial. Conservo la lista anterior.');
            },
        });
    }

    private seguirResultado(): MonoTypeOperatorFunction<RespuestaApi<RespuestaScraping>> {
        return tap({
            next: respuesta => this.observarResultado(respuesta),
            error: error => this.conservarResultadoIndividual(error?.error?.datos),
        });
    }

    private conservarResultadoIndividual(datos?: RespuestaScraping): void {
        if (!datos?.fuente) return;
        this.idResultadoIndividual.set(datos.historial?.guardado ? identidadAviso(datos.historial.id) : null);
        this.resultadoIndividual.set(datos.fuente);
        this.actualizarHistorial();
    }

    private aplicarEstado(estado: EstadoAutomatizacion): void {
        this.cronActivo.set(estado.activo);
        this.expresionCron.set(estado.expresionCron);
        this.zonaHoraria.set(estado.zonaHoraria ?? null);
        this.errorCron.set(estado.errorCron ?? null);
        this.ultimaEjecucion.set(estado.ultimaEjecucion);
        if (estado.ultimoResultado) {
            this.resultadoCiclo.set(estado.ultimoResultado);
            if (estado.ultimoResultado.configuracion) this.configuracionCiclo.set(estado.ultimoResultado.configuracion);
        }
    }

    readonly previsualizacion = signal<ResumenBusqueda[]>([]);
    readonly configuracionIndividual = signal<ResumenBusqueda | null>(null);
    readonly configuracionCiclo = signal<ResumenBusqueda[]>([]);
    readonly cargandoPrevisualizacion = signal(false);
    readonly errorPrevisualizacion = signal<string | null>(null);
    readonly getonbrdDisponible = computed(() => this.previsualizacion().some(
        resumen => resumen.plataforma === 'getonbrd' && resumen.habilitada && resumen.ejecutable
    ));
    readonly motivoGetonbrd = computed(() => {
        if (this.modoDemo()) return 'Modo demo: no ejecuto búsquedas reales.';
        if (this.cargandoPrevisualizacion()) return 'Estoy verificando la disponibilidad de GetOnBrd.';
        if (this.errorPrevisualizacion()) return this.errorPrevisualizacion();
        const resumen = this.previsualizacion().find(item => item.plataforma === 'getonbrd');
        if (!resumen) return 'No pude confirmar la disponibilidad de GetOnBrd. Actualizá la configuración guardada.';
        return resumen.advertencias.join(' ') || 'GetOnBrd no está disponible según la configuración del backend.';
    });
    readonly fuentesOmitidasCiclo = computed(() => this.configuracionCiclo().filter(resumen => !!resumen.motivoOmision).length);
    readonly gruposResumen = computed(() => [
        { titulo: 'Configuración guardada actual', resumenes: this.previsualizacion() },
        { titulo: 'Configuración de la última búsqueda individual', resumenes: this.configuracionIndividual() ? [this.configuracionIndividual()!] : [] },
        { titulo: 'Configuración del ciclo (snapshot ejecutado)', resumenes: this.configuracionCiclo(), esCiclo: true },
    ]);

    // Conservo el contexto de cada evento; compartir plataforma no implica duplicación.
    readonly erroresOperativos = computed(() => {
        const avisos: { mensaje: string; bloqueante: boolean }[] = [];
        const fuentes = (this.resultadoCiclo()?.fuentes ?? []).map(fuente => ({ fuente,
            contexto: this.ejecutandoCiclo() ? 'Ciclo anterior conservado' : 'Ciclo' }));
        const individual = this.resultadoIndividual();
        if (individual) fuentes.unshift({ fuente: individual, contexto: 'Búsqueda individual' });
        for (const { fuente, contexto } of fuentes) {
            const identidad = (error: ErrorConConsulta) => JSON.stringify({
                tipo: error.tipo, mensaje: error.mensaje, codigoHttp: error.codigoHttp, consulta: error.consulta,
            });
            const agregados = [...(fuente.errores ?? [])] as ErrorConConsulta[];
            const consultas = (fuente.resultadosConsultas ?? []).flatMap(consulta => consulta.errores.map(error => ({
                error: error as ErrorConConsulta, consulta: consulta.consulta,
            })));
            const errores = consultas.filter(({ error, consulta }) => {
                // Apify replica un error global sin atribución en todas las consultas.
                if (error.consulta === undefined && agregados.some(agregado => agregado.consulta === undefined
                    && identidad(agregado) === identidad(error))) return false;
                const indice = agregados.findIndex(agregado => identidad(agregado) === identidad({ ...error,
                    consulta: error.consulta === undefined ? consulta : error.consulta }));
                // Consumo una sola representación agregada por evento; conservo repeticiones reales.
                if (indice !== -1) agregados.splice(indice, 1);
                return true;
            }).map(({ error, consulta }) => ({ error, consulta: ` · Consulta: ${consulta ?? 'No informada'}` }));
            errores.unshift(...agregados.map(error => {
                const afectadas = error.consulta !== undefined ? [error.consulta]
                    : consultas.filter(consulta => identidad(consulta.error) === identidad(error)).map(consulta => consulta.consulta);
                const nombres = [...new Set(afectadas.map(consulta => consulta ?? 'No informada'))];
                return { error, consulta: nombres.length ? ` · ${nombres.length === 1 ? 'Consulta' : 'Consultas'}: ${nombres.join(', ')}` : '' };
            }));
            if (!['error', 'timeout', 'parcial', 'interrumpida'].includes(fuente.estado) && !errores.length) continue;
            const nombre = fuente.nombre || this.etiquetasPorPlataforma[fuente.plataforma] || fuente.plataforma;
            const prefijo = `${nombre} · ${contexto}${fuente.run_id ? ' · ' + fuente.run_id : ''}`;
            const bloqueante = esEstadoFallido(fuente.estado) && contexto !== 'Ciclo anterior conservado';
            avisos.push({ bloqueante, mensaje: `${prefijo}: ${etiquetaEstado(fuente.estado)}${fuente.motivoFinalizacion ? ' · ' + fuente.motivoFinalizacion : ''}` });
            for (const { error, consulta } of errores) {
                avisos.push({ bloqueante, mensaje: `${prefijo}${consulta}: ${error.tipo}${error.codigoHttp ? ' ' + error.codigoHttp : ''}${error.mensaje ? ' · ' + error.mensaje : ''}` });
            }
        }
        return avisos;
    });

    readonly ultimoCicloFallido = computed(() => esEstadoFallido(this.resultadoCiclo()?.estado));

    private readonly avisosLectura = computed(() => {
        const avisos: string[] = [];
        if (this.errorHistorial() || this.resultadoCiclo()?.errorHistorial || this.resultadoCiclo()?.historial?.guardado === false) {
            avisos.push('No pude confirmar el historial de búsquedas.');
        }
        if (this.errorPrevisualizacion()) avisos.push('No pude confirmar la configuración de búsquedas.');
        if (this.errorCron()) avisos.push('La automatización requiere atención.');
        return avisos;
    });

    private readonly avisoCiclo = computed(() => {
        if (this.ejecutandoCiclo()) return null;
        const resultado = this.resultadoCiclo();
        if (this.ultimoCicloFallido()) return `Último ciclo: ${etiquetaEstado(resultado?.estado)}.`;
        return resultado?.fuentes?.some(fuente => esEstadoFallido(fuente.estado)) ? 'Una búsqueda requiere atención.' : null;
    });
    private readonly avisoIndividual = computed(() => esEstadoFallido(this.resultadoIndividual()?.estado)
        ? 'Una búsqueda individual requiere atención.' : null);

    readonly alertaDiagnostico = computed(() => this.avisosLectura()[0] ?? this.avisoCiclo() ?? this.avisoIndividual());

    // Si la lectura vuelve a fallar después de recuperarse, debe anunciarse de nuevo.
    private readonly avisosLecturaQuitados = linkedSignal({
        source: this.avisosLectura,
        computation: (activos, anterior): string[] => anterior?.value.filter(aviso => activos.includes(aviso)) ?? [],
    });
    private readonly avisosEjecucionQuitados = signal<{ ciclo: string | null; individual: string | null }>({ ciclo: null, individual: null });
    private readonly cicloQuitadoEnVista = linkedSignal(() => { this.resultadoCiclo(); return false; });
    private readonly individualQuitadoEnVista = linkedSignal(() => {
        this.idResultadoIndividual();
        this.resultadoIndividual();
        return false;
    });
    private readonly avisoLateralVisible = computed(() => {
        const quitados = this.avisosLecturaQuitados();
        const lectura = this.avisosLectura().find(aviso => !quitados.includes(aviso));
        if (lectura) return { texto: lectura, origen: 'lectura' } as const;

        const marcas = this.avisosEjecucionQuitados();
        const ciclo = this.avisoCiclo();
        const historialCiclo = this.resultadoCiclo()?.historial;
        const idCiclo = historialCiclo?.guardado ? identidadAviso(historialCiclo.id) : null;
        if (ciclo && !this.cicloQuitadoEnVista() && (idCiclo === null || idCiclo !== marcas.ciclo)) {
            return { texto: ciclo, origen: 'ciclo', id: idCiclo } as const;
        }
        const individual = this.avisoIndividual();
        const idIndividual = this.idResultadoIndividual();
        if (individual && !this.individualQuitadoEnVista() && (idIndividual === null || idIndividual !== marcas.individual)) {
            return { texto: individual, origen: 'individual', id: idIndividual } as const;
        }
        return null;
    });

    readonly alertaLateral = computed(() => this.avisoLateralVisible()?.texto ?? null);

    quitarAvisoLateral(): void {
        const aviso = this.avisoLateralVisible();
        if (!aviso) return;
        if (aviso.origen === 'lectura') {
            this.avisosLecturaQuitados.update(quitados => [...quitados, aviso.texto]);
            return;
        }
        if (aviso.origen === 'ciclo') this.cicloQuitadoEnVista.set(true);
        else this.individualQuitadoEnVista.set(true);
        if (aviso.id === null) return;
        this.avisosEjecucionQuitados.update(marcas => ({ ...marcas, [aviso.origen]: aviso.id }));
        try {
            this.documento.defaultView?.localStorage.setItem(CLAVE_AVISO_QUITADO, JSON.stringify(this.avisosEjecucionQuitados()));
        } catch {
            // Conservo la decisión en memoria cuando no puedo guardar la marca local.
        }
    }

    readonly indicadorDiagnostico = computed(() => {
        if (this.alertaDiagnostico()) return this.alertaLateral() ? 'Requiere atención' : '';
        const ultima = this.resultadoCiclo()?.estado ?? this.historial()[0]?.estado ?? '';
        return this.erroresOperativos().length || this.avisosOperativos().length
            || ['parcial', 'error', 'timeout', 'interrumpida'].includes(ultima)
            ? 'Con avisos' : '';
    });

    // En la mesa el detalle no existe hasta abrir el diálogo; fuera de ella conservo el resumen anterior.
    readonly estadoOperativoAbierto = linkedSignal(() => !this.integradoEnMesa() && Boolean(this.alertaDiagnostico()));

    onToggleEstadoOperativo(evento: Event): void {
        const elemento = evento.target as HTMLDetailsElement | null;
        if (elemento) this.estadoOperativoAbierto.set(elemento.open);
    }

    readonly avisosOperativos = computed(() => {
        const avisos = new Set<string>();
        for (const grupo of this.gruposResumen()) {
            for (const resumen of grupo.resumenes) {
                const prefijo = `${resumen.nombre}: `;
                if (!resumen.habilitada || !resumen.ejecutable || resumen.motivoOmision) {
                    avisos.add(prefijo + (resumen.motivoOmision || (!resumen.habilitada ? 'Deshabilitada' : 'No disponible')));
                }
                for (const aviso of resumen.advertencias) avisos.add(prefijo + aviso);
                if (resumen.motivoFinalizacion) avisos.add(prefijo + resumen.motivoFinalizacion);
                if (resumen.consultasOmitidasPorPresupuesto?.length) {
                    avisos.add(`${prefijo}Consultas omitidas por presupuesto: ${resumen.consultasOmitidasPorPresupuesto.join(', ')}`);
                }
            }
        }
        return [...avisos];
    });

    readonly gruposAvisos = computed(() => {
        const grupos = new Map<string, string[]>();
        for (const aviso of this.avisosOperativos()) {
            const separador = aviso.indexOf(': ');
            const nombre = aviso.slice(0, separador);
            const mensajes = grupos.get(nombre) ?? [];
            mensajes.push(aviso.slice(separador + 2));
            grupos.set(nombre, mensajes);
        }
        return [...grupos].map(([nombre, mensajes]) => ({ nombre, mensajes }));
    });

    formatearConsultas(consultas: unknown): string {
        if (!consultas) return '';
        if (Array.isArray(consultas)) return consultas.join(', ');
        if (typeof consultas === 'object') return JSON.stringify(consultas);
        return String(consultas);
    }

    hayEquivalencias(equivalencias: unknown): boolean {
        return !!equivalencias && typeof equivalencias === 'object' && Object.keys(equivalencias as object).length > 0;
    }

    actualizarPrevisualizacion(continuar?: () => void): void {
        if (this.modoDemo() || this.destruido || this.cargandoPrevisualizacion()) return;
        this.cargandoPrevisualizacion.set(true);
        this.errorPrevisualizacion.set(null);
        this.previsualizacion.set([]);
        this.scrapingService.obtenerPrevisualizacion().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: respuesta => {
                this.cargandoPrevisualizacion.set(false);
                if (continuar && this.busquedaOcupada()) return;
                if (!respuesta.exito) {
                    this.errorPrevisualizacion.set(respuesta.error || 'No pude consultar la configuración de búsqueda. No inicié la extracción.');
                    return;
                }
                this.previsualizacion.set(respuesta.datos.plataformas);
                continuar?.();
            },
            error: () => {
                this.cargandoPrevisualizacion.set(false);
                if (continuar && this.busquedaOcupada()) return;
                this.errorPrevisualizacion.set('No pude consultar la configuración de búsqueda. No inicié la extracción; volvé a intentar.');
            },
        });
    }

    private observarResultado(respuesta: RespuestaApi<RespuestaScraping>): void {
        const datos = respuesta.datos;
        this.conservarResultadoIndividual(datos);
        if (datos?.fuente && datos.historial?.guardado === false) {
            this.errorHistorial.set(datos.historial.error || 'No pude guardar el historial.');
        }
        if (!respuesta.exito) throw new Error(respuesta.error || 'No se completó la búsqueda.');
        const configBase = datos.configuracion ?? null;
        const configCompleta: ResumenBusqueda | null = configBase ? {
            ...configBase,
            maxResultados: datos.maxResultados ?? datos.max_resultados ?? configBase.maxResultados,
            ventanaDias: datos.ventanaDias ?? datos.ventana_dias ?? configBase.ventanaDias,
            consultasEjecutadas: datos.consultasEjecutadas ?? datos.consultas_ejecutadas ?? configBase.consultasEjecutadas,
            consultasOmitidas: datos.consultasOmitidas ?? datos.consultas_omitidas ?? configBase.consultasOmitidas,
            consultasOmitidasPorPresupuesto: datos.consultasOmitidasPorPresupuesto ?? datos.consultas_omitidas_por_presupuesto ?? configBase.consultasOmitidasPorPresupuesto,
            totalCrudos: datos.totalCrudos ?? datos.total_crudos ?? configBase.totalCrudos,
            totalElegibles: datos.totalElegibles ?? datos.total_elegibles ?? configBase.totalElegibles,
            duplicadasDescartadas: datos.duplicadasDescartadas ?? datos.duplicadas_descartadas ?? configBase.duplicadasDescartadas,
            antiguasDescartadas: datos.antiguasDescartadas ?? datos.antiguas_descartadas ?? configBase.antiguasDescartadas,
            sinFechaConocida: datos.sinFechaConocida ?? datos.sin_fecha_conocida ?? configBase.sinFechaConocida,
            motivoFinalizacion: datos.motivoFinalizacion ?? datos.motivo_finalizacion ?? configBase.motivoFinalizacion,
        } : null;
        this.configuracionIndividual.set(configCompleta);
        if (configCompleta && !configCompleta.ejecutable) {
            throw new Error('La fuente no ejecutó la búsqueda. Consultá sus advertencias.');
        }
    }

    readonly busquedaOcupada = computed(() => this.modoDemo() || this.ejecutandoCiclo() || this.ejecutandoTandaAcotada()
        || this.scrapeandoAlguno() || this.evaluando() || this.enviandoSolicitudEvaluacion());

    private prepararBusquedaMultiple(fuentes: string[], continuar: () => void, esVigente?: () => boolean): void {
        if (this.busquedaOcupada() || !fuentes.length) return;
        const origen = this.disparadorPanel ?? this.documento.activeElement;
        this.actualizarPrevisualizacion(() => {
            if (esVigente && !esVigente()) return;
            const noDisponibles = fuentes.filter(id => {
                const resumen = this.previsualizacion().find(item => item.plataforma === id);
                return !resumen || !resumen.habilitada || !resumen.ejecutable || !!resumen.motivoOmision;
            });
            if (noDisponibles.length > 0) {
                const nombres = noDisponibles.map(id => this.etiquetasPorPlataforma[id] || id).join(', ');
                this.errorPrevisualizacion.set(`No pude confirmar disponibilidad para: ${nombres}. No inicié la operación.`);
                return;
            }
            this.origenProgresoOperativo = origen instanceof HTMLElement ? origen : null;
            continuar();
        });
    }

    private prepararBusqueda(plataforma: string | null, continuar: () => void): void {
        if (this.busquedaOcupada()) return;
        const origen = this.disparadorPanel ?? this.documento.activeElement;
        this.actualizarPrevisualizacion(() => {
            const resumen = this.previsualizacion().find(item => item.plataforma === plataforma);
            if (plataforma === 'getonbrd' && !resumen) {
                this.errorPrevisualizacion.set('No pude confirmar la disponibilidad de GetOnBrd. No inicié la extracción.');
                return;
            }
            if (resumen && (!resumen.habilitada || !resumen.ejecutable)) {
                this.errorPrevisualizacion.set(`${resumen.nombre} no está disponible. ${resumen.advertencias.join(' ')}`);
                return;
            }
            this.origenProgresoOperativo = origen instanceof HTMLElement ? origen : null;
            continuar();
        });
    }

    // Signals para controlar el estado de carga de cada botón.
    readonly scrapeandoLinkedin = signal(false);
    readonly scrapeandoComputrabajo = signal(false);
    readonly scrapeandoIndeed = signal(false);
    readonly scrapeandoBumeran = signal(false);
    readonly scrapeandoGlassdoor = signal(false);
    readonly scrapeandoGetonbrd = signal(false);
    readonly scrapeandoJooble = signal(false);
    readonly scrapeandoGoogleJobs = signal(false);
    readonly scrapeandoRemotive = signal(false);
    readonly scrapeandoRemoteOK = signal(false);
    readonly scrapeandoInfojobs = signal(false);
    readonly scrapeandoAdzuna = signal(false);
    readonly evaluando = signal(false);
    readonly enviandoSolicitudEvaluacion = signal(false);
    readonly lecturaEvaluacion = signal<LecturaProceso>('inicial');
    readonly lecturaCiclo = signal<LecturaProceso>('inicial');
    private readonly revalidacionEvaluacion = signal<'pendiente' | 'consultando' | 'conciliando' | null>(null);
    private motivoRevalidacionEvaluacion: 'conflicto' | 'resultado-perdido' = 'conflicto';
    private versionLecturaEvaluacion = 0;
    readonly conciliacionEvaluacion = computed(() => {
        const estado = this.revalidacionEvaluacion();
        if (!estado || this.motivoRevalidacionEvaluacion !== 'resultado-perdido') return null;
        return estado === 'conciliando' ? 'leyendo-ofertas' : 'esperando-inactividad';
    });
    readonly estadoProcesosConfirmado = computed(() => this.lecturaEvaluacion() === 'confirmada' && this.lecturaCiclo() === 'confirmada');
    readonly reconsultaEvaluacion = computed(() => {
        const revalidacion = this.revalidacionEvaluacion();
        return revalidacion === 'conciliando' ? null : revalidacion ?? this.reconsultaLectura(this.lecturaEvaluacion());
    });
    readonly reconsultaCiclo = computed(() => this.reconsultaLectura(this.lecturaCiclo()));
    readonly evaluacionBloqueada = computed(() => this.tandaCiegaPendiente() || this.busquedaOcupada() || this.revalidacionEvaluacion() === 'conciliando'
        || !!this.reconsultaEvaluacion() || !!this.reconsultaCiclo());
    readonly seleccionEvaluable = computed(() => this.estadoProcesosConfirmado() && !this.evaluacionBloqueada());
    readonly revisionFallosBloqueada = input(false);
    readonly revisionFallosDeshabilitada = computed(() => this.busquedaOcupada()
        || this.cargandoPrevisualizacion() || this.revisionFallosBloqueada());
    readonly errorEvaluacion = signal<string | null>(null);

    // Computed: hay algún scraping individual en curso (para deshabilitar selector mobile).
    // InfoJobs y Jooble excluidos — desactivados temporalmente.
    readonly scrapeandoAlguno = computed(() =>
        this.scrapeandoLinkedin() ||
        this.scrapeandoComputrabajo() ||
        this.scrapeandoIndeed() ||
        this.scrapeandoBumeran() ||
        this.scrapeandoGlassdoor() ||
        this.scrapeandoGetonbrd() ||
        this.scrapeandoRemotive() ||
        this.scrapeandoRemoteOK() ||
        this.scrapeandoAdzuna()
    );
    readonly progresoEvaluacion = signal<ProgresoEvaluacion | null>(null);

    // ID del intervalo de polling para la evaluación.
    private intervalIdPollingEval: ReturnType<typeof setInterval> | null = null;

    // Guard para evitar requests solapadas en el polling de evaluación.
    // Si el tick anterior todavía no terminó, salteo el siguiente.
    private pollingEvalEnCurso = false;
    private versionPollingEvaluacion = 0;

    // Contador de errores 429 consecutivos en el polling de evaluación.
    // Si se acumulan demasiados, detengo el polling para no martillar el backend.
    private errores429Eval = 0;
    private static readonly MAX_ERRORES_429 = 5;
    private static readonly MAX_IDS_POR_LOTE = 200;
    private static readonly MAX_REINTENTOS_REHIDRATACION = 3;
    private static readonly ESPERA_REHIDRATACION_MS = 2000;
    private static readonly ESPERA_REINTENTO_CADENA_429_MS = 60_000;
    private static readonly MAX_REINTENTOS_CADENA_429 = 2;
    private erroresRedEval = 0;
    private static readonly MAX_ERRORES_RED_AVISO = 3;
    private timeoutRehidratarEval: ReturnType<typeof setTimeout> | null = null;
    private timeoutRehidratarCiclo: ReturnType<typeof setTimeout> | null = null;
    private timeoutReintentoCadena: ReturnType<typeof setTimeout> | null = null;
    private ejecucionIdActiva: string | null = null;
    private versionLecturaCiclo = 0;
    private cadenaEvaluacion: {
        lotes: number[][];
        alcance: AlcanceHistorial;
        indiceActual: number;
        totalGlobal: number;
        procesadasPrevias: number;
        evaluadasPrevias: number;
        aprobadasPrevias: number;
        rechazadasPrevias: number;
        erroresPrevios: number;
        ultimoMensajeError: string | null;
        cancelacionSolicitada: boolean;
        reintentos429Lote: number;
        ejecucionIdActual: string;
        identidadConfirmada: boolean;
    } | null = null;
    readonly avisoRedEvaluacion = signal<string | null>(null);

    // Estado de la automatización.
    readonly cronActivo = signal(false);
    readonly ultimaEjecucion = signal<string | null>(null);

    // Overlay de scraping individual (spinner simple, sin % real).
    readonly mostrarOverlayIndividual = signal(false);
    readonly plataformaEnProceso = signal('');

    // Overlay del ciclo completo (con pasos reales y % via polling).
    readonly mostrarOverlayCiclo = signal(false);
    readonly progresoCiclo = signal<ProgresoAutomatizacion | null>(null);
    private cicloId?: string;
    readonly etapaEvaluacionCiclo = computed(() => {
        const paso = this.progresoCiclo()?.pasos.find(paso => paso.nombre === 'evaluacion');
        return paso?.estado !== 'pendiente' ? paso?.estado : undefined;
    });
    readonly esperandoEvaluacionCiclo = computed(() => {
        const ciclo = this.progresoCiclo();
        return ciclo?.activo === true && !!ciclo.cicloId && ciclo.cicloId === this.cicloId
            && ciclo.evaluacion === null && this.etapaEvaluacionCiclo() === 'procesando';
    });
    readonly evaluacionCiclo = computed(() => {
        const ciclo = this.progresoCiclo();
        const lote = ciclo?.evaluacion;
        if (typeof ciclo?.cicloId !== 'string' || !ciclo.cicloId || ciclo.cicloId !== this.cicloId || !lote) return null;
        const { estado, total, procesadas, errores, porcentaje, resultados } = lote;
        if (!['activo', 'completado', 'cancelado', 'error'].includes(estado)
            || !Number.isSafeInteger(procesadas) || !Number.isSafeInteger(errores)
            || errores < 0 || procesadas < errores) return null;
        if (total === null ? procesadas !== 0 || porcentaje !== 0 || !['activo', 'error'].includes(estado)
            : !Number.isSafeInteger(total) || total < procesadas
                || porcentaje !== (total === 0 ? 0 : Math.round(procesadas / total * 100))
                || (estado === 'completado' && (procesadas !== total || errores > 0))) return null;

        let sinDecision = 0;
        if (resultados !== undefined) {
            const cantidades = [resultados?.aprobadas, resultados?.rechazadas, resultados?.avisosInsuficientes, resultados?.supersedidas];
            if (cantidades.some(n => !Number.isSafeInteger(n) || n < 0)) return null;
            sinDecision = procesadas - errores - cantidades.reduce((suma, n) => suma + n, 0);
            if (sinDecision < 0) return null;
        }
        return { ...lote, sinDecision };
    });
    readonly ejecutandoCiclo = signal(false);
    readonly ejecutandoTandaAcotada = signal(false);
    readonly mostrarOverlayTandaAcotada = signal(false);
    readonly progresoTandaAcotada = signal<ProgresoTandaAcotada | null>(null);
    readonly errorTandaAcotada = signal<string | null>(null);
    readonly reconsultaTandaAcotada = signal<null | 'disponible' | 'consultando'>(null);
    readonly tandaCiegaPendiente = signal(false);
    readonly controlaTandaCiega = signal(false);
    private marcaPropia: MarcaTandaCiega | null = null;
    private revisionTandaCiega: string | null | undefined;
    private soltarControlTanda: (() => void) | null = null;
    private recuperarControlTanda: AbortController | null = null;
    // Impido iniciar otra tanda mientras haya una conciliación en curso o una tanda ciega aún sin revelar (#171).
    readonly tandaPendienteConciliar = computed(() => this.reconsultaTandaAcotada() !== null || this.tandaCiegaPendiente());
    readonly descargandoCapturaCiega = signal(false);
    readonly avisoCapturaCiega = signal<string | null>(null);
    readonly resultadosTandaRevelados = signal(false);
    private tandaIdRevelada: string | null = null;
    private inicioInciertoTanda: Extract<MarcaTandaCiega, { estado: 'inicio_incierto' }> | null = null;
    private static readonly MAX_ERRORES_LECTURA_TANDA = 5;
    private intervalIdPollingTanda: ReturnType<typeof setInterval> | null = null;
    private timeoutInicioPollingTanda: ReturnType<typeof setTimeout> | null = null;
    private subConsultaTanda: Subscription | null = null;
    private subPollingTanda: Subscription | null = null;
    private subCapturaCiega: Subscription | null = null;
    private pollingTandaEnCurso = false;
    private erroresLecturaTanda = 0;
    private secuenciaTanda = 0;
    private tandaIdActual?: string | null;

    // ID del intervalo de polling — para poder limpiarlo al destruir.
    private intervalIdPolling: ReturnType<typeof setInterval> | null = null;

    // Guard para evitar requests solapadas en el polling de automatización.
    private pollingCicloEnCurso = false;

    // Contador de errores 429 consecutivos en el polling de automatización.
    private errores429Ciclo = 0;

    // Plataforma seleccionada en el selector mobile de scraping.
    readonly plataformaSeleccionada = signal<string>('linkedin');

    // Modelo two-way para p-select: sincroniza con la signal plataformaSeleccionada.
    get plataformaSeleccionadaModel(): string {
        return this.plataformaSeleccionada();
    }
    set plataformaSeleccionadaModel(valor: string) {
        if (valor === 'getonbrd' && !this.getonbrdDisponible()) return;
        this.plataformaSeleccionada.set(valor);
    }

    // Opciones para el p-select mobile de plataformas de scraping.
    // Solo plataformas activas (no ofrece inactivas como ejecutables).
    // Sale del registry, usa el id interno como valor.
    get opcionesPlataforma(): Array<{ value: string; label: string }> {
        return obtenerOpcionesScrapingPlataforma(this.previsualizacion());
    }

    // Mapeo de valores del selector a etiquetas para mostrar en el overlay.
    // Derivado del registry para evitar hardcodear.
    readonly etiquetasPorPlataforma: Record<string, string> = Object.fromEntries(
        Object.values(PLATAFORMAS).map(p => [p.id, p.label])
    );

    // Pido la recarga habitual, conciliación o lectura desde bloque 1 al revelar una tanda acotada.
    readonly accionCompletada = output<void | 'conciliar-evaluacion' | 'revelar-tanda'>();

    // Evento que emite en cada tick de polling de evaluación,
    // para que el dashboard refresque ofertas en segundo plano.
    readonly evaluacionEnProgreso = output<void>();
    readonly revisionFallosSolicitada = output<void>();
    readonly estadoCiegoTandaCambio = output<boolean>();

    // Input que bloquea todas las acciones en modo demo.
    readonly modoDemo = input(false);

    ngOnInit(): void {
        if (this.modoDemo()) return;
        this.actualizarPrevisualizacion();
        this.actualizarHistorial();
        this.consultarEstadoCron();
        if (!this.sincronizarMarcaTanda()) this.rehidratarEvaluacion();
        this.rehidratarCiclo();
    }

    @HostListener('window:storage', ['$event'])
    onStorageTanda(evento: StorageEvent): void {
        if ((evento.key === CLAVE_TANDA_CIEGA_PENDIENTE || evento.key === null) && !this.modoDemo()) {
            this.sincronizarMarcaTanda();
        }
    }

    private sincronizarMarcaTanda(): boolean {
        if (this.modoDemo()) return false;
        if (this.marcaPropia) return true;
        const { marca, revision } = leerEstadoTandaCiega();
        if (revision === undefined || revision === this.revisionTandaCiega) return this.tandaCiegaPendiente();
        const inicial = this.revisionTandaCiega === undefined;
        this.revisionTandaCiega = revision;
        if (!marca && inicial) return false;
        const antesCiego = this.tandaCiegaPendiente();
        if (!antesCiego) this.bloquearSeguimientoGeneralEvaluacion();
        this.tandaCiegaPendiente.set(!!marca);
        this.secuenciaTanda++;
        this.cancelarCapturaCiegaEnVuelo();
        this.progresoTandaAcotada.set(null);
        this.tandaIdRevelada = null;
        this.resultadosTandaRevelados.set(false);
        this.avisoCapturaCiega.set(null);
        if (marca) {
            if (!antesCiego) this.estadoCiegoTandaCambio.emit(true);
            this.recuperarMarcaTanda();
        } else {
            this.recuperarControlTanda?.abort();
            this.recuperarControlTanda = null;
            this.estadoCiegoTandaCambio.emit(false);
            this.reanudarEvaluacionTrasTanda('solo-confirmacion');
        }
        return this.tandaCiegaPendiente();
    }

    private recuperarMarcaTanda(): void {
        if (this.recuperarControlTanda) return;
        const intento = new AbortController();
        this.recuperarControlTanda = intento;
        void conControlTandaCiega(soltar => {
            if (this.recuperarControlTanda === intento) this.recuperarControlTanda = null;
            const { marca, revision } = leerEstadoTandaCiega();
            if (this.destruido || intento.signal.aborted || !marca) {
                soltar();
                return;
            }
            this.asumirControlTanda(marca, soltar, revision);
            if (marca.estado === 'confirmada') {
                this.tandaIdActual = marca.tandaId;
                this.rehidratarTandaAcotada(marca.tandaId);
            } else {
                this.inicioInciertoTanda = marca;
                this.rehidratarInicioInciertoTanda(marca);
            }
        }, intento.signal).catch(() => {
            if (this.recuperarControlTanda === intento) this.recuperarControlTanda = null;
            if (!intento.signal.aborted && !this.destruido) this.informarBloqueoTanda('bloqueo entre pestañas no disponible');
        });
    }

    private asumirControlTanda(marca: MarcaTandaCiega, soltar: () => void, revision: string | null | undefined): void {
        this.marcaPropia = marca;
        this.soltarControlTanda = soltar;
        this.revisionTandaCiega = revision;
        this.controlaTandaCiega.set(true);
    }

    private liberarControlTanda(): void {
        this.soltarControlTanda?.();
        this.soltarControlTanda = null;
        this.marcaPropia = null;
        this.controlaTandaCiega.set(false);
        this.revisionTandaCiega = leerEstadoTandaCiega().revision;
    }

    private conservaMarcaTanda(): boolean {
        return !!this.marcaPropia && mismaMarcaTandaCiega(this.marcaPropia, leerMarcaTandaCiega());
    }

    ngOnDestroy(): void {
        this.destruido = true;
        this.cadenaEvaluacion = null;
        this.recuperarControlTanda?.abort();
        this.liberarControlTanda();
        this.detenerPolling();
        this.detenerPollingEvaluacion();
        this.detenerPollingTandaAcotada();
        this.cancelarReconsultaTandaEnVuelo();
        this.cancelarCapturaCiegaEnVuelo();
    }

    // Consulto el estado del cron al iniciar el componente.
    consultarEstadoCron(): void {
        this.automatizacionService.obtenerEstado().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                if (respuesta.exito) {
                    this.aplicarEstado(respuesta.datos);
                }
            },
            error: () => this.errorCron.set('No pude verificar el estado de automatización. Volvé a consultar.'),
        });
    }

    private esErrorTransitorioProgreso(error: unknown): boolean {
        const status = (error as { status?: unknown } | null)?.status;
        return status === 0 || (typeof status === 'number' && status >= 500 && status < 600);
    }

    private cancelarReintentoRehidratarEval(): void {
        if (this.timeoutRehidratarEval !== null) {
            clearTimeout(this.timeoutRehidratarEval);
            this.timeoutRehidratarEval = null;
        }
    }

    private cancelarReintentoRehidratarCiclo(): void {
        if (this.timeoutRehidratarCiclo !== null) {
            clearTimeout(this.timeoutRehidratarCiclo);
            this.timeoutRehidratarCiclo = null;
        }
    }

    private reconsultaLectura(lectura: LecturaProceso): 'pendiente' | 'consultando' | null {
        if (lectura === 'fallida') return 'pendiente';
        return lectura === 'consultando' ? lectura : null;
    }

    private invalidarEstadoEvaluacion(motivo: 'conflicto' | 'resultado-perdido'): void {
        // Una lectura iniciada antes de perder el estado no confirma disponibilidad.
        this.versionLecturaEvaluacion++;
        this.cancelarReintentoRehidratarEval();
        this.lecturaEvaluacion.set('inicial');
        this.motivoRevalidacionEvaluacion = motivo;
        this.revalidacionEvaluacion.set('pendiente');
    }

    confirmarOfertasConciliadas(): void {
        if (this.revalidacionEvaluacion() === 'conciliando') this.revalidacionEvaluacion.set(null);
    }

    private bloqueoCiegoLocal(): boolean {
        return this.sincronizarMarcaTanda() || this.ejecutandoTandaAcotada();
    }

    // Invalida lecturas, reintentos y avisos del seguimiento general de evaluación al entrar en modo ciego (#171).
    private bloquearSeguimientoGeneralEvaluacion(): void {
        this.versionLecturaEvaluacion++;
        if (this.revalidacionEvaluacion() === 'consultando') this.revalidacionEvaluacion.set('pendiente');
        if (this.lecturaEvaluacion() === 'consultando') {
            this.invalidarEstadoEvaluacion('conflicto');
        } else if (this.evaluando() || this.enviandoSolicitudEvaluacion()) {
            this.lecturaEvaluacion.set('inicial');
        }
        this.cancelarReintentoRehidratarEval();
        this.detenerPollingEvaluacion();
        this.cadenaEvaluacion = null;
        this.evaluando.set(false);
        this.progresoEvaluacion.set(null);
        this.avisoRedEvaluacion.set(null);
    }

    private reanudarEvaluacionTrasTanda(modo: 'automatico' | 'solo-confirmacion'): void {
        // Un GET anterior al cierre del POST podría confirmar inactividad demasiado pronto.
        if (this.enviandoSolicitudEvaluacion()) return;
        if (this.revalidacionEvaluacion() === 'pendiente') {
            this.revalidacionEvaluacion.set('consultando');
            this.rehidratarEvaluacion(0, 'disponibilidad');
        } else if (this.lecturaEvaluacion() !== 'confirmada') {
            this.rehidratarEvaluacion(0, modo);
        }
    }

    consultarDisponibilidadEvaluacion(): void {
        if (this.bloqueoCiegoLocal() || this.reconsultaEvaluacion() !== 'pendiente' || this.busquedaOcupada()) return;
        const soloDisponibilidad = this.revalidacionEvaluacion() === 'pendiente';
        if (soloDisponibilidad) this.revalidacionEvaluacion.set('consultando');
        this.rehidratarEvaluacion(0, soloDisponibilidad ? 'disponibilidad' : 'manual');
    }

    consultarEstadoCiclo(): void {
        if (this.reconsultaCiclo() !== 'pendiente' || this.busquedaOcupada()) return;
        this.rehidratarCiclo(0, true);
    }

    // Solo al recuperar la lectura inicial puedo retomar un seguimiento activo.
    private rehidratarEvaluacion(intento = 0, modo: 'automatico' | 'manual' | 'disponibilidad' | 'solo-confirmacion' = 'automatico'): void {
        if (this.bloqueoCiegoLocal()) return;
        this.lecturaEvaluacion.set(modo === 'manual' ? 'consultando' : 'inicial');
        this.cancelarReintentoRehidratarEval();
        const version = ++this.versionLecturaEvaluacion;
        this.evaluacionService.obtenerProgreso().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                if (this.bloqueoCiegoLocal() || version !== this.versionLecturaEvaluacion) return;
                const activo = respuesta.datos?.activo;
                const confirmado = respuesta.exito && typeof activo === 'boolean';
                if (modo === 'disponibilidad') {
                    if (confirmado && activo === false) {
                        this.lecturaEvaluacion.set('confirmada');
                        this.errorEvaluacion.set(null);
                        if (this.motivoRevalidacionEvaluacion === 'resultado-perdido') {
                            this.revalidacionEvaluacion.set('conciliando');
                            this.accionCompletada.emit('conciliar-evaluacion');
                        } else {
                            this.revalidacionEvaluacion.set(null);
                        }
                    } else {
                        this.revalidacionEvaluacion.set('pendiente');
                        if (confirmado) this.errorEvaluacion.set('La evaluación sigue en curso. Esperá a que termine y consultá de nuevo.');
                    }
                    return;
                }

                this.lecturaEvaluacion.set(confirmado ? 'confirmada' : 'fallida');
                this.avisoRedEvaluacion.set(null);
                if (!confirmado) return;
                if (modo === 'manual') this.errorEvaluacion.set(null);
                if (activo) {
                    this.evaluando.set(true);
                    this.progresoEvaluacion.set(respuesta.datos);
                    this.iniciarPollingEvaluacion();
                } else if (modo === 'solo-confirmacion') {
                    this.evaluando.set(false);
                } else if (respuesta.datos.estado === 'error' && respuesta.datos.mensaje_error?.toLowerCase().includes('reinicio')) {
                    this.evaluando.set(false);
                    this.progresoEvaluacion.set(respuesta.datos);
                    const detalle = respuesta.datos.mensaje_error || 'La evaluación previa fue interrumpida por reinicio del servidor. Podés continuar o reintentar.';
                    this.errorEvaluacion.set(detalle);
                    this.mensajes.add({
                        severity: 'warn',
                        summary: 'Evaluación interrumpida',
                        detail: detalle,
                        life: 5000,
                    });
                } else if (respuesta.datos.estado === 'error' || respuesta.datos.errores > 0) {
                    this.finalizarSeguimientoEvaluacion(respuesta.datos);
                }
            },
            error: (error) => {
                if (this.destruido || this.bloqueoCiegoLocal() || version !== this.versionLecturaEvaluacion) return;
                if (modo === 'disponibilidad') this.revalidacionEvaluacion.set('pendiente');
                if (modo === 'automatico' && !this.evaluando() && this.esErrorTransitorioProgreso(error)
                    && intento < PanelControl.MAX_REINTENTOS_REHIDRATACION) {
                    this.timeoutRehidratarEval = setTimeout(() => {
                        this.timeoutRehidratarEval = null;
                        if (this.destruido || this.bloqueoCiegoLocal() || version !== this.versionLecturaEvaluacion) return;
                        if (this.evaluando()) this.lecturaEvaluacion.set('fallida');
                        else this.rehidratarEvaluacion(intento + 1);
                    }, PanelControl.ESPERA_REHIDRATACION_MS);
                    return;
                }
                if (modo !== 'disponibilidad') this.lecturaEvaluacion.set('fallida');
                if (!this.evaluando() && error?.status === 401) {
                    this.errorEvaluacion.set('Tu sesión expiró o falta un token válido. Volvé a iniciar sesión para consultar el progreso de evaluación.');
                }
            },
        });
    }

    // Rehidrato el estado de un ciclo de automatización en curso al montar el componente.
    // Si el backend reporta activo === true, restauro las signals locales y
    // reanudo el polling para que la UI refleje el progreso real.
    private rehidratarCiclo(intento = 0, manual = false, cicloEsperado?: string): void {
        this.lecturaCiclo.set(manual ? 'consultando' : 'inicial');
        this.cancelarReintentoRehidratarCiclo();
        const version = ++this.versionLecturaCiclo;
        this.automatizacionService.obtenerProgreso().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                if (version !== this.versionLecturaCiclo) return;
                const confirmado = respuesta.exito && typeof respuesta.datos?.activo === 'boolean';
                this.lecturaCiclo.set(confirmado ? 'confirmada' : 'fallida');
                if (confirmado && respuesta.datos.activo && (!cicloEsperado || respuesta.datos.cicloId === cicloEsperado)) {
                    this.ejecutandoCiclo.set(true);
                    this.mostrarOverlayCiclo.set(true);
                    this.cicloId = respuesta.datos.cicloId;
                    this.progresoCiclo.set(respuesta.datos);
                    this.configuracionCiclo.set(respuesta.datos.configuracion ?? []);
                    this.iniciarPolling();
                } else if (cicloEsperado) {
                    this.cerrarSeguimientoCiclo();
                }
            },
            error: (error) => {
                if (this.destruido || version !== this.versionLecturaCiclo) return;
                if (cicloEsperado) this.cerrarSeguimientoCiclo();
                if (!cicloEsperado && !manual && !this.ejecutandoCiclo() && this.esErrorTransitorioProgreso(error)
                    && intento < PanelControl.MAX_REINTENTOS_REHIDRATACION) {
                    this.timeoutRehidratarCiclo = setTimeout(() => {
                        if (this.destruido || version !== this.versionLecturaCiclo) return;
                        this.timeoutRehidratarCiclo = null;
                        if (this.ejecutandoCiclo()) this.lecturaCiclo.set('fallida');
                        else this.rehidratarCiclo(intento + 1);
                    }, PanelControl.ESPERA_REHIDRATACION_MS);
                    return;
                }
                this.lecturaCiclo.set('fallida');
            },
        });
    }

    private cerrarSeguimientoCiclo(): void {
        if (this.lecturaCiclo() !== 'confirmada') this.lecturaCiclo.set('fallida');
        this.ejecutandoCiclo.set(false);
        this.mostrarOverlayCiclo.set(false);
        this.progresoCiclo.set(null);
    }

    // Inicia el polling al endpoint de progreso (cada 2 segundos).
    private iniciarPolling(): void {
        this.detenerPolling(); // Evito duplicados.
        this.errores429Ciclo = 0;
        this.intervalIdPolling = setInterval(() => {
            // Guard: si la request anterior todavía no terminó, salteo este tick.
            if (this.pollingCicloEnCurso) {
                return;
            }
            this.pollingCicloEnCurso = true;
            this.automatizacionService.obtenerProgreso().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
                next: (respuesta) => {
                    this.pollingCicloEnCurso = false;
                    this.errores429Ciclo = 0;
                    if (!respuesta.exito) return;
                    const recibido = respuesta.datos;
                    const reemplazado = !!(this.cicloId || recibido?.cicloId) && recibido?.cicloId !== this.cicloId;
                    const datos = reemplazado
                        ? { activo: false, pasos: [], porcentaje: 0, error: 'Progreso de evaluación no verificable.' }
                        : recibido;
                    if (!datos) return;
                    this.progresoCiclo.set(datos);
                    if (datos.configuracion) this.configuracionCiclo.set(datos.configuracion);
                    if (!datos.activo && (this.cicloId || datos.porcentaje >= 100 || datos.error)) {
                        this.detenerPolling();
                        this.consultarEstadoCron();
                        this.actualizarHistorial();
                        this.ejecutandoCiclo.set(false);
                        const soloExtraccion = datos.soloExtraccion === true;
                        const lote = soloExtraccion ? null : this.evaluacionCiclo();
                        const cancelado = !soloExtraccion && lote?.estado === 'cancelado';
                        const indeterminado = !soloExtraccion && !!this.cicloId && !!this.etapaEvaluacionCiclo() && !lote;
                        const noInicio = !!this.cicloId && datos.pasos.length === 0;
                        const parcial = datos.estado === 'parcial';
                        const fallo = !!datos.error || noInicio || indeterminado || datos.estado === 'error' || lote?.estado === 'error'
                            || datos.pasos.some(paso => paso.estado === 'error');
                        const omitidas = datos.pasos.filter(paso => paso.estado === 'omitida');
                        const detalleOmisiones = omitidas.map(paso => `${paso.label}: ${paso.motivo || 'Consulta incompatible con la fuente.'}`).join(' ');
                        setTimeout(() => {
                            if (this.destruido || this.progresoCiclo() !== datos) return;
                            this.mostrarOverlayCiclo.set(false);
                            this.progresoCiclo.set(null);
                            this.mensajes.add({
                                severity: cancelado || parcial ? 'warn' : fallo ? 'error' : omitidas.length ? 'warn' : 'success',
                                summary: soloExtraccion
                                    ? (parcial ? 'Extracción con resultados parciales' : fallo ? 'Extracción con errores' : omitidas.length ? 'Extracción con omisiones' : 'Extracción completada')
                                    : (cancelado ? 'Evaluación cancelada' : parcial ? 'Ciclo con resultados parciales'
                                        : fallo ? 'Ciclo con errores' : omitidas.length ? 'Ciclo con omisiones' : 'Ciclo completo'),
                                detail: (datos.error || (noInicio ? (soloExtraccion ? 'No pude confirmar que la extracción haya iniciado.' : 'No pude confirmar que el ciclo haya iniciado.')
                                    : indeterminado ? 'Progreso de evaluación no verificable.'
                                    : cancelado ? 'Conservo los resultados parciales del ciclo.'
                                    : fallo ? (soloExtraccion ? 'La extracción terminó con errores. Conservo los resultados parciales.' : 'El ciclo terminó con errores. Conservo los resultados parciales en el resumen del ciclo.')
                                    : omitidas.length ? (soloExtraccion ? 'Finalicé las fuentes compatibles.' : 'Finalicé las fuentes compatibles y la evaluación.')
                                    : (soloExtraccion ? 'Extracción y guardado finalizados.' : 'Scraping y evaluación finalizados.')))
                                    + (omitidas.length ? ` Fuentes omitidas: ${detalleOmisiones}` : ''),
                                life: 5000
                            });
                            if (!reemplazado && !noInicio) this.accionCompletada.emit();
                        }, 1200);
                    }
                },
                error: (error) => {
                    this.pollingCicloEnCurso = false;
                    if (error?.status === 401) {
                        this.detenerPolling();
                        this.ejecutandoCiclo.set(false);
                        this.mostrarOverlayCiclo.set(false);
                        this.errorEvaluacion.set('Tu sesión expiró o falta un token válido. Volvé a iniciar sesión para consultar el ciclo.');
                        return;
                    }
                    if (error?.status === 429) {
                        this.errores429Ciclo++;
                        if (this.errores429Ciclo >= PanelControl.MAX_ERRORES_429) {
                            // Demasiados 429 seguidos: detengo el polling para no agravar la situación.
                            console.warn('[Polling ciclo] Demasiados errores 429 seguidos, deteniendo polling.');
                            this.detenerPolling();
                        }
                    }
                    // Para otros errores de red, continúo el polling silenciosamente.
                }
            });
        }, 2000);
    }

    // Limpia el intervalo de polling.
    private detenerPolling(): void {
        if (this.timeoutRehidratarCiclo !== null && !this.destruido) this.lecturaCiclo.set('fallida');
        this.cancelarReintentoRehidratarCiclo();
        if (this.intervalIdPolling !== null) {
            clearInterval(this.intervalIdPolling);
            this.intervalIdPolling = null;
        }
        this.pollingCicloEnCurso = false;
        this.errores429Ciclo = 0;
    }

    // Inicia el polling al endpoint de progreso de evaluación (cada 2 segundos).
    private iniciarPollingEvaluacion(): void {
        this.detenerPollingEvaluacion();
        const version = this.versionPollingEvaluacion;
        this.errores429Eval = 0;
        this.erroresRedEval = 0;
        this.avisoRedEvaluacion.set(null);
        this.intervalIdPollingEval = setInterval(() => {
            // Guard: si la request anterior todavía no terminó o se activó el modo ciego, salteo este tick.
            if (this.bloqueoCiegoLocal() || version !== this.versionPollingEvaluacion || this.pollingEvalEnCurso) {
                return;
            }
            this.pollingEvalEnCurso = true;
            this.evaluacionService.obtenerProgreso().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
                next: (respuesta) => {
                    if (this.bloqueoCiegoLocal() || version !== this.versionPollingEvaluacion) return;
                    this.pollingEvalEnCurso = false;
                    this.errores429Eval = 0;
                    this.erroresRedEval = 0;
                    this.avisoRedEvaluacion.set(null);
                    if (respuesta.exito) {
                        const datos = respuesta.datos;
                        const cadena = this.cadenaEvaluacion;
                        const esperada = cadena ? cadena.ejecucionIdActual : this.ejecucionIdActiva;
                        const identidadDivergente = Boolean(
                            esperada && (
                                (datos.ejecucion_id !== undefined && datos.ejecucion_id !== null && datos.ejecucion_id !== esperada)
                                || (cadena?.identidadConfirmada && datos.ejecucion_id !== esperada)
                            )
                        );
                        if (identidadDivergente) {
                            this.detenerPollingEvaluacion();
                            this.cadenaEvaluacion = null;
                            this.invalidarEstadoEvaluacion('resultado-perdido');
                            this.finalizarSeguimientoEvaluacion({
                                activo: false,
                                estado: 'error',
                                total: cadena ? cadena.totalGlobal : (this.progresoEvaluacion()?.total ?? 0),
                                procesadas: cadena ? cadena.procesadasPrevias : 0,
                                evaluadas: cadena ? cadena.evaluadasPrevias : 0,
                                aprobadas: cadena ? cadena.aprobadasPrevias : 0,
                                rechazadas: cadena ? cadena.rechazadasPrevias : 0,
                                errores: cadena ? cadena.erroresPrevios : 0,
                                pendientes: cadena ? Math.max(0, cadena.totalGlobal - cadena.evaluadasPrevias) : 0,
                                porcentaje: cadena && cadena.totalGlobal > 0 ? Math.round((cadena.procesadasPrevias / cadena.totalGlobal) * 100) : 0,
                                mensaje_error: 'El progreso reportado corresponde a otra evaluación y no al grupo en curso. Detuve el encadenamiento; consultá el estado antes de continuar.',
                                corte_global: true,
                            });
                            return;
                        }
                        const progresoVisible = cadena ? this.proyectarProgresoCadena(datos, cadena) : datos;
                        this.progresoEvaluacion.set(progresoVisible);
                        // Emito evento para que el dashboard refresque ofertas en segundo plano.
                        this.evaluacionEnProgreso.emit();
                        // Si el backend terminó este grupo, evalúo si encadenar el siguiente o cerrar la operación.
                        if (!datos.activo) {
                            if (cadena) {
                                this.procesarCierreLoteCadena(datos, cadena);
                            } else {
                                this.finalizarSeguimientoEvaluacion(datos);
                            }
                        }
                    }
                },
                error: (error) => {
                    if (this.bloqueoCiegoLocal() || version !== this.versionPollingEvaluacion) return;
                    this.pollingEvalEnCurso = false;
                    if (error?.status === 401) {
                        this.detenerPollingEvaluacion();
                        this.cadenaEvaluacion = null;
                        this.evaluando.set(false);
                        this.avisoRedEvaluacion.set(null);
                        this.errorEvaluacion.set('Tu sesión expiró o falta un token válido. Volvé a iniciar sesión para consultar el progreso de evaluación.');
                        return;
                    }
                    if (error?.status === 429) {
                        this.errores429Eval++;
                        if (this.errores429Eval >= PanelControl.MAX_ERRORES_429) {
                            // Demasiados 429 seguidos: detengo el polling para no agravar la situación.
                            console.warn('[Polling evaluación] Demasiados errores 429 seguidos, deteniendo polling.');
                            this.detenerPollingEvaluacion();
                            this.cadenaEvaluacion = null;
                            this.invalidarEstadoEvaluacion('resultado-perdido');
                            this.evaluando.set(false);
                            this.errorEvaluacion.set('No pude confirmar cómo terminó la evaluación por el límite de consultas. Esperá un momento y consultá el estado antes de volver a seleccionar.');
                        }
                        return;
                    }
                    if (this.esErrorTransitorioProgreso(error)) {
                        this.erroresRedEval++;
                        if (this.erroresRedEval >= PanelControl.MAX_ERRORES_RED_AVISO) {
                            this.avisoRedEvaluacion.set('Sin conexión temporal con el servidor. Sigo consultando el progreso sin reiniciar la evaluación.');
                        }
                    }
                }
            });
        }, 2000);
    }

    // Distingo el cierre del proceso de la persistencia exitosa de todos los resultados.
    private finalizarSeguimientoEvaluacion(p: ProgresoEvaluacion): void {
        if (this.bloqueoCiegoLocal()) {
            this.detenerPollingEvaluacion();
            this.ejecucionIdActiva = null;
            this.evaluando.set(false);
            this.progresoEvaluacion.set(null);
            return;
        }
        this.detenerPollingEvaluacion();
        this.ejecucionIdActiva = null;
        this.evaluando.set(false);
        this.progresoEvaluacion.set(p);
        const esInterrumpido = !!p.mensaje_error?.toLowerCase().includes('reinicio');
        const fallo = esInterrumpido || p.estado === 'error' || p.errores > 0;
        const cancelada = !fallo && (p.estado === 'cancelado' || (p.estado !== 'completado' && p.evaluadas < p.total));
        const pendientes = p.pendientes ?? Math.max(0, p.total - p.evaluadas);
        const pendientesDelLote = `${pendientes} pendiente(s) del lote`;
        const conteos = `${p.evaluadas} resultado(s) actualizado(s), ${pendientesDelLote}`;

        let summary: string;
        let detalle: string;
        let severity: 'error' | 'info' | 'success' | 'warn';

        if (esInterrumpido) {
            summary = 'Evaluación interrumpida';
            detalle = p.mensaje_error || 'La evaluación previa fue interrumpida por reinicio del servidor. Podés continuar o reintentar.';
            severity = 'warn';
        } else if (fallo) {
            summary = 'Error en evaluación';
            detalle = `${p.mensaje_error || 'La evaluación terminó con errores.'} ${conteos}. Conservo el último resultado válido cuando existe.`;
            severity = 'error';
        } else if (cancelada) {
            summary = 'Evaluación cancelada';
            detalle = `Evaluación cancelada: ${conteos}.`;
            severity = 'info';
        } else {
            summary = 'Evaluación completada';
            detalle = `${p.aprobadas} aprobadas, ${p.rechazadas} rechazadas de ${p.total}${pendientes > 0 ? ` · ${pendientesDelLote}` : ''}`;
            severity = 'success';
        }

        this.errorEvaluacion.set(fallo ? detalle : null);
        this.mensajes.add({
            severity,
            summary,
            detail: detalle,
            life: 5000,
        });
        // Refresco también los resultados parciales; no certifico todas las ofertas como nuevas.
        this.accionCompletada.emit();
        if (!fallo && !cancelada) setTimeout(() => {
            if (!this.destruido && this.progresoEvaluacion() === p) this.progresoEvaluacion.set(null);
        }, 1500);
    }

    private cancelarReintentoCadena(): void {
        if (this.timeoutReintentoCadena !== null) {
            clearTimeout(this.timeoutReintentoCadena);
            this.timeoutReintentoCadena = null;
        }
    }

    private calcularEspera429Ms(error: { headers?: { get?: (nombre: string) => string | null } }): number {
        const crudo = error?.headers?.get?.('Retry-After') ?? error?.headers?.get?.('RateLimit-Reset');
        const segundos = crudo ? Number(crudo) : NaN;
        if (Number.isFinite(segundos) && segundos > 0) {
            return Math.min(120_000, Math.max(1000, Math.ceil(segundos * 1000) + 500));
        }
        return PanelControl.ESPERA_REINTENTO_CADENA_429_MS;
    }

    private generarEjecucionId(indice = 0): string {
        const aleatorio = Math.random().toString(36).slice(2, 10);
        return `lote-${Date.now().toString(36)}-${indice}-${aleatorio}`;
    }

    private conciliarInicioGrupoAmbiguo(
        cadena: NonNullable<PanelControl['cadenaEvaluacion']>,
        ejecucionId: string,
        revision: string | null | undefined
    ): void {
        this.evaluacionService.obtenerProgreso().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                if (this.destruido || this.bloqueoCiegoLocal() || revision !== this.revisionTandaCiega) return;
                const datos = respuesta?.datos;
                if (respuesta?.exito && datos?.ejecucion_id === ejecucionId) {
                    cadena.identidadConfirmada = true;
                    this.versionLecturaEvaluacion++;
                    this.lecturaEvaluacion.set('confirmada');
                    this.avisoRedEvaluacion.set(null);
                    this.progresoEvaluacion.set(this.proyectarProgresoCadena(datos, cadena));
                    if (datos.activo) {
                        this.iniciarPollingEvaluacion();
                    } else {
                        this.procesarCierreLoteCadena(datos, cadena);
                    }
                    return;
                }
                this.detenerSinConfirmarGrupo(cadena);
            },
            error: () => {
                if (this.destruido || this.bloqueoCiegoLocal() || revision !== this.revisionTandaCiega) return;
                this.detenerSinConfirmarGrupo(cadena);
            },
        });
    }

    private detenerSinConfirmarGrupo(cadena: NonNullable<PanelControl['cadenaEvaluacion']>): void {
        const numeroGrupo = cadena.indiceActual + 1;
        const totalGrupos = cadena.lotes.length;
        const enGrupoActual = cadena.lotes[cadena.indiceActual].length;
        const restantesPosteriores = cadena.lotes.slice(cadena.indiceActual + 1).reduce((suma, lote) => suma + lote.length, 0);
        this.cadenaEvaluacion = null;
        this.invalidarEstadoEvaluacion('resultado-perdido');
        const detallePosteriores = restantesPosteriores > 0
            ? ` Quedaron ${restantesPosteriores} oferta(s) de grupos posteriores sin iniciar.`
            : '';
        this.finalizarSeguimientoEvaluacion({
            activo: false,
            estado: 'error',
            total: cadena.totalGlobal,
            procesadas: cadena.procesadasPrevias,
            evaluadas: cadena.evaluadasPrevias,
            aprobadas: cadena.aprobadasPrevias,
            rechazadas: cadena.rechazadasPrevias,
            errores: cadena.erroresPrevios,
            pendientes: Math.max(0, cadena.totalGlobal - cadena.evaluadasPrevias),
            porcentaje: cadena.totalGlobal > 0 ? Math.round((cadena.procesadasPrevias / cadena.totalGlobal) * 100) : 0,
            mensaje_error: `El inicio del grupo ${numeroGrupo}/${totalGrupos} (${enGrupoActual} ofertas) quedó sin confirmar. No reintenté para evitar evaluaciones duplicadas.${detallePosteriores} Consultá el estado antes de volver a ejecutar.`,
            corte_global: true,
        });
    }

    // Detener o reiniciar el sondeo invalida las respuestas que quedaron en vuelo.
    private detenerPollingEvaluacion(): void {
        this.versionPollingEvaluacion++;
        this.cancelarReintentoRehidratarEval();
        this.cancelarReintentoCadena();
        if (this.intervalIdPollingEval !== null) {
            clearInterval(this.intervalIdPollingEval);
            this.intervalIdPollingEval = null;
        }
        this.pollingEvalEnCurso = false;
        this.errores429Eval = 0;
        this.erroresRedEval = 0;
        this.avisoRedEvaluacion.set(null);
    }

    // Inicia la tanda acotada de Computrabajo (1 término, pág. 1, máx. 5 altas nuevas, tope previo en servidor).
    // Alineado con prepararTandaAcotada: habilita el envío si Computrabajo está activa y existe al menos un
    // término utilizable en consultasEfectivas, sin relajar la validación de scraping general.
    ejecutarTandaAcotada(): void {
        if (this.sincronizarMarcaTanda() || this.tandaPendienteConciliar() || this.busquedaOcupada()) return;
        const revision = this.revisionTandaCiega;
        this.actualizarPrevisualizacion(() => {
            const resumen = this.previsualizacion().find(item => item.plataforma === 'computrabajo');
            if (!resumen) {
                this.errorPrevisualizacion.set('No pude confirmar la disponibilidad de Computrabajo. No inicié la tanda acotada.');
                return;
            }
            const tieneTerminoValido = Array.isArray(resumen.consultasEfectivas)
                && resumen.consultasEfectivas.some(consulta => typeof consulta === 'string' && consulta.trim().length > 0);
            if (!resumen.habilitada || (!resumen.ejecutable && !tieneTerminoValido)) {
                this.errorPrevisualizacion.set(`${resumen.nombre} no está disponible. ${resumen.advertencias.join(' ')}`);
                return;
            }
            if (this.sincronizarMarcaTanda() || revision !== this.revisionTandaCiega) return;
            void conControlTandaCiega(soltar => {
                if (this.destruido || this.sincronizarMarcaTanda() || revision !== this.revisionTandaCiega || this.busquedaOcupada()) {
                    soltar();
                    return;
                }
                this.iniciarTandaAcotada(soltar);
            }).catch(() => {
                if (!this.destruido) this.informarBloqueoTanda('bloqueo entre pestañas no disponible');
            });
        });
    }

    private restaurarTrasRechazoDefinitivoTanda(estadoPrevio: {
        progresoTanda: ProgresoTandaAcotada | null;
        resultadosRevelados: boolean;
        tandaIdRevelada: string | null;
        avisoCaptura: string | null;
        tandaIdActual: string | null | undefined;
    }): void {
        if (!this.liberarMarcaPropia()) return;
        this.progresoTandaAcotada.set(estadoPrevio.progresoTanda);
        this.resultadosTandaRevelados.set(estadoPrevio.resultadosRevelados);
        this.tandaIdRevelada = estadoPrevio.tandaIdRevelada;
        this.avisoCapturaCiega.set(estadoPrevio.avisoCaptura);
        this.tandaIdActual = estadoPrevio.tandaIdActual;
        this.estadoCiegoTandaCambio.emit(false);
        this.reanudarEvaluacionTrasTanda('automatico');
    }

    private informarBloqueoTanda(motivo: string): void {
        const detalle = `No pude guardar o verificar la marca local de modo ciego (${motivo}). La tanda no se puede iniciar o revelar sin esa protección.`;
        this.errorTandaAcotada.set(detalle);
        this.mensajes.add({ severity: 'error', summary: 'Tanda acotada bloqueada', detail: detalle, life: 6000 });
    }

    private liberarMarcaPropia(): boolean {
        if (!this.marcaPropia || !limpiarTandaCiegaPendiente(this.marcaPropia)) return false;
        this.liberarControlTanda();
        this.inicioInciertoTanda = null;
        this.tandaCiegaPendiente.set(false);
        return true;
    }

    private confirmarMarcaTanda(tandaId: string): boolean {
        if (!this.marcaPropia || !guardarTandaCiegaPendiente(tandaId, this.marcaPropia)) {
            this.ejecutandoTandaAcotada.set(false);
            this.mostrarOverlayTandaAcotada.set(false);
            this.reconsultaTandaAcotada.set('disponible');
            this.informarBloqueoTanda('almacenamiento no disponible');
            return false;
        }
        this.marcaPropia = { estado: 'confirmada', tandaId };
        this.tandaIdActual = tandaId;
        this.inicioInciertoTanda = null;
        return true;
    }

    private iniciarTandaAcotada(soltar: () => void): void {
        const marcaIncierto = guardarInicioInciertoTandaCiega();
        if (!marcaIncierto) {
            soltar();
            this.informarBloqueoTanda('almacenamiento no disponible');
            return;
        }
        this.asumirControlTanda(marcaIncierto, soltar, leerEstadoTandaCiega().revision);
        const estadoPrevio = {
            progresoTanda: this.progresoTandaAcotada(),
            resultadosRevelados: this.resultadosTandaRevelados(),
            tandaIdRevelada: this.tandaIdRevelada,
            avisoCaptura: this.avisoCapturaCiega(),
            tandaIdActual: this.tandaIdActual,
        };
        this.detenerPollingTandaAcotada();
        this.cancelarReconsultaTandaEnVuelo();
        this.cancelarCapturaCiegaEnVuelo();
        this.bloquearSeguimientoGeneralEvaluacion();
        this.secuenciaTanda += 1;
        const seqInicio = this.secuenciaTanda;
        this.inicioInciertoTanda = marcaIncierto;
        this.progresoTandaAcotada.set(null);
        this.errorTandaAcotada.set(null);
        this.reconsultaTandaAcotada.set(null);
        this.avisoCapturaCiega.set(null);
        this.resultadosTandaRevelados.set(false);
        this.tandaIdRevelada = null;
        this.erroresLecturaTanda = 0;
        this.tandaCiegaPendiente.set(true);
        this.estadoCiegoTandaCambio.emit(true);
        this.ejecutandoTandaAcotada.set(true);
        this.mostrarOverlayTandaAcotada.set(true);
        this.tandaIdActual = undefined;
        this.automatizacionService.ejecutarTandaAcotada({ solicitudId: marcaIncierto.solicitudId })
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: (respuesta) => {
                    if (this.destruido || seqInicio !== this.secuenciaTanda || !this.conservaMarcaTanda()) return;
                    if (!respuesta.exito || !respuesta.datos?.tandaId) {
                        this.detenerPollingTandaAcotada();
                        this.ejecutandoTandaAcotada.set(false);
                        this.mostrarOverlayTandaAcotada.set(false);
                        this.restaurarTrasRechazoDefinitivoTanda(estadoPrevio);
                        this.errorTandaAcotada.set(respuesta.error || 'No se pudo iniciar la tanda acotada de Computrabajo.');
                        return;
                    }
                    if (!this.confirmarMarcaTanda(respuesta.datos.tandaId)) return;
                    this.progresoTandaAcotada.set(respuesta.datos);
                    this.timeoutInicioPollingTanda = setTimeout(() => {
                        this.timeoutInicioPollingTanda = null;
                        if (!this.destruido && seqInicio === this.secuenciaTanda && this.ejecutandoTandaAcotada()) {
                            this.iniciarPollingTandaAcotada();
                        }
                    }, 400);
                },
                error: (error) => {
                    if (this.destruido || seqInicio !== this.secuenciaTanda || !this.conservaMarcaTanda()) return;
                    this.detenerPollingTandaAcotada();
                    this.ejecutandoTandaAcotada.set(false);
                    this.mostrarOverlayTandaAcotada.set(false);
                    this.progresoTandaAcotada.set(null);
                    const status = error?.status;
                    const cuerpoError = error?.error && typeof error.error === 'object' ? error.error : null;
                    const tandaConflictiva = typeof cuerpoError?.tandaId === 'string' && cuerpoError.tandaId
                        ? cuerpoError.tandaId
                        : null;
                    const rechazoPreparacionApi = cuerpoError?.exito === false && cuerpoError?.tandaIniciada === false;
                    const rechazoPrevioDefinitivo = (
                        status === 400
                        || status === 401
                        || status === 403
                        || status === 429
                        || (status === 409 && !tandaConflictiva)
                        || (status >= 500 && status < 600 && rechazoPreparacionApi)
                    );
                    if (status === 409 && tandaConflictiva) {
                        if (!this.confirmarMarcaTanda(tandaConflictiva)) return;
                        this.reconsultaTandaAcotada.set('disponible');
                    } else if (rechazoPrevioDefinitivo) {
                        this.restaurarTrasRechazoDefinitivoTanda(estadoPrevio);
                    } else {
                        // Respuesta 202 perdida o corte de red/proxy 5xx sin tandaIniciada:false: conservo inicio_incierto y modo ciego para conciliar por GET sin repetir POST.
                        this.reconsultaTandaAcotada.set('disponible');
                    }
                    const detalle = status === 409
                        ? (cuerpoError?.error || 'Ya hay una tanda acotada, ciclo o evaluación en curso.')
                        : !rechazoPrevioDefinitivo
                            ? 'No recibí confirmación del inicio de la tanda acotada (posible pérdida de la respuesta 202). El tablero permanece oculto en modo ciego; usá «Consultar estado de tanda acotada» para conciliar sin volver a iniciarla.'
                            : (cuerpoError?.error || 'No se pudo iniciar la tanda acotada de Computrabajo.');
                    this.errorTandaAcotada.set(detalle);
                    this.mensajes.add({
                        severity: status === 409 ? 'warn' : 'error',
                        summary: status === 409 ? 'Proceso ya en curso' : !rechazoPrevioDefinitivo ? 'Inicio de tanda no confirmado' : 'Tanda acotada bloqueada',
                        detail: detalle,
                        life: 5000,
                    });
                },
            });
    }

    // Concilia un inicio incierto (respuesta 202 perdida) por coincidencia exacta de solicitudId en GET, sin repetir POST ni atribuir otra tanda (#171).
    private conciliarInicioInciertoTanda(
        datos: ProgresoTandaAcotada,
        marca: Extract<MarcaTandaCiega, { estado: 'inicio_incierto' }>
    ): void {
        const coincideSolicitud = Boolean(datos.tandaId && datos.solicitudId && datos.solicitudId === marca.solicitudId);

        if (!coincideSolicitud || !datos.tandaId) {
            this.ejecutandoTandaAcotada.set(false);
            this.mostrarOverlayTandaAcotada.set(false);
            this.progresoTandaAcotada.set(null);
            this.reconsultaTandaAcotada.set('disponible');
            this.errorTandaAcotada.set(
                !datos.tandaId
                    ? 'No se confirmó ninguna tanda acotada activa ni registrada para este inicio incierto. El tablero sigue oculto en modo ciego hasta que concilies o elijas revelarlo.'
                    : 'El servidor informa una tanda distinta a este intento (solicitud no coincidente); no se la atribuyo ni habilito su descarga. El tablero sigue oculto en modo ciego hasta que concilies o elijas revelarlo.'
            );
            return;
        }

        if (!this.confirmarMarcaTanda(datos.tandaId)) return;
        this.errorTandaAcotada.set(null);
        this.reconsultaTandaAcotada.set(null);
        this.resultadosTandaRevelados.set(false);
        this.progresoTandaAcotada.set(datos);
        if (datos.activo) {
            this.ejecutandoTandaAcotada.set(true);
            this.mostrarOverlayTandaAcotada.set(true);
            this.iniciarPollingTandaAcotada();
        } else {
            this.ejecutandoTandaAcotada.set(false);
            this.mostrarOverlayTandaAcotada.set(false);
        }
    }

    private rehidratarInicioInciertoTanda(marca: Extract<MarcaTandaCiega, { estado: 'inicio_incierto' }>): void {
        const seqOrigen = this.secuenciaTanda;
        this.cancelarReconsultaTandaEnVuelo();
        this.reconsultaTandaAcotada.set('consultando');
        this.subConsultaTanda = this.automatizacionService.obtenerProgresoTandaAcotada()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: (respuesta) => {
                    this.subConsultaTanda = null;
                    if (this.destruido || seqOrigen !== this.secuenciaTanda || !this.inicioInciertoTanda || !this.conservaMarcaTanda()) return;
                    if (!respuesta.exito || !respuesta.datos) {
                        this.reconsultaTandaAcotada.set('disponible');
                        this.errorTandaAcotada.set('No pude conciliar el inicio incierto de la tanda acotada. Reintentá la consulta sin volver a iniciarla.');
                        return;
                    }
                    this.conciliarInicioInciertoTanda(respuesta.datos, marca);
                },
                error: (error) => {
                    this.subConsultaTanda = null;
                    if (this.destruido || seqOrigen !== this.secuenciaTanda || !this.inicioInciertoTanda || !this.conservaMarcaTanda()) return;
                    if (error?.status === 401) {
                        this.reconsultaTandaAcotada.set(null);
                        this.errorTandaAcotada.set('Tu sesión expiró al conciliar el inicio incierto de la tanda acotada.');
                        return;
                    }
                    this.reconsultaTandaAcotada.set('disponible');
                    this.errorTandaAcotada.set('No pude conciliar el inicio incierto de la tanda acotada. Usá «Consultar estado de tanda acotada» sin volver a iniciarla.');
                },
            });
    }

    // Rehidrata una tanda acotada pendiente de revelar tras recarga o navegación sin repetir POST ni exponer resultados (#171).
    private rehidratarTandaAcotada(tandaEsperada: string): void {
        const seqOrigen = this.secuenciaTanda;
        this.cancelarReconsultaTandaEnVuelo();
        this.reconsultaTandaAcotada.set('consultando');
        this.subConsultaTanda = this.automatizacionService.obtenerProgresoTandaAcotada()
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: (respuesta) => {
                    this.subConsultaTanda = null;
                    if (this.destruido || seqOrigen !== this.secuenciaTanda || tandaEsperada !== this.tandaIdActual || !this.conservaMarcaTanda()) {
                        return;
                    }
                    if (!respuesta.exito || !respuesta.datos) {
                        this.reconsultaTandaAcotada.set('disponible');
                        this.errorTandaAcotada.set('No pude consultar el estado de la tanda acotada pendiente de revelar. Reintentá la consulta sin volver a iniciarla.');
                        return;
                    }
                    const datos = respuesta.datos;
                    if (!datos.tandaId || datos.tandaId !== tandaEsperada) {
                        this.ejecutandoTandaAcotada.set(false);
                        this.mostrarOverlayTandaAcotada.set(false);
                        this.progresoTandaAcotada.set(null);
                        this.reconsultaTandaAcotada.set(null);
                        this.errorTandaAcotada.set(
                            !datos.tandaId
                                ? 'Se perdió el seguimiento de la tanda acotada pendiente de revelar (posible reinicio del servidor). La captura ciega ya no está en memoria; registrala como «no capturado» antes de revelar el tablero.'
                                : 'El servidor informa otra tanda acotada distinta a la pendiente de revelar. Registrala como «no capturado» antes de revelar el tablero.'
                        );
                        return;
                    }
                    this.errorTandaAcotada.set(null);
                    this.reconsultaTandaAcotada.set(null);
                    this.resultadosTandaRevelados.set(false);
                    this.progresoTandaAcotada.set(datos);
                    if (datos.activo) {
                        this.ejecutandoTandaAcotada.set(true);
                        this.mostrarOverlayTandaAcotada.set(true);
                        this.iniciarPollingTandaAcotada();
                    } else {
                        this.ejecutandoTandaAcotada.set(false);
                        this.mostrarOverlayTandaAcotada.set(false);
                    }
                },
                error: (error) => {
                    this.subConsultaTanda = null;
                    if (this.destruido || seqOrigen !== this.secuenciaTanda || tandaEsperada !== this.tandaIdActual || !this.conservaMarcaTanda()) {
                        return;
                    }
                    if (error?.status === 401) {
                        this.reconsultaTandaAcotada.set(null);
                        this.errorTandaAcotada.set('Tu sesión expiró al consultar el progreso de la tanda acotada.');
                        return;
                    }
                    this.reconsultaTandaAcotada.set('disponible');
                    this.errorTandaAcotada.set('No pude consultar el estado de la tanda acotada pendiente de revelar. Usá «Consultar estado de tanda acotada» sin volver a iniciarla.');
                },
            });
    }

    // Concilia el estado de la tanda acotada identificada (o inicio incierto) sin volver a disparar POST.
    consultarEstadoTandaAcotada(): void {
        if (!this.conservaMarcaTanda() || (!this.tandaIdActual && !this.inicioInciertoTanda) || this.reconsultaTandaAcotada() === 'consultando' || this.busquedaOcupada()) return;
        const tandaOrigen = this.tandaIdActual;
        const marcaIncierto = this.inicioInciertoTanda;
        const seqOrigen = this.secuenciaTanda;
        this.cancelarReconsultaTandaEnVuelo();
        this.reconsultaTandaAcotada.set('consultando');
        this.subConsultaTanda = this.automatizacionService.obtenerProgresoTandaAcotada().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.subConsultaTanda = null;
                if (this.destruido || seqOrigen !== this.secuenciaTanda || tandaOrigen !== this.tandaIdActual || !this.conservaMarcaTanda()) {
                    return;
                }
                if (!respuesta.exito || !respuesta.datos) {
                    this.reconsultaTandaAcotada.set('disponible');
                    this.errorTandaAcotada.set('No se recibió un estado válido al conciliar la tanda acotada.');
                    return;
                }
                if (!tandaOrigen && marcaIncierto) {
                    this.conciliarInicioInciertoTanda(respuesta.datos, marcaIncierto);
                    return;
                }
                const aceptada = this.aplicarProgresoTandaAcotada(respuesta.datos, tandaOrigen);
                if (!aceptada) {
                    this.reconsultaTandaAcotada.set(null);
                    return;
                }
                this.reconsultaTandaAcotada.set(null);
                this.errorTandaAcotada.set(null);
                if (respuesta.datos.activo) {
                    this.ejecutandoTandaAcotada.set(true);
                    this.mostrarOverlayTandaAcotada.set(true);
                    this.iniciarPollingTandaAcotada();
                }
            },
            error: (error) => {
                this.subConsultaTanda = null;
                if (this.destruido || seqOrigen !== this.secuenciaTanda || tandaOrigen !== this.tandaIdActual || !this.conservaMarcaTanda()) {
                    return;
                }
                if (error?.status === 401) {
                    this.reconsultaTandaAcotada.set(null);
                    this.errorTandaAcotada.set('Tu sesión expiró al consultar el progreso de la tanda acotada.');
                    return;
                }
                this.reconsultaTandaAcotada.set('disponible');
                this.errorTandaAcotada.set('No pude consultar el estado de la tanda acotada. Reintentá la consulta sin volver a iniciarla.');
            },
        });
    }

    private aplicarProgresoTandaAcotada(datos: ProgresoTandaAcotada, tandaEsperada?: string | null): boolean {
        const objetivo = tandaEsperada ?? this.tandaIdActual;
        if (!objetivo || !datos.tandaId || datos.tandaId !== objetivo) {
            this.detenerPollingTandaAcotada();
            this.ejecutandoTandaAcotada.set(false);
            this.mostrarOverlayTandaAcotada.set(false);
            this.progresoTandaAcotada.set(null);
            this.reconsultaTandaAcotada.set(null);
            this.resultadosTandaRevelados.set(false);
            this.tandaIdRevelada = null;
            const detalle = !datos.tandaId
                ? 'Se perdió el seguimiento de la tanda acotada (posible reinicio del servidor). Verificá las ofertas antes de reintentar.'
                : 'El progreso de la tanda acotada ya no corresponde a esta ejecución.';
            this.errorTandaAcotada.set(detalle);
            this.mensajes.add({
                severity: 'error',
                summary: 'Resultado de tanda no verificable',
                detail: detalle,
                life: 6000,
            });
            return false;
        }
        if (datos.activo || this.tandaIdRevelada !== datos.tandaId) {
            this.resultadosTandaRevelados.set(false);
            if (datos.activo) {
                this.tandaIdRevelada = null;
            }
        }
        this.progresoTandaAcotada.set(datos);
        if (!datos.activo) {
            this.detenerPollingTandaAcotada();
            this.ejecutandoTandaAcotada.set(false);
            this.mostrarOverlayTandaAcotada.set(false);
            this.reconsultaTandaAcotada.set(null);
            const cortada = datos.estado === 'cortada' || Boolean(datos.limites?.motivoCorte);
            const cancelada = !cortada && (
                datos.estado === 'cancelada'
                || datos.limites?.motivoCierre === 'cancelada'
                || datos.evaluacion?.estado === 'cancelado'
            );
            const erroresGuardado = datos.guardado?.erroresGuardado ?? 0;
            const supersedidas = datos.evaluacion?.supersedidas ?? 0;
            const sinEvaluar = datos.evaluacion?.sin_evaluar ?? 0;
            const erroresExtraccion = datos.extraccion?.errores?.length ?? 0;
            const extraccionParcial = ['parcial', 'timeout'].includes(datos.extraccion?.estado || '') || erroresExtraccion > 0;
            const fallo = datos.estado === 'error'
                || Boolean(datos.error)
                || (datos.evaluacion?.errores_tecnicos ?? 0) > 0
                || erroresGuardado > 0;
            const parcialSinError = !fallo && !cancelada && !cortada
                && (datos.estado === 'parcial' || extraccionParcial || supersedidas > 0 || sinEvaluar > 0);
            const detalleGuardado = erroresGuardado > 0 ? ` · Errores de guardado: ${erroresGuardado}` : '';
            const detalleExtraccionParcial = extraccionParcial
                ? ` · Extracción parcial (${erroresExtraccion > 0 ? `${erroresExtraccion} error(es)` : datos.extraccion?.estado})`
                : '';
            const detalleSupersedidas = supersedidas > 0 ? ` · Supersedidas (pendientes): ${supersedidas}` : '';
            const detalleSinEvaluar = sinEvaluar > 0 ? ` · Sin evaluar: ${sinEvaluar}` : '';
            const summary = fallo
                ? (cancelada ? 'Tanda acotada cancelada con errores' : 'Tanda acotada con errores')
                : cancelada
                    ? 'Tanda acotada cancelada'
                    : cortada
                        ? 'Tanda acotada detenida por límite'
                        : parcialSinError
                            ? 'Tanda acotada parcial'
                            : 'Tanda acotada completada';
            // Diferimos la revelación de decisiones laborales y el refresco del tablero hasta confirmar etiquetado ciego (#171).
            this.mensajes.add({
                severity: fallo ? 'error' : (cancelada || cortada || parcialSinError) ? 'warn' : 'success',
                summary,
                detail: datos.error
                    || `Insertadas: ${datos.guardado?.insertadas ?? 0}${detalleGuardado}${detalleExtraccionParcial} · Procesadas: ${datos.evaluacion?.procesadas ?? 0}/${datos.evaluacion?.total ?? 0} · Errores técnicos: ${datos.evaluacion?.errores_tecnicos ?? 0}${detalleSupersedidas}${detalleSinEvaluar} · Resultados laborales ocultos para etiquetado ciego.`,
                life: 6000,
            });
        }
        return true;
    }

    private iniciarPollingTandaAcotada(): void {
        this.detenerPollingTandaAcotada();
        this.erroresLecturaTanda = 0;
        const tandaOrigen = this.tandaIdActual;
        const seqOrigen = this.secuenciaTanda;
        const consultar = () => {
            if (this.destruido || this.pollingTandaEnCurso || seqOrigen !== this.secuenciaTanda || tandaOrigen !== this.tandaIdActual || !this.conservaMarcaTanda()) {
                return;
            }
            this.pollingTandaEnCurso = true;
            this.subPollingTanda = this.automatizacionService.obtenerProgresoTandaAcotada().pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
                next: (respuesta) => {
                    this.pollingTandaEnCurso = false;
                    this.subPollingTanda = null;
                    if (this.destruido || seqOrigen !== this.secuenciaTanda || tandaOrigen !== this.tandaIdActual || !this.conservaMarcaTanda()) {
                        return;
                    }
                    if (!respuesta.exito || !respuesta.datos) {
                        this.registrarFalloLecturaTanda();
                        return;
                    }
                    this.erroresLecturaTanda = 0;
                    this.aplicarProgresoTandaAcotada(respuesta.datos, tandaOrigen);
                },
                error: (error) => {
                    this.pollingTandaEnCurso = false;
                    this.subPollingTanda = null;
                    if (this.destruido || seqOrigen !== this.secuenciaTanda || tandaOrigen !== this.tandaIdActual || !this.conservaMarcaTanda()) {
                        return;
                    }
                    if (error?.status === 401) {
                        this.detenerPollingTandaAcotada();
                        this.ejecutandoTandaAcotada.set(false);
                        this.mostrarOverlayTandaAcotada.set(false);
                        this.reconsultaTandaAcotada.set(null);
                        this.errorTandaAcotada.set('Tu sesión expiró al consultar el progreso de la tanda acotada.');
                        return;
                    }
                    this.registrarFalloLecturaTanda();
                },
            });
        };
        consultar();
        this.intervalIdPollingTanda = setInterval(consultar, 1500);
    }

    private registrarFalloLecturaTanda(): void {
        this.erroresLecturaTanda += 1;
        if (this.erroresLecturaTanda >= PanelControl.MAX_ERRORES_LECTURA_TANDA) {
            this.detenerPollingTandaAcotada();
            this.ejecutandoTandaAcotada.set(false);
            this.mostrarOverlayTandaAcotada.set(false);
            this.reconsultaTandaAcotada.set('disponible');
            const detalle = 'No pude consultar el progreso de la tanda acotada tras varios intentos. Usá «Consultar estado de tanda acotada» para conciliar sin volver a iniciarla.';
            this.errorTandaAcotada.set(detalle);
            this.mensajes.add({
                severity: 'error',
                summary: 'Seguimiento de tanda interrumpido',
                detail: detalle,
                life: 6000,
            });
        }
    }

    private cancelarReconsultaTandaEnVuelo(): void {
        if (this.subConsultaTanda) {
            this.subConsultaTanda.unsubscribe();
            this.subConsultaTanda = null;
        }
    }

    private cancelarCapturaCiegaEnVuelo(): void {
        if (this.subCapturaCiega) {
            this.subCapturaCiega.unsubscribe();
            this.subCapturaCiega = null;
        }
        this.descargandoCapturaCiega.set(false);
    }

    // Revela el balance laboral completo (#175) y refresca el tablero desde el bloque 1 solo tras etiquetar (#171).
    revelarResultadosTandaAcotada(): void {
        const tanda = this.progresoTandaAcotada();
        if (this.ejecutandoTandaAcotada() || tanda?.activo) return;
        if (!this.conservaMarcaTanda()) return;
        if (!this.liberarMarcaPropia()) {
            this.informarBloqueoTanda('almacenamiento no disponible');
            return;
        }
        this.secuenciaTanda += 1;
        this.cancelarReconsultaTandaEnVuelo();
        this.cancelarCapturaCiegaEnVuelo();
        this.resultadosTandaRevelados.set(true);
        this.tandaIdRevelada = tanda?.tandaId ?? null;
        this.reconsultaTandaAcotada.set(null);
        this.estadoCiegoTandaCambio.emit(false);
        this.accionCompletada.emit('revelar-tanda');
        this.reanudarEvaluacionTrasTanda('solo-confirmacion');
    }

    // Descarga en un archivo JSON local la captura ciega temporal de textos enviados a DeepSeek (#171).
    descargarCapturaCiegaTandaAcotada(): void {
        if (this.sincronizarMarcaTanda() && !this.conservaMarcaTanda()) return;
        const seqOrigen = this.secuenciaTanda;
        const tandaActual = this.progresoTandaAcotada();
        const tandaId = tandaActual?.tandaId;
        if (this.modoDemo() || this.destruido || !tandaId || tandaActual?.activo || this.descargandoCapturaCiega()) return;
        this.cancelarCapturaCiegaEnVuelo();
        this.descargandoCapturaCiega.set(true);
        this.avisoCapturaCiega.set(null);
        this.subCapturaCiega = this.automatizacionService.obtenerCapturaCiegaTandaAcotada(tandaId)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: (respuesta) => {
                    this.subCapturaCiega = null;
                    this.descargandoCapturaCiega.set(false);
                    if ((this.sincronizarMarcaTanda() && !this.conservaMarcaTanda()) || seqOrigen !== this.secuenciaTanda) return;
                    const tandaVigente = this.progresoTandaAcotada();
                    if (this.destruido || tandaId !== tandaVigente?.tandaId) return;
                    const datos = respuesta.datos;
                    if (!respuesta.exito || !datos?.capturaDisponible) {
                        this.avisoCapturaCiega.set(
                            respuesta.error
                            || 'No pude recuperar la captura ciega temporal. Registrala como «no capturado» sin reconstruirla desde la ficha.'
                        );
                        return;
                    }
                    if (typeof datos.tandaId !== 'string' || datos.tandaId !== tandaId) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: la tanda devuelta no coincide con la solicitada. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    if (datos.activa !== false || typeof datos.finalizadaEn !== 'string' || !datos.finalizadaEn.trim()) {
                        this.avisoCapturaCiega.set(
                            'La captura ciega todavía figura activa o sin cierre confirmado. Esperá el cierre definitivo antes de descargarla.'
                        );
                        return;
                    }
                    if (!Array.isArray(datos.entradas)) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: el listado de entradas es inválido. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    if (datos.cantidadCapturadas != null && datos.cantidadCapturadas !== datos.entradas.length) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: la cantidad informada no coincide con las entradas recibidas. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    const entradasValidas = datos.entradas.every(entrada => (
                        Boolean(entrada)
                        && Number.isInteger(entrada.intento)
                        && entrada.intento >= 1
                        && typeof entrada.textoExactoEnviado === 'string'
                        && entrada.textoExactoEnviado.trim().length > 0
                        && typeof entrada.huellaPayload === 'string'
                        && entrada.huellaPayload.trim().length > 0
                    ));
                    const intentosUnicos = new Set(datos.entradas.map(entrada => entrada.intento));
                    if (!entradasValidas || intentosUnicos.size !== datos.entradas.length) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: hay entradas sin texto exacto o incompletas. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    const esperadosResumen = Number.isInteger(tandaVigente?.limites?.solicitudesHttpUsadas)
                        && (tandaVigente!.limites!.solicitudesHttpUsadas >= 0)
                        ? tandaVigente!.limites!.solicitudesHttpUsadas
                        : null;
                    const esperadosCaptura = Number.isInteger(datos.intentosHttpIaEsperados)
                        && (datos.intentosHttpIaEsperados! >= 0)
                        ? datos.intentosHttpIaEsperados!
                        : null;
                    if (esperadosResumen !== null && esperadosCaptura !== null && esperadosResumen !== esperadosCaptura) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: los intentos informados no coinciden con el resumen de la tanda. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    const esperados = esperadosCaptura ?? esperadosResumen;
                    if (esperados !== null && datos.entradas.length > esperados) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: llegaron más entradas que intentos HTTP de IA registrados. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    if (esperados !== null && datos.entradas.some(entrada => entrada.intento > esperados)) {
                        this.avisoCapturaCiega.set(
                            `Respuesta incongruente de captura ciega: hay un número de intento fuera del rango esperado (1..${esperados}). No se inició la descarga; registrala como «no capturado».`
                        );
                        return;
                    }
                    const idsInsertadosResumen = Array.isArray(tandaVigente?.guardado?.idsInsertados)
                        ? new Set(tandaVigente!.guardado!.idsInsertados)
                        : null;
                    if (idsInsertadosResumen !== null
                        && datos.entradas.some(entrada => entrada.ofertaId === null || entrada.ofertaId === undefined || !idsInsertadosResumen.has(entrada.ofertaId))) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: aparece una oferta ajena a las altas de esta tanda. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    const mapaIntentoOferta = new Map<number, number>();
                    let contradiccionResumen = false;
                    for (const item of tandaVigente?.evaluacion?.detalle ?? []) {
                        if (!Number.isSafeInteger(item?.id) || !Array.isArray(item?.intentos_http)) continue;
                        for (const numIntento of item.intentos_http) {
                            if (!Number.isInteger(numIntento) || numIntento < 1) {
                                contradiccionResumen = true;
                                break;
                            }
                            if (mapaIntentoOferta.has(numIntento) && mapaIntentoOferta.get(numIntento) !== item.id) {
                                contradiccionResumen = true;
                                break;
                            }
                            mapaIntentoOferta.set(numIntento, item.id);
                        }
                    }
                    for (const registro of tandaVigente?.limites?.intentosHttp ?? []) {
                        if (!Number.isInteger(registro?.intento) || registro.intento < 1
                            || !Number.isSafeInteger(registro?.ofertaId)) {
                            continue;
                        }
                        if (mapaIntentoOferta.has(registro.intento) && mapaIntentoOferta.get(registro.intento) !== registro.ofertaId) {
                            contradiccionResumen = true;
                            break;
                        }
                        mapaIntentoOferta.set(registro.intento, registro.ofertaId!);
                    }
                    if (contradiccionResumen) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: el resumen de intentos de la tanda contiene contradicciones. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    if (mapaIntentoOferta.size > 0
                        && datos.entradas.some(entrada => (
                            !mapaIntentoOferta.has(entrada.intento)
                            || mapaIntentoOferta.get(entrada.intento) !== entrada.ofertaId
                        ))) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: la asociación entre intento y oferta no coincide con el resumen cerrado de la tanda. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    const ofertasUnicasCalculadas = new Set(
                        datos.entradas
                            .map(entrada => entrada.ofertaId)
                            .filter((id): id is number => id !== null && id !== undefined)
                    ).size;
                    if (datos.cantidadOfertasUnicas != null && datos.cantidadOfertasUnicas !== ofertasUnicasCalculadas) {
                        this.avisoCapturaCiega.set(
                            'Respuesta incongruente de captura ciega: la cantidad de ofertas únicas no coincide con las entradas recibidas. No se inició la descarga; registrala como «no capturado».'
                        );
                        return;
                    }
                    if (esperados !== null && esperados > 0 && datos.entradas.length === 0) {
                        this.avisoCapturaCiega.set(
                            `Captura ciega incompleta: se esperaban ${esperados} intento(s) de IA pero llegaron 0 entradas (faltan ${esperados}). Registralos como «no capturado» sin reconstruirlos desde la ficha.`
                        );
                        return;
                    }
                    const json = JSON.stringify(datos, null, 2);
                    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const idSeguro = tandaId.replace(/[^a-zA-Z0-9_-]/g, '_');
                    const enlace = this.documento.createElement('a');
                    enlace.href = url;
                    enlace.download = `captura-ciega-tanda-${idSeguro}.json`;
                    enlace.click();
                    setTimeout(() => URL.revokeObjectURL(url), 100);
                    if (datos.entradas.length === 0) {
                        this.avisoCapturaCiega.set(
                            'Descarga iniciada del comprobante vacío: 0 envíos a DeepSeek, sin textos para etiquetar (distinto de «no capturado»). Verificá el archivo guardado.'
                        );
                        return;
                    }
                    if (esperados !== null && datos.entradas.length < esperados) {
                        const faltantes = esperados - datos.entradas.length;
                        this.avisoCapturaCiega.set(
                            `Descarga iniciada con faltantes: se capturaron ${datos.entradas.length} de ${esperados} intento(s) de IA (faltan ${faltantes}; registralos como «no capturado» sin reconstruir). Verificá el archivo guardado.`
                        );
                        return;
                    }
                    const detalleOfertas = ofertasUnicasCalculadas > 0
                        ? ` en ${ofertasUnicasCalculadas} oferta(s) única(s)`
                        : '';
                    this.avisoCapturaCiega.set(
                        `Descarga iniciada de captura ciega (${datos.entradas.length} intento(s)${detalleOfertas}, sin predicciones). Verificá el archivo guardado antes de revelar resultados.`
                    );
                },
                error: (error) => {
                    this.subCapturaCiega = null;
                    this.descargandoCapturaCiega.set(false);
                    if (this.destruido || (this.sincronizarMarcaTanda() && !this.conservaMarcaTanda())
                        || seqOrigen !== this.secuenciaTanda || tandaId !== this.progresoTandaAcotada()?.tandaId) return;
                    const detalle = error?.status === 401
                        ? 'Tu sesión expiró al descargar la captura ciega.'
                        : error?.status === 409
                            ? (error?.error?.error || 'La tanda acotada sigue en curso; esperá a que finalice antes de descargar la captura ciega.')
                            : (error?.error?.error
                                || 'No pude recuperar la captura ciega temporal (posible reinicio del servidor). Registrala como «no capturado» sin reconstruirla desde la ficha.');
                    this.avisoCapturaCiega.set(detalle);
                },
            });
    }

    private detenerPollingTandaAcotada(): void {
        if (this.timeoutInicioPollingTanda !== null) {
            clearTimeout(this.timeoutInicioPollingTanda);
            this.timeoutInicioPollingTanda = null;
        }
        if (this.intervalIdPollingTanda !== null) {
            clearInterval(this.intervalIdPollingTanda);
            this.intervalIdPollingTanda = null;
        }
        if (this.subPollingTanda) {
            this.subPollingTanda.unsubscribe();
            this.subPollingTanda = null;
        }
        this.pollingTandaEnCurso = false;
    }

    // Ejecuta el ciclo completo (scraping de las plataformas + evaluación IA).
    // El backend responde 202 Accepted al iniciar el ciclo (no al terminarlo).
    // El frontend mantiene overlay y polling activos hasta que el progreso
    // indique que el ciclo terminó (activo=false + porcentaje>=100).
    ejecutarCicloCompleto(fuentes?: string[]): void {
        if (fuentes?.length) {
            this.prepararBusquedaMultiple(fuentes, () => this.iniciarCicloCompleto(fuentes, true));
            return;
        }
        this.prepararBusqueda(null, () => this.iniciarCicloCompleto());
    }

    private iniciarCicloCompleto(fuentes?: string[], incluirEvaluacion = true): void {
        // Un GET anterior al POST no puede definir qué ciclo sigue el modal.
        this.versionLecturaCiclo++;
        this.cancelarReintentoRehidratarCiclo();
        this.ejecutandoCiclo.set(true);
        this.mostrarOverlayCiclo.set(true);
        this.progresoCiclo.set(!incluirEvaluacion ? { activo: true, soloExtraccion: true, pasos: [], porcentaje: 0 } : null);

        this.cicloId = undefined;
        const opciones = fuentes?.length
            ? (incluirEvaluacion ? { fuentes } : { fuentes, incluirEvaluacion: false })
            : (!incluirEvaluacion ? { incluirEvaluacion: false } : undefined);
        this.automatizacionService.ejecutarCiclo(opciones).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                if (!respuesta.exito) {
                    this.detenerPolling();
                    this.cerrarSeguimientoCiclo();
                    this.errorPrevisualizacion.set(respuesta.error || 'No se inició el ciclo.');
                    return;
                }
                this.cicloId = respuesta.datos?.cicloId;
                this.lecturaCiclo.set('confirmada');
                this.configuracionCiclo.set(respuesta.datos?.configuracion ?? []);
                // Espero el 202 para no asociar una respuesta de polling a otro ciclo.
                setTimeout(() => {
                    if (!this.destruido && this.ejecutandoCiclo()) this.iniciarPolling();
                }, 500);
            },
            error: (error) => {
                // 409 Conflict: ya hay un ciclo en curso iniciado antes.
                // En lugar de mostrar error, rehidrato el estado desde el backend.
                if (error?.status === 409) {
                    const cicloId = error.error?.cicloId;
                    const identificable = typeof cicloId === 'string' && cicloId.trim().length > 0;
                    if (identificable) this.rehidratarCiclo(0, false, cicloId);
                    else this.cerrarSeguimientoCiclo();
                    this.mensajes.add({
                        severity: 'info',
                        summary: 'Ciclo ya en ejecución',
                        detail: identificable ? 'Consulto si el ciclo sigue en curso para retomar el seguimiento.'
                            : 'No puedo verificar qué ciclo produjo el conflicto.',
                        life: 4000
                    });
                    return;
                }

                // Cualquier otro error sí es fatal: limpio todo.
                this.detenerPolling();
                this.cerrarSeguimientoCiclo();
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en ciclo completo',
                    detail: error.error?.error || 'Error al ejecutar el ciclo.',
                    life: 5000
                });
            }
        });
    }

    // Mantengo el estado confirmado; un fallo de persistencia no invierte el switch.
    toggleCron(activar: boolean): void {
        if (this.modoDemo() || this.cambiandoCron()) return;
        this.cambiandoCron.set(true);
        const peticion = activar ? this.automatizacionService.iniciarCron() : this.automatizacionService.detenerCron();
        peticion.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: respuesta => {
                this.cambiandoCron.set(false);
                if (respuesta.datos) this.aplicarEstado(respuesta.datos);
                else this.consultarEstadoCron();
                if (!respuesta.exito) this.errorCron.set(respuesta.error || 'No pude confirmar la automatización.');
            },
            error: error => {
                this.cambiandoCron.set(false);
                if (error?.error?.datos) this.aplicarEstado(error.error.datos);
                else this.consultarEstadoCron();
                this.errorCron.set(error?.error?.error || 'No pude confirmar la automatización.');
            },
        });
    }

    // Ejecuta el scraping de la plataforma seleccionada en el selector mobile.
    scrapearPlataformaSeleccionada(): void {
        this.scrapearFuentePorId(this.plataformaSeleccionada());
    }

    private scrapearFuentePorId(plataforma: string): void {
        switch (plataforma) {
            case 'linkedin':      this.scrapearLinkedin();      break;
            case 'computrabajo':  this.scrapearComputrabajo();  break;
            case 'indeed':        this.scrapearIndeed();        break;
            case 'bumeran':       this.scrapearBumeran();       break;
            case 'glassdoor':     this.scrapearGlassdoor();     break;
            case 'getonbrd':      this.scrapearGetonbrd();      break;
            // jooble eliminado del selector — plataforma desactivada temporalmente.
            // googlejobs eliminado del selector — plataforma desactivada.
            case 'remotive':      this.scrapearRemotive();      break;
            case 'remoteok':      this.scrapearRemoteOK();      break;
            // infojobs eliminado del selector — plataforma desactivada temporalmente.
            case 'adzuna':        this.scrapearAdzuna();        break;
            default: break;
        }
    }

    private extraerFuentePorId(plataforma: string): void {
        switch (plataforma) {
            case 'linkedin':      this.extraerLinkedin();      break;
            case 'computrabajo':  this.extraerComputrabajo();  break;
            case 'indeed':        this.extraerIndeed();        break;
            case 'bumeran':       this.extraerBumeran();       break;
            case 'glassdoor':     this.extraerGlassdoor();     break;
            case 'getonbrd':      this.extraerGetonbrd();      break;
            case 'remotive':      this.extraerRemotive();      break;
            case 'remoteok':      this.extraerRemoteOK();      break;
            case 'adzuna':        this.extraerAdzuna();        break;
            default: break;
        }
    }

    scrapearLinkedin(): void {
        this.prepararBusqueda('linkedin', () => this.extraerLinkedin());
    }

    private severidadFuente(datos: RespuestaScraping): 'success' | 'warn' {
        return !datos.fuente || ['completada', 'sin_resultados'].includes(datos.fuente.estado) ? 'success' : 'warn';
    }

    private tituloFuente(datos: RespuestaScraping, nombre: string): string {
        return datos.fuente ? `${nombre}: ${etiquetaEstado(datos.fuente.estado)}` : `${nombre} completado`;
    }

    private formatearDetalleScraping(datos: RespuestaScraping, conDuplicadas: boolean = true): string {
        if (datos.fuente) return `${datos.fuente.nuevas ?? 'No medido'} nuevas, ${datos.fuente.actualizadas ?? 'No medido'} actualizadas, ${datos.fuente.reapariciones ?? 'No medido'} reapariciones. ${datos.fuente.motivoFinalizacion || ''}`;
        const base = conDuplicadas && datos.ofertas_duplicadas !== undefined
            ? `${datos.ofertas_nuevas} nuevas, ${datos.ofertas_duplicadas} ya en BD (${datos.total_extraidas} extraídas)`
            : `${datos.ofertas_nuevas} ofertas nuevas de ${datos.total_extraidas} extraídas`;
        const errores = datos.ofertas_errores ? ` (${datos.ofertas_errores} con error al persistir)` : '';
        const motivo = (datos.motivo_finalizacion && datos.motivo_finalizacion !== 'agotado')
            ? ` [Corte: ${datos.motivo_finalizacion}]`
            : '';
        return `${base}${errores}${motivo}`;
    }

    private extraerLinkedin(): void {
        this.scrapeandoLinkedin.set(true);
        this.plataformaEnProceso.set('LinkedIn');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearLinkedin().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoLinkedin.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'LinkedIn'),
                    detail: this.formatearDetalleScraping(datos, false),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoLinkedin.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en LinkedIn',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearComputrabajo(): void {
        this.prepararBusqueda('computrabajo', () => this.extraerComputrabajo());
    }

    private extraerComputrabajo(): void {
        this.scrapeandoComputrabajo.set(true);
        this.plataformaEnProceso.set('Computrabajo');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearComputrabajo().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoComputrabajo.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'Computrabajo'),
                    detail: this.formatearDetalleScraping(datos, false),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoComputrabajo.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en Computrabajo',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearIndeed(): void {
        this.prepararBusqueda('indeed', () => this.extraerIndeed());
    }

    private extraerIndeed(): void {
        this.scrapeandoIndeed.set(true);
        this.plataformaEnProceso.set('Indeed');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearIndeed().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoIndeed.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'Indeed'),
                    detail: this.formatearDetalleScraping(datos, false),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoIndeed.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en Indeed',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearBumeran(): void {
        this.prepararBusqueda('bumeran', () => this.extraerBumeran());
    }

    private extraerBumeran(): void {
        this.scrapeandoBumeran.set(true);
        this.plataformaEnProceso.set('Bumeran');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearBumeran().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoBumeran.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'Bumeran'),
                    detail: this.formatearDetalleScraping(datos),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoBumeran.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en Bumeran',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearGlassdoor(): void {
        this.prepararBusqueda('glassdoor', () => this.extraerGlassdoor());
    }

    private extraerGlassdoor(): void {
        this.scrapeandoGlassdoor.set(true);
        this.plataformaEnProceso.set('Glassdoor');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearGlassdoor().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoGlassdoor.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'Glassdoor'),
                    detail: this.formatearDetalleScraping(datos),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoGlassdoor.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en Glassdoor',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearGetonbrd(): void {
        this.prepararBusqueda('getonbrd', () => this.extraerGetonbrd());
    }

    private extraerGetonbrd(): void {
        this.scrapeandoGetonbrd.set(true);
        this.plataformaEnProceso.set('GetOnBrd');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearGetonbrd().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: respuesta => {
                this.scrapeandoGetonbrd.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'GetOnBrd'),
                    detail: this.formatearDetalleScraping(datos),
                    life: 5000,
                });
                if (datos.fuente?.estado !== 'deshabilitada') this.accionCompletada.emit();
            },
            error: error => {
                this.scrapeandoGetonbrd.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en GetOnBrd',
                    detail: error.error?.error || error.message || 'Error al conectar con el servidor',
                    life: 5000,
                });
            },
        });
    }

    scrapearJooble(): void {
        this.prepararBusqueda('jooble', () => this.extraerJooble());
    }

    private extraerJooble(): void {
        this.scrapeandoJooble.set(true);
        this.plataformaEnProceso.set('Jooble');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearJooble().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoJooble.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'Jooble'),
                    detail: this.formatearDetalleScraping(datos),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoJooble.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en Jooble',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearGoogleJobs(): void {
        this.prepararBusqueda('google_jobs', () => this.extraerGoogleJobs());
    }

    private extraerGoogleJobs(): void {
        this.scrapeandoGoogleJobs.set(true);
        this.plataformaEnProceso.set('Google Jobs');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearGoogleJobs().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoGoogleJobs.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'Google Jobs'),
                    detail: `${datos.ofertas_nuevas} nuevas, ${datos.ofertas_duplicadas} ya en BD (${datos.total_extraidas} extraídas)`,
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoGoogleJobs.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en Google Jobs',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearRemotive(): void {
        this.prepararBusqueda('remotive', () => this.extraerRemotive());
    }

    private extraerRemotive(): void {
        this.scrapeandoRemotive.set(true);
        this.plataformaEnProceso.set('Remotive');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearRemotive().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoRemotive.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'Remotive'),
                    detail: this.formatearDetalleScraping(datos),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoRemotive.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en Remotive',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearRemoteOK(): void {
        this.prepararBusqueda('remoteok', () => this.extraerRemoteOK());
    }

    private extraerRemoteOK(): void {
        this.scrapeandoRemoteOK.set(true);
        this.plataformaEnProceso.set('RemoteOK');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearRemoteOK().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoRemoteOK.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;
                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'RemoteOK'),
                    detail: this.formatearDetalleScraping(datos),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoRemoteOK.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en RemoteOK',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearInfojobs(): void {
        this.prepararBusqueda('infojobs', () => this.extraerInfojobs());
    }

    private extraerInfojobs(): void {
        this.scrapeandoInfojobs.set(true);
        this.plataformaEnProceso.set('InfoJobs');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearInfojobs().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoInfojobs.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;

                // InfoJobs deshabilitado: el backend lo indica con un codigo_resultado
                // específico. En ese caso muestro un toast informativo (no de éxito)
                // para que Marcos sepa que no se ejecutó nada y qué variables configurar.
                if (datos.codigo_resultado === 'infojobs_deshabilitado_sin_credenciales') {
                    this.mensajes.add({
                        severity: 'info',
                        summary: 'InfoJobs deshabilitado',
                        detail: datos.advertencia ?? 'Configurá INFOJOBS_CLIENT_ID y INFOJOBS_CLIENT_SECRET para activarlo.',
                        life: 7000
                    });
                    return;
                }

                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'InfoJobs'),
                    detail: this.formatearDetalleScraping(datos),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoInfojobs.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en InfoJobs',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    scrapearAdzuna(): void {
        this.prepararBusqueda('adzuna', () => this.extraerAdzuna());
    }

    private extraerAdzuna(): void {
        this.scrapeandoAdzuna.set(true);
        this.plataformaEnProceso.set('Adzuna');
        this.mostrarOverlayIndividual.set(true);
        this.scrapingService.scrapearAdzuna().pipe(this.seguirResultado(), takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                this.scrapeandoAdzuna.set(false);
                this.mostrarOverlayIndividual.set(false);
                const datos = respuesta.datos;

                // Adzuna deshabilitado: el backend lo indica con un codigo_resultado específico.
                // Muestro un toast informativo para que Marcos sepa qué variables configurar.
                if (datos.codigo_resultado === 'adzuna_deshabilitado_sin_credenciales') {
                    this.mensajes.add({
                        severity: 'info',
                        summary: 'Adzuna deshabilitado',
                        detail: datos.advertencia ?? 'Configurá ADZUNA_APP_ID y ADZUNA_APP_KEY para activarlo.',
                        life: 7000
                    });
                    return;
                }

                this.mensajes.add({
                    severity: this.severidadFuente(datos),
                    summary: this.tituloFuente(datos, 'Adzuna'),
                    detail: this.formatearDetalleScraping(datos),
                    life: 5000
                });
                this.accionCompletada.emit();
            },
            error: (error) => {
                this.scrapeandoAdzuna.set(false);
                this.mostrarOverlayIndividual.set(false);
                this.mensajes.add({
                    severity: 'error',
                    summary: 'Error en Adzuna',
                    detail: error.error?.error || 'Error al conectar con el servidor',
                    life: 5000
                });
            }
        });
    }

    private proyectarProgresoCadena(datos: ProgresoEvaluacion, cadena: NonNullable<PanelControl['cadenaEvaluacion']>): ProgresoEvaluacion {
        const procesadasLote = datos.procesadas ?? ((datos.evaluadas ?? 0) + (datos.errores ?? 0));
        const procesadas = Math.min(cadena.totalGlobal, cadena.procesadasPrevias + procesadasLote);
        const evaluadas = Math.min(cadena.totalGlobal, cadena.evaluadasPrevias + (datos.evaluadas ?? 0));
        const aprobadas = cadena.aprobadasPrevias + (datos.aprobadas ?? 0);
        const rechazadas = cadena.rechazadasPrevias + (datos.rechazadas ?? 0);
        const errores = cadena.erroresPrevios + (datos.errores ?? 0);
        return {
            ...datos,
            total: cadena.totalGlobal,
            procesadas,
            evaluadas,
            aprobadas,
            rechazadas,
            errores,
            pendientes: Math.max(0, cadena.totalGlobal - evaluadas),
            porcentaje: cadena.totalGlobal > 0 ? Math.round((procesadas / cadena.totalGlobal) * 100) : 0,
            lote_actual: cadena.indiceActual + 1,
            total_lotes: cadena.lotes.length,
        };
    }

    private procesarCierreLoteCadena(datos: ProgresoEvaluacion, cadena: NonNullable<PanelControl['cadenaEvaluacion']>): void {
        const procesadasLote = datos.procesadas ?? ((datos.evaluadas ?? 0) + (datos.errores ?? 0));
        const evaluadasLote = datos.evaluadas ?? 0;
        const erroresLote = datos.errores ?? 0;
        const mensajeLote = datos.mensaje_error || cadena.ultimoMensajeError;
        const cancelada = cadena.cancelacionSolicitada || datos.estado === 'cancelado';
        const esReinicio = !!datos.mensaje_error?.toLowerCase().includes('reinicio');
        const corteGlobal = Boolean(datos.corte_global) || esReinicio
            || (datos.estado === 'error' && (procesadasLote < datos.total || erroresLote === 0));

        cadena.procesadasPrevias += procesadasLote;
        cadena.evaluadasPrevias += evaluadasLote;
        cadena.aprobadasPrevias += datos.aprobadas ?? 0;
        cadena.rechazadasPrevias += datos.rechazadas ?? 0;
        cadena.erroresPrevios += erroresLote;
        cadena.ultimoMensajeError = mensajeLote;

        if (!cancelada && !corteGlobal && cadena.indiceActual + 1 < cadena.lotes.length) {
            this.detenerPollingEvaluacion();
            cadena.indiceActual += 1;
            cadena.reintentos429Lote = 0;
            cadena.ejecucionIdActual = this.generarEjecucionId(cadena.indiceActual);
            cadena.identidadConfirmada = false;
            this.progresoEvaluacion.set({
                activo: true,
                estado: 'activo',
                total: cadena.totalGlobal,
                procesadas: cadena.procesadasPrevias,
                evaluadas: cadena.evaluadasPrevias,
                aprobadas: cadena.aprobadasPrevias,
                rechazadas: cadena.rechazadasPrevias,
                errores: cadena.erroresPrevios,
                pendientes: Math.max(0, cadena.totalGlobal - cadena.evaluadasPrevias),
                porcentaje: cadena.totalGlobal > 0 ? Math.round((cadena.procesadasPrevias / cadena.totalGlobal) * 100) : 0,
                mensaje_error: cadena.ultimoMensajeError,
                lote_actual: cadena.indiceActual + 1,
                total_lotes: cadena.lotes.length,
            });
            this.enviarLoteEvaluacion(cadena.lotes[cadena.indiceActual], cadena.alcance, cadena.ejecucionIdActual);
            return;
        }

        const sinIniciarRestantes = cadena.lotes.slice(cadena.indiceActual + 1).reduce((suma, lote) => suma + lote.length, 0);
        const mensajeBase = cadena.ultimoMensajeError || (corteGlobal ? 'La evaluación se detuvo por un fallo global.' : null);
        const mensajeFinal = sinIniciarRestantes > 0
            ? `${mensajeBase ? `${mensajeBase} ` : ''}Quedaron ${sinIniciarRestantes} oferta(s) de grupos restantes sin iniciar.`
            : mensajeBase;
        const estadoFinal: ProgresoEvaluacion['estado'] = (corteGlobal || cadena.erroresPrevios > 0)
            ? 'error'
            : cancelada ? 'cancelado' : 'completado';
        const resumenGlobal: ProgresoEvaluacion = {
            activo: false,
            estado: estadoFinal,
            total: cadena.totalGlobal,
            procesadas: cadena.procesadasPrevias,
            evaluadas: cadena.evaluadasPrevias,
            aprobadas: cadena.aprobadasPrevias,
            rechazadas: cadena.rechazadasPrevias,
            errores: cadena.erroresPrevios,
            pendientes: Math.max(0, cadena.totalGlobal - cadena.evaluadasPrevias),
            porcentaje: cadena.totalGlobal > 0 ? Math.round((cadena.procesadasPrevias / cadena.totalGlobal) * 100) : 0,
            mensaje_error: mensajeFinal,
            corte_global: corteGlobal,
            lote_actual: cadena.indiceActual + 1,
            total_lotes: cadena.lotes.length,
        };
        this.cadenaEvaluacion = null;
        this.finalizarSeguimientoEvaluacion(resumenGlobal);
    }

    ejecutarEvaluacion(ids?: number[], alcance: AlcanceHistorial = 'reciente'): void {
        if (this.bloqueoCiegoLocal() || (ids === undefined ? this.evaluacionBloqueada() : !this.seleccionEvaluable())) return;
        if (ids !== undefined && (ids.length < 1 || new Set(ids).size !== ids.length ||
            ids.some(id => !Number.isSafeInteger(id) || id <= 0))) {
            this.errorEvaluacion.set('Seleccioná al menos 1 oferta válida, sin duplicados.');
            return;
        }
        const alcanceEfectivo: AlcanceHistorial = alcance === 'completo' ? 'completo' : 'reciente';
        let primerLote = ids;
        if (ids !== undefined && ids.length > PanelControl.MAX_IDS_POR_LOTE) {
            const lotes: number[][] = [];
            for (let i = 0; i < ids.length; i += PanelControl.MAX_IDS_POR_LOTE) {
                lotes.push(ids.slice(i, i + PanelControl.MAX_IDS_POR_LOTE));
            }
            const ejecucionInicial = this.generarEjecucionId(0);
            this.cadenaEvaluacion = {
                lotes,
                alcance: alcanceEfectivo,
                indiceActual: 0,
                totalGlobal: ids.length,
                procesadasPrevias: 0,
                evaluadasPrevias: 0,
                aprobadasPrevias: 0,
                rechazadasPrevias: 0,
                erroresPrevios: 0,
                ultimoMensajeError: null,
                cancelacionSolicitada: false,
                reintentos429Lote: 0,
                ejecucionIdActual: ejecucionInicial,
                identidadConfirmada: false,
            };
            primerLote = lotes[0];
        } else {
            this.cadenaEvaluacion = null;
        }
        this.ejecucionIdActiva = null;
        this.errorEvaluacion.set(null);
        if (this.integradoEnMesa()) {
            // Al confirmar desde una ficha o selección, el avance puede quedar fuera de pantalla.
            afterNextRender({ write: () => this.avanceMesa()?.nativeElement.focus() }, { injector: this.inyector });
        }
        this.evaluando.set(true);
        this.progresoEvaluacion.set(null);
        this.enviarLoteEvaluacion(primerLote, alcanceEfectivo, this.cadenaEvaluacion?.ejecucionIdActual);
    }

    private enviarLoteEvaluacion(ids?: number[], alcance: AlcanceHistorial = 'reciente', ejecucionId?: string): void {
        this.enviandoSolicitudEvaluacion.set(true);
        const revision = this.revisionTandaCiega;
        const puedePublicarEnvio = () => {
            const ciego = this.bloqueoCiegoLocal();
            this.enviandoSolicitudEvaluacion.set(false);
            if (ciego) return false;
            if (revision === this.revisionTandaCiega) return true;
            this.reanudarEvaluacionTrasTanda('solo-confirmacion');
            return false;
        };
        const peticion = ejecucionId
            ? this.evaluacionService.ejecutarEvaluacion(ids, alcance, ejecucionId)
            : (alcance === 'completo'
                ? this.evaluacionService.ejecutarEvaluacion(ids, alcance)
                : this.evaluacionService.ejecutarEvaluacion(ids));
        peticion.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: (respuesta) => {
                if (!puedePublicarEnvio()) return;
                if (!respuesta.exito || !respuesta.en_curso) {
                    const detalle = respuesta.mensaje || 'No se inició la evaluación. Volvé a seleccionar las ofertas.';
                    const cadena = this.cadenaEvaluacion;
                    if (cadena && cadena.indiceActual > 0) {
                        const sinIniciarRestantes = cadena.lotes.slice(cadena.indiceActual).reduce((suma, lote) => suma + lote.length, 0);
                        this.cadenaEvaluacion = null;
                        this.finalizarSeguimientoEvaluacion({
                            activo: false,
                            estado: 'error',
                            total: cadena.totalGlobal,
                            procesadas: cadena.procesadasPrevias,
                            evaluadas: cadena.evaluadasPrevias,
                            aprobadas: cadena.aprobadasPrevias,
                            rechazadas: cadena.rechazadasPrevias,
                            errores: cadena.erroresPrevios,
                            pendientes: Math.max(0, cadena.totalGlobal - cadena.evaluadasPrevias),
                            porcentaje: cadena.totalGlobal > 0 ? Math.round((cadena.procesadasPrevias / cadena.totalGlobal) * 100) : 0,
                            mensaje_error: `${detalle} Quedaron ${sinIniciarRestantes} oferta(s) de grupos restantes sin iniciar.`,
                            corte_global: true,
                        });
                        return;
                    }
                    this.cadenaEvaluacion = null;
                    this.evaluando.set(false);
                    this.errorEvaluacion.set(detalle);
                    return;
                }
                // La aceptación confirma una evaluación activa y deja obsoleta la rehidratación anterior.
                this.versionLecturaEvaluacion++;
                this.lecturaEvaluacion.set('confirmada');
                if (this.cadenaEvaluacion) {
                    this.cadenaEvaluacion.reintentos429Lote = 0;
                    if (respuesta.ejecucion_id) {
                        this.cadenaEvaluacion.ejecucionIdActual = respuesta.ejecucion_id;
                        this.cadenaEvaluacion.identidadConfirmada = true;
                    }
                } else {
                    this.ejecucionIdActiva = respuesta.ejecucion_id ?? null;
                }
                this.avisoRedEvaluacion.set(null);
                if (!this.evaluando()) {
                    this.evaluando.set(true);
                    this.progresoEvaluacion.set(null);
                    this.errorEvaluacion.set(null);
                }
                this.iniciarPollingEvaluacion();
            },
            error: (error) => {
                if (!puedePublicarEnvio()) return;
                this.detenerPollingEvaluacion();
                const cadena = this.cadenaEvaluacion;
                if (error?.status === 429 && cadena && cadena.indiceActual > 0
                    && !cadena.cancelacionSolicitada
                    && cadena.reintentos429Lote < PanelControl.MAX_REINTENTOS_CADENA_429) {
                    cadena.reintentos429Lote += 1;
                    const esperaMs = this.calcularEspera429Ms(error);
                    const segundos = Math.ceil(esperaMs / 1000);
                    this.avisoRedEvaluacion.set(
                        `Límite temporal de solicitudes alcanzado (429). Reintentaré el grupo ${cadena.indiceActual + 1}/${cadena.lotes.length} en ${segundos} s.`
                    );
                    this.timeoutReintentoCadena = setTimeout(() => {
                        this.timeoutReintentoCadena = null;
                        if (this.destruido || this.bloqueoCiegoLocal() || this.cadenaEvaluacion !== cadena || cadena.cancelacionSolicitada) return;
                        this.avisoRedEvaluacion.set(null);
                        this.enviarLoteEvaluacion(cadena.lotes[cadena.indiceActual], cadena.alcance, cadena.ejecucionIdActual);
                    }, esperaMs);
                    return;
                }
                const esErrorAmbiguo = error?.status === 0 || error?.status === undefined
                    || (typeof error?.status === 'number' && error.status >= 500);
                if (cadena && ejecucionId && esErrorAmbiguo) {
                    this.conciliarInicioGrupoAmbiguo(cadena, ejecucionId, revision);
                    return;
                }
                this.cadenaEvaluacion = null;
                // Conservo la rehidratación habitual de pendientes; una selección rechazada no inició trabajo.
                if (error?.status === 409 && ids === undefined) {
                    this.evaluando.set(false);
                    this.progresoEvaluacion.set(null);
                    this.rehidratarEvaluacion();
                    return;
                }
                if (error?.status === 409) this.invalidarEstadoEvaluacion('conflicto');
                else if (this.lecturaEvaluacion() === 'inicial') this.lecturaEvaluacion.set('fallida');
                const detalle = error?.status === 409
                    ? 'Ya hay un proceso en curso. Esperá a que termine y consultá el estado antes de volver a seleccionar.'
                    : error.error?.error || 'No pude iniciar la evaluación. Actualizá las ofertas y volvé a seleccionar.';
                if (cadena && cadena.indiceActual > 0) {
                    const sinIniciarRestantes = cadena.lotes.slice(cadena.indiceActual).reduce((suma, lote) => suma + lote.length, 0);
                    this.finalizarSeguimientoEvaluacion({
                        activo: false,
                        estado: 'error',
                        total: cadena.totalGlobal,
                        procesadas: cadena.procesadasPrevias,
                        evaluadas: cadena.evaluadasPrevias,
                        aprobadas: cadena.aprobadasPrevias,
                        rechazadas: cadena.rechazadasPrevias,
                        errores: cadena.erroresPrevios,
                        pendientes: Math.max(0, cadena.totalGlobal - cadena.evaluadasPrevias),
                        porcentaje: cadena.totalGlobal > 0 ? Math.round((cadena.procesadasPrevias / cadena.totalGlobal) * 100) : 0,
                        mensaje_error: `${detalle} Quedaron ${sinIniciarRestantes} oferta(s) de grupos restantes sin iniciar.`,
                        corte_global: true,
                    });
                    return;
                }
                this.evaluando.set(false);
                this.progresoEvaluacion.set(null);
                this.errorEvaluacion.set(detalle);
                this.mensajes.add({ severity: 'error', summary: 'Error en evaluación', detail: detalle, life: 5000 });
            }
        });
    }

    cancelarEvaluacion(): void {
        if (this.modoDemo() || !this.evaluando() || this.enviandoSolicitudEvaluacion()) return;
        if (this.timeoutReintentoCadena !== null && this.cadenaEvaluacion) {
            const cadena = this.cadenaEvaluacion;
            this.cancelarReintentoCadena();
            cadena.cancelacionSolicitada = true;
            this.cadenaEvaluacion = null;
            this.avisoRedEvaluacion.set(null);
            const sinIniciarRestantes = cadena.lotes.slice(cadena.indiceActual).reduce((suma, lote) => suma + lote.length, 0);
            const mensajeBase = cadena.ultimoMensajeError ? `${cadena.ultimoMensajeError} ` : '';
            this.finalizarSeguimientoEvaluacion({
                activo: false,
                estado: 'cancelado',
                total: cadena.totalGlobal,
                procesadas: cadena.procesadasPrevias,
                evaluadas: cadena.evaluadasPrevias,
                aprobadas: cadena.aprobadasPrevias,
                rechazadas: cadena.rechazadasPrevias,
                errores: cadena.erroresPrevios,
                pendientes: Math.max(0, cadena.totalGlobal - cadena.evaluadasPrevias),
                porcentaje: cadena.totalGlobal > 0 ? Math.round((cadena.procesadasPrevias / cadena.totalGlobal) * 100) : 0,
                mensaje_error: `${mensajeBase}Evaluación cancelada. Quedaron ${sinIniciarRestantes} oferta(s) de grupos restantes sin iniciar.`,
                corte_global: false,
                lote_actual: cadena.indiceActual + 1,
                total_lotes: cadena.lotes.length,
            });
            return;
        }
        const ejecucionId = this.cadenaEvaluacion?.ejecucionIdActual ?? this.ejecucionIdActiva ?? undefined;
        const cadenaOrigen = this.cadenaEvaluacion;
        const versionCancelacion = this.versionPollingEvaluacion;
        const sigueSiendoLaMismaOperacion = () => {
            if (cadenaOrigen) {
                return this.cadenaEvaluacion === cadenaOrigen
                    && (!ejecucionId || cadenaOrigen.ejecucionIdActual === ejecucionId);
            }
            if (ejecucionId) {
                return !this.cadenaEvaluacion && this.ejecucionIdActiva === ejecucionId;
            }
            return !this.cadenaEvaluacion && this.versionPollingEvaluacion === versionCancelacion && this.evaluando();
        };
        if (this.cadenaEvaluacion) this.cadenaEvaluacion.cancelacionSolicitada = true;
        const peticion = ejecucionId
            ? this.evaluacionService.cancelarEvaluacion(ejecucionId)
            : this.evaluacionService.cancelarEvaluacion();
        peticion.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
            next: () => {
                if (!sigueSiendoLaMismaOperacion()) return;
                this.mensajes.add({
                    severity: 'info',
                    summary: 'Cancelando',
                    detail: 'Se solicitó la cancelación. La oferta actual termina antes de detenerse.',
                    life: 4000
                });
            },
            error: (error) => {
                if (!sigueSiendoLaMismaOperacion()) return;
                if (error?.status === 409 && error?.error?.ignorada) {
                    this.detenerPollingEvaluacion();
                    this.cadenaEvaluacion = null;
                    this.ejecucionIdActiva = null;
                    this.invalidarEstadoEvaluacion('resultado-perdido');
                    this.evaluando.set(false);
                    this.errorEvaluacion.set('El grupo que intentaste cancelar ya fue reemplazado por otra evaluación. No cancelé el proceso ajeno; consultá el estado actual.');
                }
            }
        });
    }

    revisarFallos(): void {
        if (this.revisionFallosDeshabilitada()) return;
        if (this.panelVisible() === 'diagnosticos') {
            this.revisionPendienteAlCerrar = true;
            this.panelVisible.set(null);
            return;
        }
        this.revisionFallosSolicitada.emit();
    }
}
