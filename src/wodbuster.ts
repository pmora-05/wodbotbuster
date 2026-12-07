// Cliente de WodBuster. WodBuster no tiene API pública: esto imita lo que hace su web
// (login ASP.NET y llamadas a /athlete/handlers/*.ashx). Si WodBuster cambia, se toca aquí.
import { Fecha, ticks } from "./time";

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";

export const ESTADO_RESERVADA = "Borrable";
export const ESTADO_CAMBIABLE = "Cambiable";


/** Fragmento de un elemento (div/span) por id, con sus límites, para seguir los UpdatePanel de ASP.NET. */
export function elemento(html: string, id: string): { inicio: number; dentro: number; fin: number } | null {
  const m = new RegExp(`<(div|span)\\b[^>]*\\bid=["']${id.replace(/[.*+?^${}()|[\]\\$]/g, "\\$&")}["'][^>]*>`, "i").exec(html);
  if (!m) return null;
  const re = new RegExp(`<(/)?${m[1]}\\b[^>]*>`, "gi");
  re.lastIndex = m.index + m[0].length;
  let prof = 1, x: RegExpExecArray | null;
  while ((x = re.exec(html))) { prof += x[1] ? -1 : 1; if (!prof) return { inicio: m.index, dentro: m.index + m[0].length, fin: x.index }; }
  return { inicio: m.index, dentro: m.index + m[0].length, fin: html.length };
}

const pares = (lista: string) => {
  const p = lista.split(",").map((x) => x.trim().replace(/^['"]|['"]$/g, "")).filter((x) => x !== "");
  const res: { uid: string; cid: string }[] = [];
  for (let i = 0; i + 1 < p.length; i += 2) res.push({ uid: p[i], cid: p[i + 1] });
  return res;
};

type Accion = { destino: string; boton?: { name: string; value: string }; marcar?: { name: string; value: string }; control: string };

/** La página de login tal como la tiene el navegador, con las actualizaciones parciales aplicadas. */
export class PaginaAsp {
  dom: string;
  ocultos: Record<string, string> = {};
  paneles: { uid: string; cid: string }[] = [];
  asincronos: string[] = [];
  constructor(html: string, private sm: string) {
    this.dom = html;
    this.leePagina(html);
  }
  private leePagina(html: string) {
    const ini = /PageRequestManager\._initialize\(\s*'[^']*'\s*,\s*'[^']*'\s*,\s*\[([^\]]*)\]\s*,\s*\[([^\]]*)\]/.exec(html);
    if (ini) {
      this.paneles = pares(ini[1]).map((p) => ({ uid: p.uid.replace(/^[tf]/, ""), cid: p.cid }));
      this.asincronos = pares(ini[2]).map((p) => p.uid);
    }
  }
  aplica(texto: string) {
    const delta = parseDelta(texto);
    if (!delta) {
      if (/<form\b/i.test(texto)) { this.dom = texto; this.ocultos = {}; this.leePagina(texto); }
      return;
    }
    for (const d of delta) {
      if (d.tipo === "updatePanel") {
        const e = elemento(this.dom, d.id);
        if (e) this.dom = this.dom.slice(0, e.dentro) + d.contenido + this.dom.slice(e.fin);
        else {
          // Panel desconocido: se añade su contenido al formulario para no perder sus controles
          const i = this.dom.search(/<\/form>/i);
          const bloque = `<div id="${d.id}">${d.contenido}</div>`;
          this.dom = i >= 0 ? this.dom.slice(0, i) + bloque + this.dom.slice(i) : this.dom + bloque;
        }
      }
      if (d.tipo === "hiddenField") this.ocultos[d.id] = d.contenido;
      if (d.tipo === "updatePanelIDs") this.paneles = pares(d.contenido).map((p) => ({ uid: p.uid.replace(/^[tf]/, ""), cid: p.cid }));
      if (d.tipo === "asyncPostBackControlIDs") this.asincronos = pares(d.contenido).map((p) => p.uid);
    }
  }
  /** Lo que haría ahora el navegador: el clic automático de un script, o marcar «Recordar este dispositivo». */
  siguienteAccion(ultima: string, hechos: Set<string>): Accion | null {
    const delta = parseDelta(ultima);
    const scripts = delta ? delta.filter((d) => /script/i.test(d.tipo)).map((d) => d.contenido).join("\n") : "";
    for (const m of scripts.matchAll(/\$\(\s*['"]#([\w$-]+)['"]\s*\)\.click\(\)|getElementById\(\s*['"]([\w$-]+)['"]\s*\)\.click\(\)/g)) {
      const id = m[1] ?? m[2];
      const c = campos(this.dom).find((x) => x.id === id && x.name);
      if (c && !hechos.has(c.name)) return { destino: c.name, boton: { name: c.name, value: c.value }, control: c.name };
    }
    const radio = opcionRecordar(this.dom);
    if (radio && !hechos.has(radio.name)) return { destino: radio.name, marcar: { name: radio.campo, value: radio.value }, control: radio.campo };
    const boton = botonConfiar(this.dom);
    if (boton && !boton.campo && !hechos.has(boton.name) && /CtlConfiar/i.test(boton.name)) {
      return boton.postBack ? { destino: boton.name, control: boton.name } : { destino: boton.name, boton: { name: boton.name, value: boton.value }, control: boton.name };
    }
    return null;
  }
  private panelDe(nombre: string) {
    return this.paneles.find((p) => {
      const e = elemento(this.dom, p.cid);
      return e && campos(this.dom.slice(e.dentro, e.fin)).some((c) => c.name === nombre);
    });
  }
  esAsincrono(a: Accion) { return !!this.panelDe(a.control) || this.asincronos.includes(a.destino); }
  /** Campos que enviaría el navegador para esa acción. */
  datos(a: Accion, asincrono: boolean): Record<string, string> {
    const d: Record<string, string> = {};
    for (const c of campos(this.dom)) {
      if (!c.name || c.tag !== "input") continue;
      if (["hidden", "text", "email", "password", "tel", "number"].includes(c.type)) d[c.name] = c.value;
    }
    Object.assign(d, selects(this.dom), this.ocultos);
    d.__EVENTTARGET = ""; d.__EVENTARGUMENT = "";
    if (a.boton) d[a.boton.name] = a.boton.value; else d.__EVENTTARGET = a.destino;
    if (a.marcar) d[a.marcar.name] = a.marcar.value;
    if (asincrono) { d[this.sm] = `${this.panelDe(a.control)?.uid ?? this.sm}|${a.destino}`; d.__ASYNCPOST = "true"; }
    return d;
  }
}

export class WodBusterError extends Error {}
export class LoginError extends WodBusterError {}
export class SinPresupuesto extends WodBusterError {}
/** WodBuster (su protección de Cloudflare) rechaza temporalmente las consultas del bot. */
export class Bloqueo extends WodBusterError {}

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
  /** Ya estás en la lista de espera ("Avisar") de esta clase */
  enEspera: boolean;
  /** WodBuster ofrece el botón "Avisar" (clase llena) */
  avisable: boolean;
  /** Personas en la lista de espera */
  listaEspera: number;
  /** Campos numéricos de WodBuster de la clase, para diagnosticar */
  crudo?: string;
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
        // Estados reales: Inscribible (hay plaza), Borrable (reservada), Cambiable, Avisable (llena: se puede pedir aviso),
        // "" con BorrableAviso (ya estás en la lista de espera), NoAvisable (llena sin lista de espera)
        llena: !reservada && (estado === "Avisable" || estado === "NoAvisable" || (plazas > 0 && ocupadas >= plazas)),
        enEspera: item.BorrableAviso === true,
        avisable: estado === "Avisable",
        listaEspera: Number(v.AtletasEnListaDeEspera ?? 0) || 0,
        crudo: Object.entries(v).filter(([k, x]) => k !== "Id" && (typeof x === "number" || typeof x === "boolean" || Array.isArray(x)))
          .map(([k, x]) => `${k}=${Array.isArray(x) ? `[${x.length}]` : x}`).join(" ").slice(0, 200),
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
type RespuestaLogin = { status: number; texto: string; location?: string; previo?: string };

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

interface Campo { tag: string; type: string; name: string; id: string; value: string }

const decodifica = (v: string) => v.replace(/&amp;/g, "&").replace(/&#43;/g, "+").replace(/&#x2B;/gi, "+")
  .replace(/&#47;/g, "/").replace(/&#x2F;/gi, "/").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

function atributo(tag: string, nombre: string): string | undefined {
  const m = new RegExp(`\\s${nombre}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decodifica(m[1] ?? m[2] ?? m[3] ?? "") : undefined;
}

/** Todos los campos <input>, <select>, <textarea> y <button> de la página. */
export function campos(html: string): Campo[] {
  const res: Campo[] = [];
  for (const m of html.matchAll(/<(input|button|select|textarea)\b[^>]*>/gi)) {
    const t = m[0];
    res.push({
      tag: m[1].toLowerCase(), type: (atributo(t, "type") ?? (m[1].toLowerCase() === "input" ? "text" : m[1])).toLowerCase(),
      name: atributo(t, "name") ?? "", id: atributo(t, "id") ?? "", value: atributo(t, "value") ?? "",
    });
  }
  return res;
}

const texto = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ").trim();

/** Fragmentos (sin datos personales) de cómo la web envía el paso de confiar, para diagnosticar. */
export function pistasConfiar(t: string): string {
  const p = new Set<string>();
  for (const m of t.matchAll(/<input\b[^>]*type=["']?radio[^>]*>/gi)) for (const a of m[0].matchAll(/\s(on\w+)\s*=\s*"([^"]{0,140})/gi)) p.add(`${a[1]}=${a[2]}`);
  for (const m of t.matchAll(/[^;{}\n]{0,70}(CtlLoginComplete|IoTr[a-z]|dispositivo|__doPostBack)[^;{}\n]{0,70}/gi)) {
    if (!/<input\b[^>]*type=["']?(hidden|radio)/i.test(m[0])) p.add(m[0].trim());
  }
  const ids = /\|asyncPostBackControlIDs\|\|([^|]*)\|/.exec(t)?.[1];
  if (ids) p.add(`async: ${ids.slice(0, 150)}`);
  return [...p].join(" ‖ ").replace(/\s+/g, " ").slice(0, 700) || "ninguna";
}

/** Opción "Recordar este dispositivo" (radio con autopostback) del paso de confiar. */
export function opcionRecordar(html: string): { name: string; campo: string; value: string } | null {
  const radios = [...html.matchAll(/<input\b[^>]*>/gi)].filter((m) => (atributo(m[0], "type") ?? "").toLowerCase() === "radio")
    .map((m) => {
      const t = m[0], despues = texto(html.slice(m.index! + t.length).split(/<input\b/i)[0]).slice(0, 60);
      const id = atributo(t, "id") ?? "", name = atributo(t, "name") ?? "", value = atributo(t, "value") ?? "";
      const label = (id ? texto(new RegExp(`<label[^>]*for=["']${id.replace(/[$]/g, "\\$&")}["'][^>]*>([\\s\\S]*?)</label>`, "i").exec(html)?.[1] ?? "") : "") || despues;
      const onclick = (atributo(t, "onclick") ?? "").replace(/&#39;|&quot;/g, "'").replace(/\\'/g, "'");
      const destino = /__doPostBack\(\s*'([^']+)'/.exec(onclick)?.[1];
      return { name, value, id, label, destino };
    }).filter((r) => r.name && /dispositivo|Confiar/i.test(r.name));
  if (!radios.length) return null;
  const no = /\bNo\b|NoSeguro|NoRecordar|NoConfi/i;
  const r = radios.find((x) => /Recordar|Seguro|Confi|S[ií]\b/i.test(x.label + " " + x.value + " " + x.id) && !no.test(x.label + " " + x.value + " " + x.id)) ?? radios[0];
  // Destino del postback: el del onclick o el UniqueID del radio (contenedor + id del control, que es su value)
  const destino = r.destino ?? (r.value ? r.name.replace(/[^$]+$/, r.value) : r.name);
  return { name: destino, campo: r.name, value: r.value };
}

/** Botón de "confiar en este dispositivo" que WodBuster muestra tras el login (botón o enlace __doPostBack). */
export function botonConfiar(html: string): { name: string; value: string; postBack: boolean; argumento: string; controles: string[]; campo?: string } | null {
  const opciones: { name: string; value: string; postBack: boolean; argumento: string }[] = [];
  for (const c of campos(html)) {
    if (c.name && (c.type === "submit" || c.type === "image" || (c.tag === "button" && c.type !== "button"))) opciones.push({ name: c.name, value: c.value, postBack: false, argumento: "" });
  }
  const h = html.replace(/&#39;|&quot;/g, "'").replace(/\\'/g, "'");
  for (const m of h.matchAll(/__doPostBack\(\s*'([^']+)'\s*,\s*'([^']*)'/g)) opciones.push({ name: m[1], value: "", postBack: true, argumento: m[2] });
  const no = /No(Seguro|Confi|Fiable)|Publico|Cancel|Cerrar|Idioma|FireBase/i;
  const elegido = opciones.find((o) => /Seguro|Confi|Trust|Recordar/i.test(o.name) && !no.test(o.name))
    ?? opciones.find((o) => /CtlConfiar/i.test(o.name) && !no.test(o.name));
  const radio = opcionRecordar(html);
  if (radio) {
    return { ...radio, postBack: true, argumento: "", value: radio.value, controles: [radio.campo.split("$").pop() + "=" + radio.value] };
  }
  return elegido ? { ...elegido, controles: opciones.map((o) => o.name.split("$").slice(-2).join("$")) } : null;
}

/** Resumen de una página (sin valores de los campos) para diagnosticar cambios en WodBuster. */
export function analizaPagina(html: string, status: number, url: string) {
  const u = new URL(url);
  return {
    status, url: u.host + u.pathname + u.search, bytes: html.length,
    titulo: /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, " ").trim() ?? null,
    bloqueoAntiBots: esBloqueo(status, html),
    captcha: (/recaptcha|hcaptcha|turnstile|captcha/i.exec(html)?.[0]) ?? null,
    formularios: [...html.matchAll(/<form\b[^>]*>/gi)].map((m) => ({ action: atributo(m[0], "action") ?? "", method: atributo(m[0], "method") ?? "", id: atributo(m[0], "id") ?? "" })),
    campos: campos(html).map((c) => ({ tag: c.tag, type: c.type, name: c.name, id: c.id, largoValor: c.value.length })),
    scripts: [...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*["']([^"']+)/gi)].map((m) => m[1]).slice(0, 15),
    refresco: /<meta[^>]+http-equiv=["']?refresh[^>]*>/i.exec(html)?.[0] ?? null,
    texto: texto(html).slice(0, 700),
  };
}

/** Valor seleccionado de cada <select> (el navegador los envía con el formulario). */
function selects(html: string): Record<string, string> {
  const res: Record<string, string> = {};
  for (const m of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const nombre = atributo(m[1], "name");
    if (!nombre) continue;
    const opciones = [...m[2].matchAll(/<option\b[^>]*>/gi)].map((o) => o[0]);
    const elegida = opciones.find((o) => /\sselected\b/i.test(o)) ?? opciones[0];
    if (elegida) res[nombre] = atributo(elegida, "value") ?? "";
  }
  return res;
}

/** Respuesta de un postback asíncrono de ASP.NET: bloques "largo|tipo|id|contenido|". */
export function parseDelta(t: string): { tipo: string; id: string; contenido: string }[] | null {
  const res: { tipo: string; id: string; contenido: string }[] = [];
  let i = 0;
  while (i < t.length) {
    const p1 = t.indexOf("|", i), p2 = p1 < 0 ? -1 : t.indexOf("|", p1 + 1), p3 = p2 < 0 ? -1 : t.indexOf("|", p2 + 1);
    if (p3 < 0) return null;
    const largo = Number(t.slice(i, p1));
    if (!/^\d+$/.test(t.slice(i, p1)) || t[p3 + 1 + largo] !== "|") return null;
    res.push({ tipo: t.slice(p1 + 1, p2), id: t.slice(p2 + 1, p3), contenido: t.substr(p3 + 1, largo) });
    i = p3 + 2 + largo;
  }
  return res.length ? res : null;
}

const resumenTexto = (html: string) => texto(html).slice(0, 160);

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

  /** Resumen de la última respuesta al login, para explicar los errores. */
  private respuestaLogin = "";
  private ultimaRespuesta = "";

  async login(): Promise<void> {
    if (!this.usuario || !this.password) throw new LoginError("Faltan el usuario o la contraseña de WodBuster");
    this.cookies.lista = [];
    this.respuestaLogin = "";
    // WodBuster puede redirigir la página de login (otra dirección, parámetros...): hay que seguirla
    const { r: r0, url: loginUrl } = await this.pideSiguiendo(`${this.origin}/account/login.aspx`);
    const html = await r0.text();
    if (esBloqueo(r0.status, html)) {
      throw new WodBusterError(`WodBuster bloqueó la conexión desde Cloudflare (HTTP ${r0.status}, protección anti-bots). No es un problema de tu contraseña.`);
    }
    const cs = campos(html);
    const busca = (re: RegExp, tipo?: string) => cs.find((c) => re.test(c.name) || re.test(c.id) || (tipo && c.type === tipo && c.tag === "input"));
    const campoPw = busca(/IoPassword/i, "password");
    if (!campoPw) {
      const u = new URL(loginUrl);
      const titulo = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.replace(/\s+/g, " ").trim();
      const captcha = /recaptcha|hcaptcha|turnstile/i.exec(html)?.[0];
      throw new WodBusterError(`WodBuster no devolvió el formulario de login (HTTP ${r0.status}, ${html.length} bytes, ${u.host}${u.pathname}${titulo ? `, «${titulo.slice(0, 80)}»` : ""}${captcha ? `, captcha: ${captcha}` : ""}). Pulsa «Diagnóstico del login» en Ajustes y pásale el resultado a quien mantiene WodBot.`);
    }
    const campoEmail = busca(/IoEmail/i, "email") ?? cs.find((c) => c.tag === "input" && c.type === "text" && /mail|user|usuario/i.test(c.name + c.id));
    const boton = cs.find((c) => /CtlLogin\$CtlAceptar$/i.test(c.name)) ?? cs.find((c) => /CtlAceptar/i.test(c.name) && !/FireBase/i.test(c.name));
    const nombreEmail = campoEmail?.name || "ctl00$ctl00$body$body$CtlLogin$IoEmail";
    const nombrePw = campoPw.name || "ctl00$ctl00$body$body$CtlLogin$IoPassword";
    const nombreBoton = boton?.name || "ctl00$ctl00$body$body$CtlLogin$CtlAceptar";
    // El ScriptManager de ASP.NET (postback asíncrono, como hace la web con JavaScript)
    const sm = /PageRequestManager\._initialize\(\s*['"]([^'"]+)['"]/.exec(html)?.[1] ?? "ctl00$ctl00$body$ctl00";

    // Igual que el navegador: campos ocultos, selects y textos del formulario, más email, contraseña y el botón pulsado
    const formulario: Record<string, string> = { __EVENTTARGET: "", __EVENTARGUMENT: "", __LASTFOCUS: "", __VIEWSTATE: "" };
    for (const c of cs) if (c.name && c.tag === "input" && ["hidden", "text", "email"].includes(c.type)) formulario[c.name] = c.value;
    Object.assign(formulario, selects(html));

    const credenciales = { [nombreEmail]: this.usuario, [nombrePw]: this.password, [nombreBoton]: boton?.value || "Aceptar" };
    // 1º como la web con JavaScript (postback asíncrono); si WodBuster lo rechaza, como un formulario clásico
    let r1 = await this.postLogin(loginUrl, { ...formulario, [sm]: `${sm}|${nombreBoton}`, ...credenciales, __ASYNCPOST: "true" }, true);
    if (r1.status === 400 || r1.status === 500) {
      const previo = `postback asíncrono: HTTP ${r1.status} «${resumenTexto(r1.texto).slice(0, 120)}»`;
      r1 = await this.postLogin(loginUrl, { ...formulario, ...credenciales }, false);
      r1.previo = previo;
    }
    let res = this.interpreta(this.compruebaLogin(r1), formulario);
    if (r1.location) res.redireccion = r1.location;
    // Pasos siguientes, como el navegador: WodBuster pulsa solo un botón oculto (CtlLoginComplete) con un script
    // y luego puede preguntar «¿Recordar este dispositivo?». Se reproduce la página tal como queda en el navegador.
    const textoPaso1 = this.ultimaRespuesta;
    const pagina = new PaginaAsp(html, sm);
    pagina.aplica(textoPaso1);
    const hechos = new Set<string>();
    const fallos: string[] = [];
    for (let ronda = 0; ronda < 3 && !res.redireccion; ronda++) {
      const accion = pagina.siguienteAccion(this.ultimaRespuesta, hechos);
      if (!accion) break;
      hechos.add(accion.destino);
      let hecho = false;
      for (const asincrono of pagina.esAsincrono(accion) ? [true, false] : [false, true]) {
        const r = await this.postLogin(loginUrl, pagina.datos(accion, asincrono), asincrono);
        if (r.status === 400 || r.status === 500) { fallos.push(`${accion.destino.split("$").pop()} (${asincrono ? "AJAX" : "formulario"}): HTTP ${r.status}`); continue; }
        try {
          res = this.interpreta(this.compruebaLogin(r), pagina.ocultos);
          if (r.location) res.redireccion = r.location;
          pagina.aplica(r.texto);
          hecho = true;
        } catch (e) {
          if (e instanceof LoginError) throw e;
          fallos.push(`${accion.destino.split("$").pop()}: ${(e as Error).message}`);
        }
        break;
      }
      if (!hecho) break;
      fallos.length = 0;
    }
    const fallo2 = fallos.length ? ` Pasos tras la contraseña: ${fallos.join("; ")}. Pistas: ${pistasConfiar(textoPaso1)}` : "";
    if (res.redireccion) {
      await this.pideSiguiendo(new URL(res.redireccion, loginUrl).toString()).then((x) => x.r.arrayBuffer().catch(() => {}));
    }

    if (!this.boxUrl) this.boxUrl = await this.detectaBox(fallo2);
    let { r, url } = await this.pideSiguiendo(`${this.boxUrl}/user/`);
    if (url.toLowerCase().includes("login")) {
      await r.arrayBuffer().catch(() => {});
      await this.pideSiguiendo(`${this.origin}/account/roadtobox.aspx`).then((x) => x.r.arrayBuffer().catch(() => {}));
      ({ r, url } = await this.pideSiguiendo(`${this.boxUrl}/user/`));
      if (url.toLowerCase().includes("login")) {
        throw new LoginError(`WodBuster no confirmó el inicio de sesión, o no tienes acceso a ${new URL(this.boxUrl).host}. ${this.respuestaLogin}${fallo2}`);
      }
    }
    this.extraeIdAtleta(await r.text());
  }

  /** Lee la respuesta a un envío del formulario de login (parcial de ASP.NET o página completa). */
  private interpreta(texto: string, formulario: Record<string, string>): { html: string; redireccion?: string } {
    this.ultimaRespuesta = texto;
    if (esBloqueo(200, texto)) throw new WodBusterError("WodBuster bloqueó el inicio de sesión (protección anti-bots). No es un problema de tu contraseña.");
    const delta = parseDelta(texto);
    let html = texto, redireccion: string | undefined;
    if (delta) {
      html = delta.filter((d) => d.tipo === "updatePanel").map((d) => d.contenido).join("\n");
      for (const d of delta) {
        if (d.tipo === "hiddenField") formulario[d.id] = d.contenido;
        if (d.tipo === "pageRedirect") redireccion = decodeURIComponent(d.contenido);
        if (d.tipo === "error") throw new WodBusterError(`WodBuster devolvió un error al iniciar sesión: ${d.contenido.slice(0, 200)}`);
      }
    } else {
      for (const c of campos(texto)) if (c.type === "hidden" && c.name) formulario[c.name] = c.value;
      const meta = /<meta[^>]+http-equiv=["']?refresh[^>]*url=([^"'>]+)/i.exec(texto)?.[1];
      if (meta) redireccion = meta;
    }
    const tipos = delta ? [...new Set(delta.map((d) => d.tipo))].join(",") : `página completa ${texto.length} bytes`;
    this.respuestaLogin = `Respuesta de WodBuster: [${tipos}]${redireccion ? ` → ${redireccion.slice(0, 80)}` : ""} «${resumenTexto(html)}»`;
    const aviso = /class=["'][^"']*\bWarning\b[^"']*["'][^>]*>([\s\S]*?)<\//i.exec(html)?.[1];
    if (aviso !== undefined) {
      const t = resumenTexto(aviso);
      throw new LoginError(`WodBuster no aceptó el inicio de sesión${t ? `: «${t}»` : " (email o contraseña incorrectos)"}`);
    }
    return { html, redireccion };
  }

  /** Si el usuario solo tiene un box, WodBuster redirige a él. */
  async detectaBox(extra = ""): Promise<string> {
    const r = await this.pide(`${this.origin}/account/roadtobox.aspx`);
    await r.arrayBuffer().catch(() => {});
    const loc = r.headers.get("Location") ?? "";
    const i = loc.indexOf("/user");
    if (r.status >= 300 && r.status < 400 && i > 0 && !loc.includes("login")) return new URL(loc.slice(0, i), this.origin).toString().replace(/\/+$/, "");
    if (loc.toLowerCase().includes("login")) throw new LoginError(`WodBuster no confirmó el inicio de sesión. ${this.respuestaLogin}${extra}`);
    throw new WodBusterError("No pude averiguar tu box automáticamente (¿tienes varios?). Escribe su dirección en Ajustes.");
  }

  /** Página de login resumida, para diagnosticar (no envía credenciales). */
  async diagnosticoLogin() {
    const { r, url } = await this.pideSiguiendo(`${this.origin}/account/login.aspx`);
    const pagina = analizaPagina(await r.text(), r.status, url);
    if (!this.usuario || !this.password) return { ...pagina, intentoLogin: "sin credenciales guardadas" };
    // Intento real de login registrando cada paso (sin contraseña, email ni valores de seguridad)
    this.traza = [];
    let resultado = "ok";
    try { await this.login(); } catch (e) { resultado = (e as Error).message; }
    const traza = this.traza;
    this.traza = null;
    return { intentoLogin: { resultado: resultado.split(this.usuario).join("<email>"), pasos: traza }, ...pagina };
  }

  /** Registro de los envíos del login para el diagnóstico (null = no se registra). */
  private traza: unknown[] | null = null;

  private anotaPaso(datos: Record<string, string>, ajax: boolean, r: RespuestaLogin) {
    if (!this.traza) return;
    const sensibles = /RequestVerificationToken|VIEWSTATE|EVENTVALIDATION|IoPassword|IoEmail|cIoUid/i;
    const limpia = (t: string) => t.split(this.usuario).join("<email>").replace(/(\svalue=")([^"]{24,})"/gi, (_m, a, v) => `${a}<${v.length} car.>"`);
    const enviado: Record<string, string> = {};
    for (const [k, v] of Object.entries(datos)) enviado[k] = sensibles.test(k) ? `<${v.length} car.>` : v;
    const delta = parseDelta(r.texto);
    const respuesta = delta
      ? delta.filter((d) => d.tipo !== "hiddenField" || !sensibles.test(d.id)).map((d) => ({
          tipo: d.tipo, id: d.id,
          contenido: limpia(d.contenido).slice(0, d.tipo === "updatePanel" || d.tipo === "scriptBlock" || d.tipo === "scriptStartupBlock" ? 4000 : 300),
        }))
      : limpia(texto(r.texto)).slice(0, 600);
    this.traza.push({ ajax, enviado, status: r.status, location: r.location, bytes: r.texto.length, respuesta });
  }

  private async postLogin(url: string, datos: Record<string, string>, ajax: boolean): Promise<RespuestaLogin> {
    const token = datos.__RequestVerificationToken;
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded" + (ajax ? "; charset=UTF-8" : ""),
      "Origin": new URL(url).origin, "Referer": url,
      "Accept": ajax ? "*/*" : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    };
    if (ajax) {
      headers["X-MicrosoftAjax"] = "Delta=true";
      headers["X-Requested-With"] = "XMLHttpRequest";
      if (token) headers["RequestVerificationToken"] = token;
    }
    const r = await this.pide(url, { method: "POST", body: new URLSearchParams(datos), headers });
    const loc = r.headers.get("Location") ?? undefined;
    const res = { status: r.status, texto: await r.text().catch(() => ""), location: r.status >= 300 && r.status < 400 ? loc : undefined };
    this.anotaPaso(datos, ajax, res);
    return res;
  }

  /** Errores HTTP del envío del login, con lo que dijo WodBuster para poder diagnosticarlo. */
  private compruebaLogin(r: RespuestaLogin): string {
    if (r.status === 200 || r.location) return r.texto;
    if (esBloqueo(r.status, r.texto)) throw new WodBusterError(`WodBuster bloqueó el inicio de sesión (HTTP ${r.status}, protección anti-bots). No es un problema de tu contraseña.`);
    const t = resumenTexto(r.texto).slice(0, 160);
    throw new WodBusterError(`Login: WodBuster respondió HTTP ${r.status}${t ? ` «${t}»` : ""}${r.previo ? ` (antes, ${r.previo})` : ""}`);
  }

  private extraeIdAtleta(html: string) {
    if (this.idAtleta) return;
    const m = /\/static\/atletas\/[^/]+\/[^/]+\/[^/]+\/([a-f0-9-]{32,36})\.jpg/i.exec(html) ?? /idu=([a-f0-9-]{32,36})/i.exec(html);
    if (m) this.idAtleta = m[1];
  }

  private async json(ruta: string, reintentar = true): Promise<any> {
    // Las mismas cabeceras que manda la web (jQuery $.ajax) desde la página de reservas
    const r = await this.pide(`${this.boxUrl}/athlete/handlers/${ruta}`, { headers: {
      "Accept": "application/json, text/javascript, */*; q=0.01", "X-Requested-With": "XMLHttpRequest",
      "Referer": `${this.boxUrl}/athlete/reservas.aspx`,
    } });
    const loc = r.headers.get("Location") ?? "";
    if (r.status >= 300 && r.status < 400 && loc.toLowerCase().includes("login")) {
      await r.arrayBuffer().catch(() => {});
      if (!reintentar) throw new LoginError("La sesión de WodBuster ha caducado");
      await this.login();
      return this.json(ruta, false);
    }
    const nombre = ruta.split("?")[0];
    if (r.status === 401 || r.status === 403 || r.status === 429) {
      const t = await r.text().catch(() => "");
      if (r.status === 429 || r.headers.has("cf-mitigated") || esBloqueo(r.status, t)) {
        throw new Bloqueo(`WodBuster está frenando las consultas del bot (HTTP ${r.status}, protección anti-bots por demasiadas consultas)`);
      }
      // Puede ser la sesión caducada: se vuelve a entrar una vez
      if (reintentar) { await this.login(); return this.json(ruta, false); }
      throw new WodBusterError(`${nombre}: HTTP ${r.status}${t ? ` «${resumenTexto(t).slice(0, 120)}»` : ""}`);
    }
    if (r.status !== 200) { await r.arrayBuffer().catch(() => {}); throw new WodBusterError(`${nombre}: HTTP ${r.status}`); }
    const texto = await r.text();
    try { return JSON.parse(texto); } catch { throw new WodBusterError(`${nombre}: respuesta inesperada (¿Cloudflare?)`); }
  }

  /** Una consulta del horario sin lanzar errores, para comparar contextos (diagnóstico). */
  async sondeo(fecha: Fecha): Promise<string> {
    const r = await this.pide(`${this.boxUrl}/athlete/handlers/LoadClass.ashx?ticks=${ticks(fecha)}&idu=&_=${Date.now()}`, { headers: {
      "Accept": "application/json, text/javascript, */*; q=0.01", "X-Requested-With": "XMLHttpRequest",
      "Referer": `${this.boxUrl}/athlete/reservas.aspx`,
    } });
    const t = await r.text().catch(() => "");
    const cf = r.headers.get("cf-mitigated");
    let tipo = "otra cosa";
    try { JSON.parse(t); tipo = "horario OK"; } catch { if (esBloqueo(r.status, t)) tipo = "desafío anti-bots"; }
    return `HTTP ${r.status} · ${tipo}${cf ? ` · cf-mitigated=${cf}` : ""}${r.headers.get("Location") ? ` · → ${r.headers.get("Location")}` : ""}`;
  }

  async diaRaw(fecha: Fecha): Promise<any> {
    return this.json(`LoadClass.ashx?ticks=${ticks(fecha)}&idu=&_=${Date.now()}`);
  }

  async dia(fecha: Fecha): Promise<Dia> {
    return parseDia(fecha, await this.diaRaw(fecha));
  }

  private async accion(handler: string, c: Clase, conIdu = false): Promise<Resultado> {
    let ruta = `${handler}?id=${c.id}&ticks=${ticks(c.fecha)}`;
    if (conIdu && this.idAtleta) ruta += `&idu=${this.idAtleta.replace(/-/g, "")}`;
    ruta += `&_=${Date.now()}`;
    const d = await this.json(ruta);
    return { ok: !!d?.Res?.EsCorrecto, mensaje: String(d?.Res?.ErrorMsg ?? d?.Error ?? "") };
  }

  reservar(c: Clase, mover = false) {
    return this.accion(mover ? "Calendario_Mover.ashx" : "Calendario_Inscribir.ashx", c);
  }

  async cancelar(c: Clase) {
    if (!this.idAtleta) await this.sesionValida(); // WodBuster pide el id de atleta para cancelar
    return this.accion("Calendario_Borrar.ashx", c, true);
  }

  /** Cómo reserva y avisa la web de WodBuster (scripts y estados reales), sin datos de otros atletas. */
  async diagnosticoReservas(fecha: Fecha) {
    await this.asegurarSesion();
    const claves = /\w+\.ashx|Avisa|Avisar|Avisable|Espera|TipoEstado|Inscrib|Borrable|Borrar|Mover|Cambiable|EsCorrecto/gi;
    const fragmentos = (t: string, max = 25) => {
      const res: string[] = [];
      let hasta = -1;
      for (const m of t.matchAll(claves)) {
        if (m.index! < hasta) continue;
        const a = Math.max(0, m.index! - 160), b = Math.min(t.length, m.index! + 220);
        res.push(t.slice(a, b).replace(/\s+/g, " "));
        hasta = b;
        if (res.length >= max) break;
      }
      return res;
    };
    const salida: Record<string, unknown> = { fecha };
    const { r, url } = await this.pideSiguiendo(`${this.boxUrl}/athlete/reservas.aspx`);
    const html = (await r.text()).split(this.usuario).join("<email>");
    const srcs = [...html.matchAll(/<script\b[^>]*\ssrc\s*=\s*["']([^"']+)/gi)].map((m) => new URL(m[1].replace(/&amp;/g, "&"), url).toString());
    salida.pagina = { status: r.status, url: new URL(url).pathname, bytes: html.length, titulo: /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim(), scripts: srcs };
    const inline = [...html.matchAll(/<script\b(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join("\n");
    salida.scriptsDeLaPagina = fragmentos(inline, 30);
    salida.htmlDeLaPagina = fragmentos(html.replace(/<script\b[\s\S]*?<\/script>/gi, ""), 15);
    const propios = srcs.filter((u) => !/jquery|fancybox|foundation|google|facebook|gtag|analytics|cloudflare|ScriptResource|WebResource|firebase|stripe|sentry/i.test(u)).slice(0, 8);
    const ficheros: Record<string, string[]> = {};
    for (const u of propios) {
      try {
        const rr = await this.pide(u);
        const t = rr.status === 200 ? await rr.text() : (await rr.arrayBuffer(), "");
        ficheros[new URL(u).pathname] = rr.status === 200 ? fragmentos(t, 40) : [`HTTP ${rr.status}`];
      } catch (e) { ficheros[u] = [String((e as Error).message)]; }
    }
    salida.ficherosJs = ficheros;
    // Datos del día con las listas de atletas reducidas a su número
    const limpia = (x: any, clave = ""): any => {
      if (Array.isArray(x)) return /Atleta|Usuario|Persona|Espera|Avisad/i.test(clave) ? `[${x.length}]` : x.map((y) => limpia(y));
      if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, /Foto|Imagen|Email|Telefono|Apellido/i.test(k) ? "…" : limpia(v, k)]));
      return x;
    };
    try { salida.dia = limpia(await this.diaRaw(fecha)); } catch (e) { salida.dia = String((e as Error).message); }
    return salida;
  }

  /** Botón "Avisar" de WodBuster: entrar en la lista de espera de una clase llena.
   *  Si va bien, WodBuster devuelve el horario del día (sin "Res"); si no, un campo "Error". */
  async listaEspera(c: Clase): Promise<Resultado> {
    const d = await this.json(`Calendario_Avisar.ashx?id=${c.id}&ticks=${ticks(c.fecha)}&idu=&_=${Date.now()}`);
    if (d?.Error) return { ok: false, mensaje: String(d.Error) };
    if (d?.Res && d.Res.EsCorrecto === false) return { ok: false, mensaje: String(d.Res.ErrorMsg ?? "") };
    if (Array.isArray(d?.Data)) {
      const ahora = parseDia(c.fecha, d).clases.find((x) => x.id === c.id);
      if (ahora && !ahora.enEspera && !ahora.reservada) return { ok: false, mensaje: "WodBuster no te apuntó a la lista de espera" };
    }
    return { ok: true, mensaje: "" };
  }

  /** Botón "No avisar": salir de la lista de espera. */
  async salirListaEspera(c: Clase): Promise<Resultado> {
    const d = await this.json(`Calendario_NoAvisar.ashx?id=${c.id}&ticks=${ticks(c.fecha)}&idu=&_=${Date.now()}`);
    if (d?.Error) return { ok: false, mensaje: String(d.Error) };
    if (d?.Res && d.Res.EsCorrecto === false) return { ok: false, mensaje: String(d.Res.ErrorMsg ?? "") };
    return { ok: true, mensaje: "" };
  }
}
