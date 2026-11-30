import type { Plan } from "./plan.ts";
import { PRIVACY_URL, RENEWAL_NOTICE, TERMS_URL } from "./terms.ts";

/** Escape text for an HTML body or a quoted attribute. */
export function esc(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Headers for every HTML page. Scripts come only from this origin; the one inline `<style>` is
 * allowed by hash-free 'unsafe-inline' for styles only. Fonts and the lockup come from the site.
 */
export const PAGE_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "content-security-policy": [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com",
    "img-src 'self' https://conveno.dev data:",
    "connect-src 'self'",
    "form-action 'self' https://checkout.stripe.com https://billing.stripe.com https://github.com",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; "),
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

// The site's tokens (brand/tokens.json) and layout, trimmed to what an account page uses.
const CSS = `
:root{--ground:#F3F5F7;--surface:#FFFFFF;--sunken:#E9EDF1;--ink:#111B28;--quiet:#566474;--rule:#C7D0DA;--entry:#2346D9;--entry-ink:#FFFFFF;--stamp:#9A5700;--ok:#1E7B3A;--error:#B3202A;--focus:#2346D9;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--ground:#0D1520;--surface:#141F2E;--sunken:#0A111A;--ink:#E4EAF1;--quiet:#93A1B3;--rule:#2A384A;--entry:#8CA6FF;--entry-ink:#0D1520;--stamp:#FFB547;--ok:#7BD88F;--error:#F2777A;--focus:#8CA6FF;color-scheme:dark}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ground);color:var(--ink);font:400 16px/1.6 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:720px;margin:0 auto;padding:56px 24px 48px}
.lockup{display:block;height:40px;width:auto}
.lockup.dark{display:none}
@media (prefers-color-scheme:dark){.lockup.light{display:none}.lockup.dark{display:block}}
h1{font:700 clamp(26px,5vw,34px)/1.2 "Schibsted Grotesk",system-ui,sans-serif;letter-spacing:-.01em;margin:40px 0 8px}
h2{font:600 18px/1.3 "Schibsted Grotesk",system-ui,sans-serif;margin:0 0 12px}
p{margin:0 0 12px}
.quiet{color:var(--quiet)}
section{border-top:1px solid var(--rule);padding:24px 0}
.row{display:flex;flex-wrap:wrap;gap:12px;align-items:center}
.btn{display:inline-block;border:1px solid var(--ink);background:var(--ink);color:var(--ground);font:500 15px "IBM Plex Sans",sans-serif;padding:9px 18px;cursor:pointer;text-decoration:none}
.btn.ghost{background:transparent;color:var(--ink);border-color:var(--rule)}
.btn.danger{background:transparent;color:var(--error);border-color:var(--error)}
.btn:hover{opacity:.88}
.btn:focus-visible,a:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
a{color:var(--entry);text-decoration-thickness:1px;text-underline-offset:3px}
code{font:500 14px "IBM Plex Mono",ui-monospace,monospace}
.code{font:500 28px/1.2 "IBM Plex Mono",ui-monospace,monospace;letter-spacing:.08em;border:1px solid var(--rule);background:var(--surface);padding:14px 18px;display:inline-block;margin:8px 0 16px}
.tag{font:500 13px "IBM Plex Mono",monospace;border:1px solid var(--rule);padding:2px 8px;background:var(--surface)}
.tag.pro{border-color:var(--entry);color:var(--entry)}
.note{border:1px solid var(--rule);background:var(--surface);padding:12px 16px;margin:0 0 16px}
.note.warn{border-color:var(--stamp);color:var(--stamp)}
.note.err{border-color:var(--error);color:var(--error)}
table{width:100%;border-collapse:collapse;font-size:15px}
th,td{text-align:left;padding:8px 12px 8px 0;border-bottom:1px solid var(--rule)}
th{font-weight:500;color:var(--quiet)}
.scroll{overflow-x:auto}
input[type=text]{font:500 16px "IBM Plex Mono",monospace;padding:9px 12px;border:1px solid var(--rule);background:var(--surface);color:var(--ink);min-width:0;max-width:100%}
details{margin-top:8px}
summary{cursor:pointer;color:var(--quiet)}
footer{margin-top:40px;color:var(--quiet);font-size:14px;display:flex;flex-wrap:wrap;gap:8px 24px}
footer a{color:var(--quiet)}
`;

export function layout(title: string, body: string, opts: { script?: boolean } = {}): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${esc(title)} · Conveno</title>
<link rel="icon" href="https://conveno.dev/assets/favicon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500&family=Schibsted+Grotesk:wght@600;700&display=swap" rel="stylesheet">
<style>${CSS}</style>
</head>
<body>
<main>
  <a href="https://conveno.dev/"><img class="lockup light" src="https://conveno.dev/assets/lockup-horizontal-light.svg" alt="Conveno"><img class="lockup dark" src="https://conveno.dev/assets/lockup-horizontal-dark.svg" alt="Conveno"></a>
${body}
  <footer>
    <a href="https://conveno.dev/">conveno.dev</a>
    <a href="https://github.com/0xPixelNinja/conveno">GitHub</a>
    <a href="mailto:security@conveno.dev">security@conveno.dev</a>
  </footer>
</main>
${opts.script ? '<script src="/account/webauthn.js"></script>\n<script src="/account/app.js"></script>' : ""}
</body>
</html>
`;
}

/** `retry`: a button under the notice that posts to `action`. */
export type Notice = {
  kind: "ok" | "warn" | "err";
  text: string;
  retry?: { action: string; label: string };
};

/** A POST form with one button. Same-origin posts only; the Worker checks Origin. */
const postButton = (action: string, label: string, cls = "", fields = ""): string =>
  `<form method="post" action="${esc(action)}">${fields}<button class="btn ${cls}" type="submit">${esc(label)}</button></form>`;

const noticeHtml = (n: Notice | undefined): string =>
  n
    ? `<p class="note ${n.kind === "ok" ? "" : n.kind}" role="status">${esc(n.text)}</p>${n.retry ? postButton(n.retry.action, n.retry.label, "ghost") : ""}`
    : "";

export function signInPage(opts: { next: string; notice?: Notice; heading?: string }): string {
  const next = `<input type="hidden" name="next" value="${esc(opts.next)}">`;
  return layout(
    "Sign in",
    `<h1>${esc(opts.heading ?? "Sign in to Conveno")}</h1>
  <p class="quiet">Conveno Pro adds an end-to-end encrypted relay across your machines. Free use needs no account.</p>
  ${noticeHtml(opts.notice)}
  <section>
    <div class="row">
      ${postButton("/account/signin/github", "Continue with GitHub", "", next)}
      <button class="btn ghost" type="button" data-passkey-signin data-next="${esc(opts.next)}">Sign in with a passkey</button>
    </div>
    <p id="msg" class="quiet" role="status"></p>
  </section>`,
    { script: true },
  );
}

export interface AccountView {
  name: string;
  email: string;
  plan: Plan;
  status: string | null;
  interval: string | null;
  trialDaysLeft: number | null;
  trialEndsOn: string | null;
  renewsOn: string | null;
  cancelAtPeriodEnd: boolean;
  paymentFailed: boolean;
  /** True when the user has no subscription yet, so the first one gets the trial. */
  trialAvailable: boolean;
  hasCustomer: boolean;
  passkeys: {
    id: string;
    name: string | null;
    kind: string;
    added: string | null;
    /** The passkey this browser signed in with. */
    current: boolean;
  }[];
  devices: { id: string; name: string; platform: string | null; lastSeen: string | null }[];
  notice?: Notice;
}

export function accountPage(v: AccountView): string {
  const planTag = `<span class="tag ${v.plan === "pro" ? "pro" : ""}">${v.plan === "pro" ? "Pro" : "Free"}</span>`;
  const lines: string[] = [];
  if (v.trialDaysLeft !== null) {
    lines.push(
      `<p>Your trial has <b>${v.trialDaysLeft} ${v.trialDaysLeft === 1 ? "day" : "days"}</b> left${v.trialEndsOn ? `, until ${esc(v.trialEndsOn)}` : ""}. No card is on file. Add one in billing before it ends to keep Pro.</p>`,
    );
  } else if (v.plan === "pro" && v.renewsOn) {
    lines.push(
      `<p>${v.cancelAtPeriodEnd ? "Ends" : "Renews"} on ${esc(v.renewsOn)}${v.interval ? `, billed ${esc(v.interval)}` : ""}.</p>`,
    );
  } else if (v.plan === "free") {
    lines.push(
      `<p class="quiet">${v.status === "canceled" ? "Your subscription has ended." : "You are on the free plan."} Everything on this machine works without Pro.</p>`,
    );
  }
  const warn = v.paymentFailed
    ? `<p class="note warn">The last payment failed. Update your card in billing to keep Pro.</p>`
    : "";
  const billing =
    v.plan === "pro" || v.hasCustomer
      ? postButton("/account/portal", "Manage billing", "ghost")
      : "";
  const upgrade =
    v.plan === "pro"
      ? ""
      : `<div class="row">
      ${postButton("/account/checkout", v.trialAvailable ? "Start 14-day trial · $6 a month" : "Subscribe · $6 a month", "", '<input type="hidden" name="interval" value="monthly">')}
      ${postButton("/account/checkout", v.trialAvailable ? "Start 14-day trial · $60 a year" : "Subscribe · $60 a year", "ghost", '<input type="hidden" name="interval" value="yearly">')}
    </div>${v.trialAvailable ? '<p class="quiet">The trial needs no card.</p>' : ""}
    <p class="quiet">${esc(RENEWAL_NOTICE)} By subscribing you agree to the <a href="${TERMS_URL}">Terms</a> and the <a href="${PRIVACY_URL}">Privacy Policy</a>.</p>`;

  const devices =
    v.devices.length === 0
      ? `<p class="quiet">No devices yet. Pair one from the CLI once the relay is on.</p>`
      : `<div class="scroll"><table><thead><tr><th>Name</th><th>Platform</th><th>Last seen</th></tr></thead><tbody>${v.devices
          .map(
            (d) =>
              `<tr><td>${esc(d.name)}</td><td>${esc(d.platform ?? "")}</td><td>${esc(d.lastSeen ?? "never")}</td></tr>`,
          )
          .join("")}</tbody></table></div>`;

  return layout(
    "Account",
    `<h1>Account</h1>
  <p class="quiet">Signed in as ${esc(v.name)}${v.email ? ` (${esc(v.email)})` : ""}.</p>
  ${noticeHtml(v.notice)}
  <section>
    <h2>Plan ${planTag}</h2>
    ${warn}${lines.join("")}
    <div class="row">${upgrade}${billing}</div>
  </section>
  <section>
    <h2>Sign in from a terminal</h2>
    <p>Run <code>conveno login</code>. It shows a code to confirm here.</p>
    <p class="quiet">Check the plan from a terminal with <code>conveno account</code>.</p>
  </section>
  <section>
    <h2>Passkeys</h2>
    <p class="quiet">${v.passkeys.length === 0 ? "No passkeys yet." : `${v.passkeys.length} registered.`} A passkey signs you in without GitHub, but GitHub stays the key to the account: adding or deleting a passkey, resetting devices and deleting the account need a GitHub sign-in from the last 5 minutes. Delete any passkey you did not add yourself: whoever added it can sign in with it. Deleting one also signs out every other browser and device, in case it was used; your devices then sign in again and keep their device list.</p>
    ${
      v.passkeys.length === 0
        ? ""
        : `<div class="scroll"><table><thead><tr><th>Name</th><th>Kind</th><th>Added</th><th></th></tr></thead><tbody>${v.passkeys
            .map(
              (p) =>
                `<tr><td>${esc(p.name ?? "unnamed")}${p.current ? ' <span class="quiet">(you signed in with this one)</span>' : ""}</td><td>${esc(p.kind)}</td><td>${esc(p.added ?? "")}</td><td>${postButton("/account/passkey/delete", "Delete", "ghost", `<input type="hidden" name="id" value="${esc(p.id)}">`)}</td></tr>`,
            )
            .join("")}</tbody></table></div>`
    }
    <button class="btn ghost" type="button" data-passkey-add>Add a passkey</button>
    <p id="msg" class="quiet" role="status"></p>
  </section>
  <section>
    <h2>Devices</h2>
    ${devices}
    <details>
      <summary>Reset relay devices</summary>
      <p class="quiet">Use this if a device was lost or stolen and you no longer trust the device list. Every other sign-in ends, on other browsers and on every device, and the relay forgets the list, so each device has to sign in again and be paired again. Needs a sign-in from the last 5 minutes.</p>
      <form method="post" action="/account/reset-devices" class="row" style="margin-top:12px">
        ${
          v.passkeys.length === 0
            ? ""
            : `<fieldset><legend class="quiet">Delete these passkeys in the same step. Tick every one you did not add yourself: a passkey left in place signs its holder in again.</legend>${v.passkeys
                .map(
                  (p) =>
                    `<label><input type="checkbox" name="passkey" value="${esc(p.id)}"> ${esc(p.name ?? "unnamed")} <span class="quiet">${esc(p.kind)}${p.added ? `, added ${esc(p.added)}` : ""}${p.current ? ", you signed in with this one" : ""}</span></label>`,
                )
                .join("<br>")}</fieldset>`
        }
        <label for="confirm-reset" class="quiet">Type <code>reset</code> to confirm</label>
        <input id="confirm-reset" name="confirm" type="text" autocomplete="off" required pattern="reset">
        <button class="btn danger" type="submit">Reset devices</button>
      </form>
    </details>
  </section>
  <section>
    <h2>Session</h2>
    ${postButton("/account/signout", "Sign out", "ghost")}
  </section>
  <section>
    <h2>Delete account</h2>
    <p class="quiet">Deletes your sign-in, passkeys, devices and subscription record, and cancels the subscription. It cannot be undone.</p>
    <details>
      <summary>Delete my account</summary>
      <form method="post" action="/account/delete" class="row" style="margin-top:12px">
        <label for="confirm" class="quiet">Type <code>delete</code> to confirm</label>
        <input id="confirm" name="confirm" type="text" autocomplete="off" required pattern="delete">
        <button class="btn danger" type="submit">Delete account</button>
      </form>
    </details>
  </section>`,
    { script: true },
  );
}

/** The page behind the URL `conveno login` prints. */
export function devicePage(opts: {
  userCode?: string;
  signedIn: boolean;
  problem?: string;
  /** "pending" while waiting for a decision, or the final state. */
  status?: string;
}): string {
  if (!opts.userCode || opts.problem) {
    return layout(
      "Connect a terminal",
      `<h1>Connect a terminal</h1>
  ${opts.problem ? `<p class="note err" role="alert">${esc(opts.problem)}</p>` : ""}
  <p>Enter the code that <code>conveno login</code> shows.</p>
  <form method="get" action="/device" class="row">
    <input name="user_code" type="text" autocomplete="off" autocapitalize="characters" maxlength="12" placeholder="ABCD-1234" required>
    <button class="btn" type="submit">Continue</button>
  </form>`,
    );
  }
  const code = esc(opts.userCode);
  if (opts.status === "approved" || opts.status === "denied") {
    return layout(
      "Connect a terminal",
      `<h1>${opts.status === "approved" ? "Terminal connected" : "Request denied"}</h1>
  <p class="quiet">${opts.status === "approved" ? "You can go back to the terminal." : "Nothing was connected."}</p>
  <p><a href="/account">Back to your account</a></p>`,
    );
  }
  const field = `<input type="hidden" name="user_code" value="${code}">`;
  return layout(
    "Connect a terminal",
    `<h1>Connect a terminal</h1>
  <p>Does your terminal show this code?</p>
  <div class="code">${code}</div>
  <p class="quiet">Approve only if you started <code>conveno login</code> yourself, just now. Conveno will never ask you to approve a code that someone sent you.</p>
  <div class="row">
    ${postButton("/device/approve", "Yes, connect it", "", field)}
    ${postButton("/device/deny", "No, deny", "ghost", field)}
  </div>`,
  );
}
