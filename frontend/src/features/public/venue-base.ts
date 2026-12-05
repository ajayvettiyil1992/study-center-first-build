import * as React from "react";

/**
 * Where the venue pages live. On the public site they are under /centers; a signed-in customer who starts a
 * booking from their account browses the same pages under /account/book, inside the account sidebar, so the
 * way back to the account never disappears.
 */
export const PUBLIC_VENUES = "/centers";
export const ACCOUNT_VENUES = "/account/book";

export const VenueBaseContext = React.createContext<string>(PUBLIC_VENUES);
export const useVenueBase = () => React.useContext(VenueBaseContext);
export const useInAccount = () => useVenueBase() === ACCOUNT_VENUES;

/** Router state a seat-booking link carries when it is followed from the account area. */
export const FROM_ACCOUNT = { via: "account" } as const;
