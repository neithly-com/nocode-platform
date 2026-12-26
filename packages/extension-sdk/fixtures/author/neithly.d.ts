import type extension from "./extension";

declare module "@neithly-com/sdk" {
  interface Register {
    extension: typeof extension;
  }
}
