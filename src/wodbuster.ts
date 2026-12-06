// Cliente de WodBuster. WodBuster no tiene API pública: esto imita lo que hace su web
// (login ASP.NET y llamadas a /athlete/handlers/*.ashx). Si WodBuster cambia, se toca aquí.
import { Fecha, ticks } from "./time";

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

export const ESTADO_RESERVADA = "Borrable";
export const ESTADO_CAMBIABLE = "Cambiable";

export class WodBusterError extends Error {}
export class LoginError extends WodBusterError {}
export class SinPresupuesto extends WodBusterError {}

export interface Clase {
  id: number;
  fecha: Fecha;
  hora: string; // HH:MM:SS
  nombre: string;
  plazas: number;
  ocupadas: number;
  estado: string;
  reservada: boolean;
  llena: boolean;
  libres: number;
}

export interface Dia {
  fecha: Fecha;
  publicado: boolean;
  clases: Clase[];
  segundosHastaPublicacion?: number;
  primeraHoraPublicacion?: string;
  raw?: unknown;
}

export interface Resultado {
  ok: boolean;
  mensaje: string;
}

export function parseDia(fecha: Fecha, data: any): Dia {
  const clases: Clase[] = [];
  for (const franja of data?.Data ?? []) {
    const hora = String(franja.Hora ?? "00:00:00");
    for (const item of franja.Valores ?? []) {
      const v = item.Valor ?? {};
      if (v.Id == null) continue;
      const plazas = Number(v.Plazas ?? 0);
      const ocupadas = (v.AtletasEntrenando ?? []).length;
      const estado = String(item.TipoEstado ?? "");
      const reservada = estado === ESTADO_RESERVADA;
      clases.push({
        id: v.Id, fecha, hora: hora.length === 5 ? hora + ":00" : hora,
        nombre: String(v.Nombre ?? item.Nombre ?? v.NombreE ?? item.NombreE ?? "Clase").trim(),
        plazas, ocupadas, estado, reservada,
        llena: !reservada && plazas > 0 && ocupadas >= plazas,
        libres: Math.max(0, plazas - ocupadas),
      });
    }
  }
  return {
    fecha, clases, publicado: (data?.Data ?? []).length > 0,
    segundosHastaPublicacion: typeof data?.SegundosHastaPublicacion === "number" ? data.SegundosHastaPublicacion : undefined,
    primeraHoraPublicacion: data?.PrimeraHoraPublicacion ?? undefined,
  };
}

interface Cookie { name: string; value: string; domain: string; hostOnly: boolean; path: string }

/** Tarro de cookies mínimo (WodBuster usa cookies en wodbuster.com y en el subdominio del box). */
export class Cookies {
  constructor(public lista: Cookie[] = []) {}

  guarda(url: URL, setCookies: string[]) {
    for (const sc of setCookies) {
      const [par, ...attrs] = sc.split(";");
      const i = par.indexOf("=");
      if (i < 1) continue;
      const name = par.slice(0, i).trim(), value = par.slice(i + 1).trim();
      let domain = url.hostname, hostOnly = true, path = "/", borrar = false;
      for (const a of attrs) {
        const [k, v = ""] = a.trim().split("=");
        const key = k.toLowerCase();
        if (key === "domain" && v) { domain = v.replace(/^\./, "").toLowerCase(); hostOnly = false; }
        if (key === "path" && v) path = v;
        if (key === "max-age" && Number(v) <= 0) borrar = true;
        if (key === "expires" && Date.parse(v) < Date.now()) borrar = true;
      }
      this.lista = this.lista.filter((c) => !(c.name === name && c.domain === domain && c.path === path));
      if (!borrar && value !== "") this.lista.push({ name, value, domain, hostOnly, path });
    }
  }

  cabecera(url: URL): string {
    const host = url.hostname.toLowerCase();
    return this.lista
      .filter((c) => (c.hostOnly ? host === c.domain : host === c.domain || host.endsWith("." + c.domain)))
      .filter((c) => url.pathname.startsWith(c.path))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }

  get vacio() { return this.lista.length === 0; }
}

/** Página de bloqueo o desafío anti-bots (Cloudflare) en lugar de la respuesta de WodBuster. */
function esBloqueo(status: number, html: string): boolean {
  return [403, 429, 503].includes(status) && /cloudflare|cf-ray|challenge|just a moment|attention required|access denied/i.test(html)
    || /cf-chl-|challenge-platform|Just a moment\.\.\.|Attention Required! \| Cloudflare/i.test(html);
}

function valorInput(html: string, id: string): string | undefined {
  const tag = new RegExp(`<input[^>]*\\b(?:id|name)\\s*=\\s*["']${id}["'][^>]*>`, "i").exec(html)?.[0];
  if (!tag) return undefined;
  const v = /\bvalue\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  return (v ? (v[1] ?? v[2]) : "").replace(/&amp;/g, "&").replace(/&#43;/g, "+").replace(/&#x2B;/gi, "+").replace(/&#47;/g, "/").replace(/&#x2F;/gi, "/");
}

function valorAsync(texto: string, nombre: string): string {
  const i = texto.indexOf(nombre);
  return i < 0 ? "" : texto.slice(i + nombre.length + 1).split("|")[0];
}

export class WodBuster {
  /** Peticiones hechas en esta invocación (Cloudflare gratis permite 50). */
  peticiones = 0;
  idAtleta?: string;

  constructor(
    public boxUrl: string,
    private usuario: string,
    private password: string,
    public cookies: Cookies,
    private origin = "https://wodbuster.com",
    private limitePeticiones = 46,
  ) {
    this.boxUrl = boxUrl.replace(/\/+$/, "");
  }

  get restantes() { return this.limitePeticiones - this.peticiones; }

  private async pide(url: string, init: RequestInit = {}): Promise<Response> {
    if (this.peticiones >= this.limitePeticiones) throw new SinPresupuesto("Límite de peticiones de esta ejecución");
    this.peticiones++;
    const u = new URL(url);
    const headers = new Headers(init.headers);
    headers.set("User-Agent", UA);
    headers.set("Accept-Language", "es-ES,es;q=0.9");
    const c = this.cookies.cabecera(u);
    if (c) headers.set("Cookie", c);
    const r = await fetch(url, { ...init, headers, redirect: "manual" });
    const sc = r.headers.getSetCookie?.() ?? [];
    if (sc.length) this.cookies.guarda(u, sc);
    return r;
  }

  /** Sigue redirecciones a mano para conservar las cookies. */
  private async pideSiguiendo(url: string, max = 4): Promise<{ r: Response; url: string }> {
    let actual = url;
    for (let i = 0; i <= max; i++) {
      const r = await this.pide(actual);
      const loc = r.headers.get("Location");
      if (r.status >= 300 && r.status < 400 && loc) {
        await r.arrayBuffer().catch(() => {});
        actual = new URL(loc, actual).toString();
        continue;
      }
      return { r, url: actual };
    }
    throw new WodBusterError("Demasiadas redirecciones");
  }

  async sesionValida(): Promise<boolean> {
    if (this.cookies.vacio || !this.boxUrl) return false;
    const r = await this.pide(`${this.boxUrl}/user/`);
    if (r.status !== 200) { await r.arrayBuffer().catch(() => {}); return false; }
    this.extraeIdAtleta(await r.text());
    return true;
  }

  async asegurarSesion(): Promise<void> {
    if (!(await this.sesionValida())) await this.login();
  }

  async login(): Promise<void> {
    if (!this.usuario || !this.password) throw new LoginError("Faltan el usuario o la contraseña de WodBuster");
    this.cookies.lista = [];
    // WodBuster puede redirigir la página de login (otra dirección, parámetros...): hay que seguirla
    const { r: r0, url: loginUrl } = await this.pideSiguiendo(`${this.origin}/account/login.aspx`);
    const html = await r0.text();
    if (esBloqueo(r0.status, html)) {
      throw new WodBusterError(`WodBuster bloqueó la conexión desde Cloudflare (HTTP ${r0.status}, protección anti-bots). No es un problema de tu contraseña.`);
    }
    const vs = valorInput(html, "__VIEWSTATEC"), ev = valorInput(html, "__EVENTVALIDATION"), csrf = valorInput(html, "CSRFToken");
    if (vs === undefined || ev === undefined || csrf === undefined) {
      const u = new URL(loginUrl);
      const titulo = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, " ").trim();
      throw new WodBusterError(`WodBuster no devolvió el formulario de login (HTTP ${r0.status}, ${html.length} bytes, ${u.host}${u.pathname}${titulo ? `, «${titulo.slice(0, 80)}»` : ""}). Puede ser una protección anti-bots o un cambio en su web.`);
    }
    const r1 = await this.postLogin(loginUrl, vs, ev, csrf, {
      "ctl00$ctl00$body$ctl00": "ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlLogin$CtlAceptar",
      "ctl00$ctl00$body$body$CtlLogin$IoTri": "",
      "ctl00$ctl00$body$body$CtlLogin$IoTrg": "",
      "ctl00$ctl00$body$body$CtlLogin$IoTra": "",
      "ctl00$ctl00$body$body$CtlLogin$IoEmail": this.usuario,
      "ctl00$ctl00$body$body$CtlLogin$IoPassword": this.password,
      "ctl00$ctl00$body$body$CtlLogin$cIoUid": "",
      "ctl00$ctl00$body$body$CtlLogin$CtlAceptar": "Aceptar\n",
    });
    if (esBloqueo(200, r1)) throw new WodBusterError("WodBuster bloqueó el inicio de sesión (protección anti-bots). No es un problema de tu contraseña.");
    if (r1.includes('class="Warning"')) {
      const aviso = /class="Warning"[^>]*>([\s\S]*?)<\//i.exec(r1)?.[1]?.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      throw new LoginError(`WodBuster no aceptó el inicio de sesión${aviso ? `: «${aviso.slice(0, 160)}»` : " (email o contraseña incorrectos)"}`);
    }
    if (r1.includes("__VIEWSTATEC")) {
      // Paso 2: "confiar en este dispositivo", para que la sesión dure
      await this.postLogin(loginUrl, valorAsync(r1, "__VIEWSTATEC"), valorAsync(r1, "__EVENTVALIDATION"), csrf, {
        "ctl00$ctl00$body$ctl00": "ctl00$ctl00$body$ctl00|ctl00$ctl00$body$body$CtlConfiar$CtlSeguro",
        "ctl00$ctl00$body$body$CtlConfiar$dispositivo": "CtlSeguro",
      });
    }
    if (!this.boxUrl) this.boxUrl = await this.detectaBox();
    let { r, url } = await this.pideSiguiendo(`${this.boxUrl}/user/`);
    if (url.toLowerCase().includes("login")) {
      await r.arrayBuffer().catch(() => {});
      await this.pideSiguiendo(`${this.origin}/account/roadtobox.aspx`).then((x) => x.r.arrayBuffer().catch(() => {}));
      ({ r, url } = await this.pideSiguiendo(`${this.boxUrl}/user/`));
      if (url.toLowerCase().includes("login")) throw new LoginError("Has entrado en WodBuster, pero no tienes acceso a ese box. Revisa la dirección del box.");
    }
    this.extraeIdAtleta(await r.text());
  }

  /** Si el usuario solo tiene un box, WodBuster redirige a él. */
  async detectaBox(): Promise<string> {
    const r = await this.pide(`${this.origin}/account/roadtobox.aspx`);
    await r.arrayBuffer().catch(() => {});
    const loc = r.headers.get("Location") ?? "";
    const i = loc.indexOf("/user");
    if (r.status >= 300 && r.status < 400 && i > 0 && !loc.includes("login")) return new URL(loc.slice(0, i), this.origin).toString().replace(/\/+$/, "");
    throw new WodBusterError("No pude averiguar tu box automáticamente (¿tienes varios?). Escribe su dirección.");
  }

  private async postLogin(url: string, vs: string, ev: string, csrf: string, extra: Record<string, string>) {
    const body = new URLSearchParams({
      CSRFToken: csrf, __EVENTTARGET: "", __EVENTARGUMENT: "", __VIEWSTATEC: vs, __VIEWSTATE: "",
      __EVENTVALIDATION: ev, __ASYNCPOST: "true", ...extra,
    });
    const r = await this.pide(url, { method: "POST", body, headers: { "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" } });
    if (r.status !== 200) {
      const t = await r.text();
      if (esBloqueo(r.status, t)) throw new WodBusterError(`WodBuster bloqueó el inicio de sesión (HTTP ${r.status}, protección anti-bots). No es un problema de tu contraseña.`);
      throw new WodBusterError(`Login: WodBuster respondió HTTP ${r.status}`);
    }
    return r.text();
  }

  private extraeIdAtleta(html: string) {
    if (this.idAtleta) return;
    const m = /\/static\/atletas\/[^/]+\/[^/]+\/[^/]+\/([a-f0-9-]{32,36})\.jpg/i.exec(html) ?? /idu=([a-f0-9-]{32,36})/i.exec(html);
    if (m) this.idAtleta = m[1];
  }

  private async json(ruta: string, reintentar = true): Promise<any> {
    const r = await this.pide(`${this.boxUrl}/athlete/handlers/${ruta}`);
    const loc = r.headers.get("Location") ?? "";
    if (r.status >= 300 && r.status < 400 && loc.toLowerCase().includes("login")) {
      await r.arrayBuffer().catch(() => {});
      if (!reintentar) throw new LoginError("La sesión de WodBuster ha caducado");
      await this.login();
      return this.json(ruta, false);
    }
    const nombre = ruta.split("?")[0];
    if (r.status !== 200) { await r.arrayBuffer().catch(() => {}); throw new WodBusterError(`${nombre}: HTTP ${r.status}`); }
    const texto = await r.text();
    try { return JSON.parse(texto); } catch { throw new WodBusterError(`${nombre}: respuesta inesperada (¿Cloudflare?)`); }
  }

  async diaRaw(fecha: Fecha): Promise<any> {
    return this.json(`LoadClass.ashx?ticks=${ticks(fecha)}`);
  }

  async dia(fecha: Fecha): Promise<Dia> {
    return parseDia(fecha, await this.diaRaw(fecha));
  }

  private async accion(handler: string, c: Clase, conIdu = false): Promise<Resultado> {
    let ruta = `${handler}?id=${c.id}&ticks=${ticks(c.fecha)}`;
    if (conIdu && this.idAtleta) ruta += `&idu=${this.idAtleta.replace(/-/g, "")}`;
    ruta += `&_=${Date.now()}`;
    const d = await this.json(ruta);
    return { ok: !!d?.Res?.EsCorrecto, mensaje: String(d?.Res?.ErrorMsg ?? "") };
  }

  reservar(c: Clase, mover = false) {
    return this.accion(mover ? "Calendario_Mover.ashx" : "Calendario_Inscribir.ashx", c);
  }

  async cancelar(c: Clase) {
    if (!this.idAtleta) await this.sesionValida(); // WodBuster pide el id de atleta para cancelar
    return this.accion("Calendario_Borrar.ashx", c, true);
  }

  /** EXPERIMENTAL: botón "Avisar" de WodBuster (lista de espera / aviso de plaza libre). */
  listaEspera(c: Clase) {
    return this.accion("Calendario_Avisar.ashx", c);
  }
}
