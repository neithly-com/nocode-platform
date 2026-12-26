import type extension from "./extension";

declare module "@neithly/sdk" {
  interface Register {
    extension: typeof extension;
  }
}
