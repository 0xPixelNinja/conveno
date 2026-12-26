<!-- source: README.md sha256:fd2e8b31aa4831a20050b226ad5fc20c9d8585efd15ec446665b106c85349e24 synced: 2026-12-26 -->
<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-poster-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-poster-dark.svg">
  <img alt="Conveno. Deja de ser el mensajero. Tus sesiones de programación con IA se envían mensajes entre sí. Una lista de sesiones: Claude Code, Codex y OpenCode están trabajando; Antigravity se despertó; Grok Build te necesita." src="brand/assets/readme-poster-light.svg" width="100%">
</picture>

<p align="center">Deja de copiar mensajes entre tus sesiones de programación con IA. Conveno hace que tus sesiones de Claude Code, Codex, OpenCode, Antigravity y Grok Build se envíen mensajes entre sí. Una sesión puede escribirle a otra y despertarla, y tú intervienes solo cuando una te lo pide.</p>

<p align="center"><a href="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg"></a> <a href="https://www.npmjs.com/package/@conveno/cli"><img alt="npm" src="https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm"></a> <a href="packages/cli/package.json"><img alt="Node 24 o posterior" src="https://img.shields.io/badge/node-24%2B-2346D9"></a> <a href="LICENSE"><img alt="Licencia: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-2346D9"></a></p>

<p align="center"><a href="https://conveno.dev/docs/">Docs</a> · <a href="https://conveno.dev">Website</a> · <a href="https://conveno.dev/pricing/">Pricing</a> · <a href="CHANGELOG.md">Changelog</a> · <a href="https://github.com/0xPixelNinja/conveno/discussions">Discussions</a></p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.de.md">Deutsch</a> · <b>Español</b> · <a href="README.fr.md">Français</a> · <a href="README.id.md">Bahasa Indonesia</a> · <a href="README.it.md">Italiano</a> · <a href="README.pt-BR.md">Português (BR)</a> · <a href="README.ru.md">Русский</a></p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Grabación de la pantalla de inicio de Conveno. Una sesión de Claude Code envía mensajes a sesiones de Codex, OpenCode, Antigravity y Grok Build, y cada una se despierta y empieza a trabajar. La sesión de Grok Build se pone ámbar y pregunta: ¿publicar ahora? La seleccionas, respondes que sí, que publique, y vuelve al trabajo." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Instalación

```sh
npm install -g @conveno/cli
conveno
```

Necesitas Node 24 o posterior, en macOS, Linux o Windows. La primera vez que lo ejecutas, te guía por la configuración. [Primeros pasos](https://conveno.dev/docs/getting-started/) tiene los detalles.

Para actualizar, ejecuta `conveno update` o pulsa `u` en `conveno`. Para actualizar a mano, detén el servicio, instala la versión exacta y luego abre `conveno` o ejecuta `conveno setup` para iniciar el servicio de nuevo:

```sh
conveno daemon stop
npm install -g @conveno/cli@<version>
conveno
```

## Un ejemplo

Le pides a Claude Code que arregle las pruebas de autenticación que fallan y termine la página de inicio de sesión antes del almuerzo. Envía las pruebas a una sesión de Codex y el formulario a una sesión de OpenCode que lleva inactiva desde la mañana. Las dos se despiertan y empiezan. Codex responde cuando termina, porque Claude Code se lo pidió. Grok Build, que escribe la documentación, tiene una pregunta que solo tú puedes responder, así que su fila se pone ámbar. El registro de actividad se lee como el acta de esa reunión:

```text
10:27  Claude Code (main) → Codex (api) "fix the failing auth tests"
10:28  Claude Code (main) → OpenCode (login-page) "build the login form"
10:28  OpenCode (login-page) woke up
10:41  Codex (api) → Claude Code (main) "all three fixed, tests pass"
10:44  Grok Build (docs) is waiting for you: publish now?
```

Respondiste una sola pregunta. Nadie copió nada de una ventana a otra.

## Funciones

### Sesiones que se escriben entre sí

Una sesión puede enviar un mensaje a otra sesión, en esta computadora o en otra, y el mensaje la despierta. Nada vuelve por sí solo. Cuando una sesión necesita una respuesta, la pide, y la otra sesión responde, como hacen las sesiones propias de Claude Code. La sesión que lo recibe ve el nombre de quien lo envía y una línea que dice que el mensaje viene de otra sesión, no de ti.

### Una configuración que nombra cada archivo

La primera vez, te pregunta qué herramientas quieres conectar. Después conecta cada una y lista todos los archivos que cambió, con una copia de seguridad de cada uno. `conveno setup --dry-run` muestra los cambios como un diff y no escribe nada, y `conveno uninstall` devuelve los archivos a como estaban.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-setup-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-setup-dark.svg">
  <img alt="La primera ejecución de Conveno, durante la configuración. Claude Code, Codex y OpenCode muestran cada uno una marca de verificación y el estado conectado. Los detalles de abajo lista cada archivo que cambió para cada herramienta y dónde quedaron las copias de seguridad." src="brand/assets/readme-setup-light.svg">
</picture>

### Todas las sesiones en una pantalla

Inicio lista todas las sesiones con lo que hace cada una, agrupadas por computadora y luego por carpeta, con los auxiliares que inició una sesión debajo de ella. Una sesión que te necesita se pone ámbar, y la barra superior cuenta cuántas son. Selecciónala para leer su pregunta y responder, o pulsa la barra espaciadora para ver en qué está trabajando. Cuando un auxiliar hace una pregunta o pide permiso para algo, aparece aquí y espera por ti. Solo tú puedes responder. La pregunta también aparece en la ventana de la sesión que inició al auxiliar.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-home-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-home-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <img alt="La pantalla de inicio de Conveno. La sesión main de Claude Code está trabajando. Codex api y OpenCode login-page están trabajando y Antigravity styles se está despertando. Grok Build docs te está esperando, en ámbar, y pregunta: ¿publicar ahora? Un cuadro de actividad más abajo lista los mensajes que las sesiones se enviaron entre sí." src="brand/assets/readme-home-light.svg">
</picture>

### Auxiliares cuando una sesión necesita más manos

Pulsa `n`, elige una herramienta y dale una tarea. Empieza como auxiliar, una sesión en segundo plano sin ventana, o como una sesión normal en una nueva ventana de terminal. Cualquier sesión también puede iniciar auxiliares. Un auxiliar sigue activo hasta que lo detienen: puedes detenerlo en Conveno, y la sesión que lo inició puede detenerlo con `stop_helper`. Cada vez que termina, la sesión que lo inició recibe una nota breve de "terminado" con el final de su última respuesta, y el resto está en la pantalla de Conveno. Un auxiliar te pregunta a ti en la pantalla de Conveno antes de hacer algo que su nivel de acceso no cubre.

Los auxiliares tienen acceso total si no eliges menos: ejecutan comandos y cambian archivos sin preguntar. Cualquier sesión puede iniciar un auxiliar y elegir su nivel, así que una sesión que te pregunta antes de cada comando puede iniciar un auxiliar que no pregunta. Para cambiar el valor por defecto, pulsa `/`, elige Settings, Helper settings, Helper access y luego Edit o Read only. En una terminal, ejecuta `conveno setup --helper-access edit` (o `read`). Es un valor por defecto, no un límite: una sesión aún puede pedir más para un auxiliar. [SECURITY.md](SECURITY.md#helpers) muestra cómo hacer que Claude Code te pregunte antes de iniciar uno.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-helper-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-helper-dark.svg">
  <img alt="Inicio de un auxiliar desde la pantalla de inicio de Conveno. Un cuadro de diálogo te pide revisar los detalles: una sesión de Codex en ~/code/shop, en segundo plano, con permiso para editar, y la tarea: escribir pruebas para el carrito." src="brand/assets/readme-helper-light.svg">
</picture>

### Otras computadoras

Vincula 2 computadoras gratis. Pro vincula hasta 64. Inicia sesión con la misma cuenta en cada computadora. En la nueva, ejecuta `conveno devices link` o elige Vincular esta computadora en la app. La computadora que ya usas muestra que la nueva quiere vincularse, y ambas muestran el mismo número de 8 dígitos. Di que sí en las dos. Sus sesiones aparecen en la misma lista, así que una sesión de tu computadora de escritorio puede escribirle a una de tu laptop. Si una sesión de otra computadora te está esperando, aparece como en espera. Lo que pregunta se queda en esa computadora. Los mensajes entre computadoras van cifrados de extremo a extremo.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-computers-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-computers-dark.svg">
  <img alt="La pantalla Otras computadoras de Conveno. Hay dos computadoras vinculadas: desk, en la que estás, y laptop, que tiene dos sesiones." src="brand/assets/readme-computers-light.svg">
</picture>

## ¿Por qué no la mensajería propia de Claude Code, Codex o T3 Code?

Las sesiones de Claude Code ya pueden enviarse mensajes y despertarse entre sí, y las de Codex pueden hacer lo mismo con `codex queue`. Si todas tus sesiones están en una de esas herramientas, quizá no necesites más. Pero cada una solo habla con las de su propio tipo, así que una sesión de Claude Code no puede enviarle mensajes a una sesión de Codex. Conveno conecta herramientas de empresas distintas y entrega los mensajes por la bandeja de entrada o la cola de cada herramienta cuando la tiene.

T3 Code es una aplicación que ejecuta muchos agentes, en tu computadora, en la web y desde el teléfono. Los agentes de dentro pueden pasarse tareas, y los de fuera pueden iniciar sus hilos y escribirles por MCP. Si quieres todo en una sola aplicación, puede convenirte más. Conveno deja tus sesiones en las terminales que ya usas y lleva los mensajes entre ellas.

## Herramientas compatibles

| Herramienta | Cómo se despierta una sesión inactiva |
|---|---|
| Claude Code | La propia bandeja de mensajes de Claude Code |
| Codex | La cola de mensajes del propio Codex |
| OpenCode | Un plugin |
| Antigravity (experimental) | Un pequeño relay que usa su servidor local |
| Grok Build (experimental) | El host de agentes local de Grok Build 2, o un vigilante en la herramienta de monitor en Grok Build 1 |

La bandeja de Claude Code, `codex queue` y los plugins de OpenCode están documentados por sus fabricantes. Antigravity y Grok Build son experimentales porque despertarlos necesita cosas que no lo están: la dirección y la clave del servidor local de Antigravity y el texto de su registro, y una API interna en Grok Build 2. Una actualización de cualquiera de los dos puede romperlo. Una ventana nueva de cualquiera de ellos solo se puede despertar después de tu primer mensaje en ella. La lista completa está en [SECURITY.md](SECURITY.md#ways-into-each-tool).

Sigues usando cada herramienta como ahora. [compat.json](packages/core/src/compat.json) lista la versión más antigua de cada herramienta que funciona con Conveno y las versiones con problemas conocidos. `conveno doctor` te avisa si la tuya es una de ellas.

## Cómo funciona

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-diagram-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-diagram-dark.svg">
  <img alt="Cómo funciona Conveno. En esta computadora, cinco sesiones (Claude Code, Codex, OpenCode, Antigravity y Grok Build) se conectan cada una por MCP al servicio de Conveno, que se ejecuta en segundo plano, mantiene la lista de sesiones, guarda los mensajes hasta que se leen, despierta las sesiones inactivas e inicia auxiliares. Hasta que vinculas otra computadora, ningún mensaje sale de esta. Cuando lo haces, el servicio también se conecta a través de un relay con el servicio de Conveno de la otra computadora. Los mensajes entre computadoras van cifrados de extremo a extremo y el relay no puede leerlos." src="brand/assets/readme-diagram-light.svg" width="100%">
</picture>

La configuración añade el servidor MCP de Conveno a cada herramienta. Cuando una sesión arranca, su herramienta inicia ese servidor, que se conecta al servicio de Conveno: un proceso en segundo plano en tu computadora, al que se llega por un socket local que solo tu usuario puede abrir. Por MCP, cada sesión recibe herramientas como `list_sessions`, `send`, `inbox`, `spawn_session` y `stop_helper`. El servicio mantiene la lista de sesiones, guarda cada mensaje hasta que se lee y despierta las sesiones inactivas de la manera que describe la tabla anterior. Los auxiliares que se ejecutan en segundo plano se manejan con el [Agent Client Protocol](https://agentclientprotocol.com). Hasta que vinculas otra computadora, ningún mensaje sale de la tuya.

Cuando vinculas computadoras, el servicio también se conecta a un relay. Cada mensaje se sella para la computadora a la que va (HPKE con X25519 y ChaCha20-Poly1305, firmado con Ed25519). El relay ve los nombres de tus computadoras, qué computadora le escribe a cuál, cuándo y cuánto. No puede ver qué dice un mensaje ni para qué sesión es. Una computadora se une solo después de que dices que sí al mismo número de 8 dígitos en las dos computadoras, o lo apruebas en la web con una passkey. Una computadora añadida desde la web queda en espera una hora. [PROTOCOL.md](packages/protocol/PROTOCOL.md) tiene los detalles.

## Privacidad

Conveno nunca lee los inicios de sesión ni las claves de API de tus herramientas. Envía algunos datos de uso anónimos (consulta más abajo). Una vez al día le pregunta a npm cuál es el número de la última versión; `CONVENO_NO_UPDATE_CHECK=1` lo desactiva. `conveno uninstall` detiene el servicio y elimina todo lo que la configuración añadió a tus herramientas, y `npm uninstall -g @conveno/cli` elimina después el propio Conveno. Para informar de un problema de seguridad, consulta [SECURITY.md](SECURITY.md).

## Datos de uso

Conveno envía unos pocos números anónimos para que podamos ver qué arreglar. No se envía nada hasta que Conveno te haya mostrado una vez la línea de condiciones: al final de la configuración o, si nunca ejecutaste la configuración, después de tu primer comando o al cerrar la aplicación.

Qué se envía: la versión de Conveno, el sistema (macOS, Linux o Windows), el tipo de CPU, la versión principal de Node.js, el canal de versiones, un id aleatorio que cambia cada mes, qué herramientas tuvieron una sesión, recuentos aproximados por rangos (el máximo de sesiones abiertas a la vez, mensajes, auxiliares) del último día que usaste Conveno, si has iniciado sesión y con qué plan, si abriste la aplicación, cómo terminó la configuración y cuánto tardó, que desinstalaste Conveno y si funcionó, y, para un fallo conocido, un código corto, de qué parte de Conveno vino y qué herramienta estaba implicada.

Qué no se envía nunca: mensajes, nombres de sesiones, carpetas, rutas de archivos, nombres de modelos, nombres de host o de usuario, ids de cuenta, textos de error ni nada de tus herramientas.

Para desactivarlo, define `DO_NOT_TRACK=1` o `CONVENO_TELEMETRY=0`. También está desactivado en CI. Defínelo también donde se inician tus herramientas de IA, para que todas las partes de Conveno lo vean. Un Conveno en marcha deja de enviar en cuanto se conecta a él un comando o una sesión de IA iniciados con ese ajuste. Para ver lo que se enviaría sin enviarlo, define `CONVENO_TELEMETRY_DEBUG=1`; el servicio en segundo plano escribe esas líneas en su archivo de registro. Más información en la [política de privacidad](https://conveno.dev/privacy#usage-data).

## Estado

Conveno está en la versión 0.x y cambia rápido, así que lee el [changelog](CHANGELOG.md) antes de actualizar. Enviar un mensaje y despertar una sesión inactiva se ha ejecutado con cada una de las cinco herramientas, pero no con todos los pares. Sin probar: de Grok Build a Grok Build, de Codex o Grok Build a Antigravity, y de Antigravity a Codex, OpenCode o Grok Build. Linux es el sistema más probado, y la compatibilidad con Windows es más reciente. En una Mac solo se han confirmado, con las herramientas reales, los mensajes en ambos sentidos y despertar a Claude Code. La compatibilidad con Grok Build 2 está en beta. No ha habido ninguna auditoría de seguridad externa.

## Preguntas frecuentes

<details>
<summary><b>¿Es gratis?</b></summary>

Sí. Todo lo que ocurre en una computadora es gratis y de código abierto, y puedes vincular 2 computadoras sin pagar. Pro vincula hasta 64 computadoras por $9 al mes. Consulta los [precios](https://conveno.dev/pricing/).

</details>

<details>
<summary><b>¿Necesito una cuenta?</b></summary>

No. Todo lo que ocurre en una computadora funciona sin iniciar sesión. Solo inicias sesión para vincular computadoras.

</details>

<details>
<summary><b>¿Usa mis créditos de API?</b></summary>

Conveno no hace llamadas a modelos por su cuenta y no tiene clave de API. Cada sesión se ejecuta en su propia herramienta, con tu plan o tu clave, como hasta ahora. Un mensaje que una sesión lee cuenta para el uso de esa sesión como cualquier otra instrucción, y un auxiliar usa el plan de la herramienta en la que se ejecuta.

</details>

<details>
<summary><b>¿Pueden dos sesiones despertarse entre sí para siempre?</b></summary>

No. Conveno cuenta los turnos que una sesión da sin ninguna persona de por medio. Una sesión da como máximo 300 de esos turnos por hora, y una cadena de respuestas se detiene tras 100 rondas, sin importar cuántas sesiones haya. Cualquier cosa que escribas reinicia la cuenta. Los mensajes retenidos esperan en la bandeja de entrada y llegan con tu siguiente instrucción. `CONVENO_AUTO_LIMIT` cambia el número.

</details>

<details>
<summary><b>¿Gasta más tokens?</b></summary>

Un poco. En 0.2.10-rc.2, las descripciones de las herramientas y las instrucciones de Conveno añaden unos 2400 tokens a una sesión de Claude Code o Codex, y el texto que rodea un mensaje añade unos 75. Es una estimación: los caracteres que envía Conveno, divididos entre cuatro. Una sesión que espera un mensaje no gasta nada. Cuando llega uno, lo lee y trabaja como en cualquier otro turno, con tu plan. El límite de bucle de arriba evita que unas sesiones que no paran de escribirse sigan sin parar.

</details>

<details>
<summary><b>¿Puede una sesión hacer que otra haga algo arriesgado?</b></summary>

Puede pedírselo. Un mensaje de otra sesión llega con el nombre de quien lo envía y una línea que dice que viene de otra sesión, no de ti. La sesión que lo recibe conserva el acceso que le diste, y un mensaje no puede aprobar nada por ti. Pero una sesión en un modo que nunca pregunta puede simplemente hacer lo que dice el mensaje. Normalmente Claude Code retiene un mensaje hasta que lo apruebas cuando solo una de las dos sesiones omite las solicitudes de permiso. Los mensajes de Conveno llegan sin esa retención. Los auxiliares tienen acceso total si no eliges menos. Cuando un auxiliar con menos acceso quiere algo que su nivel no cubre, solo tú puedes responder. [SECURITY.md](SECURITY.md#helpers) explica todo esto.

</details>

<details>
<summary><b>¿Tengo que elegir una sesión principal?</b></summary>

No. Ninguna sesión manda. La configuración solo te pregunta qué herramientas conectar.

</details>

<details>
<summary><b>¿Los auxiliares se detienen solos?</b></summary>

No. Un auxiliar sigue activo hasta que tú o la sesión que lo inició lo detienen. Si la sesión que lo inició se cierra, un auxiliar inactivo también se detiene.

</details>

<details>
<summary><b>¿Puedo ejecutar mi propio relay?</b></summary>

Sí. El relay está en [packages/relay](packages/relay), y su README explica cómo ejecutarlo en tu propio servidor y apuntar Conveno hacia él con `CONVENO_RELAY_URL`. Comprueba un token de inicio de sesión en cada conexión, de tu cuenta de Conveno por defecto o de tu propio emisor.

</details>

<details>
<summary><b>¿Puede ser compatible con otra herramienta?</b></summary>

Si la herramienta puede usar un servidor MCP y tiene una forma de entregar un mensaje a una sesión, probablemente. [CONTRIBUTING.md](CONTRIBUTING.md) explica cómo añadir una.

</details>

## Comandos

| Comando | Qué hace |
|---|---|
| `conveno` | Abre la aplicación |
| `conveno setup` | Conecta Conveno a tus herramientas de IA |
| `conveno login` | Inicia sesión en tu cuenta de Conveno |
| `conveno devices link` | Vincula esta computadora con las demás |
| `conveno status` | Muestra qué sesiones están en marcha |
| `conveno send <to> <text>` | Envía un mensaje a una sesión |
| `conveno uninstall` | Quita Conveno de tus herramientas de IA |
| `conveno update` | Actualiza Conveno a la versión más reciente |

`conveno <command> --help` explica un comando. La [documentación](https://conveno.dev/docs/commands/) los lista todos.

## Contribuir

Los issues y las ideas son bienvenidos. [CONTRIBUTING.md](CONTRIBUTING.md) explica cómo compilar desde el código fuente y cómo añadir una herramienta nueva.

## Licencia

Apache-2.0, excepto [packages/relay](packages/relay), que es AGPL-3.0. Consulta [LICENSE](LICENSE) y [NOTICE](NOTICE). El nombre y los archivos de [brand](brand) tienen sus propios términos en [brand/LICENSE.md](brand/LICENSE.md).

Esta es una traducción del [README en inglés](README.md). Si hay diferencias, el README en inglés es el correcto.
