// Wrapper genérico para todas las respuestas de nuestra API REST.
// El backend siempre responde con { exito, datos/error, ... }.
export interface RespuestaApi<T> {
    exito: boolean;
    datos: T;
    total?: number;
    error?: string;
}

export interface RespuestaPreferencias<T> extends RespuestaApi<T> {
    firma_criterios_evaluacion?: string;
    cambio_criterios?: boolean;
}

export type AlcanceHistorial = 'reciente' | 'completo';

// Consumo el inicio asincrónico tal como lo devuelve el backend, sin wrapper datos.
export interface InicioEvaluacion {
    exito: boolean;
    mensaje: string;
    en_curso: boolean;
    ejecucion_id?: string | null;
    cantidad?: number;
    periodo_dias?: number;
    alcance?: AlcanceHistorial;
}

export interface RespuestaSincronizacionOfertas<T> extends RespuestaApi<T[]> {
    fecha_corte: string;
    max_id: number;
    total_inicial: number;
    cursor_siguiente: string | null;
    completada: boolean;
}

export interface EstadoOperativoSincronizacion {
    estado: 'en_progreso' | 'cancelada' | 'completada' | 'fallida';
    fecha_corte: string;
    max_id: number;
    total_inicial: number;
    recibidos: number;
    duplicados: number;
}

// Renderizo el contrato común del backend, sin inferir capacidades por proveedor.
export interface ResumenBusqueda {
    plataforma: string;
    nombre: string;
    habilitada: boolean;
    ejecutable: boolean;
    motivoOmision?: string;
    terminos: string[];
    ubicacion: string[];
    ventanaDias: number | null;
    maxResultados: number | null;
    filtros: Record<string, unknown>;
    consultasEfectivas?: string[] | Record<string, unknown>;
    equivalenciasAplicadas?: Record<string, string | string[]>;
    equivalenciasSugeridas?: Record<string, string[]>;
    advertencias: string[];
    consultasEjecutadas?: string[] | number;
    consultasOmitidas?: string[] | number;
    consultasOmitidasPorPresupuesto?: string[];
    motivoFinalizacion?: string;
    totalCrudos?: number;
    totalElegibles?: number;
    duplicadasDescartadas?: number;
    antiguasDescartadas?: number;
    sinFechaConocida?: number;
    ofertas_actualizadas?: number;
    ofertas_reapariciones?: number;
    origen: {
        terminos: 'ejecucion' | 'preferencias' | 'defecto' | 'fijo';
        ubicacion: 'ejecucion' | 'preferencias' | 'defecto' | 'fijo';
    };
}

export type EstadoFuente = 'completada' | 'sin_resultados' | 'parcial' | 'error' | 'timeout' | 'cancelada' | 'sin_credenciales' | 'deshabilitada' | 'omitida' | 'interrumpida' | 'ejecutando';

export interface ErrorFuente {
    tipo: string;
    codigoHttp?: number;
    mensaje?: string;
}

// El resumen durable omite nombres, mensajes y métricas no atribuibles.
export interface ResultadoFuente {
    plataforma: string;
    nombre?: string;
    estado: EstadoFuente;
    estadoScraping?: EstadoFuente;
    nuevas?: number | null;
    actualizadas?: number | null;
    reapariciones?: number | null;
    duplicadas?: number | null;
    duplicadasDescartadas?: number | null;
    idiomaDescartadas?: number | null;
    antiguasDescartadas?: number | null;
    totalCrudos?: number | null;
    totalElegibles?: number | null;
    peticionesRealizadas?: number | null;
    consultasEjecutadas?: number | null;
    errores?: ErrorFuente[];
    motivoFinalizacion?: string;
    duracionMs?: number | null;
    run_id?: string | null;
    checkpoint?: {
        termino_indice: number;
        termino: string | null;
        pagina_confirmada: number;
        pagina_siguiente: number;
        item_offset?: number;
    };
    resultadosConsultas?: {
        consulta: string | null;
        estado: EstadoFuente;
        peticionesRealizadas: number | null;
        totalCrudos: number | null;
        errores: ErrorFuente[];
    }[];
}

export interface ResultadoBusqueda {
    estado?: EstadoFuente;
    estadoScraping?: EstadoFuente;
    estadoEvaluacion?: EstadoFuente;
    fuentes?: ResultadoFuente[];
    configuracion?: ResumenBusqueda[];
    historial?: { id: number | string; guardado: boolean; error?: string };
    errorHistorial?: string;
}

export interface EjecucionBusqueda {
    id: number | string;
    tipo: 'individual' | 'ciclo_manual' | 'cron';
    inicio: string;
    fin: string | null;
    estado: EstadoFuente;
    duracion_ms: number | string;
    resumen: ResultadoBusqueda & { motivoFinalizacion?: string; evaluacionGlobal?: boolean };
}

export interface InicioAutomatizacion {
    cicloId?: string;
    soloExtraccion?: boolean;
    configuracion?: ResumenBusqueda[];
}

export interface PasoTandaAcotada {
    nombre: string;
    label: string;
    estado: 'pendiente' | 'procesando' | 'completada' | 'error' | 'omitida' | 'cancelada' | 'parcial';
    cantidad?: number;
    motivo?: string;
}

export interface ProgresoTandaAcotada {
    tandaId: string | null;
    solicitudId?: string | null;
    iniciadaEn?: string | null;
    activo: boolean;
    estado: string;
    porcentaje: number;
    pasos: PasoTandaAcotada[];
    extraccion: {
        fuente: string;
        consulta: string;
        ubicacion: string;
        estado?: string;
        peticiones: number;
        recibidasCrudas: number;
        elegibles: number;
        descartadasIdioma: number;
        duplicadasIntraRun: number;
        errores?: Array<{ tipo: string; codigoHttp?: number }>;
    } | null;
    guardado: {
        modo: string;
        duplicadasOmitidas: number;
        historicasActualizadas: number;
        insertadas: number;
        omitidasPorTope: number;
        omitidasPorDetencion?: number;
        erroresGuardado: number;
        pendientesConciliar?: Array<{
            indice: number;
            titulo: string | null;
            url: string | null;
            motivo: string;
            error?: string;
            confirmacionPendiente?: boolean;
            resultadoTardio?: string;
            idConfirmadoTardio?: number;
        }>;
        idsInsertados: number[];
    } | null;
    evaluacion: {
        loteId?: number | null;
        cierreLoteConfirmado?: boolean;
        estado: string;
        total: number | null;
        procesadas: number;
        evaluadas?: number;
        porcentaje: number;
        idsProcesados?: number[];
        idsEvaluados?: number[];
        aprobadas?: number;
        rechazadas?: number;
        por_confirmar?: number;
        errores_tecnicos?: number;
        supersedidas?: number;
        sin_evaluar?: number;
        perfiles_por_confirmar?: number;
        errores?: number;
        no_procesadas_por_corte?: number;
        no_procesadas_por_cancelacion?: number;
        no_procesadas_por_error?: number;
        detalle?: Array<{
            id: number;
            titulo: string;
            estado: string;
            situacion: string;
            supersedida?: boolean;
            porcentaje_match: number | null;
            error: boolean;
            codigo_error: string | null;
            razon: string | null;
            ultimo_intento_evaluacion?: 'perfil_por_confirmar';
            cantidad_intentos_http?: number;
            intentos_http?: number[];
        }>;
    } | null;
    limites: {
        maxTerminosComputrabajo?: number;
        maxPaginasComputrabajo?: number;
        maxPeticionesComputrabajo?: number;
        maxDetallesComputrabajo?: number;
        maxOfertasNuevas: number;
        maxSolicitudesHttpIa: number;
        maxDuracionMs: number;
        maxPresupuestoUsd: number;
        solicitudesHttpUsadas: number;
        duracionMs: number;
        costoReservadoNanoUsd: number;
        costoReservadoUsd: number;
        costoUsoEstimadoNanoUsd: number | null;
        costoUsoEstimadoUsd: number | null;
        costoUsoParcialConocidoNanoUsd?: number;
        costoUsoParcialConocidoUsd?: number;
        intentosSinUso?: number;
        intentosModeloDivergente?: number;
        estadoCostoUso?: string;
        modeloEfectivo: string;
        motivoCorte: string | null;
        motivoCierre?: string | null;
        intentosHttp?: Array<{
            intento: number;
            ofertaId: number | null;
        }>;
    } | null;
    error: string | null;
}

export interface CapturaCiegaEntradaTanda {
    intento: number;
    ofertaId: number | null;
    capturadoEn: string;
    textoExactoEnviado: string | null;
    bytesTextoOferta: number;
    huellaTextoOferta: string | null;
    huellaPayload: string;
    bytesPayload: number;
    huellaInstruccionesSistema: string | null;
    bytesInstruccionesSistema: number;
    modeloSolicitado: string;
    maxTokens: number;
}

export interface CapturaCiegaTandaAcotada {
    capturaDisponible: boolean;
    tandaId?: string;
    activa?: boolean;
    instanciaId: string;
    iniciadaEn?: string;
    finalizadaEn?: string | null;
    versionContratoEvaluacion?: string;
    firmaCriteriosEvaluacion?: string;
    huellaInstruccionesSistema?: string | null;
    modeloSolicitado?: string;
    maxEntradas?: number;
    intentosHttpIaEsperados?: number;
    cantidadCapturadas?: number;
    cantidadOfertasUnicas?: number;
    entradas?: CapturaCiegaEntradaTanda[];
    motivo?: string;
    tandaIdSolicitada?: string | null;
    tandaIdDisponible?: string | null;
}

// Respuesta específica de los endpoints de scraping.
export interface RespuestaScraping {
    fuente?: ResultadoFuente;
    historial?: { id: number | string; guardado: boolean; error?: string };
    mensaje: string;
    plataforma: string;
    ofertas_nuevas: number;
    ofertas_duplicadas: number;
    ofertas_actualizadas?: number;
    ofertas_reapariciones?: number;
    ofertas_errores?: number;
    total_extraidas: number;
    // Campos opcionales presentes solo cuando la plataforma está deshabilitada
    // por falta de credenciales (ej: InfoJobs sin INFOJOBS_CLIENT_ID/SECRET).
    // El frontend los usa para mostrar una advertencia informativa en lugar de
    // un toast de éxito engañoso con 0 extraídas.
    configuracion?: ResumenBusqueda;
    descartadas_por_idioma?: number;
    codigo_resultado?: string;
    advertencia?: string;
    max_resultados?: number;
    maxResultados?: number;
    ventana_dias?: number;
    ventanaDias?: number;
    consultas_ejecutadas?: string[] | number;
    consultasEjecutadas?: string[] | number;
    consultas_omitidas?: string[] | number;
    consultasOmitidas?: string[] | number;
    consultas_omitidas_por_presupuesto?: string[];
    consultasOmitidasPorPresupuesto?: string[];
    total_crudos?: number;
    totalCrudos?: number;
    total_elegibles?: number;
    totalElegibles?: number;
    duplicadas_descartadas?: number;
    duplicadasDescartadas?: number;
    antiguas_descartadas?: number;
    antiguasDescartadas?: number;
    sin_fecha_conocida?: number;
    sinFechaConocida?: number;
    motivo_finalizacion?: string;
    motivoFinalizacion?: string;
}

// Respuesta específica del endpoint de evaluación.
export interface RespuestaEvaluacion {
    mensaje: string;
    total_evaluadas: number;
    aprobadas: number;
    rechazadas: number;
    errores: number;
}

// Progreso en tiempo real de la evaluación IA (para polling).
export interface ProgresoEvaluacion {
    ejecucion_id?: string | null;
    por_confirmar?: number;
    bajo_umbral?: number;
    estado?: 'inactivo' | 'activo' | 'completado' | 'cancelado' | 'error';
    mensaje_error?: string | null;
    procesadas?: number;
    pendientes?: number;
    corte_global?: boolean;
    lote_actual?: number;
    total_lotes?: number;
    activo: boolean;
    total: number;
    evaluadas: number;
    aprobadas: number;
    rechazadas: number;
    errores: number;
    porcentaje: number;
}

// Estado del cron de automatización.
export interface EstadoAutomatizacion {
    activo: boolean;
    expresionCron: string | null;
    ultimaEjecucion: string | null;
    zonaHoraria?: string;
    errorCron?: string | null;
    ultimoResultado: ResultadoBusqueda | null;
}

// Respuesta al iniciar/detener el cron.
export interface RespuestaAutomatizacion {
    mensaje: string;
    datos?: EstadoAutomatizacion;
}

// Paso individual del progreso del ciclo completo.
export interface PasoProgreso {
    nombre: string;
    label: string;
    estado: 'pendiente' | 'procesando' | 'completada' | 'error' | 'omitida';
    motivo?: string;
    extraidas: number;
    ofertas_actualizadas?: number;
    ofertas_reapariciones?: number;
}

// Progreso del lote de IA asociado exclusivamente a este ciclo.
export interface ProgresoEvaluacionCiclo {
    estado: 'activo' | 'completado' | 'cancelado' | 'error';
    total: number | null;
    procesadas: number;
    errores: number;
    porcentaje: number;
    resultados?: { aprobadas: number; rechazadas: number; avisosInsuficientes: number; supersedidas: number };
}

// Progreso del ciclo automático completo.
export interface ProgresoAutomatizacion {
    cicloId?: string;
    soloExtraccion?: boolean;
    estado?: ResultadoBusqueda['estado'];
    evaluacion?: ProgresoEvaluacionCiclo | null;
    error?: string;
    configuracion?: ResumenBusqueda[];
    activo: boolean;
    pasos: PasoProgreso[];
    porcentaje: number;
}
