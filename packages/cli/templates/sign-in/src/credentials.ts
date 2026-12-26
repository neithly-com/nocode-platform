import { z } from "zod";

export const email = z.string().trim().toLowerCase().pipe(z.email());

/** What signing in and signing up answer. */
export const session = { token: z.string(), expiresIn: z.number() };
