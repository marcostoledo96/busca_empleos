jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
const pool = require('../../src/config/base-datos');
const proveedor = require('../../src/config/deepseek');
const preferencias = require('../../src/modelos/preferencia');
const ofertas = require('../../src/modelos/oferta');
const servicio = require('../../src/servicios/servicio-evaluacion');
const controlador = require('../../src/controladores/controlador-evaluacion');
const lotes = require('../../src/modelos/evaluacion-lote');
const controladorOfertas = require('../../src/controladores/controlador-ofertas');
const { CASOS_MUESTRA_MATCHING } = require('../fixtures/casos-muestra-matching');
let filas, cache, lote, propietario, fallarId, fallarFinal, fallarCache, escrituras, clientes;
const respuesta = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const pausa = () => new Promise(resolve => setImmediate(resolve));
async function iniciar(ids = [1, 2]) {
    const res = respuesta();
    await controlador.ejecutarEvaluacion({ body: { ids, preferencias: { nombre: 'No guardado' } } }, res);
    for (let i = 0; i < 100 && propietario; i++) await pausa();
    expect(propietario).toBeNull();
    return res;
}
function progreso() {
    const res = respuesta();
    controlador.obtenerProgresoEvaluacion({}, res);
    return res.json.mock.calls[0][0].datos;
}
beforeEach(() => {
    jest.clearAllMocks();
    fallarId = null; fallarFinal = false; fallarCache = false; propietario = null;
    cache = new Map(); escrituras = []; clientes = []; lote = null;
    filas = [1, 2].map(id => ({
        id, titulo: `Desarrollo TypeScript junior ${id}`, descripcion: `Aplicaciones web ${id}`, modalidad: 'remoto',
        fecha_extraccion: new Date(Date.now() - 86400000).toISOString(),
        estado_evaluacion: 'aprobada', razon_evaluacion: 'Resultado anterior válido', porcentaje_match: 81,
        fecha_evaluacion: '2026-01-01T00:00:00.000Z', firma_criterios_evaluacion: 'firma anterior',
        prioridad_ia: true, puntaje_prioridad_ia: 3, evidencias_prioridad_ia: ['Copilot'], version_prioridad_ia: 'anterior',
        evaluacion_error_mensaje: null, estado_postulacion: 'cv_enviado', notas: 'Nota intacta',
        datos_originales: { texto: 'Conservo JSON original' },
    }));
    preferencias.obtenerPreferencias.mockResolvedValue({ nombre: 'Perfil guardado', stack_tecnologico: ['TypeScript'], zonas_preferidas: [] });
    proveedor.consultarDeepSeek.mockResolvedValue('{"match":true,"porcentaje":90,"razon":"Resultado nuevo"}');
    pool.connect.mockImplementation(async () => {
        const cliente = { release: jest.fn(), query: jest.fn(async (sql, valores) => {
            if (sql.includes('MAX(id)')) return { rows: [{ max_id: Math.max(...filas.map(fila => fila.id)) }] };
            if (sql.includes('string_agg')) return { rows: [{ total: filas.length, firma: 'snapshot-sintético' }] };
            if (sql.includes('ORDER BY id DESC') && sql.includes('LIMIT $4')) {
                const [, maxId, ultimoId, limite] = valores;
                return { rows: structuredClone(filas.filter(fila => fila.id <= maxId && fila.id < ultimoId)
                    .sort((a, b) => b.id - a.id).slice(0, limite)) };
            }
            if (sql.startsWith('BEGIN') || sql === 'COMMIT') return { rows: [] };
            if (sql.includes('pg_try_advisory_lock')) {
                const ok = propietario === null;
                if (ok) propietario = cliente;
                return { rows: [{ ok }] };
            }
            if (propietario === cliente) propietario = null;
            return { rows: [] };
        }) };
        clientes.push(cliente);
        return cliente;
    });
    pool.query.mockImplementation(async (sql, valores = []) => {
        if (sql.includes('GROUP BY estado_evaluacion')) {
            expect(sql).not.toMatch(/porcentaje_match\s*[<>]/);
            return { rows: Object.entries(Object.groupBy(filas, fila => fila.estado_evaluacion))
                .map(([estado_evaluacion, grupo]) => ({ estado_evaluacion, cantidad: grupo.length })) };
        }
        if (sql.includes('FROM ofertas WHERE (') && !sql.includes('WHERE id = $1')) {
            expect(sql).not.toMatch(/porcentaje_match\s*[<>]/);
            const campo = sql.match(/AND (estado_evaluacion) = \$1\b/)?.[1];
            const seleccion = campo ? filas.filter(fila => fila[campo] === valores[0]) : filas;
            return { rows: sql.startsWith('SELECT COUNT') ? [{ total: seleccion.length }] : structuredClone(seleccion) };
        }
        if (sql.includes('BTRIM(evaluacion_error_mensaje')) {
            const estados = ['estado_evaluacion', 'estado_postulacion'].map(campo => [campo, sql.match(new RegExp(`${campo} = '([^']+)'`))[1]]);
            const nulos = [...sql.matchAll(/AND (\w+) IS NULL/g)].map(([, campo]) => campo);
            const excluidos = [...sql.matchAll(/BTRIM\(evaluacion_error_mensaje, [^\n]+? != '([^']*)'/g)].map(([, mensaje]) => mensaje);
            return { rows: structuredClone(filas.filter(fila => fila.evaluacion_error_mensaje != null
                && !excluidos.includes(fila.evaluacion_error_mensaje.trim()) && estados.every(([campo, estado]) => fila[campo] === estado)
                && nulos.every(campo => fila[campo] == null))) };
        }
        if (sql.includes("WHERE estado_evaluacion = 'pendiente'") && !sql.includes('BTRIM')) {
            const excluido = sql.includes('evaluacion_error_mensaje IS DISTINCT FROM $1') ? valores[0] : undefined;
            return { rows: structuredClone(filas.filter(fila => fila.estado_evaluacion === 'pendiente'
                && (excluido === undefined || fila.evaluacion_error_mensaje !== excluido))) };
        }
        if (sql.includes('SELECT * FROM ofertas') || (sql.startsWith('SELECT *,') && sql.includes('FROM ofertas WHERE id = $1'))) {
            const seleccion = Array.isArray(valores[0]) ? filas.filter(fila => valores[0].includes(fila.id))
                : valores.length ? filas.filter(fila => fila.id === valores[0])
                    : filas.filter(fila => fila.estado_evaluacion === 'pendiente');
            return { rows: structuredClone(seleccion) };
        }
        if (sql.includes('SELECT resultado')) return { rows: cache.has(JSON.stringify(valores)) ? [{ resultado: structuredClone(cache.get(JSON.stringify(valores))) }] : [] };
        if (sql.includes('INSERT INTO evaluaciones_cache')) {
            if (fallarCache) throw new Error('Caché sintética no disponible');
            escrituras.push('cache');
            cache.set(JSON.stringify(valores.slice(0, 3)), JSON.parse(valores[3]));
            return { rows: [] };
        }
        if (sql.includes('INSERT INTO evaluacion_lotes')) {
            lote = { id: 1, estado: 'activo', total: valores[0], evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 };
            return { rows: [structuredClone(lote)] };
        }
        if (sql.includes('SELECT * FROM evaluacion_lotes')) return { rows: lote ? [structuredClone(lote)] : [] };
        if (sql.includes('UPDATE evaluacion_lotes')) {
            if (fallarFinal && sql.includes('finalizado_en')) { fallarFinal = false; throw new Error('Fallo final sintético'); }
            for (const [, campo, parametro] of sql.matchAll(/(\w+) = \$(\d+)/g)) {
                if (campo !== 'id') lote[campo] = valores[Number(parametro) - 1];
            }
            return { rows: [] };
        }
        if (sql.includes("SET estado_evaluacion = 'pendiente'")) {
            const recientes = filas.filter(fila => Date.now() - new Date(fila.fecha_extraccion).getTime() <= valores[0] * 86400000);
            recientes.forEach(fila => {
                for (const [, campo] of sql.matchAll(/(\w+)\s*=\s*NULL/g)) fila[campo] = null;
                fila.estado_evaluacion = 'pendiente'; fila.evaluacion_error_mensaje = 'REEVALUACION_SOLICITADA';
            });
            return { rows: structuredClone(recientes) };
        }
        if (sql.includes('UPDATE ofertas')) {
            const indiceId = Number(sql.match(/WHERE id = \$(\d+)/)[1]) - 1;
            const fila = filas.find(fila => fila.id === valores[indiceId]);
            if (fila.id === fallarId) throw new Error('Fallo UPDATE sintético');
            for (const [, campo, parametro] of sql.matchAll(/(\w+) = \$(\d+)/g)) {
                if (campo !== 'id') fila[campo] = sql.includes(`${campo} = $${parametro}::jsonb`) ? JSON.parse(valores[Number(parametro) - 1]) : valores[Number(parametro) - 1];
            }
            if (sql.includes('fecha_evaluacion = NOW()')) fila.fecha_evaluacion = '2026-05-01T00:00:00.000Z';
            escrituras.push(`oferta${fila.id}`);
            return { rows: [structuredClone(fila)] };
        }
        throw new Error(`Consulta inesperada: ${sql}`);
    });
});

const aclararKubernetes = (porcentaje = 80) => JSON.stringify({
    match: porcentaje >= 60, porcentaje, razon: 'Afinidad sintética.', explicacion: {
        por_confirmar: [{ requisito: 'Kubernetes', tipo: 'desconocido', evidencia_oferta: 'menciona Kubernetes', evidencia_perfil: '' }],
    },
});
const vetoKubernetesInventado = JSON.stringify({ match: false, porcentaje: 80, razon: 'Rechazo sintético.', explicacion: {
    exclusiones: [{ requisito: 'Kubernetes', tipo: 'obligatorio', evidencia_oferta: 'Kubernetes es obligatorio.', evidencia_perfil: 'No tengo Kubernetes' }],
} });

async function detalleOferta(id) {
    const res = respuesta();
    await controladorOfertas.obtenerOferta({ params: { id } }, res);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledTimes(1);
    return res.json.mock.calls[0][0].datos;
}

const prefBinaria = { stack_tecnologico: ['TypeScript'], conocimientos_ausentes: ['Active Directory'] };
const aprobar25 = '{"match":true,"porcentaje":25,"razon":"Coincide con el perfil sintético."}';
const rechazar90 = JSON.stringify({ match: false, porcentaje: 90, razon: 'No cumple el requisito confirmado.', explicacion: {
    exclusiones: [{ requisito: 'Active Directory', tipo: 'obligatorio', evidencia_oferta: 'Active Directory es obligatorio', evidencia_perfil: 'Active Directory' }],
} });

// Monto sólo los routers bajo prueba: sin bootstrap, credenciales ni automatización.
const express = require('express');
const apiBinaria = require('supertest')(express().use(express.json())
    .use('/api/ofertas', require('../../src/rutas/ofertas'))
    .use('/api/evaluacion', require('../../src/rutas/evaluacion')));
async function consultar(ruta, query = {}) {
    return (await apiBinaria.get(ruta).query(query).expect(200)).body;
}

async function comprobarFiltros(esperados) {
    for (const [estado, ids] of Object.entries(esperados)) {
        const lista = await consultar('/api/ofertas', { estado });
        expect(lista).toMatchObject({ exito: true, total: ids.length, pagina: 1, limite_pagina: null });
        expect(lista.datos.map(oferta => oferta.id)).toEqual(ids);
    }
    const { aprobada, rechazada, pendiente } = esperados;
    expect(await consultar('/api/ofertas/estadisticas')).toEqual({ exito: true, datos: {
        total: aprobada.length + rechazada.length + pendiente.length, aprobadas: aprobada.length, rechazadas: rechazada.length, pendientes: pendiente.length,
    } });
}

test('S2/S4: decisión 25/90 persistida, detalle, GET de recarga, filtros y contadores', async () => {
    preferencias.obtenerPreferencias.mockResolvedValue(prefBinaria);
    for (const fila of filas) Object.assign(fila, { estado_evaluacion: 'pendiente', porcentaje_match: null, razon_evaluacion: null,
        firma_criterios_evaluacion: null, fecha_evaluacion: null, estado_postulacion: 'no_postulado' });
    Object.assign(filas[1], { descripcion: 'Active Directory es obligatorio para este puesto.' });
    await comprobarFiltros({ aprobada: [], rechazada: [], pendiente: [1, 2] });
    proveedor.consultarDeepSeek.mockResolvedValueOnce(aprobar25).mockResolvedValueOnce(rechazar90);
    const aceptada = await apiBinaria.post('/api/evaluacion/ejecutar').send({ ids: [1, 2] }).expect(200);
    expect(aceptada.body).toEqual({ exito: true, mensaje: 'Evaluación iniciada.', en_curso: true, cantidad: 2, periodo_dias: 30 });
    for (let i = 0; i < 100 && propietario; i++) await pausa();
    expect(propietario).toBeNull();
    expect(progreso()).toMatchObject({ procesadas: 2, evaluadas: 2, aprobadas: 1, rechazadas: 1, errores: 0, bajo_umbral: 0 });
    const esperadas = [[1, 'aprobada', 25], [2, 'rechazada', 90]];
    const recarga = await consultar('/api/ofertas');
    expect(recarga.total).toBe(2);
    for (const [id, estado, porcentaje] of esperadas) {
        const { exito, datos: publicada } = await consultar(`/api/ofertas/${id}`);
        expect(exito).toBe(true);
        expect(publicada).toMatchObject({ id, estado_evaluacion: estado, situacion_evaluacion: estado, porcentaje_match: porcentaje,
            ultimo_intento_evaluacion: null, vigencia_evaluacion: 'actual', firma_criterios_evaluacion: expect.any(String) });
        expect(recarga.datos.find(oferta => oferta.id === id)).toEqual(publicada);
    }
    expect(recarga.datos[1].explicacion_evaluacion.exclusiones).toEqual([expect.objectContaining({ requisito: 'Active Directory',
        evidencia_oferta: 'Active Directory es obligatorio', evidencia_perfil: expect.stringContaining('Active Directory') })]);
    await comprobarFiltros({ aprobada: [1], rechazada: [2], pendiente: [] });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);

    proveedor.consultarDeepSeek.mockRejectedValueOnce(Object.assign(new Error('Timeout sintético'), { codigo: 'TIMEOUT' }));
    await iniciar([1]);
    const conFallo = await detalleOferta(1);
    expect(conFallo).toEqual({ ...recarga.datos[0], ultimo_intento_evaluacion: 'fallo_tecnico',
        evaluacion_error_mensaje: 'Error al evaluar con DeepSeek: Error técnico (TIMEOUT). Volvé a intentar.' });
    await comprobarFiltros({ aprobada: [1], rechazada: [2], pendiente: [] });
    expect(await consultar('/api/evaluacion/reintentar-errores')).toEqual({ exito: true, ids: [], total: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(3);
    proveedor.consultarDeepSeek.mockResolvedValueOnce(aprobar25);
    await iniciar([1]); // Selección explícita: el reintento de pendientes nunca toma un veredicto previo.
    expect(await detalleOferta(1)).toEqual(recarga.datos[0]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(4);

    // Con el mínimo público de 100 registros, los dos veredictos quedan en bloques distintos.
    filas.push(...Array.from({ length: 99 }, (_, i) => ({ id: i + 3, estado_evaluacion: 'pendiente' })));
    const primero = await consultar('/api/ofertas/sincronizacion', { limite: 100 });
    expect(primero).toMatchObject({ completada: false, total: 101, cursor_siguiente: expect.any(String) });
    expect(primero.datos).toHaveLength(100);
    expect(primero.datos.at(-1)).toEqual(recarga.datos[1]);
    const segundo = await consultar('/api/ofertas/sincronizacion', { limite: 100, cursor: primero.cursor_siguiente });
    expect(segundo).toMatchObject({ completada: true, total: 101, cursor_siguiente: null, datos: [recarga.datos[0]] });
    await comprobarFiltros({ aprobada: [1], rechazada: [2], pendiente: Array.from({ length: 99 }, (_, i) => i + 3) });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(4);
});

const insuficienciaExplicita = JSON.stringify({ match: false, porcentaje: 90, razon: 'Aviso sintético insuficiente.', explicacion: {
    por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio' }],
} });

test.each([null, '   ', 'Consultar el aviso completo para ver los requisitos.'])('S3: el aviso %j persiste sin resultado y sólo se reintenta explícitamente', async descripcion => {
    filas.splice(1);
    Object.assign(filas[0], { descripcion, estado_evaluacion: 'pendiente', razon_evaluacion: null, porcentaje_match: null,
        firma_criterios_evaluacion: null, fecha_evaluacion: null, estado_postulacion: 'no_postulado' });
    const conDescripcion = Boolean(descripcion?.trim());
    proveedor.consultarDeepSeek.mockResolvedValue(insuficienciaExplicita);
    const resumen = await servicio.evaluarOfertasPendientes([filas[0]], null, { idsPermitidos: new Set([1]) });
    expect(resumen).toMatchObject({ procesadas: 1, evaluadas: 0, pendientes: 1, por_confirmar: 0, errores: 0, aprobadas: 0, rechazadas: 0,
        detalle: [{ estado: 'pendiente', situacion: 'sin_evaluar', porcentaje_match: null, error: false }] });
    expect((await consultar('/api/evaluacion/progreso')).datos).toMatchObject({ procesadas: 1, evaluadas: 0, pendientes: 1, por_confirmar: 0, errores: 0 });
    const antes = (await consultar('/api/ofertas/1')).datos;
    expect(antes).toMatchObject({ estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'aviso_insuficiente',
        porcentaje_match: null, firma_criterios_evaluacion: null, evaluacion_error_mensaje: null });
    expect((await consultar('/api/ofertas')).datos).toEqual([antes]);
    await comprobarFiltros({ aprobada: [], rechazada: [], pendiente: [1] });
    expect(await consultar('/api/evaluacion/reintentar-errores')).toEqual({ exito: true, ids: [], total: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(Number(conDescripcion));
    const lectura = await servicio.evaluarOfertasPendientes();
    expect(lectura).toMatchObject({ total: 0, procesadas: 0, detalle: [] });
    const consultaOrdinaria = pool.query.mock.calls.filter(([sql]) => /WHERE estado_evaluacion = 'pendiente'/.test(sql)).at(-1);
    expect(consultaOrdinaria).toEqual([expect.stringContaining('evaluacion_error_mensaje IS DISTINCT FROM $1'), ['AVISO_INSUFICIENTE']]);
    expect((await consultar('/api/ofertas/1')).datos).toEqual(antes);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(Number(conDescripcion));
    expect(cache.size).toBe(0);
    proveedor.consultarDeepSeek.mockResolvedValue(aprobar25);
    if (!conDescripcion) {
        await iniciar([1]);
        expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
        expect((await consultar('/api/ofertas/1')).datos).toEqual(antes);
        // Simulo contenido nuevo antes del siguiente reintento seleccionado.
        filas[0].descripcion = 'Oferta sintética de desarrollo web.';
    }
    await iniciar([1]);
    expect((await consultar('/api/ofertas/1')).datos).toMatchObject({ situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: null,
        porcentaje_match: 25, firma_criterios_evaluacion: expect.any(String) });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(Number(conDescripcion) + 1);
});

test.each([null, '   ', 'Consultar el aviso completo para ver los requisitos.'])('S3: el aviso %j no confunde la decisión anterior con el intento actual', async descripcion => {
    Object.assign(filas[0], { descripcion, explicacion_evaluacion: { exclusiones: [] } });
    const antes = (await consultar('/api/ofertas/1')).datos;
    const conDescripcion = Boolean(descripcion?.trim());
    proveedor.consultarDeepSeek.mockResolvedValue(insuficienciaExplicita);
    const resumen = await servicio.evaluarOfertasPendientes([filas[0]], null, { idsPermitidos: new Set([1]) });
    expect(resumen).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 0, detalle: [{ estado: 'pendiente',
        situacion: 'sin_evaluar', porcentaje_match: null, error: false,
        razon: conDescripcion ? 'Aviso insuficiente para confirmar los requisitos de la oferta.' : 'Sin evaluar: falta la descripción de la oferta.' }] });
    expect((await consultar('/api/ofertas/1')).datos).toEqual({ ...antes, ultimo_intento_evaluacion: 'aviso_insuficiente' });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(Number(conDescripcion));
    expect(cache.size).toBe(0);
});

test.each([[true, 85, 'aprobada'], [false, 25, 'rechazada']])('S3: el veredicto %s/%i sin desglose se conserva ante un aviso', async (match, porcentaje, estado) => {
    const historica = { ...filas[1], estado_evaluacion: estado, porcentaje_match: porcentaje, explicacion_evaluacion: null };
    filas[1] = historica;
    const historialAntes = (await consultar('/api/ofertas/2')).datos;
    expect(historialAntes).toMatchObject({ estado_evaluacion: estado, situacion_evaluacion: 'legado', porcentaje_match: porcentaje,
        explicacion_evaluacion: null, ultimo_intento_evaluacion: null });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match, porcentaje, razon: 'Veredicto sintético sin desglose.' }));
    await iniciar([1]);
    const anterior = (await consultar('/api/ofertas/1')).datos;
    expect(anterior).toMatchObject({ estado_evaluacion: estado, situacion_evaluacion: estado, porcentaje_match: porcentaje,
        explicacion_evaluacion: null, firma_criterios_evaluacion: expect.any(String), ultimo_intento_evaluacion: null });
    expect(progreso()).toMatchObject({ aprobadas: Number(match), rechazadas: Number(!match), errores: 0 });
    proveedor.consultarDeepSeek.mockResolvedValue(insuficienciaExplicita);
    await iniciar([1]);
    const conservada = { ...anterior, ultimo_intento_evaluacion: 'aviso_insuficiente' };
    expect((await consultar('/api/ofertas/1')).datos).toEqual(conservada);
    expect((await consultar('/api/ofertas/2')).datos).toEqual(historialAntes);
    expect((await consultar('/api/ofertas', { estado })).datos).toEqual([conservada, historialAntes]);
    expect(progreso()).toMatchObject({ aprobadas: 0, rechazadas: 0, errores: 0 });
    expect(await consultar('/api/evaluacion/reintentar-errores')).toEqual({ exito: true, ids: [], total: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test.each([['aprobada', 85], ['rechazada', 25]])('T5/S3: preserva el veredicto firmado legado %s/%i al reevaluar esa misma fila', async (estado, porcentaje) => {
    const { crearFirmaCriterios } = require('../../src/servicios/evaluacion/identidad-evaluacion');
    Object.assign(filas[0], { estado_evaluacion: estado, porcentaje_match: porcentaje, explicacion_evaluacion: null,
        firma_criterios_evaluacion: crearFirmaCriterios(await preferencias.obtenerPreferencias()) });
    const antes = (await consultar('/api/ofertas/1')).datos;
    expect(antes).toMatchObject({ estado_evaluacion: estado, situacion_evaluacion: 'legado', vigencia_evaluacion: 'actual' });
    proveedor.consultarDeepSeek.mockResolvedValue(insuficienciaExplicita);
    await iniciar([1]);
    expect((await consultar('/api/ofertas/1')).datos).toEqual({ ...antes, ultimo_intento_evaluacion: 'aviso_insuficiente' });
    expect((await consultar('/api/ofertas', { estado })).datos.find(o => o.id === 1)).toEqual({ ...antes, ultimo_intento_evaluacion: 'aviso_insuficiente' });
    expect(progreso()).toMatchObject({ procesadas: 1, evaluadas: 0, por_confirmar: 0, aprobadas: 0, rechazadas: 0 });
    expect(cache.size).toBe(0);
});

test('T5/S3: sin evidencia nueva en el mismo extracto no reemplaza la aprobación ni su caché', async () => {
    Object.assign(filas[0], { descripcion: 'Desarrollo de aplicaciones con TypeScript.', descripcion_completitud: 'parcial' });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 91, razon: 'TypeScript verificado.', explicacion: {
        cumplidos: [{ requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript', evidencia_perfil: 'TypeScript' }],
    } }));
    await iniciar([1]);
    const antes = (await consultar('/api/ofertas/1')).datos;
    expect(antes).toMatchObject({ situacion_evaluacion: 'aprobada', porcentaje_match: 91 });
    const cacheAnterior = JSON.stringify([...cache]);
    expect(cache.size).toBe(1);
    proveedor.consultarDeepSeek.mockResolvedValue(aprobar25);
    await iniciar([1]);
    expect((await consultar('/api/ofertas/1')).datos).toEqual({ ...antes, ultimo_intento_evaluacion: 'aviso_insuficiente' });
    expect(JSON.stringify([...cache])).toBe(cacheAnterior);
    expect(progreso()).toMatchObject({ procesadas: 1, evaluadas: 0, por_confirmar: 0, aprobadas: 0, rechazadas: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(2);
});

test('S3: una duda laboral ordinaria no se registra como aviso insuficiente', async () => {
    Object.assign(filas[0], { explicacion_evaluacion: { exclusiones: [] }, descripcion: 'El aviso menciona Kubernetes.' });
    proveedor.consultarDeepSeek.mockResolvedValue(aclararKubernetes());
    const resumen = await servicio.evaluarOfertasPendientes([filas[0]], null, { idsPermitidos: new Set([1]) });
    expect(resumen).toMatchObject({ errores: 0, por_confirmar: 1, detalle: [{ estado: 'pendiente', situacion: 'por_confirmar', porcentaje_match: 80,
        razon: 'Pendiente de confirmación: Kubernetes. Afinidad técnica estimada: 80%.' }] });
    expect((await consultar('/api/ofertas/1')).datos).toMatchObject({ situacion_evaluacion: 'por_confirmar', porcentaje_match: 80,
        ultimo_intento_evaluacion: null, firma_criterios_evaluacion: expect.any(String) });
});

test('S3: un aviso insuficiente conserva un veredicto; solo un fallo entra en reintento', async () => {
    Object.assign(filas[0], { explicacion_evaluacion: { exclusiones: [] } });
    const sinResultado = { ...filas[1], estado_evaluacion: 'pendiente', estado_postulacion: 'no_postulado',
        razon_evaluacion: null, porcentaje_match: null, firma_criterios_evaluacion: null, fecha_evaluacion: null };
    filas[1] = sinResultado;
    filas.push({ ...sinResultado, id: 3 }, { ...sinResultado, id: 4 }, { ...sinResultado, id: 5,
        estado_evaluacion: 'rechazada', porcentaje_match: 90, razon_evaluacion: 'Duda histórica sin datos verificables' });
    filas[0].descripcion = 'El aviso menciona Kubernetes.';
    filas[3].descripcion = 'El aviso menciona Kubernetes.';
    const anterior = await detalleOferta(1);
    const historica = await detalleOferta(5);
    proveedor.consultarDeepSeek.mockResolvedValueOnce(insuficienciaExplicita).mockRejectedValueOnce(new Error('Timeout sintético'))
        .mockResolvedValueOnce(aclararKubernetes());
    await iniciar([1, 2, 4]);
    expect(progreso()).toMatchObject({ procesadas: 3, aprobadas: 0, rechazadas: 0, errores: 1, evaluadas: 1, por_confirmar: 1 });
    expect(await detalleOferta(1)).toEqual({ ...anterior, ultimo_intento_evaluacion: 'aviso_insuficiente',
        evaluacion_error_mensaje: null });
    expect(await detalleOferta(2)).toMatchObject({ estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar',
        ultimo_intento_evaluacion: 'fallo_tecnico', porcentaje_match: null, firma_criterios_evaluacion: null });
    expect(await detalleOferta(3)).toMatchObject({ situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: null });
    expect(await detalleOferta(4)).toMatchObject({ situacion_evaluacion: 'por_confirmar', ultimo_intento_evaluacion: null });
    expect(historica.situacion_evaluacion).toBe('legado');
    expect(await detalleOferta(5)).toEqual(historica);
    await comprobarFiltros({ aprobada: [1], rechazada: [5], pendiente: [2, 3, 4] });
    expect(await consultar('/api/evaluacion/reintentar-errores')).toEqual({ exito: true, ids: [2], total: 1 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(3);
    proveedor.consultarDeepSeek.mockResolvedValueOnce(aprobar25);
    const reintento = await apiBinaria.post('/api/evaluacion/reintentar-errores').expect(200);
    expect(reintento.body).toEqual({ exito: true, en_curso: true, total: 1,
        mensaje: 'Reintento de evaluación iniciado para 1 oferta(s) con error.' });
    for (let i = 0; i < 100 && propietario; i++) await pausa();
    expect(propietario).toBeNull();
    expect(await detalleOferta(2)).toMatchObject({ situacion_evaluacion: 'aprobada', porcentaje_match: 25, ultimo_intento_evaluacion: null,
        evaluacion_error_mensaje: null, firma_criterios_evaluacion: expect.any(String) });
    await comprobarFiltros({ aprobada: [1, 2], rechazada: [5], pendiente: [3, 4] });
    expect(await consultar('/api/evaluacion/reintentar-errores')).toEqual({ exito: true, ids: [], total: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(4);
});

test.each([false, true])('S12/S14/S16 lote mixto: ausencia real, Kubernetes por confirmar, 59 y 60 (veto inventado: %s)', async vetoInventado => {
    const caso14 = CASOS_MUESTRA_MATCHING.find(caso => caso.id === 'caso-14-descripcion-ausente');
    Object.assign(filas[0], { titulo: caso14.titulo, descripcion: caso14.descripcion, descripcion_completitud: 'ausente' });
    filas[1].descripcion = vetoInventado ? 'Kubernetes es obligatorio.' : 'El aviso menciona Kubernetes.';
    filas.push({ ...filas[1], id: 3, descripcion: 'Desarrollo web junior.' }, { ...filas[1], id: 4, descripcion: 'Aplicaciones web junior.' });
    proveedor.consultarDeepSeek.mockResolvedValueOnce(vetoInventado ? vetoKubernetesInventado : aclararKubernetes())
        .mockResolvedValueOnce('{"match":false,"porcentaje":59,"razon":"Debajo del umbral"}')
        .mockResolvedValueOnce('{"match":true,"porcentaje":60,"razon":"Cumple el umbral"}');
    await iniciar([1, 2, 3, 4]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(3);
    expect(cache.size).toBe(3);
    const sinEvaluar = await detalleOferta(1);
    expect(sinEvaluar).toMatchObject({ estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'aviso_insuficiente',
        porcentaje_match: null, firma_criterios_evaluacion: null, evaluacion_error_mensaje: null });
    expect(sinEvaluar.explicacion_evaluacion?.por_confirmar ?? []).toEqual([]);
    const porConfirmar = await detalleOferta(2);
    expect(porConfirmar).toMatchObject({ estado_evaluacion: 'pendiente', situacion_evaluacion: 'por_confirmar', ultimo_intento_evaluacion: null,
        porcentaje_match: 80, firma_criterios_evaluacion: expect.any(String), explicacion_evaluacion: { exclusiones: [], no_cumplidos: [], por_confirmar: [expect.objectContaining({ evidencia_oferta: vetoInventado ? filas[1].descripcion : 'menciona Kubernetes', evidencia_perfil: '' })] } });
    expect(porConfirmar.explicacion_evaluacion).not.toHaveProperty('hash_oferta');
    expect(filas[2]).toMatchObject({ estado_evaluacion: 'rechazada', porcentaje_match: 59 });
    expect(filas[3]).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: 60 });
    expect(progreso()).toMatchObject({ estado: 'completado', total: 4, procesadas: 4, evaluadas: 3, pendientes: 1, errores: 0, por_confirmar: 1, bajo_umbral: 1 });
    await servicio.rehidratarProgreso();
    expect(progreso()).toMatchObject({ estado: 'completado', total: 4, procesadas: 4, evaluadas: 3, pendientes: 1, errores: 0 });
    expect(progreso()).not.toHaveProperty('por_confirmar');
});

test.each([
    ['Kubernetes', 'experiencia previa'],
    ['Active Directory', 'experiencia previa'],
    ['Kubernetes', 'experiencia previa en Kubernetes'],
    ['Kubernetes', 'experiencia en Kubernetes', ' y'],
    ['Kubernetes', 'experiencia en Kubernetes', ','],
    ['Active Directory', 'experiencia con Active Directory', ' y'],
])('S23/S24: %s queda por confirmar si no se requiere %s (%s)', async (requisito, condicion, separador = ' y') => {
    const evidencia = `${requisito} es obligatorio`;
    filas[0].descripcion = `${evidencia}${separador} no se requiere ${condicion}.`;
    preferencias.obtenerPreferencias.mockResolvedValue({});
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: true, porcentaje: 80, razon: 'Afinidad sintética.', explicacion: {
        por_confirmar: [{ requisito, tipo: 'obligatorio', evidencia_oferta: evidencia, evidencia_perfil: '' }],
    } }));
    await iniciar([1]);
    const publicada = await detalleOferta(1);
    expect(publicada).toMatchObject({ estado_evaluacion: 'pendiente', situacion_evaluacion: 'por_confirmar', porcentaje_match: 80,
        explicacion_evaluacion: { exclusiones: [], por_confirmar: [{ requisito, tipo: 'obligatorio', evidencia_oferta: evidencia, evidencia_perfil: '' }] } });
    expect(progreso()).toMatchObject({ procesadas: 1, por_confirmar: 1, aprobadas: 0, rechazadas: 0, errores: 0 });
    expect(cache.size).toBe(1);
    expect(await servicio.evaluarOferta(filas[0], null, null, {})).toMatchObject({ pendiente: true, porcentaje: 80 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test('S22/S24: negar la experiencia no oculta una segunda negación directa por sigla', async () => {
    const requisito = 'Active Directory';
    const evidencia = `${requisito} (AD) es obligatorio`;
    filas[0].descripcion = `${evidencia} y no se requiere experiencia con AD ni se requiere AD para este puesto.`;
    const perfil = { conocimientos_ausentes: [requisito] };
    preferencias.obtenerPreferencias.mockResolvedValue(perfil);
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: false, porcentaje: 80, razon: 'Veto sintético.', explicacion: {
        exclusiones: [{ requisito, tipo: 'obligatorio', evidencia_oferta: evidencia, evidencia_perfil: requisito }],
    } }));
    const anterior = structuredClone(filas[0]);
    await expect(servicio.evaluarOferta(filas[0], null, null, perfil)).resolves.toMatchObject({ invalido: true, firma_criterios_evaluacion: null });
    await iniciar([1]);
    expect(await detalleOferta(1)).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: 81,
        razon_evaluacion: anterior.razon_evaluacion, ultimo_intento_evaluacion: 'fallo_tecnico' });
    expect({ ...filas[0], evaluacion_error_mensaje: null }).toEqual(anterior);
    expect(progreso()).toMatchObject({ procesadas: 1, rechazadas: 0, errores: 1 });
    expect(cache.size).toBe(0);
    expect(escrituras).toEqual(['oferta1']);
});

test('S16: el detalle no publica una ausencia inventada bajo el alias de un requisito', async () => {
    const descripcion = 'Kubernetes es obligatorio.';
    filas[0].descripcion = descripcion;
    filas[1].descripcion = 'Aplicaciones web junior.';
    preferencias.obtenerPreferencias.mockResolvedValue({});
    const veto = { requisito: 'Kubernetes', tipo: 'obligatorio', evidencia_oferta: descripcion, evidencia_perfil: 'No tengo Kubernetes' };
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match: false, porcentaje: 80, razon: veto.evidencia_perfil, explicacion: {
        exclusiones: [veto], no_cumplidos: [{ ...veto, requisito: 'Experiencia con Kubernetes' }],
    } })).mockResolvedValueOnce('{"match":true,"porcentaje":60,"razon":"Supera el umbral"}');
    await iniciar([1, 2]);
    const publicada = await detalleOferta(1);
    expect(progreso()).toMatchObject({ total: 2, procesadas: 2, evaluadas: 2, por_confirmar: 1, aprobadas: 1, rechazadas: 0, errores: 0 });
    expect(publicada).toMatchObject({ situacion_evaluacion: 'por_confirmar', porcentaje_match: 80, explicacion_evaluacion: { exclusiones: [] } });
    expect(JSON.stringify(publicada)).not.toContain('No tengo Kubernetes');
    expect(publicada.explicacion_evaluacion).not.toHaveProperty('hash_oferta');
});

test('S12 la proyección histórica reconoce ausencia real sin ocultar un resultado de 80 % ni su diagnóstico', async () => {
    Object.assign(filas[0], { estado_evaluacion: 'pendiente', descripcion: '   ', porcentaje_match: null,
        evaluacion_error_mensaje: 'TIMEOUT anterior', explicacion_evaluacion: { por_confirmar: [
            { requisito: 'Descripción de la oferta', tipo: 'desconocido', evidencia_oferta: '', evidencia_perfil: '', explicacion: 'Necesito la descripción para evaluar requisitos; el título no basta.' },
        ] } });
    Object.assign(filas[1], { estado_evaluacion: 'pendiente', descripcion: '', porcentaje_match: 80,
        evaluacion_error_mensaje: 'TIMEOUT anterior', explicacion_evaluacion: { por_confirmar: [{ requisito: 'Active Directory' }] } });
    const anterior = structuredClone(filas);
    expect(await detalleOferta(1)).toMatchObject({ situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'fallo_tecnico', evaluacion_error_mensaje: 'TIMEOUT anterior' });
    expect(await detalleOferta(2)).toMatchObject({ situacion_evaluacion: 'por_confirmar', porcentaje_match: 80, ultimo_intento_evaluacion: 'fallo_tecnico' });
    await iniciar([1, 2]);
    expect(progreso()).toMatchObject({ procesadas: 2, evaluadas: 0, pendientes: 2, por_confirmar: 0, errores: 0, estado: 'completado' });
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(filas).toEqual(anterior.map(fila => ({ ...fila, evaluacion_error_mensaje: 'AVISO_INSUFICIENTE' })));
    expect(await detalleOferta(1)).toMatchObject({ situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'aviso_insuficiente', evaluacion_error_mensaje: null });
    expect(await detalleOferta(2)).toMatchObject({ situacion_evaluacion: 'por_confirmar', porcentaje_match: 80,
        ultimo_intento_evaluacion: 'aviso_insuficiente', evaluacion_error_mensaje: null });
    expect(escrituras).toEqual(['oferta1', 'oferta2']);
});

test.each(['selección', 'marcador', 'descripción', 'metadatos efectivos', 'perfil', 'modelo', 'histórico sin hash'])('S13 preserva pendiente estable sin caché y respeta %s', async cambio => {
    Object.assign(filas[0], { estado_evaluacion: 'pendiente', descripcion: 'El equipo trabaja con Active Directory.' });
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify({ match: true, porcentaje: 80, razon: 'Afinidad sintética.', explicacion: {
        por_confirmar: [{ requisito: 'Active Directory', tipo: 'desconocido', evidencia_oferta: 'Active Directory', evidencia_perfil: '' }],
    } }));
    await expect(servicio.evaluarOfertasPendientes()).resolves.toMatchObject({ total: 1, evaluadas: 1, por_confirmar: 1 });
    if (cambio === 'histórico sin hash') delete filas[0].explicacion_evaluacion.hash_oferta;
    const anterior = structuredClone(filas[0]);
    cache.clear(); escrituras = []; jest.clearAllMocks();
    await expect(servicio.evaluarOfertasPendientes()).resolves.toMatchObject({ total: 0, evaluadas: 0, procesadas: 0, detalle: [] });
    expect(filas[0]).toEqual(anterior);
    expect(escrituras).toEqual([]);
    expect(pool.query.mock.calls.some(([sql]) => sql.includes('SELECT resultado'))).toBe(false);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    if (cambio === 'histórico sin hash') return;
    if (cambio === 'marcador') filas[0].evaluacion_error_mensaje = 'REEVALUACION_SOLICITADA';
    if (cambio === 'descripción') filas[0].descripcion += ' Hay dos vacantes.';
    if (cambio === 'metadatos efectivos') filas[0].titulo += ' para soporte';
    if (cambio === 'perfil') preferencias.obtenerPreferencias.mockResolvedValue({ stack_tecnologico: ['TypeScript', 'Angular'] });
    if (cambio === 'modelo') preferencias.obtenerPreferencias.mockResolvedValue({ modelo_ia_evaluacion: 'deepseek-v4-pro' });
    if (cambio === 'selección') await iniciar([1]);
    else await expect(servicio.evaluarOfertasPendientes()).resolves.toMatchObject({ total: 1, evaluadas: 1 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(escrituras).toEqual(['oferta1', 'cache']);
    expect(filas[0].evaluacion_error_mensaje).toBeNull();
    expect([...cache.values()][0].explicacion).not.toHaveProperty('hash_oferta');
});

test.each(['sin huella', 'descripción', 'perfil', 'selección'])('S21: la versión sola no reevalúa un pendiente v13 (%s)', async cambio => {
    const { construirEntradaOferta, crearHash, crearFirmaCriterios } = require('../../src/servicios/evaluacion/identidad-evaluacion');
    const prefs = await preferencias.obtenerPreferencias();
    Object.assign(filas[0], { estado_evaluacion: 'pendiente', descripcion: 'El equipo trabaja con Active Directory.' });
    const respuesta = JSON.stringify({ match: true, porcentaje: 80, razon: 'Afinidad sintética.', explicacion: {
        por_confirmar: [{ requisito: 'Active Directory', tipo: 'desconocido', evidencia_oferta: 'Active Directory', evidencia_perfil: '' }],
    } });
    proveedor.consultarDeepSeek.mockResolvedValue(respuesta);
    await servicio.evaluarOfertasPendientes();
    const firmaAnterior = crearFirmaCriterios(prefs, { version: 'evaluacion-v13' });
    filas[0].firma_criterios_evaluacion = firmaAnterior;
    filas[0].explicacion_evaluacion.hash_oferta = crearHash({ ...construirEntradaOferta(filas[0]), version: 'evaluacion-v13' });
    if (cambio === 'sin huella') delete filas[0].explicacion_evaluacion.hash_oferta;
    const anterior = structuredClone(filas[0]);
    cache.clear(); escrituras = []; jest.clearAllMocks();
    expect((await detalleOferta(1)).vigencia_evaluacion).toBe('anterior');
    await expect(servicio.evaluarOfertasPendientes()).resolves.toMatchObject({ total: 0, evaluadas: 0, procesadas: 0 });
    expect(filas[0]).toEqual(anterior);
    expect(escrituras).toEqual([]);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    if (cambio === 'sin huella') return;
    if (cambio === 'descripción') filas[0].descripcion += ' Hay dos vacantes.';
    if (cambio === 'perfil') preferencias.obtenerPreferencias.mockResolvedValue({ ...prefs, stack_tecnologico: ['Angular'] });
    if (cambio === 'selección') await iniciar([1]);
    else await expect(servicio.evaluarOfertasPendientes()).resolves.toMatchObject({ total: 1, evaluadas: 1 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(filas[0].firma_criterios_evaluacion).not.toBe(firmaAnterior);
    expect((await detalleOferta(1)).vigencia_evaluacion).toBe('actual');
});

test.each(['timeout', 'JSON inválido'])('B01 %s conserva todos los campos del resultado previo y permite recuperar caché', async fallo => {
    await servicio.evaluarOferta(filas[0]);
    const cacheAnterior = structuredClone([...cache]);
    const anterior = structuredClone(filas[0]);
    if (fallo === 'timeout') proveedor.consultarDeepSeek.mockRejectedValueOnce(new Error('Timeout sintético'));
    else proveedor.consultarDeepSeek.mockResolvedValueOnce('JSON inválido');
    await iniciar([1]);
    expect({ ...filas[0], evaluacion_error_mensaje: null }).toEqual(anterior);
    expect(filas[0].evaluacion_error_mensaje).toBeTruthy();
    const actualizaciones = pool.query.mock.calls.filter(([sql]) => sql.includes('UPDATE ofertas'));
    expect(actualizaciones).toHaveLength(1);
    expect(actualizaciones[0][0]).toContain('UPDATE ofertas SET evaluacion_error_mensaje = $1 WHERE id = $2');
    expect([...cache]).toEqual(cacheAnterior);
    expect(progreso()).toMatchObject({ activo: false, estado: 'error', evaluadas: 0, procesadas: 1, pendientes: 1, errores: 1 });
    expect(proveedor.consultarDeepSeek.mock.calls.every(([texto]) => texto.includes('Perfil guardado') && !texto.includes('No guardado'))).toBe(true);
    await iniciar([1]);
    expect(filas[0]).toMatchObject({ estado_evaluacion: 'aprobada', razon_evaluacion: 'Resultado nuevo', evaluacion_error_mensaje: null });
    expect(filas[0].firma_criterios_evaluacion).not.toBe(anterior.firma_criterios_evaluacion);
    expect(filas[0].fecha_evaluacion).not.toBe(anterior.fecha_evaluacion);
    const llamadas = proveedor.consultarDeepSeek.mock.calls.length;
    expect((await servicio.evaluarOferta(filas[0])).porcentaje).toBe(90);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(llamadas);
});

test.each([
    ['timeout', 'TIMEOUT'], ['cuota', 'HTTP_429'], ['autenticación del proveedor', 'HTTP_401'],
    ['transporte', 'ERROR_TRANSPORTE'], ['JSON inválido', '{'], ['salida truncada', 'SALIDA_TRUNCADA'],
    ['SSE interrumpido', 'stream interrumpido'], ['salida incompleta', 'SALIDA_INCOMPLETA'],
    ['contrato inválido', '{"match":"sí","porcentaje":80}'], ['porcentaje fuera de rango', '{"match":true,"porcentaje":101}'],
])('%s conserva el resultado válido por confirmar y no vuelve a evaluar durante polling', async (_caso, fallo) => {
    Object.assign(filas[0], {
        estado_evaluacion: 'pendiente', porcentaje_match: 80,
        razon_evaluacion: 'Confirmar si Active Directory es obligatorio y si contás con esa experiencia',
        explicacion_evaluacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [
            { requisito: 'Active Directory', tipo: 'obligatorio', evidencia_oferta: 'Active Directory', evidencia_perfil: '' },
        ] },
        descripcion_modificada_en: null,
    });
    const anterior = structuredClone(filas);
    if (fallo.startsWith('{')) proveedor.consultarDeepSeek.mockResolvedValueOnce(fallo);
    else proveedor.consultarDeepSeek.mockRejectedValueOnce(Object.assign(new Error('Fallo sintético'), { codigo: fallo }));
    const res = await iniciar([1]);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ exito: true, mensaje: 'Evaluación iniciada.', en_curso: true, cantidad: 1, periodo_dias: 30 });
    expect(filas[0].evaluacion_error_mensaje).toEqual(expect.any(String));
    expect([{ ...filas[0], evaluacion_error_mensaje: null }, filas[1]]).toEqual(anterior);
    expect(pool.query.mock.calls.find(([sql]) => sql.includes('UPDATE ofertas'))[1].slice(1)).toEqual([1, anterior[0].descripcion, true, null, true]);
    expect(escrituras).toEqual(['oferta1']);
    expect(cache.size).toBe(0);
    const final = progreso();
    expect(final).toMatchObject({ activo: false, estado: 'error', total: 1, procesadas: 1, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 1,
        por_confirmar: 0, bajo_umbral: 0 });
    expect(progreso()).toEqual(final);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(clientes[0].release).toHaveBeenCalledTimes(1);
});

test.each([
    ['deseable', 'Active Directory deseable.', true, 80, [], 'aprobada'],
    ['desconocido', 'Active Directory obligatorio.', false, 80, [], 'pendiente'],
    ['veto acreditado', 'Active Directory obligatorio.', true, 95, ['Active Directory'], 'rechazada'],
    ['59 %', 'TypeScript para desarrollo web.', false, 59, [], 'rechazada'],
    ['60 %', 'TypeScript para desarrollo web.', true, 60, [], 'aprobada'],
])('%s respeta el umbral y la evidencia sin transformar incertidumbre en veto', async (_caso, descripcion, match, porcentaje, ausencias, estado) => {
    filas[0].descripcion = descripcion;
    preferencias.obtenerPreferencias.mockResolvedValueOnce({ conocimientos_ausentes: ausencias });
    const requisito = { requisito: 'Active Directory', tipo: 'obligatorio', evidencia_oferta: 'Active Directory',
        evidencia_perfil: 'Active Directory', explicacion: 'Evaluar la experiencia con Active Directory.' };
    const explicacion = descripcion.startsWith('Active Directory') ? { exclusiones: [requisito] } : undefined;
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ match, porcentaje, razon: 'Resultado sintético', explicacion }));
    await iniciar([1]);
    expect(filas[0]).toMatchObject({ estado_evaluacion: estado, porcentaje_match: porcentaje, evaluacion_error_mensaje: null });
    if (estado === 'pendiente') expect(filas[0].explicacion_evaluacion).toMatchObject({ exclusiones: [], por_confirmar: [expect.objectContaining({ requisito: 'Active Directory', evidencia_perfil: '' })] });
    const final = progreso();
    expect(final).toMatchObject({ evaluadas: 1, procesadas: 1, errores: 0, pendientes: 0,
        por_confirmar: estado === 'pendiente' ? 1 : 0, bajo_umbral: porcentaje === 59 ? 1 : 0 });
    expect(progreso()).toEqual(final);
    await servicio.rehidratarProgreso();
    expect(progreso()).not.toHaveProperty('por_confirmar');
    expect(progreso()).not.toHaveProperty('bajo_umbral');
    expect(progreso()).toMatchObject({ evaluadas: 1, procesadas: 1, errores: 0, pendientes: 0 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each(['no_postulado', 'cv_enviado', 'en_proceso', 'descartada'])('B01 conserva decisión manual %s y rechazo válido previo', async estado => {
    Object.assign(filas[0], { estado_postulacion: estado, estado_evaluacion: 'rechazada' });
    const anterior = structuredClone(filas[0]);
    proveedor.consultarDeepSeek.mockRejectedValueOnce(new Error('Timeout sintético'));
    await iniciar([1]);
    expect({ ...filas[0], evaluacion_error_mensaje: null }).toEqual(anterior);
});

test.each([1, 2])('B02 UPDATE %s falla: no consolido caché, persisto error y contadores reales, libero mutex y reintento', async id => {
    const anterior = structuredClone(filas);
    fallarId = id;
    await iniciar();
    expect(filas[id - 1]).toEqual(anterior[id - 1]);
    expect(cache.size).toBe(id - 1);
    expect(escrituras).toEqual(id === 1 ? [] : ['oferta1', 'cache']);
    expect(progreso()).toMatchObject({ activo: false, estado: 'error', evaluadas: id - 1, pendientes: 3 - id, mensaje_error: 'Fallo UPDATE sintético' });
    expect(lote).toMatchObject({ estado: 'error', evaluadas: id - 1 });
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(id);
    for (const cliente of clientes) expect(cliente.release).toHaveBeenCalledTimes(1);
    await servicio.rehidratarProgreso();
    expect(progreso()).toMatchObject({ activo: false, estado: 'error', evaluadas: id - 1, pendientes: 3 - id });
    fallarId = null;
    await iniciar();
    expect(progreso()).toMatchObject({ estado: 'completado', evaluadas: 2, pendientes: 0, mensaje_error: null });
});

test('B02 UPDATE fallido tampoco reemplaza una caché válida existente', async () => {
    await servicio.evaluarOferta(filas[0]);
    const cacheAnterior = structuredClone([...cache]);
    const anterior = structuredClone(filas[0]);
    escrituras = [];
    fallarId = 1;
    proveedor.consultarDeepSeek.mockResolvedValueOnce('{"match":false,"porcentaje":10,"razon":"No persistido"}');
    await iniciar();
    expect(filas[0]).toEqual(anterior);
    expect([...cache]).toEqual(cacheAnterior);
    expect(escrituras).toEqual([]);
    const llamadas = proveedor.consultarDeepSeek.mock.calls.length;
    expect((await servicio.evaluarOferta(filas[0])).razon).toBe('Resultado nuevo');
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(llamadas);
});

test('B01 pendiente sin resultado válido mantiene rechazo técnico separado del estado manual', async () => {
    Object.assign(filas[0], { estado_evaluacion: 'pendiente', fecha_evaluacion: null, razon_evaluacion: null,
        firma_criterios_evaluacion: null, evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' });
    proveedor.consultarDeepSeek.mockRejectedValueOnce(new Error('Timeout pendiente'));
    await iniciar([1]);
    expect(filas[0]).toMatchObject({ estado_evaluacion: 'pendiente', estado_postulacion: 'cv_enviado',
        firma_criterios_evaluacion: null, evaluacion_error_mensaje: expect.stringContaining('Error técnico (ERROR_EVALUACION)') });
    expect(cache.size).toBe(0);
    expect(progreso()).toMatchObject({ evaluadas: 0, procesadas: 1, pendientes: 1, errores: 1 });
});

test('B02 una falla del snapshot final informa error aunque no pueda persistir contadores', async () => {
    const consulta = pool.query.getMockImplementation();
    pool.query.mockImplementation(async (sql, valores) => {
        if (sql.includes('UPDATE evaluacion_lotes') && sql.includes('SET evaluadas')) throw new Error('Fallo snapshot sintético');
        return consulta(sql, valores);
    });
    await iniciar();
    expect(progreso()).toMatchObject({ activo: false, estado: 'error', evaluadas: 2, pendientes: 0, mensaje_error: 'Fallo snapshot sintético' });
    expect(lote.estado).toBe('error');
    expect(lote.evaluadas).toBe(0); // No invento durabilidad del snapshot fallido.
});

test('B02 una finalización SQL fallida tampoco comunica éxito', async () => {
    fallarFinal = true;
    await iniciar();
    expect(progreso()).toMatchObject({ activo: false, estado: 'error', evaluadas: 2, pendientes: 0, mensaje_error: 'Fallo final sintético' });
    expect((await lotes.obtenerUltimoLote()).estado).toBe('error');
});

test('B02 caché opcional fallida no revierte resultado persistido ni contadores', async () => {
    fallarCache = true;
    await iniciar();
    expect(filas.every(fila => fila.razon_evaluacion === 'Resultado nuevo')).toBe(true);
    expect(progreso()).toMatchObject({ estado: 'completado', evaluadas: 2, pendientes: 0 });
    expect(cache.size).toBe(0);
});

test('B03 reset 90 rechazado antes de escribir: histórico de 60 días intacto; reset 30 afecta solo reciente', async () => {
    filas[1].fecha_extraccion = new Date(Date.now() - 60 * 86400000).toISOString();
    const historica = JSON.stringify(filas[1]);
    const res = respuesta();
    await controlador.resetearEvaluaciones({ body: { dias: 90 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(pool.query).not.toHaveBeenCalled();
    expect(pool.connect).not.toHaveBeenCalled();
    expect(JSON.stringify(filas[1])).toBe(historica);
    await expect(ofertas.resetearEvaluacionesPorDias(90)).rejects.toThrow();
    expect(pool.query).not.toHaveBeenCalled();
    const aceptada = respuesta();
    await controlador.resetearEvaluaciones({ body: { dias: 30 } }, aceptada);
    expect(aceptada.json.mock.calls[0][0].datos.reseteadas).toBe(1);
    expect(filas[0].estado_evaluacion).toBe('pendiente');
    expect(JSON.stringify(filas[1])).toBe(historica);
});

test.each([0, -1, 1.5, null, true, [], {}, '90', 31])('B03 el modelo rechaza días inválidos %j antes de SQL', async dias => {
    await expect(ofertas.resetearEvaluacionesPorDias(dias)).rejects.toThrow();
    expect(pool.query).not.toHaveBeenCalled();
});
