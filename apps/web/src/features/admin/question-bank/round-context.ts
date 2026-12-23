"use client";

import { createContext, useContext } from "react";

import type { StaffRound } from "./data";

/**
 * The round a card is showing, for controls that are handed to the card from
 * outside. The admin-only delete button is one: the server page renders it
 * (for an admin only) and passes it in as a ready-made element, so the screen
 * a trainer loads never imports its code. The element cannot be given the
 * round as a prop, because the same element is drawn in every card; it reads
 * the round from here.
 */
export const RoundContext = createContext<StaffRound | null>(null);

export function useRound(): StaffRound | null {
  return useContext(RoundContext);
}
