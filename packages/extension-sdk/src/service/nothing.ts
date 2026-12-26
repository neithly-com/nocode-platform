import { z } from "zod";

/** A function that gives nothing back, whatever its answer returns by the way. */
export const nothing = z.unknown().transform((): void => {});
