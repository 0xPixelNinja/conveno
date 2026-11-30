// The only script on the site. It adds a Copy button to install commands. Without it the
// commands are plain text and every page works the same.
for (const line of document.querySelectorAll(".copy-line")) {
  const code = line.querySelector("code");
  if (!code || !navigator.clipboard) continue;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Copy";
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
  line.append(button);
}
