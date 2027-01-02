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

## Arranque sin historial (H049)

Después del primer despertar, con fecha de nacimiento válida y edad inferior a 12 meses, Hoy muestra una hora y franja orientativas de próximo descanso. La referencia combina una banda general por edad (0-<1 meses: 30-60 min; 1-<3: 60-120; 3-<6: 90-180; 6-<12: 120-180) con hasta cuatro intervalos despierto observados antes del ancla en los últimos 14 días. Se limita la contribución al rango de referencia; no se impone el horario. Se dibujan las siestas previstas en el semicírculo y, entre 3 y 11 meses, un plan inicial de tres siestas con duración orientativa de 45 minutos para las dos primeras y 30 para una siesta de enlace y una noche estimada; bajo tres meses solo el próximo descanso. La duración se sustituye por la mediana de hasta cinco siestas anteriores de la misma posición, incluso si el día no está completo; el rango de vigilia se ajusta con hasta cuatro registros de esa misma posición. Cuando termina una siesta real, el resto del día se recalcula a partir de su fin real. Con dos jornadas completas se adapta también el número de siestas. La propuesta no impone horarios. Las horas y el umbral de tres jornadas completas previas son decisiones de producto sin calibración prospectiva; la referencia no es una recomendación sanitaria ni un plazo obligatorio. Observar las señales del bebé. Sin edad válida no se inventa una edad; si hay histórico utilizable, se conserva el cálculo v0.2. Tras tres días completos anteriores en 42 días se usa el motor existente sin modificar su fórmula. Sin Web Push para estimaciones iniciales. Sin cambios de esquema ni migraciones.

Referencias generales: [Cleveland Clinic, Wake Windows by Age](https://health.clevelandclinic.org/wake-windows-by-age) (menores de tres meses) y [Raising Children Network, tired signs](https://raisingchildren.net.au/newborns/sleep/understanding-sleep/tired-signs) (3-12 meses). El punto medio y la adaptación con registros son heurísticas de Siestica, no valores prescritos por estas fuentes.

La prueba `src/domain/__tests__/coldStart.test.ts` verifica rango, edad inválida, sincronía determinista, observaciones hasta el ancla, transición a v0.2 y bloqueo de despacho inicial. La prueba E2E autenticada sigue pendiente.

**Ajuste de tarde:** con una hora nocturna registrada en los 14 días anteriores, después de la segunda siesta se calcula si cabe otra antes de esa hora, considerando el tiempo despierto anterior y posterior y la duración por posición. Si cabe, se muestra una siesta de enlace seguida de la noche habitual (mediana de hasta siete noches); si no cabe, se propone una noche más temprana o la habitual. Con dos o más jornadas completas se usa también la mediana de la última vigilia con margen heurístico de ±30 minutos. `evening-fit-v1` es una capa de planificación separada del predictor v0.2 y no genera avisos automáticos hasta validar; las alternativas son orientativas. No se presupone una hora de dormir familiar si no hay registros anteriores.
