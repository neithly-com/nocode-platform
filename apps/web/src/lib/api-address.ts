import { env } from "#src/env";

/**
 * The address a browser reads a file of the API at. The API sends addresses of its own routes
 * (`/extensions/<id>/images/icon`), but it is served under `VITE_API_URL` (`/api` behind Caddy and
 * the dev proxy): an `<img>` that kept the bare path would be answered by the page of the console
 * and show nothing. An address with a host (the raw image of a listing) is left as it is.
 */
export function apiAddress(path: string) {
  return path.startsWith("/") && !path.startsWith("//")
    ? `${env.VITE_API_URL.replace(/\/+$/, "")}${path}`
    : path;
}
