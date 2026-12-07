import { afterEach, describe, expect, it, vi } from "vitest";
import { Cookies, parseDelta, WodBuster } from "../src/wodbuster";

// Estructura real de la página de login de WodBuster (diagnóstico de diciembre de 2026)
const PAGINA = `<title>Iniciar sesión - WodBuster</title><form method="post" action="./login.aspx" id="form">
<input type="hidden" name="__RequestVerificationToken" id="__RequestVerificationToken" value="tok" />
<input type="hidden" name="__EVENTTARGET" id="__EVENTTARGET" value="" />
<input type="hidden" name="__EVENTARGUMENT" id="__EVENTARGUMENT" value="" />
<input type="hidden" name="__LASTFOCUS" id="__LASTFOCUS" value="" />
<input type="hidden" name="__VIEWSTATEC" id="__VIEWSTATEC" value="vs" />
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="" />
<input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="ev" />
<script>Sys.WebForms.PageRequestManager._initialize('ctl00$ctl00$body$ctl00', 'form', [], [], [], 90, 'ctl00$ctl00');</script>
<button type="button">ES</button>
<select name="ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma" id="body_CtlIdiomaAcceso_IoIdioma"><option value="en">English</option><option selected="selected" value="es">Español</option></select>
<input type="submit" name="ctl00$ctl00$body$body$CtlLoginComplete" value="" id="body_body_CtlLoginComplete" />
<input type="hidden" name="ctl00$ctl00$body$body$CtlLogin$IoTri" id="body_body_CtlLogin_IoTri" />
<input name="ctl00$ctl00$body$body$CtlLogin$IoEmail" type="email" id="body_body_CtlLogin_IoEmail" />
<input name="ctl00$ctl00$body$body$CtlLogin$IoPassword" type="password" id="body_body_CtlLogin_IoPassword" />
<input type="submit" name="ctl00$ctl00$body$body$CtlLogin$CtlAceptar" value="Aceptar" id="body_body_CtlLogin_CtlAceptar" />
<input type="hidden" name="ctl00$ctl00$body$body$CtlLogin$cIoUid" id="cIoUid" />
<input type="submit" name="ctl00$ctl00$body$body$CtlLogin$cCtlFireBaseAceptar" value="" id="cCtlFireBaseAceptar" />
</form>`;

const delta = (...b: [string, string, string][]) => "1|#||4|" + b.map(([t, i, c]) => `${c.length}|${t}|${i}|${c}|`).join("");

type Resp = [number, string, Record<string, string>?];
function simula(respuestas: Resp[]) {
  const cola = [...respuestas];
  const f = vi.fn(async (_url: string, _init?: RequestInit) => {
    const [status, body, headers] = cola.shift() ?? [500, ""];
    return new Response(status >= 300 && status < 400 ? null : body, { status, headers: { "Content-Type": "text/html", ...headers } });
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const enviado = (f: ReturnType<typeof simula>, n: number) => new URLSearchParams(String(f.mock.calls[n][1]?.body));

describe("login en WodBuster", () => {
  afterEach(() => vi.unstubAllGlobals());
  const wb = (box = "https://box.wodbuster.com") => new WodBuster(box, "yo@x.com", "pw", new Cookies());

  it("envía el formulario como el navegador y completa «confiar en este dispositivo»", async () => {
    const f = simula([
      [200, PAGINA, { "Set-Cookie": "__RequestVerificationToken=c; Path=/" }],
      [200, delta(["updatePanel", "p", '<div id="body_body_CtlConfiar">¿Confías?<input type="submit" name="ctl00$ctl00$body$body$CtlConfiar$CtlNoSeguro" value="No" /><input type="submit" name="ctl00$ctl00$body$body$CtlConfiar$CtlSeguro" value="Sí" /></div>'], ["hiddenField", "__VIEWSTATEC", "vs2"], ["hiddenField", "__EVENTVALIDATION", "ev2"])],
      [200, delta(["pageRedirect", "", "%2fuser%2f"]), { "Set-Cookie": "sid=1; Domain=.wodbuster.com; Path=/" }],
      [200, "inicio"],                                      // sigue la redirección
      [200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">'], // box/user/
    ]);
    const w = wb();
    await w.login();
    const p1 = enviado(f, 1);
    expect(p1.get("__RequestVerificationToken")).toBe("tok");
    expect(p1.get("__VIEWSTATEC")).toBe("vs");
    expect(p1.get("__LASTFOCUS")).toBe("");
    expect(p1.get("ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma")).toBe("es");
    expect(p1.get("ctl00$ctl00$body$ctl00")).toBe("ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlLogin$CtlAceptar");
    expect(p1.get("ctl00$ctl00$body$body$CtlLogin$IoEmail")).toBe("yo@x.com");
    expect(p1.get("ctl00$ctl00$body$body$CtlLogin$IoPassword")).toBe("pw");
    expect(p1.get("ctl00$ctl00$body$body$CtlLogin$CtlAceptar")).toBe("Aceptar");
    expect(p1.has("ctl00$ctl00$body$body$CtlLoginComplete")).toBe(false); // otros botones no se envían
    expect(p1.has("ctl00$ctl00$body$body$CtlLogin$cCtlFireBaseAceptar")).toBe(false);
    expect(new Headers(f.mock.calls[1][1]?.headers).get("Cookie")).toContain("__RequestVerificationToken=c");
    expect(new Headers(f.mock.calls[1][1]?.headers).get("X-MicrosoftAjax")).toBe("Delta=true");
    const p2 = enviado(f, 2);
    expect(p2.get("__VIEWSTATEC")).toBe("vs2");
    expect(p2.get("__RequestVerificationToken")).toBe("tok");
    expect(p2.get("ctl00$ctl00$body$ctl00")).toBe("ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlConfiar$CtlSeguro");
    expect(p2.get("ctl00$ctl00$body$body$CtlConfiar$CtlSeguro")).toBe("Sí");
    expect(p2.has("ctl00$ctl00$body$body$CtlConfiar$CtlNoSeguro")).toBe(false);
    expect(f.mock.calls[3][0]).toBe("https://wodbuster.com/user/");
    expect(w.idAtleta).toBe("0123456789abcdef0123456789abcdef");
  });

  it("si el postback asíncrono da HTTP 400, repite como formulario clásico", async () => {
    const f = simula([
      [200, PAGINA, { "Set-Cookie": "__RequestVerificationToken=c; Path=/" }],
      [400, "<h2>Bad Request</h2>"],
      [302, "", { Location: "/user/", "Set-Cookie": "sid=1; Domain=.wodbuster.com; Path=/" }],
      [200, "inicio"],
      [200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">'],
    ]);
    const w = wb();
    await w.login();
    expect(new Headers(f.mock.calls[1][1]?.headers).get("RequestVerificationToken")).toBe("tok");
    const p2 = enviado(f, 2);
    expect(p2.has("__ASYNCPOST")).toBe(false);
    expect(p2.has("ctl00$ctl00$body$ctl00")).toBe(false);
    expect(p2.get("ctl00$ctl00$body$body$CtlLogin$CtlAceptar")).toBe("Aceptar");
    expect(p2.get("__RequestVerificationToken")).toBe("tok");
    expect(new Headers(f.mock.calls[2][1]?.headers).get("X-MicrosoftAjax")).toBeNull();
    expect(f.mock.calls[3][0]).toBe("https://wodbuster.com/user/");
    expect(w.idAtleta).toBe("0123456789abcdef0123456789abcdef");
  });

  it("si los dos envíos fallan, el error incluye lo que dijo WodBuster", async () => {
    simula([[200, PAGINA], [400, "<h2>Bad Request</h2>"], [400, "<title>Error</title><p>The anti-forgery token could not be decrypted</p>"]]);
    await expect(wb().login()).rejects.toThrow(/HTTP 400 «.*anti-forgery token.*» \(antes, postback asíncrono: HTTP 400 «Bad Request»\)/);
  });

  it("usa enlaces __doPostBack y sigue aunque el paso de confiar falle si ya hay sesión", async () => {
    const panel = `<div id="CtlConfiar"><a href="javascript:__doPostBack(&#39;ctl00$ctl00$body$body$CtlConfiar$lnkSi&#39;,&#39;&#39;)">Confiar</a></div>`;
    const f = simula([
      [200, PAGINA],
      [200, delta(["updatePanel", "p", panel]), { "Set-Cookie": "sid=1; Domain=.wodbuster.com; Path=/" }],
      [400, '{"subject":"No hemos podido atender tu solicitud","body":"Por favor int&#233;ntalo"}'],
      [200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">'],
    ]);
    const w = wb();
    await w.login();
    const p2 = enviado(f, 2);
    expect(p2.get("__EVENTTARGET")).toBe("ctl00$ctl00$body$body$CtlConfiar$lnkSi");
    expect(p2.get("ctl00$ctl00$body$ctl00")).toBe("ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlConfiar$lnkSi");
    expect(w.idAtleta).toBe("0123456789abcdef0123456789abcdef");
  });

  it("si falla el paso de confiar y no hay sesión, lo explica", async () => {
    const panel = '<div id="CtlConfiar"><input type="radio" name="a$CtlConfiar$dispositivo" value="CtlSeguro" /> Recordar</div>';
    simula([[200, PAGINA], [200, delta(["updatePanel", "p", panel])], [400, "{}"], [400, "{}"], [400, "{}"],
      [302, "", { Location: "/account/login.aspx" }], [200, PAGINA], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA]]);
    await expect(wb().login()).rejects.toThrow(/Paso «recordar dispositivo».*CtlLoginComplete\(botón\): HTTP 400; CtlSeguro\(postback\): HTTP 400; CtlLoginComplete\(postback\): HTTP 400\. Pistas:/);
  });

  it("marca «Recordar este dispositivo» cuando el paso de confiar son opciones (radio)", async () => {
    const panel = `<div id="body_body_CtlConfiar"><p>¿Quieres recordar este dispositivo?</p>
<span><input id="body_body_CtlConfiar_CtlSeguro" type="radio" name="ctl00$ctl00$body$body$CtlConfiar$dispositivo" value="CtlSeguro" onclick="javascript:setTimeout(&#39;__doPostBack(\\&#39;ctl00$ctl00$body$body$CtlConfiar$CtlSeguro\\&#39;,\\&#39;\\&#39;)&#39;, 0)" /><label for="body_body_CtlConfiar_CtlSeguro">✅ Recordar este dispositivo</label></span>
<span><input id="body_body_CtlConfiar_CtlNoSeguro" type="radio" name="ctl00$ctl00$body$body$CtlConfiar$dispositivo" value="CtlNoSeguro" onclick="javascript:setTimeout(&#39;__doPostBack(\\&#39;ctl00$ctl00$body$body$CtlConfiar$CtlNoSeguro\\&#39;,\\&#39;\\&#39;)&#39;, 0)" /><label for="body_body_CtlConfiar_CtlNoSeguro">🔒 No recordar</label></span></div>`;
    const f = simula([
      [200, PAGINA],
      [200, delta(["updatePanel", "p", panel], ["hiddenField", "__VIEWSTATEC", "vs2"])],
      [200, delta(["pageRedirect", "", "%2fuser%2f"]), { "Set-Cookie": "sid=1; Domain=.wodbuster.com; Path=/" }],
      [200, "inicio"],
      [200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">'],
    ]);
    const w = wb();
    await w.login();
    const p2 = enviado(f, 2); // 1º: opción marcada + botón oculto CtlLoginComplete
    expect(p2.get("ctl00$ctl00$body$body$CtlLoginComplete")).toBe("");
    expect(p2.get("ctl00$ctl00$body$body$CtlConfiar$dispositivo")).toBe("CtlSeguro");
    expect(p2.get("ctl00$ctl00$body$ctl00")).toBe("ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlLoginComplete");
    expect(p2.get("__VIEWSTATEC")).toBe("vs2");
    expect(w.idAtleta).toBe("0123456789abcdef0123456789abcdef");
  });

  it("si el botón oculto da 400, prueba el postback de la opción", async () => {
    const panel = '<div id="CtlConfiar"><input id="x_CtlSeguro" type="radio" name="ctl00$ctl00$body$body$CtlConfiar$dispositivo" value="CtlSeguro" /><label for="x_CtlSeguro">Recordar este dispositivo</label></div>';
    const f = simula([[200, PAGINA], [200, delta(["updatePanel", "p", panel])], [400, "{}"],
      [200, delta(["pageRedirect", "", "%2fuser%2f"]), { "Set-Cookie": "sid=1; Domain=.wodbuster.com; Path=/" }], [200, "inicio"],
      [200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">']]);
    await wb().login();
    const p3 = enviado(f, 3);
    expect(p3.get("__EVENTTARGET")).toBe("ctl00$ctl00$body$body$CtlConfiar$CtlSeguro");
    expect(p3.get("ctl00$ctl00$body$body$CtlConfiar$dispositivo")).toBe("CtlSeguro");
  });

  it("las pistas muestran el JavaScript del paso de confiar sin campos ocultos", async () => {
    const { pistasConfiar } = await import("../src/wodbuster");
    const t = delta(["updatePanel", "p", '<input type="radio" name="a$dispositivo" onchange="marca(this);document.getElementById(\'body_body_CtlLoginComplete\').click()" />'], ["asyncPostBackControlIDs", "", "ctl00$x,ctl00$y"]);
    const p = pistasConfiar(t);
    expect(p).toContain("onchange=marca(this)");
    expect(p).toContain("CtlLoginComplete");
    expect(p).toContain("async: ctl00$x,ctl00$y");
  });

  it("radios sin onclick ni label: elige la primera opción y deduce el destino", async () => {
    const { opcionRecordar } = await import("../src/wodbuster");
    const html = '<input type="radio" name="a$CtlConfiar$dispositivo" value="rbRecordar" /> Recordar <input type="radio" name="a$CtlConfiar$dispositivo" value="rbNoRecordar" /> No recordar';
    expect(opcionRecordar(html)).toEqual({ name: "a$CtlConfiar$rbRecordar", campo: "a$CtlConfiar$dispositivo", value: "rbRecordar" });
  });

  it("muestra el aviso de WodBuster si rechaza las credenciales", async () => {
    simula([[200, PAGINA], [200, delta(["updatePanel", "p", '<div class="Warning">Usuario o contraseña incorrectos</div>'])]]);
    await expect(wb().login()).rejects.toThrow("«Usuario o contraseña incorrectos»");
  });

  it("explica qué respondió WodBuster si no confirma la sesión", async () => {
    simula([[200, PAGINA], [200, delta(["updatePanel", "p", "<p>Algo inesperado</p>"])], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA]]);
    await expect(wb().login()).rejects.toThrow(/no confirmó el inicio de sesión.*\[#,updatePanel\].*Algo inesperado/);
  });

  it("detecta el bloqueo anti-bots de Cloudflare", async () => {
    simula([[403, "<title>Attention Required! | Cloudflare</title>"]]);
    await expect(wb().login()).rejects.toThrow(/bloqueó la conexión desde Cloudflare \(HTTP 403/);
  });

  it("informa si la página de login no trae el formulario y detecta captchas", async () => {
    simula([[200, "<html>otra cosa</html>"]]);
    await expect(wb().login()).rejects.toThrow(/no devolvió el formulario de login \(HTTP 200, 22 bytes, wodbuster.com\/account\/login.aspx/);
    simula([[200, '<title>Login</title><div class="g-recaptcha"></div>']]);
    await expect(wb().login()).rejects.toThrow(/captcha: recaptcha/);
  });

  it("el diagnóstico resume la página sin valores de los campos", async () => {
    simula([[200, PAGINA]]);
    const d = await wb().diagnosticoLogin();
    expect(d.titulo).toBe("Iniciar sesión - WodBuster");
    expect(d.campos.find((c) => c.name === "__RequestVerificationToken")?.largoValor).toBe(3);
    expect(JSON.stringify(d)).not.toContain('"tok"');
  });

  it("el diagnóstico registra el intento de login sin contraseña, email ni tokens", async () => {
    const panel = '<p>Hola yo@x.com</p><input type="radio" name="a$CtlConfiar$dispositivo" value="CtlSeguro" onclick="x()" /> Recordar';
    simula([[200, PAGINA], [200, PAGINA], [200, delta(["updatePanel", "p", panel], ["hiddenField", "__EVENTVALIDATION", "secreto-ev"], ["scriptBlock", "ScriptPath", "f()"])], [400, "{}"], [400, "{}"], [400, "{}"],
      [302, "", { Location: "/account/login.aspx" }], [200, PAGINA], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA]]);
    const d: any = await wb().diagnosticoLogin();
    const t = JSON.stringify(d);
    expect(d.intentoLogin.resultado).toMatch(/recordar dispositivo/);
    expect(d.intentoLogin.pasos).toHaveLength(4);
    expect(d.intentoLogin.pasos[0].enviado["ctl00$ctl00$body$body$CtlLogin$CtlAceptar"]).toBe("Aceptar");
    expect(d.intentoLogin.pasos[1].enviado["a$CtlConfiar$dispositivo"]).toBe("CtlSeguro");
    expect(t).toContain('onclick=\\"x()\\"');
    expect(t).toContain("scriptBlock");
    for (const prohibido of ['"pw"', "yo@x.com", '"tok"', "secreto-ev"]) expect(t).not.toContain(prohibido);
  });

  it("lee las respuestas parciales de ASP.NET", () => {
    expect(parseDelta(delta(["hiddenField", "__VIEWSTATEC", "a|b"], ["pageRedirect", "", "%2fx"])))
      .toEqual([{ tipo: "#", id: "", contenido: "4" }, { tipo: "hiddenField", id: "__VIEWSTATEC", contenido: "a|b" }, { tipo: "pageRedirect", id: "", contenido: "%2fx" }]);
    expect(parseDelta("<html>")).toBeNull();
  });
});
