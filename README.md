# Siestica · PWA

PWA Next.js, React y TypeScript. La identidad Cuna lunar utiliza Nunito Sans local bajo licencia OFL. Incluye datos ficticios, importación local, predicción en dispositivo y sincronización local de cuidadores mediante IndexedDB y BroadcastChannel. También dispone de acceso privado, hogares, RPC y Realtime con Supabase cuando se configura el cliente; el modo demo funciona sin sesión. Despliegue de producción documentado en https://siestica.vercel.app. El piloto multidispositivo y la entrega Web Push con la aplicación cerrada siguen pendientes de aceptación.

## Arranque

Desde esta carpeta:

```powershell
npm.cmd run dev
```

Abrir `http://localhost:3000/hoy`. También están las rutas `/historial`, `/perfil`, `/importar`, `/acceso`, `/recuperar` y `/hogar`.

## Comprobaciones

```powershell
npm.cmd run test
npm.cmd run lint
npm.cmd run build
node scripts/check-browser-storage.cjs --check
node scripts/check-browser-storage.cjs --serve
node scripts/check-browser-ux.cjs
```

El preflight `--check` verifica sintaxis y carga de módulos, no ejecuta IndexedDB. En modo `--serve` abrir la URL de loopback indicada antes de 120 segundos; la página y PowerShell muestran el resultado. No hay que apagar el servidor de Siestica. El modo automático sin flags requiere un Chrome local ejecutable. Las pruebas unitarias no sustituyen las pruebas reales con dos cuidadores.

`node scripts/check-browser-ux.cjs` requiere el build (`npm.cmd run build`) y un Chrome/Edge local; arranca el servidor de producción en un puerto libre y un perfil temporal aislado para comprobar en navegador real el fallo de persistencia al importar, el reintento sin pérdida y la revisión/descarte explícito de comandos inválidos. Con `--url=http://127.0.0.1:3100` reutiliza un servidor ya arrancado, pero siempre con perfil temporal nuevo, sin tocar el navegador ni los datos del usuario. Para retomar, consultar la documentación de seguimiento de la raíz privada de investigación, no incluir esa raíz en futuros paquetes públicos. No añadir historiales, APK, perfiles locales o credenciales al código web.
