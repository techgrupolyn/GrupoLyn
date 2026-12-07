# Telegram y consulta de presupuestos · entrega del 7 de diciembre de 2026

Requisitos revisados íntegramente, con sus comentarios y dependencias:

- [Respuestas sugeridas de Telegram](https://app.clickup.com/t/1an2gnq13wh).
- [Presupuesto vigente de cada obra en Protocolos](https://app.clickup.com/t/869fmk50u).
- Punto cero, acceso cruzado y decisiones sobre el motor de Protocolos. El estado cerrado de una dependencia no sustituye la comprobación de su código.

Esta entrega no modifica presupuestos reales, no registra cortes de base, no publica reglas de Product y no habilita destinos de Telegram. Legal continúa pendiente. No se han escrito comentarios ni cambiado estados en ClickUp.

## Telegram: contraste con el código vigente

| Criterio | Implementación y comprobación |
| --- | --- |
| Clasificación y especialistas existentes | `response-workflow.mjs` y procesamiento auditado en Superagente; principal y apoyos del catálogo activo. |
| Tres prioridades; informativos separados | `telegram_team_inbox.sql`, bandeja con prioridades y vista de información. Sin política aprobada no se inventa una clasificación urgente definitiva. |
| PMC/interiorista por obra; subcontrata al PMC | Directorio canónico por obra; la persona responsable es independiente del especialista que prepara la respuesta. |
| Equipo responde / vuelve a escribir el cliente | Observación transaccional; cierre por respuesta posterior del equipo y reapertura ante una nueva consulta. |
| Bandeja única y permisos | Filtros por obra, grupo, responsable, prioridad, especialista y antigüedad; usuarios ajenos no ven la obra. |
| Borrador, edición, reasignación y cierre | Revisión con versión; «No me corresponde» exige motivo y conserva auditoría. |
| Aprobación humana y lotes | Selección de revisiones exactas, comprobación previa al envío y cola atómica. No hay envío autónomo. |
| Cambia el contexto o la política | Se invalida la aprobación; una entrega incierta no se reintenta como si no hubiera salido. |
| Urgentes | Aviso dirigido en el panel y contador; configuración versionada y auditada. |
| Privacidad y archivos | C-3 antes de la IA; archivo de 21 MiB y varios destinos cubiertos por pruebas de runtime. |

Pruebas reproducibles: `node --test local/telegram-connected/team-inbox-sql.qa.mjs local/telegram-connected/response-workflow-sql.qa.mjs local/telegram-connected/response-workflow-runtime.test.mjs`. Complementar con `TeamResponseInbox.test.tsx` y las pruebas del procesador de Superagente.

**Decisión externa que continúa pendiente:** criterios definitivos de urgencia y documento de Alex sobre reparto PMC/interiorista. Se buscó en requisitos y comentarios relacionados; las propuestas siguen sin referencia de aprobación. El editor permite registrar esa referencia y publicar una versión revisada. El aviso diario de las 17:00, la escalada a las dos horas y la firma del bot no se convierten en obligaciones aprobadas por aparecer como propuestas.

La QA técnica y la validación de Product ya tienen subtareas diferentes; no se duplican ni se dan por aceptadas en esta entrega.

## Presupuestos: flujo completo

1. El usuario interno mantiene su sesión habitual. En el chat o en Protocolos puede seleccionar una obra autorizada o identificarla por su pregunta.
2. Solo las preguntas de presupuesto pasan al nuevo recorrido. Las preguntas de procedimiento conservan el motor y el corpus actuales; no se cambia el selector `antiguo/agente`.
3. El Superagente resuelve el UUID externo desde su sesión verificada. No acepta una identidad ni un rol enviados por el navegador.
4. El cliente M2M consulta la API v1 de Club con una credencial dedicada por entorno. Club aplica sus permisos actuales, actividad del usuario y límites de 30/minuto/usuario y 600/minuto/cliente.
5. Solo una base expresamente validada y sus ampliaciones aprobadas posteriores forman el presupuesto vigente. Las ampliaciones pendientes se identifican sin sumarse. Las cantidades de ampliación se tratan como diferencias, no como cantidades finales para sumar dos veces.
6. Club calcula los totales. El login de la API no puede leer las tablas de importación, precios o presupuestos, ni modificarlas; accede a vistas y funciones permitidas.
7. La pregunta y los textos de las líneas pasan por C-3 antes del modelo. El proyecto se sustituye por `P1`. Las líneas son datos en el mensaje de usuario, nunca instrucciones de sistema.
8. Se comprueban IDs, citas literales, cantidades, unidades y estado de las partidas. Una salida inválida puede corregirse una vez; un fallo de transporte del modelo no genera un segundo envío a ciegas.
9. La interfaz muestra respuesta, proyecto, cita, cantidad/unidad, base/ampliación y estado pendiente cuando corresponda. El pie y el enlace a Club se construyen en servidor.
10. «Ver en Club LYN» conserva la ruta de obra. Con acceso cruzado configurado usa un código opaco de 60 segundos y un solo uso, intercambio M2M y una cuenta destino existente. Sin ese soporte activo conserva el inicio de sesión normal y la ruta de retorno.
11. La consulta se registra como `tipo_consulta=presupuesto`, con UUIDs, versión y citas enmascaradas. Los informes de popularidad y protocolos faltantes filtran `tipo_consulta=protocolo`.

### Respuestas que bloquean inferencias incorrectas

- Sin base validada: explicar que todavía no se puede responder con fiabilidad y derivar al PMC.
- Proyecto no autorizado e inexistente: misma respuesta, sin confirmar su existencia.
- Ninguna coincidencia: **no confirma que no esté incluido**; puede tener otra descripción o formar parte de una partida más general.
- Coincidencia parcial, varias obras o total cero/negativo: pedir precisión o revisión del PMC.
- Exclusión: solo con una negación literal en una línea vigente/aprobada.
- Precios, costes, márgenes y descuentos: respuesta fija sin importes.
- Fuente incompleta, contrato inválido, auditoría fallida o API caída: indisponible; nunca «no encontrado».

El cliente usa timeout de tres segundos y un reintento de lectura. Abre el circuito tras cinco fallos técnicos por minuto durante 60 segundos. Un usuario sin permiso o con cuota agotada no bloquea a los demás. Solo se cachea el catálogo de proyectos durante cinco minutos; cada pregunta vuelve a consultar líneas y permisos.

## Instalación después de revisión

Se necesitan los cambios de Club LYN y GrupoLyn juntos. El paquete `services/protocol-budget/Dockerfile` contiene únicamente los runtimes de API/SSO y sus dependencias de servidor. `services/protocol-budget/compose.yaml` es un overlay del Compose existente; ambos servicios pertenecen al perfil opcional `protocol-budget`, sin puertos publicados. Nginx los resuelve dentro de la misma red Docker. El frontend sigue arrancando sin ese perfil; las rutas de API desactivadas no devuelven HTML de la SPA.

Después de preparar credenciales y esquema, el operador puede instalar el perfil en el **mismo proyecto Compose** con `docker compose -f docker-compose.yml -f services/protocol-budget/compose.yaml --profile protocol-budget up -d --build`. Instalar los procesos no enciende los flags de negocio. En Elestio se debe conservar la red y configuración del proyecto existente; no crear otro servicio de pago. El frontend por sí solo no instala servicios Node ni ejecuta migraciones.

### Club LYN

1. Respaldar esquema y configuración. Aplicar, en orden, las migraciones `20261207120000`, `20261207130000` y `20261207140000`. No insertan credenciales, referencias de obra ni activaciones.
2. Crear un login de API sin privilegios adicionales, miembro de `agente_presupuesto_lector`; otro login separado, miembro de `club_cross_sso_worker`, para el acceso cruzado. No usar `service_role`, `postgres` o `supabase_admin` como conexión PostgreSQL de esos runtimes.
3. Ejecutar `local/budget-api/server.mjs`, enlazado a `127.0.0.1:4394` si se ejecuta directamente, o a `0.0.0.0:4394` exclusivamente dentro de la red privada del Compose sin publicar el puerto; publicar únicamente `/api/agentes/v1/` por el proxy HTTPS existente.
4. Ejecutar `local/cross-sso/server.mjs`, enlazado a `127.0.0.1:4395` directamente, o a `0.0.0.0:4395` únicamente en esa red privada; publicar únicamente `/api/auth/cross-sso/` por el mismo dominio. Los secretos administrativos de Auth permanecen en el servidor. No cambiar el proxy global ni las rutas de otros módulos.
5. Configurar el M2M `agente-protocolos`, alcance `presupuestos:lectura`, guardando únicamente el SHA-256 del token en `agente_presupuestos.clientes`; tokens distintos en QA y producción. `control.habilitado` y `clientes.activo` permanecen apagados hasta la verificación.
6. Comprobar salud de los procesos, 401 sin token, 403 para externos y ausencia de precios/datos personales en DTOs y registros. Conservar el respaldo y probar el apagado mediante flags antes de habilitar consultas.

### Superagente

1. Respaldar la versión activa y aplicar las migraciones de auditoría de presupuesto y `cross_sso` de este PR. Dar al login PostgreSQL realmente utilizado por el backend la membresía `agent_cross_sso_worker`; no deducirlo del usuario de systemd ni usar una cuenta administradora para ocultar permisos faltantes. `ensureProtocolSchema` incluye las columnas nuevas de forma idempotente.
2. Configurar `CLUB_BUDGET_API_ORIGIN`, `CLUB_BUDGET_API_ENV` y `CLUB_BUDGET_API_TOKEN`; el navegador nunca recibe el token M2M.
3. Configurar `PROTOCOL_CLUB_BUDGET_MAX_TOKENS` (20.000 por defecto); el tokenizador del proveedor cuenta únicamente el bloque ya enmascarado, antes de generar. No se truncan proyectos ni se interpreta un error del contador como ausencia de partidas. Mantener `PROTOCOL_CLUB_BUDGET_ENABLED=false` hasta validar origen, contrato, permisos y fuente. No se activa automáticamente por instalar código.
4. Para acceso cruzado, configurar en ambos servidores `CROSS_SSO_ENV`, orígenes exactos y dos credenciales distintas por dirección. Deben estar activos tanto el flag `CROSS_SSO_ENABLED` como el registro privado `cross_sso.control` correspondiente. No sustituir ni eliminar el acceso PKCE anterior.
5. Reiniciar únicamente los procesos afectados y comprobar lectura de Protocolos, permisos, presupuesto y enlace profundo. Revertir a la copia anterior si falla salud o validación.

Variables adicionales del servicio Club de SSO: `CROSS_SSO_DATABASE_URL`, `CROSS_SSO_ORIGIN`, `CROSS_SSO_PEER_ORIGIN`, `CROSS_SSO_SUPABASE_ORIGIN`, `CROSS_SSO_SUPABASE_SERVICE_KEY`, `CROSS_SSO_SUPABASE_PUBLIC_KEY`, `CROSS_SSO_AGENT_TO_CLUB_TOKEN`, `CROSS_SSO_CLUB_TO_AGENT_TOKEN`. Nunca incluirlas en `VITE_*`, bundles o comentarios.

**Reversión:** primero apagar los flags y drenar las peticiones. Conservar credenciales, bases revisadas y auditoría en una instalación utilizada. Los SQL de reversión solo admiten instalaciones sin uso y conservan roles globales que aún tengan dependencias en otra base. Para volver al código anterior, conservar también sus registros nuevos mediante respaldo; no borrar trazabilidad.

**Rotación:** generar un token nuevo fuera de Git, apagar temporalmente la función, actualizar su hash y el secreto del consumidor de forma coordinada, verificar QA/producción y volver a encenderla. Revocar el anterior y comprobar que devuelve 401. Las credenciales por dirección de SSO se rotan por separado. Nunca reutilizar las credenciales de presupuesto como SSO.

## Qué falta para la aceptación real

1. Referencia de validación humana del punto cero/base, fecha de corte y ampliaciones cubiertas de las obras piloto. Argeo, Torre y Dana presentaban fuentes incompletas en la última evidencia del ticket. Este PR no modifica esos presupuestos para hacer pasar las pruebas.
2. Las 26 preguntas **reales y etiquetadas por Sergio**, con sus citas y resultados esperados. Las pruebas sintéticas no se presentan como ese juego real.
3. Ejecutar ese juego después de instalar: cero líneas, cantidades, precios o exclusiones inventadas; exactitud mínima del 85%; p95 de respuesta inferior a 12 segundos y de API inferior a 800 ms. Registrar también las incidencias, sin datos personales.
4. Revisión humana del último commit y CI de ambos repositorios. Confirmar configuración y ensayar las sesiones reales en ambos sentidos antes de activar el nuevo acceso cruzado.
5. Para Telegram, referencia aprobada de las reglas de Product y QA independiente. Legal se mantiene pendiente; no forma parte de una aprobación técnica implícita.

Se puede completar y revisar el código sin inventar estas aprobaciones. Hasta aportar esas evidencias, **no se deben cerrar los dos tickets como aceptados en producción**.

## Referencias de Auth

El adaptador usa operaciones administrativas solo en servidor para una cuenta existente, seguida de comprobación del UUID antes de aceptar la sesión. No crea usuarios ni envía correos: [generateLink](https://supabase.com/docs/reference/javascript/auth-admin-generatelink) y [verifyOtp](https://supabase.com/docs/reference/javascript/auth-verifyotp). El código opaco de acceso cruzado no es un token de sesión.

Referencia del contador de tokens: [API oficial de Gemini](https://aistudio.google.com/api-reference/tokens). El límite es el del contexto de proyecto; no se presenta como garantía del total de tokens facturados de la solicitud.
