// Preparación exclusivamente local. Nunca escribir secretos al stdout ni sobreescribir un archivo.
import { createECDH, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const key = createECDH('prime256v1'); key.generateKeys();
const pub = key.getPublicKey().toString('base64url');
const raw = key.getPrivateKey();
const priv = Buffer.concat([Buffer.alloc(32-raw.length),raw]).toString('base64url');
const file = fileURLToPath(new URL('../.env.push.local', import.meta.url));
writeFileSync(file, `VAPID_PUBLIC_KEY=${pub}\nVAPID_PRIVATE_KEY=${priv}\nNEXT_PUBLIC_VAPID_PUBLIC_KEY=${pub}\nDISPATCH_SECRET=${randomBytes(32).toString('hex')}\n`, { flag: 'wx' });
console.log('Configuración de ensayo generada en .env.push.local; no se modificó .env.local ni ningún servicio remoto.');
