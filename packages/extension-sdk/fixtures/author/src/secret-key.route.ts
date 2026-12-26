import { route } from "@neithly-com/sdk";

/** Reads the variable of a setting: what a test gives it through `env` or `settings`. */
export default route.get("/auth/key", { access: "public" }, async ({ settings }) => ({
  key: settings.secret,
}));
