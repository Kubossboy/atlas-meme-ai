"use client";

import { createContext, useContext } from "react";

export type SessionValue = {
  username: string;
  signedOut: () => void;
};

export const SessionContext = createContext<SessionValue>({
  username: "",
  signedOut: () => undefined,
});

export function useSession(): SessionValue {
  return useContext(SessionContext);
}
