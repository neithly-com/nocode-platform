import type extension from "./extension";

// Types `settings` in every handler. This file stays with you: no project receives it.
declare module "@neithly-com/sdk" {
  interface Register {
    extension: typeof extension;
  }
}
