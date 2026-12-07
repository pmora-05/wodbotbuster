// WodBot · app web (se instala en el iPhone desde Safari: Compartir → Añadir a pantalla de inicio)

const DIAS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
const DIAS_CORTOS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const LETRAS = ["L", "M", "X", "J", "V", "S", "D"];
const EVENTOS = {
  reserva: "Reserva hecha",
  plaza: "Plaza conseguida (cancelación)",
  lleno: "Clase llena",
  lista_espera: "Lista de espera",
  cancelacion: "Cancelaciones",
  recordatorio: "Recordatorio antes del plazo",
  error: "Errores",
};
const ESTADOS = {
  pendiente: ["Aún no abre", ""],
  reservada: ["Reservada", "ok"],
  vigilando: ["Vigilando", "info"],
  abierta: ["Abierta", "aviso"],
  espera: ["Lista de espera", "aviso"],
  cancelada: ["Cancelada", ""],
  ausencia: ["No voy", ""],
};
const ICONOS_LOG = { reserva: "✅", plaza: "🎉", lleno: "⛔", lista_espera: "⏳", cancelacion: "↩️", recordatorio: "⏰", error: "⚠️", aviso: "⚠️", info: "ℹ️", prueba: "✉️" };

const TABS = [
  ["inicio", "Inicio", '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>'],
  ["clases", "Mis clases", '<rect x="3" y="4.5" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M8 2.5v4M16 2.5v4M8.5 15l2.3 2.3L15.5 12.5"/>'],
  ["horario", "Horario", '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'],
  ["ausencias", "No voy", '<rect x="3" y="4.5" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M9.5 13l5 5M14.5 13l-5 5"/>'],
  ["ajustes", "Ajustes", '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'],
];

let est = null;           // estado que devuelve /api/estado
let tab = location.hash.slice(1) || "inicio";
let horario = { fecha: null, datos: null, cargando: false, error: null };
let reloj = null;

// ------------------------------------------------------------------ utilidades
function h(tag, attrs = {}, ...hijos) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v; // solo con contenido propio (iconos)
    else if (k in el && typeof v !== "string") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of hijos.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

async function api(ruta, { method = "GET", body } = {}) {
  const r = await fetch("/api" + ruta, {
    method, credentials: "same-origin",
    headers: { "X-WodBot": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const datos = await r.json().catch(() => ({}));
  if (r.status === 401 && ruta !== "/login") { est = null; pintaLogin(); throw new Error("Sesión caducada"); }
  if (!r.ok) throw new Error(datos.error || `Error ${r.status}`);
  return datos;
}

// ---------- Vigilante: este dispositivo despierta al bot (WodBuster solo deja pasar consultas con un navegador detrás)
const vigilante = { trabajador: null, ultimo: null, error: null, bloqueoPantalla: null };
const CODIGO_VIGILANTE = `
let activo = false, base = "";
onmessage = async (e) => {
  if (e.data === "parar") { activo = false; return; }
  base = e.data.base;
  if (activo) return;
  activo = true;
  while (activo) {
    let espera = 10000;
    try {
      const r = await fetch(base + "/api/tick", { method: "POST", credentials: "same-origin", headers: { "X-WodBot": "1", "Content-Type": "application/json" }, body: "{}" });
      const d = await r.json().catch(() => ({}));
      postMessage({ ok: r.ok, status: r.status, ...d });
      if (r.status === 401) { activo = false; break; }
      if (d.proximo) espera = Math.max(1000, Math.min(d.proximo - Date.now(), 60000));
    } catch (err) { postMessage({ ok: false, error: String(err) }); espera = 15000; }
    await new Promise((res) => setTimeout(res, espera));
  }
};`;

function vigilanteActivo() { return localStorage.getItem("wodbot-vigilante") === "1"; }

async function mantenPantalla() {
  try { if ("wakeLock" in navigator && document.visibilityState === "visible" && !vigilante.bloqueoPantalla) {
    vigilante.bloqueoPantalla = await navigator.wakeLock.request("screen");
    vigilante.bloqueoPantalla.addEventListener("release", () => (vigilante.bloqueoPantalla = null));
  } } catch {}
}

function arrancaVigilante() {
  if (vigilante.trabajador) return;
  // En un Worker para que el navegador no frene los temporizadores si la pestaña queda en segundo plano
  vigilante.trabajador = new Worker(URL.createObjectURL(new Blob([CODIGO_VIGILANTE], { type: "text/javascript" })));
  vigilante.trabajador.onmessage = (e) => {
    const d = e.data;
    if (d.ok) { vigilante.ultimo = Date.now(); vigilante.error = null; }
    else vigilante.error = d.error || `Error ${d.status}`;
    if (d.status === 401) { paraVigilante(false); return; }
    if (tab === "inicio") refresca().catch(() => {});
  };
  vigilante.trabajador.postMessage({ base: location.origin });
  mantenPantalla();
}

function paraVigilante(recordar = true) {
  if (recordar) localStorage.removeItem("wodbot-vigilante");
  vigilante.trabajador?.postMessage("parar");
  vigilante.trabajador?.terminate();
  vigilante.trabajador = null;
  vigilante.bloqueoPantalla?.release().catch(() => {});
}

document.addEventListener("visibilitychange", () => { if (vigilante.trabajador) mantenPantalla(); });

async function copia(texto) {
  try { await navigator.clipboard.writeText(texto); toast("Copiada"); }
  catch { prompt("Copia esta dirección:", texto); }
}

function toast(msg, error = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "visible" + (error ? " error" : "");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.className = ""), error ? 4500 : 2500);
}

async function conCarga(boton, fn) {
  const texto = boton?.textContent;
  if (boton) { boton.disabled = true; boton.textContent = "…"; }
  try { return await fn(); } catch (e) { toast(e.message, true); } finally {
    if (boton && boton.isConnected) { boton.disabled = false; boton.textContent = texto; }
  }
}

const zona = () => est?.config?.zona || "Europe/Madrid";
const dos = (n) => String(n).padStart(2, "0");
function fechaHoraLocal(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: zona(), hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { fecha: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}`, seg: p.second };
}
function diaSemana(fecha) { const [y, m, d] = fecha.split("-").map(Number); return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; }
function sumaDias(fecha, n) { const [y, m, d] = fecha.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
function fechaCorta(fecha) { const [, m, d] = fecha.split("-"); return `${DIAS_CORTOS[diaSemana(fecha)]} ${d}/${m}`; }
function hoy() { return fechaHoraLocal(Date.now()).fecha; }
function cuandoEs(ms) {
  const l = fechaHoraLocal(ms), t = hoy();
  const dia = l.fecha === t ? "hoy" : l.fecha === sumaDias(t, 1) ? "mañana" : fechaCorta(l.fecha);
  return `${dia} a las ${l.hora}${l.seg !== "00" ? ":" + l.seg : ""}`;
}
function cuentaAtras(ms) {
  let s = Math.max(0, Math.round((ms - Date.now()) / 1000));
  const d = Math.floor(s / 86400); s %= 86400;
  const hh = Math.floor(s / 3600); s %= 3600;
  return (d ? `${d}d ` : "") + `${dos(hh)}:${dos(Math.floor(s / 60))}:${dos(s % 60)}`;
}
function hora5(h) { return (h || "").slice(0, 5); }

function interruptor(checked, onchange, etiqueta) {
  return h("label", { class: "interruptor", "aria-label": etiqueta },
    h("input", { type: "checkbox", checked, onchange: (e) => onchange(e.target.checked) }), h("span"));
}
function campo(etiqueta, input, ayuda) {
  return h("label", { class: "campo" }, h("span", {}, etiqueta), input, ayuda ? h("div", { class: "ayuda", style: "margin:6px 0 0" }, ayuda) : null);
}
function filaInterruptor(titulo, detalle, checked, onchange) {
  return h("div", { class: "fila" }, h("div", { class: "crece" }, h("div", { class: "titulo" }, titulo), detalle ? h("div", { class: "detalle" }, detalle) : null), interruptor(checked, onchange, titulo));
}

async function guardar(cambios, mensaje = "Guardado") {
  est = await api("/config", { method: "PUT", body: cambios });
  toast(mensaje);
  pinta();
}

function abreHoja(titulo, contenido) {
  const cerrar = () => velo.remove();
  const velo = h("div", { class: "velo", onclick: (e) => e.target === velo && cerrar() },
    h("div", { class: "hoja", role: "dialog", "aria-label": titulo }, h("div", { class: "asa" }), h("h3", {}, titulo), contenido(cerrar)));
  document.body.append(velo);
  return cerrar;
}

// ------------------------------------------------------------------ login
function pintaLogin(configurado = true) {
  clearInterval(reloj);
  const input = h("input", { type: "password", placeholder: "Contraseña de la app", autocomplete: "current-password", autofocus: true });
  const entrar = async (e) => {
    e.preventDefault();
    await conCarga(boton, async () => {
      await api("/login", { method: "POST", body: { password: input.value } });
      await inicia();
    });
  };
  const boton = h("button", { class: "btn primario ancho", type: "submit" }, "Entrar");
  document.getElementById("app").replaceChildren(h("div", { class: "login" }, h("form", { class: "caja", onsubmit: entrar },
    h("img", { src: "/icons/icon-192.png", alt: "" }),
    h("h1", {}, "WodBot"),
    configurado
      ? [h("p", {}, "Tus reservas de WodBuster, en automático."), input, boton]
      : h("p", {}, "Falta configurar la contraseña de la app (APP_PASSWORD) en Cloudflare. Mira la guía de instalación."),
  )));
}

// ------------------------------------------------------------------ pantallas
function pinta() {
  clearInterval(reloj);
  const vistas = { inicio: vistaInicio, clases: vistaClases, horario: vistaHorario, ausencias: vistaAusencias, ajustes: vistaAjustes };
  if (!vistas[tab]) tab = "inicio";
  const barra = h("nav", { class: "tabs" }, TABS.map(([id, nombre, icono]) =>
    h("button", { "aria-current": id === tab ? "page" : null, onclick: () => irA(id) },
      h("span", { html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icono}</svg>` }), nombre)));
  document.getElementById("app").replaceChildren(h("main", { class: "pantalla" }, vistas[tab]()), barra);
}

function irA(id) {
  tab = id;
  history.replaceState(null, "", "#" + id);
  window.scrollTo(0, 0);
  pinta();
  if (id === "inicio") refresca();
  if (id === "horario" && !horario.datos) cargaHorario(horario.fecha || hoy());
}

async function refresca() {
  try { est = await api("/estado"); if (tab === "inicio") pinta(); } catch { /* sin conexión */ }
}

// ---------- Inicio
function vistaInicio() {
  const c = est.config, s = est.secretos;
  const bloques = [h("header", { class: "cabecera" }, h("div", {}, h("h1", {}, "WodBot"), h("div", { class: "sub" }, c.boxUrl ? c.boxUrl.replace(/^https?:\/\//, "") : "Sin box configurado")))];

  const pasos = [];
  if (!s.wbUsuario || !s.tieneWbPassword) pasos.push(["Conecta tu cuenta de WodBuster", "ajustes"]);
  if (!c.clases.length) pasos.push(["Añade las clases que quieres", "clases"]);
  if (!s.gmailUsuario) pasos.push(["Configura los avisos por email (opcional)", "ajustes"]);
  if (pasos.length) {
    bloques.push(h("div", { class: "tarjeta destacada" }, h("div", { class: "titulo", style: "font-weight:700;font-size:18px" }, "Primeros pasos"),
      h("div", { class: "lista", style: "margin-top:12px" }, pasos.map(([t, d]) => h("div", { class: "fila", onclick: () => irA(d), style: "cursor:pointer" }, h("div", { class: "crece" }, t), "›")))));
  }

  const listo = s.wbUsuario && s.tieneWbPassword && c.clases.length;
  bloques.push(h("div", { class: "tarjeta" }, h("div", { class: "estado-bot" },
    h("div", { class: "punto" + (c.activo ? " on" : "") }),
    h("div", { class: "crece", style: "flex:1" }, h("div", { class: "titulo", style: "font-weight:700" }, c.activo ? "Bot activo" : "Bot en pausa"),
      h("div", { class: "detalle", style: "color:var(--texto-suave);font-size:14px" },
        c.activo ? (est.alarma ? `Próxima comprobación: ${cuandoEs(est.alarma)}` : "Esperando") : listo ? "Actívalo para que reserve por ti" : "Completa los primeros pasos")),
    interruptor(c.activo, (v) => guardar({ config: { activo: v } }, v ? "Bot activado" : "Bot en pausa").catch((e) => toast(e.message, true)), "Activar bot"))));

  if (c.activo) {
    const aqui = !!vigilante.trabajador;
    const otro = !aqui && est.latido && Date.now() - est.latido < 3 * 60_000;
    bloques.push(h("div", { class: "tarjeta" + (aqui || otro ? "" : " destacada") }, h("div", { class: "estado-bot" },
      h("div", { class: "punto" + (aqui || otro ? " on" : "") }),
      h("div", { class: "crece", style: "flex:1" },
        h("div", { class: "titulo", style: "font-weight:700" }, "Vigilar desde este dispositivo"),
        h("div", { class: "detalle", style: "color:var(--texto-suave);font-size:14px" },
          aqui ? (vigilante.error ? `Problema: ${vigilante.error}` : `Activo · última señal ${vigilante.ultimo ? cuandoEs(vigilante.ultimo) : "ahora"}. Deja esta página abierta y el equipo sin suspender.`)
            : otro ? `Otro dispositivo está vigilando (última señal ${cuandoEs(est.latido)}).`
            : "WodBuster solo deja trabajar al bot si hay un dispositivo con esta página abierta. Actívalo en un ordenador o tablet que quede encendido.")),
      interruptor(aqui, (v) => { if (v) { localStorage.setItem("wodbot-vigilante", "1"); arrancaVigilante(); toast("Este dispositivo vigila"); } else { paraVigilante(); toast("Este dispositivo ya no vigila"); } pinta(); }, "Vigilar desde este dispositivo"))));
  }

  const proxAp = est.proximas.filter((p) => p.estado === "pendiente").sort((a, b) => a.apertura - b.apertura)[0];
  if (proxAp) {
    const cuenta = h("div", { class: "cuenta" }, cuentaAtras(proxAp.apertura));
    reloj = setInterval(() => { cuenta.textContent = cuentaAtras(proxAp.apertura); if (proxAp.apertura < Date.now()) { clearInterval(reloj); setTimeout(refresca, 4000); } }, 1000);
    bloques.push(h("div", { class: "tarjeta destacada" }, h("div", { class: "detalle", style: "color:var(--texto-suave);font-size:14px" }, "Próxima apertura de reservas"),
      cuenta, h("div", {}, `${cuandoEs(proxAp.apertura)} · ${fechaCorta(proxAp.fecha)} ${proxAp.hora}${proxAp.tipo ? " " + proxAp.tipo : ""}`)));
  }

  bloques.push(h("h2", {}, "Próximas clases"));
  bloques.push(est.proximas.length ? h("div", { class: "lista" }, est.proximas.map((p) => {
    const [txt, cls] = ESTADOS[p.estado] || [p.estado, ""];
    const detalle = p.estado === "pendiente" ? `Abre ${cuandoEs(p.apertura)}` : p.resultado === "tiempo_agotado" ? "No se pudo reservar al abrir" : p.tipo;
    return h("div", { class: "fila" }, h("div", { class: "hora-grande" }, p.hora),
      h("div", { class: "crece" }, h("div", { class: "titulo" }, fechaCorta(p.fecha) + (p.tipo && p.estado === "pendiente" ? ` · ${p.tipo}` : "")), detalle ? h("div", { class: "detalle" }, detalle) : null),
      h("span", { class: "chip " + cls }, txt));
  })) : h("div", { class: "lista" }, h("div", { class: "vacio" }, "No hay clases en los próximos días. Añádelas en «Mis clases».")));

  bloques.push(h("h2", {}, "Actividad"));
  bloques.push(est.actividad.length ? h("div", { class: "lista actividad" }, est.actividad.slice(0, 25).map((a) =>
    h("div", { class: "fila" }, h("div", { class: "icono" }, ICONOS_LOG[a.tipo] || "•"),
      h("div", { class: "crece" }, h("div", {}, a.texto), h("div", { class: "detalle" }, cuandoEs(a.ts))))))
    : h("div", { class: "lista" }, h("div", { class: "vacio" }, "Aquí verás lo que hace el bot.")));

  const enIos = /iphone|ipad/i.test(navigator.userAgent);
  const instalada = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (enIos && !instalada) bloques.push(h("p", { class: "instalar" }, "Consejo: en Safari pulsa Compartir ⬆︎ → «Añadir a pantalla de inicio» para tener WodBot como una app."));
  return bloques;
}

// ---------- Mis clases
function textoDias(c) {
  if (c.fecha) return `Solo el ${fechaCorta(c.fecha)}`;
  if (c.dias.length === 7) return "Todos los días";
  if (c.dias.join() === "0,1,2,3,4") return "De lunes a viernes";
  return c.dias.map((d) => DIAS[d]).join(", ");
}

function vistaClases() {
  const clases = [...est.config.clases].sort((a, b) => a.hora.localeCompare(b.hora));
  return [
    h("header", { class: "cabecera" }, h("div", {}, h("h1", {}, "Mis clases"), h("div", { class: "sub" }, "El bot las reserva en cuanto abren")),
      h("button", { class: "btn primario peq", onclick: () => editaClase() }, "＋ Añadir")),
    clases.length ? h("div", { class: "lista" }, clases.map((c) => h("div", { class: "fila", style: "cursor:pointer", onclick: () => editaClase(c) },
      h("div", { class: "hora-grande" }, hora5(c.hora)),
      h("div", { class: "crece" }, h("div", { class: "titulo" }, textoDias(c)),
        h("div", { class: "detalle" }, [c.tipo, c.reservar ? "Reserva al abrir" : "Sin reserva automática", c.vigilar ? "vigila si está llena" : null].filter(Boolean).join(" · "))),
      "›")))
      : h("div", { class: "lista" }, h("div", { class: "vacio" }, "Aún no tienes clases. Pulsa «＋ Añadir» o elígelas desde la pestaña Horario.")),
    h("p", { class: "ayuda" }, "Consejo: en «Horario» puedes tocar «＋ Mis clases» en cualquier clase del box para añadirla tal cual."),
  ];
}

function editaClase(original) {
  const c = original ? structuredClone(original) : { id: "", dias: [], hora: "19:00:00", tipo: "", reservar: true, vigilar: true };
  let modo = c.fecha ? "fecha" : "semana";
  abreHoja(original ? "Editar clase" : "Nueva clase", (cerrar) => {
    const cont = h("div");
    const pintaHoja = () => {
      const dias = h("div", { class: "dias" }, LETRAS.map((l, i) => h("button", {
        type: "button", "aria-pressed": c.dias.includes(i) ? "true" : "false", "aria-label": DIAS[i],
        onclick: () => { c.dias = c.dias.includes(i) ? c.dias.filter((x) => x !== i) : [...c.dias, i].sort(); pintaHoja(); },
      }, l)));
      cont.replaceChildren(
        h("div", { class: "segmentado", style: "margin-bottom:12px" },
          h("button", { "aria-pressed": modo === "semana" ? "true" : "false", onclick: () => { modo = "semana"; pintaHoja(); } }, "Cada semana"),
          h("button", { "aria-pressed": modo === "fecha" ? "true" : "false", onclick: () => { modo = "fecha"; pintaHoja(); } }, "Un día concreto")),
        h("div", { class: "lista" },
          modo === "semana" ? h("div", { class: "campo", style: "padding:12px 16px;border-bottom:1px solid var(--borde)" }, h("span", { style: "display:block;font-size:13px;color:var(--texto-suave);margin-bottom:8px" }, "Días"), dias)
            : campo("Fecha", h("input", { type: "date", value: c.fecha || hoy(), min: hoy(), onchange: (e) => (c.fecha = e.target.value) })),
          campo("Hora de la clase", h("input", { type: "time", value: hora5(c.hora), onchange: (e) => (c.hora = e.target.value) })),
          campo("Tipo de clase (opcional)", h("input", { type: "text", value: c.tipo || "", placeholder: "p. ej. WOD, Open, Halterofilia", oninput: (e) => (c.tipo = e.target.value) }),
            "Escríbelo solo si a esa hora hay varias clases distintas. Basta con una parte del nombre.")),
        h("div", { class: "lista", style: "margin-top:12px" },
          filaInterruptor("Reservar al abrir", "En el segundo exacto en que abren las reservas", c.reservar, (v) => (c.reservar = v)),
          filaInterruptor("Vigilar si está llena", "Se apunta a la lista de espera y reserva si alguien cancela", c.vigilar, (v) => (c.vigilar = v))),
        h("div", { class: "botones" },
          h("button", { class: "btn primario", style: "flex:1", onclick: (e) => conCarga(e.target, async () => {
            if (modo === "semana") { delete c.fecha; if (!c.dias.length) throw new Error("Elige al menos un día"); }
            else { c.dias = []; c.fecha = c.fecha || hoy(); }
            const clases = est.config.clases.filter((x) => x.id !== c.id);
            await guardar({ config: { clases: [...clases, c] } }, "Clase guardada");
            cerrar();
          }) }, "Guardar"),
          original ? h("button", { class: "btn peligro", onclick: (e) => conCarga(e.target, async () => {
            await guardar({ config: { clases: est.config.clases.filter((x) => x.id !== c.id) } }, "Clase eliminada");
            cerrar();
          }) }, "Eliminar") : null),
      );
    };
    pintaHoja();
    return cont;
  });
}

// ---------- Horario del box
async function cargaHorario(fecha) {
  horario = { fecha, datos: null, cargando: true, error: null };
  if (tab === "horario") pinta();
  try { horario.datos = await api("/horario?fecha=" + fecha); } catch (e) { horario.error = e.message; }
  horario.cargando = false;
  if (tab === "horario" && horario.fecha === fecha) pinta();
}

function vistaHorario() {
  const t = hoy();
  const sel = horario.fecha || t;
  const fechas = h("div", { class: "fechas" }, Array.from({ length: 14 }, (_, i) => sumaDias(t, i)).map((f) =>
    h("button", { "aria-pressed": f === sel ? "true" : "false", onclick: () => cargaHorario(f) }, h("small", {}, DIAS_CORTOS[diaSemana(f)]), h("b", {}, +f.slice(8)))));
  let cuerpo;
  if (horario.cargando || !horario.datos && !horario.error) cuerpo = h("div", { class: "lista" }, h("div", { class: "vacio" }, "Cargando horario…"));
  else if (horario.error) cuerpo = h("div", { class: "lista" }, h("div", { class: "vacio" }, horario.error));
  else if (!horario.datos.publicado) cuerpo = h("div", { class: "lista" }, h("div", { class: "vacio" }, "Este día aún no está publicado" + (horario.datos.primeraHoraPublicacion ? ` (WodBuster dice que abre: ${horario.datos.primeraHoraPublicacion})` : ".")));
  else {
    cuerpo = h("div", { class: "lista" }, horario.datos.clases.map((c) => {
      const chip = c.reservada ? h("span", { class: "chip ok" }, "Reservada") : c.enEspera ? h("span", { class: "chip aviso" }, "En espera") : c.llena ? h("span", { class: "chip error" }, "Llena") : h("span", { class: "chip" }, `${c.libres} libres`);
      const accion = (nombre, texto, cls = "") => h("button", { class: "btn peq " + cls, onclick: (e) => conCarga(e.target, async () => {
        await api("/accion", { method: "POST", body: { accion: nombre, fecha: c.fecha, id: c.id } });
        toast({ reservar: "Reservada", cancelar: "Cancelada", espera: "Apuntada a la lista de espera", noespera: "Fuera de la lista de espera" }[nombre]);
        cargaHorario(c.fecha);
      }) }, texto);
      const yaEnMisClases = est.config.clases.some((x) => hora5(x.hora) === hora5(c.hora) && (x.fecha === c.fecha || x.dias.includes(diaSemana(c.fecha))));
      return h("div", { class: "fila", style: "flex-wrap:wrap" },
        h("div", { class: "hora-grande" }, hora5(c.hora)),
        h("div", { class: "crece" }, h("div", { class: "titulo" }, c.nombre), h("div", { class: "detalle" }, `${c.ocupadas}/${c.plazas} plazas` + (c.listaEspera ? ` · ${c.listaEspera} en espera` : ""))),
        chip,
        h("div", { class: "botones", style: "width:100%;margin-top:4px" },
          c.reservada ? accion("cancelar", "Cancelar", "peligro")
            : c.enEspera ? (c.llena ? accion("noespera", "No avisar", "peligro") : accion("reservar", "Reservar", "primario"))
            : c.avisable ? accion("espera", "Avisar") : c.llena ? null : accion("reservar", "Reservar", "primario"),
          yaEnMisClases ? null : h("button", { class: "btn peq", onclick: (e) => conCarga(e.target, async () => {
            await guardar({ config: { clases: [...est.config.clases, { dias: [diaSemana(c.fecha)], hora: c.hora, tipo: c.nombre, reservar: true, vigilar: true }] } },
              `Añadida: ${DIAS[diaSemana(c.fecha)]} ${hora5(c.hora)}`);
          }) }, "＋ Mis clases")));
    }));
    if (!horario.datos.clases.length) cuerpo = h("div", { class: "lista" }, h("div", { class: "vacio" }, "No hay clases este día."));
  }
  const diag = h("div", { class: "botones" }, h("button", { class: "btn", onclick: (e) => conCarga(e.target, async () =>
    hojaDiagnostico("Diagnóstico de reservas", "Cómo reserva y avisa la web de WodBuster y el estado real de las clases de este día. Las listas de atletas salen solo como número. Cópialo y pásaselo a quien mantiene WodBot.",
      await api("/diagnostico-reservas?fecha=" + sel))) }, "Diagnóstico de reservas de este día"));
  return [h("header", { class: "cabecera" }, h("div", {}, h("h1", {}, "Horario"), h("div", { class: "sub" }, "Lo que hay en tu box ahora mismo"))), fechas, cuerpo, diag];
}

// ---------- Ausencias
function vistaAusencias() {
  const t = hoy();
  const lista = est.config.ausencias.filter((a) => a.fecha >= t).sort((a, b) => (a.fecha + (a.hora || "")).localeCompare(b.fecha + (b.hora || "")));
  const nueva = { fecha: sumaDias(t, 1), hora: "" };
  const quitar = (a) => guardar({ config: { ausencias: est.config.ausencias.filter((x) => x !== a) } }, "Ausencia eliminada").catch((e) => toast(e.message, true));
  return [
    h("header", { class: "cabecera" }, h("div", {}, h("h1", {}, "No voy"), h("div", { class: "sub" }, "Días o clases a los que no irás"))),
    h("div", { class: "lista" },
      campo("Fecha", h("input", { type: "date", value: nueva.fecha, min: t, onchange: (e) => (nueva.fecha = e.target.value) })),
      campo("Solo la clase de las… (opcional)", h("input", { type: "time", onchange: (e) => (nueva.hora = e.target.value) }), "Déjalo vacío para todo el día.")),
    h("div", { class: "botones" }, h("button", { class: "btn primario ancho", onclick: (e) => conCarga(e.target, () =>
      guardar({ config: { ausencias: [...est.config.ausencias, { fecha: nueva.fecha, hora: nueva.hora || null }] } }, "Anotado: no vas")) }, "Añadir")),
    h("p", { class: "ayuda" }, `El bot no reservará esas clases y, si ya estaban reservadas, las cancelará enseguida (antes del plazo de ${est.config.limiteCancelacionH} h).`),
    h("h2", {}, "Próximas ausencias"),
    lista.length ? h("div", { class: "lista" }, lista.map((a) => h("div", { class: "fila" },
      h("div", { class: "crece" }, h("div", { class: "titulo" }, fechaCorta(a.fecha)), h("div", { class: "detalle" }, a.hora ? `Clase de las ${hora5(a.hora)}` : "Todo el día")),
      h("button", { class: "btn peq peligro", onclick: () => quitar(a) }, "Quitar"))))
      : h("div", { class: "lista" }, h("div", { class: "vacio" }, "No has marcado ninguna ausencia.")),
  ];
}

// ---------- Ajustes
function vistaAjustes() {
  const c = structuredClone(est.config), s = est.secretos;
  const sec = { wbUsuario: s.wbUsuario, wbPassword: "", gmailUsuario: s.gmailUsuario, gmailPassword: "" };
  const num = (obj, k) => (e) => (obj[k] = Number(e.target.value));
  const txt = (obj, k) => (e) => (obj[k] = e.target.value);
  const guardaBtn = (fn, texto = "Guardar") => h("button", { class: "btn primario", onclick: (e) => conCarga(e.target, fn) }, texto);

  // Apertura
  const ap = c.apertura;
  const apCont = h("div");
  const horaSeg = (v, on) => h("input", { type: "time", step: 1, value: v || "12:00:00", onchange: (e) => on(e.target.value.length === 5 ? e.target.value + ":00" : e.target.value) });
  const pintaApertura = () => {
    const modos = [["diaria", "Cada día"], ["semanal", "Semanal"], ["antelacion", "Días antes"]];
    let campos;
    if (ap.modo === "diaria") {
      campos = [campo("Hora a la que se abre el día siguiente", horaSeg(ap.hora, (v) => (ap.hora = v)), "Ej.: cada día a las 20:00 se abren las clases de mañana.")];
    } else if (ap.modo === "semanal") {
      campos = [
        campo("Día en que se abre la semana siguiente", h("select", { onchange: (e) => (ap.dia = +e.target.value) }, DIAS.map((d, i) => h("option", { value: i, selected: i === ap.dia }, d)))),
        campo("Hora", horaSeg(ap.hora, (v) => (ap.hora = v)), "Ej.: el domingo a las 12:00 se abren todas las clases de lunes a domingo."),
      ];
    } else {
      campos = [
        campo("Días de antelación", h("input", { type: "number", min: 0, max: 30, value: ap.dias ?? 7, inputmode: "numeric", onchange: (e) => (ap.dias = +e.target.value) })),
        h("div", { class: "fila" }, h("div", { class: "crece" }, h("div", { class: "titulo" }, "A la misma hora que la clase"), h("div", { class: "detalle" }, "Si no, a una hora fija")),
          interruptor(!ap.hora, (v) => { ap.hora = v ? null : "12:00:00"; pintaApertura(); }, "Misma hora que la clase")),
        ap.hora ? campo("Hora fija", horaSeg(ap.hora, (v) => (ap.hora = v))) : null,
      ];
    }
    apCont.replaceChildren(
      h("div", { style: "padding:12px 16px;border-bottom:1px solid var(--borde)" }, h("div", { class: "segmentado" }, modos.map(([m, t]) =>
        h("button", { "aria-pressed": ap.modo === m ? "true" : "false", onclick: () => {
          if (m === "diaria") Object.assign(ap, { modo: m, hora: ap.hora || "20:00:00" });
          if (m === "semanal") Object.assign(ap, { modo: m, dia: ap.dia ?? 6, hora: ap.hora || "12:00:00" });
          if (m === "antelacion") Object.assign(ap, { modo: m, dias: ap.dias ?? 7, hora: ap.hora ?? null });
          pintaApertura();
        } }, t)))),
      ...campos.filter(Boolean),
    );
  };
  pintaApertura();

  const eventos = new Set(c.eventos);
  return [
    h("header", { class: "cabecera" }, h("div", {}, h("h1", {}, "Ajustes"))),

    h("h2", {}, "Cuenta de WodBuster"),
    h("div", { class: "lista" },
      campo("Email de WodBuster", h("input", { type: "email", value: sec.wbUsuario, autocomplete: "username", oninput: txt(sec, "wbUsuario") })),
      campo("Contraseña de WodBuster", h("input", { type: "password", placeholder: s.tieneWbPassword ? "•••••• (guardada)" : "", autocomplete: "current-password", oninput: txt(sec, "wbPassword") })),
      campo("Dirección de tu box (opcional)", h("input", { type: "url", value: c.boxUrl, placeholder: "https://tubox.wodbuster.com", oninput: txt(c, "boxUrl") }),
        "Si la dejas vacía, la detecto al probar la conexión (si solo tienes un box).")),
    h("div", { class: "botones" },
      guardaBtn(async () => { await guardar({ config: { boxUrl: c.boxUrl }, secretos: { wbUsuario: sec.wbUsuario, wbPassword: sec.wbPassword } }); }),
      h("button", { class: "btn", onclick: (e) => conCarga(e.target, async () => {
        if (sec.wbPassword || sec.wbUsuario !== s.wbUsuario || c.boxUrl !== est.config.boxUrl) await guardar({ config: { boxUrl: c.boxUrl }, secretos: { wbUsuario: sec.wbUsuario, wbPassword: sec.wbPassword } });
        const r = await api("/probar", { method: "POST" });
        toast(`Conectado a ${r.boxUrl.replace(/^https?:\/\//, "")} · ${r.clasesHoy} clases hoy`);
        refresca().then(pinta);
      }) }, "Probar conexión"),
      h("button", { class: "btn", onclick: (e) => conCarga(e.target, diagnosticoLogin) }, "Diagnóstico del login")),
    h("p", { class: "ayuda" }, "Tu contraseña se guarda solo en tu copia de WodBot, en tu cuenta de Cloudflare. Nunca se muestra."),

    h("h2", {}, "¿Cuándo abre tu box las reservas?"),
    h("div", { class: "lista" }, apCont),
    h("div", { class: "botones" },
      guardaBtn(() => guardar({ config: { apertura: ap } })),
      h("button", { class: "btn", onclick: (e) => conCarga(e.target, detectar) }, "Preguntar a WodBuster")),

    h("h2", {}, "Cancelación"),
    h("div", { class: "lista" },
      campo("Se puede cancelar hasta (horas antes de la clase)", h("input", { type: "number", min: 0, step: 0.5, inputmode: "decimal", value: c.limiteCancelacionH, onchange: num(c, "limiteCancelacionH") })),
      campo("Recordatorio antes del límite (horas, 0 = no)", h("input", { type: "number", min: 0, step: 0.5, inputmode: "decimal", value: c.recordatorioH, onchange: num(c, "recordatorioH") }),
        "Te aviso por email de que tienes clase, por si quieres cancelar a tiempo.")),
    h("div", { class: "botones" }, guardaBtn(() => guardar({ config: { limiteCancelacionH: c.limiteCancelacionH, recordatorioH: c.recordatorioH } }))),

    h("h2", {}, "Vigilancia de clases llenas"),
    h("div", { class: "lista" },
      campo("Mirar cada (segundos, mínimo 2)", h("input", { type: "number", min: 2, max: 600, inputmode: "numeric", value: c.intervaloVigilanciaS, onchange: num(c, "intervaloVigilanciaS") })),
      filaInterruptor("Apuntarme a la lista de espera", "Si la clase está llena (función experimental)", c.listaEspera, (v) => (c.listaEspera = v))),
    h("div", { class: "botones" }, h("button", { class: "btn", onclick: (e) => conCarga(e.target, async () => {
      await api("/prueba-vigilancia", { method: "POST" });
      toast("Prueba lanzada: mira Actividad en Inicio en unos segundos");
      setTimeout(() => { refresca(); }, 5000);
    }) }, "Probar la vigilancia")),
    h("p", { class: "ayuda" }, "Cuanto más bajo, antes cogerás una plaza que se libere, pero más veces se consulta WodBuster. Recomendado 3 s. Si WodBuster rechaza consultas (403), el bot va algo más despacio un rato y luego recupera el ritmo solo."),
    h("div", { class: "botones" }, guardaBtn(() => guardar({ config: { intervaloVigilanciaS: c.intervaloVigilanciaS, listaEspera: c.listaEspera } }))),

    h("h2", {}, "Vigilar sin dispositivo encendido"),
    h("p", { class: "ayuda" }, "Un servicio gratuito (por ejemplo cron-job.org) puede llamar al bot cada minuto; en cada llamada el bot vigila unos 25 s. Primero comprueba si WodBuster lo deja pasar: crea en ese servicio una tarea con la «URL de prueba», pulsa «Test run» y mira la respuesta: «HTTP 200» = funciona; «desafío anti-bots» = WodBuster lo bloquea. Si funciona, crea la tarea de verdad con la «URL del bot», cada minuto y con el tiempo de espera máximo (30 s). La URL del bot lleva una clave: no la compartas."),
    h("div", { class: "botones" },
      h("button", { class: "btn", onclick: () => copia(`${location.origin}/api/sondeo-publico`) }, "Copiar URL de prueba"),
      h("button", { class: "btn", onclick: (e) => conCarga(e.target, async () => copia((await api("/enlace-externo")).url)) }, "Copiar URL del bot")),
    est.latidoExterno ? h("p", { class: "ayuda" }, `Última llamada externa: ${new Date(est.latidoExterno).toLocaleString("es-ES")}`) : null,

    h("h2", {}, "Avisos por email"),
    h("div", { class: "lista" },
      campo("Tu Gmail (envía los avisos)", h("input", { type: "email", value: sec.gmailUsuario, placeholder: "tu@gmail.com", oninput: txt(sec, "gmailUsuario") })),
      campo("Contraseña de aplicación de Gmail", h("input", { type: "password", placeholder: s.tieneGmailPassword ? "•••••• (guardada)" : "16 letras", oninput: txt(sec, "gmailPassword") }),
        h("span", {}, "No es tu contraseña normal. Créala en ", h("a", { href: "https://myaccount.google.com/apppasswords", target: "_blank", rel: "noopener" }, "myaccount.google.com/apppasswords"), " (necesita la verificación en dos pasos).")),
      campo("Enviar los avisos a (opcional)", h("input", { type: "email", value: c.emailDestino, placeholder: "Si está vacío, a tu Gmail", oninput: txt(c, "emailDestino") }))),
    h("div", { class: "lista", style: "margin-top:12px" }, Object.entries(EVENTOS).map(([k, t]) =>
      filaInterruptor(t, null, eventos.has(k), (v) => (v ? eventos.add(k) : eventos.delete(k))))),
    h("div", { class: "botones" },
      guardaBtn(() => guardar({ config: { emailDestino: c.emailDestino, eventos: [...eventos] }, secretos: { gmailUsuario: sec.gmailUsuario, gmailPassword: sec.gmailPassword } })),
      h("button", { class: "btn", onclick: (e) => conCarga(e.target, async () => {
        await api("/config", { method: "PUT", body: { config: { emailDestino: c.emailDestino, eventos: [...eventos] }, secretos: { gmailUsuario: sec.gmailUsuario, gmailPassword: sec.gmailPassword } } });
        const r = await api("/probar-email", { method: "POST" });
        toast(`Email de prueba enviado a ${r.destino}`);
      }) }, "Enviar prueba")),

    h("h2", {}, "Avanzado"),
    h("div", { class: "lista" },
      filaInterruptor("Permitir cambiar la reserva del día", "Si ya tienes otra clase ese día, moverla a esta", c.permitirCambio, (v) => (c.permitirCambio = v)),
      campo("Insistir tras la apertura (segundos)", h("input", { type: "number", min: 10, max: 600, value: c.ventanaReintentoS, onchange: num(c, "ventanaReintentoS") })),
      campo("Empezar a pedir antes de la hora (milisegundos)", h("input", { type: "number", min: 0, max: 2000, value: c.adelantoMs, onchange: num(c, "adelantoMs") })),
      campo("Días a vigilar por delante", h("input", { type: "number", min: 1, max: 14, value: c.diasVista, onchange: num(c, "diasVista") })),
      campo("Zona horaria", h("input", { type: "text", value: c.zona, oninput: txt(c, "zona") }))),
    h("div", { class: "botones" },
      guardaBtn(() => guardar({ config: { permitirCambio: c.permitirCambio, ventanaReintentoS: c.ventanaReintentoS, adelantoMs: c.adelantoMs, diasVista: c.diasVista, zona: c.zona } })),
      h("a", { class: "btn", href: `/api/diagnostico?fecha=${hoy()}`, target: "_blank" }, "Diagnóstico")),

    h("h2", {}, "Sesión"),
    h("div", { class: "botones" }, h("button", { class: "btn peligro", onclick: async () => { await api("/logout", { method: "POST" }).catch(() => {}); pintaLogin(); } }, "Cerrar sesión")),
    h("p", { class: "ayuda", style: "margin-top:24px" }, "WodBot no es una app oficial de WodBuster. Úsalo respetando las normas de tu box."),
  ];
}

function hojaDiagnostico(titulo, ayuda, datos) {
  const texto = JSON.stringify(datos, null, 1);
  abreHoja(titulo, () => h("div", {},
    h("p", { class: "ayuda", style: "margin:0 4px 10px" }, ayuda),
    h("pre", { style: "white-space:pre-wrap;word-break:break-all;font-size:12px;background:var(--superficie);border:1px solid var(--borde);border-radius:var(--radio-peq);padding:12px;max-height:50dvh;overflow:auto" }, texto),
    h("div", { class: "botones" }, h("button", { class: "btn primario ancho", onclick: async () => {
      try { await navigator.clipboard.writeText(texto); toast("Copiado"); } catch { toast("No se pudo copiar: selecciona el texto a mano", true); }
    } }, "Copiar"))));
}

async function diagnosticoLogin() {
  const texto = JSON.stringify(await api("/diagnostico-login"), null, 1);
  abreHoja("Diagnóstico del login", () => h("div", {},
    h("p", { class: "ayuda", style: "margin:0 4px 10px" }, "Así ve WodBot la página de login de WodBuster y lo que responde al intentar entrar (te puede llegar un email de «nuevo inicio de sesión»). No incluye tu contraseña, tu email ni los valores de seguridad. Cópialo y pásaselo a quien mantiene WodBot."),
    h("pre", { style: "white-space:pre-wrap;word-break:break-all;font-size:12px;background:var(--superficie);border:1px solid var(--borde);border-radius:var(--radio-peq);padding:12px;max-height:50dvh;overflow:auto" }, texto),
    h("div", { class: "botones" }, h("button", { class: "btn primario ancho", onclick: async () => {
      try { await navigator.clipboard.writeText(texto); toast("Copiado"); } catch { toast("No se pudo copiar: selecciona el texto a mano", true); }
    } }, "Copiar"))));
}

async function detectar() {
  const r = await api("/detectar");
  abreHoja("Lo que dice WodBuster", () => h("div", {},
    h("div", { class: "lista" }, r.dias.map((d) => h("div", { class: "fila" },
      h("div", { class: "crece" }, h("div", { class: "titulo" }, fechaCorta(d.fecha)),
        h("div", { class: "detalle" }, d.publicado ? `Publicado · ${d.clases} clases` : d.abreEnSegundos != null ? `Abre ${cuandoEs(Date.now() + d.abreEnSegundos * 1000)}` : d.abre ? `Abre: ${d.abre}` : "Aún no publicado")),
      h("span", { class: "chip " + (d.publicado ? "ok" : "") }, d.publicado ? "Abierto" : "Cerrado")))),
    h("p", { class: "ayuda" }, "Mira qué día es el último abierto y cuándo abre el siguiente, y elige arriba la regla que encaje.")));
}

// ------------------------------------------------------------------ arranque
async function inicia() {
  try {
    const ses = await api("/sesion");
    if (!ses.autenticado) return pintaLogin(ses.configurado);
    est = await api("/estado");
    if (vigilanteActivo()) arrancaVigilante();
    pinta();
    if (tab === "horario") cargaHorario(hoy());
  } catch (e) {
    document.getElementById("app").replaceChildren(h("div", { class: "login" }, h("div", { class: "caja" }, h("h1", {}, "Sin conexión"), h("p", {}, e.message),
      h("button", { class: "btn primario", onclick: inicia }, "Reintentar"))));
  }
}

document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && est) refresca(); });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
inicia();
