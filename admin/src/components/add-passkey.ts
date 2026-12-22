// Making a passkey on this device and storing it, for Your account and for the step that asks for one
// before any other screen.

import { api } from "../api";
import { createPasskey } from "../webauthn";
import { describeAgent } from "./people-format";
import { type Guarded, withRecentSignIn } from "./reauth";

/** Resolves to null when the person closes "Confirm it's you"; throws when the browser or the server refuses. */
export const registerPasskey = (): Promise<Guarded<void>> =>
  withRecentSignIn(async () => {
    const options = await api.post<Parameters<typeof createPasskey>[0]>("/me/passkeys/options");
    const credential = await createPasskey(options);
    // The device name from this browser labels the passkey, such as "iPhone" or "Mac".
    await api.post("/me/passkeys", { credential, label: describeAgent(navigator.userAgent).device });
  }, "Adding a passkey");
