'use strict';

// Etiquetas humanas fijadas independientemente de las respuestas del proveedor simulado.
const casos194 = [
    ['java-obligatorio', 'Java es obligatorio para el puesto.', 'rechazada'],
    ['javascript-obligatorio', 'JavaScript obligatorio para el puesto.', 'aprobada'],
    ['java-deseable', 'Java deseable. JavaScript obligatorio.', 'aprobada'],
    ['java-alternativa', 'Java or JavaScript is required.', 'aprobada'],
    ['senior-real', 'Se requiere un Desarrollador Senior.', 'rechazada'],
    ['senior-mentoria', 'JavaScript obligatorio. Un mentor Senior acompaña al equipo.', 'aprobada'],
    ['anios-obligatorios', 'Mínimo 5 años de experiencia laboral formal excluyentes.', 'rechazada'],
    ['anios-ideales', 'JavaScript required. Idealmente tres años de experiencia.', 'aprobada'],
    ['ingles-obligatorio', 'English required for this position.', 'rechazada'],
    ['aviso-en-ingles', 'JavaScript required for this position.', 'aprobada'],
    ['oracle-ausente', 'Oracle es obligatorio para el puesto.', 'rechazada', { conocimientos_ausentes: ['Oracle'] }],
    ['oracle-desconocido', 'Oracle es obligatorio para el puesto.', 'perfil_por_confirmar'],
    ['oracle-presente', 'Oracle es obligatorio para el puesto.', 'aprobada', { stack_tecnologico: ['Oracle'] }],
    ['flutter-presente', 'Flutter obligatorio.', 'aprobada', { stack_tecnologico: ['Flutter'] }],
    ['flutter-desconocido', 'Flutter obligatorio.', 'perfil_por_confirmar'],
    ['flutter-ausente', 'Flutter obligatorio.', 'rechazada', { conocimientos_ausentes: ['Flutter'] }],
    ['parcial', 'Buscamos sumar gente a un equipo.', 'aviso_insuficiente'],
    ['benavidez', 'JavaScript obligatorio.', 'aprobada', {}, { ubicacion: 'Benavídez', modalidad: 'presencial' }],
    ['benavidez-sin-tilde', 'JavaScript obligatorio.', 'aprobada', {}, { ubicacion: 'Benavidez', modalidad: 'presencial' }],
    ['pacheco', 'JavaScript obligatorio.', 'aprobada', {}, { ubicacion: 'General Pacheco', modalidad: 'presencial' }],
    ['torcuato', 'JavaScript obligatorio.', 'aprobada', {}, { ubicacion: 'Don Torcuato', modalidad: 'presencial' }],
    ['el-talar', 'JavaScript obligatorio.', 'aprobada', {}, { ubicacion: 'El Talar', modalidad: 'presencial' }],
    ['asistencia-hibrida', 'Trabajo híbrido en El Talar. JavaScript obligatorio.', 'aprobada', {}, { ubicacion: 'El Talar', modalidad: 'hibrido' }],
    ['sedes-alternativas', 'JavaScript obligatorio.', 'aprobada', {}, { ubicacion: 'Córdoba o El Talar', modalidad: 'presencial' }],
    ['homonimo', 'JavaScript obligatorio.', 'rechazada', {}, { ubicacion: 'Florida, USA', modalidad: 'presencial' }],
    ['lugar-desconocido', 'JavaScript obligatorio. Presencial.', 'aviso_insuficiente', {}, { ubicacion: 'Zona Sintética', modalidad: 'presencial' }],
    ['conflicto-modalidad', 'JavaScript obligatorio. Trabajo remoto con asistencia obligatoria a oficina una vez por semana.', 'aviso_insuficiente', {}, { modalidad: 'remoto' }],
    ['sede-no-residencia', 'JavaScript obligatorio. Sede administrativa en Chile.', 'aprobada', {}, { modalidad: 'remoto' }],
    ['residencia-explicita', 'JavaScript obligatorio. Solo residentes en Chile.', 'rechazada', { perfil_profesional: 'Resido en Argentina.' }, { modalidad: 'remoto' }],
    ['residencia-desconocida', 'JavaScript obligatorio. Solo residentes en Chile.', 'perfil_por_confirmar', {}, { modalidad: 'remoto' }],
];

module.exports = { casos194 };
