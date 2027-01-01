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

## 3. Verificación antes de conectar la PWA

1. Aplicar las cinco migraciones en orden en una base de ensayo (mediante Supabase CLI, SQL Editor o el MCP de Supabase).
2. Ejecutar `tests/01_rls_and_concurrency.sql` (`T05`, `T06`, `T07`, `T08`, `T10`, `T11`, `T13`, `T17`) y `tests/02_reminders_matrix.sql` (`T12`), ambos dentro de `BEGIN ... ROLLBACK` sin dejar datos de ensayo.
3. Ejecutar los **Security Advisors** de Supabase (`supabase db advisors` o MCP `get_advisors`) y verificar que no hay tablas expuestas sin RLS ni funciones inseguras.
