import { afterNextRender, Component, computed, effect, ElementRef, inject, Injector, OnDestroy, OnInit, signal, untracked, viewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { SelectModule } from 'primeng/select';
import { FormsModule } from '@angular/forms';
import { MessageService } from 'primeng/api';
import { ToastModule } from 'primeng/toast';
import { PanelControl } from '../../componentes/panel-control/panel-control';
import { TablaOfertas } from '../../componentes/tabla-ofertas/tabla-ofertas';
import { DetalleOferta } from '../../componentes/detalle-oferta/detalle-oferta';
import { OfertasService } from '../../servicios/ofertas.service';
import { leerEstadoTandaCiega } from '../../servicios/automatizacion.service';
import { PersistenciaDashboardService } from '../../servicios/persistencia-dashboard.service';
import { PreferenciasService } from '../../servicios/preferencias.service';
import { Oferta } from '../../modelos/oferta.model';
import { DemoService } from '../../servicios/demo.service';
import { obtenerOpcionesFiltroPlataforma } from '../../config/plataformas';
import { AlcanceHistorial, EstadoOperativoSincronizacion } from '../../modelos/respuesta-api.model';
import { firstValueFrom, Subject, takeUntil } from 'rxjs';
import { estadoEtiqueta, ultimoIntento } from '../../utils/presentacion-evaluacion';
import { esRecienteParaReevaluar } from '../../utils/recencia-reevaluacion';

type AmbitoSeguimiento = 'ofertas' | 'postuladas' | 'descartadas';

function ambitoOferta(oferta: Oferta): AmbitoSeguimiento {
    if (oferta.estado_postulacion === 'cv_enviado' || oferta.estado_postulacion === 'en_proceso') return 'postuladas';
    if (oferta.estado_postulacion === 'descartada') return 'descartadas';
    return 'ofertas';
}

const FILTROS_PRINCIPALES = [
    { id: 'aprobada', etiqueta: 'Aprobadas' },
    { id: 'rechazada', etiqueta: 'Rechazadas' },
    { id: 'sin_evaluar', etiqueta: 'Sin evaluar' },
    { id: 'fallo_tecnico', etiqueta: 'Con fallo técnico' },
] as const;

type FiltroEvaluacion = typeof FILTROS_PRINCIPALES[number]['id'];

function coincideEvaluacion(oferta: Oferta, filtro: FiltroEvaluacion): boolean {
    if (filtro === 'fallo_tecnico') return ultimoIntento(oferta) === filtro;
    return estadoEtiqueta(oferta) === (filtro === 'sin_evaluar' ? 'pendiente' : filtro);
}

const NIVEL_ALTO = /\b(?:senior|sr|lead|semi[ -]?senior|ssr|mid(?:-level)?)\b/;
const NIVEL_INICIAL = /\b(?:jr|junior|trainee)\b/;
const NIVEL_MENTOR = `(?:${NIVEL_ALTO.source}|${NIVEL_INICIAL.source})`;
const MENTORIA_EN_TITULO = new RegExp(
    `\\b(?:con (?:un(?:a)? )?mentor(?:a)? ${NIVEL_MENTOR}|with (?:an? )?${NIVEL_MENTOR} mentor\\b)`, 'g');

function prioridadOportunidad(oferta: Oferta): number {
    const titulo = oferta.titulo.toLowerCase().split(/\bmentored by\b/, 1)[0].replace(MENTORIA_EN_TITULO, ' ');
    const nivel = oferta.nivel_requerido?.trim().toLowerCase() ?? '';
    const qa = /\b(?:qa|tester|quality assurance)\b/.test(titulo);
    const soporte = /\b(?:soporte (?:it|ti|t[eé]cnico|de aplicaciones)|help[ -]?desk|service[ -]?desk|it support|mesa de ayuda)\b/.test(titulo);
    const desarrollo = /\b(?:desarrollador(?:a)?(?:es)?|desarrollo (?:de software|web|jr\b|junior\b)|programador(?:a)?|software (?:developer|engineer)|(?:front[ -]?end|back[ -]?end|full[ -]?stack)(?: (?:developer|engineer|dev))?|(?:developer|dev) (?:jr|junior|trainee))\b/.test(titulo)
        || (!qa && !soporte && /\bdeveloper\b/.test(titulo) && !/\b(?:business|property|real estate) developer\b/.test(titulo));
    // Los títulos ambiguos siguen el orden habitual, sin inferir una categoría.
    if ([desarrollo, qa, soporte].filter(Boolean).length !== 1) return 3;
    if (qa) return 1;
    if (soporte) return 2;
    return !NIVEL_ALTO.test(titulo) && !NIVEL_ALTO.test(nivel)
        && (NIVEL_INICIAL.test(titulo) || NIVEL_INICIAL.test(nivel)) ? 0 : 3;
}

@Component({
    selector: 'app-dashboard',
    imports: [
        PanelControl,
        NgTemplateOutlet,
        TablaOfertas,
        DetalleOferta,
        SelectModule,
        FormsModule,
        ToastModule,
    ],
    providers: [MessageService],
    templateUrl: './dashboard.html',
    styleUrl: './dashboard.css'
})
export class Dashboard implements OnInit, OnDestroy {

    private readonly ofertasService = inject(OfertasService);
    private readonly mensajes = inject(MessageService);
    readonly integradaEnMesa = signal(false);
    readonly filtrosVisibles = signal(false);

    readonly ambitoActivo = signal<AmbitoSeguimiento>('ofertas');
    readonly filtroEvaluacion = signal<FiltroEvaluacion | null>(null);
    readonly tablaConsulta = viewChild<TablaOfertas>('tablaConsulta');
    private readonly listadoConsulta = viewChild<string, ElementRef<HTMLElement>>('tablaConsulta', { read: ElementRef });
    readonly panelControl = viewChild(PanelControl);
    private readonly detalle = viewChild(DetalleOferta);
    private readonly confirmacionIndividual = signal<{ id: number; firma: string } | null>(null);
    readonly reevaluacionIndividualDisponible = computed(() => this.contextoReevaluacionIndividual() !== null);
    readonly reevaluacionIndividualPreparada = computed(() => this.confirmacionIndividual() !== null);
    readonly accionMasivaEnCurso = signal(false);
    readonly accionMasivaConfirmada = signal(0);
    readonly conciliacionMasiva = signal<{ idsReintentables: number[]; idsEnviados?: number[] } | null>(null);
    readonly alcanceSeleccion = computed(() => {
        const filtro = this.filtroEvaluacion();
        const vista = this.modoReevaluacion()
            ? `reevaluacion:${this.soloUltimasEvaluacionesFallidas()}`
            : `${this.ambitoActivo()}:${filtro ?? 'general'}`;
        return `${vista}:${this.filtroPlataforma() ?? 'todas'}:${this.alcanceHistorial()}`;
    });
    constructor() {
        effect(() => {
            this.alcanceSeleccion();
            const tabla = this.tablaConsulta();
            untracked(() => tabla?.volverAPrimeraPagina());
        });
        effect(() => {
            const preparada = this.confirmacionIndividual();
            if (preparada && this.contextoReevaluacionIndividual()?.firma !== preparada.firma) {
                this.cancelarReevaluacionIndividual();
            }
        });
    }

    private readonly ruta = inject(ActivatedRoute, { optional: true });
    readonly modoReevaluacion = signal(false);
    readonly soloUltimasEvaluacionesFallidas = signal(false);
    readonly alcanceHistorial = signal<AlcanceHistorial>('reciente');
    readonly aperturaReevaluacion = signal(0);
    private readonly tituloReevaluacion = viewChild<ElementRef<HTMLHeadingElement>>('tituloReevaluacion');
    private readonly injector = inject(Injector);
    readonly revisionFallosBloqueada = computed(() => this.sincronizando() || this.accionMasivaEnCurso()
        || this.postulacionesPendientes().size > 0 || this.bloqueoCiegoTanda());
    readonly ofertasReevaluables = computed(() => {
        const soloFallidas = this.soloUltimasEvaluacionesFallidas();
        const incluirHistorico = this.alcanceHistorial() === 'completo';
        return this.ordenarOfertas(this.ofertasFiltradas().filter(oferta =>
            (incluirHistorico || esRecienteParaReevaluar(oferta))
            && (!soloFallidas || ultimoIntento(oferta) === 'fallo_tecnico')));
    });

    cambiarAlcanceHistorial(completo: boolean): void {
        if (this.modoDemo() || this.comprobarMarcaCiega()) return;
        const nuevoAlcance: AlcanceHistorial = completo ? 'completo' : 'reciente';
        if (nuevoAlcance === this.alcanceHistorial()) return;
        this.alcanceHistorial.set(nuevoAlcance);
        this.cursorSincronizacion = null;
        if (this.sincronizacionEnCurso() || this.refrescandoEnSegundoPlano) {
            this.cancelarSincronizacionSolicitada = true;
            this.cancelacionSincronizacion?.next();
            this.recargaPendiente = true;
            return;
        }
        this.cargarDatos();
    }

    limpiarFiltrosReevaluacion(): void {
        this.filtroPlataforma.set(null);
        this.soloUltimasEvaluacionesFallidas.set(false);
        if (this.alcanceHistorial() === 'completo') {
            this.cambiarAlcanceHistorial(false);
        }
    }

    seleccionarParaReevaluar(soloFallidas = false): void {
        if (this.modoDemo() || this.comprobarMarcaCiega() || (soloFallidas && (this.revisionFallosBloqueada() || this.seguimientosPendientes().size > 0))) return;
        if (!soloFallidas) this.limpiarFiltrosReevaluacion();
        this.soloUltimasEvaluacionesFallidas.set(soloFallidas);
        this.modoReevaluacion.set(true);
        // Una nueva revisión no hereda búsqueda, página, selección ni confirmación.
        this.filtrosVisibles.set(false);
        this.aperturaReevaluacion.update(apertura => apertura + 1);
        afterNextRender({ write: () => this.tituloReevaluacion()?.nativeElement.focus() }, { injector: this.injector });
        // Leo vigencia autoritativa; no la deduzco del formulario ni del caché local.
        this.cargarDatos();
    }
    cerrarFiltrosMesa(disparador: HTMLButtonElement): void {
        this.filtrosVisibles.set(false);
        disparador.focus();
    }

    volverAConsulta(entrada: HTMLButtonElement): void {
        this.modoReevaluacion.set(false);
        afterNextRender({ write: () => {
            if (entrada.isConnected) entrada.focus();
            else this.listadoConsulta()?.nativeElement.querySelector<HTMLElement>('.mesa-reevaluar')?.focus();
        } }, { injector: this.injector });
    }

    private readonly persistenciaDashboard = inject(PersistenciaDashboardService);
    private readonly preferenciasService = inject(PreferenciasService);
    private readonly demoService = inject(DemoService);

    // Expone el estado del modo demo al template para pasarlo a los hijos.
    readonly modoDemo = this.demoService.esModoDemo;

    readonly bloqueoCiegoTanda = signal(false);
    // Estado reactivo de la página.
    readonly ofertas = signal<Oferta[]>([]);
    readonly cargando = signal(false);
    readonly ofertaSeleccionada = signal<Oferta | null>(null);
    readonly dialogoVisible = signal(false);
    readonly mensajeEstado = signal<string | null>(null);
    readonly datosDesdeCache = signal(false);
    // Una edición manual puede actualizar el caché sin validar los datos de evaluación.
    readonly lecturaOfertasConfirmada = signal(false);
    private readonly sincronizacionEnCurso = signal(false);
    readonly sincronizando = computed(() => this.sincronizacionEnCurso() && !this.bloqueoCiegoTanda());
    readonly progresoSincronizacion = signal(0);
    readonly fallbackSincronizacion = signal(false);
    readonly sincronizacionRecuperada = signal(false);
    readonly causaErrorSincronizacion = signal<string | null>(null);
    readonly estadoOperativoSincronizacion = signal<EstadoOperativoSincronizacion | null>(null);
    // Pauso la revalidación mientras haya una lectura en curso o incompleta (cancelada/fallida sin recuperar)
    // para que un bloque parcial no descarte IDs válidos antes de completar la lectura.
    readonly revalidacionPausada = computed(() => {
        if (this.sincronizando()) return true;
        const estado = this.estadoOperativoSincronizacion()?.estado;
        if (!estado || estado === 'completada') return false;
        return !this.sincronizacionRecuperada();
    });
    readonly priorizarOfertasIa = signal(false);
    private readonly bonusMaximoPrioridadIa = signal(0);
    private cursorSincronizacion: string | null = null;
    private alcanceDatosCargados: AlcanceHistorial = 'reciente';
    private cancelarSincronizacionSolicitada = false;
    private sincronizacionInterrumpidaPorCiego = false;
    private lecturaTrasCiego: Map<number, Oferta> | null = null;
    private revisionTandaCiega: string | null | undefined;
    private readonly invalidarLecturasPorCiego = new Subject<void>();
    private cancelacionSincronizacion: Subject<void> | null = null;
    private readonly idsSincronizacion = new Set<number>();

    // Guarda para evitar requests superpuestos durante el refresh de polling.
    private refrescandoEnSegundoPlano = false;
    private recargaPendiente = false;
    private destruido = false;
    private readonly destruccion = new Subject<void>();
    private readonly versionesPostulacion = new Map<number, number>();

    ngOnDestroy(): void {
        this.destruido = true;
        this.recargaPendiente = false;
        this.cancelacionSincronizacion?.next();
        this.destruccion.next();
        this.destruccion.complete();
        this.invalidarLecturasPorCiego.complete();
    }

    private continuarRecargaPendiente(): void {
        if (!this.recargaPendiente || this.destruido) return;
        this.recargaPendiente = false;
        this.cursorSincronizacion = null;
        this.cargarDatos();
    }

    // Capturo versiones antes del GET: también protejo cambios que se confirman
    // durante la lectura, aunque ya no estén pendientes al recibir la respuesta.
    private capturarPostulaciones(): Map<number, number> {
        const versiones = new Map(this.versionesPostulacion);
        for (const id of [...this.postulacionesPendientes(), ...this.seguimientosPendientes()]) versiones.set(id, -1);
        return versiones;
    }

    private aplicarOfertas(ofertasApi: Oferta[], versiones: Map<number, number>, conservarAusentes = false): void {
        const actuales = new Map(this.ofertas().map(oferta => [oferta.id, oferta]));
        const combinadas = ofertasApi.map(api => {
            const local = actuales.get(api.id);
            if (!local) return api;
            Object.assign(local, this.protegerCamposManuales(api, local, versiones));
            return local;
        });
        if (conservarAusentes) {
            const recibidas = new Set(ofertasApi.map(oferta => oferta.id));
            combinadas.push(...this.ofertas().filter(oferta => !recibidas.has(oferta.id)));
        }
        this.ofertas.set(this.ordenarOfertas(combinadas));
    }

    private protegerCamposManuales(api: Oferta, local: Oferta | undefined, versiones: Map<number, number>): Oferta {
        const proteger = this.postulacionesPendientes().has(api.id) || this.seguimientosPendientes().has(api.id)
            || (versiones.get(api.id) ?? 0) !== (this.versionesPostulacion.get(api.id) ?? 0);
        if (!local || !proteger) return api;
        return {
            ...api,
            estado_postulacion: local.estado_postulacion,
            fecha_postulacion: local.fecha_postulacion,
            nota_postulacion: local.nota_postulacion,
        };
    }

    // Trackea IDs con optimistic update de postulación en curso.
    // Solo estos IDs preservan su estado local durante el merge del polling.
    readonly postulacionesPendientes = signal<Set<number>>(new Set());
    private readonly seguimientosPendientes = signal<ReadonlySet<number>>(new Set());

    onSeguimientoPendiente(evento: { id: number; pendiente: boolean }): void {
        this.versionesPostulacion.set(evento.id, (this.versionesPostulacion.get(evento.id) ?? 0) + 1);
        this.seguimientosPendientes.update(actuales => {
            const ids = new Set(actuales);
            if (evento.pendiente) ids.add(evento.id);
            else ids.delete(evento.id);
            return ids;
        });
    }

    // Filtro global de plataforma.
    readonly filtroPlataforma = signal<string | null>(null);

    // Opciones del dropdown de plataforma.
    // Sale del registry: incluye todas las plataformas (activas e inactivas)
    // para permitir filtrar ofertas históricas. Usa el id interno como valor.
    readonly opcionesPlataforma = obtenerOpcionesFiltroPlataforma();

    // Computed: aplica el filtro de plataforma al array completo base.
    private readonly ofertasFiltradas = computed(() => {
        const plataforma = this.filtroPlataforma();
        const todas = [...new Map(this.ofertas().map(oferta => [oferta.id, oferta])).values()];
        if (!plataforma) return todas;
        return todas.filter(o => o.plataforma === plataforma);
    });

    readonly ambitos: { id: AmbitoSeguimiento; etiqueta: string }[] = [
        { id: 'ofertas', etiqueta: 'Ofertas' },
        { id: 'postuladas', etiqueta: 'Mis postulaciones' },
        { id: 'descartadas', etiqueta: 'Descartadas manualmente' },
    ];
    readonly etiquetaAmbitoActivo = computed(() =>
        this.ambitos.find(a => a.id === this.ambitoActivo())?.etiqueta ?? 'Ofertas'
    );
    readonly errorLecturaSinRecuperar = computed(() =>
        this.estadoOperativoSincronizacion()?.estado === 'fallida' && !this.sincronizacionRecuperada()
    );
    readonly pendientesGlobalesConfirmadas = computed(() => {
        if (!this.lecturaOfertasConfirmada()) return null;
        const intentosExcluidos = new Set(['fallo_tecnico', 'aviso_insuficiente', 'perfil_por_confirmar']);
        let confirmadas = 0;
        let hayIndeterminadas = false;
        for (const o of this.ofertas()) {
            if (o.estado_evaluacion !== 'pendiente' || !esRecienteParaReevaluar(o)) continue;
            const mensaje = o.evaluacion_error_mensaje?.trim();
            if (mensaje && mensaje !== 'REEVALUACION_SOLICITADA') continue;
            const intento = ultimoIntento(o);
            if (intento && intentosExcluidos.has(intento)) continue;
            if ((o.situacion_evaluacion === 'por_confirmar' || o.situacion_evaluacion === 'legado')
                && intento !== 'reevaluacion_solicitada') {
                hayIndeterminadas = true;
                continue;
            }
            confirmadas++;
        }
        return hayIndeterminadas ? null : confirmadas;
    });
    readonly filtrosPrincipales = FILTROS_PRINCIPALES;
    private readonly ofertasDelAmbito = computed(() =>
        this.ordenarOfertas(this.ofertasFiltradas().filter(oferta => ambitoOferta(oferta) === this.ambitoActivo())));
    readonly ofertasPorFiltro = computed(() => new Map(
        this.filtrosPrincipales
            .map(({ id }) => {
                const ofertas = this.ofertasDelAmbito().filter(oferta => coincideEvaluacion(oferta, id));
                if (id === 'aprobada' && this.ambitoActivo() === 'ofertas') {
                    ofertas.sort((a, b) => prioridadOportunidad(a) - prioridadOportunidad(b));
                }
                return [id, ofertas] as const;
            })
    ));
    readonly ofertasDeLaVista = computed(() => {
        const filtro = this.filtroEvaluacion();
        return filtro ? this.ofertasPorFiltro().get(filtro)! : this.ofertasDelAmbito();
    });
    readonly conteoAmbitos = computed(() => {
        const conteos: Record<AmbitoSeguimiento, number> = { ofertas: 0, postuladas: 0, descartadas: 0 };
        for (const oferta of this.ofertasFiltradas()) conteos[ambitoOferta(oferta)]++;
        return conteos;
    });
    readonly statTotal = computed(() => this.ofertasFiltradas().length);

    alternarFiltroEvaluacion(filtro: FiltroEvaluacion): void {
        this.filtroEvaluacion.update(activo => activo === filtro ? null : filtro);
    }

    limpiarFiltrosConsulta(): void {
        this.filtroPlataforma.set(null);
        this.filtroEvaluacion.set(null);
        if (this.alcanceHistorial() === 'completo') {
            this.cambiarAlcanceHistorial(false);
        }
    }

    ngOnInit(): void {
        this.modoReevaluacion.set(this.ruta?.snapshot.queryParamMap.get('reevaluar') === '1');
        // En modo demo no hacemos ninguna petición al backend.
        if (this.demoService.esModoDemo()) {
            // El dataset de demostración declara la decisión en el campo original, no es historial de la API.
            this.ofertas.set(this.demoService.obtenerOfertasDemo().map(oferta => ({
                ...oferta,
                situacion_evaluacion: oferta.situacion_evaluacion ?? (oferta.estado_evaluacion === 'pendiente'
                    ? 'sin_evaluar' : oferta.estado_evaluacion),
            })));
            return;
        }
        // Si hay una tanda acotada pendiente de revelar (confirmada o inicio incierto), no restauramos caché ni leemos ofertas antes de etiquetar (#171).
        if (this.comprobarMarcaCiega()) {
            this.modoReevaluacion.set(false);
            this.cargarPreferenciaPrioridadIa();
            return;
        }
        this.restaurarUltimaCargaGuardada();
        this.cargarPreferenciaPrioridadIa();
        this.cargarDatos();
    }

    private comprobarMarcaCiega(): boolean {
        const { marca, revision } = leerEstadoTandaCiega();
        if (revision !== undefined && revision !== this.revisionTandaCiega) {
            this.actualizarRevisionCiega(!!marca, revision);
        }
        return this.bloqueoCiegoTanda();
    }

    onCambioEstadoCiegoTanda(activo: boolean): void {
        const { marca, revision } = leerEstadoTandaCiega();
        if (revision === undefined && !activo && this.bloqueoCiegoTanda()) return;
        this.actualizarRevisionCiega(!!marca || (activo && revision === this.revisionTandaCiega), revision);
    }

    private actualizarRevisionCiega(activo: boolean, revision: string | null | undefined): void {
        const cambioRevision = this.revisionTandaCiega !== undefined && this.revisionTandaCiega !== revision;
        this.revisionTandaCiega = revision;
        // Incluso un inicio y cierre entre eventos invalida las lecturas anteriores.
        if (!activo && !this.bloqueoCiegoTanda() && cambioRevision) this.aplicarEstadoCiego(true);
        this.aplicarEstadoCiego(activo);
    }

    private aplicarEstadoCiego(activo: boolean): void {
        if (activo === this.bloqueoCiegoTanda()) return;
        this.bloqueoCiegoTanda.set(activo);
        if (activo) {
            this.sincronizacionInterrumpidaPorCiego = true;
            this.lecturaTrasCiego = null;
            this.cursorSincronizacion = null;
            this.recargaPendiente = false;
            this.cancelarSincronizacionSolicitada = true;
            this.lecturaOfertasConfirmada.set(false);
            this.estadoOperativoSincronizacion.set(null);
            this.mensajeEstado.set(null);
            this.cancelacionSincronizacion?.next();
            this.invalidarLecturasPorCiego.next();
            this.cancelarReevaluacionIndividual();
            this.dialogoVisible.set(false);
            this.ofertaSeleccionada.set(null);
            this.modoReevaluacion.set(false);
        } else if (!this.modoDemo()) {
            queueMicrotask(() => {
                if (!this.destruido && !this.comprobarMarcaCiega() && this.sincronizacionInterrumpidaPorCiego) {
                    this.cargarDatos('revelar-tanda');
                }
            });
        }
    }

    // Carga ofertas del backend. Las estadísticas se derivan de las ofertas
    // en computed signals, así que no necesita llamar a /estadisticas.
    cargarDatos(motivo?: void | 'conciliar-evaluacion' | 'revelar-tanda' | 'reanudar-sincronizacion'): void {
        if (this.modoDemo() || this.destruido || this.comprobarMarcaCiega()) return;
        const reanudar = motivo === 'reanudar-sincronizacion';
        const cancelada = this.estadoOperativoSincronizacion()?.estado === 'cancelada';
        if (reanudar && (!cancelada || this.sincronizacionEnCurso() || this.refrescandoEnSegundoPlano)) return;
        this.cancelarReevaluacionIndividual();
        this.lecturaOfertasConfirmada.set(false);
        if (motivo === 'revelar-tanda') {
            this.sincronizacionInterrumpidaPorCiego = false;
            this.lecturaTrasCiego = new Map();
            this.cursorSincronizacion = null;
        } else if (!reanudar && cancelada && this.lecturaTrasCiego) {
            // Una actualización independiente no puede heredar el corte de la lectura cancelada.
            this.lecturaTrasCiego = null;
            this.cursorSincronizacion = null;
        }
        if (reanudar) this.mensajeEstado.set(null);
        if (this.sincronizacionEnCurso() || this.refrescandoEnSegundoPlano) {
            this.recargaPendiente = true;
            return;
        }
        const conciliando = motivo === 'conciliar-evaluacion'
            || this.panelControl()?.conciliacionEvaluacion() === 'leyendo-ofertas';
        void this.sincronizarOfertas(conciliando);
    }

    private puedePublicarLecturaOfertas(completa: boolean): boolean {
        if (this.comprobarMarcaCiega()) return false;
        const conciliacion = this.panelControl()?.conciliacionEvaluacion();
        return !conciliacion || (conciliacion === 'leyendo-ofertas' && completa
            && !this.recargaPendiente && !this.cancelarSincronizacionSolicitada);
    }

    private validarOfertasConciliacion(datos: Oferta[]): void {
        if (!this.panelControl()?.conciliacionEvaluacion()) return;
        if (!Array.isArray(datos) || datos.some(o => !Number.isSafeInteger(o?.id) || o.id <= 0)
            || new Set(datos.map(o => o.id)).size !== datos.length) {
            throw new Error('La lectura de conciliación no contiene una lista válida de ofertas.');
        }
    }

    private confirmarLecturaOfertas(): void {
        // Una carga anterior no acredita la recarga que todavía está en cola.
        if (this.recargaPendiente) return;
        this.lecturaOfertasConfirmada.set(true);
        this.panelControl()?.confirmarOfertasConciliadas();
    }

    cancelarSincronizacion(): void {
        if (this.estadoOperativoSincronizacion()?.estado === 'completada') return;
        this.cancelarSincronizacionSolicitada = true;
        this.cancelacionSincronizacion?.next();
    }

    private async sincronizarOfertas(conciliando: boolean): Promise<void> {
        if (this.comprobarMarcaCiega()) return;
        const alcance = this.alcanceHistorial();
        const esCompleto = alcance === 'completo';
        // Conciliación, revelación e historial completo no leen ni sobrescriben el snapshot de 30 días.
        const lecturaLocal = conciliando || esCompleto ? new Map<number, Oferta>() : this.lecturaTrasCiego;
        if (!esCompleto) this.lecturaTrasCiego = null;
        if (conciliando) this.cursorSincronizacion = null;
        const revision = this.revisionTandaCiega;
        const lecturaDelMismoModo = () => !this.destruido && !this.comprobarMarcaCiega()
            && revision === this.revisionTandaCiega && alcance === this.alcanceHistorial();
        const lecturaVigente = () => lecturaDelMismoModo() && !this.cancelarSincronizacionSolicitada;
        this.sincronizacionEnCurso.set(true);
        this.sincronizacionRecuperada.set(false);
        if (this.causaErrorSincronizacion()) this.mensajeEstado.set(null);
        this.causaErrorSincronizacion.set(null);
        const versiones = this.capturarPostulaciones();
        const ofertasAnteriores = this.ofertas().map(oferta => ({ ...oferta }));
        const alcanceAnterior = this.alcanceDatosCargados;
        let bloquePublicado = false;
        this.cancelarSincronizacionSolicitada = false;
        const cancelacion = new Subject<void>();
        this.cancelacionSincronizacion = cancelacion;
        try {
            if (!this.cursorSincronizacion) {
                if (!lecturaLocal) await this.persistenciaDashboard.limpiarSincronizacion();
                if (!lecturaVigente()) return;
                this.idsSincronizacion.clear();
                this.estadoOperativoSincronizacion.set({
                    estado: 'en_progreso',
                    fecha_corte: '',
                    max_id: 0,
                    total_inicial: 0,
                    recibidos: 0,
                    duplicados: 0,
                });
                this.progresoSincronizacion.set(0);
                this.fallbackSincronizacion.set(false);
            } else {
                this.estadoOperativoSincronizacion.update(estado => estado && { ...estado, estado: 'en_progreso' });
            }

            do {
                if (!lecturaVigente()) return;
                const respuesta = await firstValueFrom(
                    (esCompleto
                        ? this.ofertasService.obtenerBloqueSincronizacion(500, this.cursorSincronizacion, alcance)
                        : this.ofertasService.obtenerBloqueSincronizacion(500, this.cursorSincronizacion))
                        .pipe(takeUntil(cancelacion))
                );
                if (!lecturaVigente()) return;
                if (respuesta.exito !== true) throw new Error(respuesta.error || 'No se pudo sincronizar.');
                this.validarOfertasConciliacion(respuesta.datos);
                const duplicados = (this.estadoOperativoSincronizacion()?.duplicados ?? 0)
                    + respuesta.datos.filter(oferta => this.idsSincronizacion.has(oferta.id)).length;
                respuesta.datos.forEach(oferta => this.idsSincronizacion.add(oferta.id));
                // Protejo también el bloque persistido, no sólo la vista posterior.
                const actuales = new Map(this.ofertas().map(oferta => [oferta.id, oferta]));
                const bloque = respuesta.datos.map(api => this.protegerCamposManuales(api, actuales.get(api.id), versiones));
                const completa = respuesta.completada === true;
                let ofertasSincronizadas: Oferta[];
                if (lecturaLocal) {
                    for (const oferta of bloque) lecturaLocal.set(oferta.id, oferta);
                    ofertasSincronizadas = !conciliando || completa ? [...lecturaLocal.values()] : [];
                } else {
                    const persistencia = await this.persistenciaDashboard.guardarBloqueSincronizacion(bloque);
                    if (!lecturaDelMismoModo()) return;
                    this.fallbackSincronizacion.set(persistencia.fallback);
                    ofertasSincronizadas = await this.persistenciaDashboard.obtenerOfertasSincronizadas();
                }
                // Una cancelación manual conserva el bloque confirmado; el modo ciego descarta su cursor.
                if (!lecturaDelMismoModo()) return;
                this.cursorSincronizacion = respuesta.cursor_siguiente;
                this.estadoOperativoSincronizacion.set({
                    estado: 'en_progreso',
                    fecha_corte: respuesta.fecha_corte,
                    max_id: respuesta.max_id,
                    total_inicial: respuesta.total_inicial,
                    recibidos: this.idsSincronizacion.size,
                    duplicados,
                });
                this.progresoSincronizacion.set(respuesta.total_inicial
                    ? Math.round((this.idsSincronizacion.size / respuesta.total_inicial) * 100)
                    : 100);
                if (completa && this.idsSincronizacion.size !== respuesta.total_inicial) {
                    throw new Error('La sincronización no coincide con el total declarado.');
                }
                // Si perdí el cierre, no dejo que una lista intermedia invalide los IDs seleccionados.
                const publicar = this.puedePublicarLecturaOfertas(completa);
                if (publicar) {
                    const conservarAusentes = !completa && this.alcanceDatosCargados === alcance;
                    this.aplicarOfertas(ofertasSincronizadas, versiones, conservarAusentes);
                    bloquePublicado = true;
                    if (completa || alcance === 'completo') {
                        this.alcanceDatosCargados = alcance;
                    }
                }
                if (this.cancelarSincronizacionSolicitada) return;
                if (completa) {
                    this.cursorSincronizacion = null;
                    this.estadoOperativoSincronizacion.update(estado => estado && { ...estado, estado: 'completada' });
                    if (publicar) {
                        if (!esCompleto) this.guardarCacheActual();
                        this.datosDesdeCache.set(false);
                        this.confirmarLecturaOfertas();
                    }
                    this.mensajeEstado.set(this.fallbackSincronizacion()
                        ? 'Sincronización completada usando memoria temporal porque IndexedDB no estuvo disponible.'
                        : null);
                    return;
                }
            } while (this.cursorSincronizacion);
            throw new Error('La sincronización incompleta no informó un cursor para continuar.');
        } catch (error) {
            if (!lecturaVigente()) return;
            console.error('Error al sincronizar dashboard:', error);
            const fallo = error as { error?: { error?: string }; message?: string };
            this.causaErrorSincronizacion.set(fallo?.error?.error || fallo?.message || 'No pude comunicarme con el servicio de sincronización.');
            this.estadoOperativoSincronizacion.update(estado => estado && { ...estado, estado: 'fallida' });
            if (this.puedePublicarLecturaOfertas(false) && alcance === alcanceAnterior) {
                this.aplicarOfertas(ofertasAnteriores, versiones);
                this.alcanceDatosCargados = alcanceAnterior;
            }
            await this.cargarDatosLegacy(versiones, cancelacion, lecturaVigente, alcance);
        } finally {
            const cancelada = this.cancelarSincronizacionSolicitada && !this.destruido && !this.bloqueoCiegoTanda()
                && revision === this.revisionTandaCiega && alcance === this.alcanceHistorial();
            if (lecturaLocal) {
                if (cancelada && !conciliando && !esCompleto && !this.recargaPendiente && !this.causaErrorSincronizacion()) {
                    this.lecturaTrasCiego = lecturaLocal;
                } else {
                    this.cursorSincronizacion = null;
                }
            }
            if (cancelada) {
                if (alcance === 'reciente' && this.alcanceDatosCargados === 'completo' && !bloquePublicado) {
                    const cache = this.persistenciaDashboard.leerCache();
                    this.ofertas.set(cache ? cache.ofertas : []);
                    this.alcanceDatosCargados = 'reciente';
                    this.datosDesdeCache.set(Boolean(cache));
                }
                this.estadoOperativoSincronizacion.update(estado => estado && { ...estado, estado: 'cancelada' });
                this.mensajeEstado.set(conciliando
                    ? 'Sincronización cancelada. La conciliación vuelve a leer las ofertas desde el principio.'
                    : 'Sincronización cancelada. Podés reanudarla sin duplicar los bloques ya confirmados.');
            }
            cancelacion.complete();
            if (this.cancelacionSincronizacion === cancelacion) {
                this.cancelacionSincronizacion = null;
            }
            this.sincronizacionEnCurso.set(false);
            this.continuarRecargaPendiente();
        }
    }

    private async cargarDatosLegacy(versiones: Map<number, number>, cancelacion: Subject<void>, lecturaVigente: () => boolean, alcance: AlcanceHistorial = 'reciente'): Promise<void> {
        this.cargando.set(true);
        const esCompleto = alcance === 'completo';

        try {
            const respuesta = await firstValueFrom(
                (esCompleto ? this.ofertasService.obtenerOfertas({ alcance: 'completo' }) : this.ofertasService.obtenerOfertas())
                    .pipe(takeUntil(cancelacion))
            );
            if (!lecturaVigente() || !this.puedePublicarLecturaOfertas(true)) return;
            if (respuesta.exito !== true) throw new Error(respuesta.error || 'No pude cargar las ofertas.');
            this.validarOfertasConciliacion(respuesta.datos);
            this.aplicarOfertas(respuesta.datos, versiones);
            this.alcanceDatosCargados = alcance;
            if (!esCompleto) this.guardarCacheActual();
            this.datosDesdeCache.set(false);
            this.sincronizacionRecuperada.set(true);
            this.confirmarLecturaOfertas();
            this.mensajeEstado.set(`Ofertas actualizadas mediante vía alternativa; sincronización falló. ${this.causaErrorSincronizacion() || ''}`);
        } catch (error) {
            if (lecturaVigente()) {
                console.error('Error al cargar dashboard:', error);
                this.manejarFalloSincronizacion();
            }
        } finally {
            this.cargando.set(false);
        }
    }

    // Refresh liviano durante el polling de evaluación.
    // Solo recarga ofertas (sin spinner, sin tocar estado de carga principal).
    // Evita requests superpuestos con una guarda.
    // Hace merge con el estado local para no pisar optimistic updates en curso.
    onProgresoEvaluacion(): void {
        if (this.modoDemo() || this.destruido || this.comprobarMarcaCiega() || this.sincronizacionEnCurso() || this.refrescandoEnSegundoPlano) return;
        if (!this.puedePublicarLecturaOfertas(false)) return;
        this.refrescandoEnSegundoPlano = true;
        const versiones = this.capturarPostulaciones();
        const revision = this.revisionTandaCiega;
        const alcance = this.alcanceHistorial();
        const esCompleto = alcance === 'completo';

        (esCompleto ? this.ofertasService.obtenerOfertas({ alcance: 'completo' }) : this.ofertasService.obtenerOfertas())
            .pipe(takeUntil(this.destruccion), takeUntil(this.invalidarLecturasPorCiego)).subscribe({
            next: (respuesta) => {
                if (respuesta.exito && !this.destruido && this.puedePublicarLecturaOfertas(false)
                    && revision === this.revisionTandaCiega && alcance === this.alcanceHistorial()) {
                    this.aplicarOfertas(respuesta.datos, versiones);
                    this.alcanceDatosCargados = alcance;
                    if (!esCompleto) this.guardarCacheActual();
                }
            },
            error: () => {
                this.refrescandoEnSegundoPlano = false;
                this.continuarRecargaPendiente();
            },
            complete: () => {
                this.refrescandoEnSegundoPlano = false;
                this.continuarRecargaPendiente();
            },
        });
    }

    private ordenarOfertas(ofertas: Oferta[]): Oferta[] {
        return [...ofertas].sort((a, b) => {
            const bonusA = this.priorizarOfertasIa() ? Math.min(this.bonusMaximoPrioridadIa(), Number(a.puntaje_prioridad_ia) || 0) : 0;
            const bonusB = this.priorizarOfertasIa() ? Math.min(this.bonusMaximoPrioridadIa(), Number(b.puntaje_prioridad_ia) || 0) : 0;
            const puntajeA = (a.porcentaje_match ?? 0) + bonusA;
            const puntajeB = (b.porcentaje_match ?? 0) + bonusB;
            return puntajeB - puntajeA
                || (b.porcentaje_match ?? 0) - (a.porcentaje_match ?? 0)
                || new Date(b.fecha_extraccion).getTime() - new Date(a.fecha_extraccion).getTime()
                || b.id - a.id;
        });
    }

    private cargarPreferenciaPrioridadIa(): void {
        this.preferenciasService.obtenerPreferencias().pipe(takeUntil(this.destruccion)).subscribe({
            next: (respuesta) => {
                this.priorizarOfertasIa.set(Boolean(respuesta.exito && respuesta.datos.priorizar_ofertas_ia));
                this.bonusMaximoPrioridadIa.set(Math.min(6, Math.max(0, Number(respuesta.datos.bonus_maximo_prioridad_ia) || 0)));
            },
            error: () => {
                this.priorizarOfertasIa.set(false);
                this.bonusMaximoPrioridadIa.set(0);
                this.mensajeEstado.set('No pude leer la preferencia de prioridad IA; conservé el orden habitual.');
            },
        });
    }

    private guardarCacheActual(): void {
        if (this.alcanceHistorial() === 'completo' || this.alcanceDatosCargados === 'completo') return;
        this.persistenciaDashboard.guardarCache({
            ofertas: this.ofertas(),
            estadisticas: null,
            fechaGuardado: new Date().toISOString(),
            version: 1,
        });
    }

    // Cuando el usuario hace clic en el ojo de una oferta.
    mostrarDetalle(oferta: Oferta): void {
        if (!this.modoDemo() && this.comprobarMarcaCiega()) return;
        if (this.bloqueoCiegoTanda()) return;
        this.cancelarReevaluacionIndividual();
        this.ofertaSeleccionada.set(oferta);
        this.dialogoVisible.set(true);
    }

    private contextoReevaluacionIndividual(): { id: number; firma: string } | null {
        const seleccionada = this.ofertaSeleccionada();
        const panel = this.panelControl();
        const detalle = this.detalle();
        if (!this.dialogoVisible() || !seleccionada || !Number.isSafeInteger(seleccionada.id) || seleccionada.id <= 0
            || this.modoDemo() || this.bloqueoCiegoTanda() || !this.lecturaOfertasConfirmada() || this.sincronizando() || this.datosDesdeCache()
            || !panel?.seleccionEvaluable() || this.accionMasivaEnCurso()
            || this.postulacionesPendientes().size || this.seguimientosPendientes().size
            || !detalle || detalle.modoEdicionDescripcion() || detalle.guardandoDescripcion()) {
            return null;
        }
        const actual = this.ofertas().find(oferta => oferta.id === seleccionada.id);
        if (!actual || !esRecienteParaReevaluar(actual) || !detalle.ofreceReevaluacion(actual)) return null;

        // Las lecturas pueden mutar el objeto en lugar de reemplazarlo. Comparo datos, no referencias.
        const firma = (o: Oferta) => JSON.stringify([
            o.id, o.titulo, o.empresa, o.ubicacion, o.modalidad, o.nivel_requerido, o.descripcion, o.url,
            o.plataforma, o.salario_min, o.salario_max, o.moneda, o.fecha_extraccion, o.fecha_ultima_extraccion,
            o.origen_descripcion, o.descripcion_completitud, o.descripcion_modificada_en, o.datos_crudos,
            o.estado_evaluacion, o.situacion_evaluacion, o.vigencia_evaluacion, o.firma_criterios_evaluacion,
            o.fecha_evaluacion, o.ultimo_intento_evaluacion, o.razon_evaluacion, o.porcentaje_match,
            o.explicacion_evaluacion, o.evaluacion_error_mensaje,
        ]);
        const vigente = firma(actual);
        return vigente === firma(seleccionada) ? { id: actual.id, firma: vigente } : null;
    }

    prepararReevaluacionIndividual(): void {
        if (this.comprobarMarcaCiega()) return;
        if (!this.confirmacionIndividual()) this.confirmacionIndividual.set(this.contextoReevaluacionIndividual());
    }

    cancelarReevaluacionIndividual(): void {
        this.confirmacionIndividual.set(null);
    }

    confirmarReevaluacionIndividual(): void {
        if (this.comprobarMarcaCiega()) return;
        const preparada = this.confirmacionIndividual();
        this.cancelarReevaluacionIndividual();
        if (!preparada || this.contextoReevaluacionIndividual()?.firma !== preparada.firma) return;

        // Vuelvo al listado: el panel informa errores y sigue el progreso sin simular resultados.
        this.dialogoVisible.set(false);
        this.panelControl()?.ejecutarEvaluacion([preparada.id]);
    }

    // Cuando se actualiza una postulación desde un hijo, forzamos la
    // re-evaluación de los computed signals sin recargar todas las ofertas.
    // El objeto oferta ya fue mutado con optimistic update en el hijo,
    // así que solo necesitamos que Angular detecte el cambio.
    // Además invalidamos el cache local para que no muestre datos viejos
    // en caso de recarga.
    onAccionCompletada(): void {
        if (!this.modoDemo() && this.comprobarMarcaCiega()) return;
        this.ofertas.update(arr => [...arr]);
        this.datosDesdeCache.set(false);

        // Actualizar cache con el estado actual para no perder cambios (sólo alcance reciente).
        this.guardarCacheActual();
    }

    onPostulacionConsultaPendiente(evento: { id: number; pendiente: boolean }): void {
        if (evento.pendiente) this.conservarFocoAlSalirDeConsulta(evento.id);
        this.onPostulacionPendiente(evento);
    }

    private conservarFocoAlSalirDeConsulta(id: number): void {
        const listado = this.listadoConsulta()?.nativeElement;
        if (!listado) return;
        const encontrarVisible = (selector: string) => Array.from(listado.querySelectorAll<HTMLElement>(selector))
            .find(elemento => elemento.getClientRects().length > 0);
        const origen = encontrarVisible(`[data-oferta-id="${id}"]`);
        if (!origen) return;
        const idVecino = (origen.nextElementSibling ?? origen.previousElementSibling)?.getAttribute('data-oferta-id');
        const documento = listado.ownerDocument;
        const focoPrevio = documento.activeElement;

        // No desplazo el listado ni recupero el foco si la persona ya pasó a otro control.
        afterNextRender(() => {
            if (!listado.isConnected || encontrarVisible(`[data-oferta-id="${id}"]`)) return;
            if (documento.activeElement !== documento.body && documento.activeElement !== focoPrevio) return;
            const vecino = idVecino && encontrarVisible(`[data-oferta-id="${idVecino}"]`);
            const destino = (vecino && (vecino.matches('.card-oferta[tabindex]') ? vecino : vecino.querySelector<HTMLElement>('button.btn-ver')))
                || encontrarVisible('input.filtro-busqueda');
            destino?.focus({ preventScroll: true });
        }, { injector: this.injector });
    }

    // Trackea el inicio/fin de optimistic updates de postulación.
    // Solo los IDs marcados como pendientes preservan su estado local
    // durante el merge de datos del polling.
    onPostulacionPendiente(evento: { id: number; pendiente: boolean }): void {
        this.versionesPostulacion.set(evento.id, (this.versionesPostulacion.get(evento.id) ?? 0) + 1);
        this.postulacionesPendientes.update(setActual => {
            const nuevo = new Set(setActual);
            if (evento.pendiente) {
                nuevo.add(evento.id);
            } else {
                nuevo.delete(evento.id);
            }
            return nuevo;
        });
    }

    // Cuando la tabla dispara una acción masiva de postulación.
    onAccionMasiva(evento: { ids: number[]; estadoPostulacion: string }): void {
        if (this.modoDemo() || this.comprobarMarcaCiega() || this.accionMasivaEnCurso() || this.postulacionesPendientes().size) return;
        const estados = ['no_postulado', 'cv_enviado', 'en_proceso', 'descartada'];
        const vista = this.modoReevaluacion() ? this.ofertasReevaluables() : this.ofertasDeLaVista();
        const permitidas = new Set(vista.map(o => o.id));
        const ids = [...new Set(evento.ids)];
        if (!estados.includes(evento.estadoPostulacion) || !ids.length
            || !ids.every(id => Number.isSafeInteger(id) && id > 0 && permitidas.has(id))) return;
        const estado = evento.estadoPostulacion as Oferta['estado_postulacion'];
        this.accionMasivaEnCurso.set(true);
        ids.forEach(id => this.onPostulacionPendiente({ id, pendiente: true }));
        const finalizar = () => {
            ids.forEach(id => this.onPostulacionPendiente({ id, pendiente: false }));
            this.accionMasivaEnCurso.set(false);
        };
        const fallar = () => {
            finalizar();
            this.mensajes.add({ severity: 'error', summary: 'Acción masiva no guardada',
                detail: 'El cambio masivo no se guardó. Conservé la selección válida para volver a intentar.' });
        };
        this.ofertasService.actualizarPostulacionMasiva(ids, estado).pipe(takeUntil(this.destruccion)).subscribe({
            next: (resp) => {
                const cantidad = resp.datos?.actualizadas;
                if (!resp.exito || !Number.isInteger(cantidad) || cantidad < 0 || cantidad > ids.length) {
                    fallar();
                    return;
                }
                if (cantidad === ids.length) {
                    this.ofertas().filter(o => ids.includes(o.id)).forEach(o => o.estado_postulacion = estado);
                    this.onAccionCompletada();
                    this.accionMasivaConfirmada.update(valor => valor + 1);
                    this.mensajes.add({ severity: 'success', summary: 'Acción masiva guardada',
                        detail: `${cantidad} ofertas actualizadas.` });
                } else {
                    // El contador no identifica éxitos: mantengo guardas hasta una lectura fresca.
                    this.mensajes.add({ severity: 'warn', summary: 'Actualización parcial',
                        detail: `${cantidad} de ${ids.length} ofertas actualizadas. Voy a verificar los estados antes de habilitar el reintento.` });
                    this.conciliarAccionMasiva(ids, estado, finalizar);
                    return;
                }
                finalizar();
                this.cargarDatos();
            },
            error: fallar,
        });
    }

    private conciliarAccionMasiva(ids: number[], destino: Oferta['estado_postulacion'], finalizar: () => void): void {
        const fallar = () => {
            this.conciliacionMasiva.set({ idsReintentables: [], idsEnviados: ids });
            finalizar();
            this.mensajes.add({ severity: 'warn', summary: 'Conciliación no confirmada',
                detail: 'No pude confirmar los estados. Limpié la selección para evitar un reintento inseguro. Seleccioná nuevamente las ofertas y el estado destino.' });
        };
        // No uso sincronización/caché: pueden corresponder a un snapshot anterior al PATCH.
        const versiones = this.capturarPostulaciones();
        const revision = this.revisionTandaCiega;
        const alcance = this.alcanceHistorial();
        const esCompleto = alcance === 'completo';
        (esCompleto ? this.ofertasService.obtenerOfertas({ alcance: 'completo' }) : this.ofertasService.obtenerOfertas())
            .pipe(takeUntil(this.destruccion)).subscribe({
            next: respuesta => {
                if (this.comprobarMarcaCiega() || revision !== this.revisionTandaCiega || alcance !== this.alcanceHistorial()) {
                    finalizar();
                    return;
                }
                const datos = respuesta?.datos;
                const estados = ['no_postulado', 'cv_enviado', 'en_proceso', 'descartada'];
                if (!respuesta?.exito || !Array.isArray(datos)
                    || datos.some(o => !o || !Number.isSafeInteger(o.id) || o.id <= 0 || !estados.includes(o.estado_postulacion))
                    || new Set(datos.map(o => o.id)).size !== datos.length
                    || !ids.every(id => datos.some(o => o.id === id))) {
                    fallar();
                    return;
                }
                const actuales = new Map(this.ofertas().map(oferta => [oferta.id, oferta]));
                const conciliadas = datos.map(api => ({
                    ...this.protegerCamposManuales(api, actuales.get(api.id), versiones),
                    // Acepto el estado fresco del bulk, pero no una nota anterior al guardado paralelo.
                    estado_postulacion: api.estado_postulacion,
                }));
                // Avanzo versiones al cerrar las guardas; lecturas anteriores siguen sin poder pisarlas.
                finalizar();
                this.aplicarOfertas(conciliadas, this.capturarPostulaciones());
                this.alcanceDatosCargados = alcance;
                this.conciliacionMasiva.set({
                    idsEnviados: ids,
                    idsReintentables: datos
                        .filter(o => ids.includes(o.id) && o.estado_postulacion !== destino).map(o => o.id),
                });
                this.guardarCacheActual();
            },
            error: fallar,
        });
    }

    private restaurarUltimaCargaGuardada(): void {
        const cache = this.persistenciaDashboard.leerCache();

        if (!cache) {
            return;
        }

        this.ofertas.set(cache.ofertas);
        this.alcanceDatosCargados = 'reciente';
        this.datosDesdeCache.set(true);
        this.mensajeEstado.set(
            `Recuperé la última carga guardada del ${this.formatearFecha(cache.fechaGuardado)} mientras sincronizo con el backend.`
        );
    }

    private manejarFalloSincronizacion(): void {
        const alcanceIncompatible = this.alcanceHistorial() === 'reciente' && this.alcanceDatosCargados === 'completo';
        if (alcanceIncompatible) {
            this.ofertas.set([]);
            this.alcanceDatosCargados = 'reciente';
        }
        this.datosDesdeCache.set(true);
        if (this.ofertas().length || !this.puedePublicarLecturaOfertas(false)) {
            this.mensajeEstado.set('No pude actualizar las ofertas. Conservo los datos anteriores; no están confirmados como actualizados. Volvé a intentar.');
            return;
        }
        const cache = this.persistenciaDashboard.leerCache();

        if (cache && this.alcanceHistorial() !== 'completo') {
            this.ofertas.set(cache.ofertas);
            this.alcanceDatosCargados = 'reciente';
            this.datosDesdeCache.set(true);
            this.mensajeEstado.set(
                `No pude sincronizar con el backend. Estoy mostrando la última carga guardada del ${this.formatearFecha(cache.fechaGuardado)}.`
            );
            return;
        }

        this.datosDesdeCache.set(false);
        this.mensajeEstado.set(
            'No pude cargar las ofertas guardadas. Verificá que el backend esté corriendo y conectado a PostgreSQL.'
        );
    }

    private formatearFecha(fechaIso: string): string {
        const fecha = new Date(fechaIso);

        if (Number.isNaN(fecha.getTime())) {
            return 'una fecha no válida';
        }

        return fecha.toLocaleString('es-AR');
    }
}
