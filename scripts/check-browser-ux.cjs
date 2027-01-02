/* eslint-disable @typescript-eslint/no-require-imports -- integración offline Node/Chrome */
// Comprobación UI en navegador real con perfil temporal aislado.
// Uso: node scripts/check-browser-ux.cjs [--url=http://127.0.0.1:3100]
// Sin --url arranca el build de producción en un puerto libre (requiere `npm.cmd run build`).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');

const webRoot = path.join(__dirname, '..');
const argUrl = process.argv.find((a) => a.startsWith('--url='))?.slice(6);
const chromeCandidates = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].filter(Boolean);
const chromePath = chromeCandidates.find((p) => fs.existsSync(p));
if (!chromePath) {
  console.error('FAIL: no se encontró Chrome/Edge; define CHROME_PATH.');
  process.exit(1);
}

let serverProc = null;
let chromeProc = null;
let profile = null;
let ws = null;
let finished = false;

function killTree(proc) {
  if (!proc || !proc.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGKILL');
    }
  } catch {
    // El proceso ya terminó.
  }
}

function cleanup() {
  try { ws?.close(); } catch { /* ignore */ }
  killTree(chromeProc);
  killTree(serverProc);
  if (profile) {
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 }); } catch { /* ignore */ }
  }
}

function finish(code, message) {
  if (finished) return;
  finished = true;
  if (message) {
    if (code === 0) console.log(message);
    else console.error(message);
  }
  cleanup();
  process.exitCode = code;
  setTimeout(() => process.exit(code), 200);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForHttp(url, timeoutMs) {
  const start = Date.now();
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* reintentar */ }
    if (Date.now() - start > timeoutMs) throw new Error('El servidor no respondió: ' + url);
    await sleep(250);
  }
}

async function main() {
  let baseUrl = argUrl;
  if (!baseUrl) {
    if (!fs.existsSync(path.join(webRoot, '.next', 'BUILD_ID'))) {
      throw new Error('Falta el build de producción; ejecuta primero npm.cmd run build.');
    }
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    let serverLog = '';
    serverProc = spawn('npm.cmd', ['run', 'start', '--', '-H', '127.0.0.1', '-p', String(port)], {
      cwd: webRoot,
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverProc.stdout.on('data', (d) => { serverLog += String(d); });
    serverProc.stderr.on('data', (d) => { serverLog += String(d); });
    try {
      await waitForHttp(`${baseUrl}/hoy`, 40000);
    } catch (error) {
      throw new Error(`${error.message}\n${serverLog}`);
    }
  }

  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'siestica-ux-'));
  const debugPort = await getFreePort();
  chromeProc = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-sync',
    '--mute-audio',
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${debugPort}`,
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });

  let target = null;
  await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 15000);
  const start = Date.now();
  for (;;) {
    const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    target = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (target) break;
    if (Date.now() - start > 10000) throw new Error('Chrome no expuso una pestaña CDP.');
    await sleep(150);
  }

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('No se pudo conectar a CDP.'));
  });
  let nextId = 0;
  const pending = new Map();
  const exceptions = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8'));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      exceptions.push(msg.params?.exceptionDetails?.exception?.description ?? msg.params?.exceptionDetails?.text ?? 'excepción');
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await send('Page.enable');
  await send('Runtime.enable');

  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error('Evaluate falló: ' + (res.exceptionDetails.exception?.description ?? res.exceptionDetails.text));
    }
    return res.result?.value;
  };

  const waitUntil = async (predicate, timeoutMs, label) => {
    const began = Date.now();
    let lastError = null;
    for (;;) {
      try {
        if (await predicate()) return;
      } catch (error) {
        lastError = error;
      }
      if (Date.now() - began > timeoutMs) {
        throw new Error(`Tiempo agotado esperando ${label}${lastError ? ` (${lastError.message})` : ''}`);
      }
      await sleep(120);
    }
  };

  const navigate = async (url) => {
    await send('Page.navigate', { url });
    await waitUntil(async () => {
      try {
        return (await evaluate('location.href')) === url && (await evaluate('document.readyState')) === 'complete';
      } catch {
        return false;
      }
    }, 20000, `cargar ${url}`);
  };

  const pageText = () => evaluate('document.body.innerText');
  const waitForText = (text, timeoutMs = 10000, scope = 'document.body.innerText') =>
    waitUntil(async () => (await evaluate(scope)).includes(text), timeoutMs, `texto «${text}»`);

  const clickButton = async (label) => {
    const clicked = await evaluate(`(() => {
      const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
      const button = [...document.querySelectorAll('button')].find((b) => norm(b.textContent).includes(${JSON.stringify(label)}));
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`);
    if (!clicked) throw new Error('No se encontró un botón habilitado con texto: ' + label);
  };

  const clickButtonForText = async (label, text, timeoutMs = 12000) => {
    const began = Date.now();
    let lastError = null;
    for (;;) {
      try { await clickButton(label); } catch (error) { lastError = error; }
      try {
        await waitUntil(async () => (await pageText()).includes(text), 1200, `texto «${text}»`);
        return;
      } catch (error) {
        lastError = error;
      }
      if (Date.now() - began > timeoutMs) throw lastError ?? new Error('No se pudo activar ' + label);
    }
  };

  const idbSummary = () => evaluate(`(async () => {
    const open = () => new Promise((resolve, reject) => {
      const req = indexedDB.open('siestica_h018_sync_v1');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await open();
    const get = (store, key) => new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const canonical = await get('canonical', 'household-demo');
    const device = await get('devices', 'caregiver-a');
    db.close();
    return {
      canonicalPresent: Boolean(canonical),
      simulatedNowIso: canonical?.simulatedNowIso ?? null,
      mateoCsvCount: (canonical?.eventsByChild?.['child-mateo'] ?? []).filter((e) => e.source === 'csv').length,
      lunaWake: (canonical?.eventsByChild?.['child-luna'] ?? []).find((e) => e.id === 'evt-luna-wake-1') ?? null,
      devicePresent: Boolean(device),
      outbox: device?.outbox ?? [],
      outboxIssues: device?.outboxIssues ?? null,
    };
  })()`);

  // ---------- Caso 0: Historial no modifica el reloj de Hoy ----------
  console.log('Caso 0: navegación histórica independiente.');
  await navigate(`${baseUrl}/hoy?cuidador=a`);
  await waitForText('Hoy ·');
  await waitUntil(async () => Boolean((await idbSummary()).simulatedNowIso), 6000, 'reloj de demo persistido');
  const clockBefore = (await idbSummary()).simulatedNowIso;
  const agendaBefore = await evaluate(`document.querySelector('[aria-labelledby="titulo-agenda"]')?.innerText`);
  await navigate(`${baseUrl}/historial?cuidador=a`);
  await waitForText('Historial ·');
  const originalHistoryDay = await evaluate(`document.querySelector('#historial-fecha')?.value`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(originalHistoryDay)) throw new Error('Fecha inicial de Historial no disponible.');
  await evaluate(`document.querySelector('button[aria-label="Día anterior"]')?.click()`);
  await waitUntil(async () => (await evaluate(`document.querySelector('#historial-fecha')?.value`)) !== originalHistoryDay, 5000, 'fecha histórica anterior');
  const historicalDay = await evaluate(`document.querySelector('#historial-fecha')?.value`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(historicalDay)) throw new Error('Fecha histórica inválida.');
  await waitForText(historicalDay);
  if ((await idbSummary()).simulatedNowIso !== clockBefore) throw new Error('Historial movió el reloj global de demo.');
  await navigate(`${baseUrl}/hoy?cuidador=a`);
  await waitForText('Hoy ·');
  if ((await idbSummary()).simulatedNowIso !== clockBefore) throw new Error('El reloj de Hoy cambió tras consultar Historial.');
  await waitUntil(async () => (await evaluate(`document.querySelector('[aria-labelledby="titulo-agenda"]')?.innerText`)) === agendaBefore, 5000, 'agenda de Hoy sin cambios');
  console.log('  PASS fecha de Historial independiente del reloj de Hoy.');

  // ---------- Caso 1: fallo durable al confirmar importación y reintento ----------
  console.log('Caso 1: importación con fallo de persistencia…');
  await navigate(`${baseUrl}/importar?cuidador=a`);
  await waitForText('Importar CSV');
  await sleep(500);

  const selected = await evaluate(`(() => {
    const select = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'child-mateo'));
    if (!select) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, 'child-mateo');
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  if (!selected) throw new Error('No se encontró el selector de niño.');
  await waitUntil(
    async () => (await evaluate(`[...document.querySelectorAll('select')].some((s) => s.value === 'child-mateo')`)) === true,
    6000,
    'selección de Mateo'
  );

  await clickButtonForText('Cargar CSV ficticio de prueba', 'Confirmar lote (16)');
  await waitForText('Vista previa');

  const failArmed = await evaluate(`(() => {
    window.__siesticaOriginalPut = IDBObjectStore.prototype.put;
    window.__siesticaFailPut = true;
    IDBObjectStore.prototype.put = function (...args) {
      if (window.__siesticaFailPut) {
        window.__siesticaFailPut = false;
        throw new DOMException('Fallo de cuota simulado', 'QuotaExceededError');
      }
      return window.__siesticaOriginalPut.apply(this, args);
    };
    return true;
  })()`);
  if (!failArmed) throw new Error('No se pudo preparar el fallo de IndexedDB.');

  await clickButton('Confirmar lote');
  await waitForText('La importación no se ha confirmado');
  const failureText = await pageText();
  if (!failureText.includes('No se pudo guardar')) throw new Error('El error de guardado no llegó a la UI.');
  if (failureText.includes('Importación confirmada')) throw new Error('Mensaje prematuro de confirmación tras el fallo.');
  if (!failureText.includes('Confirmar lote (16)')) throw new Error('La vista previa se perdió tras el fallo.');
  const afterFailure = await idbSummary();
  if (afterFailure.mateoCsvCount !== 0) throw new Error('Se persistieron registros pese al fallo.');
  if (afterFailure.outbox.length !== 0) throw new Error('El fallo dejó comandos en la cola.');
  console.log('  fallo detectado sin mensaje prematuro ni pérdida; reintento…');

  await evaluate('IDBObjectStore.prototype.put = window.__siesticaOriginalPut; true');
  await clickButton('Confirmar lote');
  await waitForText('Importación confirmada');
  await waitForText('Se guardaron 16 registros nuevos para Mateo.');
  await waitUntil(async () => (await idbSummary()).mateoCsvCount === 16, 8000, '16 registros CSV persistidos');
  console.log('  PASS importación: fallo sin confirmación prematura, vista previa intacta y reintento guarda 16.');

  // ---------- Caso 2: comando permanentemente inválido en la cola ----------
  const seedStaleDelete = (commandId, offline) => evaluate(`(async () => {
    const open = () => new Promise((resolve, reject) => {
      const req = indexedDB.open('siestica_h018_sync_v1');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const db = await open();
    const get = (store, key) => new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const put = (store, value, key) => new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      const req = tx.objectStore(store).put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
    const canonical = await get('canonical', 'household-demo');
    let device = await get('devices', 'caregiver-a');
    if (!device) {
      device = { caregiverId: 'caregiver-a', isOffline: false, activeChildId: 'child-luna', baseCanonical: canonical, outbox: [], outboxIssues: {}, conflictsByChild: {} };
    }
    const command = {
      commandId: ${JSON.stringify(commandId)},
      actorId: 'caregiver-a',
      actorName: 'Cuidador A',
      childId: 'child-luna',
      action: 'delete_event',
      createdAtIso: '2027-01-15T09:40:00+01:00',
      payloadHash: ${JSON.stringify('hash-' + commandId)},
      eventId: 'evt-luna-wake-1',
      expectedVersion: 99,
    };
    // Limpia la cola anterior para aislar el caso sembrado.
    device.outbox = [command];
    device.outboxIssues = {};
    device.isOffline = ${offline ? 'true' : 'false'};
    await put('devices', device, 'caregiver-a');
    db.close();
    return true;
  })()`);

  console.log('Caso 2: revisión explícita de comando inválido…');
  await navigate(`${baseUrl}/hoy?cuidador=a`);
  await waitForText('Hoy');
  await sleep(400);
  await seedStaleDelete('cmd-revisar-h027', false);

  await send('Page.reload');
  await sleep(300);
  await waitForText('Revisar operaciones (1)');
  const seeded = await idbSummary();
  if (seeded.outbox.length !== 1 || !seeded.lunaWake) throw new Error('El comando inválido no quedó en la cola o se perdió el registro.');
  if (seeded.outboxIssues?.['cmd-revisar-h027']?.status !== 'INVALID_INTERVAL') {
    throw new Error('La cola no conservó el motivo del comando inválido.');
  }
  const pendingText = await pageText();
  if (!pendingText.includes('Pendiente (1)')) throw new Error('El estado de sincronización no refleja la cola pendiente.');

  await clickButtonForText('Revisar operaciones (1)', 'Operaciones pendientes de revisión');
  const dialogText = await evaluate(`document.querySelector('dialog.app-dialog[open]')?.innerText ?? ''`);
  if (!dialogText.includes('Eliminación de registro · registrada 2027-01-15 09:40 · Cuidador A')) {
    throw new Error('El diálogo no describe el comando pendiente: ' + dialogText);
  }
  if (!dialogText.includes('El registro cambió. Revísalo antes de eliminarlo.')) {
    throw new Error('El diálogo no muestra el motivo del rechazo.');
  }
  if (!dialogText.includes('Perfil: Luna')) throw new Error('El diálogo no identifica el perfil afectado.');

  await clickButton('Descartar…');
  await waitForText('¿Descartar esta operación?', 5000, `document.querySelector('dialog.app-dialog[open]')?.innerText ?? ''`);
  if ((await idbSummary()).outbox.length !== 1) throw new Error('Se descartó el comando antes de confirmar.');
  await clickButton('No descartar');
  await waitUntil(async () => !(await evaluate(`document.querySelector('dialog.app-dialog[open]')?.innerText ?? ''`)).includes('¿Descartar esta operación?'), 4000, 'cancelar descarte');
  if ((await idbSummary()).outbox.length !== 1) throw new Error('Cancelar el descarte modificó la cola.');

  await clickButton('Descartar…');
  await waitForText('¿Descartar esta operación?', 5000, `document.querySelector('dialog.app-dialog[open]')?.innerText ?? ''`);
  await clickButton('Sí, descartar');
  await waitForText('No quedan operaciones pendientes de revisión.');
  const afterDiscard = await idbSummary();
  if (afterDiscard.outbox.length !== 0) throw new Error('La cola no quedó vacía tras el descarte explícito.');
  if (Object.keys(afterDiscard.outboxIssues ?? {}).length !== 0) throw new Error('Quedaron avisos huérfanos tras el descarte.');
  if (!afterDiscard.lunaWake) throw new Error('El descarte alteró el historial canónico.');
  await evaluate(`(() => {
    const dialog = document.querySelector('dialog.app-dialog[open]');
    const button = dialog && [...dialog.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Cerrar');
    if (button) button.click();
    return true;
  })()`);
  await waitUntil(async () => !(await evaluate(`Boolean(document.querySelector('dialog.app-dialog[open]'))`)), 4000, 'cerrar diálogo');
  await waitUntil(async () => !(await pageText()).includes('Revisar operaciones'), 4000, 'ocultar aviso de revisión');
  const syncedText = await pageText();
  if (!syncedText.includes('Sincronizado')) throw new Error('La UI no volvió a Sincronizado tras el descarte.');
  console.log('  PASS revisión: el comando permanece con su motivo, cancelar no descarta y el descarte confirmado vacía la cola.');

  // ---------- Caso 3: reconexión real desde «Sin red» ----------
  console.log('Caso 3: reconexión desde Sin red con comando inválido…');
  await seedStaleDelete('cmd-reconexion-h027', true);
  await send('Page.reload');
  await sleep(300);
  await waitForText('Sin red (1)');
  const offlineText = await pageText();
  if (offlineText.includes('Revisar operaciones')) {
    throw new Error('Se mostró revisión de inválidos antes de intentar reconectar.');
  }
  const offlineState = await idbSummary();
  if (offlineState.outbox.length !== 1 || offlineState.outboxIssues?.['cmd-reconexion-h027']) {
    throw new Error('La cola offline no quedó pendiente sin marcar.');
  }
  await clickButton('Sin red (1)');
  await waitForText('Revisar operaciones (1)');
  const reconnected = await idbSummary();
  if (
    reconnected.outbox.length !== 1 ||
    reconnected.outboxIssues?.['cmd-reconexion-h027']?.status !== 'INVALID_INTERVAL'
  ) {
    throw new Error('La reconexión no conservó el comando con su motivo.');
  }
  await clickButtonForText('Revisar operaciones (1)', 'Operaciones pendientes de revisión');
  const reconnectedDialog = await evaluate(`document.querySelector('dialog.app-dialog[open]')?.innerText ?? ''`);
  if (!reconnectedDialog.includes('El registro cambió. Revísalo antes de eliminarlo.')) {
    throw new Error('El diálogo de reconexión no muestra el motivo.');
  }
  await clickButton('Descartar…');
  await waitForText('¿Descartar esta operación?', 5000, `document.querySelector('dialog.app-dialog[open]')?.innerText ?? ''`);
  await clickButton('Sí, descartar');
  await waitForText('No quedan operaciones pendientes de revisión.');
  const afterReconnectDiscard = await idbSummary();
  if (afterReconnectDiscard.outbox.length !== 0) {
    throw new Error('La cola no quedó vacía tras el descarte en reconexión.');
  }
  if (!afterReconnectDiscard.lunaWake) throw new Error('El descarte en reconexión alteró el historial.');
  await evaluate(`(() => {
    const dialog = document.querySelector('dialog.app-dialog[open]');
    const button = dialog && [...dialog.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === 'Cerrar');
    if (button) button.click();
    return true;
  })()`);
  await waitUntil(async () => !(await evaluate(`Boolean(document.querySelector('dialog.app-dialog[open]'))`)), 4000, 'cerrar diálogo');
  await waitUntil(async () => !(await pageText()).includes('Revisar operaciones'), 4000, 'ocultar aviso de revisión');
  console.log('  PASS reconexión: pendiente offline sin marcar, al reconectar conserva el motivo y el descarte confirmado vacía la cola.');

  if (exceptions.length > 0) {
    throw new Error('Excepciones no controladas en la página: ' + exceptions.join(' | '));
  }
  finish(0, 'PASS: fallo de importación sin pérdida y revisión explícita de comandos inválidos.');
}

const watchdog = setTimeout(() => finish(1, 'FAIL: tiempo agotado en la comprobación UI.'), 120000);
main()
  .then(() => { clearTimeout(watchdog); })
  .catch((error) => {
    clearTimeout(watchdog);
    finish(1, 'FAIL: ' + (error instanceof Error ? error.message : String(error)));
  });
