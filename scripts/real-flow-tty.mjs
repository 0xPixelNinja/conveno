// Preloaded with `node --import` by scripts/real-flow.mjs. `conveno devices link` and `approve`
// refuse to run unless stdin and stderr are terminals (a person must compare the number), and CI
// has none. This makes them look like one so the test can type the answers through pipes.
process.stdin.isTTY = true;
process.stderr.isTTY = true;
process.stdin.setRawMode = () => process.stdin;
