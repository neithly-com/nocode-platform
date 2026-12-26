import { route } from "@neithly-com/sdk";

export default route.get("/auth/me", { access: "user" }, async () => ({ ok: true }));
