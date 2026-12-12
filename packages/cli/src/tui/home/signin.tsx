/** Signing in from inside the app: the browser opens, and this shows the code to approve. */
import { Box, Text } from "ink";
import { useEffect, useRef, useState } from "react";
import { Spinner, useKeys, WholeText, wrapRows, wrapWords } from "../kit/index.js";
import { strong, useKit } from "../kit/util.js";
import type { HomeDeps, SignInCode } from "./deps.js";
import { Keys, useRoom } from "./parts.js";
import { reasonOf } from "./util.js";

export interface SignInProps {
  deps: Pick<HomeDeps, "signIn">;
  onSignedIn(): void;
  /** Esc, or giving up after a failure. */
  onCancel(): void;
}

/** Starts as soon as it is shown. Enter tries again after a failure; esc stops. */
export function SignIn({ deps, onSignedIn, onCancel }: SignInProps) {
  const k = useKit();
  const room = useRoom();
  const [code, setCode] = useState<SignInCode | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [attempt, setAttempt] = useState(0);
  const done = useRef(onSignedIn);
  done.current = onSignedIn;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` restarts the sign-in
  useEffect(() => {
    const stop = new AbortController();
    setCode(undefined);
    setError(undefined);
    deps.signIn(setCode, stop.signal).then(
      () => {
        if (!stop.signal.aborted) done.current();
      },
      (e) => {
        if (!stop.signal.aborted) setError(reasonOf(e, "Couldn't sign in."));
      },
    );
    return () => stop.abort();
  }, [deps, attempt]);

  const retry = (): void => setAttempt((n) => n + 1);
  useKeys((_input, key) => {
    if (key.escape) onCancel();
    else if (key.return && error) retry();
  });

  const esc = { k: "esc", label: "back", run: onCancel };
  if (error) {
    return (
      <Box flexDirection="column" width={room.width}>
        <Text wrap="wrap" color={k.c.error}>
          {wrapWords(`Couldn't sign in. ${error}`, room.width)}
        </Text>
        <Keys keys={[{ k: "enter", label: "try again", run: retry }, esc]} width={room.width} />
      </Box>
    );
  }
  return (
    <Box flexDirection="column" width={room.width}>
      <Spinner label="Approve in your browser" />
      {code ? (
        <>
          <Text> </Text>
          {wrapRows(
            `Your code is ${code.code}. Approve only if the page shows the same one.`,
            room.width,
          ).map((row) => {
            const [before, after] = row.split(code.code);
            return (
              <Text key={row}>
                {before}
                {after === undefined ? null : (
                  <>
                    <Text {...strong(k)} {...k.ink}>
                      {code.code}
                    </Text>
                    {after}
                  </>
                )}
              </Text>
            );
          })}
          <Text> </Text>
          <Text wrap="wrap" {...k.quiet}>
            {wrapWords(
              code.page ? "Didn't open? Go to this page and type the code:" : "Didn't open? Go to:",
              room.width,
            )}
          </Text>
          {/* A row of its own, never cut, so it can be read and copied. */}
          <WholeText text={code.page ?? code.url} width={room.width} {...k.ink} />
        </>
      ) : null}
      <Keys keys={[esc]} width={room.width} />
    </Box>
  );
}
