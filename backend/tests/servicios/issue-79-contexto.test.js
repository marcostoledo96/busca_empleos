'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ obtenerOfertasPendientes: jest.fn(), actualizarEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/preferencia', () => ({ obtenerPreferencias: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn() }));

const { casos: casosOriginales, crearOferta, conflicto, casosF1, casosF2 } = require('../fixtures/issue-79-contexto');
// Mantengo contenido sintético para probar alternativas crudas, no ausencia de descripción.
// Los años de experiencia ya no se rechazan localmente (issue #177 Entrega 2): pasan a DeepSeek.
const casos = casosOriginales.map(([nombre, cambios, regla]) => [nombre,
    cambios.descripcion === '' ? { ...cambios, descripcion: 'Desarrollo web con TypeScript.' } : cambios,
    regla === 'experiencia' ? null : regla]);
const reglas = require('../../src/servicios/evaluacion/reglas-exclusion');
const servicio = require('../../src/servicios/servicio-evaluacion');
const proveedor = require('../../src/config/deepseek');
const cache = require('../../src/modelos/evaluacion-cache');
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const lote = require('../../src/modelos/evaluacion-lote');
const { construirIdentidadEvaluacion } = require('../../src/servicios/evaluacion/identidad-evaluacion');
const prefs = { nivel_experiencia: 'junior', stack_tecnologico: ['TypeScript'], conocimientos_ausentes: ['Rust'], zonas_preferidas: [] };
const porcentajes = { java: 10, seniority: 15, experiencia: 20, idioma: 15 };
const { crearFirmaCriterios } = require('../../src/servicios/evaluacion/identidad-evaluacion');
function veredictoCompacto(match) {
    const r = match ? 'TypeScript' : 'Rust';
    return { m: match, p: match ? 80 : 25, r, o: `${r} es obligatorio.`,
        c: [match ? 'stack_tecnologico' : 'conocimientos_ausentes', r] };
}

function respuesta(match) {
    const { p, r, o } = veredictoCompacto(match);
    const razon = `${match ? 'Compatibilidad' : 'Incompatibilidad'}: «${r}».`;
    return { match, porcentaje: p, razon, firma_criterios_evaluacion: crearFirmaCriterios(prefs),
        explicacion: { por_confirmar: [], [match ? 'cumplidos' : 'exclusiones']: [
            { requisito: r, tipo: 'obligatorio', evidencia_oferta: o, evidencia_perfil: r, explicacion: razon },
        ] } };
}

function acreditarEnAviso(oferta, match) {
    return { ...oferta, descripcion: `${veredictoCompacto(match).o}\n${oferta.descripcion}` };
}

beforeEach(() => {
    jest.clearAllMocks();
    cache.buscarCache.mockResolvedValue(null);
    cache.guardarCache.mockResolvedValue();
    ofertas.actualizarEvaluacion.mockResolvedValue({ id: 1 });
    preferencias.obtenerPreferencias.mockResolvedValue(prefs);
    lote.crearLote.mockResolvedValue({ id: 1 });
});

test.each(casos)('regla pública: %s', (nombre, cambios, regla) => {
    const resultado = reglas.evaluarReglasExclusion(crearOferta(cambios), prefs);
    expect(resultado.excluida).toBe(Boolean(regla));
    expect(resultado.reglas).toEqual(regla ? [regla] : []);
    expect(resultado.porcentaje).toBe(regla ? porcentajes[regla] : null);
    if (regla) {
        expect(resultado.match).toBe(false);
        expect(resultado.explicacion.exclusiones).toHaveLength(1);
        expect(resultado.explicacion.exclusiones[0].evidencia_oferta).not.toBe('');
    }
});

test.each(casos.flatMap(caso => [true, false].map(match => [...caso, match])))('señal consultiva y decisión: %s (%s / %s / %s)', async (nombre, cambios, regla, match) => {
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(veredictoCompacto(match)));
    const oferta = acreditarEnAviso(crearOferta(cambios), match);
    const original = structuredClone(oferta);
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, prefs);
    expect(resultado.match).toBe(match);
    expect(resultado.porcentaje).toBe(respuesta(match).porcentaje);
    expect(resultado.error || false).toBe(false);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    if (regla) expect(proveedor.consultarDeepSeek.mock.lastCall[1]).toContain(`Señales locales no concluyentes; verificá el aviso y el perfil: ${regla}`);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
    expect(oferta).toEqual(original);
    expect(resultado.razon).toBe(match ? 'Compatibilidad: «TypeScript».' : 'Incompatibilidad: «Rust».');
});

test.each(casos)('caché y persistencia pública: %s', async (nombre, cambios, regla) => {
    const oferta = acreditarEnAviso(crearOferta(cambios), true);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
    const almacenada = respuesta(true);
    const original = structuredClone(oferta);
    cache.buscarCache.mockResolvedValue(almacenada);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen.aprobadas).toBe(1);
    expect(resumen.rechazadas).toBe(0);
    expect(resumen.errores).toBe(0);
    const guardiaRequisitos = original.datos_crudos === undefined ? [] : [undefined, undefined, {
        requirements: original.datos_crudos?.requirements,
        requisitos: original.datos_crudos?.requisitos,
        geografia: { titulo: original.titulo, ubicacion: original.ubicacion, modalidad: original.modalidad,
            residencia: original.datos_crudos?.candidate_required_location,
            metadatoModalidad: original.datos_crudos?.normalizacion_modalidad?.metadatos },
    }];
    expect(ofertas.actualizarEvaluacion).toHaveBeenCalledWith(1, 'aprobada', expect.any(String),
        80, null, expect.any(Object), expect.any(String), expect.objectContaining({ decision_binaria: true,
            cumplidos: almacenada.explicacion.cumplidos }), oferta.descripcion, ...guardiaRequisitos);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(oferta).toEqual(original);
    expect(almacenada).toEqual(respuesta(true));
});

function verificarConflicto(resultado) {
    expect(resultado.explicacion.por_confirmar).toEqual(expect.arrayContaining([expect.objectContaining({
        requisito: 'Conflicto de seniority', tipo: 'desconocido',
        evidencia_oferta: expect.stringContaining('nivel_requerido: Senior'),
        explicacion: expect.stringContaining('Junior'),
    })]));
    expect(resultado.explicacion.exclusiones).toEqual(resultado.match === false && resultado.razon === 'Incompatibilidad: «Rust».'
        ? [expect.objectContaining({ requisito: 'Rust' })] : []);
}

test('conflicto trazable en reglas sin convertirlo en exclusión', () => {
    const resultado = reglas.evaluarReglasExclusion(conflicto, prefs);
    expect(resultado.excluida).toBe(false);
    verificarConflicto(resultado);
});

test.each([true, false])('conservo conflicto y decisión del proveedor: %s', async match => {
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(veredictoCompacto(match)));
    const resultado = await servicio.evaluarOferta(acreditarEnAviso(conflicto, match), undefined, undefined, prefs);
    expect(resultado.match).toBe(match);
    expect(resultado.porcentaje).toBe(respuesta(match).porcentaje);
    expect(resultado.razon).toBe(match ? 'Compatibilidad: «TypeScript».' : 'Incompatibilidad: «Rust».');
    verificarConflicto(resultado);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(proveedor.consultarDeepSeek.mock.calls[0][1]).toContain('Nivel requerido: Senior');
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test.each([true, false])('conservo conflicto en un hit sin mutar caché y lo persisto: %s', async match => {
    const almacenada = respuesta(match);
    cache.buscarCache.mockResolvedValue(almacenada);
    ofertas.obtenerOfertasPendientes.mockResolvedValue([acreditarEnAviso(conflicto, match)]);
    const resumen = await servicio.evaluarOfertasPendientes();
    expect(resumen.rechazadas).toBe(match ? 0 : 1);
    expect(resumen.aprobadas).toBe(match ? 1 : 0);
    const [, , razon, , , , , explicacion] = ofertas.actualizarEvaluacion.mock.calls[0];
    verificarConflicto({ match, razon, explicacion });
    expect(almacenada.explicacion.por_confirmar).toEqual([]);
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
    expect(cache.guardarCache).not.toHaveBeenCalled();
});

test('otro requisito mantiene exclusión y conflicto sin tocar porcentajes', async () => {
    proveedor.consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({ m: false, p: 90, r: 'Java', o: 'Java obligatorio.', c: null }));
    const resultado = await servicio.evaluarOferta({ ...conflicto, descripcion: `${conflicto.descripcion} Java obligatorio.` }, undefined, undefined, prefs);
    expect(resultado.match).toBe(false);
    expect(resultado.porcentaje).toBe(90);
    expect(resultado.explicacion.exclusiones).toEqual([expect.objectContaining({ requisito: 'Java', evidencia_oferta: 'Java obligatorio.' })]);
    expect(resultado.explicacion.por_confirmar).toHaveLength(1);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
});

test.each(['java', 'seniority', 'idioma'].map(regla => casos.find(([, , tipo]) => tipo === regla)))('defensa posterior real: %s', async (nombre, cambios, regla) => {
    const oferta = acreditarEnAviso(crearOferta({}), true);
    proveedor.consultarDeepSeek.mockImplementationOnce(async () => {
        Object.assign(oferta, cambios);
        return JSON.stringify(veredictoCompacto(true));
    });
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, prefs);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(resultado.match).toBe(true);
    expect(resultado.porcentaje).toBe(80);
    expect(resultado.explicacion.exclusiones).toEqual([]);
});

test.each([
    { titulo: 'Desarrollo', descripcion: 'Trabajarás junto a un mentor Junior.' },
    { titulo: 'Desarrollo', descripcion: 'Buscamos desarrollador para nuestro equipo Junior.' },
    { titulo: 'Desarrollo', descripcion: 'Nuestra empresa acompaña perfiles Junior.' },
])('no invento conflicto por nivel de otros sujetos: %j', cambios => {
    const resultado = reglas.evaluarReglasExclusion(crearOferta({ ...cambios, nivel_requerido: 'Senior' }), prefs);
    expect(resultado.explicacion.por_confirmar).toEqual([]);
});

test('el cuerpo Junior también conserva conflicto sin depender del título', async () => {
    proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(veredictoCompacto(false)));
    const resultado = await servicio.evaluarOferta(acreditarEnAviso({ ...conflicto, titulo: 'Desarrollo' }, false), undefined, undefined, prefs);
    verificarConflicto(resultado);
    expect(resultado.match).toBe(false);
    expect(proveedor.consultarDeepSeek.mock.calls[0][0]).toContain('contradice nivel_requerido Senior/SR');
});

const casosB2 = [
    ['B2 Junior afirmado', 'Buscamos Junior para desarrollo web con TypeScript.', true, null],
    ['B2 Junior negado', 'No buscamos perfil Junior; buscamos perfil Senior.', false, 'seniority'],
];
test.each(casosB2)('%s: conflicto en reglas públicas', (nombre, descripcion, hayConflicto, regla) => {
    const resultado = reglas.evaluarReglasExclusion(crearOferta({ titulo: 'Desarrollo web', nivel_requerido: 'Senior', descripcion }), prefs);
    expect(resultado.reglas).toEqual(regla ? [regla] : []);
    expect(resultado.explicacion.por_confirmar).toHaveLength(hayConflicto ? 1 : 0);
    if (hayConflicto) verificarConflicto(resultado);
});

test.each(casosB2.flatMap(caso => [true, false].flatMap(match => [false, true].map(hit => [...caso, match, hit]))))(
    '%s: proveedor/caché (%s / %s / %s / %s / %s)',
    async (nombre, descripcion, hayConflicto, regla, match, hit) => {
        const oferta = acreditarEnAviso(crearOferta({ titulo: 'Desarrollo web', nivel_requerido: 'Senior', descripcion }), match);
        const almacenada = respuesta(match);
        const original = structuredClone(oferta);
        cache.buscarCache.mockResolvedValue(hit ? almacenada : null);
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(veredictoCompacto(match)));
        const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, prefs);
        expect(resultado.match).toBe(match);
        expect(resultado.porcentaje).toBe(respuesta(match).porcentaje);
        expect(resultado.error || false).toBe(false);
        expect(resultado.explicacion?.por_confirmar || []).toHaveLength(hayConflicto ? 1 : 0);
        if (hayConflicto) verificarConflicto(resultado);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(hit ? 0 : 1);
        expect(cache.guardarCache).not.toHaveBeenCalled();
        expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
        expect(oferta).toEqual(original);
        expect(almacenada).toEqual(respuesta(match));
    }
);

test.each(casosF1)('%s: reglas posteriores sin modificar scores del proveedor', async (nombre, cambios, regla) => {
    const oferta = acreditarEnAviso(crearOferta({ titulo: 'Desarrollo web' }), true);
    proveedor.consultarDeepSeek.mockImplementationOnce(async () => {
        // Simulo el cambio entre defensas únicamente para alcanzar la postvalidación.
        Object.assign(oferta, cambios);
        return JSON.stringify(veredictoCompacto(true));
    });
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, prefs);
    expect(resultado.match).toBe(true);
    expect(resultado.porcentaje).toBe(80);
    expect(resultado.explicacion.exclusiones).toEqual([]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
});

test.each(casosF2.filter(([, , , hayConflicto]) => !hayConflicto))('%s: defensa posterior sin conflicto inventado', async (nombre, descripcion, regla) => {
    const oferta = acreditarEnAviso(crearOferta({ titulo: 'Desarrollo web', nivel_requerido: 'Senior' }), true);
    proveedor.consultarDeepSeek.mockImplementationOnce(async () => {
        oferta.descripcion = descripcion;
        return JSON.stringify(veredictoCompacto(true));
    });
    const resultado = await servicio.evaluarOferta(oferta, undefined, undefined, prefs);
    expect(resultado.match).toBe(true);
    expect(resultado.porcentaje).toBe(80);
    expect(resultado.explicacion.por_confirmar).toEqual([]);
    expect(resultado.explicacion.exclusiones).toEqual([]);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(cache.guardarCache).not.toHaveBeenCalled();
    expect(ofertas.actualizarEvaluacion).not.toHaveBeenCalled();
});

test.each(casosF2.flatMap(([nombre, descripcion, regla, hayConflicto, titulo = 'Desarrollo web']) =>
    ['Senior', 'SR'].map(nivel => [nombre, descripcion, regla, hayConflicto, nivel, titulo])))(
    '%s: regla pública con metadato %s/%s/%s/%s',
    (nombre, descripcion, regla, hayConflicto, nivel, titulo) => {
        const oferta = crearOferta({ titulo, nivel_requerido: nivel, descripcion });
        const original = structuredClone(oferta);
        const resultado = reglas.evaluarReglasExclusion(oferta, prefs);
        expect(resultado.reglas).toEqual(regla ? [regla] : []);
        expect(resultado.porcentaje).toBe(regla ? porcentajes[regla] : null);
        expect(resultado.explicacion.por_confirmar).toHaveLength(hayConflicto ? 1 : 0);
        if (hayConflicto) expect(resultado.explicacion.por_confirmar[0].evidencia_oferta).toContain(`nivel_requerido: ${nivel}`);
        expect(oferta).toEqual(original);
    }
);

test.each(casosF2.flatMap(([nombre, descripcion, regla, hayConflicto, titulo = 'Desarrollo web']) =>
    ['Senior', 'SR'].flatMap(nivel => [true, false].flatMap(match =>
        [true, false].map(hit => [nombre, descripcion, regla, hayConflicto, nivel, match, hit, titulo])))))(
    '%s: lote público (%s/%s/%s/%s/%s/%s)',
    async (nombre, descripcion, regla, hayConflicto, nivel, match, hit, titulo) => {
        const oferta = acreditarEnAviso(crearOferta({ titulo, nivel_requerido: nivel, descripcion }), match);
        const original = structuredClone(oferta);
        const almacenada = respuesta(match);
        const cacheOriginal = structuredClone(almacenada);
        cache.buscarCache.mockResolvedValue(hit ? almacenada : null);
        proveedor.consultarDeepSeek.mockResolvedValue(JSON.stringify(veredictoCompacto(match)));
        ofertas.obtenerOfertasPendientes.mockResolvedValue([oferta]);
        const resumen = await servicio.evaluarOfertasPendientes();
        const aprobada = match;
        expect(resumen.aprobadas).toBe(aprobada ? 1 : 0);
        expect(resumen.rechazadas).toBe(aprobada ? 0 : 1);
        expect(resumen.errores).toBe(0);
        expect(ofertas.actualizarEvaluacion).toHaveBeenCalledTimes(1);
        const guardada = ofertas.actualizarEvaluacion.mock.calls[0];
        expect(guardada[1]).toBe(aprobada ? 'aprobada' : 'rechazada');
        expect(guardada[3]).toBe(respuesta(match).porcentaje);
        expect(guardada[7]?.por_confirmar || []).toHaveLength(hayConflicto ? 1 : 0);
        expect(guardada[7]?.exclusiones || []).toHaveLength(match ? 0 : 1);
        if (hayConflicto) expect(guardada[7].por_confirmar[0].evidencia_oferta).toContain(`nivel_requerido: ${nivel}`);
        expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(hit ? 0 : 1);
        expect(cache.guardarCache).toHaveBeenCalledTimes(hit ? 0 : 1);
        expect(oferta).toEqual(original);
        expect(almacenada).toEqual(cacheOriginal);
    }
);

test.each(['Senior', 'SR'])('F2 S9 conservo evidencia de la otra vacante: %s', nivel => {
    const [, descripcion] = casosF2.find(([nombre]) => nombre === 'F2 S9 otra vacante en otra cláusula');
    const resultado = reglas.evaluarReglasExclusion(crearOferta({ titulo: 'Desarrollo web', nivel_requerido: nivel, descripcion }), prefs);
    expect(resultado.explicacion.por_confirmar).toHaveLength(1);
    expect(resultado.explicacion.por_confirmar[0].evidencia_oferta).toContain('buscamos perfil junior para otra vacante');
    expect(resultado.explicacion.por_confirmar[0].evidencia_oferta).not.toContain('gestionar');
});

test.each(['Senior', 'SR'])('F2 S10 evidencia de la vacante personal real: %s', nivel => {
    const [, descripcion] = casosF2.find(([nombre]) => nombre === 'F2 S10 otra vacante personal');
    const resultado = reglas.evaluarReglasExclusion(crearOferta({ titulo: 'Desarrollo web', nivel_requerido: nivel, descripcion }), prefs);
    expect(resultado.explicacion.por_confirmar).toHaveLength(1);
    expect(resultado.explicacion.por_confirmar[0].evidencia_oferta).toContain('buscamos personal junior para otra vacante');
    expect(resultado.explicacion.por_confirmar[0].evidencia_oferta).not.toContain('gestionar');
});

test('el contrato nuevo cambia la firma incluso con instrucciones explícitas', () => {
    const opciones = { instrucciones: 'Sistema explícito' };
    const actual = construirIdentidadEvaluacion(conflicto, prefs, opciones);
    const anterior = construirIdentidadEvaluacion(conflicto, prefs, { ...opciones, version: 'evaluacion-v4' });
    expect(actual.firma_criterios_evaluacion).not.toBe(anterior.firma_criterios_evaluacion);
});
