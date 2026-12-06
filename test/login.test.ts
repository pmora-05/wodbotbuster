import { afterEach, describe, expect, it, vi } from "vitest";
import { Cookies, WodBuster } from "../src/wodbuster";

const FORM = '<input id="__VIEWSTATEC" value="vs"/><input id="__EVENTVALIDATION" value="ev"/><input id="CSRFToken" value="t"/>';

function simula(respuestas: Array<[number, string, Record<string, string>?]>) {
  const cola = [...respuestas];
  const f = vi.fn(async (_url: string, _init?: RequestInit) => {
    const [status, body, headers] = cola.shift() ?? [500, ""];
    return new Response(status >= 300 && status < 400 ? null : body, { status, headers: { "Content-Type": "text/html", ...headers } });
  });
  vi.stubGlobal("fetch", f);
  return f;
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
  it("sigue la redirección de la página de login y envía el formulario a la dirección final", async () => {
    const f = simula([
      [302, "", { Location: "/account/login.aspx?ReturnUrl=%2f" }],
      [200, "<input type='hidden' name='__VIEWSTATEC' id='__VIEWSTATEC' value='vs' /><input id=\"__EVENTVALIDATION\" value=\"ev\"/><input name=\"CSRFToken\" value=\"t\"/>"],
      [200, '<span class="Warning">mal</span>'],
    ]);
    await expect(wb().login()).rejects.toThrow("«mal»");
    expect(f.mock.calls[2][0]).toBe("https://wodbuster.com/account/login.aspx?ReturnUrl=%2f");
    expect(String(f.mock.calls[2][1]?.body)).toContain("__VIEWSTATEC=vs");
  });
  it("informa si la página de login no trae el formulario", async () => {
    simula([[200, "<html>otra cosa</html>"]]);
    await expect(wb().login()).rejects.toThrow(/no devolvió el formulario de login \(HTTP 200, 22 bytes, wodbuster.com\/account\/login.aspx/);
  });
});
