/* eslint-disable @typescript-eslint/no-require-imports -- ensayo local aislado del runtime Edge */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { createECDH } = require('node:crypto');

const source = fs.readFileSync(path.join(__dirname, '../supabase/functions/dispatch-nap-reminders/index.ts'), 'utf8');
const js = ts.transpileModule(source.replace(/^import .*;\r?\n/gm, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const defaults = { DISPATCH_SECRET: 'synthetic-only', SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-only', VAPID_PUBLIC_KEY: 'synthetic-public', VAPID_PRIVATE_KEY: 'synthetic-private', VAPID_SUBJECT: 'https://test.invalid' };
const row = (stage, id, show_name = false) => ({ delivery_id: id, child_id: 'synthetic', stage, due_at: '2027-01-01T10:00:00Z', endpoint: `https://push.invalid/${id}`, p256dh: 'synthetic', auth_secret: 'synthetic', show_name, child_alias: 'Ejemplo' });

function harness({ env = {}, rows = [], invalidVapid = false, claimError = false, pushErrors = {}, completionErrors = {}, completionThrows = {} } = {}) {
  const calls = [], payloads = [];
  let handler;
  const allEnv = { ...defaults, ...env };
  const context = {
    Deno: { env: { get: key => allEnv[key] }, serve: fn => { handler = fn; } },
    Response,
    webpush: {
      setVapidDetails: () => { if (invalidVapid) throw Error('mock invalid'); },
      sendNotification: async (target, payload, options) => {
        const id = target.endpoint.split('/').pop();
        payloads.push({ id, payload: JSON.parse(payload), options });
        if (pushErrors[id]) throw { statusCode: pushErrors[id] };
      },
    },
    createClient: () => ({ rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === 'worker_claim_due_deliveries') return { data: rows, error: claimError ? { message: 'mock claim error' } : null };
      if (completionThrows[args.p_delivery_id]) throw Error('mock transport error');
      return { error: completionErrors[args.p_delivery_id] ? { message: 'mock completion error' } : null };
    } }),
  };
  vm.runInNewContext(js, context);
  return { calls, payloads, run: (method = 'POST', secret = defaults.DISPATCH_SECRET) => handler(new Request('https://worker.invalid', { method, headers: { 'x-siestica-dispatch': secret } })) };
}

async function main() {
  let h = harness();
  assert.equal((await h.run('GET')).status, 405);
  assert.equal((await h.run('POST', 'wrong')).status, 403);
  assert.equal(h.calls.length, 0);
  for (const [env, expected] of [[{ DISPATCH_SECRET: undefined }, 403], [{ SUPABASE_SERVICE_ROLE_KEY: undefined }, 500], [{ VAPID_PUBLIC_KEY: undefined }, 503], [{ VAPID_SUBJECT: undefined }, 503]]) {
    h = harness({ env }); assert.equal((await h.run()).status, expected); assert.equal(h.calls.length, 0);
  }
  h = harness({ invalidVapid: true }); assert.equal((await h.run()).status, 503); assert.equal(h.calls.length, 0);
  h = harness({ claimError: true }); assert.equal((await h.run()).status, 500); assert.equal(h.payloads.length, 0);
  h = harness(); let res = await h.run(); assert.equal(res.status, 200); assert.equal((await res.json()).claimed, 0);

  h = harness({ rows: [row('prepare', 'a'), row('due', 'b', true), row('followup', 'c'), row('due', 'd')], pushErrors: { c: 410, d: 429 } });
  res = await h.run(); assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { claimed: 4, sent: 2, failed: 2, disabledDevices: 1, completionErrors: 0 });
  assert.equal(h.payloads[0].payload.childAlias, null); assert.equal(h.payloads[1].payload.childAlias, 'Ejemplo');
  assert.equal(new Set(h.payloads.map(x => x.payload.tag)).size, 4);
  assert.ok(h.payloads.every(x => x.options.TTL === 300));
  assert.equal(h.calls.find(x => x.args.p_delivery_id === 'c').args.p_disable_device, true);
  assert.equal(h.calls.find(x => x.args.p_delivery_id === 'd').args.p_disable_device, false);

  h = harness({ rows: [row('due', 'e'), row('due', 'f'), row('due', 'g')], completionErrors: { e: true }, completionThrows: { f: true } });
  res = await h.run(); assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { claimed: 3, sent: 1, failed: 0, disabledDevices: 0, completionErrors: 2 });
  assert.equal(h.calls.filter(x => x.args.p_delivery_id === 'f').length, 1);
  assert.ok(h.payloads.every(x => x.payload.url === '/hoy'));

  // Verifica el par criptográfico local sin mostrar ni exportar los secretos.
  const localPath = path.join(__dirname, '../.env.push.local');
  if (fs.existsSync(localPath)) {
    const local = Object.fromEntries(fs.readFileSync(localPath, 'utf8').trim().split(/\r?\n/).map(x => x.split('=')));
    const key = createECDH('prime256v1'); key.setPrivateKey(Buffer.from(local.VAPID_PRIVATE_KEY, 'base64url'));
    assert.ok(key.getPublicKey().toString('base64url') === local.VAPID_PUBLIC_KEY);
    assert.ok(local.VAPID_PUBLIC_KEY === local.NEXT_PUBLIC_VAPID_PUBLIC_KEY);
    assert.ok(/^[a-f0-9]{64}$/.test(local.DISPATCH_SECRET));
    console.log('PASS: par VAPID local verificado sin mostrar sus valores.');
  }
  console.log('PASS: autorización, configuración, reserva, etapas, privacidad, 410/429 y errores de confirmación. Cero llamadas de red.');
}

main().catch(error => { console.error('FAIL: ensayo Edge local:', error.name); process.exitCode = 1; });
