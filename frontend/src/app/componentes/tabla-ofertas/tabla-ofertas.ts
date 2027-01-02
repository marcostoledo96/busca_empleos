import { afterNextRender, Component, computed, effect, ElementRef, inject, Injector, input, OnChanges, output, signal, SimpleChanges, TemplateRef, untracked, viewChild } from '@angular/core';
import { DatePipe, NgTemplateOutlet, UpperCasePipe } from '@angular/common';
import { Table, TableModule } from 'primeng/table';
import { DialogModule } from 'primeng/dialog';
import { FilterService, MessageService } from 'primeng/api';
import { TagModule } from 'primeng/tag';
import { ButtonModule } from 'primeng/button';
import { SelectModule } from 'primeng/select';
import { InputTextModule } from 'primeng/inputtext';
import { ProgressBarModule } from 'primeng/progressbar';
import { FormsModule } from '@angular/forms';
import { Oferta } from '../../modelos/oferta.model';
import { OfertasService } from '../../servicios/ofertas.service';
import { obtenerOpcionesFiltroPlataforma } from '../../config/plataformas';
import { compatibilidadVisible, decisionLaboral, estadoEtiqueta, etiquetaEvaluacion, ultimoIntento } from '../../utils/presentacion-evaluacion';
import { esRecienteParaReevaluar } from '../../utils/recencia-reevaluacion';
import { AlcanceHistorial } from '../../modelos/respuesta-api.model';
import { AtribucionAdzuna } from './atribucion-adzuna';

@Component({
    selector: 'app-tabla-ofertas',
    imports: [DatePipe, NgTemplateOutlet, UpperCasePipe, TableModule, DialogModule, SelectModule, FormsModule, AtribucionAdzuna],
    templateUrl: './tabla-ofertas.html',
    styleUrl: './tabla-ofertas.css',
    host: { '(window:resize)': 'ajustarVista()', '[class.vista-lista]': 'vistaLista()', '[class.tabla-mesa]': 'mesa()' }
})
export class TablaOfertas implements OnChanges {

    private readonly ofertasService = inject(OfertasService);
    private readonly mensajes = inject(MessageService, { optional: true });
    private readonly filtros = inject(FilterService);
    private readonly elemento = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    private readonly inyector = inject(Injector);
    readonly mesa = input(false);
    private readonly vistasPorAncho = signal(this.detectarVistasPorAncho());
    readonly vistaLista = computed(() => this.mesa() ? this.vistasPorAncho().mesa : this.vistasPorAncho().compacta);
    readonly plataformaMesa = input<TemplateRef<unknown> | null>(null);
    readonly accionesConsulta = input<TemplateRef<unknown> | null>(null);
    readonly errorCarga = input(false);

    ajustarVista(): void {
        const anterior = this.vistaLista();
        const activo = this.elemento.ownerDocument.activeElement;
        this.vistasPorAncho.set(this.detectarVistasPorAncho());
        const lista = this.vistaLista();
        const vistaQueSeOculta = lista ? '.vista-desktop' : '.vista-mobile';
        const moverFoco = lista !== anterior && this.elemento.contains(activo) && !!activo?.closest(vistaQueSeOculta);
        this.revisionVistaTabla.update(v => v + 1);
        if (!this.revalidacionPausada() && this.algunaSeleccionada()) this.revalidarSeleccionFiltrada(true);
        if (moverFoco) this.restaurarFoco('.filtro-busqueda');
    }

    devolverFocoConfirmacion(): void {
        // Al aceptar, el panel ya dirige el foco al avance de la evaluación.
        if (!this.algunaSeleccionada() && this.evaluacionOcupada()) return;
        this.restaurarFoco(this.algunaSeleccionada() && this.puedeReevaluar() ? '[data-accion="reevaluar"]' : '.filtro-busqueda');
    }

    private restaurarFoco(selector: string): void {
        afterNextRender({ write: () => {
            Array.from(this.elemento.querySelectorAll<HTMLElement>(selector))
                .find(control => control.getClientRects().length)?.focus({ preventScroll: true });
        } }, { injector: this.inyector });
    }

    readonly tabla = viewChild<Table>('tablaOfertas');
    readonly accionMasivaEnCurso = input(false);
    readonly accionMasivaConfirmada = input(0);
    readonly conciliacionMasiva = input<{ idsReintentables: number[]; idsEnviados?: number[] } | null>(null);
    readonly revalidacionPausada = input(false);
    readonly alcanceSeleccion = input('');
    readonly alcanceHistorial = input<AlcanceHistorial>('reciente');
    readonly totalOfertas = input(0);
    readonly filtroExternoActivo = input(false);
    readonly idsPostulacionPendiente = input<ReadonlySet<number>>(new Set());
    readonly limpiarFiltros = output<void>();
    readonly guardandoIds = signal<ReadonlySet<number>>(new Set());
    readonly bulkEmitida = signal(false);
    readonly procesandoBulk = computed(() => this.accionMasivaEnCurso() || this.bulkEmitida());
    readonly hayPostulacionesPendientes = computed(() => this.guardandoIds().size > 0 || this.idsPostulacionPendiente().size > 0);

    // Datos que recibe del componente padre.
    readonly ofertas = input<Oferta[]>([]);
    readonly cargando = input(false);
    readonly sortField = input<string | undefined>('porcentaje_match');
    readonly sortOrder = input(-1);
    // PrimeNG ordena su array in situ; el orden precalculado también se usa en las tarjetas.
    readonly ofertasTabla = computed(() => this.sortField() === undefined ? [...this.ofertas()] : this.ofertas());
    readonly idSufijo = input('');
    readonly idTablaLabel = computed(() => this.idSufijo() ? `tabla-busqueda-label-${this.idSufijo()}` : 'tabla-busqueda-label');
    readonly idTablaInput = computed(() => this.idSufijo() ? `filtro-busqueda-input-${this.idSufijo()}` : 'filtro-busqueda-input');
    readonly idCardsLabel = computed(() => this.idSufijo() ? `cards-busqueda-label-${this.idSufijo()}` : 'cards-busqueda-label');
    readonly idCardsInput = computed(() => this.idSufijo() ? `filtro-busqueda-cards-${this.idSufijo()}` : 'filtro-busqueda-cards');

    // Cuando es true, bloquea checkboxes, dropdowns de postulación y acciones masivas.
    readonly modoDemo = input(false);
    readonly evaluacionOcupada = input(false);
    readonly lecturaEvaluacionConfirmada = input(true);
    readonly reevaluarSeleccionadas = output<number[]>();
    readonly confirmandoReevaluacion = signal(false);

    private ultimoOrden: { field?: string; order?: number } | null = null;
    private alcanceSeleccionInicializado = false;
    private ultimaConfirmacionBulk = 0;
    private ultimosIdsAccionMasiva: number[] = [];
    private readonly revisionVistaTabla = signal(0);
    readonly filtradoTablaPendiente = signal(false);
    readonly excluidasSeleccion = signal(0);

    onCambioPaginaTabla(): void {
        this.revisionVistaTabla.update(v => v + 1);
    }

    onFiltrado(): void {
        const tabla = this.tabla();
        if (this.filtradoTablaPendiente() && tabla) {
            // Ordenar puede aplicar el filtro vigente antes del temporizador de PrimeNG.
            // No dejo que una segunda aplicación vuelva a la primera página.
            clearTimeout(tabla.filterTimeout);
            tabla.filterTimeout = null;
        }
        this.filtradoTablaPendiente.set(false);
        this.revisionVistaTabla.update(v => v + 1);
        if (!this.revalidacionPausada() && this.algunaSeleccionada()) this.revalidarSeleccionFiltrada(true);
    }

    ngOnChanges(cambios: SimpleChanges): void {
        if (!cambios['sortField'] || this.sortField() !== undefined) return;
        this.ultimoOrden = {};
        const tabla = this.tabla();
        if (!tabla) return;
        // PrimeNG no notifica a sus encabezados al retirar el campo de orden.
        tabla.sortField = undefined;
        tabla.tableService.onSort(null);
    }

    onOrdenamiento(orden: { field?: string; order?: number }): void {
        // Revalido contra el conjunto filtrado; ordenar no pierde la selección ni transfiere IDs.
        if (this.ultimoOrden && (orden.field !== this.ultimoOrden.field || orden.order !== this.ultimoOrden.order)) {
            this.revisionVistaTabla.update(v => v + 1);
            this.confirmandoReevaluacion.set(false);
            if (!this.revalidacionPausada() && this.algunaSeleccionada()) this.revalidarSeleccionFiltrada(true);
        } else if (!this.esVistaCards() && !this.revalidacionPausada() && this.algunaSeleccionada()) {
            this.revisionVistaTabla.update(v => v + 1);
            this.revalidarSeleccionFiltrada(true);
        }
        this.ultimoOrden = { field: orden.field, order: orden.order };
    }

    constructor() {
        // Conservo IDs estables al refrescar o cambiar alcance; excluyo los que ya no
        // pertenecen al conjunto filtrado y vuelvo a pedir confirmación con los datos actuales.
        effect(() => {
            this.ofertas();
            this.alcanceHistorial();
            untracked(() => {
                this.confirmandoReevaluacion.set(false);
                const pagina = Math.max(0, Math.min(this.paginaActualCards(), Math.max(0, this.totalPaginasCards() - 1)));
                this.paginaActualCards.set(pagina);
                this.revisionVistaTabla.update(v => v + 1);
                if (!this.revalidacionPausada() && this.algunaSeleccionada()) this.revalidarSeleccionFiltrada(true);
            });
        });
        effect(() => {
            const pausada = this.revalidacionPausada();
            if (pausada) return;
            untracked(() => {
                this.revisionVistaTabla.update(v => v + 1);
                if (this.algunaSeleccionada()) this.revalidarSeleccionFiltrada(true);
            });
        });
        effect(() => {
            const resultado = this.conciliacionMasiva();
            if (!resultado) return;
            untracked(() => {
                const enviados = new Set(resultado.idsEnviados?.length ? resultado.idsEnviados : this.ultimosIdsAccionMasiva);
                const permitidas = new Set(resultado.idsReintentables);
                const antes = this.seleccionadas().size;
                this.seleccionadas.update(ids => new Set(
                    [...ids].filter(id => enviados.size > 0 ? (!enviados.has(id) || permitidas.has(id)) : permitidas.has(id))
                ));
                this.ultimosIdsAccionMasiva = [];
                if (!this.revalidacionPausada()) this.revalidarSeleccionFiltrada(false);
                if (this.seleccionadas().size < antes) this.excluidasSeleccion.set(antes - this.seleccionadas().size);
                this.confirmandoReevaluacion.set(false);
            });
        });
        effect(() => {
            this.alcanceSeleccion();
            untracked(() => {
                if (!this.alcanceSeleccionInicializado) {
                    this.alcanceSeleccionInicializado = true;
                    return;
                }
                this.confirmandoReevaluacion.set(false);
                this.bulkEmitida.set(false);
                this.revisionVistaTabla.update(v => v + 1);
                if (!this.revalidacionPausada() && this.algunaSeleccionada()) this.revalidarSeleccionFiltrada(true);
            });
        });
        effect(() => {
            const confirmada = this.accionMasivaConfirmada();
            untracked(() => {
                if (confirmada > this.ultimaConfirmacionBulk) {
                    this.ultimaConfirmacionBulk = confirmada;
                    const enviados = new Set(this.ultimosIdsAccionMasiva.length ? this.ultimosIdsAccionMasiva : this.idsAccionMasivaPagina());
                    this.seleccionadas.update(actual => new Set([...actual].filter(id => !enviados.has(id))));
                    this.estadoBulkSeleccionado = null;
                    this.confirmandoReevaluacion.set(false);
                    this.excluidasSeleccion.set(0);
                    this.ultimosIdsAccionMasiva = [];
                    this.bulkEmitida.set(false);
                }
            });
        });
    }

    private detectarVistasPorAncho(): { mesa: boolean; compacta: boolean } {
        return {
            mesa: typeof window !== 'undefined' && window.matchMedia('(max-width: 990px)').matches,
            compacta: typeof window !== 'undefined' && window.matchMedia('(max-width: 768px)').matches,
        };
    }

    private esVistaCards(): boolean {
        return this.vistaLista();
    }

    // Consulto la página efectiva de PrimeNG, no un segundo filtro de escritorio.
    ofertasVisiblesActuales(): Oferta[] {
        this.revisionVistaTabla();
        if (this.esVistaCards()) return this.ofertasPaginadasCards();
        if (this.filtradoTablaPendiente()) return [];
        const actuales = new Set(this.ofertas().map(o => o.id));
        const tabla = this.tabla();
        const inicio = tabla?.first || 0;
        return (tabla?.filteredValue ?? tabla?.value ?? this.ofertas()).slice(inicio, inicio + (tabla?.rows || 20))
            .filter(o => actuales.has(o.id));
    }

    private revalidarSeleccionFiltrada(notificarExcluidas = false, soloElegibles = false): number[] {
        const permitidas = soloElegibles
            ? new Set(this.ofertasElegiblesFiltradas().map(o => o.id))
            : new Set(this.ofertasFiltradasActuales().map(o => o.id));
        const actuales = this.seleccionadas();
        const ids = [...actuales].filter(id => permitidas.has(id));
        const excluidas = actuales.size - ids.length;
        if (excluidas > 0) {
            this.seleccionadas.set(new Set(ids));
            this.confirmandoReevaluacion.set(false);
            if (notificarExcluidas) this.excluidasSeleccion.set(excluidas);
        } else if (notificarExcluidas && actuales.size === 0) {
            this.excluidasSeleccion.set(0);
        }
        return ids;
    }

    esReciente(oferta: Oferta): boolean {
        return esRecienteParaReevaluar(oferta);
    }

    esElegibleParaReevaluar(oferta: Oferta): boolean {
        return Number.isSafeInteger(oferta.id) && oferta.id > 0
            && (this.alcanceHistorial() === 'completo' || this.esReciente(oferta));
    }

    readonly ofertasElegiblesFiltradas = computed(() =>
        this.ofertasFiltradasActuales().filter(o => this.esElegibleParaReevaluar(o))
    );

    readonly idsSeleccionadosReevaluables = computed(() => {
        const seleccion = this.seleccionadas();
        return this.ofertasElegiblesFiltradas().filter(o => seleccion.has(o.id)).map(o => o.id);
    });

    readonly idsSeleccionadosNoElegibles = computed(() => {
        if (this.revalidacionPausada()) return [];
        const seleccion = this.seleccionadas();
        const elegibles = new Set(this.idsSeleccionadosReevaluables());
        return [...seleccion].filter(id => !elegibles.has(id));
    });

    readonly seleccionReevaluable = computed(() =>
        !this.revalidacionPausada()
        && this.idsSeleccionadosReevaluables().length > 0
        && this.idsSeleccionadosNoElegibles().length === 0
    );

    readonly todasFiltradasElegiblesSeleccionadas = computed(() => {
        if (this.revalidacionPausada()) return false;
        const elegibles = this.ofertasElegiblesFiltradas();
        const seleccion = this.seleccionadas();
        return elegibles.length > 0 && elegibles.every(o => seleccion.has(o.id));
    });

    readonly cantidadLotesReevaluacion = computed(() =>
        Math.ceil(this.idsSeleccionadosReevaluables().length / 200)
    );

    readonly resumenSeguimientoSeleccion = computed(() => {
        const seleccion = this.seleccionadas();
        let postuladas = 0;
        let descartadas = 0;
        for (const oferta of this.ofertasElegiblesFiltradas()) {
            if (!seleccion.has(oferta.id)) continue;
            if (oferta.estado_postulacion === 'cv_enviado' || oferta.estado_postulacion === 'en_proceso') postuladas++;
            else if (oferta.estado_postulacion === 'descartada') descartadas++;
        }
        return { postuladas, descartadas };
    });

    readonly textoSeguimientoSeleccion = computed(() => {
        const { postuladas, descartadas } = this.resumenSeguimientoSeleccion();
        const partes: string[] = [];
        if (postuladas > 0) partes.push(`${postuladas} postulada${postuladas === 1 ? '' : 's'}`);
        if (descartadas > 0) partes.push(`${descartadas} descartada${descartadas === 1 ? '' : 's'}`);
        return partes.length ? `El alcance seleccionado incluye ${partes.join(' y ')}.` : '';
    });

    readonly textoElegibilidadSeleccion = computed(() => {
        if (!this.algunaSeleccionada() || this.ofertasElegiblesFiltradas().length === 0) return '';
        if (this.todasFiltradasElegiblesSeleccionadas()) {
            return `Todas las ofertas filtradas seleccionadas (${this.seleccionadas().size})`;
        }
        return this.revalidacionPausada()
            ? `${this.seleccionadas().size} ${this.seleccionadas().size === 1 ? 'seleccionada' : 'seleccionadas'} (lectura incompleta)`
            : `${this.seleccionadas().size} de ${this.ofertasElegiblesFiltradas().length} seleccionadas`;
    });

    readonly mostrarBarraSeleccionFiltrada = computed(() =>
        !this.modoDemo() && !this.cargando()
        && (this.ofertasElegiblesFiltradas().length > 0 || this.excluidasSeleccion() > 0)
    );

    enfocarTrasLimpiarSeleccion(): void {
        this.restaurarFoco('[data-accion="seleccionar-todas-filtradas"], .mesa-reevaluar');
    }

    readonly idsAccionMasivaPagina = computed(() => {
        const seleccion = this.seleccionadas();
        if (seleccion.size === 0) return [];
        return this.ofertasVisiblesActuales().filter(o => seleccion.has(o.id)).map(o => o.id);
    });

    readonly puedeReevaluar = computed(() => this.lecturaEvaluacionConfirmada()
        && !this.evaluacionOcupada() && !this.procesandoBulk() && !this.hayPostulacionesPendientes()
        && (this.esVistaCards() || !this.filtradoTablaPendiente()) && this.seleccionReevaluable());

    solicitarReevaluacion(): void {
        if (!this.seleccionReevaluable() || this.revalidacionPausada()) return;
        this.revalidarSeleccionFiltrada(true, true);
        if (this.modoDemo() || !this.puedeReevaluar()) return;
        this.confirmandoReevaluacion.set(true);
    }

    confirmarReevaluacion(): void {
        if (!this.seleccionReevaluable() || this.revalidacionPausada()) return;
        const ids = this.revalidarSeleccionFiltrada(true, true);
        if (ids.length === 0 || !this.confirmandoReevaluacion() || this.modoDemo() || !this.puedeReevaluar()) return;
        this.reevaluarSeleccionadas.emit(ids);
        this.limpiarSeleccion();
    }

    readonly compatibilidadVisible = compatibilidadVisible;
    readonly estadoEtiqueta = estadoEtiqueta;
    readonly etiquetaEvaluacion = etiquetaEvaluacion;
    readonly ultimoIntento = ultimoIntento;

    textoVigencia(oferta: Oferta): string {
        if (oferta.vigencia_evaluacion === 'actual') return 'Evaluación actual';
        if (oferta.vigencia_evaluacion === 'anterior') return 'Evaluación anterior';
        return 'Vigencia desconocida';
    }

    resultadoConservado(oferta: Oferta): boolean {
        return decisionLaboral(oferta) !== null;
    }

    // Evento que emite cuando el usuario hace clic en una oferta.
    readonly ofertaSeleccionada = output<Oferta>();

    // Evento que emite cuando se actualiza una postulación (para refrescar datos).
    readonly postulacionActualizada = output<void>();

    // Evento que emite cuando inicia o termina un optimistic update de postulación.
    // pendiente = true cuando empieza, false cuando termina (éxito o error).
    readonly postulacionPendiente = output<{ id: number; pendiente: boolean }>();

    // Evento que emite cuando el usuario aplica una acción masiva.
    readonly accionMasiva = output<{ ids: number[]; estadoPostulacion: string }>();

    // Set de IDs de ofertas seleccionadas con checkbox.
    readonly seleccionadas = signal<Set<number>>(new Set());

    // Estado del dropdown de selección masiva.
    estadoBulkSeleccionado: string | null = null;

    // === Vista cards (mobile) — paginación y filtro propio ===
    readonly paginaActualCards = signal(0);
    readonly filasPorPaginaCards = 20;
    readonly filtroTextoCards = signal('');
    readonly incluirDescripcion = signal(false);
    readonly camposBusqueda = computed(() => this.incluirDescripcion()
        ? ['titulo', 'empresa', 'ubicacion', 'descripcion']
        : ['titulo', 'empresa', 'ubicacion']);
    readonly etiquetaBusqueda = computed(() => 'Buscar ofertas por título, empresa o ubicación'
        + (this.incluirDescripcion() ? ', o en la descripción guardada' : ''));
    readonly sugerenciaBusqueda = computed(() => this.incluirDescripcion()
        ? 'Buscar también en descripción' : 'Buscar por título, empresa o ubicación');

    // Ofertas filtradas por el buscador (compartido por cards y selección persistente).
    readonly ofertasFiltradasCards = computed<Oferta[]>(() =>
        this.filtros.filter(this.ofertas(), this.camposBusqueda(), this.filtroTextoCards(), 'contains')
    );
    readonly ofertasFiltradasActuales = this.ofertasFiltradasCards;

    // Ofertas de la página actual en la vista cards.
    readonly ofertasPaginadasCards = computed(() => {
        const inicio = this.paginaActualCards() * this.filasPorPaginaCards;
        return this.ofertasFiltradasCards().slice(inicio, inicio + this.filasPorPaginaCards);
    });

    // Total de páginas en la vista cards.
    readonly totalPaginasCards = computed(() =>
        Math.ceil(this.ofertasFiltradasCards().length / this.filasPorPaginaCards)
    );

    // Páginas visibles en el paginador de cards (máximo 5, centradas en la página actual).
    // Evita que el paginador desborde horizontalmente en mobile con muchas páginas.
    readonly paginasVisiblesCards = computed(() => {
        const total = this.totalPaginasCards();
        const actual = this.paginaActualCards();
        if (total <= 5) {
            return Array.from({ length: total }, (_, i) => i);
        }
        let inicio = Math.max(0, actual - 2);
        const fin = Math.min(total - 1, inicio + 4);
        inicio = Math.max(0, fin - 4);
        return Array.from({ length: fin - inicio + 1 }, (_, i) => inicio + i);
    });

    // Cambia de página en la vista cards conservando la selección por ID.
    irAPaginaCards(pagina: number): void {
        if (pagina >= 0 && pagina < this.totalPaginasCards()) {
            this.paginaActualCards.set(pagina);
        }
    }

    filtrarCards(evento: Event): void {
        this.filtroTextoCards.set((evento.target as HTMLInputElement).value);
        this.aplicarBusqueda();
    }

    cambiarAlcanceBusqueda(evento: Event): void {
        this.incluirDescripcion.set((evento.target as HTMLInputElement).checked);
        this.aplicarBusqueda();
    }

    private aplicarBusqueda(): void {
        this.confirmandoReevaluacion.set(false);
        this.volverAPrimeraPagina();
        if (!this.revalidacionPausada()) this.revalidarSeleccionFiltrada(true);
        const tabla = this.tabla();
        if (!tabla) return;
        // Mientras PrimeNG difiere el filtro, la página de escritorio anterior no autoriza acciones.
        this.filtradoTablaPendiente.set(true);
        // El ordenamiento síncrono debe recibir los campos nuevos sin esperar al render.
        tabla.globalFilterFields = this.camposBusqueda();
        tabla.filterGlobal(this.filtroTextoCards(), 'contains');
    }

    volverAPrimeraPagina(): void {
        const tabla = this.tabla();
        if (tabla) tabla.first = 0;
        this.paginaActualCards.set(0);
    }

    readonly hayFiltrosActivos = computed(() =>
        !!this.filtroTextoCards().trim() || this.incluirDescripcion() || this.filtroExternoActivo());
    readonly mensajeVacio = computed(() => this.cargando() ? 'Cargando ofertas'
        : this.errorCarga() ? 'No se pudieron cargar las ofertas' : this.hayFiltrosActivos()
        ? 'No hay ofertas que coincidan con los filtros actuales'
        : this.totalOfertas() > 0 || this.ofertas().length > 0
            ? 'Esta categoría no tiene ofertas disponibles'
            : 'No hay ofertas guardadas');

    restablecerFiltros(): void {
        this.filtroTextoCards.set('');
        this.incluirDescripcion.set(false);
        this.aplicarBusqueda();
        this.limpiarFiltros.emit();
    }

    postulacionBloqueada(id: number): boolean {
        return this.modoDemo() || this.procesandoBulk() || this.guardandoIds().has(id) || this.idsPostulacionPendiente().has(id);
    }

    // Opciones de estado para la acción masiva (mismo set que el individual).
    readonly opcionesAccionMasiva = [
        { label: 'No postulado', value: 'no_postulado' },
        { label: 'CV enviado', value: 'cv_enviado' },
        { label: 'En proceso', value: 'en_proceso' },
        { label: 'Descartar', value: 'descartada' },
    ];

    // True si al menos una oferta de la página está seleccionada.
    readonly algunaSeleccionada = computed(() => this.seleccionadas().size > 0);
    readonly seleccionadasArray = computed(() => [...this.seleccionadas()]);

    contarSeleccionadasVisibles(visibles: Oferta[]): number {
        return visibles.filter(oferta => this.seleccionadas().has(oferta.id)).length;
    }

    // Comparo el mismo conjunto visible que uso al seleccionar la página.
    todasSeleccionadas(visibles = this.ofertas()): boolean {
        return visibles.length > 0 && this.contarSeleccionadasVisibles(visibles) === visibles.length;
    }

    // Opciones para los filtros de los dropdowns.
    readonly opcionesEstado = [
        { label: 'Todos', value: null },
        { label: 'Pendientes', value: 'pendiente' },
        { label: 'Aprobadas', value: 'aprobada' },
        { label: 'Rechazadas', value: 'rechazada' }
    ];

    readonly opcionesPlataforma = obtenerOpcionesFiltroPlataforma();

    readonly opcionesPostulacion = [
        { label: 'No postulado', value: 'no_postulado' },
        { label: 'CV enviado', value: 'cv_enviado' },
        { label: 'En proceso', value: 'en_proceso' },
        { label: 'Descartada', value: 'descartada' },
    ];

    // Determina el color del tag para el estado de postulación.
    severidadPostulacion(estado: string): 'success' | 'danger' | 'warn' | 'info' | 'secondary' {
        const mapa: Record<string, 'success' | 'danger' | 'warn' | 'info' | 'secondary'> = {
            'no_postulado': 'secondary',
            'cv_enviado': 'info',
            'en_proceso': 'warn',
            'descartada': 'danger',
        };
        return mapa[estado] || 'secondary';
    }

    // Texto legible para el estado de postulación.
    textoPostulacion(estado: string): string {
        const mapa: Record<string, string> = {
            'no_postulado': 'No postulado',
            'cv_enviado': 'CV enviado',
            'en_proceso': 'En proceso',
            'descartada': 'Descartada',
        };
        return mapa[estado] || estado;
    }

    // Determina el icono del tag según la plataforma.
    iconoPlataforma(plataforma: string): string {
        const mapa: Record<string, string> = {
            'linkedin': 'pi pi-linkedin',
            'computrabajo': 'pi pi-globe',
            'indeed': 'pi pi-search',
            'bumeran': 'pi pi-briefcase',
        };
        return mapa[plataforma] || 'pi pi-question';
    }

    esFechaAproximada(oferta: Oferta): boolean {
        return !!(oferta.fecha_publicacion_aproximada || oferta.datos_crudos?.['fechaAproximada'] || oferta.datos_crudos?.['fechaTexto']);
    }

    tieneReaparicion(oferta: Oferta): boolean {
        if (!oferta.fecha_ultima_extraccion) return false;
        if (!oferta.fecha_extraccion) return true;
        const tUltima = new Date(oferta.fecha_ultima_extraccion).getTime();
        const tPrimera = new Date(oferta.fecha_extraccion).getTime();
        if (Number.isFinite(tUltima) && Number.isFinite(tPrimera)) {
            return tUltima !== tPrimera;
        }
        return oferta.fecha_ultima_extraccion !== oferta.fecha_extraccion;
    }

    verDetalle(oferta: Oferta): void {
        this.ofertaSeleccionada.emit(oferta);
    }

    // Permite activar una card con Enter o Espacio desde el teclado.
    activarCardConTeclado(evento: KeyboardEvent, oferta: Oferta): void {
        if (evento.repeat || evento.defaultPrevented || evento.target !== evento.currentTarget) return;
        if (evento.key === 'Enter' || evento.key === ' ') {
            evento.preventDefault();
            this.verDetalle(oferta);
        }
    }

    // Cambia el estado de postulación con optimistic update.
    // El cambio se ve instantáneo; si el backend falla, se revierte solo.
    cambiarPostulacion(oferta: Oferta, nuevoEstado: string): void {
        if (this.postulacionBloqueada(oferta.id) || !this.opcionesPostulacion.some(o => o.value === nuevoEstado) ||
            !this.ofertasVisiblesActuales().some(visible => visible.id === oferta.id)) return;
        this.guardandoIds.update(ids => new Set([...ids, oferta.id]));

        const finalizar = () => {
            this.guardandoIds.update(ids => new Set([...ids].filter(id => id !== oferta.id)));
            this.postulacionPendiente.emit({ id: oferta.id, pendiente: false });
        };
        const notificarError = () => this.mensajes?.add({
            severity: 'error', summary: 'Postulación no guardada',
            detail: 'El cambio de postulación no se guardó. Intentá nuevamente.',
        });
        const estadoAnterior = oferta.estado_postulacion;
        const estado = nuevoEstado as Oferta['estado_postulacion'];

        // 1. Optimistic update — se refleja en la UI al instante.
        oferta.estado_postulacion = estado;
        this.postulacionActualizada.emit();
        this.postulacionPendiente.emit({ id: oferta.id, pendiente: true });

        // 2. Persistir en el backend.
        this.ofertasService.actualizarPostulacion(oferta.id, nuevoEstado).subscribe({
            next: (respuesta) => {
                if (respuesta.exito) {
                    // Confirmar con los datos reales del backend.
                    oferta.estado_postulacion = respuesta.datos.estado_postulacion;
                    this.postulacionActualizada.emit();
                    this.mensajes?.add({ severity: 'success', summary: 'Postulación guardada',
                        detail: `Postulación actualizada: ${this.textoPostulacion(oferta.estado_postulacion)}` });
                } else {
                    // Revertir si el backend respondió pero con error lógico.
                    oferta.estado_postulacion = estadoAnterior;
                    this.postulacionActualizada.emit();
                    notificarError();
                }
                finalizar();
            },
            error: () => {
                // Revertir si falló la red o el servidor.
                oferta.estado_postulacion = estadoAnterior;
                this.postulacionActualizada.emit();
                notificarError();
                finalizar();
            }
        });
    }

    // Alterna la selección de una oferta individual.
    toggleSeleccion(id: number): void {
        if (this.modoDemo() || this.evaluacionOcupada() || this.procesandoBulk()) return;
        this.confirmandoReevaluacion.set(false);
        this.excluidasSeleccion.set(0);
        const actual = new Set(this.seleccionadas());
        if (actual.has(id)) {
            actual.delete(id);
        } else {
            actual.add(id);
        }
        this.seleccionadas.set(actual);
    }

    // Alterna la selección de las ofertas de la página visible sin alterar otras páginas.
    toggleSeleccionarTodas(visibles = this.ofertas()): void {
        if (this.modoDemo() || this.evaluacionOcupada() || this.procesandoBulk()) return;
        this.confirmandoReevaluacion.set(false);
        this.excluidasSeleccion.set(0);
        const ids = new Set(this.seleccionadas());
        const desmarcar = visibles.every(o => ids.has(o.id));
        for (const oferta of visibles) {
            if (desmarcar) ids.delete(oferta.id);
            else ids.add(oferta.id);
        }
        this.seleccionadas.set(ids);
    }

    // Selecciona todas las ofertas elegibles del conjunto filtrado actual.
    seleccionarTodasFiltradas(): void {
        if (this.modoDemo() || this.evaluacionOcupada() || this.procesandoBulk() || this.revalidacionPausada()
            || (!this.esVistaCards() && this.filtradoTablaPendiente())) return;
        this.confirmandoReevaluacion.set(false);
        this.excluidasSeleccion.set(0);
        this.seleccionadas.set(new Set(this.ofertasElegiblesFiltradas().map(o => o.id)));
    }

    // Limpia la selección global actual.
    limpiarSeleccion(): void {
        this.seleccionadas.set(new Set());
        this.estadoBulkSeleccionado = null;
        this.confirmandoReevaluacion.set(false);
        this.excluidasSeleccion.set(0);
        this.ultimosIdsAccionMasiva = [];
    }

    // Quita de la selección únicamente los IDs visibles en la página actual.
    deseleccionarPaginaVisible(): void {
        const pagina = new Set(this.idsAccionMasivaPagina());
        if (pagina.size === 0) return;
        this.seleccionadas.update(actual => new Set([...actual].filter(id => !pagina.has(id))));
        this.estadoBulkSeleccionado = null;
        this.confirmandoReevaluacion.set(false);
        this.excluidasSeleccion.set(0);
    }

    // Aplica la acción masiva de estado únicamente sobre las ofertas seleccionadas de la página visible.
    aplicarAccionMasiva(): void {
        if (this.modoDemo() || this.evaluacionOcupada() || this.procesandoBulk() || this.hayPostulacionesPendientes() ||
            !this.opcionesAccionMasiva.some(o => o.value === this.estadoBulkSeleccionado)) return;
        const visibles = new Set(this.ofertasVisiblesActuales().map(o => o.id));
        const idsPagina = this.revalidacionPausada()
            ? [...this.seleccionadas()].filter(id => visibles.has(id))
            : this.revalidarSeleccionFiltrada(true).filter(id => visibles.has(id));
        if (idsPagina.length === 0) return;
        this.ultimosIdsAccionMasiva = [...idsPagina];
        this.bulkEmitida.set(true);
        // Cubro el mismo turno hasta que el padre propague su bloqueo, sin trabar un rechazo previo al HTTP.
        queueMicrotask(() => this.bulkEmitida.set(false));
        this.accionMasiva.emit({ ids: idsPagina, estadoPostulacion: this.estadoBulkSeleccionado! });
    }
}
