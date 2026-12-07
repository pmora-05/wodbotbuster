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

// Página y respuesta reales (estructura según el diagnóstico de diciembre de 2026)
const PAGINA_REAL = `<title>Iniciar sesión - WodBuster</title><form method="post" action="./login.aspx" id="form">
<input type="hidden" name="__RequestVerificationToken" id="__RequestVerificationToken" value="tok" />
<input type="hidden" name="__EVENTTARGET" id="__EVENTTARGET" value="" />
<input type="hidden" name="__EVENTARGUMENT" id="__EVENTARGUMENT" value="" />
<input type="hidden" name="__LASTFOCUS" id="__LASTFOCUS" value="" />
<input type="hidden" name="__VIEWSTATEC" id="__VIEWSTATEC" value="vs" />
<input type="hidden" name="__VIEWSTATE" id="__VIEWSTATE" value="" />
<input type="hidden" name="__EVENTVALIDATION" id="__EVENTVALIDATION" value="ev" />
<script>Sys.WebForms.PageRequestManager._initialize('ctl00$ctl00$body$ctl00', 'form', ['fctl00$ctl00$body$CtlIdiomaUp','body_CtlIdiomaUp','fctl00$ctl00$body$body$CtlUp','body_body_CtlUp'], ['ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma','body_CtlIdiomaAcceso_IoIdioma'], [], 90, 'ctl00$ctl00');</script>
<div id="body_CtlIdiomaUp"><select name="ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma" id="body_CtlIdiomaAcceso_IoIdioma"><option selected="selected" value="es">Español</option></select></div>
<input type="submit" name="ctl00$ctl00$body$body$CtlLoginComplete" value="" id="body_body_CtlLoginComplete" />
<div id="body_body_CtlUp"><div class="login">
<input type="hidden" name="ctl00$ctl00$body$body$CtlLogin$IoTri" id="body_body_CtlLogin_IoTri" />
<input name="ctl00$ctl00$body$body$CtlLogin$IoEmail" type="email" id="body_body_CtlLogin_IoEmail" />
<input name="ctl00$ctl00$body$body$CtlLogin$IoPassword" type="password" id="body_body_CtlLogin_IoPassword" />
<input type="submit" name="ctl00$ctl00$body$body$CtlLogin$CtlAceptar" value="Aceptar" id="body_body_CtlLogin_CtlAceptar" />
<input type="hidden" name="ctl00$ctl00$body$body$CtlLogin$cIoUid" id="cIoUid" />
</div></div><!--fin-->
</form>`;
const PANEL_RECORDAR = `<h3>¿Quieres recordar este dispositivo?</h3>
<label class="button"><input id="body_body_CtlConfiar_CtlSeguro" type="radio" name="ctl00$ctl00$body$body$CtlConfiar$dispositivo" value="CtlSeguro" onclick="javascript:setTimeout(&#39;__doPostBack(\\&#39;ctl00$ctl00$body$body$CtlConfiar$CtlSeguro\\&#39;,\\&#39;\\&#39;)&#39;, 0)" /><label for="body_body_CtlConfiar_CtlSeguro">✅ Recordar este dispositivo</label></label>
<label class="button"><input id="body_body_CtlConfiar_CtlNoSeguro" type="radio" name="ctl00$ctl00$body$body$CtlConfiar$dispositivo" value="CtlNoSeguro" onclick="javascript:setTimeout(&#39;__doPostBack(\\&#39;ctl00$ctl00$body$body$CtlConfiar$CtlNoSeguro\\&#39;,\\&#39;\\&#39;)&#39;, 0)" /><label for="body_body_CtlConfiar_CtlNoSeguro">🔒 No recordar</label></label>`;
const PASO1_REAL = delta(["updatePanel", "body_body_CtlUp", PANEL_RECORDAR], ["hiddenField", "__EVENTTARGET", ""], ["hiddenField", "__VIEWSTATEC", "vs2"], ["hiddenField", "__EVENTVALIDATION", "ev2"],
  ["asyncPostBackControlIDs", "", "ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma,body_CtlIdiomaAcceso_IoIdioma"], ["postBackControlIDs", "", ""],
  ["updatePanelIDs", "", "fctl00$ctl00$body$CtlIdiomaUp,body_CtlIdiomaUp,fctl00$ctl00$body$body$CtlUp,body_body_CtlUp"],
  ["scriptBlock", "ScriptContentNoTags", "$('#body_body_CtlLoginComplete').click();"]);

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
    const p2 = enviado(f, 2); // botón de confiar (sin paneles conocidos: formulario normal)
    expect(p2.get("__VIEWSTATEC")).toBe("vs2");
    expect(p2.get("__RequestVerificationToken")).toBe("tok");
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

  it("tras la contraseña hace lo mismo que el navegador real (diciembre 2026)", async () => {
    const f = simula([
      [200, PAGINA_REAL, { "Set-Cookie": "__RequestVerificationToken=c; Path=/" }],
      [200, PASO1_REAL],
      [302, "", { Location: "/user/", "Set-Cookie": "sid=1; Domain=.wodbuster.com; Path=/" }],
      [200, "inicio"],
      [200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">'],
    ]);
    const w = wb();
    await w.login();
    expect(enviado(f, 1).get("ctl00$ctl00$body$ctl00")).toBe("ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlLogin$CtlAceptar");
    // El script de WodBuster pulsa CtlLoginComplete, que está fuera del UpdatePanel: formulario normal, no AJAX
    const p2 = enviado(f, 2);
    expect(new Headers(f.mock.calls[2][1]?.headers).get("X-MicrosoftAjax")).toBeNull();
    expect(p2.get("ctl00$ctl00$body$body$CtlLoginComplete")).toBe("");
    expect(p2.has("__ASYNCPOST")).toBe(false);
    expect(p2.has("ctl00$ctl00$body$ctl00")).toBe(false);
    expect(p2.get("__VIEWSTATEC")).toBe("vs2");
    expect(p2.get("__EVENTVALIDATION")).toBe("ev2");
    expect(p2.get("__RequestVerificationToken")).toBe("tok");
    expect(p2.get("ctl00$ctl00$body$CtlIdiomaAcceso$IoIdioma")).toBe("es");
    for (const fuera of ["ctl00$ctl00$body$body$CtlLogin$IoEmail", "ctl00$ctl00$body$body$CtlLogin$IoPassword", "ctl00$ctl00$body$body$CtlLogin$IoTri", "ctl00$ctl00$body$body$CtlConfiar$dispositivo"]) {
      expect(p2.has(fuera)).toBe(false);
    }
    expect(f.mock.calls[3][0]).toBe("https://wodbuster.com/user/");
    expect(w.idAtleta).toBe("0123456789abcdef0123456789abcdef");
  });

  it("si después pregunta «recordar», marca la opción por AJAX dentro de su panel", async () => {
    const f = simula([
      [200, PAGINA_REAL],
      [200, PASO1_REAL],
      [200, PAGINA_REAL.replace(/(<div id="body_body_CtlUp">)[\s\S]*?(<\/div><!--fin-->)/, `$1${PANEL_RECORDAR}$2`)],
      [200, delta(["pageRedirect", "", "%2fuser%2f"]), { "Set-Cookie": "sid=1; Domain=.wodbuster.com; Path=/" }],
      [200, "inicio"],
      [200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">'],
    ]);
    await wb().login();
    const p3 = enviado(f, 3);
    expect(p3.get("ctl00$ctl00$body$ctl00")).toBe("ctl00$ctl00$body$body$CtlUp|ctl00$ctl00$body$body$CtlConfiar$CtlSeguro");
    expect(p3.get("__EVENTTARGET")).toBe("ctl00$ctl00$body$body$CtlConfiar$CtlSeguro");
    expect(p3.get("ctl00$ctl00$body$body$CtlConfiar$dispositivo")).toBe("CtlSeguro");
    expect(p3.get("__ASYNCPOST")).toBe("true");
  });

  it("si un paso da 400 lo reintenta del otro modo, y si todo falla lo explica", async () => {
    const f = simula([[200, PAGINA_REAL], [200, PASO1_REAL], [400, "{}"],
      [302, "", { Location: "/user/", "Set-Cookie": "sid=1; Domain=.wodbuster.com; Path=/" }], [200, "inicio"],
      [200, '<img src="/static/atletas/a/b/c/0123456789abcdef0123456789abcdef.jpg">']]);
    await wb().login();
    expect(enviado(f, 3).get("ctl00$ctl00$body$ctl00")).toBe("ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlLoginComplete");
    simula([[200, PAGINA_REAL], [200, PASO1_REAL], [400, "{}"], [400, "{}"],
      [302, "", { Location: "/account/login.aspx" }], [200, PAGINA_REAL], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA_REAL], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA_REAL]]);
    await expect(wb().login()).rejects.toThrow(/Pasos tras la contraseña: CtlLoginComplete \(formulario\): HTTP 400; CtlLoginComplete \(AJAX\): HTTP 400\. Pistas:/);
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
    simula([[200, PAGINA], [200, PAGINA], [200, delta(["updatePanel", "p", panel], ["hiddenField", "__EVENTVALIDATION", "secreto-ev"], ["scriptBlock", "ScriptPath", "f()"])], [400, "{}"], [400, "{}"],
      [302, "", { Location: "/account/login.aspx" }], [200, PAGINA], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA], [302, "", { Location: "/account/login.aspx" }], [200, PAGINA]]);
    const d: any = await wb().diagnosticoLogin();
    const t = JSON.stringify(d);
    expect(d.intentoLogin.resultado).toMatch(/Pasos tras la contraseña: CtlSeguro \(formulario\): HTTP 400; CtlSeguro \(AJAX\): HTTP 400/);
    expect(d.intentoLogin.pasos).toHaveLength(3);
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

describe("Avisar (lista de espera)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const clase: any = { id: 19138, fecha: "2026-12-09", hora: "19:30:00" };
  const dia = (borrableAviso: boolean) => JSON.stringify({ Data: [{ Hora: "19:30:00", Valores: [{ TipoEstado: borrableAviso ? "" : "Avisable", BorrableAviso: borrableAviso,
    Valor: { Id: 19138, Nombre: "OPEN BOX", Plazas: 3, AtletasEntrenando: [{}, {}, {}] } }] }] });
  const json = (body: string): [number, string, Record<string, string>] => [200, body, { "Content-Type": "application/json" }];
  const wb = () => new WodBuster("https://box.wodbuster.com", "yo@x.com", "pw", new Cookies([{ name: "s", value: "1", domain: "wodbuster.com", hostOnly: false, path: "/" }]));

  it("si WodBuster devuelve el día con la clase en espera, es un éxito (aunque no traiga Res)", async () => {
    const f = simula([json(dia(true))]);
    expect(await wb().listaEspera(clase)).toEqual({ ok: true, mensaje: "" });
    expect(String(f.mock.calls[0][0])).toMatch(/\/athlete\/handlers\/Calendario_Avisar\.ashx\?id=19138&ticks=\d+&idu=&_=/);
  });
  it("si devuelve Error o la clase no queda en espera, falla con el motivo", async () => {
    simula([json('{"Error":"No hay lista de espera"}')]);
    expect(await wb().listaEspera(clase)).toEqual({ ok: false, mensaje: "No hay lista de espera" });
    simula([json(dia(false))]);
    expect((await wb().listaEspera(clase)).ok).toBe(false);
  });
});

describe("respuestas 403 de los handlers", () => {
  afterEach(() => vi.unstubAllGlobals());
  const wb = () => new WodBuster("https://box.wodbuster.com", "yo@x.com", "pw", new Cookies([{ name: "s", value: "1", domain: "wodbuster.com", hostOnly: false, path: "/" }]));
  it("si es la protección anti-bots, lanza Bloqueo (para frenar) y envía cabeceras de navegador", async () => {
    const { Bloqueo } = await import("../src/wodbuster");
    const f = simula([[403, "<title>Just a moment...</title>", { "cf-mitigated": "challenge" }]]);
    await expect(wb().diaRaw("2026-12-09")).rejects.toBeInstanceOf(Bloqueo);
    const h = new Headers(f.mock.calls[0][1]?.headers);
    expect(h.get("X-Requested-With")).toBe("XMLHttpRequest");
    expect(h.get("Referer")).toBe("https://box.wodbuster.com/athlete/reservas.aspx");
  });
  it("si no es anti-bots, vuelve a iniciar sesión y repite", async () => {
    const f = simula([[403, "Forbidden"], [200, "<html>otra cosa</html>"]]);
    await expect(wb().diaRaw("2026-12-09")).rejects.toThrow(/no devolvió el formulario de login/);
    expect(String(f.mock.calls[1][0])).toContain("/account/login.aspx");
  });
});
