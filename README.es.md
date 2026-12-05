<!-- source: README.md sha256:cff614c0cd27a2318ff8a7cbc22553658e524cb95e211d21fcb1b38e8797c3dc synced: 2026-12-05 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/lockup-horizontal-dark.svg">
  <img alt="Conveno" src="brand/assets/lockup-horizontal-light.svg" height="56">
</picture>

Conveno hace que tus sesiones de programación con IA se envíen mensajes entre sí. Una sesión lidera y reparte el trabajo. Las demás lo reciben, incluso cuando están inactivas, y te preguntan cuando necesitan que decidas.

[![CI](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml/badge.svg)](https://github.com/0xPixelNinja/conveno/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@conveno/cli?color=2346D9&label=npm)](https://www.npmjs.com/package/@conveno/cli)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-2346D9)](LICENSE)

[Docs](https://conveno.dev/docs/) · [Website](https://conveno.dev) · [Discussions](https://github.com/0xPixelNinja/conveno/discussions)

[English](README.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Español** · [Português (BR)](README.pt-BR.md)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-narrow-dark.svg">
  <source media="(max-width: 600px)" srcset="brand/assets/readme-demo-narrow-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="brand/assets/readme-demo-dark.svg">
  <img alt="Grabación de la pantalla de inicio de Conveno. La sesión líder, una sesión de Claude Code, envía tareas a sesiones de Codex, OpenCode, Antigravity y Grok Build, y cada una se despierta y empieza a trabajar. La sesión de Grok Build se pone ámbar y pregunta: ¿publicar ahora? La seleccionas, respondes que sí, que publique, y vuelve al trabajo." src="brand/assets/readme-demo-light.svg" width="100%">
</picture>

## Instalación

```sh
npm install -g @conveno/cli
conveno
```

Necesitas Node 24 o posterior, en macOS, Linux o Windows. La primera vez que lo ejecutas, te pregunta qué herramientas usas y qué sesión debe liderar. Antes de cambiar la configuración de una herramienta, te muestra cada archivo y te pide permiso. [Primeros pasos](https://conveno.dev/docs/getting-started/) tiene los detalles.

## Herramientas compatibles

| Herramienta | Cómo se despierta una sesión inactiva |
|---|---|
| Claude Code | Un hook |
| Codex | `codex queue` |
| OpenCode | Un plugin |
| Antigravity | `conveno agy-relay`, mientras se ejecuta en la conversación |
| Grok Build | `conveno watch`, mientras se ejecuta en el monitor de Grok |

Sigues usando cada herramienta como ahora, con tu propio inicio de sesión. El líder también puede iniciar sesiones auxiliares en cualquiera de ellas, en segundo plano o en una ventana que puedas ver. [compat.json](packages/core/src/compat.json) lista las versiones con las que se probó Conveno.

## Cómo funciona

Cada sesión se conecta a un pequeño servicio en tu ordenador, y ese servicio pasa los mensajes. Con [Conveno Pro](https://conveno.dev/pricing/), las sesiones de tus otros ordenadores se unen al mismo equipo. Los mensajes entre ordenadores van cifrados de extremo a extremo, así que el relay que los transporta no puede leerlos. Todo lo demás funciona sin una cuenta.

## Privacidad

Conveno no tiene telemetría y nunca lee los inicios de sesión ni las claves de API de tus herramientas. Una vez al día le pregunta a npm cuál es la última versión; `CONVENO_NO_UPDATE_CHECK=1` lo desactiva. `conveno uninstall` detiene el servicio y elimina todo lo que setup añadió a tus herramientas. Para informar de un problema de seguridad, consulta [SECURITY.md](SECURITY.md).

## Comandos

| Comando | Qué hace |
|---|---|
| `conveno` | Abre la aplicación |
| `conveno setup` | Conecta Conveno con tus herramientas de IA |
| `conveno status` | Muestra qué sesiones están en marcha |
| `conveno send <to> <text>` | Envía un mensaje a una sesión |
| `conveno uninstall` | Quita Conveno de tus herramientas de IA |

`conveno <command> --help` explica un comando. La [documentación](https://conveno.dev/docs/commands/) los lista todos.

## Contribuir

Los issues y las ideas son bienvenidos. [CONTRIBUTING.md](CONTRIBUTING.md) explica cómo compilar desde el código fuente y cómo añadir una herramienta nueva.

## Licencia

Apache-2.0, excepto [packages/relay](packages/relay), que es AGPL-3.0. Consulta [LICENSE](LICENSE) y [NOTICE](NOTICE). El nombre y los archivos de [brand](brand) tienen sus propios términos en [brand/LICENSE.md](brand/LICENSE.md).

Esta es una traducción del [README en inglés](README.md). Si hay diferencias, el README en inglés es el correcto.
