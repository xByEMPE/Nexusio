# NEXUS Importador de palas (app de escritorio)

App de Windows (Python 3.12, Tkinter) para el técnico de campo: importa la carpeta de una
turbina (`WTG …`), marca la punta y la raíz de cada cara de pala, reconstruye las tiras con el
modelo de segmentación (ONNX) y sube fotos, tiras y calibración a la plataforma NEXUS.
Sustituye al importador anterior y al script `scripts/ingest_demo`, ya retirados.

Flujo (sin conexión hasta subir): Inicio → importar carpeta (nombre de la turbina y longitud de
pala) → marcado → procesamiento → resultados → verificación → «¿Subir ahora o guardar para
después?». Solo al subir se pide iniciar sesión y elegir proyecto y turbina (pantalla «Destino de
la subida»); el técnico puede procesar varias carpetas en el campo y subirlas más tarde.

## Instalar la app (técnico)

1. Ejecuta `NEXUS-Importador-<versión>-instalador.exe`. Se instala solo para el usuario
   (sin permisos de administrador) en `%LOCALAPPDATA%\Programs\NEXUS Importador` y crea el
   acceso «NEXUS Importador de palas» en el menú Inicio. Se desinstala desde
   *Configuración → Aplicaciones*.
2. Si el instalador se compiló con la URL y la llave pública (ver «Compilar el instalador»),
   ya deja `%APPDATA%\NEXUS\config.json`. Si no, copia ahí el archivo de configuración que te dé el
   administrador (ver abajo). Sin él, la pantalla de inicio de sesión dice qué falta y dónde
   ponerlo.

El instalador ya trae exiftool y el modelo de segmentación; no hace falta instalar nada más.

## Configuración

La app solo usa la **llave pública** (publishable) de Supabase. Nunca se pone una llave de
servicio ni secreta: config.py descarta las llaves `sb_secret_…` y los JWT que no sean de rol
`anon`. La contraseña del técnico no se guarda y los tokens no se imprimen.

La URL y la llave se buscan en este orden:

1. Variables de entorno `NEXUS_SUPABASE_URL` y `NEXUS_PUBLISHABLE_KEY` (desarrollo).
2. `%APPDATA%\NEXUS\config.json` (equipo instalado; lo crea el instalador si se compiló con
   la URL y la llave públicas, o se copia a mano; nunca va en el repositorio):

   ```json
   {
     "supabase_url": "https://<proyecto>.supabase.co",
     "supabase_publishable_key": "sb_publishable_…"
   }
   ```

3. Si no hay URL ni llave se usa la de Supabase local, `http://127.0.0.1:54321`, y la pantalla
   de inicio de sesión avisa de que falta la llave. Una llave **sin** URL es un error de
   configuración (no se adivina el servidor), igual que una URL que no empiece por `https://`:
   `http://` solo se admite para un servidor local (`localhost`, `127.0.0.1` o `::1`), porque el
   token viajaría sin cifrar. En ambos casos la pantalla de inicio de sesión dice qué corregir.

Otras variables (opcionales, sobre todo para desarrollo):

| Variable | Uso |
|---|---|
| `NEXUS_EXIFTOOL` | Ruta a `exiftool.exe`. Orden de búsqueda: esta variable → el exiftool incluido con la app (`exiftool\exiftool.exe` en `_internal` o junto al `.exe`) → `exiftool` en el PATH. |
| `NEXUS_MODEL_PATH` | Ruta al modelo `blade_unet_512.onnx`. Si no, se busca en `apps/desktop/models/` y en la carpeta de la app (`models\`). Sin modelo la app avisa y cose sin segmentar. |
| `NEXUS_SAMPLE_WTG` | Carpeta WTG de ejemplo para las pruebas lentas (por defecto la carpeta `WTG 25` junto al repositorio principal; ver `tests/`). |
| `NEXUS_SAMPLE_SINGLE_STOP` | Carpeta Single Stop de ejemplo (con Excel) para la prueba lenta `tests/test_singlestop_t01.py` (por defecto `Documents\Inspeccion Single stop`). Solo se lee. |

Datos locales del usuario en `%APPDATA%\NEXUS`: `config.json`, `pending.json` (inspecciones
«Listas para subir» y subidas sin terminar; solo rutas, nombres y estado), `thumbs\` (caché de miniaturas; se recorta sola a 500 MB) y `logs\nexus-desktop.log` (registro rotativo,
5 copias de 2 MB, sin tokens, llaves ni contraseñas: es lo que se envía a soporte si algo
falla). Junto a las fotos de la carpeta WTG la app deja
`.ingest_index.json` (ids ya creados y archivos ya subidos), la carpeta
`<WTG>_img_stitched\` con las tiras, `<WTG>_reconstruction.json` y, al terminar el procesado,
`<WTG>_inspeccion_lista.json` (formato 4; se siguen leyendo los formatos 1 a 3: nombre de la turbina, longitud de pala y, por sección,
cara, pala, tira, tamaño, calibración en píxeles de la tira original y fotos con radio, GSD y su origen;
en Single Stop, además, el eje de la pala por foto y el anclaje del radio de cada cara);
todas las rutas son relativas a la carpeta WTG, así que sobrevive a moverla). Con él «Subir» en
el Inicio reconstruye la subida aunque se haya cerrado la app; se valida al cargar y, si falta una
foto o una tira o está dañado, la app lo dice en español sin borrar nada.

exiftool: usar la distribución completa de Windows (`exiftool.exe` + carpeta `exiftool_files`,
p. ej. `EXIF\exiftool-13.42_64`). El `exiftool.exe` suelto de `EXIF\` no funciona.

## Desarrollo

```
py -3.12 -m venv apps/desktop/.venv
apps/desktop/.venv/Scripts/python -m pip install -e "apps/desktop[dev]"
apps/desktop/.venv/Scripts/python -m nexus_desktop
```

`requirements.txt` fija las versiones con las que se probó y empaquetó
(`pip install -r apps/desktop/requirements.txt` para reproducirlas).

Para trabajar contra Supabase local: `npx supabase start` en la raíz del repositorio y
`npx supabase status -o env` da `API_URL` y `PUBLISHABLE_KEY`; ponlos en las variables de
entorno o en `config.json`. El usuario técnico de prueba y su proyecto están en
`supabase/seed.sql`.

### Pruebas

```
apps/desktop/.venv/Scripts/python -m pytest apps/desktop/tests -q
apps/desktop/.venv/Scripts/python -m pytest apps/desktop/tests -q -m slow
```

Las pruebas `slow` usan la carpeta WTG de ejemplo, el modelo ONNX y exiftool reales; se omiten
si faltan (define `NEXUS_EXIFTOOL` para las de exiftool). Las pruebas de interfaz usan una sola
ventana Tk por módulo (`tests/conftest.py`).

## Construir el ejecutable

Requisitos que no están en el repositorio:

- El modelo `blade_unet_512.onnx` copiado a mano en `apps/desktop/models/` (se ignora en git).
  La copia del modelo entrenado está en `EXIF\dataset_blades\blade_unet_512.onnx` de la carpeta
  principal de NEXUS.
- La carpeta de exiftool para Windows (`exiftool.exe` + `exiftool_files`).

```
powershell -ExecutionPolicy Bypass -File apps/desktop/packaging/build.ps1 -ExiftoolDir <carpeta de exiftool>
```

(o define `NEXUS_EXIFTOOL_DIR` en lugar de `-ExiftoolDir`). El script comprueba el modelo y
exiftool (y falla con un mensaje claro si falta algo), genera el icono a partir del logo y
llama a PyInstaller con `packaging/nexus_desktop.spec`. Resultado, en carpeta única y sin
consola:

```
apps/desktop/dist/NEXUS-Importador/
  NEXUS-Importador.exe          (icono NEXUS, versión de config.VERSION)
  _internal/
    nexus_desktop/schema/       esquema del manifiesto v1
    nexus_desktop/ui/assets/    logo
    models/blade_unet_512.onnx
    exiftool/exiftool.exe + exiftool_files/
    onnxruntime/, cv2/, …        bibliotecas
```

Pesa unos 300 MB (sobre todo OpenCV, onnxruntime, exiftool y el modelo). `dist/` y `build/`
se ignoran en git.

## Compilar el instalador

Con [Inno Setup 6](https://jrsoftware.org/isinfo.php) y después de `build.ps1`:

```
"C:\Program Files (x86)\Inno Setup 6\ISCC.exe" apps\desktop\packaging\installer.iss
```

Genera `apps/desktop/dist/installer/NEXUS-Importador-<versión>-instalador.exe` (la versión se
lee del ejecutable). Instalación por usuario, sin administrador, con acceso en el menú Inicio,
icono de escritorio opcional y desinstalador.

### Que el instalador cree `config.json`

`build.ps1` acepta `-SupabaseUrl` y `-PublishableKey` (o las variables de entorno
`NEXUS_SUPABASE_URL` y `NEXUS_PUBLISHABLE_KEY`). Los valida antes de compilar con las mismas
reglas que `config.py` (llave `sb_secret_…` o JWT que no sea de rol `anon`, URL que no sea
`https://` salvo `http://` a `localhost`/`127.0.0.1`/`[::1]` y valores vacíos son un error) y deja
`apps/desktop/build/config.json` (UTF-8 sin BOM, solo esas dos claves; se rechazan llaves con espacios y URLs con usuario:clave@; `build/` está ignorada en
git). `installer.iss` lo empaqueta si existe y lo instala en `%APPDATA%\NEXUS\config.json`.

Forma preferida (variables de entorno: la llave no queda en el historial de PowerShell; es
pública, pero es mejor práctica):

```
$env:NEXUS_SUPABASE_URL = "<URL>"
$env:NEXUS_PUBLISHABLE_KEY = "<llave pública>"
powershell -ExecutionPolicy Bypass -File apps/desktop/packaging/build.ps1 -ExiftoolDir <carpeta de exiftool>
"C:\Program Files (x86)\Inno Setup 6\ISCC.exe" apps\desktop\packaging\installer.iss
```

Alternativa con parámetros: `... build.ps1 -ExiftoolDir <carpeta> -SupabaseUrl <URL> -PublishableKey <llave pública>`.

- **La llave es pública** (la que ya viaja en cualquier cliente web; los permisos los
  imponen las políticas RLS), pero aun así nunca se escribe en el repositorio ni se imprime
  completa en la consola del script. Se obtiene en el panel de Supabase → *Project Settings* →
  *API Keys* → «Publishable key». No uses nunca la «Secret key» ni la `service_role`.
- Sin esos parámetros, `build.ps1` no falla: avisa de que el instalable **no creará
  `config.json`** y habrá que crearlo a mano o recompilar con ellos.
- Si el equipo ya tiene un `config.json` (por ejemplo apuntando a otro proyecto), la
  instalación **no lo cambia** (`onlyifdoesntexist`) y desinstalar tampoco lo borra
  (`uninsneveruninstall`). Para forzar el nuevo, borra `%APPDATA%\NEXUS\config.json` y reinstala, o
  edítalo a mano. El instalador sigue sin pedir administrador y no toca nada más de
  `%APPDATA%\NEXUS`.
- `build.ps1 -ValidateOnly -OutDir <carpeta> …` solo valida y escribe `config.json`, sin compilar.

## Estructura

```
apps/desktop/
  nexus_desktop/
    __main__.py        arranque (python -m nexus_desktop)
    config.py          versión, URL/llave pública, config.json, exiftool y modelo
    domain/            carpeta WTG, EXIF, GSD, medidas, marcado, reconstrucción, posición
    vision/            segmentador U-Net (ONNX) y cosido de tiras
    nexus/             sesión, proyectos y turbinas, TUS, manifiesto v1, orquestador de subida
    storage/           índice local (.ingest_index.json), subidas pendientes e inspección lista (ready.py)
    ui/                ventana, tema NEXUS, etiquetas compartidas (labels.py) y pantallas
    schema/            copia de src/contracts/ingest-manifest.v1.schema.json
  tests/               pytest (rápidas por defecto; -m slow con datos reales)
  packaging/           nexus_desktop.spec, build.ps1, launcher.py, installer.iss
  models/              blade_unet_512.onnx (no versionado)
```

## Single Stop

En Single Stop el rotor se detiene una sola vez, en «Y»: una pala apunta hacia arriba y las otras
dos hacia abajo, inclinadas. El método de siempre (pala vertical, una parada por pala) se llama
ahora **Standard**. La app deja una inspección Single Stop en el mismo estado que una Standard:
12 tiras verticales con la punta arriba, calibración, fotos con radio y GSD y el archivo «lista
para subir». La subida, la jornada del piloto y el cierre de máquina no cambian.

**Método.** En la pantalla de importar hay un selector «Método: Standard / Single Stop» (por
defecto Standard). Lo elige el técnico: el Excel no sirve para reconocerlo, porque la app escribe
uno con las mismas columnas en las carpetas Standard. Si se abre en Single Stop una carpeta que
parece Standard (las tres palas fotografiadas en vertical), la app la rechaza y pide cambiar el
método.

**Tres orígenes.**
- *Carpeta de fotos* (lo normal en campo: el piloto solo tiene las fotos): carpetas
  `A|B|C\LeadingEdge|TrailingEdge|PressureSide|SuctionSide` con las fotos y la foto de
  identificación, sin Excel de la inspección ni archivos de Nexus App. Cada foto aporta lo que
  llevaría su fila del Excel, leído de sus metadatos con exiftool y con la misma lectura que usa el
  Excel de la inspección: GPS (latitud, longitud, altitud), inclinación, alabeo y rumbo de la cámara
  y la distancia del láser a la pala (la real; vacía si la foto no la trae o es 0). Dentro de la cara
  las fotos se ordenan por la hora de captura (con fracciones de segundo si las hay; empates y fotos
  sin hora, por el nombre). La turbina se llama como la carpeta. Leer unas 300 fotos tarda unos
  segundos («Leyendo la carpeta…»). Las fotos sin metadatos legibles, sin GPS, sin rumbo o
  inclinación o sin distancia se cargan igual y se avisan (cuántas y hasta tres nombres); un ángulo que
  falta queda vacío (nunca 0) y la reconstrucción lo interpola con las fotos vecinas. Una foto sin GPS
  tampoco usa su altitud, y si en una cara las altitudes vienen de referencias distintas (GPS y
  relativa al despegue) se queda la mayoritaria y las otras fotos se cargan sin altitud, con aviso. Una foto sin
  distancia del láser se sitúa con la de sus vecinas, pero en ella no se pueden medir tamaños (salvo
  que traiga otra escala que la app sepa usar: distancia de enfoque, o la altura con la cámara
  mirando al suelo), y una cara sin distancia en más de la mitad de sus fotos no se puede unir. La
  carpeta se **rechaza** si ninguna foto trae GPS o si menos de la mitad trae la orientación de la
  cámara (inclinación y rumbo), con el recuento y el modelo de cámara: hay que importar de Nexus
  App o poner en la carpeta el Excel de datos de inspección. Sin exiftool se dice «No se encontró
  exiftool…». Como en la carpeta con Excel, no hay metros a la raíz: se estiman con el recorrido del
  dron.

  **Qué fotos sirven.** Las que traen en sus metadatos (XMP de DJI) la orientación de la cámara y la
  distancia del láser, además del GPS, como las del Matrice 4E. Etiquetas que se aceptan (la primera
  que traiga la foto): inclinación `GimbalPitchDegree` o `CameraPitch`; rumbo `GimbalYawDegree` o, si
  falta, `FlightYawDegree` (el rumbo del dron, no el de la cámara: solo se usa cuando la foto no trae
  el del gimbal); alabeo `GimbalRollDegree` o `CameraRoll`; distancia `LRFTargetDistance` o
  `MeasuredDistanceToBlade`; posición `GPSLatitude`/`GPSLongitude`; altitud `GPSAltitude` o, si
  falta, `RelativeAltitude`; hora `SubSecDateTimeOriginal`, `DateTimeOriginal` (+
  `SubSecTimeOriginal`), `CreateDate` (+ `SubSecTimeDigitized`) o `UTCAtExposure`. El ejemplo T01 que acompaña a las
  pruebas (Zenmuse P1, fotos renombradas) **no** sirve: 283 de sus 288 fotos no traen la orientación
  y ninguna la distancia (el P1 no tiene láser; el `GimbalDegree` de sus notas del fabricante no se
  usa, porque no se sabe qué mide), así que se rechaza como carpeta de fotos y necesita su Excel.
- *Carpeta con Excel*: las mismas carpetas y un único `.xlsx` en la raíz con la hoja «Drone
  Inspection Data - GPS» y sus 13 columnas (por ejemplo, el que escribió el importador al procesar
  la carpeta de fotos: al volver a abrirla se carga por aquí y da la misma inspección). Las fotos
  se emparejan con las filas por nombre de archivo y se ordenan dentro de la cara por el número
  `image<N>` del nombre o, si los nombres no lo llevan, por el orden de las filas (el Excel del
  importador va en orden de captura). Se avisa de las filas sin foto y de las fotos sin fila. El
  Excel no trae los metros a la raíz: se calculan con el recorrido del dron, anclado a la longitud
  de pala que escribe el técnico (la primera y la última foto de la cara marcan raíz y punta), y
  cada cara lo avisa («Posición en la pala estimada con el recorrido del dron»). Mientras la carpeta
  tenga ese Excel manda él: una foto añadida a la carpeta después de procesarla no se recoge (sale
  como «foto sin fila en el Excel» y se omite). Para que entre, borra el Excel del importador
  (`<WTG>_inspection_data.xlsx`) y vuelve a abrir la carpeta, que se leerá de nuevo desde las fotos,
  o vuelve a importarla.
- *Nexus App*: botón «Importar de Nexus App…». Se eligen las carpetas de fotos de la tarjeta (una
  por vuelo), los archivos de resultado de la app (JSON; los que están junto a las fotos se añaden
  solos) y la «Carpeta de destino en la PC». La app **copia** las fotos, sin tocarlas, a
  `<destino>\<turbina>\A|B|C\LE|TE|PS|SS\` con su nombre original, y los JSON a la raíz de esa
  carpeta; desde ahí todo es igual que una carpeta Standard. Una segunda importación de la misma
  turbina reutiliza lo ya copiado y copia solo lo que falta. Si una cara se voló dos veces (vuelo
  reanudado) vale el vuelo más reciente; las fotos de la pasada anterior van a `_descartadas\` y
  no se unen ni se suben. Se rechazan JSON de dos turbinas o dos inspecciones distintas, y se avisa
  con el nombre de cada foto que el JSON menciona y no está en la tarjeta, de cada foto de la
  tarjeta que ningún JSON menciona y de cada foto dudosa (a más de 3 m de su posición planificada
  o con la hora a más de 5 s de la anotada).

**Foto de identificación: obligatoria.** Sin ella no se procesa ni se guarda la inspección como
lista para subir. Se toma la de la subcarpeta `*_ID` (o el JPG suelto de la raíz) o, en Nexus App,
la que anota el JSON; si no aparece, «Elegir foto de identificación…» la copia a `<turbina>_ID\`.
Nunca se usa una foto de pala como foto de identificación.

**Sin marcado.** De importar se pasa directo a procesar. La tira se une como en Standard: con
la foto entera (no se recorta a la pala; solo se quita el borde vacío del lienzo), fusionando las
zonas comunes con rampas e igualando la luminosidad de fotos vecinas (la cámara expone cada foto
por su cuenta). Cada foto se gira lo que pide el eje de la pala visto con su propio rumbo e
inclinación, así la pala queda vertical con la punta arriba también en las fotos tomadas mientras
el dron giraba (LE/TE se vuelan de raíz a punta, PS/SS de punta a raíz). La posición del dron es la
del GPS del EXIF de cada foto (la del Excel o del JSON solo si las fotos no lo traen; si difieren
más de 20 m se avisa). A lo largo de la pala cada foto va donde miraba (posición del dron, rumbo,
inclinación y distancia a la pala), con los límites de paso de Standard. De lado, con el modelo de
segmentación, cada foto se alinea con los bordes de la pala de la anterior (el «ajuste fino»):
el modelo reconoce la pala vertical, así que se aplica a la foto ya girada. La unión que no tiene
bordes claros (máscara vacía o con cielo pegado, pala que llena la foto por los dos lados) se
queda con la posición del vuelo y la cara lo avisa si son la mayoría («ajuste fino no aplicado en
N de M uniones»); sin modelo, o con «Unir sin ajuste fino», todas. Antes de alinear, la app limpia
lo que marca el modelo (se queda con la parte de pala que pasa por el centro de la foto, donde apunta
el láser, y rellena sus huecos) y comprueba que cuadra con la foto: la pala tiene que pasar por el
centro e ir a lo largo de la tira. Si no cuadra (el modelo marcó bosque o torre, o no vio la pala),
esa foto se une solo con la posición del vuelo y la cara lo avisa una vez, por ejemplo «A/SS: en 3
fotos no se reconoció bien la pala; se unen solo con su posición.». No hace falta hacer nada: la tira
y las medidas siguen. Si una de esas fotos queda desplazada de lado en la tira, se puede excluir o
unir la cara sin ajuste fino. Si no sirve ninguna foto de la cara, se une sin ajuste fino y el aviso
lo dice. Las fotos tomadas con el rumbo
a más de 25° del de la cara se avisan por nombre para que puedan excluirse. La escala (mm/px) sale
de los metros a la raíz de las fotos, no de dividir la longitud de pala entre las filas; si las
fotos no llegan a la raíz o a la punta se añaden filas negras hasta incluirlas. Las fotos
originales no se giran ni se reescriben: solo se endereza la tira. Una cara sin datos suficientes
(fotos sin posición, escala incoherente con la geometría, posiciones imposibles) se omite con un
mensaje «No se pudo unir A/LE: …» y el resto sigue.

En Resultados, cada cara Single Stop tiene «Unir sin ajuste fino» / «Unir con ajuste fino» y
«Excluir fotos…» para volver a unir sin las fotos elegidas (las fotos excluidas de la tira se suben
igual). El GSD de cada foto es el del láser del EXIF si lo trae; si no, el de la distancia del vuelo,
que se sube como estimado (confianza baja, «≈» en la verificación).

**Excel de la inspección para Hermes.** El Excel es una **salida** del importador: también se
genera en Single Stop al terminar el procesamiento, en la carpeta de fotos y en la de Nexus App
(`<WTG>_inspection_data.xlsx`, misma hoja y mismas columnas que en Standard, una fila por foto en
orden de captura), con dos diferencias: `MeasuredDistanceToBlade` lleva la distancia real (en
Single Stop se vuela a 9–12 m, así que **no** se sustituyen las distancias mayores a 7 m) y, si
falta la medida, se usa la del plan de vuelo con aviso. Un ángulo (Pitch, Roll, Yaw) que falta deja la celda vacía, no 0;
la subida desde Ajustes avanzados lo sigue enviando como 0, sin escribirlo en el archivo (y envía las
distancias reales tal cual: ver «Carpetas Single Stop» en Ajustes avanzados). Si la carpeta ya tiene un Excel de la
inspección (origen «carpeta con Excel») se usa y se conserva tal cual: no se escribe otro.

**Lo que se vio con el ejemplo real** (T01: 288 fotos de 45 MP, 12 caras, pala de 82 m; prueba
lenta `tests/test_singlestop_t01.py`, que exige a cada cara al menos el 90 % de la pala y a los
bordes de ataque los 82 m con un 2 % de tolerancia):
- Las 12 caras dan tira, vertical, con la punta arriba y en el sentido correcto, con la foto
  entera alrededor de la pala, en unos 4 minutos en total con el modelo (unos 20 s por cara).
- La pala sigue sin escalones de lado en casi todas las uniones (mediana de 1 px entre fotos
  vecinas, antes 17 px). Quedan escalones de unos 10 px en algunas uniones cerca de la raíz, donde
  la pala llena la foto y el modelo no da sus bordes (C/SS, C/PS), y la cara sigue la posición del
  vuelo. En A/TE el modelo pega el cielo a la pala y ninguna unión se alinea: la tira es la del
  vuelo, y se ve bien.
- Al empezar los bordes de salida el dron gira casi sin moverse y la cámara barre la pala: esas
  fotos se colocan donde miraban y se giran con su propio rumbo, y la cara avisa de las que se
  tomaron con el rumbo a más de 25° del de la cara. En B/TE la foto de transición deja una imagen
  doble de la raíz; puede excluirse.
- En los bordes de ataque y salida la pala se ve de canto y se curva un poco hacia la punta;
  parece el pre-curvado de la pala (la unión sigue sus bordes), no un giro mal calculado.
- Todas las caras cubren más del 97 % de los 82 m (las LE, 81,4–81,9 m). La cámara ajusta la
  exposición en cada foto (en B/TE el ISO va de 140 a 400; en A/SS, de 800 a 1600); se iguala con la
  zona común de cada par de fotos y no se ven bandas.
- Las coordenadas del Excel de ejemplo están desplazadas respecto al EXIF (anonimizadas, hasta
  unos 730 km): se usan las del GPS de las fotos y se avisa una vez.

### Radio y medidas sobre la pala (desde la versión 0.4.0)

En Single Stop la pala sale inclinada en las fotos (en las palas que apuntan hacia abajo, casi
horizontal en LE/TE y casi invertida en PS/SS). Las fotos **no se giran**: el portal calcula el radio
y las medidas de un daño sobre el plano de la pala a partir de unos datos que envía la app.

**Qué se envía por foto.** Además del radio y el GSD de siempre, cada foto Single Stop lleva:
- la dirección de la pala en la foto, de la raíz a la punta (`axis_image_deg`; 0° = hacia arriba);
- el ángulo entre la cámara y la pala (`axis_view_deg`; 90° = la cámara mira la pala de frente);
- la focal en píxeles de la foto original (`focal_px`);
- la fiabilidad de su eje (`axis_confidence`) y la del radio de su cara (`radius_confidence`).

La inspección se marca con el método (`standard` o `single_stop`). En Standard no se envía nada
nuevo y el portal mide como siempre. Los tres datos del eje van juntos o no van: una foto sin ellos
se mide en el portal con la fórmula de siempre.

**Radio confirmado, con una referencia o estimado.** Cada cara muestra en la verificación cómo se
obtuvo su radio:
- *Radio confirmado*: el técnico confirmó la raíz y la punta sobre la tira. El radio de cada foto se
  ancla en las dos y no depende de la escala del GPS.
- *Radio con una referencia*: solo se confirmó una de las dos. El radio se ancla en esa y la escala
  sale de la geometría del vuelo.
- *Radio estimado*: no se confirmó ninguna. El radio sale del recorrido del dron. Al «Terminar», la
  app avisa de cuántas caras tienen el radio estimado; se pueden subir igual.

Una foto excluida de la tira no se ancla: conserva el radio del recorrido del dron y se sube siempre
como radio estimado (`radius_confidence = "low"`), aunque su cara tenga el radio confirmado.

**Medida poco fiable.** Una cara avisa «N fotos con la cámara a más de 15° de la perpendicular a la
pala: medidas poco fiables en ellas» cuando hay fotos tomadas de lado (por ejemplo, mientras el dron
giraba): esas fotos se miden igual, pero se suben con la fiabilidad de su eje baja
(`axis_confidence`). Lo mismo las fotos sin eje (una cara en la que no se pudo calcular el eje de la
pala, o un archivo de la 0.3.0 o anterior): el portal las mide con la fórmula de siempre y se suben
con la fiabilidad de su eje baja. «Resolución menor de 1 px/mm en N fotos» es solo un aviso en el
importador: las fotos se miden y se suben igual.

**Cómo se colocan la raíz y la punta.** En la verificación, bajo cada cara, «Ajustar raíz y punta…»
abre la tira en dos zonas, la de la punta y la de la raíz, a tamaño real:
1. Haz clic donde termina la pala (la punta) y donde empieza (la raíz). La línea queda colocada.
2. Una línea **discontinua** es solo una propuesta: la estimada con el vuelo, la deducida de la otra
   línea o la punta que propone el modelo de segmentación. Si está bien, pulsa «Usar esta línea»; si
   no, haz clic en el sitio correcto.
3. Pulsa «Confirmar raíz y punta», «Confirmar solo la raíz» o «Confirmar solo la punta».

Si las dos líneas no cuadran con la longitud de pala (por ejemplo, invertidas, o con una sola línea
la otra quedaría muy fuera de la tira), la app lo rechaza con un mensaje y no cambia nada. Ajustar
otra vez siempre parte de la cara tal como se procesó.

**Archivos «lista para subir».** Esta versión guarda el archivo en el formato 4. **El importador
0.3.0 o anterior no puede abrir un archivo hecho con esta versión.** Un archivo hecho con 0.3.0 o
anterior sí se abre, pero sus caras no traen el eje por foto: se suben con «radio estimado» y la
medida poco fiable (`radius_confidence` y `axis_confidence` en «low»), y no se pueden ajustar
(«Ajustar raíz y punta…» queda desactivado). Para ajustarlas hay que volver a procesar la
inspección. Al abrir cualquier archivo, si una cara dice tener más confianza en el radio de la que
permiten sus líneas confirmadas (las dos, «confirmado»; una, «con una referencia»; ninguna,
«estimado»), se rebaja a esa.

**Comprobación con T01** (pruebas lentas de `tests/test_singlestop_t01.py`, sin confirmar raíz ni
punta):
- Un mismo punto visto en dos fotos consecutivas de LE da el mismo radio, con 5 cm de diferencia como
  mucho.
- El ancho de la pala frente al radio coincide entre palas (A/SS frente a B/SS: 5,9 %) cuando el
  láser da en el centro de la pala. En B/PS, donde el láser da cerca de un borde de la pala, el ancho
  sale un 11,7 % más estrecho que en B/SS (ver «Límites conocidos»).
- El modelo de segmentación marca a veces el suelo o la torre como pala cuando se fotografía la pala
  desde arriba (sobre todo A/PS y C/SS). Con la limpieza y la comprobación de la máscara, la prueba de
  anchos mide 21 de 24 fotos en A/PS y 12 de 24 en C/SS (en 8 fotos de C/SS el modelo no ve la pala).
  Esto no afecta a las medidas del portal.

## Ajustes avanzados: Hermes

Módulo opcional para subir las secuencias de una turbina a Hermes (SGRE, API Data Import v2).
Está oculto: en el Inicio, el enlace discreto «Ajustes avanzados» (abajo a la derecha) pide una
verificación de acceso.

**Flujo**
1. *Verificación de acceso* (usuario y contraseña de acceso avanzado). Mensaje genérico
   «Credenciales no válidas»; 3 fallos seguidos bloquean 30 s, luego 60 s, 120 s… (en memoria).
   Nada de lo tecleado se registra ni se guarda. El acceso se cierra al volver al Inicio o cerrar la app.
2. *Iniciar sesión en Hermes* con el correo y la contraseña que asigna Hermes. El token vive solo
   en memoria y se renueva si vence. «Recordar correo» guarda únicamente el correo
   (`%APPDATA%\NEXUS\hermes.json`); nunca la contraseña ni el token.
3. *Subir a Hermes*: carpeta del WTG (palas A/B/C × LE/TE/PS/SS), «ID de inspección (SGRE)»
   (obligatorio, entero positivo, sin valor por defecto) y nombre de turbina (propuesto desde la
   carpeta; solo letras, dígitos, guion y guion bajo). La vista previa muestra por secuencia el
   número de imágenes y la telemetría que se enviará (lat, lon, alt, pitch, roll, yaw, distancia),
   leída del EXIF de la primera imagen. El **método** (Standard / Single Stop) se elige en el
   selector «Método:» bajo la carpeta, como en Importar; sin método elegido no hay vista previa ni
   subida (ver «Carpetas Single Stop»).

**Reglas importantes**
- Distancia al aguijón: el valor real del láser se conserva si es válido (0 < d <= 7 m; también 3.1 a 3.9 m). Si la telemetría llega sin blindar y falta, es 0 o es mayor a 7 m, la secuencia queda
  BLOQUEADA (se muestra el valor original); se corrige a mano o, con la casilla explícita
  «Sustituir por 4.5 m» (desmarcada por defecto), se sustituye y queda en el registro con el valor
  original. Nunca se inventa en silencio. GPS 0,0 o fuera de rango también bloquea.
- La turbina solo se marca «completa» si TODAS las secuencias y todas sus imágenes subieron bien
  (sin bloqueadas, omitidas ni canceladas). Si no, se avisa y se ofrece «Completar turbina…» a mano.
- Hermes sobrescribe una secuencia ya existente (borra sus imágenes): «Reintentar lo fallido» solo
  reenvía lo pendiente y «Volver a subir todo…» pide confirmación.
- El primer envío de metadatos sirve de sonda: si la turbina o la inspección están mal, falla ahí
  con «La turbina "X" no existe en la inspección N según Hermes (HTTP …)», antes de subir imágenes.
- Reintentos con retroceso (2 s, 4 s) solo para 5xx, 408, 429, timeout y red; nunca para 4xx.

**Carpetas Single Stop**
- Hermes acepta las distancias reales de Single Stop (se vuela a 9–12 m). En una carpeta Single Stop
  la distancia vale si es un número finito con 0 < d <= 30 m: se envía tal cual, no bloquea la
  secuencia y **nunca** se reescribe en el Excel. Falta, 0, no finita o mayor a 30 m: la secuencia
  queda bloqueada y se corrige a mano (hasta 30 m); la corrección se escribe en el Excel como en
  Standard, solo en las celdas no válidas. **No hay sustitución** (la casilla «Sustituir por 4.5 m»
  queda desactivada) ni valores aleatorios, ni en el archivo ni en lo enviado.
- Sin Excel en la carpeta, la vista previa escribe el Excel **Single Stop** (distancias reales,
  celdas vacías para los ángulos que faltan), nunca el de Standard. Si la inspección no se puede leer
  (p. ej. fotos sin orientación) se muestra el motivo y no se escribe nada.
- Un ángulo vacío en el Excel Single Stop se envía como 0 y la celda sigue vacía. El InspectionId se
  sincroniza igual que en Standard.
- El método **lo elige el técnico** en el selector «Método: Standard / Single Stop»; no se adivina.
  Se preselecciona (con el motivo al lado, p. ej. «(según el archivo «lista para subir» de la
  carpeta)») solo si ya está guardado, en este orden:
  1. el procesamiento que la app acaba de hacer con esa misma carpeta;
  2. el archivo «lista para subir» (`{WTG}_inspeccion_lista.json`, guarda el método);
  3. `_single_stop.json` (importación de Nexus App) o el resumen `{WTG}_reconstruction.json` si
     registra el método (solo el de Single Stop lo hace).

  En una carpeta que esta app nunca procesó no hay nada elegido: «Vista previa» y «Subir» quedan
  desactivados y se pide elegir el método. Si las filas del Excel o los metadatos de las fotos se
  pueden leer, se muestra una pista con la regla geométrica de la importación («parece Standard» si
  las tres palas se fotografiaron en vertical, si no «parece Single Stop»); la pista nunca elige, y si
  la lectura falla no hay pista. Cambiar el método a mano siempre se puede: vale para la próxima
  vista previa, descarta la ya calculada con el otro método y no escribe nada en el Excel.
- Una foto Single Stop sin altitud (su altitud usaba otra referencia, GPS o relativa al despegue, que
  el resto de la cara) o sin GPS bloquea su secuencia, y el motivo lo dice: hay que sacar esa foto de
  la carpeta de la cara (o volver a tomarla) y repetir la vista previa; la pantalla no corrige la
  altitud a mano y, si no, la secuencia se omite al subir.
- Si todas las distancias de un Excel Single Stop están entre 4 y 5 m (la huella de un Excel ya
  sustituido por una versión anterior de esta pantalla), la vista previa avisa de que parecen
  sustituidas, no medidas, y de que conviene volver a procesar la carpeta. Solo es un aviso.
- Las carpetas Standard siguen exactamente igual (7 m, blindado, «Sustituir por 4.5 m»).

**Excel de datos de inspección (`{WTG}_inspection_data.xlsx`)**
- Antes el Importador NO lo generaba. Ahora se crea automáticamente al terminar el procesamiento de
  cada WTG, en la carpeta de esa turbina (p. ej. `WTG79_inspection_data.xlsx`), y se regenera al
  reprocesar (temporal + renombrar: nunca queda un archivo parcial). Si no se puede escribir (por
  ejemplo, está abierto en Excel) el procesamiento sigue y el registro avisa el motivo y qué hacer.
- Formato (`nexus_desktop/hermes/excel.py`): hoja «Drone Inspection Data - GPS», una fila por imagen,
  columnas InspectionId, TurbineName, BladePosition, BladeSide, ImageFilePath, GpsLatitude,
  GpsLongitude, GpsAltitude, Pitch, Roll, Yaw, SequenceDirection, MeasuredDistanceToBlade. Lados con
  nombre largo, rutas con «/», RootToTip para LE/TE y TipToRoot para PS/SS.
- MeasuredDistanceToBlade está «blindada», como en el importador legado: Hermes falla con valores
  vacíos o fuera de rango y el Mavic 3E no tiene láser (reporta LRFStatus Normal con distancia 0). Si
  LRFTargetDistance falta/está vacío, es 0 o es MAYOR a 7 m, se escribe un valor aleatorio uniforme en
  [4.0, 5.0] m con 3 decimales; los valores reales > 0 y <= 7 m (p. ej. 3.1 a 3.9 m) se respetan. **Esos valores NO son mediciones reales.** Cada sustitución queda en el
  registro (foto, valor original y valor usado) con un resumen «N de M distancias sustituidas»; en la
  vista previa del launcher las secuencias que dependen de valores sustituidos muestran una
  advertencia con el conteo. El blindado está activado por defecto (`shield=False` en
  `hermes/excel.py` lo desactiva: entonces se conserva el valor real y la celda queda vacía si falta).
  La regla de validez (0 < d <= 7 m) y la corrección manual del launcher siguen vigentes (aplican,
  p. ej., a un Excel generado con el blindado desactivado).
- InspectionId queda vacío mientras no se conozca. Al hacer «Vista previa» en el launcher se guarda el
  ID ingresado para esa carpeta (`hermes.json`) y, ANTES de subir, el Excel de la carpeta del WTG se
  ACTUALIZA EN SITIO: solo la columna InspectionId de todas las filas (escritura atómica; no se
  regenera, así los aleatorios del blindado son exactamente los enviados a la API). Si el Excel no
  existe se genera con ese ID. El log dice «Excel actualizado con InspectionId N (K filas)». Si el
  archivo está abierto en Excel se muestra el error con la opción de reintentar y no se sube con un
  Excel sin actualizar. El launcher toma la telemetría de cada secuencia de ese Excel (primera
  imagen); las distancias corregidas a mano también se escriben en el Excel antes de subir. Cambiar
  el ID o la turbina exige repetir la vista previa (vuelve a actualizar la columna).

**Registros**: el panel muestra niveles (info, éxito, aviso, error) con marca de hora, filtro,
«Copiar log» y «Guardar log…». Cada sesión escribe `%APPDATA%\NEXUS\logs\hermes-AAAAMMDD-HHMMSS.log`
con método, URL, código, cabeceras relevantes, cuerpo completo de la respuesta (hasta 64 KB) y el
JSON de metadatos enviado. Authorization, contraseñas y tokens se ocultan (por patrón y por valor).
La clasificación de errores (tabla de casos) está en `nexus_desktop/hermes/errors.py`.

**Límites de la compuerta (honestidad)**: es una compuerta DISUASORIA, no seguridad fuerte. La app
es distribuible: quien extraiga el ejecutable puede leer el código y saltarse la verificación. Solo
evita que el correo y la contraseña estén en claro en el código o el repositorio (se guarda un
PBKDF2-HMAC-SHA256 con 600 000 iteraciones). Los códigos de error reales de Hermes no están
documentados: la clasificación usa código HTTP y palabras clave del cuerpo, y el registro conserva
la respuesta íntegra para afinarla. No se ha probado contra Hermes real.

## Contrato con la plataforma

- **Sesión**: Supabase Auth con correo y contraseña del técnico, solo al subir (la app abre en
  el Inicio sin sesión: «Sin conexión»); el token se renueva si vence en menos de 5 minutos,
  antes de cada subida. Si se pierde durante la subida, la app vuelve al login y después a la
  subida sin perder lo hecho.
- **Proyectos y turbinas**: solo los asignados al técnico (los filtra RLS): `projects`,
  `project_sites`, `assets` y el estado de su `inspections`.
- **Inspección**: si no existe, la app inserta la fila (`kind = wind_blade`,
  `status = captured`); una inspección aprobada no se modifica.
- **Archivos**: TUS reanudable (fragmentos de 6 MB) al bucket `inspection-media`, en
  `{org}/{proyecto}/{inspección}/captures/{id}/…` (original, preview y miniatura) y
  `…/mosaics/{id}/strip-{sha8}.webp` (tiras, lado mayor ≤ 8000 px; `sha8` = 8 primeros
  caracteres de la huella SHA-256 de la tira de origen, la misma que guarda el índice local).
  Las tiras ya subidas con la ruta antigua `strip.webp` no se tocan.
  - **Caché de 6 meses**: los objetos se suben con `cacheControl: 15552000` (180 días, en
    segundos; Storage lo guarda como `max-age`) para reducir el egress. Es seguro porque las
    rutas de fotos llevan UUID inmutables y las tiras llevan la huella en el nombre: mismo
    contenido, misma ruta (no se reenvía); contenido distinto, ruta nueva.
  - **Objetos huérfanos**: al reprocesar una tira, la nueva sube a una ruta nueva, el manifiesto
    actualiza `mosaics.path` (`ingest_manifest` hace upsert por id) y el objeto anterior queda
    huérfano en Storage. La app nunca borra nada del servidor; el borrado de la inspección
    limpia por prefijo.
- **Manifiesto**: un manifiesto v1 por pala (`captures[]`, `mosaics[]` con `calibration`),
  validado contra `schema/ingest-manifest.v1.schema.json` antes de enviarlo con la RPC
  `ingest_manifest`, que deja la inspección en revisión (`in_review`). La foto `_ID` va en el
  primero y fija `inspection.id_capture_id`.
- **Posición de la turbina**: de la foto `_ID` (láser `lrf_target` si es válido; si no, GPS del
  dron) en `inspections.asset_lat/asset_lon/asset_position_source`.
- **Idempotencia**: `.ingest_index.json` guarda los ids por `sha256` y lo ya subido; repetir la
  subida no vuelve a subir nada y `ingest_manifest` responde 0 insertados. Una tira reprocesada
  (mismo nombre, otro contenido) sí se reenvía: el índice guarda la huella de cada tira subida.
  Los ids del índice deben ser UUID; si no, el índice se respalda y se empieza uno nuevo. Una
  prueba verifica que la copia del esquema coincide con `src/contracts/`.
- **Errores terminales de subida**: `inspection_deleting` (la inspección se está eliminando en
  NEXUS; el manifiesto lo rechaza `ingest_manifest`) y un 403 de Storage por política de seguridad
  (row-level security) al subir archivos se muestran en español, sin «Reintentar»: la carpeta queda
  «Bloqueada» en el Inicio (solo «Quitar de la lista») y no se borra nada del técnico; un fallo de
  red sí admite reintento.
- La versión de la app (`config.VERSION`) va en `manifest.app.version` y en el ejecutable.

## Límites conocidos

- **GSD (mm/px) de cada foto: medido o estimado.** El GSD sale de la distancia del láser del dron
  (`LRFTargetDistance`). En una inspección típica (WTG 25: 212 fotos) el láser no encuentra blanco
  (`LRFStatus=TooFar`, distancia 0) en cerca de una de cada cuatro fotos, sobre todo en la punta de
  la pala (a más de 30 m de la raíz) y en las caras de canto (LE/TE), y a veces mide el fondo
  (456 m) en vez de la pala; ese GSD se descarta por estar fuera de 0,01–100 mm/px. Como la cámara
  apunta de frente (gimbal ≈ 0°), la altura de vuelo tampoco sirve de respaldo. Sin GSD la foto no
  tendría escala ni mediciones en el visor. Por eso `domain/gsd_fill.py` estima el GSD de esas fotos
  (nunca toca uno medido): en el **interior** de la cara (hay fotos medidas a ambos lados) interpola
  por altitud entre las dos vecinas más cercanas (error medio 3,5 % con 1 foto oculta, 4,4 % con 3 y
  4,4 % con 5 seguidas, máximos de 23-28 %: lo mide la prueba lenta
  `test_wtg25_real_exif_fill_matches_the_investigation` ocultando fotos reales de WTG 25); en el
  **extremo** (típicamente la punta, sin vecina por un lado) promedia el GSD de la vecina más
  cercana con el que implica la escala de la tira (calibración punta/raíz); su error (≈ 8,7 % medio,
  41 % máx.) es una **medición puntual de la investigación**, no la cubre ninguna prueba. Si no hay vecinas ni tira queda sin GSD.
  No se usa una vecina a más de 10 fotos ni 30 m de altitud, ni un GSD medido que difiera más de 3×
  de la mediana de la cara. Lo estimado se sube con `gsd.source = "mosaic_calibration"` y
  `confidence = "low"`; en el portal el visor lo muestra como «escala estimada». En la
  verificación se ve como «≈1,12» (medido: «1,12»; sin escala: «—») y cada sección indica cuántas
  fotos tienen escala estimada o ninguna. Las mediciones sobre una foto estimada son aproximadas.
- **Single Stop: las medidas son exactas cerca del centro de la foto.** La escala de cada foto sale
  de la distancia que mide el láser en su centro, y el portal mide sobre un plano que pasa por ese
  punto y mira a la cámara, no sobre la superficie real de la pala. Cerca del centro de la foto las
  medidas son exactas. En las fotos donde el centro cae cerca de un borde de la pala, los anchos
  pueden salir desviados en torno a un 10–15 % (medido en T01, cara de presión de la pala B: 11,7 %).
  **Para la medida que importa, centra el daño en la foto.** Si la superficie está girada respecto a
  ese plano, el ancho sale algo corto (como en Standard).
- **Single Stop: archivos de versiones anteriores.** Un archivo «lista para subir» de la versión
  0.4.0 (formato 4) no se abre con el importador 0.3.0 o anterior. Las caras de un archivo anterior
  se suben con «radio estimado» y la medida poco fiable, y no se pueden ajustar sin volver a procesar.
- **Paso entre fotos al coser sin láser.** El cosedor usa 4,5 m de distancia por defecto cuando la
  foto no tiene láser; en la punta eso da un error medio de −9,4 % en el paso entre fotos (medición puntual de la investigación). No se ha
  cambiado (mejora posible aparte: usar el GSD estimado).

- **Palas con la punta arriba.** La reconstrucción, los radios y la calibración suponen que la
  punta está más alta que la raíz. Si las marcas dicen lo contrario (la foto de la punta está más
  baja que la de la raíz) la app muestra un aviso en Resultados, pero no corrige nada: una pala
  apuntando hacia abajo da radios invertidos. Soportarlas queda pendiente de una decisión de
  producto.
- **Las marcas no se guardan.** La punta y la raíz marcadas viven solo en memoria: si la app se
  cierra antes de procesar, hay que volver a marcar. Lo ya subido sí se conserva (índice local) y
  la subida se reanuda sin duplicar.
- **La app escribe dentro de la carpeta WTG**: `<WTG>_img_stitched\` (las tiras),
  `<WTG>_reconstruction.json` (radios, GSD, calibración y cuerda tal como se procesaron: en Single
  Stop no cambia al confirmar la raíz y la punta, y la app no lo vuelve a leer),
  `<WTG>_inspeccion_lista.json` (lo necesario para subir más tarde, con el radio anclado) y
  `.ingest_index.json`. Nunca
  borra fotos; reprocesar sobrescribe las tiras y el JSON.
