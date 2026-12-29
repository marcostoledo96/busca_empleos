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
        this.limpiarSeleccion();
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
    readonly conciliacionMasiva = input<{ idsReintentables: number[] } | null>(null);
    readonly alcanceSeleccion = input('');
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
    readonly filtradoTablaPendiente = signal(false);

    onFiltrado(): void {
        const tabla = this.tabla();
        if (this.filtradoTablaPendiente() && tabla) {
            // Ordenar puede aplicar el filtro vigente antes del temporizador de PrimeNG.
            // No dejo que una segunda aplicación vuelva a la primera página.
            clearTimeout(tabla.filterTimeout);
            tabla.filterTimeout = null;
        }
        this.filtradoTablaPendiente.set(false);
        // Las tarjetas ya reflejan el filtro: su selección posterior puede seguir siendo válida.
        if (this.algunaSeleccionada()) this.revalidarSeleccion();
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
        // Al reemplazar value, PrimeNG reemite el orden después de ordenar y filtrar.
        if (this.ultimoOrden && (orden.field !== this.ultimoOrden.field || orden.order !== this.ultimoOrden.order)) {
            this.limpiarSeleccion();
        } else if (!this.esVistaCards() && this.algunaSeleccionada()) {
            this.revalidarSeleccion();
        }
        this.ultimoOrden = { field: orden.field, order: orden.order };
    }

    constructor() {
        // Conservo IDs estables al refrescar; excluyo los que ya no pertenecen
        // a esta vista y vuelvo a pedir confirmación con los datos actuales.
        effect(() => {
            const idsVisibles = new Set(this.ofertas().map(oferta => oferta.id));
            untracked(() => {
                this.seleccionadas.update(ids => new Set([...ids].filter(id => idsVisibles.has(id))));
                this.confirmandoReevaluacion.set(false);
                const pagina = Math.max(0, Math.min(this.paginaActualCards(), this.totalPaginasCards() - 1));
                if (pagina !== this.paginaActualCards()) this.limpiarSeleccion();
                this.paginaActualCards.set(pagina);
                if (this.esVistaCards() && this.algunaSeleccionada()) this.revalidarSeleccion();
            });
        });
        effect(() => {
            const resultado = this.conciliacionMasiva();
            if (!resultado) return;
            untracked(() => {
                const permitidas = new Set(resultado.idsReintentables);
                this.seleccionadas.update(ids => new Set([...ids].filter(id => permitidas.has(id))));
                this.revalidarSeleccion();
                this.confirmandoReevaluacion.set(false);
            });
        });
        effect(() => {
            this.alcanceSeleccion();
            this.accionMasivaConfirmada();
            untracked(() => {
                this.limpiarSeleccion();
                this.bulkEmitida.set(false);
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
        if (this.esVistaCards()) return this.ofertasPaginadasCards();
        if (this.filtradoTablaPendiente()) return [];
        const actuales = new Set(this.ofertas().map(o => o.id));
        const tabla = this.tabla();
        const inicio = tabla?.first || 0;
        return (tabla?.filteredValue ?? tabla?.value ?? this.ofertas()).slice(inicio, inicio + (tabla?.rows || 20))
            .filter(o => actuales.has(o.id));
    }

    private revalidarSeleccion(): number[] {
        const visibles = new Set(this.ofertasVisiblesActuales().map(o => o.id));
        const ids = [...this.seleccionadas()].filter(id => visibles.has(id));
        this.seleccionadas.set(new Set(ids));
        return ids;
    }

    esReciente(oferta: Oferta): boolean {
        return esRecienteParaReevaluar(oferta);
    }

    readonly seleccionReevaluable = computed(() => {
        const ids = this.seleccionadas();
        return ids.size > 0 && ids.size <= 200 && this.ofertas()
            .filter(o => ids.has(o.id) && Number.isSafeInteger(o.id) && o.id > 0 && this.esReciente(o)).length === ids.size;
    });

    readonly puedeReevaluar = computed(() => this.lecturaEvaluacionConfirmada()
        && !this.evaluacionOcupada() && !this.procesandoBulk() && !this.hayPostulacionesPendientes() && this.seleccionReevaluable());

    solicitarReevaluacion(): void {
        if (!this.seleccionReevaluable()) return;
        this.revalidarSeleccion();
        if (this.modoDemo() || !this.puedeReevaluar()) return;
        this.confirmandoReevaluacion.set(true);
    }

    confirmarReevaluacion(): void {
        if (!this.seleccionReevaluable()) return;
        const ids = this.revalidarSeleccion();
        if (!this.confirmandoReevaluacion() || this.modoDemo() || !this.puedeReevaluar()) return;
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

    // Ofertas filtradas por el buscador de la vista cards.
    readonly ofertasFiltradasCards = computed<Oferta[]>(() =>
        this.filtros.filter(this.ofertas(), this.camposBusqueda(), this.filtroTextoCards(), 'contains')
    );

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

    // Cambia de página en la vista cards.
    irAPaginaCards(pagina: number): void {
        if (pagina >= 0 && pagina < this.totalPaginasCards()) {
            this.limpiarSeleccion();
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
        this.limpiarSeleccion();
        this.volverAPrimeraPagina();
        const tabla = this.tabla();
        if (!tabla) return;
        // Mientras PrimeNG difiere el filtro, la página anterior no autoriza acciones.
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
        const actual = new Set(this.seleccionadas());
        if (actual.has(id)) {
            actual.delete(id);
        } else {
            actual.add(id);
        }
        this.seleccionadas.set(actual);
    }

    // Alterna la selección de todas las ofertas visibles.
    toggleSeleccionarTodas(visibles = this.ofertas()): void {
        if (this.modoDemo() || this.evaluacionOcupada() || this.procesandoBulk()) return;
        this.confirmandoReevaluacion.set(false);
        const ids = new Set(this.seleccionadas());
        const desmarcar = visibles.every(o => ids.has(o.id));
        for (const oferta of visibles) {
            if (desmarcar) ids.delete(oferta.id);
            else ids.add(oferta.id);
        }
        this.seleccionadas.set(ids);
    }

    // Limpia la selección actual.
    limpiarSeleccion(): void {
        this.seleccionadas.set(new Set());
        this.estadoBulkSeleccionado = null;
        this.confirmandoReevaluacion.set(false);
    }

    // Aplica la acción masiva y emite el evento al padre para confirmación.
    aplicarAccionMasiva(): void {
        if (this.modoDemo() || this.evaluacionOcupada() || this.procesandoBulk() || this.hayPostulacionesPendientes() ||
            !this.opcionesAccionMasiva.some(o => o.value === this.estadoBulkSeleccionado)) return;
        const ids = this.revalidarSeleccion();
        if (ids.length === 0) return;
        this.bulkEmitida.set(true);
        // Cubro el mismo turno hasta que el padre propague su bloqueo, sin trabar un rechazo previo al HTTP.
        queueMicrotask(() => this.bulkEmitida.set(false));
        this.accionMasiva.emit({ ids, estadoPostulacion: this.estadoBulkSeleccionado! });
    }
}
