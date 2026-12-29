'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({
    ...jest.requireActual('../../src/config/deepseek'),
    consultarDeepSeek: jest.fn(),
}));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ actualizarEvaluacion: jest.fn(), registrarErrorEvaluacion: jest.fn() }));

const { detectarRestriccionRemotaIncompatible } = require('../../src/servicios/evaluacion/criterio-ubicacion');
const { evaluarOferta } = require('../../src/servicios/servicio-evaluacion');
const { consultarDeepSeek } = require('../../src/config/deepseek');
const { buscarCache, guardarCache } = require('../../src/modelos/evaluacion-cache');
const { actualizarEvaluacion } = require('../../src/modelos/oferta');

const sinVeto = { detectado: false, patron: null, evidencia: null };
const casoR6 = 'Remote. Candidates for this role must reside in Europe, or in Argentina or Brazil for other roles only.';
const casoR8 = 'Remote. Applicants must be based in Europe or Argentina for this role.';
const casoR9 = 'Remote. Applicants must be based in Europe or Argentina for this role, and must be available during CET business hours.';
const casoR10 = 'Puesto remoto. Residentes de Europa o LATAM para esta vacante, con clientes en Argentina, pero residentes de Argentina no son elegibles.';

function detectar(descripcion) {
    return detectarRestriccionRemotaIncompatible({ modalidad: 'remoto', descripcion });
}

describe('Issue #186: alcance de las condiciones geográficas', () => {
    test.each([
        ['Remote. Candidates must reside in Europe or LATAM, but Argentina is not eligible.', 'must reside in europe'],
        ['Puesto remoto. Sólo para residentes de Europa o LATAM, pero Argentina no es elegible.', 'residentes de europa'],
        ['Remote. Candidates must reside in Europe, Brazil or LATAM, but Argentina is not eligible.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe, while Argentina is eligible for other roles only.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe, while applicants may work from Argentina only for other roles.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe, and Argentina is eligible for other roles only.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe. Argentina is eligible for other roles only.', 'must reside in europe'],
        ['Remote (Europe only), full-time.', 'remote (europe only)'],
        ['Remote (Europe only), or remote from Argentina for other roles only.', 'remote (europe only)'],
        ['Remote (Europe only), or remote from LATAM, but Argentina is not eligible.', 'remote (europe only)'],
        ['Remote. Candidates for this role must reside in Europe, or in Argentina for other roles only.', 'must reside in europe'],
        ['Remote. For this position: Candidates must reside in Europe, or in LATAM only for other positions.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe or LATAM, but residents of Argentina are not eligible.', 'must reside in europe'],
        ['Puesto remoto. Sólo para residentes de Europa o LATAM, pero residentes en Argentina no son elegibles.', 'residentes de europa'],
    ])('conserva el veto y la evidencia de %s', (descripcion, evidencia) => {
        expect(detectar(descripcion)).toEqual({ detectado: true, patron: 'remoto_restringido_pais', evidencia });
    });

    test.each([
        'Remote. Candidates must reside in Europe or LATAM, but Brazil is not eligible.',
        'Puesto remoto. Sólo para residentes de Europa o LATAM, pero Brasil no es elegible.',
        'Remote. This role is open to Argentina. Candidates must reside in Europe or Argentina for other roles only.',
        'Remote. This role is open to Argentina. Residents of Europe, Brazil and Argentina are eligible for other roles only.',
        'Remote. Candidates must reside in Europe or LATAM, but Argentina is not eligible for other roles only.',
        'Remote (Europe only), or remote from Argentina.',
        'Remote (Europe only), part-time, or remote from Argentina.',
        'Remote from Argentina. For other roles: Remote (Europe only), full-time.',
        'Remote. This role is open to Argentina. Candidates must reside in Europe, or in Argentina for other roles only.',
        'Remote. Candidates for this role must reside in Europe, or in Argentina.',
        'Remote. Candidates must reside in Europe or LATAM, but residents of Brazil are not eligible.',
        'Remote. Candidates must reside in Europe or LATAM, but residents of Canada are not eligible.',
    ])('no veta por una excepción no aplicable o una alternativa elegible en %s', descripcion => {
        expect(detectar(descripcion)).toEqual(sinVeto);
    });

    test.each([
        ['Remote. Candidates for this role must reside in Europe, or Argentina for other roles only.', 'must reside in europe'],
        ['Remote. Applicants must be based in Europe for this role, or in Argentina for other roles only.', 'applicants must be based in europe'],
        ['Remote. Applicants must be based in Europe for this role, or Argentina for other roles only.', 'applicants must be based in europe'],
        ['Remote. Candidates must reside in Europe or LATAM, excluding residents of Argentina.', 'must reside in europe'],
        ['Puesto remoto. Sólo para residentes de Europa o LATAM, excepto residentes de Argentina.', 'residentes de europa'],
        ['Remote. Candidates must reside in Europe or LATAM, except residents of Argentina.', 'must reside in europe'],
        ['Remote (Europe only), or remote from LATAM (excluding residents of Argentina).', 'remote (europe only)'],
        ['Remote. Candidates must reside in Europe or LATAM (excluding residents of Canada). Applicants must be based in Canada.', 'applicants must be based in canada'],
    ])('conserva el alcance y la evidencia con %s', (descripcion, evidencia) => {
        expect(detectar(descripcion)).toEqual({ detectado: true, patron: 'remoto_restringido_pais', evidencia });
    });

    test.each([
        'Remote. Applicants must be based in Europe for this role, or in Argentina.',
        'Remote. Candidates must reside in Europe or LATAM, except residents of Brazil.',
        'Remote. Candidates must reside in Europe or LATAM, excluding residents of Canada.',
    ])('no veta una alternativa propia ni una exclusión de terceros en %s', descripcion => {
        expect(detectar(descripcion)).toEqual(sinVeto);
    });

    test.each([
        casoR6,
        'Remote. Candidates for this role must reside in Europe, or in Brazil or Argentina for other roles only.',
        ...['Argentina, Brazil or Chile', 'Brazil, Argentina or Chile', 'Brazil, Chile or Argentina'].map(destinos =>
            `Remote. Candidates for this role must reside in Europe, or in ${destinos} for other roles only.`),
    ])('el orden de una lista ajena no cambia el veto ni su evidencia: %s', descripcion => {
        expect(detectar(descripcion)).toEqual({
            detectado: true, patron: 'remoto_restringido_pais', evidencia: 'must reside in europe',
        });
    });

    test.each([
        'Remote. Candidates for this role must reside in Europe or Argentina or Brazil, or remote from Canada or Chile for other roles only.',
        'Remote. Candidates for this role must reside in Europe, or in Argentina or Brazil.',
        'Remote. Candidates must reside in Europe, or in Argentina or Brazil for other roles only.',
    ])('conserva la apertura propia o descarta la condición enteramente ajena: %s', descripcion => {
        expect(detectar(descripcion)).toEqual(sinVeto);
    });

    test.each([
        ['Europe or Argentina, or in Brazil', sinVeto],
        ['Europe or Argentina, or Brazil', sinVeto],
        ['Europe or in Argentina, or Brazil', sinVeto],
        ['Europe, Argentina or Chile, or in Brazil', sinVeto],
        ['Europe or Argentina, Brazil or Chile, or in Canada', sinVeto],
        ...['Europe, or in Argentina or Brazil', 'Europe, or in Brazil or Argentina',
            'Europe, or in Brazil, Argentina, or Chile', 'Europe or in Brazil, Argentina, or Chile'].map(destinos => [
            destinos, { detectado: true, patron: 'remoto_restringido_pais', evidencia: 'must reside in europe' },
        ]),
    ])('distingue el límite ajeno de las disyunciones propias e internas: %s', (destinos, esperado) => {
        expect(detectar(`Remote. For this role: Candidates must reside in ${destinos} for other roles only.`)).toEqual(esperado);
    });

    test.each([
        'For this role: Candidates must reside in Europe, Argentina, or Chile',
        'For this role: Candidates must reside in Europe, Chile, or Argentina',
        'Candidates for this role must reside in Europe, Argentina, or Chile',
        'Candidates for this role must reside in Europe, Chile, or Argentina',
    ])('la coma de Oxford cierra la enumeración propia antes de la rama ajena: %s', requisito => {
        expect(detectar(`Remote. ${requisito}, or in Canada for other roles only.`)).toEqual(sinVeto);
    });

    test.each([
        [casoR8, 'Remote. For this role: Applicants must be based in Europe or Argentina.'],
        ['Puesto remoto. Residentes de Europa o Argentina para esta vacante.',
            'Puesto remoto. Para esta vacante: residentes de Europa o Argentina.'],
        [casoR8.replace(/\.$/, ', or in Brazil for other roles only.'),
            'Remote. For this role: Applicants must be based in Europe or Argentina, or in Brazil for other roles only.'],
    ])('R8 conserva los destinos al mover la marca del puesto: %s', (pospuesta, antepuesta) => {
        expect(detectar(antepuesta)).toEqual(sinVeto);
        expect(detectar(pospuesta)).toEqual(sinVeto);
    });

    test.each([
        'Remote. Applicants must be based in Europe for this role, or in Argentina for other roles only.',
        'Remote. Applicants must be based in Europe or Brazil for this role.',
        'Remote. Applicants must be based in Europe or Argentina for this role, but Argentina is not eligible.',
    ])('R8 conserva el veto cuando Argentina no es elegible: %s', descripcion => {
        expect(detectar(descripcion)).toEqual({
            detectado: true, patron: 'remoto_restringido_pais', evidencia: 'applicants must be based in europe',
        });
    });

    test.each([
        [casoR9,
            'Remote. For this role: Applicants must be based in Europe or Argentina, and must be available during CET business hours.'],
        [casoR9.replace(', and must', '. Applicants must'), casoR8],
        ['Puesto remoto. Residentes de Europa o Argentina para esta vacante, con disponibilidad horaria.',
            'Puesto remoto. Para esta vacante: residentes de Europa o Argentina, con disponibilidad horaria.'],
    ])('R9 separa la disponibilidad de la lista de residencia propia: %s', (pospuesta, control) => {
        expect(detectar(control)).toEqual(sinVeto);
        expect(detectar(pospuesta)).toEqual(sinVeto);
    });

    test.each([
        ['Remote. Applicants must be based in Europe or Argentina for this role, but Argentina is not eligible.',
            'applicants must be based in europe'],
        ['Remote. Applicants must be based in Europe for this role, or in Argentina for other roles only.',
            'applicants must be based in europe'],
        [casoR9.replace(/\.$/, ', but Argentina is not eligible.'), 'applicants must be based in europe'],
        ['Puesto remoto. Residentes de Europa para esta vacante, con clientes en Argentina.', 'residentes de europa'],
    ])('R9 conserva el veto territorial explícito: %s', (descripcion, evidencia) => {
        expect(detectar(descripcion)).toEqual({ detectado: true, patron: 'remoto_restringido_pais', evidencia });
    });

    test('una inelegibilidad posterior de otro país no excluye Argentina', () => {
        expect(detectar(casoR9.replace(/\.$/, ', but Brazil is not eligible.'))).toEqual(sinVeto);
    });

    test.each([
        casoR10, casoR10.replace(', con clientes en Argentina', ''),
        casoR10.replace(', con clientes', ', con disponibilidad horaria, con clientes'),
        casoR10.replace('Argentina, pero residentes', 'Argentina, con disponibilidad horaria, pero residentes'),
    ])('R10 conserva la exclusión explícita al separar incisos incidentales: %s', descripcion => {
        expect(detectar(descripcion)).toEqual({
            detectado: true, patron: 'remoto_restringido_pais', evidencia: 'residentes de europa',
        });
    });

    test('R10 conserva Argentina si la exclusión posterior sólo afecta a Brasil', () => {
        expect(detectar(casoR10.replace('residentes de Argentina', 'residentes de Brasil'))).toEqual(sinVeto);
    });

    test.each(['', ','])('R10 no confunde la residencia canadiense con la disponibilidad (separador %j)', separador => {
        const descripcion = casoR9.replace(/\.$/, `${separador} and applicants must be based in Canada, but Brazil is not eligible.`);
        expect(detectar(descripcion)).toEqual({
            detectado: true, patron: 'remoto_restringido_pais', evidencia: 'applicants must be based in canada',
        });
    });

    test.each([
        [casoR6, 'must reside in europe'],
        [casoR10, 'residentes de europa'],
    ])('la restricción es una señal y la falta de residencia se distingue: %s', async (descripcion, evidenciaEsperada) => {
        jest.clearAllMocks();
        consultarDeepSeek.mockResolvedValue(JSON.stringify({ m: null, r: 'perfil' }));
        const oferta = { titulo: 'Desarrollo de software', descripcion, modalidad: 'remoto' };
        const resultado = await evaluarOferta(oferta, undefined, undefined, { zonas_preferidas: ['CABA'] });
        expect(detectar(descripcion).evidencia).toBe(evidenciaEsperada);
        expect({
            match: resultado.match,
            error: resultado.error,
            perfil: resultado.perfil_por_confirmar,
            evidencia: resultado.explicacion.exclusiones.map(item => item.evidencia_oferta),
            lecturasCache: buscarCache.mock.calls.length,
            escriturasCache: guardarCache.mock.calls.length,
            consultasProveedor: consultarDeepSeek.mock.calls.length,
            escriturasOferta: actualizarEvaluacion.mock.calls.length,
        }).toEqual({
            match: null, error: false, perfil: true, evidencia: [],
            lecturasCache: 1, escriturasCache: 0, consultasProveedor: 1, escriturasOferta: 0,
        });
    });

    test.each([casoR8, casoR9])('evalúa una alternativa propia elegible sin persistir un veto local: %s', async descripcion => {
        jest.clearAllMocks();
        const evidencia = 'Desarrollo en TypeScript.';
        consultarDeepSeek.mockResolvedValue(JSON.stringify({ m: true, p: 70, r: 'TypeScript', o: evidencia, c: ['stack_tecnologico', 'TypeScript'] }));
        const oferta = { titulo: 'Desarrollo de software', descripcion: `${descripcion}\n${evidencia}`, modalidad: 'remoto' };
        const resultado = await evaluarOferta(oferta, undefined, undefined, { zonas_preferidas: ['CABA'], stack_tecnologico: ['TypeScript'] });
        expect(resultado).toMatchObject({ match: true, porcentaje: 70 });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(buscarCache).toHaveBeenCalledTimes(1);
        expect(guardarCache).not.toHaveBeenCalled();
        expect(actualizarEvaluacion).not.toHaveBeenCalled();
    });
});
