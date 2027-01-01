import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "@supabase/supabase-js";
import webpush from "web-push";

interface ClaimedDelivery {
  delivery_id: string;
  child_id: string;
  stage: "prepare" | "due" | "followup";
  due_at: string;
  endpoint: string;
  p256dh: string;
  auth_secret: string;
  show_name: boolean;
  child_alias: string | null;
}

const STAGE_COPY: Record<ClaimedDelivery["stage"], { title: string; body: string }> = {
  prepare: {
    title: "Preparar la siesta",
    body: "Queda media hora. Podemos bajar las luces y elegir un juego tranquilo.",
  },
  due: {
    title: "Hora prevista de siesta",
    body: "Se acerca el sueño. Cuando estéis listos, podéis empezar la siesta.",
  },
  followup: {
    title: "Seguimiento de siesta",
    body: "Parece que hoy la siesta se hace de rogar. ¿Ya se durmió?",
  },
};

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "METHOD_NOT_ALLOWED" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  // verify_jwt no distingue por sí solo usuarios normales del planificador autorizado.
  const dispatchSecret = Deno.env.get("DISPATCH_SECRET");
  if (!dispatchSecret || req.headers.get("x-siestica-dispatch") !== dispatchSecret) {
    return new Response(JSON.stringify({error:"DISPATCH_UNAUTHORIZED"}), {status:403,headers:{"Content-Type":"application/json"}});
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const vapidPublicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const vapidPrivateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const vapidSubject = Deno.env.get("VAPID_SUBJECT") || "mailto:avisos@siestica.local";

  if (!supabaseUrl || !serviceRoleKey) {
    return new Response(JSON.stringify({ error: "SUPABASE_ENV_MISSING" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!vapidPublicKey || !vapidPrivateKey) {
    return new Response(
      JSON.stringify({
        error: "VAPID_NOT_CONFIGURED",
        message: "Configura los secretos VAPID_PUBLIC_KEY y VAPID_PRIVATE_KEY en Supabase.",
      }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    );
  }

  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: claimed, error: claimErr } = await admin.rpc("worker_claim_due_deliveries", {
    p_limit: 20,
  });

  if (claimErr) {
    return new Response(JSON.stringify({ error: "CLAIM_FAILED" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }

  const rows = (claimed ?? []) as ClaimedDelivery[];
  let sent = 0;
  let failed = 0;
  let disabledDevices = 0;

  for (const row of rows) {
    const copy = STAGE_COPY[row.stage] ?? STAGE_COPY.due;
    const payload = JSON.stringify({
      stage: row.stage,
      title: copy.title,
      body: copy.body,
      showName: row.show_name,
      childAlias: row.show_name ? row.child_alias : null,
      tag: `siestica-${row.delivery_id}`,
      url: "/hoy",
    });

    try {
      await webpush.sendNotification(
        {
          endpoint: row.endpoint,
          keys: {
            p256dh: row.p256dh,
            auth: row.auth_secret,
          },
        },
        payload,
        { TTL: 300 }
      );
      await admin.rpc("worker_complete_delivery", {
        p_delivery_id: row.delivery_id,
        p_status: "sent",
        p_disable_device: false,
      });
      sent += 1;
    } catch (err) {
      const statusCode =
        typeof err === "object" && err !== null && "statusCode" in err
          ? Number((err as { statusCode?: number }).statusCode)
          : 0;
      const gone = statusCode === 404 || statusCode === 410;
      await admin.rpc("worker_complete_delivery", {
        p_delivery_id: row.delivery_id,
        p_status: "failed",
        p_disable_device: gone,
      });
      failed += 1;
      if (gone) disabledDevices += 1;
    }
  }

  return new Response(
    JSON.stringify({
      claimed: rows.length,
      sent,
      failed,
      disabledDevices,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }
  );
});
