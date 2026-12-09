# Bandeja de Telegram del equipo

Esta entrega completa el código de clasificación, borradores y revisión del ticket `1an2gnq13wh`. No activa destinos, no aprueba criterios de Product ni sustituye la revisión de Legal.

## Uso

En Club LYN → Telegram → Respuestas, cada usuario de equipo ve los grupos autorizados de sus obras y subcontratas. La bandeja conserva los pendientes anteriores y permite filtrar por obra, grupo, responsable, prioridad, especialista y antigüedad. En Superagente se abre desde Conversaciones de Telegram → Bandeja del equipo.

1. Revisar los asuntos y su contexto. Información permanece consultable sin enviar respuestas.
2. Asignar una persona real de la obra y registrar el motivo. En subcontratas responde el PMC de sus adjudicaciones activas; varias personas posibles requieren elección humana. El especialista del texto es independiente del responsable.
3. Preparar o regenerar un borrador con los especialistas existentes; editarlo y guardar. Una edición invalida la revisión anterior.
4. Marcar cada texto revisado, indicar si resuelve el asunto y confirmar el lote mostrando sus destinos. Solo su responsable o Dirección puede aprobarlo. Los envíos mantienen intervalo y horario de 07:00–22:00 de Madrid.
5. Revisar el estado de entrega y el historial. Un envío incierto exige comprobación; no se duplica automáticamente. Se puede devolver un asunto o marcarlo respondido con motivo.

Una respuesta humana posterior del equipo cierra determinísticamente los asuntos anteriores. Una nueva consulta posterior queda pendiente. Cambiar la conversación invalida borradores y aprobaciones que aún no se hayan enviado. Las notificaciones urgentes se dirigen al responsable y el contador se consulta también en Superagente.

Ambas bandejas preparan al abrir los borradores pendientes de la página cuando la preparación del grupo está activa; no los aprueban. Los selectores principal y de apoyo consultan el registro activo del Superagente, incluidos General, Presupuestos y sus especialistas configurados. No se copian sus prompts a Club ni se impone una lista paralela de especialistas. Las ediciones vuelven a comprobar el registro activo.

## Reglas de Product

No se encontró aprobado el documento definitivo de Alex ni los criterios de urgencia en los requisitos revisados. Dirección puede registrar una versión con instrucciones, frases de evidencia, reparto PMC/interiorista y referencia de aprobación. No se instala ninguna política aprobada por defecto. Sin ella, las solicitudes quedan pendientes de revisión humana. Un resultado urgente exige evidencia de una regla registrada y clasificación coherente; el operador puede revisar su prioridad.

## Instalación coordinada

1. Copia de seguridad y verificación de las versiones instaladas.
2. Supabase: migración `20261130120000_telegram_team_inbox.sql` después de las migraciones de respuestas existentes. RLS y RPC de servicio; ninguna tabla nueva es legible por navegador.
3. Base central: `central-subcontract-responses.sql` después del esquema central y multimedia existente. Conserva las funciones multimedia anteriores para reversión. Requiere usuario propietario de esas funciones.
4. Desplegar backend de GrupoLyn y el frontend compilado con sus archivos públicos `telegram-inbox.html`, `telegram-inbox.js`, `telegram-context.html`, `telegram-urgent.js` y `telegram-ui.css`. Actualizar también el puente central (`central-api.mjs` y su lista fija de operaciones) desde el paquete de Club, además de gestión/receptor y frontend de Club LYN. El puente usa el canal privado existente y vuelve a resolver la identidad y los permisos; no expone claves al navegador.
5. Autorizar únicamente los destinos seleccionados mediante la gestión existente. Los grupos de prueba siguen requiriendo lista explícita; una subcontrata no recibe una obra ni un cliente ficticios para poder leer mensajes.
6. Probar con grupos de prueba: obra, subcontrata, asignación, borrador, rechazo de aprobación obsoleta, aprobación humana, entrega y cierre. Este PR no ejecuta esta prueba en producción ni envía mensajes.

## Reversión

Detener los procesos implicados y comprobar colas antes de revertir. La reversión de Supabase se niega a borrar evidencia nueva o entregas activas: no elimina decisiones para conseguir una reversión. En central, el rollback revoca los nuevos destinos y restaura las funciones multimedia guardadas, conservando mensajes, transcripciones y auditoría. Para reinstalar, volver a ejecutar la migración central y autorizar explícitamente los destinos necesarios.

## Alcance y aceptación

Desarrollo cubierto: obra/subcontrata, persona real y motivo, especialista separado, bandeja diaria con filtros, contexto, urgentes dirigidos, cierre manual y por respuesta humana, revisión individual/lote, reglas versionadas, permisos y reversión.

Las aprobaciones de Product sobre reglas, Legal, la validación independiente de Henry y la observación de las fechas reales del piloto son aceptaciones externas. No se declaran realizadas mediante pruebas locales. Los flujos comerciales de presupuestos, planos, contactos y cortes siguen usando las funciones y colas existentes; no se sustituyen con este módulo. No se modifica ClickUp.
