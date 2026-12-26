import { route } from "@neithly/sdk";

export default route.get("/auth/me", { access: "user" }, async () => ({ ok: true }));
