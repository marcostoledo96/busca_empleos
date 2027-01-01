// Controlador de ofertas — maneja las requests HTTP para consultar ofertas.
//
// ¿Qué es un controlador? Es la capa que recibe la request HTTP (lo que
// manda el frontend o un cliente como Postman), extrae los datos que necesita
// (query params, body, etc.), llama al modelo/servicio correspondiente,
// y envía la respuesta JSON al cliente.
//
// Los controladores deben ser FINOS: no tienen lógica de negocio.
// Solo traducen HTTP → llamada al modelo → respuesta JSON.
// Es como un mozo en un restaurante: toma tu pedido, se lo lleva a la cocina,
// y te trae el plato. No cocina.

const modeloOferta = require('../modelos/oferta');
const modeloPreferencia = require('../modelos/preferencia');
const { crearFirmaCriterios, obtenerVigenciaEvaluacion } = require('../servicios/evaluacion/identidad-evaluacion');
const { obtenerSituacionEvaluacion, obtenerUltimoIntentoEvaluacion } = require('../servicios/evaluacion/situacion-evaluacion');
const baseDatos = require('../config/base-datos');
const { normalizarIdPlataforma } = require('../config/plataformas');

function proyectarOferta(oferta) {
    const explicacion = oferta.explicacion_evaluacion;
    const diagnostico = ['aviso_insuficiente', 'perfil_por_confirmar'].includes(obtenerUltimoIntentoEvaluacion(oferta));
    const publicada = diagnostico ? { ...oferta, evaluacion_error_mensaje: null } : oferta;
    if (!explicacion || (!Object.hasOwn(explicacion, 'hash_oferta') && !Object.hasOwn(explicacion, 'decision_binaria'))) return publicada;
    const { hash_oferta, decision_binaria, ...explicacionPublica } = explicacion;
    return { ...publicada, explicacion_evaluacion: decision_binaria && !Object.keys(explicacionPublica).length ? null : explicacionPublica };
}

async function agregarVigencia(ofertas, soloLectura = false) {
    const prefs = soloLectura
        ? await modeloPreferencia.obtenerPreferencias({ soloLectura: true })
        : await modeloPreferencia.obtenerPreferencias();
    const firma = prefs ? crearFirmaCriterios(prefs) : null;
    return ofertas.map(oferta => ({
        ...proyectarOferta(oferta),
        vigencia_evaluacion: obtenerVigenciaEvaluacion(oferta, firma),
        situacion_evaluacion: obtenerSituacionEvaluacion(oferta),
        ultimo_intento_evaluacion: obtenerUltimoIntentoEvaluacion(oferta),
    }));
}

function validarIdEnteroPositivo(idParam) {
    if (typeof idParam !== 'string' && typeof idParam !== 'number') {
        return null;
    }
    const idStr = String(idParam).trim();
    if (!/^\d+$/.test(idStr)) {
        return null;
    }
    const id = Number(idStr);
    if (!Number.isSafeInteger(id) || id <= 0) {
        return null;
    }
    return id;
}

/**
 * GET /api/ofertas
 * Retorno la lista de ofertas, con filtros y sorting opcionales por query params.
 *
 * Query params soportados:
 * - estado: 'pendiente' | 'aprobada' | 'rechazada'
 * - plataforma: 'linkedin' | 'computrabajo' | 'indeed' | 'bumeran' | ...
 *   Se aceptan tanto ids internos ('google_jobs') como slugs HTTP ('google-jobs').
 *   El controlador normaliza slugs a ids internos antes de pasar al modelo.
 * - estado_postulacion: 'no_postulado' | 'cv_enviado' | 'en_proceso' | 'descartada'
 * - ordenar_por: 'fecha_extraccion' | 'fecha_publicacion' | 'porcentaje_match' | 'titulo' | 'empresa' | 'estado_evaluacion'
 * - direccion: 'ASC' | 'DESC'
 *
 * Ejemplo: GET /api/ofertas?estado=aprobada&ordenar_por=porcentaje_match&direccion=DESC
 */
async function listarOfertas(req, res) {
    const filtros = {};

    if (req.query.alcance !== undefined && !['reciente', 'completo'].includes(req.query.alcance)) {
        return res.status(400).json({
            exito: false,
            error: "El campo alcance debe ser 'reciente' o 'completo'.",
        });
    }
    if (req.query.alcance === 'completo') filtros.alcance = 'completo';
    if (req.query.estado) filtros.estado = req.query.estado;
    // Normalizo el filtro de plataforma: si el cliente manda 'google-jobs',
    // lo convierto a 'google_jobs' para que coincida con el valor almacenado en BD.
    if (req.query.plataforma) {
        const plataformaNormalizada = normalizarIdPlataforma(req.query.plataforma);
        if (plataformaNormalizada) {
            filtros.plataforma = plataformaNormalizada;
        } else {
            // Si no es un id/slug conocido, paso el valor original
            // y dejo que el modelo lo maneje (devolverá 0 resultados).
            filtros.plataforma = req.query.plataforma;
        }
    }
    if (req.query.estado_postulacion) filtros.estado_postulacion = req.query.estado_postulacion;
    if (req.query.ordenar_por) filtros.ordenar_por = req.query.ordenar_por;
    if (req.query.direccion) filtros.direccion = req.query.direccion;
    if (req.query.limite_pagina) filtros.limite_pagina = req.query.limite_pagina;
    if (req.query.pagina) filtros.pagina = req.query.pagina;

    const resultado = await modeloOferta.obtenerOfertas(filtros);

    // Compatibilidad con mocks legacy que retornan un array directamente.
    const esArrayLegacy = Array.isArray(resultado);
    const ofertas = esArrayLegacy ? resultado : resultado.ofertas;
    const total = esArrayLegacy ? resultado.length : resultado.total;
    const pagina = esArrayLegacy ? 1 : resultado.pagina;
    const limitePagina = esArrayLegacy ? ofertas.length : resultado.limite_pagina;

    res.json({
        exito: true,
        datos: await agregarVigencia(ofertas, true),
        total,
        pagina,
        limite_pagina: limitePagina,
    });
}

async function sincronizarOfertas(req, res) {
    const limite = Number(req.query.limite ?? 500);
    if (!Number.isInteger(limite) || limite < 100 || limite > 500) {
        return res.status(400).json({
            exito: false,
            error: 'limite debe ser un entero entre 100 y 500.',
        });
    }

    if (req.query.alcance !== undefined && !['reciente', 'completo'].includes(req.query.alcance)) {
        return res.status(400).json({
            exito: false,
            error: "El campo alcance debe ser 'reciente' o 'completo'.",
        });
    }

    try {
        const argumentos = {
            limite,
            cursor: req.query.cursor,
            ...(req.query.alcance === 'completo' ? { alcance: 'completo' } : {}),
        };
        const resultado = await modeloOferta.obtenerBloqueSincronizacion(argumentos);
        return res.json({ exito: true, ...resultado, datos: await agregarVigencia(resultado.datos, true) });
    } catch (error) {
        const statusPorCodigo = {
            CURSOR_SINCRONIZACION_INVALIDO: 400,
            SINCRONIZACION_INVALIDADA: 409,
        };
        const status = statusPorCodigo[error.codigo];
        if (!status) throw error;
        return res.status(status).json({
            exito: false,
            codigo: error.codigo,
            error: error.message,
        });
    }
}

/**
 * GET /api/ofertas/estadisticas
 * Retorno el conteo de ofertas agrupado por estado de evaluación.
 * El dashboard usa estos números para mostrar un resumen rápido.
 */
async function obtenerEstadisticas(req, res) {
    const estadisticas = await modeloOferta.obtenerEstadisticas();

    res.json({
        exito: true,
        datos: estadisticas,
    });
}

/**
 * GET /api/ofertas/diagnostico/persistencia
 * Retorno información mínima para verificar que la API está leyendo
 * la base correcta y cuántas ofertas persistidas ve en este momento.
 */
async function obtenerDiagnosticoPersistencia(req, res) {
    // Este endpoint expone metadatos internos de la base de datos.
    // Solo se habilita si la variable explícita está seteada, nunca en producción por defecto.
    const habilitado = process.env.HABILITAR_DIAGNOSTICO_PERSISTENCIA === 'true';

    if (!habilitado || process.env.NODE_ENV === 'production') {
        return res.status(404).json({ exito: false, error: 'No encontrado' });
    }

    const diagnostico = await baseDatos.obtenerDiagnosticoPersistencia();

    const conexion = diagnostico.conexion || {};

    const sanitizado = {
        base_de_datos: conexion.base_datos_actual || null,
        tabla_ofertas_existe: conexion.tabla_ofertas_existe || false,
        total_ofertas: conexion.total_ofertas || 0,
        estrategia: diagnostico.resumen?.estrategia || null,
        ssl_activo: diagnostico.resumen?.usaSsl || false,
        fecha_consulta: new Date().toISOString(),
    };

    res.json({
        exito: true,
        datos: sanitizado,
    });
}

/**
 * GET /api/ofertas/:id
 * Retorno una oferta específica por su ID.
 * Si el ID no es válido, retorno 400. Si no existe, retorno 404.
 */
async function obtenerOferta(req, res) {
    // Valido que el ID sea un número entero positivo.
    // Esto es validación en el BOUNDARY del sistema (la API HTTP),
    // que es donde corresponde validar input externo.
    const id = validarIdEnteroPositivo(req.params.id);

    if (id === null) {
        return res.status(400).json({
            exito: false,
            error: 'El ID debe ser un número entero positivo.',
        });
    }

    const oferta = await modeloOferta.obtenerOfertaPorId(id);

    if (!oferta) {
        return res.status(404).json({
            exito: false,
            error: 'Oferta no encontrada.',
        });
    }

    res.json({
        exito: true,
        datos: (await agregarVigencia([oferta]))[0],
    });
}

/**
 * PATCH /api/ofertas/:id/postulacion
 * Actualizo el estado de postulación de una oferta.
 *
 * Body: { estado_postulacion: 'no_postulado' | 'cv_enviado' | 'en_proceso' | 'descartada' }
 */
async function actualizarPostulacion(req, res) {
    const id = validarIdEnteroPositivo(req.params.id);

    if (id === null) {
        return res.status(400).json({
            exito: false,
            error: 'El ID debe ser un número entero positivo.',
        });
    }

    const { estado_postulacion } = req.body;
    const estadosValidos = ['no_postulado', 'cv_enviado', 'en_proceso', 'descartada'];

    if (!estado_postulacion || !estadosValidos.includes(estado_postulacion)) {
        return res.status(400).json({
            exito: false,
            error: `El estado_postulacion debe ser uno de: ${estadosValidos.join(', ')}.`,
        });
    }

    const oferta = await modeloOferta.actualizarPostulacion(id, estado_postulacion);

    if (!oferta) {
        return res.status(404).json({
            exito: false,
            error: 'Oferta no encontrada.',
        });
    }

    res.json({
        exito: true,
        datos: proyectarOferta(oferta),
        mensaje: `Estado de postulación actualizado a '${estado_postulacion}'.`,
    });
}

/**
 * PATCH /api/ofertas/bulk/postulacion
 * Actualizo el estado de postulación de múltiples ofertas en una sola operación.
 *
 * Body: { ids: [1, 2, 3], estado_postulacion: 'descartada' }
 *
 * ¿Por qué PATCH y no POST? Porque PATCH modifica recursos existentes
 * sin reemplazarlos. Es semánticamente correcto para actualizaciones parciales.
 */
async function actualizarPostulacionMasiva(req, res) {
    const { ids, estado_postulacion } = req.body;

    // Valido que ids sea un array no vacío de números enteros positivos.
    if (
        !Array.isArray(ids) ||
        ids.length === 0 ||
        !ids.every(id => Number.isInteger(id) && id > 0)
    ) {
        return res.status(400).json({
            exito: false,
            error: 'El campo ids debe ser un array no vacío de números enteros positivos.',
        });
    }

    const MAXIMO_BULK = 200;
    if (ids.length > MAXIMO_BULK) {
        return res.status(400).json({
            exito: false,
            error: `No se pueden procesar más de ${MAXIMO_BULK} IDs en una sola operación.`,
        });
    }

    const estadosValidos = ['no_postulado', 'cv_enviado', 'en_proceso', 'descartada'];

    if (!estado_postulacion || !estadosValidos.includes(estado_postulacion)) {
        return res.status(400).json({
            exito: false,
            error: `El estado_postulacion debe ser uno de: ${estadosValidos.join(', ')}.`,
        });
    }

    const actualizadas = await modeloOferta.actualizarPostulacionMasiva(ids, estado_postulacion);

    res.json({
        exito: true,
        datos: { actualizadas },
        mensaje: `${actualizadas} oferta(s) actualizadas a '${estado_postulacion}'.`,
    });
}

/**
 * PATCH /api/ofertas/:id/descripcion
 * Actualizo manualmente la descripción de una oferta.
 *
 * Body: { descripcion: 'texto de 20 a 50000 caracteres' }
 */
async function actualizarDescripcion(req, res) {
    const id = validarIdEnteroPositivo(req.params.id);

    if (id === null) {
        return res.status(400).json({
            exito: false,
            error: 'El ID debe ser un número entero positivo.',
        });
    }

    const { descripcion } = req.body;

    if (typeof descripcion !== 'string' || descripcion.trim() === '') {
        return res.status(400).json({
            exito: false,
            error: 'La descripción es obligatoria y debe ser un texto no vacío.',
        });
    }

    const descripcionLimpia = descripcion.trim();
    if (descripcionLimpia.length < 20 || descripcionLimpia.length > 50000) {
        return res.status(400).json({
            exito: false,
            error: 'La descripción debe tener entre 20 y 50.000 caracteres.',
        });
    }

    const oferta = await modeloOferta.actualizarDescripcionManual(id, descripcionLimpia);

    if (!oferta) {
        return res.status(404).json({
            exito: false,
            error: 'Oferta no encontrada.',
        });
    }

    const ofertaConVigencia = (await agregarVigencia([oferta]))[0];

    res.json({
        exito: true,
        datos: ofertaConVigencia,
        mensaje: 'Descripción actualizada correctamente. Se programó la reevaluación de la oferta.',
    });
}

/** PATCH /api/ofertas/:id/seguimiento: omitir conserva; null limpia. */
async function actualizarSeguimiento(req, res) {
    const id = validarIdEnteroPositivo(req.params.id);
    if (id === null) {
        return res.status(400).json({ exito: false, error: 'El ID debe ser un número entero positivo.' });
    }
    const cambios = req.body;
    const campos = ['fecha_postulacion', 'nota_postulacion'];
    if (!cambios || Array.isArray(cambios) || typeof cambios !== 'object'
        || Object.keys(cambios).length === 0 || Object.keys(cambios).some(campo => !campos.includes(campo))) {
        return res.status(400).json({ exito: false, error: 'Debo recibir fecha_postulacion o nota_postulacion, sin otros campos.' });
    }
    if (Object.hasOwn(cambios, 'fecha_postulacion') && cambios.fecha_postulacion !== null) {
        const fecha = cambios.fecha_postulacion;
        // Comparo los componentes UTC solo para validar el calendario; no convierto el valor persistido.
        const valida = typeof fecha === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(fecha)
            && fecha.slice(0, 4) !== '0000'
            && Number.isFinite(Date.parse(`${fecha}T00:00:00Z`))
            && new Date(`${fecha}T00:00:00Z`).toISOString().slice(0, 10) === fecha;
        if (!valida) {
            return res.status(400).json({ exito: false, error: 'fecha_postulacion debe ser una fecha real YYYY-MM-DD o null.' });
        }
    }
    if (Object.hasOwn(cambios, 'nota_postulacion') && cambios.nota_postulacion !== null
        && (typeof cambios.nota_postulacion !== 'string' || [...cambios.nota_postulacion].length > 4000)) {
        return res.status(400).json({ exito: false, error: 'nota_postulacion debe ser un texto de hasta 4000 caracteres o null.' });
    }
    const oferta = await modeloOferta.actualizarSeguimiento(id, cambios);
    if (!oferta) return res.status(404).json({ exito: false, error: 'Oferta no encontrada.' });
    return res.json({ exito: true, datos: proyectarOferta(oferta), mensaje: 'Seguimiento actualizado correctamente.' });
}

module.exports = {
    actualizarSeguimiento,
    listarOfertas,
    sincronizarOfertas,
    obtenerEstadisticas,
    obtenerDiagnosticoPersistencia,
    obtenerOferta,
    actualizarPostulacion,
    actualizarPostulacionMasiva,
    actualizarDescripcion,
};
