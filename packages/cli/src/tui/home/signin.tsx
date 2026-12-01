/** Signing in from inside the app: the browser opens, and this shows the code to approve. */
import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";
import { Spinner } from "../kit/index.js";
import { strong, useKit } from "../kit/util.js";
import type { HomeDeps, SignInCode } from "./deps.js";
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

  useInput((_input, key) => {
    if (key.escape) onCancel();
    else if (key.return && error) setAttempt((n) => n + 1);
  });

  if (error) {
    return (
      <Box flexDirection="column">
        <Text color={k.c.error}>{`Couldn't sign in. ${error}`}</Text>
        <Text {...k.quiet}>Press enter to try again, or esc to go back.</Text>
      </Box>
    );
  }
  return (
    <Box flexDirection="column">
      <Spinner label="Waiting for you to approve it in your browser" />
      {code ? (
        <>
          <Text> </Text>
          <Text>
            {"Your code is "}
            <Text {...strong(k)} {...k.ink}>
              {code.code}
            </Text>
            {". Approve only if the page shows the same one."}
          </Text>
          <Text wrap="truncate" {...k.quiet}>
            {`If the page did not open, go to ${code.url}`}
          </Text>
        </>
      ) : null}
    </Box>
  );
}
