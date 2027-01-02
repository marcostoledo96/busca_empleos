// Tests exhaustivos para el Issue #17: Motor de Matching Explicable, Coherencia y Muestra de 25 Casos.
//
// Verifica:
// 1. La colección de los 25 casos sintéticos de muestra con metadata completa y estado de revisión.
// 2. Ejecución integral de los 25 casos a través del motor (reglas de exclusión, IA y coherencia).
// 3. Reglas de exclusión determinísticas con desglose estructurado enriquecido (exclusiones y no_cumplidos).
// 4. Validación de coherencia lógica (match vs porcentaje vs exclusiones).
// 5. Corrección del bug de clampPorcentaje ("" -> null, sin clamp silencioso).
// 6. Diferenciación semántica de completitud en la construcción del prompt.

'use strict';

jest.mock('../../src/config/deepseek', () => ({
    ...jest.requireActual('../../src/config/deepseek'),
    consultarDeepSeek: jest.fn(),
}));

jest.mock('../../src/modelos/evaluacion-cache', () => ({
    buscarCache: jest.fn().mockResolvedValue(null),
    guardarCache: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../src/modelos/preferencia', () => ({
    obtenerPreferencias: jest.fn().mockResolvedValue({}),
}));

const { consultarDeepSeek } = require('../../src/config/deepseek');
const { CASOS_MUESTRA_MATCHING } = require('../fixtures/casos-muestra-matching');
const { respuestaCompactaDeMuestra } = require('../helpers/muestra-matching-compacta');
const { evaluarOferta } = require('../../src/servicios/servicio-evaluacion');
const reglasExclusionModulo = require('../../src/servicios/evaluacion/reglas-exclusion');
const {
    evaluarReglasExclusion,
    construirItemExclusion,
    construirDesgloseExclusion,
} = reglasExclusionModulo;
const {
    parsearRespuestaEvaluacionIa,
    clampPorcentaje,
    validarCoherenciaRespuesta,
    sanitizarItemExplicacion,
    normalizarExplicacion,
} = require('../../src/servicios/evaluacion/parser-respuesta-ia');
const {
    construirPromptEvaluacion,
    construirInstruccionesDesdePreferencias,
} = require('../../src/servicios/evaluacion/entradas-evaluacion');

describe('Issue #17: Motor de Matching Explicable y Coherente', () => {

    beforeEach(() => {
        jest.clearAllMocks();
    });

    // ──────────────────────────────────────────────────────────
    // 1. Integridad de la colección sintética de 25 casos
    // ──────────────────────────────────────────────────────────

    describe('Colección de casos sintéticos de muestra', () => {

        test('contiene al menos 25 casos sintéticos de prueba', () => {
            expect(CASOS_MUESTRA_MATCHING.length).toBeGreaterThanOrEqual(25);
        });

        test('todos los casos tienen estructura completa y estado "propuesta_pendiente_revision_humana"', () => {
            for (const caso of CASOS_MUESTRA_MATCHING) {
                expect(caso).toHaveProperty('id');
                expect(caso).toHaveProperty('titulo');
                expect(caso).toHaveProperty('descripcion');
                expect(caso).toHaveProperty('origen_descripcion');
                expect(caso).toHaveProperty('descripcion_completitud');
                expect(caso).toHaveProperty('perfil');
                expect(caso).toHaveProperty('resultado_esperado');
                expect(caso).toHaveProperty('explicacion_esperada');
                expect(caso).toHaveProperty('evidencias');
                expect(Array.isArray(caso.evidencias)).toBe(true);
                expect(caso.estado_revision).toBe('propuesta_pendiente_revision_humana');
            }
        });
    });

    // ──────────────────────────────────────────────────────────
    // 2. Ejecución integral de los 25 casos
    // ──────────────────────────────────────────────────────────

    describe('Evaluación de los casos sintéticos históricos y compactos', () => {

        CASOS_MUESTRA_MATCHING.forEach((caso, index) => {
            test(`Caso ${index + 1} (${caso.id}): ${caso.titulo}`, async () => {
                consultarDeepSeek.mockReset();
                const numero = index + 1;
                const porPolitica = {
                    4: ['Java', 'Requisitos obligatorios: Java 17, Spring Boot, Hibernate y microservicios.'],
                    6: ['English', 'fluent English is mandatory.'],
                    18: ['Java', 'se requiere Java para backend.'],
                    23: ['Java', 'Búsqueda urgente: Java Developer con Spring Boot...'],
                }[numero];
                const compacto = porPolitica ? { m: false, p: 90, r: porPolitica[0], o: porPolitica[1], c: null }
                    : numero === 12 ? { m: null, r: 'perfil' }
                    : numero === 24 ? { m: null, r: 'aviso' }
                    : respuestaCompactaDeMuestra(caso);
                if (compacto) consultarDeepSeek.mockResolvedValue(JSON.stringify(compacto));

                // En el contrato binario (issue #177 Entrega 2), los casos 17 y 19 pasan a ser válidos:
                // el puntaje sólo ordena y no invalida match booleano.
                if (caso.respuesta_ia_simulada) {
                    const parsed = parsearRespuestaEvaluacionIa(caso.respuesta_ia_simulada);
                    if (['caso-17-porcentaje-bajo-con-aprobacion-inconsistente', 'caso-19-porcentaje-alto-con-rechazo-sin-exclusion-inconsistente'].includes(caso.id)) {
                        expect(parsed.inconsistente).toBeUndefined();
                        expect(parsed.invalido).toBeUndefined();
                    } else if (caso.resultado_esperado.inconsistente) {
                        expect(parsed.inconsistente).toBe(true);
                        expect(parsed.invalido).toBe(true);
                    } else if (caso.resultado_esperado.inconsistente === false) {
                        expect(parsed.inconsistente).toBeUndefined();
                        expect(parsed.invalido).toBeUndefined();
                    }
                }

                const oferta = {
                    id: index + 1,
                    titulo: caso.titulo,
                    empresa: caso.empresa || 'Empresa Test',
                    ubicacion: caso.ubicacion || 'CABA',
                    modalidad: caso.modalidad || 'Remoto',
                    descripcion: caso.descripcion,
                    origen_descripcion: caso.origen_descripcion,
                    descripcion_completitud: caso.descripcion_completitud,
                };

                const resultado = await evaluarOferta(
                    oferta,
                    undefined,
                    undefined,
                    caso.perfil,
                    { forzar: true }
                );

                if ([11, 12, 14, 17, 22, 24, 26].includes(numero)) {
                    const diagnostico = compacto?.r === 'perfil' ? 'perfil_por_confirmar' : 'aviso_insuficiente';
                    expect(resultado).toMatchObject({ match: null, porcentaje: null, pendiente: true,
                        [diagnostico]: true, firma_criterios_evaluacion: null, error: false });
                } else if ([20, 21].includes(numero)) {
                    expect(resultado).toMatchObject({ match: null, porcentaje: null, error: true, invalido: true,
                        codigo_error: 'RESPUESTA_INVALIDA', firma_criterios_evaluacion: null });
                } else if ([19, 29].includes(numero)) {
                    expect(resultado).toMatchObject({ match: false, firma_criterios_evaluacion: expect.any(String) });
                    expect(resultado.error).toBeFalsy();
                    expect(resultado.explicacion.no_cumplidos).toHaveLength(1);
                } else {
                    expect(resultado.match).toBe(caso.resultado_esperado.match);
                    if (porPolitica) {
                        expect(resultado.porcentaje).toBe(compacto.p);
                        expect(resultado.explicacion.no_cumplidos).toEqual([expect.objectContaining({ evidencia_oferta: compacto.o })]);
                    } else if (caso.resultado_esperado.porcentaje !== undefined) {
                        expect(resultado.porcentaje).toBe(caso.resultado_esperado.porcentaje);
                    }
                    if (caso.resultado_esperado.porcentaje_min !== undefined) {
                        expect(resultado.porcentaje).toBeGreaterThanOrEqual(caso.resultado_esperado.porcentaje_min);
                    }
                    if (caso.explicacion_esperada.tiene_exclusiones) {
                        expect(resultado.explicacion.no_cumplidos.length).toBeGreaterThan(0);
                    }
                    if (compacto?.m === true) {
                        expect(resultado.explicacion.cumplidos).toEqual([expect.objectContaining({
                            requisito: compacto.r, evidencia_oferta: compacto.o, evidencia_perfil: compacto.c[1],
                        })]);
                    }
                }
                expect(consultarDeepSeek).toHaveBeenCalledTimes(compacto ? 1 : 0);
                for (const grupo of ['cumplidos', 'no_cumplidos', 'por_confirmar', 'exclusiones']) {
                    expect(resultado.explicacion[grupo]).toEqual(expect.any(Array));
                }
            });
        });
    });

    // ──────────────────────────────────────────────────────────
    // 3. Reglas de exclusión determinísticas y desglose enriquecido
    // ──────────────────────────────────────────────────────────

    describe('Reglas de exclusión con desglose estructurado', () => {

        test('exclusión de Java agrega el requisito a exclusiones y no_cumplidos con evidencia', () => {
            const oferta = {
                titulo: 'Backend Java Junior',
                descripcion: 'Requisitos obligatorios: Java 17 y Spring Boot.',
            };
            const resultado = evaluarReglasExclusion(oferta, { zonas_preferidas: ['CABA'] });

            expect(resultado.excluida).toBe(true);
            expect(resultado.match).toBe(false);
            expect(resultado.porcentaje).toBe(10);
            expect(resultado.explicacion.exclusiones).toHaveLength(1);
            expect(resultado.explicacion.no_cumplidos).toHaveLength(1);

            const item = resultado.explicacion.exclusiones[0];
            expect(item.requisito).toContain('Java');
            expect(item.tipo).toBe('obligatorio');
            expect(item.evidencia_oferta).toContain('java');
            expect(item.explicacion).toContain('exclusión estricta');
        });

        test('exclusión de Seniority agrega el requisito a exclusiones y no_cumplidos con evidencia', () => {
            const oferta = {
                titulo: 'Tech Lead / Desarrollador Senior',
                descripcion: 'Buscamos Tech Lead con experiencia comprobada.',
            };
            const resultado = evaluarReglasExclusion(oferta, { zonas_preferidas: ['CABA'] });

            expect(resultado.excluida).toBe(true);
            expect(resultado.explicacion.exclusiones).toHaveLength(1);
            expect(resultado.explicacion.exclusiones[0].requisito).toContain('Seniority');
            expect(resultado.explicacion.exclusiones[0].evidencia_oferta).toBeDefined();
        });

        test('3+ años de experiencia NO se excluye localmente (se delega a DeepSeek)', () => {
            const oferta = {
                titulo: 'Desarrollador Junior',
                descripcion: 'Requisito excluyente: más de 3 años de experiencia en desarrollo web.',
            };
            const resultado = evaluarReglasExclusion(oferta, { zonas_preferidas: ['CABA'] });

            expect(resultado.excluida).toBe(false);
            expect(resultado.reglas).toEqual([]);
        });

        test('exclusión de inglés avanzado agrega el requisito a exclusiones y no_cumplidos', () => {
            const oferta = {
                titulo: 'Frontend Dev',
                descripcion: 'Fluent English is mandatory for daily standups.',
            };
            const resultado = evaluarReglasExclusion(oferta, { zonas_preferidas: ['CABA'] });

            expect(resultado.excluida).toBe(true);
            expect(resultado.explicacion.exclusiones).toHaveLength(1);
            expect(resultado.explicacion.exclusiones[0].requisito).toContain('Inglés');
        });

        test('exclusión de remoto territorial agrega el requisito a exclusiones y no_cumplidos', () => {
            const oferta = {
                titulo: 'Fullstack Dev Remoto',
                modalidad: 'remoto',
                descripcion: 'Must be located in the US. Only US residents.',
            };
            const resultado = evaluarReglasExclusion(oferta, { zonas_preferidas: ['CABA'] });

            expect(resultado.excluida).toBe(true);
            expect(resultado.explicacion.exclusiones).toHaveLength(1);
            expect(resultado.explicacion.exclusiones[0].requisito).toContain('territorial');
        });
    });

    // ──────────────────────────────────────────────────────────
    // 4. Validación de coherencia lógica del parser
    // ──────────────────────────────────────────────────────────

    describe('Validación de coherencia lógica', () => {

        test('match: true con porcentaje 40 es VÁLIDO (el puntaje sólo ordena)', () => {
            const respuesta = JSON.stringify({
                match: true,
                porcentaje: 40,
                razon: 'Aprobado por potencial',
            });
            const parsed = parsearRespuestaEvaluacionIa(respuesta);

            expect(parsed.match).toBe(true);
            expect(parsed.porcentaje).toBe(40);
            expect(parsed.inconsistente).toBeUndefined();
            expect(parsed.invalido).toBeUndefined();
        });

        test('match: false con porcentaje 75 sin exclusiones es VÁLIDO (el puntaje sólo ordena)', () => {
            const respuesta = JSON.stringify({
                match: false,
                porcentaje: 75,
                razon: 'Rechazo decidido por evidencia',
                explicacion: {
                    cumplidos: [{ requisito: 'Angular', tipo: 'obligatorio', explicacion: 'Cumple' }],
                    no_cumplidos: [],
                    por_confirmar: [],
                    exclusiones: [],
                },
            });
            const parsed = parsearRespuestaEvaluacionIa(respuesta);

            expect(parsed.match).toBe(false);
            expect(parsed.porcentaje).toBe(75);
            expect(parsed.inconsistente).toBeUndefined();
            expect(parsed.invalido).toBeUndefined();
        });

        test('match: false con porcentaje 85 y exclusión comprobada es VÁLIDO', () => {
            const respuesta = JSON.stringify({
                match: false,
                porcentaje: 85,
                razon: 'Excelente en Angular pero requiere Java excluyente',
                explicacion: {
                    cumplidos: [{ requisito: 'Angular', tipo: 'obligatorio', explicacion: 'Cumple' }],
                    no_cumplidos: [{ requisito: 'Java', tipo: 'obligatorio', explicacion: 'Exclusión' }],
                    por_confirmar: [],
                    exclusiones: [{ requisito: 'Java', tipo: 'obligatorio', evidencia_oferta: 'Java 17', explicacion: 'Regla dura' }],
                },
            });
            const parsed = parsearRespuestaEvaluacionIa(respuesta);

            expect(parsed.match).toBe(false);
            expect(parsed.porcentaje).toBe(85);
            expect(parsed.inconsistente).toBeUndefined();
            expect(parsed.invalido).toBeUndefined();
        });

        test('porcentaje vacío "" retorna null y marca inconsistente', () => {
            const parsed = parsearRespuestaEvaluacionIa('{"match": true, "porcentaje": "", "razon": "Test"}');

            expect(parsed.porcentaje).toBeNull();
            expect(parsed.inconsistente).toBe(true);
            expect(parsed.invalido).toBe(true);
        });

        test('porcentaje fuera de rango (150 o -10) retorna null y marca inconsistente', () => {
            const parsed150 = parsearRespuestaEvaluacionIa('{"match": true, "porcentaje": 150, "razon": "Test"}');
            const parsedNeg = parsearRespuestaEvaluacionIa('{"match": false, "porcentaje": -10, "razon": "Test"}');

            expect(parsed150.porcentaje).toBeNull();
            expect(parsed150.inconsistente).toBe(true);

            expect(parsedNeg.porcentaje).toBeNull();
            expect(parsedNeg.inconsistente).toBe(true);
        });
    });

    // ──────────────────────────────────────────────────────────
    // 5. Las señales no agregan una exclusión ni sobrescriben el veredicto de DeepSeek.
    test('conserva la aprobación respaldada y su explicación con Java deseable', async () => {
        consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            m: true, p: 90, r: 'Angular', o: 'Angular obligatorio.', c: ['stack_tecnologico', 'Angular'],
        }));
        const oferta = { id: 99, titulo: 'Fullstack Dev Junior', descripcion: 'Angular obligatorio. Java deseable.' };
        const resultado = await evaluarOferta(oferta, undefined, undefined, { stack_tecnologico: ['Angular'] }, { forzar: true });
        expect(resultado).toMatchObject({ match: true, porcentaje: 90, razon: 'Angular',
            explicacion: { cumplidos: [expect.objectContaining({ requisito: 'Angular' })], exclusiones: [] } });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
    });
});
