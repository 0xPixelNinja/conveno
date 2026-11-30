/**
 * The page script, served at /account/app.js. It only drives WebAuthn: `/account/webauthn.js`
 * (SimpleWebAuthn's browser bundle, which Better Auth's own passkey client uses) turns the
 * server's options into a credential, and these calls match Better Auth's passkey client.
 * https://www.better-auth.com/docs/plugins/passkey
 */
export const APP_JS = `(() => {
  const say = (t) => { const m = document.getElementById("msg"); if (m) m.textContent = t; };
  const json = async (url, init) => {
    const r = await fetch(url, { credentials: "same-origin", ...init });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error((body && body.message) || "The request failed.");
    return body;
  };
  const post = (url, body) => json(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const lib = window.SimpleWebAuthnBrowser;

  const signIn = document.querySelector("[data-passkey-signin]");
  if (signIn && lib) {
    signIn.addEventListener("click", async () => {
      try {
        say("");
        const optionsJSON = await json("/api/auth/passkey/generate-authenticate-options");
        const { clientExtensionResults, ...response } = await lib.startAuthentication({ optionsJSON });
        await post("/api/auth/passkey/verify-authentication", { response });
        const next = signIn.getAttribute("data-next") || "/account";
        location.assign(next.startsWith("/") && !next.startsWith("//") ? next : "/account");
      } catch (e) {
        say(e && e.message ? e.message : "Passkey sign-in did not finish.");
      }
    });
  }

  const add = document.querySelector("[data-passkey-add]");
  if (add && lib) {
    add.addEventListener("click", async () => {
      try {
        say("");
        const optionsJSON = await json("/api/auth/passkey/generate-register-options");
        const { clientExtensionResults, ...response } = await lib.startRegistration({ optionsJSON });
        await post("/api/auth/passkey/verify-registration", { response, name: "Passkey" });
        location.assign("/account?passkey=added");
      } catch (e) {
        say(e && e.message ? e.message : "The passkey was not added.");
      }
    });
  }
})();
`;
