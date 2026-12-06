import { afterEach, describe, expect, it, vi } from "vitest";
import { Cookies, WodBuster } from "../src/wodbuster";

const FORM = '<input id="__VIEWSTATEC" value="vs"/><input id="__EVENTVALIDATION" value="ev"/><input id="CSRFToken" value="t"/>';

function simula(respuestas: Array<[number, string]>) {
  const cola = [...respuestas];
  vi.stubGlobal("fetch", vi.fn(async () => {
    const [status, body] = cola.shift() ?? [500, ""];
    return new Response(body, { status, headers: { "Content-Type": "text/html" } });
  }));
}

describe("errores de login", () => {
  afterEach(() => vi.unstubAllGlobals());
  const wb = () => new WodBuster("https://box.wodbuster.com", "yo@x.com", "pw", new Cookies());

  it("detecta el bloqueo anti-bots de Cloudflare", async () => {
    simula([[403, "<title>Attention Required! | Cloudflare</title>"]]);
    await expect(wb().login()).rejects.toThrow(/bloqueó la conexión desde Cloudflare \(HTTP 403/);
  });
  it("muestra el aviso de WodBuster si rechaza las credenciales", async () => {
    simula([[200, FORM], [200, '<span class="Warning">Usuario o contraseña no válidos</span>']]);
    await expect(wb().login()).rejects.toThrow("«Usuario o contraseña no válidos»");
  });
  it("informa si la página de login no trae el formulario", async () => {
    simula([[200, "<html>otra cosa</html>"]]);
    await expect(wb().login()).rejects.toThrow(/no devolvió el formulario de login \(HTTP 200/);
  });
});
