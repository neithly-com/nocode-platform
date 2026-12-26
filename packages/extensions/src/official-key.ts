/**
 * The public key that checks the signed registry of official extensions (ADR 0090): raw
 * Ed25519, base64. The private half is the owner's and never leaves their hands. Lost, it means a
 * new pair, a new key here and a new release of the tool.
 */
export const OFFICIAL_REGISTRY_KEY = "cz7UERSs6pwGhOTImyap5p4ovr/5dpI6RHEnzBu/ze0=";

/** Where the owner publishes the signed registry, beside the index of the marketplace. */
export const OFFICIAL_REGISTRY_URL =
  "https://neithly-com.github.io/neithly-studio-registry/registry.json";
