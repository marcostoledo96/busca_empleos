# Guía de Deploy — Busco Trabajo

Backend en **Railway** (Node.js + PostgreSQL), frontend en **Vercel** (Angular).

Con el plan de $5 de Railway podés correr el servidor Node.js Y la base de datos PostgreSQL
en el mismo proyecto — sin cold starts, sin terceros extra, todo en un solo lugar.

---

## Transición de marca y dominio — issue #27

Para este cambio uso los proyectos existentes; los pasos de instalación inicial de
esta guía no autorizan crear servicios ni hacer un despliegue manual.

**Estado al 18/10/2026 (21:14 ART):** URL final
https://busco-trabajo.vercel.app; conservo https://busca-empleos.vercel.app.
Ambos dominios están asociados y verificados en el proyecto Vercel existente
`prj_Ypi1UGFGpB6vaXPnzqMez6LhoEPp`, equipo `team_YYklambpsZOydoZ5P7Y2dfIa`.
Ambos `GET /preferencias` devuelven HTTPS 200 HTML y
`Cross-Origin-Opener-Policy: same-origin-allow-popups`. No agrego rewrites
ni cambio cabeceras, IDs de proyecto, backend o claves de almacenamiento.

**Railway — comprobación independiente:** servicio existente `busca_empleos`,
entorno `production`, backend https://buscaempleos-production.up.railway.app.
Marcos confirmó que anexó el nuevo origen al valor completo de `CORS_ORIGEN`
conservando los anteriores. El despliegue automático
`e5d2e6cf-6058-491b-9871-3cfb803f745b` terminó SUCCESS, sin cambios staged.
Después de activarse, `OPTIONS /api/ofertas` devolvió 204 con
`Access-Control-Allow-Origin` exacto para ambos orígenes Vercel; un origen ajeno
(`https://ajeno.invalid`) devolvió 200 sin ese header (rechazo del navegador,
no HTTP 403). Los valores completos siguen ocultos al conector y no se publican.

**Firebase y acceso — confirmación humana, no lectura independiente:** Marcos
confirmó agregar `busco-trabajo.vercel.app` en Authorized domains del proyecto
existente `busca-empleo-a4fbe`, conservar dominios/proveedor Google e IDs, y
completar desde el dominio nuevo login Google, consulta de ofertas existentes,
preferencias/recarga y cierre de sesión. El agente no usó credenciales personales
ni consultó datos productivos. La sesión MCP autenticada por sí sola no prueba
Authorized domains; la consola no permitió lectura independiente.

El ejemplo `backend/.env.example` incluye ahora localhost y ambos dominios;
la lectura y escritura fueron permitidas en esta continuación. Es documentación,
no el mecanismo que configura Railway. Para futuros cambios, anexar siempre al
valor completo existente, sin borrar otros orígenes ni sustituir secretos.

**Publicación de marca:** el título productivo todavía era `Busca Empleos` antes
del merge, como corresponde a la versión anterior. Tras el squash merge y el
siguiente despliegue automático, comprobar `Busco Trabajo` en título, login,
sidebar y pies en escritorio/móvil; repetir HTTPS, ruta interna y CORS. No ejecutar
scraping ni evaluaciones pagas. El [seguimiento de la PR #47](https://github.com/marcostoledo96/busca_empleos/pull/47)
registra el SHA publicado y el resultado final; no convertir una comprobación
pendiente en PASS.

## Índice

1. [Prerequisitos](#1-prerequisitos)
2. [Crear el proyecto en Railway](#2-crear-el-proyecto-en-railway)
3. [Agregar la base de datos PostgreSQL](#3-agregar-la-base-de-datos-postgresql)
4. [Ejecutar las migraciones SQL](#4-ejecutar-las-migraciones-sql)
5. [Configurar Firebase service account](#5-configurar-firebase-service-account)
6. [Configurar el servicio de backend](#6-configurar-el-servicio-de-backend)
7. [Deploy del frontend en Vercel](#7-deploy-del-frontend-en-vercel)
8. [Post-deploy: conectar todo](#8-post-deploy-conectar-todo)
9. [Export seguro del código (procedimiento H001)](#9-export-seguro-del-código-procedimiento-h001)
10. [Rotación de secretos](#10-rotación-de-secretos)
11. [Variables de entorno — referencia completa](#11-variables-de-entorno--referencia-completa)
12. [Troubleshooting](#12-troubleshooting)

---

## 1. Prerequisitos

Antes de empezar, tenés que tener:

- [ ] Cuenta en [Railway](https://railway.app) — plan $5/mes activo
- [ ] Cuenta en [Vercel](https://vercel.com) — hosting frontend gratuito
- [ ] El repositorio del proyecto pusheado a GitHub
- [ ] Token de Apify (`APIFY_TOKEN`) — [apify.com](https://apify.com)
- [ ] API key de DeepSeek (`DEEPSEEK_API_KEY`) — [platform.deepseek.com](https://platform.deepseek.com)
- [ ] Proyecto Firebase con autenticación configurada

---

## 2. Crear el proyecto en Railway

1. Ir a [railway.app](https://railway.app) → **New Project**
2. Seleccionar **Deploy from GitHub repo**
3. Buscar y seleccionar el repositorio `Busca_empleos`
4. Railway crea el servicio del backend automáticamente

Todavía **no hacer deploy** — primero hay que agregar la base de datos y configurar las variables.

---

## 3. Agregar la base de datos PostgreSQL

Railway te permite agregar un servicio PostgreSQL dentro del mismo proyecto, sin cuentas externas.

### 3.1 Agregar el servicio

1. En el proyecto de Railway → hacer clic en **New** (dentro del mismo proyecto)
2. Seleccionar **Database** → **Add PostgreSQL**
3. Railway crea el servicio de base de datos en segundos

### 3.2 Conectar la BD al backend

Railway inyecta `DATABASE_URL` automáticamente cuando los dos servicios (backend y PostgreSQL)
están en el mismo proyecto. Para asegurarse:

1. Hacer clic en el servicio del **backend** → pestaña **Variables**
2. Buscar si ya aparece `DATABASE_URL` en la lista de variables disponibles
3. Si no aparece, hacer clic en **Add Reference** y seleccionar la variable
   `DATABASE_URL` del servicio PostgreSQL

> **¿Por qué funciona sin configuración manual?**
> Railway detecta los servicios del mismo proyecto y comparte las variables entre ellos.
> El backend ya lee `DATABASE_URL` automáticamente (ver `backend/src/config/base-datos.js`).

### 3.2.1 Revisar `PGDATA` antes del primer deploy

Si en los logs del servicio PostgreSQL aparece este error:

```text
PGDATA variable does not start with the expected volume mount path, expected to start with /var/lib/postgresql/data
```

el problema no está en Node.js: el contenedor de PostgreSQL no puede arrancar porque
`PGDATA` quedó apuntando fuera del volumen que Railway monta para persistencia.

Para corregirlo:

1. Entrar al servicio **PostgreSQL** → pestaña **Variables**.
2. Buscar `PGDATA`.
3. Si tiene un valor personalizado, hacer una de estas dos cosas:
    - borrar la variable para que Railway use el valor por defecto, o
    - setearla a una ruta válida que empiece con `/var/lib/postgresql/data`, por ejemplo:
       ```text
       /var/lib/postgresql/data/pgdata
       ```
4. Guardar y redesplegar el servicio PostgreSQL.

Hasta que PostgreSQL no arranque bien, el backend siempre va a fallar al conectar.

### 3.3 Obtener la DATABASE_URL (para las migraciones)

1. En el proyecto de Railway → hacer clic en el servicio **PostgreSQL**
2. Ir a la pestaña **Variables**
3. Copiar el valor de `DATABASE_URL` — lo vas a necesitar en el paso 4

---

## 4. Ejecutar las migraciones SQL

> **Incidente #56 — producción existente:** sigo el
> [diagnóstico y procedimiento de reconciliación](incidentes/issue-56-esquema-produccion.md),
> no la instalación inicial de abajo. No aplico migraciones sin aprobación adicional,
> respaldo completo y restauración ensayada. El runner `scripts/migrar.js` ahora
> reutiliza la configuración de conexión de la app: prioriza `DATABASE_URL` válida,
> conserva fallback PG* y la misma política SSL. Incluso sin `--apply` puede crear
> el ledger; no lo uso para inspección productiva read-only. No agregué automigración.

### Preflight read-only de esquema — issue #61

Desde `backend`, `npm run db:verificar-esquema` (ayuda: `npm run db:verificar-esquema -- --help`)
comprueba el esquema **sin aplicar migraciones ni crear el ledger**. Reutilizo la política
PostgreSQL de la aplicación, pero no importo su pool con logging ni el runner de migraciones.
El comando no carga `.env` ni `.env.test`: requiere `DATABASE_URL` válida y completa o las
variables `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` ya presentes en un entorno
autorizado. No pego credenciales en comandos, archivos de evidencia o logs.
No hay fallback si una URL proporcionada es inválida. Para no reemplazar los límites ni
leer archivos de credenciales implícitos, rechazo `PGSERVICE`, `PGSERVICEFILE`, `PGPASSFILE`,
parámetros de URL distintos de `sslmode` y `PGOPTIONS` distintos de `-c search_path=<identificador>`.

- Comparo los **basenames exactos** de todos los `.sql` de `backend/sql` y `backend/migrations`:
  no uso un contador fijo ni equiparo los dos archivos 024. Basenames duplicados entre
  directorios son ambiguos y bloquean el chequeo.
- Verifico `schema_migrations` (`id`, `aplicado_en`, `exitoso`) y exijo éxito booleano `true`
  para cada archivo requerido; ausente, `false` o `NULL` no es compatible.
- Compruebo contratos de ofertas/sincronización/seguimiento/evaluación, preferencias/perfil,
  CV, historial, cron, lotes y caché. Consulto catálogo y permisos con `SELECT <columnas> LIMIT 0`:
  no recupero ofertas, preferencias ni CV. No es una auditoría exhaustiva de tipos, índices,
  restricciones, calidad de datos o permisos de escritura.
- Uso una sola conexión, `BEGIN READ ONLY`, `statement_timeout=2s`, `lock_timeout=1s`,
  inactividad transaccional máxima de 3s, conexión máxima de 3s y límite global de 10s.
  Revierte/cierra al terminar, incluso ante error. No repara objetos ni cambia permisos.
- Exit `0`: `PREFLIGHT: OK` y `Migraciones y contratos críticos verificados.`
  Exit `1`: encabezado `PREFLIGHT: ERROR`, diagnóstico y cierre
  `No recomiendo continuar con el despliegue.`
  Identifico ausencias como `Falta: ofertas.fecha_ultima_extraccion` o `Falta: ejecuciones_busqueda`;
  distingo `Migraciones pendientes: <basename>` de `Migraciones fallidas o sin éxito confirmado: <basename>`.
  Muestro como máximo 20 incompatibilidades y aviso si hay más. Uso exclusivamente nombres de contratos
  del código y basenames requeridos del repo, nunca IDs desconocidos del ledger. Rechazo basenames
  con controles o longitud mayor a 255 caracteres antes de formar diagnósticos.
  Ante incertidumbre de configuración, conexión o permisos, conservo el diagnóstico genérico fijo:
  `No pude verificar configuración, conexión o permisos de forma segura.`
  No imprimo errores PostgreSQL, usuarios, URLs ni valores SQL privados.

Prueba aislada: `npm run test:issue61` ejecuta los once escenarios SQL con las guardas #57
antes de crear fixtures (PostgreSQL 15 local, puerto 55457, base terminada en `_test`,
credenciales ficticias exactas; ver [runtime T1](evidencias/issue-61/runtime/provisionamiento.md)).
Separo esta suite del comando Jest general igual que #57/#59: debe ejecutarse por su runner
guardado, nunca se omite con `SKIP`. Comparo catálogo, ledger, datos sintéticos y secuencias
antes/después de cada preflight; el caso futuro usa un directorio exclusivo de pruebas.

**Esta issue no autoriza modificaciones productivas.** Este trabajo no consultó Railway
ni PostgreSQL productivo: su estado queda **NO VERIFICADO**. Tener MCP conectado no acredita
credenciales SQL, permisos o respaldo. Un PASS sintético sólo acredita ese esquema sintético;
no habilita deploy ni demuestra que producción esté actualizada. Ante fallo, no repito
migraciones a ciegas, no edito el ledger, no borro datos: registro diagnóstico sanitizado y
solicito una intervención separada y aprobada. No ejecuto backups/restores, reinicios,
redeploys, cambios de variables/servicios, cron, scraping, DeepSeek ni correos como parte
del preflight. El smoke autenticado y su integración CI se describen al final de esta guía.

La base de datos arranca vacía. Hay que crear las tablas ejecutando los scripts SQL
en este **orden obligatorio**:

| Orden | Archivo | Qué crea |
|-------|---------|----------|
| 1° | `backend/sql/crear-tablas.sql` | Tabla `ofertas` con todos sus índices |
| 2° | `backend/sql/migracion-002-postulacion-y-porcentaje.sql` | Columnas de postulación y porcentaje match |
| 3° | `backend/sql/migracion-003-preferencias.sql` | Tabla `preferencias` con datos iniciales |
| 4° | `backend/sql/migracion-004-idioma.sql` | Campo `idioma_candidato` |
| 5° | `backend/sql/migracion-005-fecha-evaluacion.sql` | Campo `fecha_evaluacion` + índice |
| 6° | `backend/sql/migracion-006-actualizar-perfil.sql` | Actualización del perfil guardado |
| 7° | `backend/sql/migracion-007-modelo-deepseek-v4-flash.sql` | Actualización del modelo IA por defecto |

### Cómo ejecutar desde el editor web de Railway

1. Hacer clic en el servicio **PostgreSQL** → pestaña **Query**
2. Abrir el archivo `backend/sql/crear-tablas.sql` en VS Code
3. Copiar todo el contenido → pegarlo en el editor de Railway → clic en **Run Query**
4. Repetir con `migracion-002-postulacion-y-porcentaje.sql`
5. Repetir con `migracion-003-preferencias.sql`
6. Repetir con `migracion-004-idioma.sql`, `migracion-005-fecha-evaluacion.sql`, `migracion-006-actualizar-perfil.sql` y `migracion-007-modelo-deepseek-v4-flash.sql`

Para verificar que las tablas existen, ejecutar en el mismo editor:

```sql
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';
```

Deberías ver `ofertas` y `preferencias` en la lista.

---

## 5. Configurar Firebase service account

El backend necesita verificar los tokens JWT de Firebase. Para eso usa un JSON
con credenciales que generás en la consola de Firebase.

### 5.1 Obtener el JSON

1. Ir a [Firebase Console](https://console.firebase.google.com)
2. Seleccionar tu proyecto (`busca-empleo-a4fbe`)
3. Ir a **Configuración del proyecto** (ícono de engranaje) → pestaña **Cuentas de servicio**
4. Hacer clic en **Generar nueva clave privada** → confirmar → se descarga un `.json`

### 5.2 Preparar el valor para la variable de entorno

El contenido del JSON descargado va COMPLETO en la variable `FIREBASE_SERVICE_ACCOUNT_JSON`.

1. Abrir el archivo `.json` descargado con cualquier editor de texto
2. Copiar TODO el contenido (empieza con `{` y termina con `}`)
3. Guardarlo aparte — lo vas a pegar en Railway en el paso 6.1

> **Importante:** el JSON tiene saltos de línea en la private key (`\n`).
> Pegarlo tal cual sin modificarlo. Railway lo maneja correctamente.

---

## 6. Configurar el servicio de backend

### GetOnBrd: activación controlada y rollback

Mantengo GetOnBrd bloqueado por defecto. Para permitir la fuente, configuro
`GETONBRD_ENABLED=true` (valor exacto) y conservo la evidencia empaquetada en
`backend/src/config/evidencias/getonbrd`: `evidencia.json` registra las URL oficiales,
fecha consultada, host y alcance `GET /api/v0/search/jobs`, junto con el SHA-256 de
cada extracto conservado. El backend verifica esos bytes; no alcanza con declarar un
hash ni con activar el flag si falta evidencia válida. No invento permisos privados
ni vencimientos que la documentación pública no define.

Compruebo el estado efectivo en `GET /api/scraping/previsualizacion`: GetOnBrd debe
informar `habilitada: true` y `ejecutable: true`. Si no se cumple, consulto sus
`advertencias`; el frontend no sustituye esa decisión por una marca estática.
El único destino productivo admitido es `https://www.getonbrd.com/api/v0` para la
búsqueda autorizada; no utilizo HTML, navegadores ni Apify para esta fuente.

| Control | Comportamiento |
|---------|----------------|
| Límites iniciales | 40 ofertas, 2 peticiones globales por ejecución, 20 ítems por página y 5 segundos por solicitud |
| Techos defensivos conservados | 1200 ítems, 10 páginas, 120 ítems por página; no equivalen a una cuota autorizada por el proveedor |
| Individual | `POST /api/scraping/getonbrd`, preferencias e ingreso/persistencia comunes |
| Ciclo manual y cron existente | GetOnBrd entra en el plan solo si está habilitada al preparar el ciclo; si pierde la habilitación, la guarda bloquea la consulta a la API |
| Parcial | Conservo ofertas válidas, errores, métricas, `run_id` y checkpoint disponibles; HTTP200 no implica éxito completo |
| Error / timeout | Sin ofertas válidas: HTTP502 / HTTP504; no lo convierto en búsqueda vacía |
| HTTP429 | Informo `limite_solicitudes` y código 429, sin reintento automático |
| Deshabilitada | Estado común `deshabilitada`; alias legacy `datos.estado: bloqueado`, sin falso éxito con cero resultados |
| Rollback | `GETONBRD_ENABLED=false` bloquea nuevas consultas; conserva ofertas, historial y datos manuales existentes |

**El flag no activa cron.** Conservo la configuración persistida y la activación
explícita de la automatización existente; no creo programaciones nuevas. Habilitar la
fuente tampoco dispara una evaluación IA. Estos pasos documentan la operación: no
implican que haya modificado variables o desplegado servicios de producción.

### 6.1 Configurar variables de entorno

En el servicio del backend → pestaña **Variables** → agregar con **New Variable**:

| Variable | Valor |
|----------|-------|
| `NODE_ENV` | `production` |
| `PGSSLMODE` | `require` |
| `POSTGRES_MAX_INTENTOS_CONEXION` | `10` |
| `POSTGRES_ESPERA_REINTENTO_MS` | `3000` |
| `EMAIL_AUTORIZADO` | Tu email de Firebase |
| `CORS_ORIGEN` | `https://REEMPLAZAR-CON-URL-VERCEL.vercel.app` (actualizar en paso 8) |
| `APIFY_TOKEN` | `apify_api_...` |
| `DEEPSEEK_API_KEY` | `sk-...` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | El JSON completo del paso 5.2 |

> **`DATABASE_URL` no la agregues manualmente** — Railway la inyecta automáticamente
> desde el servicio PostgreSQL del mismo proyecto (ver paso 3.2).

> **No setear `PUERTO` ni `PORT` manualmente.** Railway inyecta `PORT` automáticamente
> y el backend lo lee como primera opción (ver `index.js`). Si agregás `PUERTO=3000`
> pero Railway asigna otro valor a `PORT`, el proxy de Railway no puede alcanzar la app
> y devuelve 502.

> **Ojo:** `DATABASE_URL` no es solo el host. Tiene que ser una URL completa del estilo
> `postgresql://usuario:password@host:5432/base_de_datos`. Si ponés algo como
> `postgres-production-261f.up.railway.app`, el backend la considera inválida y hace fallback
> a las variables `PG*`.

> **`PGSSLMODE=require` es una red de seguridad**: si Railway no expone bien `NODE_ENV`
> o si en algún redeploy cambia el entorno, el backend igual va a forzar SSL para PostgreSQL.

> **Usá referencia de Railway para `DATABASE_URL` siempre que puedas.**
> Copiar `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` y `PGDATABASE` a mano funciona,
> pero te deja más expuesto a drift entre servicios. Si el backend tiene `DATABASE_URL`,
> esa estrategia pasa a ser la fuente de verdad.

### 6.2 Configurar el root directory y los comandos

En el servicio del backend → pestaña **Settings**:

| Campo | Valor |
|-------|-------|
| **Root Directory** | `backend` |
| **Build Command** | `npm install` |
| **Start Command** | `node src/index.js` |

### 6.3 Generar el dominio público

Railway no expone el servicio automáticamente. Hay que generar la URL pública:

1. En el servicio del backend → pestaña **Settings**
2. Bajar hasta la sección **Networking** → **Public Networking**
3. Hacer clic en **Generate Domain**
4. Para el servicio `busca_empleos`, entorno `production`, verifiqué mediante MCP de Railway el dominio efectivo:
   ```
   https://buscaempleos-production.up.railway.app
   ```
5. Copiar y guardar esta URL — la vas a necesitar en los pasos 7 y 8.

### 6.4 Hacer el deploy

1. En el servicio del backend → pestaña **Deployments**
2. Hacer clic en **Deploy Now**
3. Seguir los logs en tiempo real — el proceso tarda 1-2 minutos

### 6.5 Verificar el health check

Una vez que los logs muestren `Servidor escuchando en el puerto 3000`, abrir en el navegador:

```
https://buscaempleos-production.up.railway.app/api/salud
```

Debería responder:

```json
{
  "estado": "ok",
  "entorno": "production"
}
```

---

## 7. Deploy del frontend en Vercel

Los archivos de entorno (`environment.ts`, `environment.prod.ts`) **no están trackeados en git**
para evitar exponer la Firebase API Key. En su lugar, Vercel lee las variables de entorno
y el script `frontend/scripts/generar-env.js` genera el archivo `environment.prod.ts`
automáticamente antes de que Angular compile.

### 7.1 Configurar variables de entorno en Vercel

Antes de conectar el repositorio, definir las variables de entorno que va a leer el script:

| Variable de Vercel | Valor |
|-------------------|-------|
| `API_URL` | `https://buscaempleos-production.up.railway.app/api` |
| `FIREBASE_API_KEY` | La API key del proyecto Firebase |
| `FIREBASE_AUTH_DOMAIN` | `busca-empleo-a4fbe.firebaseapp.com` |
| `FIREBASE_PROJECT_ID` | `busca-empleo-a4fbe` |
| `FIREBASE_STORAGE_BUCKET` | `busca-empleo-a4fbe.firebasestorage.app` |
| `FIREBASE_MESSAGING_SENDER_ID` | `962113157150` |
| `FIREBASE_APP_ID` | `1:962113157150:web:028053b8e4c576dcad560f` |

> Los valores de Firebase los encontrás en Firebase Console →
> Configuración del proyecto → General → "Your apps" → Web app → `firebaseConfig`.

### 7.2 Conectar el repositorio en Vercel

1. Ir a [vercel.com](https://vercel.com) → **New Project**
2. Importar el repositorio `Busca_empleos` desde GitHub
3. Configurar:

| Campo | Valor |
|-------|-------|
| **Framework Preset** | Angular |
| **Root Directory** | `frontend` |
| **Build Command** | `npm run build` |
| **Output Directory** | `dist/frontend/browser` |
| **Install Command** | `npm install` |

4. Agregar las variables de entorno del paso 7.1 en la sección **Environment Variables**
5. Hacer clic en **Deploy**

> **¿Por qué `dist/frontend/browser`?**
> Angular 17+ genera los archivos estáticos en esa subcarpeta, no en `dist/frontend`.

> **¿Por qué funciona sin `environment.prod.ts` en git?**
> Antes de que Angular compile, `npm run build` ejecuta el script `prebuild`,
> que genera `environment.prod.ts` desde las variables de Vercel del paso 7.1.

---

## 8. Post-deploy: conectar todo

### 8.1 Actualizar CORS en Railway

Ahora que tenés la URL real de Vercel, actualizá `CORS_ORIGEN` en Railway:

1. Railway → tu proyecto → servicio del backend → pestaña **Variables**
2. Editar `CORS_ORIGEN`:
   ```
   CORS_ORIGEN=https://busca-empleos.vercel.app
   ```
3. Guardar — Railway reinicia el servicio automáticamente.

### 8.2 Autorizar el dominio de Vercel en Firebase

Firebase Authentication rechaza logins desde dominios no autorizados.

1. Ir a [Firebase Console](https://console.firebase.google.com) → tu proyecto
2. **Authentication** → pestaña **Settings** → sección **Authorized domains**
3. Hacer clic en **Add domain**
4. Agregar el dominio de Vercel sin `https://`: `busca-empleos.vercel.app`

### 8.3 Checklist de verificación final

- [ ] `GET https://buscaempleos-production.up.railway.app/api/salud` responde `{ "exito": true, "mensaje": "El servidor está funcionando correctamente." }`
- [ ] Login en el frontend funciona (Firebase auth)
- [ ] El dashboard carga y muestra las ofertas (token JWT se envía correctamente)
- [ ] Ejecutar un scraping manual (consume Apify, verificar que no hay error 500)
- [ ] Ejecutar una evaluación manual (consume DeepSeek, verificar que no hay error 500)
- [ ] La tabla de ofertas muestra los resultados

---

## 9. Export seguro del código (procedimiento H001)

> **IMPORTANTE:** Nunca descargues todo el repositorio con la carpeta `.git`
> desde un entorno compartido o público. El directorio `.git` contiene el
> historial completo de commits, incluyendo secretos que podrían haber sido
> eliminados del código actual pero que aún existen en commits anteriores.

### Exportar solo el código fuente con `git archive`

El comando `git archive` genera un paquete limpio que **excluye** `.git`,
`.env`, y todo lo que esté en `.gitignore`:

```bash
# Exportar la rama actual como un archivo .tar.gz
git archive --format=tar.gz --output=busca-empleos-export.tar.gz HEAD

# O exportar como .zip
git archive --format=zip --output=busca-empleos-export.zip HEAD
```

**Ventajas:**
- No incluye el directorio `.git`.
- Respeta automáticamente el `.gitignore`.
- El archivo resultante solo tiene los archivos fuente que deberían estar en producción.
- Ideal para compartir código o preparar despliegues manuales (por ejemplo, para Railway a través de la CLI).

### Alternativa: `git checkout` a un directorio temporal

Si necesitás todos los archivos como planos (sin comprimir):

```bash
git checkout-index -a -f --prefix=./export-limpio/
```

Esto copia todos los archivos trackeados a `export-limpio/` sin `.git`.

---

## 10. Rotación de secretos

Si alguna credencial o API key se ve comprometida, seguí este procedimiento:

### 1. Identificar las variables que se rotan

| Servicio | Variable | Dónde rotar |
|----------|----------|-------------|
| Apify | `APIFY_TOKEN` | Apify Console → Settings → API tokens → Regenerate |
| DeepSeek | `DEEPSEEK_API_KEY` | DeepSeek Platform → API Keys → Revoke y regenerate |
| Firebase | Service account JSON | Firebase Console → Project Settings → Service Accounts → Generate new key → Eliminar la anterior |
| PostgreSQL | `DATABASE_URL` o contraseña | Railway → PostgreSQL service → Settings → Rotate password |

### 2. Actualizar en Railway / Vercel

1. Ir al servicio correspondiente (Railway para backend, Vercel para frontend).
2. Ir a la pestaña **Variables**.
3. Reemplazar el valor viejo con la nueva credencial.
4. Railway reinicia automáticamente el servicio.
5. En Vercel: hacer **Redeploy** manualmente.

### 3. Verificar que el nuevo secreto funciona

- Railway: verificar los logs del backend (`Deployments` → último deployment).
- Vercel: verificar que el build sale bien y que el frontend llega al backend.

### 4. Revocar la credencial vieja

**Nunca revoques antes de confirmar que la nueva funciona.** Si revocás primero y la nueva tiene un typo, el sistema se queda sin acceso.

> **Regla de oro:** rotar de a una, probar, revocar. Nunca todas a la vez.

---

## 11. Variables de entorno — referencia completa

### Backend (Railway — pestaña Variables del servicio backend)

| Variable | Ejemplo | Descripción |
|----------|---------|-------------|
| `DATABASE_URL` | *(inyectada automáticamente por Railway)* | URL de la BD PostgreSQL del mismo proyecto |
| `NODE_ENV` | `production` | Marca el backend como entorno productivo |
| `PGSSLMODE` | `require` | Fuerza SSL aunque `NODE_ENV` no llegue correctamente |
| `POSTGRES_MAX_INTENTOS_CONEXION` | `10` | Reintentos de conexión al arrancar el backend |
| `POSTGRES_ESPERA_REINTENTO_MS` | `3000` | Espera entre reintentos al arrancar |
| `PUERTO` | `3000` | Puerto del servidor Express |
| `EMAIL_AUTORIZADO` | `marcos@gmail.com` | Solo este email puede usar la app |
| `CORS_ORIGEN` | `https://app.vercel.app` | URL del frontend en Vercel |
| `APIFY_TOKEN` | `apify_api_...` | Token de la cuenta en apify.com |
| `DEEPSEEK_API_KEY` | `sk-...` | API key de platform.deepseek.com |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | `{"type":"service_account"...}` | JSON completo del service account |

### Frontend (Vercel — sección Environment Variables)

Estas variables las lee `frontend/scripts/generar-env.js` durante el build.
**No van en el código fuente ni en git.**

| Variable | Descripción |
|----------|-------------|
| `API_URL` | URL completa del backend en Railway (con `/api` al final) |
| `FIREBASE_API_KEY` | API key del proyecto Firebase |
| `FIREBASE_AUTH_DOMAIN` | Dominio de autenticación Firebase |
| `FIREBASE_PROJECT_ID` | ID del proyecto Firebase |
| `FIREBASE_STORAGE_BUCKET` | Bucket de almacenamiento Firebase |
| `FIREBASE_MESSAGING_SENDER_ID` | ID de mensajería Firebase |
| `FIREBASE_APP_ID` | ID de la app web en Firebase |

---

## 12. Troubleshooting

### El backend no arranca en Railway

Los logs se ven en: Railway → tu proyecto → servicio backend → pestaña **Deployments** → clic en el deployment activo.

- `"No pude iniciar el backend porque falló la conexión a PostgreSQL"` → revisar en este orden:
   1. que el servicio PostgreSQL esté realmente levantado;
   2. que `DATABASE_URL` esté referenciada en el backend;
   3. que el backend tenga `PGSSLMODE=require` o, como mínimo, `NODE_ENV=production`.
- `getaddrinfo ENOTFOUND base` → `DATABASE_URL` suele estar mal formada. En Railway no pegues un host a mano: agregá una **Reference** a `DATABASE_URL` del servicio PostgreSQL, o eliminá la variable inválida para que el backend use `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD` y `PGDATABASE`.
- Si PostgreSQL tarda unos segundos en recuperarse después del deploy, el backend ahora reintenta la conexión varias veces antes de abortar. Si aun así cae, el problema ya no es timing sino configuración real de acceso.
- `"PGDATA variable does not start with the expected volume mount path"` en el servicio PostgreSQL → el problema está en la configuración de Railway del servicio de base, no en el código del backend. Corregir `PGDATA` como en el paso 3.2.1 y redesplegar PostgreSQL primero.
- `"FIREBASE_SERVICE_ACCOUNT_JSON tiene un formato JSON inválido"` → el JSON pegado en la variable de entorno tiene escapes incorrectos. Copiar el contenido del archivo `.json` directamente, sin modificarlo.
- `"El servidor no puede arrancar sin la configuración de Firebase Admin"` → falta `FIREBASE_SERVICE_ACCOUNT_JSON` en las variables de entorno del backend.

### El build de Vercel falla — "Cannot find module './environments/environment.prod.ts'"

El script `generar-env.js` no pudo crear el archivo porque falta una variable de entorno.

1. En Vercel → tu proyecto → **Settings** → **Environment Variables**
2. Verificar que están todas las variables listadas en el paso 7.1
3. Redesplegar desde: Vercel → **Deployments** → botón **Redeploy**

### El frontend no puede hacer requests al backend (CORS error)

**Síntoma:** en la consola del navegador aparece `Access-Control-Allow-Origin`.

- Verificar que `CORS_ORIGEN` en Railway tiene exactamente la URL de Vercel (sin barra al final, con `https://`).
- El backend deja pasar el preflight `OPTIONS` sin token, pero el origin igual tiene que estar autorizado.
- Después de cambiar la variable, esperar que Railway termine de reiniciar el servicio.

### El login no funciona (Firebase error)

**Síntoma:** error al hacer login en la pantalla de login del frontend.

- Verificar que el dominio de Vercel está en **Authorized domains** en Firebase Console → Authentication → Settings (ver paso 8.2).

### El dashboard da 401 después de loguearme

**Síntoma:** el login funciona pero las llamadas a la API devuelven 401.

- Verificar que `EMAIL_AUTORIZADO` en Railway tiene exactamente el mismo email que usás para loguearte en Firebase.

### Las tablas no existen en la BD

**Síntoma:** el backend arranca pero los endpoints devuelven error 500 con "relation does not exist".

- Verificar que las migraciones se ejecutaron en Railway en el orden correcto (crear-tablas → migracion-002 → migracion-003).
- En el servicio PostgreSQL → pestaña **Query** → ejecutar:
  ```sql
  SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';
  ```
  Deberías ver `ofertas` y `preferencias`.

### Railway dice "No start command found"

- Verificar en Railway → servicio backend → **Settings** → **Start Command** que dice `node src/index.js`.
- Si quedó vacío, editarlo manualmente desde el dashboard.

## 13. Barrera de release y smoke read-only — issue #61

**Este procedimiento no autoriza intervenir producción.** Los pasos de instalación y
reparación anteriores requieren su propia aprobación; no los ejecuto como diagnóstico.
No ejecuto migraciones (ni siquiera el runner sin `--apply`), escrituras SQL, backups/restores
reales, reinicios, redeploys, cambios de variables/servicios, scraping, DeepSeek, reintentos,
acciones masivas, cron, correos ni cambios de preferencias/postulaciones con este smoke.

### Antes de considerar el candidato

1. Registro SHA exacto del candidato y evidencia de tests/build; identifico nuevas migraciones
   por sus nombres reales. CI verde sólo prueba el esquema efímero, **no el esquema productivo**.
2. Comparo el esquema esperado por ese SHA con el esquema efectivo mediante el preflight
   read-only de la sección 4. Uso únicamente una conexión/rol lector **ya autorizado**:
   el operador entrega las variables PostgreSQL existentes a la sesión por su mecanismo seguro
   de secretos, sin poner valores en argv, historial, archivos temporales, reportes o logs.
   No imprimo el entorno ni activo `set -x`. Desde `backend` ejecuto únicamente
   `npm run db:verificar-esquema`, que abre `BEGIN READ ONLY` y cierra la conexión.
   No creo roles, concedo permisos ni cambio la sesión productiva para conseguir acceso.
3. Código y esquema compatibles: candidato apto para **continuar la decisión**, no autorización
   de deploy. Esquema antiguo: bloqueado. Conexión/permisos/esquema desconocidos: **NO VERIFICADO**.
   Si hace falta intervención, defino respaldo, ensayo y recuperación en un procedimiento
   separado y solicito aprobación específica. No continúo sin evidencia indispensable.

### Después de un despliegue autorizado por separado

1. Registro el SHA efectivamente publicado por Railway y Vercel, estado de ambos servicios
   y hora de comprobación. El SHA de CI no demuestra por sí solo qué versión quedó publicada.
2. Un operador con sesión Firebase válida carga un token efímero en `RELEASE_TOKEN` mediante
   su gestor seguro o entrada oculta local (sin argumentos, persistencia ni logs); fija
   `RELEASE_URL` al **origen HTTPS explícito** del backend auditado y ejecuta desde `backend`
   `npm run release:smoke`. Ayuda sin conexión: `npm run release:smoke -- --help`.
   No pego tokens en el comando, no exporto capturas de consola con el token, no uso `set -x`
   ni guardo respuestas privadas. Finalizo la sesión/quito el token al terminar.
3. El CLI hace exclusivamente estos GET, sin seguir redirects ni enviar auth al health:

   | Ruta | Contrato mínimo efectivo |
   |---|---|
   | `/api/salud` | `exito: true` y mensaje real del servidor; no acredita PostgreSQL |
   | `/api/ofertas` | Array de ofertas con ID/título/empresa/plataforma; total coherente, página 1 y `limite_pagina: null` (sin paginar) |
   | `/api/ofertas/sincronizacion?limite=100` | Array acotado, fecha de corte, max ID, total inicial y cursor coherente con `completada` |
   | `/api/automatizacion/historial` | Array de ejecuciones; IDs BIGSERIAL como strings, tipo/estado/fechas válidos |
   | `/api/scraping/previsualizacion` | Plataformas con flags coherentes, consultas, ventana, límites y advertencias; no ejecuta proveedores |
   | `/api/preferencias` | Fila id 1, arrays básicos, perfil efectivo y firma de criterios |

   Exijo **200 exacto**, JSON y `exito: true`. No acepto 202/304, 500/503, JSON roto ni
   contrato incoherente. 401/403 o falta de sesión son **NO VERIFICADO**, nunca PASS.
   En las lecturas de ofertas/sincronización/preferencias no creo preferencias ausentes:
   respondo 503 sanitizado; preview también falla cerrado. Historial sólo consulta.
   Con fila existente conservo los contratos; la inicialización/mutación normal fuera de
   esos GET conserva sus defaults.
4. Acoto cada respuesta a 5 segundos absolutos y 1 MiB (máximo unas seis esperas de 5s).
   Solicito `no-cache, no-store`, agrego nonce y no envío condicionales ETag; rechazo `Age`
   incluso cero y HIT/STALE/UPDATING/REVALIDATED de cachés reconocidas. Si el listado completo
   supera el límite, registro fallo y diagnóstico separado: no recorto el cuerpo para fingir PASS.
   La salida sólo muestra ruta fija, código, duración y clasificación; nunca URL completa,
   token, body o detalles de transporte. Exit 0 exige seis contratos efectivos y sesión;
   exit 1 indica FALLO/NO VERIFICADO. HTTP sin TLS sólo se admite en loopback literal con
   `NODE_ENV=test` y `DB_TEST_SINTETICA=true`, para el ensayo sintético, no para el operador real.
5. Reviso por separado errores funcionales/críticos en los logs autorizados de Railway/Vercel
   durante esa ventana, sin copiar contenido privado. El CLI **no accede a esos logs**, no
   acredita que un ciclo termine ni prueba acciones pagas. **HTTP 202 de inicio de ciclo no
   significa que el ciclo terminó exitosamente.** Health 200 con rutas privadas desconocidas
   no acredita salud funcional; backend online con rutas 500 no es apto.
6. Registro candidato/SHA publicado, entorno, fecha, salida sanitizada, exit y duración,
   evidencia de preflight/logs y pendientes. Ante fallo no declaro éxito funcional, no repito
   migraciones a ciegas, no modifico ledger ni elimino datos: registro diagnóstico y solicito
   aprobación específica para el procedimiento de recuperación separado.

### CI y límites de la evidencia

`test:issue61` usa el mismo job `integracion-issue57`, único servicio PostgreSQL 15 en
`127.0.0.1:55457`, sin servicios/jobs/matrices/dependencias nuevos. El paso limpia el entorno
con `env -i`, valida guardas antes de fixtures y rechaza destinos/sesiones de release heredados.
Aplico migraciones reales en un esquema sintético y ejecuto el CLI standalone de preflight
sobre ese esquema; luego el CLI HTTP contra Express real y PostgreSQL con sesiones read-only.
Sólo simulo la frontera Firebase y prohíbo proveedores/red externa; no importo `index.js`.
Comparo catálogo/ledger/datos/secuencias antes/después, incluyendo preferencias ausentes.
Las suites SQL/HTTP siguen excluidas del Jest ordinario y se ejecutan por el runner guardado.
El paso conserva `pipefail`, exit y tiempo adicional en el artifact existente, junto con
hashes de snapshots, sin publicar filas. Costo estimado: 10–15s adicionales en el job PG;
medición local y comandos exactos en [evidencia T2](evidencias/issue-61/T2-release.md).

**Producción sigue NO VERIFICADO:** no consulté Railway MCP ni PostgreSQL/Vercel productivos,
no usé sesiones personales ni ejecuté este procedimiento allí. No doy por conectado el MCP,
ni infiero credenciales SQL, permisos lectores o capacidad de respaldo por su disponibilidad.
Un proxy no transparente sin cabeceras de caché y los logs externos requieren comprobación
operativa adicional. CI verde no habilita despliegues ni garantiza producción actualizada.
