"use client";

import { createContext, useContext } from "react";

export type SessionValue = {
  username: string;
  signedOut: () => void;
  /** False for a cloud-mode viewer: reads work, changes need the owner. */
  owner: boolean;
  /** Opens the owner sign-in (cloud mode). */
  requestSignIn: () => void;
};

export const SessionContext = createContext<SessionValue>({
  username: "",
  signedOut: () => undefined,
  owner: true,
  requestSignIn: () => undefined,
});

export function useSession(): SessionValue {
  return useContext(SessionContext);
}
