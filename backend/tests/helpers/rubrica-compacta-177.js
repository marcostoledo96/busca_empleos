'use strict';

// Contrapartes explícitas del proveedor para la rúbrica #177. Las etiquetas viven en el fixture original.
const aprobar = (p, r, o, campo = 'stack_tecnologico', cita = r) => ({ m: true, p, r, o, c: [campo, cita] });
const ausencia = (p, r, o) => ({ m: false, p, r, o, c: ['conocimientos_ausentes', r] });
const minimo = (p, r, o, anios) => ({ m: false, p, r, o, c: ['anios_experiencia_reales', anios] });
const faltaPerfil = { m: null, r: 'perfil' };
const faltaAviso = { m: null, r: 'aviso' };
const formal = minimo(25, 'años de experiencia laboral formal', 'Mínimo 5 años de experiencia laboral formal excluyente.', '1');
const angular = aprobar(80, 'Angular', 'Angular y TypeScript');

const politica = (r, o) => ({ m: false, p: 90, r, o, c: null });
const respuestas = {
    'excl-local-java': politica('Java', 'Java es obligatorio para el puesto.'),
    'excl-local-senior': politica('Senior', 'Se requiere un Desarrollador Senior.'),
    'excl-local-ingles': politica('English', 'Fluent English is required for daily standups with the international team.'),
    'excl-local-ubicacion': politica('Córdoba, Argentina', 'Córdoba, Argentina'),
    'excl-local-remoto-pais': politica('US', 'US residents only.'),
    'exp-eq-dev-3mas': aprobar(82, 'Angular', 'Angular, TypeScript y Node.js con PostgreSQL.'),
    'exp-eq-qa-min3': aprobar(86, 'Playwright', 'Playwright, Jest y pruebas de API.'),
    'exp-eq-soporte-3mas': aprobar(78, 'SQL', 'SQL, reproducción de bugs y tickets digitales.', 'perfil_profesional', 'consultas SQL'),
    'anios-discutible-4mas': aprobar(74, 'Node.js', 'Node.js, Express y PostgreSQL.'),
    'anios-fuera-alcance-real': minimo(20, '6+ años', 'Se requieren 6+ años diseñando sistemas distribuidos de alta disponibilidad en Kubernetes multi-región y Terraform.', '1'),
    'excl-ia-php-ausente': ausencia(30, 'PHP', 'Excluyente PHP'),
    'excl-ia-ad-ausente': ausencia(68, 'Active Directory', 'Active Directory es obligatorio'),
    'control-java-deseable-mentor': aprobar(88, 'TypeScript', 'TypeScript y Angular obligatorios.'),
    'control-alternativa-java-ts': aprobar(70, 'TypeScript', 'Java o TypeScript'),
    'insuf-aviso-fragmentario': faltaAviso,
    'insuf-extracto-breve-suficiente': aprobar(80, 'Playwright', 'Playwright y SQL'),
    'extremo-aprobada-25-con-desglose': aprobar(25, 'SQL', 'SQL básico.', 'perfil_profesional', 'consultas SQL'),
    'extremo-rechazada-90-sin-exclusiones': { m: false, p: 90, r: 'coordina ventas', o: 'El cargo coordina ventas.', c: null },
    'extremo-rechazada-90-con-exclusion': ausencia(90, 'PHP', 'PHP obligatorio'),
    'error-json-invalido': '{roto',
    'error-match-string': { ...angular, m: 'true' },
    'error-porcentaje-vacio': { ...angular, p: '' },
    'error-porcentaje-fuera-rango': { ...angular, p: 101 },
    'par-dev-con-evidencia': angular,
    'par-dev-sin-evidencia': minimo(15, '3+ años', 'Se requieren 3+ años en Angular y TypeScript.', '0'),
    'par-qa-con-evidencia': aprobar(80, 'Playwright', 'Playwright y Jest'),
    'par-qa-sin-evidencia': minimo(15, '3+ años', 'Se requieren 3+ años en Playwright y Jest.', '0'),
    'par-soporte-con-evidencia': aprobar(80, 'SQL', 'SQL y tickets digitales.', 'perfil_profesional', 'consultas SQL'),
    'par-soporte-sin-evidencia': minimo(15, '3+ años', 'Se requieren 3+ años en soporte de aplicaciones, SQL y tickets digitales.', '0'),
    'req-fuente-ausente': angular,
    'req-fuente-deseable': angular,
    'req-fuente-excluyente-formal': formal,
    'req-fuente-requisitos-es-excluyente': formal,
    'par-dev-mismo-stack-sin-proyectos': minimo(20, '3+ años', 'Se requieren 3+ años en Angular y TypeScript.', '1'),
    'par-qa-mismo-stack-sin-proyectos': minimo(20, '3+ años', 'Se requieren 3+ años en Playwright y Jest.', '1'),
    'par-soporte-mismo-stack-sin-proyectos': minimo(20, '3+ años', 'Se requieren 3+ años en soporte de aplicaciones, SQL y tickets digitales.', '1'),
    'par-dev-mismo-stack-portfolio-acreditado': aprobar(80, 'TypeScript', 'TypeScript o experiencia práctica equivalente.',
        'perfil_profesional', 'publiqué una API en TypeScript con pruebas.'),
    'par-dev-mismo-stack-portfolio-negado': { m: false, p: 20, r: 'TypeScript o experiencia práctica equivalente',
        o: 'Se requieren 3+ años implementando APIs en TypeScript o experiencia práctica equivalente.',
        c: ['perfil_profesional', 'No tengo 3+ años implementando APIs en TypeScript. No tengo experiencia práctica equivalente.'] },
    'codex-negacion-local-y-proyecto-independiente': aprobar(25, 'TypeScript', 'PHP o TypeScript', 'perfil_profesional', 'desarrollé una API en TypeScript'),
    'codex-rotulo-resumido-con-veto-literal': ausencia(90, 'PHP', 'PHP obligatorio para mantener el backend'),
};

// En tres casos el original no contiene un motivo literal suficiente. Los originales siguen siendo
// controles de insuficiencia; estas variantes declaran de antemano el respaldo de la misma etiqueta.
const variantes = {
    'excl-local-java': { oferta: { descripcion: 'Java es obligatorio para el puesto.' } },
    'excl-local-senior': { oferta: { descripcion: 'Se requiere un Desarrollador Senior.' } },
    'excl-local-remoto-pais': { perfil: { perfil_profesional: 'Resido en Argentina.' } },
    'extremo-aprobada-25-sin-desglose': { oferta: { descripcion: 'Pruebas manuales y automatizadas de aplicaciones web con Playwright.' },
        respuesta: aprobar(25, 'Playwright', 'Playwright') },
    'extremo-rechazada-90-sin-exclusiones': { oferta: { descripcion: 'Desarrollo web con Angular y TypeScript. El cargo coordina ventas.' } },
    'par-dev-mismo-stack-portfolio-negado': { perfil: {
        perfil_profesional: 'No tengo portfolio ni proyectos publicados. No tengo 3+ años implementando APIs en TypeScript. No tengo experiencia práctica equivalente.',
    } },
};

function varianteCompacta177(caso) {
    const variante = variantes[caso.id];
    let respuesta = variante?.respuesta ?? respuestas[caso.id];
    if (respuesta === undefined) {
        if (caso.esperado.llamaIa && !caso.errorIa) throw new Error(`Falta la respuesta compacta explícita de ${caso.id}`);
        // Si alguna prueba llama al proveedor en estos casos, falla el control de flujo.
        respuesta = faltaAviso;
    }
    return {
        oferta: { ...caso.oferta, ...variante?.oferta }, perfil: { ...caso.perfil, ...variante?.perfil }, respuesta,
    };
}

function contestarVarianteCompacta177(respuesta, sistema, usuario) {
    if (typeof respuesta === 'string') return respuesta;
    if (respuesta.o && !usuario.includes(respuesta.o)) return JSON.stringify(faltaAviso);
    if (respuesta.c) {
        const [campo, cita] = respuesta.c;
        // Este doble sólo habilita una respuesta precargada si los mensajes incluyen sus fuentes.
        const texto = sistema.split('CANDIDATO CONFIRMADO:\n')[1]?.split('\n\nPREFERENCIAS LABORALES:')[0];
        const valor = JSON.parse(texto || '{}')[campo];
        const cubreCita = Array.isArray(valor) ? valor.includes(cita) : String(valor ?? '').includes(cita);
        if (!cubreCita) return JSON.stringify(faltaPerfil);
    }
    return JSON.stringify(respuesta);
}

module.exports = { varianteCompacta177, contestarVarianteCompacta177 };
