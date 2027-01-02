# Siestica · Preparación de Supabase (Etapa C)

Esta carpeta contiene las migraciones SQL y el guion de pruebas de seguridad/concurrencia preparados antes de conectar un proyecto remoto de Supabase. No incluye credenciales ni datos familiares reales.

## 1. Configuración inicial del proyecto Supabase

1. Crear un proyecto en **Supabase Free** eligiendo una región de la **UE** (por ejemplo Frankfurt o Irlanda).
2. En **Authentication → Providers / Sign Up**:
   - Activar **Email + Password**.
   - **Desactivar** el registro público abierto (*Allow new users to sign up* = off). Las cuentas del piloto se habilitan por invitación/operador; Google OAuth queda fuera del piloto.
3. Copiar `web/.env.example` a `web/.env.local` (ignorado por Git) y rellenar la URL del proyecto y la clave pública (*publishable key* / *anon key*). Nunca exponer `service_role` en el cliente ni subir `.env.local`.
4. Antes del piloto con familia, configurar **SMTP propio** en Supabase Auth para los enlaces de creación/recuperación de contraseña.

## 2. Orden de migraciones (`migrations/`)

| Archivo | Contenido |
|---|---|
| `20270101000001_001_households_and_children.sql` | Esquema `private`, `households`, `memberships` (con guarda del último `owner`), `invitations` (solo hash SHA-256), `children`, políticas RLS y RPC de hogar/invitación/niño. |
| `20270101000002_002_events_pauses_commands.sql` | `events`, `pauses`, `imports`, `commands`, índice único parcial de una siesta activa por niño, RLS y RPC `get_day`, `apply_event`, `commit_import`. |
| `20270101000003_003_forecasts_and_reminders.sql` | `forecasts` (con campos `v0.2-fase5`: `probability_bedtime`, `uncertain`, `alternative_*`), `preferences`, `private.devices`, `private.deliveries` y RPC `publish_forecast`. |
| `20270101000004_004_realtime.sql` | Publicación `supabase_realtime` limitada a `children`, `events`, `pauses` y `forecasts`. Cron Web Push inicialmente deshabilitado. |
| `20270101000005_005_reminders_rpc.sql` | Etapa F: `register_device`, `unregister_device`, `set_reminders`, programación/reprogramación/cancelación compartida de `private.deliveries` y reserva concurrente `private.claim_due_deliveries` (`SKIP LOCKED`). |
| `20270101000006_006_delivery_worker_rpc.sql` | RPC exclusivas de `service_role` (`worker_claim_due_deliveries` y `worker_complete_delivery`) consumidas por la Edge Function `dispatch-nap-reminders`. |
| `20270101000007_007_apply_event_upsert.sql` | Añade acción `upsert` (con soporte de pausas `p_pauses`) a `public.apply_event` para registro manual y edición completa. |

## 3. Verificación antes de conectar la PWA

1. Aplicar las ocho migraciones en orden en una base de ensayo (mediante Supabase CLI, SQL Editor o el MCP de Supabase).
2. Ejecutar `tests/01_rls_and_concurrency.sql` (`T05`, `T06`, `T07`, `T08`, `T10`, `T11`, `T13`, `T17`) y `tests/02_reminders_matrix.sql` (`T12`), ambos dentro de `BEGIN ... ROLLBACK` sin dejar datos de ensayo.
3. Para activar Web Push con la PWA cerrada, configurar los secretos `VAPID_PUBLIC_KEY` y `VAPID_PRIVATE_KEY` en Supabase Edge Functions (y `NEXT_PUBLIC_VAPID_PUBLIC_KEY` en el cliente) para la función `dispatch-nap-reminders`.
3. Ejecutar los **Security Advisors** de Supabase (`supabase db advisors` o MCP `get_advisors`) y verificar que no hay tablas expuestas sin RLS ni funciones inseguras.

## H038–H042 · Candidato web local y backend actualizado

- Migración `008_household_portability`: exportación para responsable, restauración atómica a un hogar nuevo y repetición idempotente por archivo; no restaura un hogar previamente borrado. Aplicada en Supabase y verificada con `tests/03_portability.sql` en transacción con ROLLBACK; también se repitieron 01 y 02 sin errores.
- Web Push: `node scripts/prepare-local-push.mjs` desde web crea `.env.push.local` (ignorado) con par VAPID y secreto de despacho, sin mostrar valores ni cambiar el entorno activo. `node scripts/check-push-worker.cjs` verifica el Service Worker sin enviar avisos.
- En un entorno de ensayo futuro: copiar las variables pertinentes a su entorno local; cargar `DISPATCH_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` y un `VAPID_SUBJECT` real en el worker, y solo la clave pública en la web. El planificador debe hacer POST a la función con JWT autorizado y cabecera `x-siestica-dispatch` suministrada desde un almacén de secretos, nunca en SQL público ni código. La Edge Function versión 2 está desplegada con verify_jwt y secreto adicional obligatorio. El proyecto aún no tiene pg_cron habilitado; no activar cron hasta configurar secretos, desplegar el cliente con clave pública y validar la entrega y cancelación en dos dispositivos.

## H045 · Ensayo del despachador

- `node scripts/check-dispatch-edge.cjs` ejecuta la implementación TypeScript del despachador en una VM aislada con dobles de Supabase y Web Push; no hace llamadas de red. Comprueba rechazo de solicitudes, VAPID ausente/inválido, fallo de reserva, etapas, privacidad, 410/429, fallo de confirmación y consistencia del par VAPID local si existe.
- El candidato exige `VAPID_SUBJECT` explícito, devuelve 503 si la configuración VAPID no es válida o una entrega no queda confirmada en base de datos, y distingue los fallos de envío de los fallos de persistencia. El resultado `completionErrors` requiere revisión; una entrega enviada cuyo acuse falló puede reintentarse al vencer su reserva (la etiqueta de notificación es estable). No equivale a garantía de envío exactamente una vez.
- No copiar claves de ensayo al proyecto familiar. Nunca habilitar cron antes de validar T12 en dispositivos reales; para ensayo usar usuarios, hogar, datos y suscripciones ficticios, y mantener separados los entornos.
