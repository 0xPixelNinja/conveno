# Notes for the app's parts

- The contract between store, shell and screens is `contract.ts`. Change it first.
- Mouse: `ui.tsx` exports `useClick`, `useWheel`, `Clickable`, `ScrollList`, `TextBox`,
  `ScrollView`. To test clicks on a screen, render it under `<MouseProvider value={new MouseHub()}>`
  and dispatch SGR reports through `MouseParser` (see `screens/mouse.test.tsx`), or render the
  whole `App` and write SGR bytes to stdin.
- Tests: use `vi.waitFor`, `pressUntil` and `clickUntil` from `test-helpers.ts`, not fixed sleeps.
  `ink-testing-library` is 100 columns wide, so test wide layouts with `layout="wide"` and
  `columns=100`. Without a theme the marks are ASCII (`(*)`, `>`).
