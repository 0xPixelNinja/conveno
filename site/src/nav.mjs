export const ORIGIN = "https://conveno.dev";

export const SITE_NAV = [
  { href: "/docs/", title: "Docs" },
  { href: "/pricing/", title: "Pricing" },
  { href: "/security/", title: "Security", wide: true },
  { href: "https://github.com/0xPixelNinja/conveno", title: "GitHub", wide: true },
];

export const DOCS_NAV = [
  {
    title: "Start",
    items: [
      { href: "/docs/", title: "Overview" },
      { href: "/docs/getting-started/", title: "Getting started" },
      { href: "/docs/commands/", title: "Commands" },
    ],
  },
  {
    title: "Concepts",
    items: [
      { href: "/docs/concepts/", title: "Sessions and the lead" },
      { href: "/docs/delivery/", title: "Messages and waking" },
      { href: "/docs/spawn/", title: "Spawn" },
    ],
  },
  {
    title: "Supported CLIs",
    items: [
      { href: "/docs/clis/", title: "Overview" },
      { href: "/docs/clis/claude-code/", title: "Claude Code", logo: "claude" },
      { href: "/docs/clis/codex/", title: "Codex", logo: "codex" },
      { href: "/docs/clis/opencode/", title: "OpenCode", logo: "opencode" },
      { href: "/docs/clis/antigravity/", title: "Antigravity", logo: "antigravity" },
      { href: "/docs/clis/grok/", title: "Grok", logo: "grok" },
    ],
  },
  {
    title: "Reference",
    items: [
      { href: "/docs/security/", title: "Security and threat model" },
      { href: "/docs/pro/", title: "Pro and the relay" },
      { href: "/docs/troubleshooting/", title: "Troubleshooting" },
      { href: "/docs/uninstall/", title: "Uninstall" },
    ],
  },
];
