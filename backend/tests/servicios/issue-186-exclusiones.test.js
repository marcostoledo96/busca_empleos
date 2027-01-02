'use strict';

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({
    ...jest.requireActual('../../src/config/deepseek'),
    consultarDeepSeek: jest.fn(),
}));
jest.mock('../../src/modelos/evaluacion-cache', () => ({ buscarCache: jest.fn(), guardarCache: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ actualizarEvaluacion: jest.fn(), registrarErrorEvaluacion: jest.fn() }));
jest.mock('../../src/modelos/evaluacion-lote', () => ({ crearLote: jest.fn(), actualizarProgreso: jest.fn(), finalizarLote: jest.fn() }));

const { evaluarReglasExclusion } = require('../../src/servicios/evaluacion/reglas-exclusion');
const { resolverModalidadOferta } = require('../../src/servicios/servicio-normalizacion');
const { evaluarOferta, evaluarOfertasPendientes } = require('../../src/servicios/servicio-evaluacion');
const { consultarDeepSeek } = require('../../src/config/deepseek');
const { buscarCache, guardarCache } = require('../../src/modelos/evaluacion-cache');
const { crearLote, finalizarLote } = require('../../src/modelos/evaluacion-lote');
const { actualizarEvaluacion, registrarErrorEvaluacion } = require('../../src/modelos/oferta');

const perfil = {
    zonas_preferidas: ['CABA', 'GBA Oeste'],
    stack_tecnologico: ['C#'],
    conocimientos_ausentes: ['Java'],
    perfil_profesional: 'Desarrollé y publiqué una API de turnos en C#.',
};
const oferta = { titulo: 'Desarrollo de software', descripcion: 'Mantenimiento de una aplicación de turnos.' };

function comprobarReglas(aviso, reglas, preferencias = perfil) {
    const resultado = evaluarReglasExclusion({ ...oferta, ...aviso }, preferencias);
    expect(resultado).toMatchObject({
        reglas,
        excluida: reglas.length > 0,
        match: reglas.length === 0,
        porcentaje: reglas.length ? 10 : null,
        razon: reglas.length ? expect.any(String) : '',
    });
    expect(resultado.explicacion.exclusiones).toHaveLength(reglas.length);
    expect(resultado.explicacion.no_cumplidos).toEqual(resultado.explicacion.exclusiones);
    return resultado;
}

describe('Java: opciones de una lista y obligaciones separadas', () => {
    test.each([
        ['«one of» con comas y C#', 'Required: one of Java, Python, C#.', []],
        ['«one of» con conjunción final', 'One of Java, Python and C# is required.', []],
        ['«one of» con coma antes de «or»', 'One of Java, Python, or C# is required.', []],
        ['«al menos uno» ya reconocido', 'Se requiere experiencia en al menos uno de Java, Python y C#.', []],
        ['Java obligatorio', 'Se requiere experiencia en Java.', ['java']],
        ['todas las opciones son Java', 'One of Java, Spring Boot, or Hibernate is required.', ['java']],
        ['el sufijo no es otra opción', 'One of Java and Hibernate is required.', ['java']],
        ['una etiqueta tras la coma no es una tecnología', 'One of Java or Hibernate, mandatory.', ['java']],
        ['una conjunción incidental no agrega otra tecnología', 'Required: one of Java or Hibernate and teamwork.', ['java']],
        ['obligación independiente tras la lista', 'One of Java, Python and C# is required, and Java is mandatory for maintenance.', ['java']],
        ['obligación acumulativa tras el predicado', 'One of Java, Python and C# is required, as well as Java experience.', ['java']],
        ['obligación propia con conector acumulativo', 'One of Java, Python or C# is required, plus mandatory Java experience.', ['java']],
        ['obligación pospuesta tras «plus»', 'One of Java, Python and C# is required, plus Java is mandatory.', ['java'], 'plus java is mandatory'],
        ['obligación pospuesta con el requisito completo', 'One of Java, Python or C# is required plus Java experience is required.', ['java'], 'plus java experience is required'],
        ['«plus» no vuelve obligatoria una opción explícitamente deseable', 'One of Java, Python and C# is required, plus Java is optional.', []],
        ['«plus» no convierte una negación en requisito', 'One of Java, Python and C# is required, plus Java is not mandatory.', []],
        ['experiencia adicional deseable', 'One of Java, Python and C# is required, plus optional Java experience.', []],
        ['Java opcional', 'Java es deseable, no obligatorio.', []],
        ['Java con obligatoriedad negada', 'Java is not mandatory.', []],
        ['Java con requisito negado', 'Java is not required.', []],
        ['Java con obligatoriedad afirmada', 'Java is mandatory.', ['java'], 'java is mandatory'],
        ['Java con requisito afirmado', 'Java is required.', ['java'], 'java is required'],
        ['Java obligado después de una negación distinta', 'Java is not mandatory. Java is required for maintenance.', ['java'], 'java is required for maintenance'],
        ['Java obligado antes de una negación distinta', 'Java is mandatory for maintenance. Java is not mandatory.', ['java'], 'java is mandatory for maintenance'],
        ['mención incidental de Java', 'La aplicación anterior utilizaba Java. El equipo mantiene pantallas de turnos.', []],
        ['años solamente', 'Se requieren 5 años de experiencia profesional.', []],
    ])('%s', (_caso, descripcion, reglas, evidencia = 'java') => {
        const resultado = comprobarReglas({ descripcion }, reglas);
        if (reglas.length) {
            expect(resultado.razon).toContain('La oferta requiere Java');
            expect(resultado.explicacion.exclusiones[0].evidencia_oferta).toContain(evidencia);
        }
    });

    test('un requisito negado de otra tecnología no borra el rol Java del título', () => {
        const resultado = comprobarReglas({ titulo: 'Java Developer — Python is not mandatory.' }, ['java']);
        expect(resultado.explicacion.exclusiones[0].evidencia_oferta).toBe('java developer — python is not mandatory');
    });

    test.each(['along with', 'in addition to'])('distingue la obligación adicional indicada por «%s»', enlace => {
        const encabezado = 'One of Java, Python and C# is required';
        const obligatorio = comprobarReglas({ descripcion: `${encabezado}, ${enlace} Spring Boot.` }, ['java']);
        expect(obligatorio.explicacion.exclusiones[0].evidencia_oferta).toContain('spring boot');
        comprobarReglas({ descripcion: `${encabezado}, ${enlace} optional Spring Boot experience.` }, []);
    });
});

describe('Elegibilidad geográfica y modalidad', () => {
    test.each([
        ['Morón', perfil.zonas_preferidas, []],
        ['Olivos', ['GBA Norte'], []],
        ['Olivos', perfil.zonas_preferidas, ['ubicacion_modalidad']],
        ['Grand Bourg', perfil.zonas_preferidas, ['ubicacion_modalidad']],
    ])('presencial en %s con zonas %j', (ubicacion, zonas_preferidas, reglas) => {
        const resultado = comprobarReglas({ modalidad: 'presencial', ubicacion }, reglas, { ...perfil, zonas_preferidas });
        if (reglas.length) expect(resultado.razon).toBe(`La oferta es presencial en ${ubicacion}, fuera de las zonas preferidas.`);
    });

    test.each([
        ['Remote — Europe only', 'remote — europe only'],
        ['Remote – EU only', 'remote – eu only'],
        ['Remote (Europe only)', 'remote (europe only)'],
        ['Remote: Europe only', 'remote: europe only'],
        ['Remote — Europe only. Our clients are in Argentina.', 'remote — europe only'],
        ['Remote — Europe only, our clients are in Argentina.', 'remote — europe only'],
        ['Remote. Candidates must reside in Europe.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe or LATAM but not Argentina.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe or LATAM only, excluding Argentina.', 'must reside in europe'],
        ['Remote (Europe only), or remote from LATAM (excluding Argentina).', 'remote (europe only)'],
        ['Remote (Europe only),\nor remote from LATAM only (excluding Argentina).', 'remote (europe only)'],
        ['Remote. Candidates must reside in Europe, Brazil or Argentina only, except Argentina.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe, Brazil or LATAM only, excluding Chile and Argentina.', 'must reside in europe'],
        ['Remote (Europe only), or remote from LATAM (excluding Chile and Argentina).', 'remote (europe only)'],
        ['Remote. Candidates must reside in Europe, Brazil or Argentina. Applicants must be based in Canada.', 'applicants must be based in canada'],
        ['Remote. Candidates must reside in Europe, Brazil or Argentina, and applicants must be based in Canada.', 'applicants must be based in canada'],
        ['Remote. Candidates must reside in Europe, or Argentina and applicants must be based in Canada.', 'applicants must be based in canada'],
        ['Remote. Candidates must reside in Europe, Brazil or Argentina for other roles.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe, Argentina experience is a plus.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe, our clients are in Argentina.', 'must reside in europe'],
        ['Remote (Europe only)\nor remote from LATAM but not Argentina.', 'remote (europe only)'],
        ['Remote (Europe only)\nor remote from Brazil or Chile.', 'remote (europe only)'],
        ['Remote. Candidates must reside in Europe or Brazil, Chile or Peru.', 'must reside in europe'],
        ['Remote. Candidates must reside in Europe or LATAM (including Argentina). Applicants must be based in Canada.', 'applicants must be based in canada'],
        ['Other positions:\nBackend developer\nRemote (LATAM only).\nFor this role: Remote (Europe only).', 'remote (europe only)'],
        ['Other positions:\nBackend developer\nRemote (LATAM only).\nFor this role - Remote (Europe only).', 'remote (europe only)'],
        ['Remote. Candidates must reside in Europe and LATAM experience is a plus.', 'must reside in europe'],
        ['Remote. Applicants must be based in Europe and Argentina is not eligible.', 'applicants must be based in europe'],
        ['Remote. Candidates must reside in Europe or LATAM experience is preferred.', 'must reside in europe'],
        ['Remote (Europe only)\nOur offices are in Argentina.', 'remote (europe only)'],
        ['For other roles:\nRemote (LATAM only).\nThis role is remote.\nRemote (Europe only).', 'remote (europe only)'],
        ['Other positions:\nBackend developer\nRemote (LATAM only).\nFor this role: Candidates must reside in Europe.', 'must reside in europe'],
        ['Other positions:\nBackend developer\nRemote (LATAM only).\nFor this position:\nRemote (Europe only).', 'remote (europe only)'],
        ['Other positions:\nBackend developer\nRemote — EU only.\nThis role is remote.\nRemote (Europe only).', 'remote (europe only)'],
        ['Remote (Europe only)\nor remote from Argentina, Brazil or Chile. Applicants must be based in Canada.', 'applicants must be based in canada'],
        ['Remote (Europe only)\nor Argentina is not eligible.', 'remote (europe only)'],
        ['Remote (Europe only)\nor partners may work from Argentina, Brazil or Chile.', 'remote (europe only)'],
        ['Remote (Europe only)\nor remote from LATAM (excluding Argentina).', 'remote (europe only)'],
        ['Remote. Candidates must reside in Europe or LATAM and applicants must be based in Canada.', 'applicants must be based in canada'],
        ['Remote: US residents only', 'us residents only'],
        ['Remote (Canada only)', 'remote (canada only)'],
    ])('excluye por elegibilidad explícita: %s', (descripcion, evidencia) => {
        const aviso = { ...oferta, descripcion };
        expect(resolverModalidadOferta(aviso).modalidad).toBe('remoto');
        const resultado = comprobarReglas(aviso, ['ubicacion_modalidad']);
        expect(resultado.razon).toBe(`La oferta es remota pero está restringida a residentes de otro país («${evidencia}»), incompatible con candidato en Argentina.`);
        expect(resultado.explicacion.exclusiones[0].evidencia_oferta).toBe(evidencia);
    });

    test.each([
        'Remote — Argentina only.',
        'Remote (LATAM only).',
        'Remote — Europe or Argentina only.',
        'Remote (EU or LATAM only).',
        'Remote (Europe only) or remote from Argentina.',
        'Remote (Europe only)\nor remote from Argentina.',
        'Remote (Europe only)\nor remote from Argentina, Brazil or Chile.',
        'Remote (Europe only)\nor remote from Brazil, Argentina or Chile.',
        'Remote (Europe only)\nor remote from Brazil or Argentina.',
        'Remote. Candidates must reside in Europe or Brazil, Argentina or Chile.',
        'Remote. Candidates must reside in Europe, Brazil or Argentina.',
        'Remote. Candidates must reside in Europe, Brazil, Argentina, or Chile.',
        'Remote. Candidates must reside in Europe or LATAM only, excluding Chile.',
        'Remote (Europe only), or remote from LATAM (including Argentina).',
        'Remote (Europe only), or remote from LATAM (including Brazil and Argentina).',
        'Remote. Candidates must reside in Europe, Brazil or Argentina, and our clients are in Europe.',
        'Remote. Candidates must reside in Europe or LATAM (including Argentina).',
        'Remote (Europe only)\nor Argentina, Brazil, or Chile.',
        'Remote (Europe only)\nor remote from LATAM (including Argentina).',
        'Remote (Europe only) — or remote from Argentina.',
        'Remote. Candidates must reside in Europe or LATAM.',
        'Remote. Residents of Europe or Argentina only.',
        'Remote. Applicants must be based in Europe or Argentina.',
        'Remote. Candidates must reside in Argentina or Europe.',
        'Remote: US or LATAM only.',
        'Remote. Our offices and clients are in Europe only.',
        'Remote — Europe only for other roles. This role is open to Argentina.',
        'Remote. For other roles: Remote (Europe only).',
        'Remote. For other roles — Remote (Europe only).',
        'Remote. This position is open to Argentina. For other roles:\nRemote (Europe only).',
        'Remote from Argentina. Other positions:\nRemote — Europe only.',
        'This position is open to Argentina.\nOther positions:\nBackend developer\nRemote (Europe only).',
        'This position is open to Argentina.\nOtros puestos:\nBackend developer\nRemote (Europe only).',
        'This position is open to Argentina.\nOther positions:\nBackend developer\nThis role-based list follows.\nRemote (Europe only).',
        'This position is remote and open to Argentina.\nOther positions:\nBackend developer\nCandidates must reside in Europe.',
    ])('no excluye por apertura, referencia incidental o alcance ajeno: %s', descripcion => {
        comprobarReglas({ descripcion }, []);
    });

    test.each([
        [' or LATAM only — excluding Argentina.', 'must reside in europe'],
        [' or LATAM only – excluding Argentina.', 'must reside in europe'],
        [', Brazil or Argentina, with availability for weekly meetings.', null],
        [', Brazil or Argentina, with our offices in Europe.', null],
        [', Brazil or Argentina, applicants must be based in Canada.', 'applicants must be based in canada'],
        [', Brazil or Argentina, while applicants must be based in Canada.', 'applicants must be based in canada'],
        [' or LATAM only — excluding Argentina, with availability for weekly meetings.', 'must reside in europe'],
        [' or LATAM only — applicants must be based in Canada.', 'applicants must be based in canada'],
        [', Brazil, Argentina, with availability for weekly meetings.', 'must reside in europe'],
    ])('respeta el límite de elegibilidad tras Europa%s', (sufijo, evidencia) => {
        const descripcion = `Remote. Candidates must reside in Europe${sufijo}`;
        const resultado = comprobarReglas({ descripcion }, evidencia ? ['ubicacion_modalidad'] : []);
        if (evidencia) {
            expect(resultado.razon).toBe(`La oferta es remota pero está restringida a residentes de otro país («${evidencia}»), incompatible con candidato en Argentina.`);
            expect(resultado.explicacion.exclusiones[0].evidencia_oferta).toBe(evidencia);
        }
    });

    test('no deduce una modalidad desde Grand Bourg o desde una mención de Europa', () => {
        const aviso = { ...oferta, ubicacion: 'Grand Bourg', descripcion: 'El equipo colabora con clientes en Europa.' };
        expect(resolverModalidadOferta(aviso).modalidad).toBeNull();
        comprobarReglas(aviso, []);
    });

    test.each([
        ['One of Java, Python and C# is required.', ['ubicacion_modalidad']],
        ['Se requiere experiencia en Java.', ['java', 'ubicacion_modalidad']],
    ])('conserva las restricciones independientes: %s', (requisito, reglas) => {
        comprobarReglas({ descripcion: `Remote (Europe only). ${requisito}` }, reglas);
    });
});


describe('Evaluación individual v35: señales locales consultivas y descarte de vetos locales en caché', () => {
    beforeEach(() => {
        jest.resetAllMocks();
        buscarCache.mockResolvedValue(null);
    });

    test('pasa señales locales al prompt y respeta la decisión estructurada aprobada de DeepSeek', async () => {
        const aviso = { ...oferta, modalidad: 'remoto', descripcion: 'One of Java, Python and C# is required.' };
        consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            m: true, p: 75, r: 'C# cubre la alternativa requerida sin depender de Java.',
            o: aviso.descripcion, c: ['stack_tecnologico', 'C#'],
        }));
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        expect(resultado).toMatchObject({ match: true, porcentaje: 75, firma_criterios_evaluacion: expect.any(String) });
        expect(resultado.error).toBeFalsy();
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(consultarDeepSeek.mock.calls[0][0]).toContain(perfil.perfil_profesional);
        expect(guardarCache).not.toHaveBeenCalled();
    });

    test('no reutiliza un veto local anterior de Java aunque tenga firma vigente', async () => {
        const aviso = { ...oferta, modalidad: 'remoto', descripcion: 'Required: one of Java, Python, C#.' };
        const item = {
            requisito: 'Tecnología no permitida: Java', tipo: 'obligatorio',
            evidencia_oferta: 'required: one of java, python, c#',
            evidencia_perfil: 'Perfil excluye explícitamente posiciones con Java',
            explicacion: 'Se activó la regla de exclusión estricta: el perfil no acepta tecnologías del ecosistema Java.',
        };
        buscarCache.mockImplementationOnce(async (_hash, firma) => ({
            match: false, porcentaje: 10, razon: 'La oferta requiere Java como tecnología principal o excluyente.',
            explicacion: { cumplidos: [], no_cumplidos: [item], por_confirmar: [], exclusiones: [item] },
            firma_criterios_evaluacion: firma,
        }));
        consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            m: true, p: 25, r: 'Compatible por C#.', o: 'C#', c: ['stack_tecnologico', 'C#'],
        }));
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(resultado).toMatchObject({ match: true, porcentaje: 25, razon: 'Compatible por C#.' });
        expect(guardarCache).not.toHaveBeenCalled();
    });

    test('no reutiliza un veto geográfico local con firma vigente si la oferta admite LATAM', async () => {
        const aviso = { ...oferta, modalidad: 'remoto', descripcion: 'Remote. Candidates must reside in Europe or LATAM. Desarrollo con C#.' };
        const item = {
            requisito: 'Residencia territorial remota compatible', tipo: 'obligatorio',
            evidencia_oferta: 'must reside in europe', evidencia_perfil: 'Candidato radicado en Argentina',
            explicacion: 'La oferta es remota pero está restringida a residentes de otro país.',
        };
        buscarCache.mockImplementationOnce(async (_hash, firma) => ({
            match: false, porcentaje: 10, razon: 'La oferta está restringida a Europa.',
            explicacion: { cumplidos: [], no_cumplidos: [item], por_confirmar: [], exclusiones: [item] },
            firma_criterios_evaluacion: firma,
        }));
        consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
            m: true, p: 80, r: 'Admite LATAM y coincide con C#.', o: 'Europe or LATAM', c: ['stack_tecnologico', 'C#'],
        }));
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        expect(buscarCache).toHaveBeenCalledTimes(1);
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(resultado).toMatchObject({ match: true, porcentaje: 80 });
        expect(guardarCache).not.toHaveBeenCalled();
    });

    test('fallo estructural en lote preserva la decisión previa y no cachea', async () => {
        const datosPrevios = {
            estado_evaluacion: 'aprobada', porcentaje_match: 25, razon_evaluacion: 'Decisión previa',
            fecha_evaluacion: '2026-01-01T00:00:00.000Z', firma_criterios_evaluacion: 'firma-sintetica-previa',
            estado_postulacion: 'postulado', nota_postulacion: 'Nota sintética',
        };
        const anterior = Object.freeze({ ...oferta, id: 186, ...datosPrevios });
        consultarDeepSeek.mockResolvedValueOnce('{"m":true,"p":101,"r":"fuera de rango"}');
        crearLote.mockResolvedValue({ id: 1 });
        finalizarLote.mockResolvedValue(true);
        registrarErrorEvaluacion.mockResolvedValue({ ...anterior, evaluacion_error_mensaje: 'DeepSeek devolvió una evaluación sin estructura válida.' });
        const resumen = await evaluarOfertasPendientes([anterior], null, { preferenciasFijadas: perfil });
        expect(resumen).toMatchObject({ total: 1, aprobadas: 0, rechazadas: 0, errores: 1 });
        expect(registrarErrorEvaluacion).toHaveBeenCalledWith(186, 'DeepSeek devolvió una evaluación sin estructura válida.', anterior.descripcion);
        expect(actualizarEvaluacion).not.toHaveBeenCalled();
        expect(guardarCache).not.toHaveBeenCalled();
    });
});
