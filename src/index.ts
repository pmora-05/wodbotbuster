// Punto de entrada: sirve la app web (carpeta public/) y pasa /api/* al bot.
import type { Env } from "./types";
export { BotDO } from "./bot";

const SEGURIDAD = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      // Un único bot por despliegue: cada persona tiene su propia copia.
      const stub = env.BOT.get(env.BOT.idFromName("principal"));
      const r = await stub.fetch(request);
      const res = new Response(r.body, r);
      for (const [k, v] of Object.entries(SEGURIDAD)) res.headers.set(k, v);
      return res;
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
