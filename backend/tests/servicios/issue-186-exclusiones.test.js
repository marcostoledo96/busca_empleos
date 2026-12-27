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

const alternativa = { ...oferta, modalidad: 'remoto', descripcion: 'Se requiere experiencia en Java o C#.' };
const java = {
    requisito: 'Java', tipo: 'obligatorio', evidencia_oferta: alternativa.descripcion,
    evidencia_perfil: 'Sin conocimientos de Java.', explicacion: 'El perfil no acredita Java.',
};
const certificacion = {
    requisito: 'Certificación técnica vigente', tipo: 'obligatorio', evidencia_oferta: 'Certificación técnica vigente obligatoria.',
    evidencia_perfil: 'El perfil no acredita esa certificación.', explicacion: 'Falta una condición independiente.',
};
const docker = {
    requisito: 'Docker', tipo: 'deseable', evidencia_oferta: 'Docker es deseable.',
    evidencia_perfil: 'No acredita Docker.', explicacion: 'Es un plus.',
};
const rechazo = {
    match: false, porcentaje: 85, razon: 'No acredita Java.',
    explicacion: { cumplidos: [], no_cumplidos: [java], por_confirmar: [], exclusiones: [java] },
};
const aprobacion = { match: true, porcentaje: 25, razon: 'Demostró el uso de C#.' };
const alternativaInglesa = 'Experience in Java or C# is required.';
const negacionPostpuestaJava = 'Experience in Java or C# is not required.';
const negacionObligatoriedadJava = 'Experience in Java or C# is not mandatory.';
const negacionNominalJava = 'Java experience is not mandatory.';
const javaOCSharpObligatorio = 'Java or C# is required.';
const experienciaNominalAlternativa = 'Java or C# experience is required.';
const experienciaAlternativaPorRama = 'Java experience or C# experience is required.';
const avisosConExperienciaAlternativa = [experienciaNominalAlternativa, experienciaAlternativaPorRama, alternativaInglesa]
    .map(obligacion => `${obligacion} ${negacionNominalJava}`);
const rechazoPorNoObligatorios = 'Inconsistencia detectada: la oferta fue rechazada únicamente por requisitos deseables o negados en el aviso.';

describe('Evaluación individual con respuestas sintéticas de DeepSeek', () => {
    beforeEach(() => {
        jest.resetAllMocks();
    });

    test.each([
        ['hands-on Java experience is mandatory', true], ['hands-on Java experience is optional', false],
        ['hands-on Java experience is not mandatory', false], ['experience with Java is mandatory', true],
        ['experience in Java is mandatory', true], ['experience with Java is optional', false],
        ['experience in Java is not mandatory', false], ['the team works with Java', false],
        ['hands-on experience with Java is mandatory', true], ['hands-on experience in Java is required', true],
        ['hands-on experience with Java is optional', false], ['hands-on experience with Java is not mandatory', false],
        ['no hands-on experience with Java is required', false],
    ])('clasifica el complemento «%s»', async (complemento, excluida) => {
        const aviso = { ...alternativa, descripcion: `One of Java, Python and C# is required, plus ${complemento}.` };
        consultarDeepSeek.mockResolvedValue(JSON.stringify(aprobacion));
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        if (excluida) {
            expect(resultado).toMatchObject({ match: false, porcentaje: 10, error: false });
            expect(resultado.explicacion.exclusiones[0].evidencia_oferta).toBe(`plus ${complemento.toLowerCase()}`);
            expect(consultarDeepSeek).not.toHaveBeenCalled();
            expect(buscarCache).not.toHaveBeenCalled();
            expect(guardarCache).not.toHaveBeenCalled();
        } else {
            expect(resultado).toMatchObject(aprobacion);
            expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        }
    });

    test('la alternativa con C# no se veta localmente y una aprobación al 25 % se conserva', async () => {
        consultarDeepSeek.mockResolvedValue(JSON.stringify(aprobacion));
        const aviso = { ...alternativa, descripcion: 'One of Java, Python and C# is required.' };
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(consultarDeepSeek.mock.calls[0][0]).toContain(perfil.perfil_profesional);
        expect(consultarDeepSeek.mock.calls[0][1]).toContain(aviso.descripcion);
        expect(resultado).toMatchObject({ ...aprobacion, firma_criterios_evaluacion: expect.any(String) });
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test.each([
        alternativa.descripcion,
        'One of Java, Python and C# is required.',
    ])('un rechazo sólo por Java no se guarda si el portfolio acredita una opción: %s', async descripcion => {
        const item = { ...java, evidencia_oferta: descripcion };
        consultarDeepSeek.mockResolvedValue(JSON.stringify({
            ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        }));
        const resultado = await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, {
            ...perfil, stack_tecnologico: [],
        });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(resultado).toMatchObject({
            match: false, error: true, invalido: true, inconsistente: true, porcentaje: null, firma_criterios_evaluacion: null,
            razon: 'Inconsistencia detectada: la respuesta rechaza por Java pese a una alternativa acreditada.',
        });
        expect(guardarCache).not.toHaveBeenCalled();
    });

    describe.each([
        ['Experiencia en Java', alternativa.descripcion],
        ['Java', javaOCSharpObligatorio],
        ['Java', alternativaInglesa],
        ['Hands-on experience with Java', 'Hands-on experience with Java or C# is mandatory.'],
        ['Experiencia práctica en Java', 'Se requiere experiencia práctica en Java o C#.'],
        ['Java', 'Se requiere experiencia práctica en Java o C#.'],
        ['Experiencia práctica en Java', alternativa.descripcion],
        ['Java', negacionPostpuestaJava, true],
        ['Java', negacionObligatoriedadJava, true],
        ['Java', negacionNominalJava, true],
        ['Java', `${javaOCSharpObligatorio} ${negacionNominalJava}`, true, negacionNominalJava],
        ['Java', `${negacionNominalJava} C# or Java is required.`, true, negacionNominalJava],
        ...avisosConExperienciaAlternativa.map(descripcion => ['Java', descripcion, true, negacionNominalJava]),
    ])('rechazo al 90 %% por «%s» frente a «%s»', (requisito, descripcion, negada = false, cita = descripcion) => {
        const aviso = { ...alternativa, descripcion };
        const item = { ...java, requisito, evidencia_oferta: cita };
        const respuesta = {
            ...rechazo, porcentaje: 90,
            explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        };
        const razon = negada ? rechazoPorNoObligatorios : 'Inconsistencia detectada: la respuesta rechaza por Java pese a una alternativa acreditada.';
        const fallo = { match: false, error: true, invalido: true, inconsistente: true, porcentaje: null, firma_criterios_evaluacion: null, razon };

        test('respuesta fresca: fallo técnico sin guardar ni aprobar', async () => {
            consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
            expect(await evaluarOferta(aviso, undefined, undefined, perfil)).toMatchObject(fallo);
            expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
            expect(guardarCache).not.toHaveBeenCalled();
        });

        test('caché: descarta la entrada y no guarda una nueva respuesta contradictoria', async () => {
            buscarCache.mockImplementation(async (_oferta, firma) => ({ ...respuesta, firma_criterios_evaluacion: firma }));
            consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
            expect(await evaluarOferta(aviso, undefined, undefined, perfil)).toMatchObject(fallo);
            expect(buscarCache).toHaveBeenCalledTimes(1);
            expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
            expect(guardarCache).not.toHaveBeenCalled();
        });

        test('lote: sólo registra el fallo y conserva la evaluación y postulación previas', async () => {
            const datosPrevios = {
                estado_evaluacion: 'aprobada', porcentaje_match: 25, razon_evaluacion: aprobacion.razon,
                fecha_evaluacion: '2026-01-01T00:00:00.000Z', firma_criterios_evaluacion: 'firma-sintetica-previa',
                estado_postulacion: 'postulado', fecha_postulacion: '2026-01-02T00:00:00.000Z', nota_postulacion: 'Nota sintética',
            };
            const anterior = Object.freeze({ ...aviso, id: 186, ...datosPrevios });
            consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
            crearLote.mockResolvedValue({ id: 1 });
            finalizarLote.mockResolvedValue(true);
            registrarErrorEvaluacion.mockResolvedValue({ ...anterior, evaluacion_error_mensaje: razon });
            actualizarEvaluacion.mockResolvedValue({ ...anterior, estado_evaluacion: 'rechazada', porcentaje_match: 90 });
            const resumen = await evaluarOfertasPendientes([anterior], null, { preferenciasFijadas: perfil });
            expect(resumen).toMatchObject({
                total: 1, aprobadas: 0, rechazadas: 0, errores: 1,
                detalle: [{ id: anterior.id, estado: datosPrevios.estado_evaluacion, razon, error: true }],
            });
            expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
            expect(registrarErrorEvaluacion).toHaveBeenCalledTimes(1);
            expect(registrarErrorEvaluacion).toHaveBeenCalledWith(anterior.id, razon, descripcion);
            expect(actualizarEvaluacion).not.toHaveBeenCalled();
            expect(guardarCache).not.toHaveBeenCalled();
            expect(anterior).toMatchObject(datosPrevios);
        });

        test('sin acreditar la otra rama, conserva el rechazo si queda una obligación', async () => {
            const soloNegacion = negada && cita === descripcion;
            consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
            const resultado = await evaluarOferta(aviso, undefined, undefined, {
                ...perfil, stack_tecnologico: [], perfil_profesional: 'Quiero aprender C#.',
            });
            expect(resultado).toMatchObject(soloNegacion ? fallo : { match: false, porcentaje: 90, razon: rechazo.razon, firma_criterios_evaluacion: expect.any(String) });
            expect(guardarCache).toHaveBeenCalledTimes(soloNegacion ? 0 : 1);
        });

        test('no invalida el rechazo si la cita es parcial o si hay otra obligación incumplida', async () => {
            const citaParcial = { ...item, evidencia_oferta: 'Java' };
            consultarDeepSeek.mockResolvedValueOnce(JSON.stringify({
                ...respuesta, explicacion: { ...respuesta.explicacion, no_cumplidos: [citaParcial], exclusiones: [citaParcial] },
            })).mockResolvedValueOnce(JSON.stringify({
                ...respuesta, razon: 'Certificación obligatoria no acreditada.',
                explicacion: { ...respuesta.explicacion, no_cumplidos: [item, certificacion], exclusiones: [item, certificacion] },
            }));
            expect(await evaluarOferta(aviso, undefined, undefined, perfil)).toMatchObject({ match: false, porcentaje: 90 });
            const conObligacion = { ...aviso, descripcion: `${descripcion} ${certificacion.evidencia_oferta}` };
            expect(await evaluarOferta(conObligacion, undefined, undefined, perfil)).toMatchObject({
                match: false, porcentaje: 90, razon: 'Certificación obligatoria no acreditada.',
            });
            expect(guardarCache).toHaveBeenCalledTimes(2);
        });
    });

    test.each([
        ['obligación Java coexistente', 'Java is mandatory for maintenance.', 10],
        ['rama con condición adicional', 'Experience in Java or C# with a current technical certification is required.', 85],
        ['exigencia de experiencia en producción', 'Java or C# production experience is required.', 85],
        ['conjunción de dos capacidades', 'Java experience and C# experience are required.', 85],
        ['condición adicional después de la lista', 'One of Java or C# is required, and a current technical certification is required for the C# branch.', 85],
    ])('una alternativa acreditada no borra la %s', async (_caso, obligacion, porcentaje) => {
        const descripcion = `${experienciaNominalAlternativa} ${negacionNominalJava} ${obligacion}`;
        const item = { ...java, evidencia_oferta: negacionNominalJava };
        consultarDeepSeek.mockResolvedValue(JSON.stringify({
            ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        }));
        const resultado = await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, perfil);
        expect(resultado).toMatchObject({ match: false, porcentaje, firma_criterios_evaluacion: expect.any(String) });
        if (porcentaje === 10) {
            expect(resultado.explicacion.exclusiones[0].evidencia_oferta).toBe('java is mandatory for maintenance');
            expect(consultarDeepSeek).not.toHaveBeenCalled();
            expect(buscarCache).not.toHaveBeenCalled();
            expect(guardarCache).not.toHaveBeenCalled();
        } else {
            expect(resultado.razon).toBe(rechazo.razon);
            expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
            expect(guardarCache).toHaveBeenCalledTimes(1);
        }
    });

    test('una lista completa acreditada no convierte una cita Java negada en obligación', async () => {
        const descripcion = `One of Java, Python and C# is required. ${negacionNominalJava}`;
        const item = { ...java, evidencia_oferta: negacionNominalJava };
        consultarDeepSeek.mockResolvedValue(JSON.stringify({
            ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        }));
        expect(await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, { ...perfil, stack_tecnologico: [] })).toMatchObject({
            match: false, error: true, invalido: true, inconsistente: true, porcentaje: null, firma_criterios_evaluacion: null,
            razon: rechazoPorNoObligatorios,
        });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(guardarCache).not.toHaveBeenCalled();
    });

    test.each([
        ...[alternativa.descripcion, alternativaInglesa, negacionPostpuestaJava, negacionObligatoriedadJava]
            .map(descripcion => [descripcion, descripcion]),
        ...avisosConExperienciaAlternativa.map(descripcion => [descripcion, negacionNominalJava]),
    ])('el rechazo contradictorio de caché se reemplaza sólo tras una nueva consulta: %s', async (descripcion, cita) => {
        const item = { ...java, evidencia_oferta: cita };
        const respuesta = { ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] } };
        buscarCache.mockImplementation(async (_oferta, firma) => ({ ...respuesta, firma_criterios_evaluacion: firma }));
        consultarDeepSeek.mockResolvedValue(JSON.stringify(aprobacion));
        const resultado = await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, perfil);
        expect(buscarCache).toHaveBeenCalledTimes(1);
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(resultado).toMatchObject({ ...aprobacion, firma_criterios_evaluacion: expect.any(String) });
        expect(guardarCache).toHaveBeenCalledTimes(1);
        expect(guardarCache.mock.calls[0][3]).toMatchObject(aprobacion);
    });

    test.each([
        'Experience in Java or C# is optional.',
        'We do not require experience in Java or C#.',
    ])('Java no sustenta el rechazo por un complemento no obligatorio: %s', async descripcion => {
        const item = { ...java, evidencia_oferta: descripcion };
        consultarDeepSeek.mockResolvedValue(JSON.stringify({
            ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        }));
        const resultado = await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, perfil);
        expect(resultado).toMatchObject({
            match: false, error: true, invalido: true, inconsistente: true, porcentaje: null, firma_criterios_evaluacion: null,
            razon: rechazoPorNoObligatorios,
        });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(guardarCache).not.toHaveBeenCalled();
    });

    test.each([
        ...['Experience in Java', 'Experience with Java'].flatMap(capacidad =>
            ['required', 'mandatory'].map(predicado => [`${capacidad} is not ${predicado}.`, 'Java'])),
        ['Java experience is not required.', 'Java experience'],
        ['Hands-on Java experience is not mandatory.', 'Java'],
        ['Hands-on experience with Java is not required.', 'Java'],
        ['Java experience or C# is not required.', 'Java'],
        ['Experience in Java / C# is not required.', 'Java'],
    ])('identifica la capacidad de Java en «%s» con rótulo «%s»', async (descripcion, requisito) => {
        const item = { ...java, requisito, evidencia_oferta: descripcion };
        consultarDeepSeek.mockResolvedValue(JSON.stringify({
            ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        }));
        comprobarReglas({ descripcion }, []);
        expect(await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, perfil)).toMatchObject({
            match: false, error: true, invalido: true, inconsistente: true, porcentaje: null, firma_criterios_evaluacion: null,
            razon: rechazoPorNoObligatorios,
        });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(guardarCache).not.toHaveBeenCalled();
    });

    test('no sustituye la cita nominal por una paráfrasis de la negación', async () => {
        const item = { ...java, evidencia_oferta: 'Experience in Java is not mandatory.' };
        const respuesta = { ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] } };
        consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
        expect(await evaluarOferta({ ...alternativa, descripcion: negacionNominalJava }, undefined, undefined, perfil)).toMatchObject({
            ...respuesta, firma_criterios_evaluacion: expect.any(String),
        });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test.each([
        'Experience in Python or C# is not mandatory.',
        'Python experience is not mandatory.',
    ])('no cambia la validación de otra tecnología: %s', async descripcion => {
        const item = { ...java, requisito: 'Python', evidencia_oferta: descripcion, evidencia_perfil: 'Sin conocimientos de Python.', explicacion: 'El perfil no acredita Python.' };
        const respuesta = {
            ...rechazo, razon: 'No acredita Python.',
            explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        };
        consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
        const resultado = await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, perfil);
        expect(resultado).toMatchObject({ ...respuesta, firma_criterios_evaluacion: expect.any(String) });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['Experience in Python or C# is not required.', false],
        [negacionPostpuestaJava, true],
        [negacionObligatoriedadJava, true],
        [negacionNominalJava, true],
    ])('Java conserva otra obligación ante una negación separada: %s', async (negacion, citaNegacion) => {
        const obligacion = 'Experience in Java or Rust is required.';
        const descripcion = `${obligacion} ${negacion}`;
        const item = { ...java, evidencia_oferta: citaNegacion ? negacion : obligacion };
        consultarDeepSeek.mockResolvedValue(JSON.stringify({
            ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        }));
        const resultado = await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, perfil);
        expect(resultado).toMatchObject({ match: false, porcentaje: 85, razon: rechazo.razon, firma_criterios_evaluacion: expect.any(String) });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['Java', 'Experience in Java or C# with a current technical certification is required.'],
        ['Production experience in Java', alternativaInglesa],
    ])('Java: no borra una condición selectiva en «%s» frente a «%s»', async (requisito, descripcion) => {
        const item = { ...java, requisito, evidencia_oferta: descripcion };
        consultarDeepSeek.mockResolvedValue(JSON.stringify({
            ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] },
        }));
        const resultado = await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, perfil);
        expect(resultado).toMatchObject({ match: false, porcentaje: 85, firma_criterios_evaluacion: expect.any(String) });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test('no reutiliza un veto local anterior que la regla vigente ya no reproduce', async () => {
        const aviso = { ...alternativa, descripcion: 'Required: one of Java, Python, C#.' };
        const item = {
            requisito: 'Tecnología no permitida: Java', tipo: 'obligatorio',
            evidencia_oferta: 'required: one of java, python, c#',
            evidencia_perfil: 'Perfil excluye explícitamente posiciones con Java',
            explicacion: 'Se activó la regla de exclusión estricta: el perfil no acepta tecnologías del ecosistema Java.',
        };
        buscarCache.mockImplementation(async (_oferta, firma) => ({
            match: false, porcentaje: 10, razon: 'La oferta requiere Java como tecnología principal o excluyente.',
            explicacion: { cumplidos: [], no_cumplidos: [item], por_confirmar: [], exclusiones: [item] },
            firma_criterios_evaluacion: firma,
        }));
        consultarDeepSeek.mockResolvedValue(JSON.stringify(aprobacion));
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(resultado).toMatchObject(aprobacion);
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test('no reutiliza el veto geográfico local con firma vigente si la oferta admite LATAM', async () => {
        const aviso = { ...alternativa, descripcion: 'Remote. Candidates must reside in Europe or LATAM.' };
        const item = {
            requisito: 'Residencia territorial remota compatible', tipo: 'obligatorio',
            evidencia_oferta: 'must reside in europe', evidencia_perfil: 'Candidato radicado en Argentina',
            explicacion: 'La oferta es remota pero está restringida a residentes de otro país.',
        };
        buscarCache.mockImplementation(async (_aviso, firma) => ({
            match: false, porcentaje: 10, razon: 'La oferta está restringida a Europa.',
            explicacion: { cumplidos: [], no_cumplidos: [item], por_confirmar: [], exclusiones: [item] },
            firma_criterios_evaluacion: firma,
        }));
        consultarDeepSeek.mockResolvedValue(JSON.stringify(aprobacion));
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        expect(buscarCache).toHaveBeenCalledTimes(1);
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(resultado).toMatchObject(aprobacion);
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test('conserva un rechazo de caché vigente con rótulo distinto del veto local', async () => {
        const aviso = { ...alternativa, descripcion: 'Certificación técnica vigente obligatoria.' };
        const item = {
            ...certificacion, evidencia_perfil: 'Perfil excluye explícitamente posiciones con Java',
            explicacion: 'Se activó la regla de exclusión estricta: el perfil no acepta tecnologías del ecosistema Java.',
        };
        const respuesta = {
            ...rechazo, razon: 'No acredita una certificación técnica vigente.',
            explicacion: { cumplidos: [], no_cumplidos: [item], por_confirmar: [], exclusiones: [item] },
        };
        buscarCache.mockImplementation(async (_aviso, firma) => ({ ...respuesta, firma_criterios_evaluacion: firma }));
        consultarDeepSeek.mockResolvedValue(JSON.stringify(aprobacion));
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        expect(resultado).toMatchObject({ ...respuesta, firma_criterios_evaluacion: expect.any(String) });
        expect(buscarCache).toHaveBeenCalledTimes(1);
        expect(consultarDeepSeek).not.toHaveBeenCalled();
        expect(guardarCache).not.toHaveBeenCalled();
    });

    test.each(['deseable', 'obligatorio'])('no reemplaza el veredicto previo por Java alternativo y Docker %s en la respuesta', async tipo => {
        const anterior = {
            ...alternativa, id: 186, descripcion: `${alternativa.descripcion} ${docker.evidencia_oferta}`,
            estado_evaluacion: 'aprobada', porcentaje_match: 25, razon_evaluacion: aprobacion.razon,
            fecha_evaluacion: '2026-01-01T00:00:00.000Z', firma_criterios_evaluacion: 'firma-sintetica-previa',
            estado_postulacion: 'postulado',
        };
        const opcional = { ...docker, tipo };
        const respuesta = {
            ...rechazo, razon: 'El perfil no acredita Java ni Docker.',
            explicacion: { ...rechazo.explicacion, no_cumplidos: [java, opcional] },
        };
        consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
        crearLote.mockResolvedValue({ id: 1 });
        finalizarLote.mockResolvedValue(true);
        actualizarEvaluacion.mockResolvedValue({ ...anterior, estado_evaluacion: 'rechazada' });
        registrarErrorEvaluacion.mockResolvedValue(anterior);
        const resumen = await evaluarOfertasPendientes([anterior], null, { preferenciasFijadas: perfil });
        expect(resumen).toMatchObject({ total: 1, aprobadas: 0, rechazadas: 0, errores: 1 });
        expect(consultarDeepSeek).toHaveBeenCalledTimes(1);
        expect(registrarErrorEvaluacion).toHaveBeenCalledTimes(1);
        expect(registrarErrorEvaluacion).toHaveBeenCalledWith(anterior.id,
            'Inconsistencia detectada: la respuesta rechaza por Java pese a una alternativa acreditada.', anterior.descripcion);
        expect(actualizarEvaluacion).not.toHaveBeenCalled();
        expect(guardarCache).not.toHaveBeenCalled();
    });

    test('una rama no acreditada no contradice el rechazo de DeepSeek', async () => {
        consultarDeepSeek.mockResolvedValue(JSON.stringify(rechazo));
        const resultado = await evaluarOferta(alternativa, undefined, undefined, {
            ...perfil, stack_tecnologico: [], perfil_profesional: 'Quiero aprender C#.',
        });
        expect(resultado).toMatchObject({ ...rechazo, firma_criterios_evaluacion: expect.any(String) });
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test('mencionar C# en otra frase no acredita una alternativa a Java', async () => {
        const descripcion = 'Trabajamos con Java o colaboramos con un proveedor. La empresa vende cursos de C#.';
        const item = { ...java, evidencia_oferta: descripcion };
        const respuesta = { ...rechazo, explicacion: { ...rechazo.explicacion, no_cumplidos: [item], exclusiones: [item] } };
        consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
        const resultado = await evaluarOferta({ ...alternativa, descripcion }, undefined, undefined, perfil);
        expect(resultado).toMatchObject({ ...respuesta, firma_criterios_evaluacion: expect.any(String) });
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });

    test.each([['sin deseables', []], ['con deseables', [docker]]])('conserva el requisito independiente %s', async (_caso, opcionales) => {
        const aviso = { ...alternativa, descripcion: `${alternativa.descripcion} ${certificacion.evidencia_oferta} ${opcionales.map(item => item.evidencia_oferta).join(' ')}` };
        const respuesta = {
            ...rechazo, razon: 'No acredita una certificación técnica vigente.',
            explicacion: { ...rechazo.explicacion, no_cumplidos: [java, ...opcionales], exclusiones: [java, certificacion] },
        };
        consultarDeepSeek.mockResolvedValue(JSON.stringify(respuesta));
        const resultado = await evaluarOferta(aviso, undefined, undefined, perfil);
        expect(resultado).toMatchObject({ ...respuesta, firma_criterios_evaluacion: expect.any(String) });
        expect(guardarCache).toHaveBeenCalledTimes(1);
    });
});
