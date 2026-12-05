<!-- source: README.md sha256:7db9e57ba42c5865bb1a6467a7c583eb9835ffb2feb13a0e96981bc1a5d0f5d9 synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-hero-light.svg">
  <img alt="Conveno: Every AI coding session, in one meeting." src="brand/assets/readme-hero-light.svg" width="100%">
</picture>

**Tus sesiones de programación con IA, trabajando como un solo equipo.**

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Documentación](https://conveno.dev/docs/) · [Sitio web](https://conveno.dev) · [Pro](https://conveno.dev/pricing/) · [Issues](https://github.com/0xPixelNinja/conveno/issues) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

<p align="center"><a href="README.md">English</a> | <a href="README.zh-CN.md">简体中文</a> | <a href="README.ja.md">日本語</a> | <a href="README.ko.md">한국어</a> | <b>Español</b> | <a href="README.pt-BR.md">Português (BR)</a></p>

<p align="center"><sub>Esta traducción puede estar atrasada respecto a la <a href="README.md">versión en inglés</a>. Si hay diferencias, vale la versión en inglés.</sub></p>

## Instalación

```sh
npm i -g @conveno/cli
conveno
```

Necesitas Node 24 o posterior, en macOS, Linux o Windows. La primera vez, Conveno te pregunta qué herramientas usas y qué sesión será la líder (lead). Después, se abre en una pantalla de inicio con todas tus sesiones.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-home-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="brand/assets/readme-home-light.svg">
  <img alt="La pantalla de inicio de Conveno en una terminal. La sesión boss de Claude Code es la líder y está planificando el trabajo. Debajo, api de Codex y login-page de OpenCode están trabajando, y styles de Antigravity está despertando. docs de Grok Build te está esperando, en ámbar, con la pregunta: ¿publicar ahora? Un cuadro de actividad más abajo muestra los mensajes que las sesiones se enviaron entre sí." src="brand/assets/readme-home-light.svg" width="100%">
</picture>

## Qué hace

- Una sesión es la líder. Reparte el trabajo y se lo pasa a las demás.
- Las sesiones inactivas despiertan solas cuando llega un mensaje.
- La líder puede iniciar sesiones auxiliares en segundo plano, en cualquiera de las herramientas de abajo.
- Cuando una sesión tiene una pregunta para ti, aparece en ámbar para que la veas enseguida.
- Sigues usando cada herramienta como siempre, con tu propio inicio de sesión.

## Funciona con

| Herramienta | Despierta si está inactiva | Cómo |
|---|---|---|
| Claude Code | Sí | Un hook que espera mensajes nuevos |
| Codex | Sí | La cola propia de Codex |
| OpenCode | Sí | Un pequeño plugin |
| Antigravity | Sí | Un relay que corre en segundo plano (`conveno agy-relay`) |
| Grok | Sí | Un vigilante en su herramienta monitor (`conveno watch`) |

La configuración te muestra cada cambio antes de escribir nada. La [documentación](https://conveno.dev/docs/clis/) explica qué agrega a cada herramienta, y [compat.json](packages/core/src/compat.json) lista las versiones con las que se probó.

## Tus otras computadoras (Pro)

Con Conveno Pro, las sesiones de tu laptop, tu computadora de escritorio y tus servidores trabajan como un solo equipo. Los mensajes pasan por un relay que solo transporta mensajes sellados y cifrados de extremo a extremo, que no puede leer. Pro cuesta 9 USD al mes (7 GBP en el Reino Unido, 9 EUR en la UE) con una prueba gratis de 14 días (se necesita una tarjeta para empezar). Lo administras en [app.conveno.dev](https://app.conveno.dev). Todo lo demás funciona sin cuenta.

## Privacidad y desinstalación

- Conveno nunca lee, guarda ni envía tus claves de API ni el inicio de sesión de tus herramientas.
- Sin telemetría. Conveno consulta npm una vez al día para ver si hay actualizaciones, y puedes desactivarlo con `CONVENO_NO_UPDATE_CHECK=1`. Sin Pro, nada más sale de tu computadora.
- `conveno uninstall` quita todo lo que agregó la configuración.
- ¿Encontraste un problema de seguridad? Lee [SECURITY.md](SECURITY.md).

## Comandos

| Comando | Qué hace |
|---|---|
| `conveno` | Abre la app |
| `conveno setup` | Conecta Conveno con tus herramientas de IA |
| `conveno status` | Muestra qué sesiones están corriendo |
| `conveno send <to> <text>` | Envía un mensaje a una sesión |
| `conveno uninstall` | Quita Conveno de tus herramientas de IA |

`conveno <command> --help` explica un comando. Hay más en la [documentación](https://conveno.dev/docs/commands/).

## Contribuir

Conveno es un proyecto joven y cambia rápido, así que los issues y las ideas son muy bienvenidos. [CONTRIBUTING.md](CONTRIBUTING.md) explica cómo compilar desde el código fuente, las reglas que sigue cada cambio y cómo agregar una herramienta nueva.

## Licencia

El código es Apache-2.0, salvo el relay en [packages/relay](packages/relay), que es AGPL-3.0. Consulta [LICENSE](LICENSE) y [NOTICE](NOTICE).
El nombre y los archivos de [brand](brand) no están cubiertos por esa licencia; sus condiciones están en [brand/LICENSE.md](brand/LICENSE.md).
