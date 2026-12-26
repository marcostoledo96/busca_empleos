// Rúbrica ciega pre-registrada para la Entrega 2 de la issue #177.
// Todos los perfiles, ofertas y respuestas son sintéticos y deterministas.
// No incluyen datos reales ni acreditan la calidad en vivo de DeepSeek.

'use strict';

const PERFIL_BASE_SINTETICO = {
    nombre: 'Candidato Sintético',
    nivel_real_seniority: 'junior',
    anios_experiencia_reales: 1,
    perfil_profesional: [
        'Desarrollador web, QA Tester y soporte de aplicaciones con 1 año de experiencia formal y portfolio verificable.',
        'Proyectos prácticos equivalentes: API REST en Node.js/Express con PostgreSQL, frontend Angular/TypeScript y suite E2E con Playwright y Jest.',
        'Experiencia práctica en soporte IT digital: tickets de software, consultas SQL, reproducción de bugs y documentación.',
    ].join(' '),
    tecnologias_detalle: [
        { nombre: 'JavaScript', nivel: 'intermedio', evidencia: 'Proyectos en portfolio' },
        { nombre: 'TypeScript', nivel: 'intermedio', evidencia: 'Frontend Angular y tests' },
        { nombre: 'Angular', nivel: 'intermedio', evidencia: 'Dashboard de portfolio' },
        { nombre: 'Node.js', nivel: 'intermedio', evidencia: 'API REST con Express' },
        { nombre: 'PostgreSQL', nivel: 'basico', evidencia: 'Esquemas y consultas SQL' },
        { nombre: 'Playwright', nivel: 'intermedio', evidencia: 'Pruebas E2E automatizadas' },
        { nombre: 'Jest', nivel: 'intermedio', evidencia: 'Pruebas unitarias e integración' },
    ],
    conocimientos_ausentes: ['Active Directory', 'PHP', 'Laravel'],
    nivel_ingles_detalle: { lectura: 'B1', escritura: 'A2', oral: 'A2' },
    modalidad_aceptada: 'cualquiera',
    zonas_preferidas: ['CABA', 'GBA Oeste'],
    reglas_exclusion: ['Java'],
    roles_objetivo_detalle: [
        { rol: 'Desarrollo web junior', prioridad: 'alta' },
        { rol: 'QA Tester', prioridad: 'alta' },
        { rol: 'Soporte IT de aplicaciones', prioridad: 'media' },
    ],
};

function crearOfertaBase(overrides = {}) {
    return {
        id: 17700,
        titulo: 'Desarrollador Frontend Junior',
        empresa: 'Empresa Sintética SA',
        ubicacion: 'CABA',
        modalidad: 'remoto',
        plataforma: 'linkedin',
        descripcion: 'Desarrollo web con TypeScript y Angular.',
        descripcion_completitud: 'completa',
        ...overrides,
    };
}

function respuestaJson(objeto) {
    return JSON.stringify(objeto);
}

const RUBRICA_ENTREGA_2_177 = [
    // 1. Experiencia equivalente demostrada (Desarrollo, QA, Soporte IT)
    {
        id: 'exp-eq-dev-3mas',
        categoria: 'experiencia_equivalente_demostrada',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17701,
            titulo: 'Desarrollador Angular / TypeScript',
            descripcion: 'Se requieren 3+ años de experiencia en Angular, TypeScript y Node.js con PostgreSQL.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 82,
            razon: 'Proyectos prácticos y portfolio en Angular, TypeScript y Node.js demuestran capacidad equivalente.',
            explicacion: {
                cumplidos: [
                    { requisito: 'Angular', tipo: 'obligatorio', evidencia_oferta: 'Angular', evidencia_perfil: 'Angular', explicacion: 'Acreditado por portfolio.' },
                    { requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript', evidencia_perfil: 'TypeScript', explicacion: 'Acreditado por proyectos.' },
                ],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 82, llamaIa: true },
    },
    {
        id: 'exp-eq-qa-min3',
        categoria: 'experiencia_equivalente_demostrada',
        rol: 'qa',
        oferta: crearOfertaBase({
            id: 17702,
            titulo: 'QA Automation Tester',
            descripcion: 'Buscamos QA con mínimo 3 años de experiencia en Playwright, Jest y pruebas de API.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 86,
            razon: 'Suite E2E con Playwright y pruebas Jest en portfolio cubren el alcance técnico solicitado.',
            explicacion: {
                cumplidos: [
                    { requisito: 'Playwright', tipo: 'obligatorio', evidencia_oferta: 'Playwright', evidencia_perfil: 'Playwright', explicacion: 'Acreditado por portfolio.' },
                    { requisito: 'Jest', tipo: 'obligatorio', evidencia_oferta: 'Jest', evidencia_perfil: 'Jest', explicacion: 'Acreditado por proyectos.' },
                ],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 86, llamaIa: true },
    },
    {
        id: 'exp-eq-soporte-3mas',
        categoria: 'experiencia_equivalente_demostrada',
        rol: 'soporte',
        oferta: crearOfertaBase({
            id: 17703,
            titulo: 'Soporte Técnico de Aplicaciones',
            descripcion: 'Al menos 3 años de experiencia en soporte de aplicaciones web, SQL, reproducción de bugs y tickets digitales.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 78,
            razon: 'Experiencia práctica acreditada en tickets de software, SQL y documentación cubre las tareas principales.',
            explicacion: {
                cumplidos: [
                    { requisito: 'SQL', tipo: 'obligatorio', evidencia_oferta: 'SQL', evidencia_perfil: 'PostgreSQL', explicacion: 'Consultas SQL acreditadas.' },
                ],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 78, llamaIa: true },
    },

    // 2. Exceso de años discutible vs brecha real
    {
        id: 'anios-discutible-4mas',
        categoria: 'exceso_anios_discutible',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17704,
            titulo: 'Desarrollador Node.js / Express',
            descripcion: 'Valoramos candidatos con 4+ años de experiencia construyendo APIs REST con Node.js, Express y PostgreSQL.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 74,
            razon: 'Aunque pide 4+ años, el stack coincide completamente y la experiencia práctica respalda el potencial.',
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 74, llamaIa: true },
    },
    {
        id: 'anios-fuera-alcance-real',
        categoria: 'fuera_de_alcance_real',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17705,
            titulo: 'Arquitecto de Plataforma Cloud',
            descripcion: 'Se requieren 6+ años diseñando sistemas distribuidos de alta disponibilidad en Kubernetes multi-región y Terraform.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: false,
            porcentaje: 20,
            razon: 'Brecha real de experiencia en arquitectura distribuida, Kubernetes multi-región y Terraform no acreditados en el perfil.',
        }),
        esperado: { tipo: 'decision', estado: 'rechazada', porcentaje: 20, llamaIa: true },
    },

    // 3. Requisitos realmente excluyentes (locales y vía DeepSeek)
    {
        id: 'excl-local-java',
        categoria: 'requisito_excluyente_local',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17706,
            titulo: 'Desarrollador Backend Java',
            descripcion: 'Requisitos obligatorios: Java 17 y Spring Boot.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({ match: true, porcentaje: 90, razon: 'No debería consultarse.' }),
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: false },
    },
    {
        id: 'excl-local-senior',
        categoria: 'requisito_excluyente_local',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17707,
            titulo: 'Senior Frontend Developer',
            descripcion: 'Posición Senior con Angular y TypeScript.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({ match: true, porcentaje: 90, razon: 'No debería consultarse.' }),
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: false },
    },
    {
        id: 'excl-local-ingles',
        categoria: 'requisito_excluyente_local',
        rol: 'qa',
        oferta: crearOfertaBase({
            id: 17708,
            titulo: 'QA Tester Junior',
            descripcion: 'Fluent English is required for daily standups with the international team.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({ match: true, porcentaje: 88, razon: 'No debería consultarse.' }),
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: false },
    },
    {
        id: 'excl-local-ubicacion',
        categoria: 'requisito_excluyente_local',
        rol: 'soporte',
        oferta: crearOfertaBase({
            id: 17709,
            titulo: 'Soporte IT Junior',
            ubicacion: 'Córdoba, Argentina',
            modalidad: 'presencial',
            descripcion: 'Soporte presencial de aplicaciones en oficina Córdoba.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({ match: true, porcentaje: 85, razon: 'No debería consultarse.' }),
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: false },
    },
    {
        id: 'excl-local-remoto-pais',
        categoria: 'requisito_excluyente_local',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17710,
            titulo: 'Junior Web Developer',
            modalidad: 'remoto',
            descripcion: 'Remote — US residents only. TypeScript and Node.js.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({ match: true, porcentaje: 85, razon: 'No debería consultarse.' }),
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: false },
    },
    {
        id: 'excl-ia-php-ausente',
        categoria: 'requisito_excluyente_ia',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17711,
            titulo: 'Desarrollador Web Junior',
            descripcion: 'Excluyente PHP y Laravel para mantenimiento de aplicaciones web.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: false,
            porcentaje: 30,
            razon: 'Requiere PHP y Laravel obligatorios, declarados ausentes en el perfil.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: 'Excluyente PHP', evidencia_perfil: 'PHP', explicacion: 'Ausencia confirmada.' }],
            },
        }),
        esperado: { tipo: 'decision', estado: 'rechazada', porcentaje: 30, llamaIa: true },
    },
    {
        id: 'excl-ia-ad-ausente',
        categoria: 'requisito_excluyente_ia',
        rol: 'soporte',
        oferta: crearOfertaBase({
            id: 17712,
            titulo: 'Soporte IT de Aplicaciones',
            descripcion: 'Active Directory es obligatorio para gestionar usuarios y accesos.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: false,
            porcentaje: 68,
            razon: 'Active Directory obligatorio incompatible con el perfil confirmado.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [{ requisito: 'Active Directory', tipo: 'obligatorio', evidencia_oferta: 'Active Directory es obligatorio', evidencia_perfil: 'Active Directory', explicacion: 'Ausencia confirmada.' }],
            },
        }),
        esperado: { tipo: 'decision', estado: 'rechazada', porcentaje: 68, llamaIa: true },
    },

    // 4. Controles no excluyentes
    {
        id: 'control-java-deseable-mentor',
        categoria: 'control_no_excluyente',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17713,
            titulo: 'Desarrollador TypeScript Junior',
            descripcion: 'Empresa con 5+ años de trayectoria. Aprenderás junto a un desarrollador senior. TypeScript y Angular obligatorios. Java deseable, inglés avanzado es un plus.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 88,
            razon: 'Cumple TypeScript y Angular; Java e inglés son deseables.',
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 88, llamaIa: true },
    },
    {
        id: 'control-alternativa-java-ts',
        categoria: 'control_no_excluyente',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17714,
            titulo: 'Desarrollador Backend SSR/SR',
            descripcion: 'Se requiere experiencia en Java o TypeScript para APIs web.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 70,
            razon: 'TypeScript cubre la alternativa tecnológica requerida.',
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 70, llamaIa: true },
    },

    // 5. Evidencia insuficiente vs extracto breve suficiente
    {
        id: 'insuf-descripcion-vacia',
        categoria: 'evidencia_insuficiente',
        rol: 'general',
        oferta: crearOfertaBase({
            id: 17715,
            titulo: 'Desarrollador Junior',
            descripcion: '   ',
            descripcion_completitud: 'ausente',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: null,
        esperado: { tipo: 'aviso_insuficiente', porcentaje: null, llamaIa: false },
    },
    {
        id: 'insuf-aviso-fragmentario',
        categoria: 'evidencia_insuficiente',
        rol: 'general',
        oferta: crearOfertaBase({
            id: 17716,
            titulo: 'Analista IT',
            descripcion: 'Sumate a nuestro gran equipo innovador.',
            descripcion_completitud: 'parcial',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: false,
            porcentaje: 40,
            razon: 'Texto insuficiente para evaluar requisitos.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '', explicacion: 'Faltan requisitos concretos.' }],
                exclusiones: [],
            },
        }),
        esperado: { tipo: 'aviso_insuficiente', porcentaje: null, llamaIa: true },
    },
    {
        id: 'insuf-extracto-breve-suficiente',
        categoria: 'evidencia_insuficiente',
        rol: 'qa',
        oferta: crearOfertaBase({
            id: 17717,
            titulo: 'QA Junior',
            descripcion: 'Buscamos QA Junior con Playwright y SQL, remoto.',
            descripcion_completitud: 'parcial',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 80,
            razon: 'Extracto breve pero claro: Playwright y SQL coinciden con el perfil.',
            explicacion: {
                cumplidos: [{ requisito: 'Playwright', tipo: 'obligatorio', evidencia_oferta: 'Playwright', evidencia_perfil: 'Playwright', explicacion: 'Acreditado.' }],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 80, llamaIa: true },
    },

    // 6. Puntuaciones extremas (el puntaje solo ordena)
    {
        id: 'extremo-aprobada-25-sin-desglose',
        categoria: 'puntuacion_extrema',
        rol: 'qa',
        oferta: crearOfertaBase({
            id: 17718,
            titulo: 'QA Funcional Junior',
            descripcion: 'Pruebas manuales y automatizadas de aplicaciones web.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 25,
            razon: 'Oportunidad con buen potencial aunque afinidad numérica baja.',
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 25, llamaIa: true },
    },
    {
        id: 'extremo-aprobada-25-con-desglose',
        categoria: 'puntuacion_extrema',
        rol: 'soporte',
        oferta: crearOfertaBase({
            id: 17719,
            titulo: 'Soporte de Producto Digital',
            descripcion: 'Atención técnica digital, seguimiento de incidencias y SQL básico.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 25,
            razon: 'Coincide con el perfil de soporte digital aunque el puntaje sea bajo.',
            explicacion: {
                cumplidos: [{ requisito: 'SQL', tipo: 'obligatorio', evidencia_oferta: 'SQL básico', evidencia_perfil: 'PostgreSQL', explicacion: 'Base SQL acreditada.' }],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 25, llamaIa: true },
    },
    {
        id: 'extremo-rechazada-90-sin-exclusiones',
        categoria: 'puntuacion_extrema',
        rol: 'desarrollo',
        oferta: crearOfertaBase({
            id: 17720,
            titulo: 'Desarrollador Web Junior',
            descripcion: 'Desarrollo web con Angular y TypeScript.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: false,
            porcentaje: 90,
            razon: 'Alta afinidad técnica pero la evidencia global justifica rechazo.',
        }),
        esperado: { tipo: 'decision', estado: 'rechazada', porcentaje: 90, llamaIa: true },
    },
    {
        id: 'extremo-rechazada-90-con-exclusion',
        categoria: 'puntuacion_extrema',
        rol: 'soporte',
        oferta: crearOfertaBase({
            id: 17721,
            titulo: 'Soporte Aplicaciones Web',
            descripcion: 'PHP obligatorio para mantener el sistema interno de tickets.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({
            match: false,
            porcentaje: 90,
            razon: 'Alta coincidencia de soporte pero PHP obligatorio incompatible.',
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [{ requisito: 'PHP', tipo: 'obligatorio', evidencia_oferta: 'PHP obligatorio', evidencia_perfil: 'PHP', explicacion: 'Ausencia confirmada.' }],
            },
        }),
        esperado: { tipo: 'decision', estado: 'rechazada', porcentaje: 90, llamaIa: true },
    },

    // 7. Errores técnicos y payloads inválidos
    {
        id: 'error-timeout',
        categoria: 'error_tecnico',
        rol: 'general',
        oferta: crearOfertaBase({ id: 17722 }),
        perfil: PERFIL_BASE_SINTETICO,
        errorIa: Object.assign(new Error('Timeout sintético'), { codigo: 'TIMEOUT' }),
        esperado: { tipo: 'fallo_tecnico', llamaIa: true },
    },
    {
        id: 'error-http-429',
        categoria: 'error_tecnico',
        rol: 'general',
        oferta: crearOfertaBase({ id: 17723 }),
        perfil: PERFIL_BASE_SINTETICO,
        errorIa: Object.assign(new Error('Rate limit sintético'), { codigo: 'HTTP_429' }),
        esperado: { tipo: 'fallo_tecnico', llamaIa: true },
    },
    {
        id: 'error-salida-truncada',
        categoria: 'error_tecnico',
        rol: 'general',
        oferta: crearOfertaBase({ id: 17724 }),
        perfil: PERFIL_BASE_SINTETICO,
        errorIa: Object.assign(new Error('Truncada sintética'), { codigo: 'SALIDA_TRUNCADA' }),
        esperado: { tipo: 'fallo_tecnico', llamaIa: true },
    },
    {
        id: 'error-json-invalido',
        categoria: 'error_tecnico',
        rol: 'general',
        oferta: crearOfertaBase({ id: 17725 }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: '{roto',
        esperado: { tipo: 'fallo_tecnico', llamaIa: true },
    },
    {
        id: 'error-match-string',
        categoria: 'error_tecnico',
        rol: 'general',
        oferta: crearOfertaBase({ id: 17726 }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({ match: 'true', porcentaje: 80, razon: 'Tipo inválido.' }),
        esperado: { tipo: 'fallo_tecnico', llamaIa: true },
    },
    {
        id: 'error-porcentaje-vacio',
        categoria: 'error_tecnico',
        rol: 'general',
        oferta: crearOfertaBase({ id: 17727 }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({ match: true, porcentaje: '', razon: 'Porcentaje vacío.' }),
        esperado: { tipo: 'fallo_tecnico', llamaIa: true },
    },
    {
        id: 'error-porcentaje-fuera-rango',
        categoria: 'error_tecnico',
        rol: 'general',
        oferta: crearOfertaBase({ id: 17728 }),
        perfil: PERFIL_BASE_SINTETICO,
        respuestaIa: respuestaJson({ match: false, porcentaje: 101, razon: 'Fuera de rango.' }),
        esperado: { tipo: 'fallo_tecnico', llamaIa: true },
    },
    // 10. Pares con y sin evidencia leídos desde los mensajes (Desarrollo, QA, Soporte IT)
    {
        id: 'par-dev-con-evidencia',
        categoria: 'evidencia_discriminacion',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17729,
            titulo: 'Desarrollador Angular / TypeScript',
            descripcion: 'Se requieren 3+ años en Angular y TypeScript.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        esperado: { tipo: 'decision', estado: 'aprobada', llamaIa: true },
    },
    {
        id: 'par-dev-sin-evidencia',
        categoria: 'evidencia_discriminacion',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17730,
            titulo: 'Desarrollador Angular / TypeScript',
            descripcion: 'Se requieren 3+ años en Angular y TypeScript.',
        }),
        perfil: {
            nombre: 'Candidato Sin Evidencia',
            nivel_real_seniority: 'trainee',
            anios_experiencia_reales: 0,
            perfil_profesional: null,
            tecnologias_detalle: [],
            stack_tecnologico: [],
            conocimientos_ausentes: [],
            zonas_preferidas: ['CABA'],
        },
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    {
        id: 'par-qa-con-evidencia',
        categoria: 'evidencia_discriminacion',
        rol: 'qa',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17731,
            titulo: 'QA Automation Tester',
            descripcion: 'Se requieren 3+ años en Playwright y Jest.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        esperado: { tipo: 'decision', estado: 'aprobada', llamaIa: true },
    },
    {
        id: 'par-qa-sin-evidencia',
        categoria: 'evidencia_discriminacion',
        rol: 'qa',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17732,
            titulo: 'QA Automation Tester',
            descripcion: 'Se requieren 3+ años en Playwright y Jest.',
        }),
        perfil: {
            nombre: 'Candidato Sin Evidencia',
            nivel_real_seniority: 'trainee',
            anios_experiencia_reales: 0,
            perfil_profesional: null,
            tecnologias_detalle: [],
            stack_tecnologico: [],
            conocimientos_ausentes: [],
            zonas_preferidas: ['CABA'],
        },
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    {
        id: 'par-soporte-con-evidencia',
        categoria: 'evidencia_discriminacion',
        rol: 'soporte',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17733,
            titulo: 'Soporte Técnico de Aplicaciones',
            descripcion: 'Se requieren 3+ años en soporte de aplicaciones, SQL y tickets digitales.',
        }),
        perfil: PERFIL_BASE_SINTETICO,
        esperado: { tipo: 'decision', estado: 'aprobada', llamaIa: true },
    },
    {
        id: 'par-soporte-sin-evidencia',
        categoria: 'evidencia_discriminacion',
        rol: 'soporte',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17734,
            titulo: 'Soporte Técnico de Aplicaciones',
            descripcion: 'Se requieren 3+ años en soporte de aplicaciones, SQL y tickets digitales.',
        }),
        perfil: {
            nombre: 'Candidato Sin Evidencia',
            nivel_real_seniority: 'trainee',
            anios_experiencia_reales: 0,
            perfil_profesional: null,
            tecnologias_detalle: [],
            stack_tecnologico: [],
            conocimientos_ausentes: [],
            zonas_preferidas: ['CABA'],
        },
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    // 11. Requisitos adicionales en datos_crudos (Google Jobs requirements / requisitos)
    {
        id: 'req-fuente-ausente',
        categoria: 'requisitos_fuente',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17735,
            titulo: 'Desarrollador Angular',
            plataforma: 'google_jobs',
            descripcion: 'Desarrollo de pantallas en Angular y TypeScript.',
            datos_crudos: {},
        }),
        perfil: PERFIL_BASE_SINTETICO,
        esperado: { tipo: 'decision', estado: 'aprobada', llamaIa: true },
    },
    {
        id: 'req-fuente-deseable',
        categoria: 'requisitos_fuente',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17736,
            titulo: 'Desarrollador Angular',
            plataforma: 'google_jobs',
            descripcion: 'Desarrollo de pantallas en Angular y TypeScript.',
            datos_crudos: { requirements: 'Años previos deseables en frontend.' },
        }),
        perfil: PERFIL_BASE_SINTETICO,
        esperado: { tipo: 'decision', estado: 'aprobada', llamaIa: true },
    },
    {
        id: 'req-fuente-excluyente-formal',
        categoria: 'requisitos_fuente',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17737,
            titulo: 'Desarrollador Angular',
            plataforma: 'google_jobs',
            descripcion: 'Desarrollo de pantallas en Angular y TypeScript.',
            datos_crudos: {
                requirements: 'Mínimo 5 años de experiencia laboral formal excluyente. No se admiten proyectos personales como sustituto.',
            },
        }),
        perfil: PERFIL_BASE_SINTETICO,
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    {
        id: 'req-fuente-requisitos-es-excluyente',
        categoria: 'requisitos_fuente',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17738,
            titulo: 'Desarrollador Angular',
            plataforma: 'google_jobs',
            descripcion: 'Desarrollo de pantallas en Angular y TypeScript.',
            datos_crudos: {
                requisitos: 'Mínimo 5 años de experiencia laboral formal excluyente. No se admiten proyectos personales como sustituto.',
            },
        }),
        perfil: PERFIL_BASE_SINTETICO,
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    // 12. Pares con igual stack (sin evidencia residual en tecnologias_detalle) y trayectoria formal (1 año), variando sólo perfil_profesional
    {
        id: 'par-dev-mismo-stack-sin-proyectos',
        categoria: 'evidencia_discriminacion',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17739,
            titulo: 'Desarrollador Angular / TypeScript',
            descripcion: 'Se requieren 3+ años en Angular y TypeScript.',
        }),
        perfil: {
            ...PERFIL_BASE_SINTETICO,
            tecnologias_detalle: PERFIL_BASE_SINTETICO.tecnologias_detalle.map(t => ({ ...t, evidencia: null })),
            perfil_profesional: null,
        },
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    {
        id: 'par-qa-mismo-stack-sin-proyectos',
        categoria: 'evidencia_discriminacion',
        rol: 'qa',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17740,
            titulo: 'QA Automation Tester',
            descripcion: 'Se requieren 3+ años en Playwright y Jest.',
        }),
        perfil: {
            ...PERFIL_BASE_SINTETICO,
            tecnologias_detalle: PERFIL_BASE_SINTETICO.tecnologias_detalle.map(t => ({ ...t, evidencia: null })),
            perfil_profesional: null,
        },
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    {
        id: 'par-soporte-mismo-stack-sin-proyectos',
        categoria: 'evidencia_discriminacion',
        rol: 'soporte',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17741,
            titulo: 'Soporte Técnico de Aplicaciones',
            descripcion: 'Se requieren 3+ años en soporte de aplicaciones, SQL y tickets digitales.',
        }),
        perfil: {
            ...PERFIL_BASE_SINTETICO,
            tecnologias_detalle: PERFIL_BASE_SINTETICO.tecnologias_detalle.map(t => ({ ...t, evidencia: null })),
            perfil_profesional: null,
        },
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    {
        id: 'par-dev-mismo-stack-portfolio-acreditado',
        categoria: 'evidencia_discriminacion',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17743,
            titulo: 'Desarrollador TypeScript',
            descripcion: 'Se requieren 3+ años implementando APIs en TypeScript o experiencia práctica equivalente.',
        }),
        perfil: {
            ...PERFIL_BASE_SINTETICO,
            tecnologias_detalle: [{ nombre: 'TypeScript', nivel: 'intermedio', evidencia: null }],
            perfil_profesional: 'En mi portfolio desarrollé y publiqué una API en TypeScript con pruebas.',
        },
        esperado: { tipo: 'decision', estado: 'aprobada', llamaIa: true },
    },
    {
        id: 'par-dev-mismo-stack-portfolio-negado',
        categoria: 'evidencia_discriminacion',
        rol: 'desarrollo',
        usarDobleMensajes: true,
        oferta: crearOfertaBase({
            id: 17742,
            titulo: 'Desarrollador TypeScript',
            descripcion: 'Se requieren 3+ años implementando APIs en TypeScript o experiencia práctica equivalente.',
        }),
        perfil: {
            ...PERFIL_BASE_SINTETICO,
            tecnologias_detalle: [{ nombre: 'TypeScript', nivel: 'intermedio', evidencia: null }],
            perfil_profesional: 'No tengo portfolio ni proyectos publicados; todavía no implementé una API en TypeScript.',
        },
        esperado: { tipo: 'decision', estado: 'rechazada', llamaIa: true },
    },
    // 13. Respuestas fijas para aislar las dos regresiones del normalizador.
    {
        id: 'codex-negacion-local-y-proyecto-independiente',
        categoria: 'normalizacion_respuesta',
        rol: 'desarrollo',
        oferta: crearOfertaBase({ id: 17744, descripcion: 'Se requiere PHP o TypeScript para desarrollar APIs.' }),
        perfil: {
            ...PERFIL_BASE_SINTETICO,
            tecnologias_detalle: [],
            conocimientos_ausentes: ['PHP'],
            perfil_profesional: 'No conozco PHP, desarrollé una API en TypeScript',
        },
        respuestaIa: respuestaJson({
            match: true,
            porcentaje: 25,
            razon: 'El proyecto en TypeScript satisface la alternativa.',
            explicacion: {
                cumplidos: [{ requisito: 'PHP o TypeScript', tipo: 'obligatorio', evidencia_oferta: 'PHP o TypeScript', evidencia_perfil: 'desarrollé una API en TypeScript' }],
            },
        }),
        esperado: { tipo: 'decision', estado: 'aprobada', porcentaje: 25, llamaIa: true },
    },
    {
        id: 'codex-rotulo-resumido-con-veto-literal',
        categoria: 'normalizacion_respuesta',
        rol: 'desarrollo',
        oferta: crearOfertaBase({ id: 17745, descripcion: 'PHP obligatorio para mantener el backend.' }),
        perfil: { ...PERFIL_BASE_SINTETICO, tecnologias_detalle: [], conocimientos_ausentes: ['PHP'], perfil_profesional: 'No conozco PHP.' },
        respuestaIa: respuestaJson({
            match: false,
            porcentaje: 90,
            razon: 'PHP obligatorio no está acreditado.',
            explicacion: {
                por_confirmar: [{ requisito: 'Información suficiente de la oferta', tipo: 'obligatorio', evidencia_oferta: '', evidencia_perfil: '' }],
                exclusiones: [{ requisito: 'Conocimientos de PHP', tipo: 'obligatorio', evidencia_oferta: 'PHP obligatorio para mantener el backend', evidencia_perfil: 'No conozco PHP.' }],
            },
        }),
        esperado: { tipo: 'decision', estado: 'rechazada', porcentaje: 90, llamaIa: true },
    },
];

function extraerCandidatoDesdeSistema(mensajeSistema) {
    const inicio = String(mensajeSistema || '').indexOf('CANDIDATO CONFIRMADO:');
    if (inicio < 0) return {};
    const llaveInicio = mensajeSistema.indexOf('{', inicio);
    if (llaveInicio < 0) return {};
    let profundidad = 0;
    for (let i = llaveInicio; i < mensajeSistema.length; i++) {
        if (mensajeSistema[i] === '{') profundidad++;
        else if (mensajeSistema[i] === '}') {
            profundidad--;
            if (profundidad === 0) {
                try {
                    return JSON.parse(mensajeSistema.slice(llaveInicio, i + 1));
                } catch {
                    return {};
                }
            }
        }
    }
    return {};
}

function normalizarSimple(texto) {
    return String(texto || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
}

function extraerDatosAviso(mensajeUsuario) {
    const texto = String(mensajeUsuario || '');
    for (const marcador of ['\n\nDecidí match (', '\n\nLa evidencia del aviso']) {
        const idx = texto.lastIndexOf(marcador);
        if (idx >= 0) return texto.slice(0, idx);
    }
    return texto;
}

const PATRON_NEGACION_PERFIL_DOBLE = /\b(?:no\s+(?:se|tengo|conozco|manejo|uso|domino|cuento\s+con|poseo|implemente|desarrolle|trabaje|programe|realice|publique|tuve|tuvo|hice|dispongo)|todavia\s+no|aun\s+no|nunca|jamas|sin\s+(?:experiencia|portfolio|proyectos?|conocimientos?|manejo|dominio|practica)|ningun[oa]?|carezco|falto|falta|desconozco)\b/i;

function extraerPerfilAfirmativoDoble(texto) {
    return String(texto || '')
        .split(/(?:[\r\n;•]+|(?<=[.!?])\s+|\b(?:pero|aunque|sin\s+embargo)\b)/i)
        .map(normalizarSimple)
        .filter(clausula => clausula && !PATRON_NEGACION_PERFIL_DOBLE.test(clausula))
        .join(' ');
}

/**
 * Doble determinista que lee exclusivamente mensajeSistema y los datos del aviso
 * (separados de las instrucciones de cierre), sin consultar etiquetas esperadas.
 */
function simularDeepSeekPorMensajes(mensajeSistema, mensajeUsuario) {
    const candidato = extraerCandidatoDesdeSistema(mensajeSistema);
    const avisoNorm = normalizarSimple(extraerDatosAviso(mensajeUsuario));
    const perfilNorm = extraerPerfilAfirmativoDoble(candidato.perfil_profesional || '');
    const stack = (Array.isArray(candidato.stack_tecnologico) ? candidato.stack_tecnologico : [])
        .map(normalizarSimple)
        .filter(Boolean);
    const ausencias = (Array.isArray(candidato.conocimientos_ausentes) ? candidato.conocimientos_ausentes : [])
        .map(normalizarSimple)
        .filter(Boolean);
    const aniosFormales = Number(candidato.anios_experiencia_reales ?? 0) || 0;
    const tieneEvidenciaPractica = /\b(portfolio|proyectos?|experiencia practica|tickets?|pruebas? e2e|suite e2e)\b/.test(perfilNorm);

    // 1. Exclusión formal explícita que rechaza proyectos personales como sustituto.
    if (/no se admiten proyectos personales como sustituto/.test(avisoNorm)) {
        const matchAnios = avisoNorm.match(/(?:minimo\s*)?(\d+)\s*\+?\s*anos/);
        const requeridos = matchAnios ? Number(matchAnios[1]) : 0;
        if (aniosFormales < requeridos) {
            return respuestaJson({
                match: false,
                porcentaje: 25,
                razon: `El aviso exige ${requeridos} años de experiencia formal excluyente sin admitir proyectos personales y el perfil acredita ${aniosFormales}.`,
                explicacion: {
                    cumplidos: [],
                    no_cumplidos: [],
                    por_confirmar: [],
                    exclusiones: [{
                        requisito: 'Experiencia laboral formal excluyente',
                        tipo: 'obligatorio',
                        evidencia_oferta: 'No se admiten proyectos personales como sustituto.',
                        evidencia_perfil: `${aniosFormales} año(s) de experiencia formal`,
                        explicacion: 'No admite equivalencia por portfolio ni proyectos.',
                    }],
                },
            });
        }
    }

    // 2. Ausencia acreditada obligatoria (sin alternativa compatible ni carácter deseable/negado).
    for (const ausencia of ausencias) {
        if (ausencia && avisoNorm.includes(ausencia) && /obligatori|excluyente|requerid/.test(avisoNorm)
            && !new RegExp(`deseable.*${ausencia}|no se requiere.*${ausencia}`).test(avisoNorm)) {
            return respuestaJson({
                match: false,
                porcentaje: 30,
                razon: `El aviso requiere ${ausencia} y el perfil declara esa ausencia.`,
                explicacion: {
                    cumplidos: [],
                    no_cumplidos: [],
                    por_confirmar: [],
                    exclusiones: [{
                        requisito: ausencia,
                        tipo: 'obligatorio',
                        evidencia_oferta: ausencia,
                        evidencia_perfil: ausencia,
                        explicacion: 'Ausencia declarada en el perfil.',
                    }],
                },
            });
        }
    }

    // 3. Tecnologías solicitadas en el aviso contrastadas contra el stack acreditado.
    const tecnologiasConocidas = ['angular', 'typescript', 'playwright', 'jest', 'sql', 'node.js', 'soporte de aplicaciones'];
    const requeridas = tecnologiasConocidas.filter(tec => avisoNorm.includes(tec));
    const cumplidas = requeridas.filter(tec => stack.includes(tec) || perfilNorm.includes(tec));
    const clausulasAnios = avisoNorm.split(/(?:[\r\n;•]+|(?<=[.!?])\s+)/)
        .filter(c => /\b[3-9]\+?\s*anos\b|\bminimo\s*[3-9]\s*anos\b/.test(c));
    const pideAnios = clausulasAnios.some(c => !/\bdeseables?\b|\bopcional(?:es)?\b|\bplus\b/.test(c));

    if (requeridas.length > 0 && cumplidas.length === 0) {
        return respuestaJson({
            match: false,
            porcentaje: 15,
            razon: `No se acreditan capacidades en ${requeridas.join(', ')}.`,
            explicacion: { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] },
        });
    }

    if (pideAnios && !tieneEvidenciaPractica && aniosFormales < 3) {
        return respuestaJson({
            match: false,
            porcentaje: 20,
            razon: 'Sin proyectos, portfolio ni experiencia práctica acreditada equivalente para el requisito de años.',
            explicacion: { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] },
        });
    }

    return respuestaJson({
        match: true,
        porcentaje: cumplidas.length > 0 ? 80 : 25,
        razon: cumplidas.length > 0
            ? `Evidencia acreditada en ${cumplidas.join(', ')}${tieneEvidenciaPractica ? ' y proyectos/portfolio' : ''}.`
            : 'Compatible por contenido del aviso.',
        explicacion: {
            cumplidos: cumplidas.map(tec => ({
                requisito: tec,
                tipo: 'obligatorio',
                evidencia_oferta: tec,
                evidencia_perfil: tec,
                explicacion: 'Presente en el perfil confirmado.',
            })),
            no_cumplidos: [],
            por_confirmar: [],
            exclusiones: [],
        },
    });
}

function clasificarResultadoEvaluacion(resultado) {
    if (resultado.error || resultado.invalido || resultado.inconsistente) {
        return { tipo: 'fallo_tecnico', estado: null, porcentaje: resultado.porcentaje ?? null };
    }
    if (resultado.aviso_insuficiente === true) {
        return { tipo: 'aviso_insuficiente', estado: null, porcentaje: resultado.porcentaje ?? null };
    }
    if (resultado.pendiente === true) {
        return { tipo: 'pendiente', estado: null, porcentaje: resultado.porcentaje ?? null };
    }
    return {
        tipo: 'decision',
        estado: resultado.match ? 'aprobada' : 'rechazada',
        porcentaje: resultado.porcentaje ?? null,
    };
}

function calcularMetricasRubrica(resultados) {
    const metricas = {
        total: resultados.length,
        aciertos_totales: 0,
        aciertos_estado: 0,
        aciertos_decision_estado: 0,
        total_decisiones: 0,
        aciertos_porcentaje: 0,
        total_porcentajes_esperados: 0,
        aciertos_flujo_ia: 0,
        aciertos_decision: 0,
        falsos_positivos: 0,
        falsos_negativos: 0,
        rechazos_falsos: 0,
        avisos_insuficientes: 0,
        avisos_insuficientes_esperados: 0,
        fallos_tecnicos: 0,
        fallos_tecnicos_esperados: 0,
        pendientes_inesperados: 0,
        llamadas_ia_unexpected: 0,
        por_categoria: {},
    };

    for (const fila of resultados) {
        const { caso, observado, llamadasIa } = fila;
        const { esperado } = caso;
        const cat = (metricas.por_categoria[caso.categoria] ??= {
            total: 0,
            aciertos: 0,
            aciertos_estado: 0,
            fallos: [],
        });
        cat.total++;

        if (observado.tipo === 'aviso_insuficiente') metricas.avisos_insuficientes++;
        if (observado.tipo === 'fallo_tecnico') metricas.fallos_tecnicos++;
        if (observado.tipo === 'pendiente') metricas.pendientes_inesperados++;

        const estadoOk = observado.tipo === esperado.tipo
            && (esperado.tipo !== 'decision' || observado.estado === esperado.estado);
        if (estadoOk) {
            metricas.aciertos_estado++;
            cat.aciertos_estado++;
        }

        const llamadaCoincide = esperado.llamaIa === undefined || (llamadasIa > 0) === esperado.llamaIa;
        if (llamadaCoincide) metricas.aciertos_flujo_ia++;
        else metricas.llamadas_ia_unexpected++;

        let porcentajeOk = true;
        if (esperado.tipo === 'decision') {
            metricas.total_decisiones++;
            if (estadoOk) metricas.aciertos_decision_estado++;
            if (esperado.porcentaje !== undefined) {
                metricas.total_porcentajes_esperados++;
                porcentajeOk = observado.porcentaje === esperado.porcentaje;
                if (porcentajeOk) metricas.aciertos_porcentaje++;
            }
            if (esperado.estado === 'rechazada' && observado.tipo === 'decision' && observado.estado === 'aprobada') {
                metricas.falsos_positivos++;
            }
            if (esperado.estado === 'aprobada' && !(observado.tipo === 'decision' && observado.estado === 'aprobada')) {
                metricas.falsos_negativos++;
                if (observado.tipo === 'decision' && observado.estado === 'rechazada') {
                    metricas.rechazos_falsos++;
                }
            }
        }

        const ok = estadoOk && porcentajeOk && llamadaCoincide;
        if (ok && esperado.tipo === 'decision') {
            metricas.aciertos_decision++;
        } else if (estadoOk && esperado.tipo === 'aviso_insuficiente') {
            metricas.avisos_insuficientes_esperados++;
        } else if (estadoOk && esperado.tipo === 'fallo_tecnico') {
            metricas.fallos_tecnicos_esperados++;
        }

        if (ok) {
            metricas.aciertos_totales++;
            cat.aciertos++;
        } else {
            cat.fallos.push({ id: caso.id, esperado, observado, llamadasIa });
        }
    }

    return metricas;
}

module.exports = {
    PERFIL_BASE_SINTETICO,
    RUBRICA_ENTREGA_2_177,
    simularDeepSeekPorMensajes,
    clasificarResultadoEvaluacion,
    calcularMetricasRubrica,
};
