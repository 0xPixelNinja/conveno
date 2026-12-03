// Small enhancements shared by every page. Without JavaScript each page reads the same: the
// copy buttons, theme button and billing toggle are simply absent, and the agenda line is drawn.
(() => {
  const root = document.documentElement;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Copy buttons next to commands.
  for (const box of document.querySelectorAll(".copy-line, .cmd")) {
    const code = box.querySelector("code");
    if (!code || !navigator.clipboard) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Copy";
    button.setAttribute("aria-label", `Copy ${code.textContent}`);
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent ?? "");
        button.textContent = "Copied";
      } catch {
        button.textContent = "Copy failed";
      }
      setTimeout(() => {
        button.textContent = "Copy";
      }, 1500);
    });
    box.append(button);
  }

  // Theme button. The saved choice wins over the system setting; theme.js applies it early.
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const current = () => root.dataset.theme ?? (dark.matches ? "dark" : "light");
  const themeButton = document.getElementById("theme");
  const label = () => {
    themeButton?.setAttribute(
      "aria-label",
      current() === "dark" ? "Switch to light theme" : "Switch to dark theme",
    );
  };
  if (themeButton) {
    label();
    themeButton.addEventListener("click", () => {
      root.dataset.theme = current() === "dark" ? "light" : "dark";
      try {
        localStorage.setItem("cv-theme", root.dataset.theme);
      } catch {
        // Not saved; the choice lasts for this page.
      }
      label();
      dispatchEvent(new Event("themechange"));
    });
  }
  dark.addEventListener("change", () => {
    label();
    dispatchEvent(new Event("themechange"));
  });

  // Monthly or yearly price on the Pro card.
  for (const plan of document.querySelectorAll("[data-billing]")) {
    const price = plan.querySelector("[data-price]");
    const per = plan.querySelector("[data-per]");
    const buttons = plan.querySelectorAll("[data-bill]");
    for (const b of buttons) {
      b.addEventListener("click", () => {
        for (const x of buttons) x.setAttribute("aria-pressed", String(x === b));
        const yearly = b.dataset.bill === "y";
        price.textContent = yearly ? "$60" : "$6";
        per.textContent = yearly ? "a year. That's two months free." : "a month, or $60 a year.";
      });
    }
  }

  // The agenda line fills in as you scroll. Without JS, or with reduced motion, it is drawn.
  const agenda = document.getElementById("agenda");
  if (agenda && !reduce) {
    const items = [...agenda.children];
    agenda.classList.add("live");
    const step = () => {
      const r = agenda.getBoundingClientRect();
      const line = innerHeight * 0.62;
      const p = Math.max(0, Math.min(1, (line - r.top) / r.height));
      agenda.style.setProperty("--p", p.toFixed(4));
      for (const li of items) li.classList.toggle("on", li.getBoundingClientRect().top + 16 < line);
    };
    let raf = 0;
    addEventListener(
      "scroll",
      () => {
        if (!raf)
          raf = requestAnimationFrame(() => {
            raf = 0;
            step();
          });
      },
      { passive: true },
    );
    addEventListener("resize", step);
    step();
  }
})();
