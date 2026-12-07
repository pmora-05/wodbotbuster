// El "cerebro" del bot: un Durable Object de Cloudflare que guarda tu configuración
// y se despierta con alarmas para reservar, vigilar, cancelar y avisar.
import { DurableObject } from "cloudflare:workers";
import {
  aperturaDe, ausente, buscaClase, claveDe, describe, esLlena, esReintentable, inicio,
  limiteCancelacion, Objetivo, objetivos,
} from "./planner";
import { enviarEmail } from "./smtp";
import { fechaCorta, hhmm, local, normalizaHora, sumaDias } from "./time";
import { CONFIG_INICIAL, Config, Env, Evento, Secretos } from "./types";
import {
  Clase, Cookies, Dia, ESTADO_CAMBIABLE, LoginError, SinPresupuesto, Bloqueo, WodBuster, WodBusterError,
} from "./wodbuster";

const PREPARACION_MS = 60_000; // se prepara 1 min antes de cada apertura
const MIN_ANTES_DE_CLASE_MS = 10 * 60_000; // no reserva clases que empiezan en menos de 10 min
const CADA_CANCELACIONES_MS = 5 * 60_000;
const SESION_DIAS = 90;

const espera = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

type ResultadoReserva = "ok" | "ya" | "lleno" | "reintentar" | "no_existe" | "cambio" | "error";

export class BotDO extends DurableObject<Env> {
  private sql: SqlStorage;
  private ultimoError = "";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, tipo TEXT, texto TEXT);
      CREATE TABLE IF NOT EXISTS marcas (k TEXT PRIMARY KEY, v TEXT, ts INTEGER);
      CREATE TABLE IF NOT EXISTS buzon (id INTEGER PRIMARY KEY AUTOINCREMENT, asunto TEXT, cuerpo TEXT, intentos INTEGER DEFAULT 0);
    `);
  }

  // ------------------------------------------------------------------ almacenamiento
  private async config(): Promise<Config> {
    const c = { ...CONFIG_INICIAL, ...((await this.ctx.storage.get<Config>("config")) ?? {}) };
    c.intervaloVigilanciaS = Math.min(600, Math.max(2, +c.intervaloVigilanciaS || 3)); // más rápido, WodBuster bloquea
    return c;
  }
  private async secretos(): Promise<Secretos> {
    return (await this.ctx.storage.get<Secretos>("secretos")) ?? {};
  }

  private marca(k: string, v = "1") {
    this.sql.exec("INSERT OR REPLACE INTO marcas (k, v, ts) VALUES (?, ?, ?)", k, v, Date.now());
  }
  /** Hace cuántos ms se puso la marca (Infinity si no existe). */
  private edadMarca(k: string): number {
    const r = this.sql.exec<{ ts: number }>("SELECT ts FROM marcas WHERE k = ?", k).toArray();
    return r.length ? Date.now() - r[0].ts : Infinity;
  }
  private borraMarca(k: string) {
    this.sql.exec("DELETE FROM marcas WHERE k = ?", k);
  }
  private tieneMarca(k: string): string | null {
    const r = this.sql.exec<{ v: string }>("SELECT v FROM marcas WHERE k = ?", k).toArray();
    return r.length ? r[0].v : null;
  }

  private log(tipo: string, texto: string) {
    console.log(`[${tipo}] ${texto}`);
    this.sql.exec("INSERT INTO log (ts, tipo, texto) VALUES (?, ?, ?)", Date.now(), tipo, texto);
    this.sql.exec("DELETE FROM log WHERE id <= (SELECT MAX(id) - 300 FROM log)");
  }

  private async notificar(evento: Evento | "prueba", asunto: string, cuerpo: string) {
    this.log(evento, asunto);
    const cfg = await this.config();
    if (evento !== "prueba" && !cfg.eventos.includes(evento)) return;
    // Los emails salen en otra ejecución, para no retrasar nunca una reserva
    this.sql.exec("INSERT INTO buzon (asunto, cuerpo) VALUES (?, ?)", asunto, cuerpo);
  }

  private async cliente(cfg: Config): Promise<WodBuster> {
    const s = await this.secretos();
    const cookies = new Cookies((await this.ctx.storage.get<any[]>("cookies")) ?? []);
    const wb = new WodBuster(cfg.boxUrl, s.wbUsuario ?? "", s.wbPassword ?? "", cookies, this.env.WODBUSTER_ORIGIN || undefined);
    wb.idAtleta = (await this.ctx.storage.get<string>("idAtleta")) ?? undefined;
    return wb;
  }
  private async guardaCookies(wb: WodBuster) {
    await this.ctx.storage.put("cookies", wb.cookies.lista);
    if (wb.idAtleta) await this.ctx.storage.put("idAtleta", wb.idAtleta);
  }

  // ------------------------------------------------------------------ alarmas
  async alarm() {
    try {
      if (await this.ctx.storage.get("pruebaAlarma")) {
        await this.ctx.storage.delete("pruebaAlarma");
        const cfg = await this.config();
        const wb = await this.cliente(cfg);
        try { this.log("info", `Prueba · bot en segundo plano: ${await wb.sondeo(local(Date.now(), cfg.zona).fecha)}`); }
        catch (e: any) { this.log("info", `Prueba · bot en segundo plano: error ${e?.message ?? e}`); }
        await this.guardaCookies(wb);
        const origen = await this.ctx.storage.get<string>("origen");
        if (origen) {
          try {
            const r = await fetch(`${origen}/api/interno/sondeo`, { headers: { "X-Interno": await this.firmaInterna() } });
            const t = await r.text();
            let txt = `HTTP ${r.status} ${t.slice(0, 100)}`;
            try { txt = JSON.parse(t).r ?? txt; } catch {}
            this.log("info", `Prueba · segundo plano a través de la app: ${txt}`);
          } catch (e: any) { this.log("info", `Prueba · segundo plano a través de la app: error ${e?.message ?? e}`); }
        }
        return;
      }
      await this.tick();
    } catch (e: any) {
      this.log("error", `Error interno: ${e?.message ?? e}`);
    } finally {
      await this.programar();
    }
  }

  /** Decide cuándo despertarse la próxima vez. */
  private async programar() {
    const cfg = await this.config();
    const ahora = Date.now();
    const candidatos: number[] = [];
    if (this.sql.exec("SELECT 1 FROM buzon LIMIT 1").toArray().length) candidatos.push(ahora + 1000);
    if (cfg.activo) {
      const ap = this.proximasAperturas(cfg, ahora, 8 * 24)[0];
      if (ap) candidatos.push(ap.ts - PREPARACION_MS);
      candidatos.push((await this.ctx.storage.get<number>("proxVigilancia")) ?? ahora);
      candidatos.push((await this.ctx.storage.get<number>("proxCancelaciones")) ?? ahora);
    }
    if (!candidatos.length) { await this.ctx.storage.deleteAlarm(); return; }
    await this.ctx.storage.setAlarm(Math.max(ahora + 200, Math.min(...candidatos)));
  }

  /** Segundos que se suman al intervalo tras rechazos recientes de WodBuster (baja solo con el tiempo). */
  private async ritmoExtra(): Promise<number> {
    const extra = (await this.ctx.storage.get<number>("ritmoExtra")) ?? 0;
    if (!extra) return 0;
    const pasados = Math.floor((Date.now() - ((await this.ctx.storage.get<number>("ultimo403")) ?? 0)) / (10 * 60_000));
    const ahora = Math.max(0, extra - 2 * pasados);
    if (ahora !== extra) {
      await this.ctx.storage.put("ritmoExtra", ahora);
      await this.ctx.storage.put("ultimo403", Date.now());
    }
    return ahora;
  }

  /** Un dispositivo con la app abierta ha llamado hace poco: él despierta al bot (WodBuster solo deja pasar así). */
  private async hayVigilante(): Promise<boolean> {
    return Date.now() - ((await this.ctx.storage.get<number>("latido")) ?? 0) < 3 * 60_000;
  }

  /** Próximo momento en que el bot necesita trabajar. */
  private async proximoTrabajo(): Promise<number> {
    const cfg = await this.config();
    const ahora = Date.now();
    const c: number[] = [ahora + 60_000];
    if (cfg.activo) {
      const ap = this.proximasAperturas(cfg, ahora, 8 * 24)[0];
      if (ap) c.push(ap.ts - PREPARACION_MS);
      c.push((await this.ctx.storage.get<number>("proxVigilancia")) ?? ahora);
      c.push((await this.ctx.storage.get<number>("proxCancelaciones")) ?? ahora);
    }
    return Math.max(ahora + 1000, Math.min(...c));
  }

  private async tick(origen: "alarma" | "navegador" = "alarma") {
    const cfg = await this.config();
    const ahora = Date.now();
    if (origen === "alarma" && (await this.hayVigilante())) { await this.enviarBuzon(); return; }
    if (cfg.activo) {
      const ap = this.proximasAperturas(cfg, ahora, 1)[0];
      if (ap && ap.ts - ahora <= PREPARACION_MS) {
        await this.reservarEnApertura(cfg, ap.ts, ap.objs);
        return; // el resto (emails, vigilancia) en la siguiente ejecución
      }
    }
    await this.enviarBuzon();
    if (!cfg.activo) return;
    const wb = await this.cliente(cfg);
    try {
      if (ahora >= ((await this.ctx.storage.get<number>("proxCancelaciones")) ?? 0)) {
        await this.ctx.storage.put("proxCancelaciones", ahora + CADA_CANCELACIONES_MS);
        await this.gestionarCancelaciones(cfg, wb);
      }
      if (ahora >= ((await this.ctx.storage.get<number>("proxVigilancia")) ?? 0)) {
        const hayAlgo = await this.vigilar(cfg, wb);
        const frenado = origen === "alarma" && Date.now() < ((await this.ctx.storage.get<number>("frenoHasta")) ?? 0);
        if (!frenado) await this.ctx.storage.delete(["freno", "frenoHasta"]);
        const base = (cfg.intervaloVigilanciaS + (await this.ritmoExtra())) * 1000 * (frenado ? ((await this.ctx.storage.get<number>("freno")) ?? 1) : 1);
        const prox = hayAlgo ? base * (0.8 + Math.random() * 0.4) : CADA_CANCELACIONES_MS;
        await this.ctx.storage.put("proxVigilancia", Date.now() + prox);
      }
      await this.ctx.storage.delete("erroresSeguidos");
      if (origen === "navegador") await this.ctx.storage.delete(["freno", "frenoHasta"]);
    } catch (e: any) {
      await this.trataError(e, origen);
    } finally {
      await this.guardaCookies(wb);
    }
  }

  private async trataError(e: any, origen: "alarma" | "navegador" = "alarma") {
    if (e instanceof SinPresupuesto) return;
    if (e instanceof Bloqueo && origen === "navegador") {
      // Ritmo automático: cada rechazo suma 2 s al intervalo (hasta +10 s); se recupera a los 10 min sin rechazos
      const cfg = await this.config();
      const extra = Math.min(10, (await this.ritmoExtra()) + 2);
      await this.ctx.storage.put("ritmoExtra", extra);
      await this.ctx.storage.put("ultimo403", Date.now());
      const espera = cfg.intervaloVigilanciaS + extra;
      await this.ctx.storage.put("proxVigilancia", Date.now() + espera * 1000);
      this.log("aviso", `${e.message}. Reintento en ${espera} s y miro algo más despacio un rato.`);
      return;
    }
    if (e instanceof Bloqueo) {
      // Frenar: pausa de 15 min y, durante 24 h, vigilar el doble de despacio (hasta x8)
      const freno = Math.min(8, ((await this.ctx.storage.get<number>("freno")) ?? 1) * 2);
      await this.ctx.storage.put("freno", freno);
      await this.ctx.storage.put("frenoHasta", Date.now() + 24 * 3600_000);
      await this.ctx.storage.put("proxVigilancia", Date.now() + 15 * 60_000);
      this.log("aviso", `${e.message}. Pauso 15 min y durante 24 h miraré cada ~${(await this.config()).intervaloVigilanciaS * freno} s.`);
      if (!this.tieneMarca("aviso-bloqueo")) {
        this.marca("aviso-bloqueo");
        await this.notificar("error", "WodBuster está frenando al bot",
          `${e.message}. He bajado el ritmo de consultas. Si se repite, sube «Mirar cada (segundos)» en Ajustes.`);
      }
      return;
    }
    const n = ((await this.ctx.storage.get<number>("erroresSeguidos")) ?? 0) + 1;
    await this.ctx.storage.put("erroresSeguidos", n);
    const pausa = Math.min(10 * 60_000, 15_000 * 2 ** Math.min(n, 6));
    await this.ctx.storage.put("proxVigilancia", Date.now() + pausa);
    this.log("aviso", `${e?.message ?? e} (reintento en ${Math.round(pausa / 1000)} s)`);
    if (e instanceof LoginError && n === 1) await this.notificar("error", "No puedo entrar en WodBuster", String(e.message));
    if (n === 8) await this.notificar("error", "WodBot tiene problemas para conectar", `Último error: ${e?.message ?? e}`);
  }

  private async enviarBuzon() {
    const filas = this.sql.exec<{ id: number; asunto: string; cuerpo: string; intentos: number }>(
      "SELECT * FROM buzon ORDER BY id LIMIT 3").toArray();
    if (!filas.length) return;
    const cfg = await this.config();
    const s = await this.secretos();
    if (!s.gmailUsuario || !s.gmailPassword) {
      this.sql.exec("DELETE FROM buzon");
      return;
    }
    for (const f of filas) {
      try {
        await enviarEmail({
          usuario: s.gmailUsuario, password: s.gmailPassword,
          host: this.env.SMTP_HOST, port: this.env.SMTP_PORT ? +this.env.SMTP_PORT : undefined,
          tls: this.env.SMTP_TLS !== "off",
        }, cfg.emailDestino || s.gmailUsuario, `WodBot · ${f.asunto}`, `${f.cuerpo}\n\n— WodBot`);
        this.sql.exec("DELETE FROM buzon WHERE id = ?", f.id);
      } catch (e: any) {
        if (f.intentos >= 4) {
          this.sql.exec("DELETE FROM buzon WHERE id = ?", f.id);
          this.log("error", `No pude enviar el email "${f.asunto}": ${e?.message ?? e}`);
        } else {
          this.sql.exec("UPDATE buzon SET intentos = intentos + 1 WHERE id = ?", f.id);
        }
      }
    }
  }

  // ------------------------------------------------------------------ aperturas
  proximasAperturas(cfg: Config, desde: number, horas: number): { ts: number; objs: Objetivo[] }[] {
    const hoy = local(desde, cfg.zona).fecha;
    const fin = sumaDias(hoy, 21);
    const grupos = new Map<number, Objetivo[]>();
    for (const o of objetivos(cfg, hoy, fin)) {
      if (!o.clase.reservar || ausente(cfg, o.fecha, o.hora)) continue;
      const ts = aperturaDe(cfg, o);
      if (ts + cfg.ventanaReintentoS * 1000 < desde || ts > desde + horas * 3600_000) continue;
      if (inicio(cfg, o.fecha, o.hora) < desde) continue;
      if (this.tieneMarca(`apertura:${o.clave}`)) continue;
      grupos.set(ts, [...(grupos.get(ts) ?? []), o]);
    }
    return [...grupos.entries()].sort((a, b) => a[0] - b[0]).map(([ts, objs]) => ({ ts, objs }));
  }

  private async intentaReservar(cfg: Config, wb: WodBuster, o: Objetivo, dia: Dia, origen: string): Promise<ResultadoReserva> {
    const clase = buscaClase(dia, o);
    if (!clase) return "no_existe";
    if (clase.reservada) { this.marca(`reservada:${o.clave}`); return "ya"; }
    if (clase.llena) return "lleno";
    const mover = clase.estado === ESTADO_CAMBIABLE;
    if (mover && !cfg.permitirCambio) {
      if (!this.tieneMarca(`aviso-cambio:${o.clave}`)) {
        this.marca(`aviso-cambio:${o.clave}`);
        await this.notificar("error", `No reservo ${describe(o)}: ya tienes otra clase ese día`,
          `La clase ${clase.nombre} ${fechaCorta(o.fecha)} ${hhmm(o.hora)} tiene plaza, pero WodBuster solo deja cambiar tu otra reserva de ese día a esta. Si quieres que lo haga, activa "Permitir cambiar la reserva del día" en Ajustes.`);
      }
      return "cambio";
    }
    const t0 = Date.now();
    const r = await wb.reservar(clase, mover);
    if (r.ok) {
      // Comprobar en WodBuster que de verdad aparece reservada antes de darlo por hecho
      try {
        const ahora = buscaClase(await wb.dia(o.fecha), o);
        if (ahora && !ahora.reservada) {
          this.log("aviso", `WodBuster respondió OK pero ${describe(o)} no aparece reservada: reintento`);
          return "reintentar";
        }
      } catch (e) {
        if (e instanceof Bloqueo || e instanceof SinPresupuesto) throw e;
      }
      this.marca(`reservada:${o.clave}`);
      const lim = local(limiteCancelacion(cfg, o.fecha, o.hora), cfg.zona);
      const evento: Evento = origen === "vigilancia" ? "plaza" : "reserva";
      await this.notificar(evento, `${evento === "plaza" ? "¡Plaza conseguida!" : "Reservada"}: ${clase.nombre} ${fechaCorta(o.fecha)} ${hhmm(o.hora)}`,
        `He reservado ${clase.nombre} el ${fechaCorta(o.fecha)} a las ${hhmm(o.hora)}${mover ? " (cambiando tu otra reserva de ese día)" : ""}.\n` +
        `Si no vas a ir, cancela antes del ${fechaCorta(lim.fecha)} a las ${hhmm(lim.hora)}, o márcalo como ausencia en la app y la cancelo yo.`);
      this.log("info", `Reserva confirmada en ${Date.now() - t0} ms (${origen})`);
      return "ok";
    }
    this.log("aviso", `WodBuster rechazó ${describe(o)}: ${r.mensaje || "sin mensaje"}`);
    if (esReintentable(r.mensaje)) return "reintentar";
    if (esLlena(r.mensaje)) return "lleno";
    this.ultimoError = r.mensaje;
    return "error";
  }

  private async apuntarListaEspera(cfg: Config, wb: WodBuster, o: Objetivo, dia: Dia) {
    const clase = buscaClase(dia, o);
    if (!clase || clase.reservada) return;
    if (clase.enEspera) { this.marca(`espera:${o.clave}`); return; } // ya estás en la lista (desde el bot o desde la app)
    if (!cfg.listaEspera || !o.clase.vigilar || !clase.avisable) return;
    // Si un intento falló, se reintenta cada 2 minutos (como mucho 5 veces)
    const intentos = Number(this.tieneMarca(`espera-int:${o.clave}`) ?? 0);
    const ultimo = Number(this.tieneMarca(`espera-ts:${o.clave}`) ?? 0);
    if (this.tieneMarca(`espera:${o.clave}`) || intentos >= 5 || Date.now() - ultimo < 120_000) return;
    this.marca(`espera-int:${o.clave}`, String(intentos + 1));
    this.marca(`espera-ts:${o.clave}`, String(Date.now()));
    let ok = false, motivo = "";
    try {
      const r = await wb.listaEspera(clase);
      ok = r.ok; motivo = r.mensaje;
    } catch (e: any) {
      if (e instanceof SinPresupuesto || e instanceof Bloqueo) throw e;
      motivo = e?.message ?? String(e);
    }
    const que = `${clase.nombre} ${fechaCorta(o.fecha)} ${hhmm(o.hora)}`;
    if (ok) this.marca(`espera:${o.clave}`);
    else this.log("aviso", `No pude ponerte en «Avisar» en ${que} (intento ${intentos + 1}/5): ${motivo || "sin mensaje"}`);
    if (ok) {
      await this.notificar("lista_espera", `En lista de espera: ${que}`,
        `La clase ${que} está llena (${clase.ocupadas}/${clase.plazas}). Te he apuntado a la lista de espera de WodBuster y además la vigilo cada ~${cfg.intervaloVigilanciaS} s para reservar en cuanto haya hueco.`);
    } else if (intentos === 0) {
      await this.notificar("lleno", `Clase llena: ${que}`,
        `La clase ${que} está llena (${clase.ocupadas}/${clase.plazas}). No pude apuntarte a la lista de espera (${motivo || "WodBuster no lo permite para esta clase"}), pero la vigilo cada ~${cfg.intervaloVigilanciaS} s y la reservo si alguien cancela.`);
    }
  }

  /** Espera al instante exacto de apertura y reserva lo antes posible. */
  async reservarEnApertura(cfg: Config, apertura: number, objs: Objetivo[]): Promise<Record<string, string>> {
    const wb = await this.cliente(cfg);
    const resultados: Record<string, string> = {};
    let pendientes = [...objs];
    let objetivoTs = apertura;
    const yaEmpezado = Date.now() > apertura;
    if (!yaEmpezado) this.log("info", `Preparando apertura (${pendientes.map(describe).join(", ")})`);
    try {
      await wb.asegurarSesion();
      await this.guardaCookies(wb);
      const fechas = [...new Set(pendientes.map((o) => o.fecha))].sort();
      if (!yaEmpezado) {
        // Calienta la conexión y usa el reloj de WodBuster si nos dice cuánto falta
        const d = await wb.dia(fechas[0]);
        const s = d.segundosHastaPublicacion;
        if (!d.publicado && typeof s === "number" && s > 0 && s < 600) {
          const tsServidor = Date.now() + s * 1000;
          if (Math.abs(tsServidor - objetivoTs) > 1000) {
            this.log("info", `WodBuster dice que abre en ${s.toFixed(1)} s (diferencia con tu regla: ${((tsServidor - objetivoTs) / 1000).toFixed(1)} s)`);
          }
          objetivoTs = Math.min(objetivoTs, tsServidor);
        }
        if (objetivoTs - Date.now() > 25_000) {
          await espera(objetivoTs - Date.now() - 20_000);
          await wb.dia(fechas[0]); // mantiene viva la conexión
        }
        await espera(objetivoTs - cfg.adelantoMs - Date.now());
      }

      const fin = apertura + cfg.ventanaReintentoS * 1000;
      let algunoPublicado = false;
      while (pendientes.length && Date.now() < fin) {
        // Mientras no haya nada publicado, pregunta solo por el primer día (ahorra peticiones)
        const fechasRonda = [...new Set(pendientes.map((o) => o.fecha))].sort();
        for (const fecha of algunoPublicado ? fechasRonda : fechasRonda.slice(0, 1)) {
          let dia: Dia;
          try { dia = await wb.dia(fecha); } catch (e) {
            if (e instanceof SinPresupuesto || e instanceof Bloqueo) throw e;
            this.log("aviso", `Error leyendo el horario: ${(e as Error).message}`);
            continue;
          }
          if (!dia.publicado) continue;
          algunoPublicado = true;
          for (const o of pendientes.filter((x) => x.fecha === fecha)) {
            let r: ResultadoReserva;
            try { r = await this.intentaReservar(cfg, wb, o, dia, "apertura"); } catch (e) {
              if (e instanceof SinPresupuesto || e instanceof Bloqueo) throw e;
              this.log("aviso", `Error reservando ${describe(o)}: ${(e as Error).message}`);
              continue;
            }
            if (r === "reintentar") continue;
            if (r === "no_existe" && Date.now() < objetivoTs + 10_000) continue;
            resultados[o.clave] = r;
            pendientes = pendientes.filter((x) => x !== o);
            this.marca(`apertura:${o.clave}`, r);
            if (r === "lleno") await this.apuntarListaEspera(cfg, wb, o, dia);
            if (r === "no_existe") await this.notificar("error", `No encuentro la clase ${describe(o)}`,
              `El horario del ${fechaCorta(o.fecha)} está publicado, pero no hay ninguna clase a las ${hhmm(o.hora)}${o.clase.tipo ? ` que contenga "${o.clase.tipo}"` : ""}.`);
            if (r === "error") await this.notificar("error", `No pude reservar ${describe(o)}`, `WodBuster respondió: ${this.ultimoError || "sin mensaje"}`);
          }
        }
        if (pendientes.length) await espera(Date.now() < objetivoTs + 15_000 ? 120 : 1000);
      }
      for (const o of pendientes) {
        resultados[o.clave] = "tiempo_agotado";
        this.marca(`apertura:${o.clave}`, "tiempo_agotado");
        await this.notificar("error", `No pude reservar ${describe(o)}`,
          `Pasaron ${cfg.ventanaReintentoS} s desde la apertura y la reserva seguía sin estar disponible. Revisa en Ajustes cuándo abre tu box (o usa "Detectar"). Seguiré vigilándola por si hay plaza.`);
      }
    } catch (e: any) {
      if (e instanceof SinPresupuesto) {
        this.log("info", "Sigo intentándolo en una nueva ejecución");
      } else if (Date.now() > apertura + cfg.ventanaReintentoS * 1000) {
        for (const o of pendientes) this.marca(`apertura:${o.clave}`, "error");
        await this.notificar("error", "Fallo en la apertura de reservas", `${e?.message ?? e}`);
      } else {
        this.log("aviso", `Error en la apertura: ${e?.message ?? e}. Reintento.`);
        await espera(1000);
      }
    } finally {
      await this.guardaCookies(wb);
    }
    return resultados;
  }

  // ------------------------------------------------------------------ vigilancia
  /** Devuelve si hay alguna clase que vigilar. */
  async vigilar(cfg: Config, wb: WodBuster): Promise<boolean> {
    const ahora = Date.now();
    const hoy = local(ahora, cfg.zona).fecha;
    const porFecha = new Map<string, Objetivo[]>();
    for (const o of objetivos(cfg, hoy, sumaDias(hoy, cfg.diasVista))) {
      if (!o.clase.vigilar || ausente(cfg, o.fecha, o.hora)) continue;
      if (inicio(cfg, o.fecha, o.hora) < ahora + MIN_ANTES_DE_CLASE_MS) continue;
      if (aperturaDe(cfg, o) > ahora) continue;
      if (this.tieneMarca(`cancelada:${o.clave}`)) continue;
      porFecha.set(o.fecha, [...(porFecha.get(o.fecha) ?? []), o]);
    }
    let hayAlgo = false;
    for (const [fecha, objs] of porFecha) {
      // Si ya están todas reservadas y vistas, no hace falta preguntar
      if (objs.every((o) => this.tieneMarca(`vista:${o.clave}`))) {
        if (ahora - Number(this.tieneMarca(`revisado:${fecha}`) ?? 0) < 10 * 60_000) continue;
        this.marca(`revisado:${fecha}`, String(ahora));
      }
      hayAlgo = true;
      const dia = await wb.dia(fecha);
      if (!dia.publicado) continue;
      for (const o of objs) {
        const clase = buscaClase(dia, o);
        if (!clase) continue;
        if (clase.reservada) {
          this.marca(`reservada:${o.clave}`);
          this.marca(`vista:${o.clave}`);
          continue;
        }
        // Manda lo que dice WodBuster, no lo que el bot cree: si no aparece como reservada, no lo está
        // (solo se espera 1 min tras reservar, por si WodBuster tarda en reflejarlo)
        if (this.tieneMarca(`reservada:${o.clave}`) && !this.tieneMarca(`vista:${o.clave}`)) {
          if (this.edadMarca(`reservada:${o.clave}`) < 60_000) continue;
          this.borraMarca(`reservada:${o.clave}`);
          this.log("aviso", `WodBuster no muestra reservada ${clase.nombre} ${fechaCorta(o.fecha)} ${hhmm(o.hora)}: sigo intentándolo`);
        }
        if (this.tieneMarca(`vista:${o.clave}`)) {
          // La vimos reservada y ya no lo está: la cancelaste tú. No la volvemos a coger.
          this.marca(`cancelada:${o.clave}`);
          await this.notificar("cancelacion", `Ya no estás en ${clase.nombre} ${fechaCorta(fecha)} ${hhmm(o.hora)}`,
            "Parece que cancelaste esta clase desde WodBuster. No la vuelvo a reservar. Si quieres que la vuelva a vigilar, pulsa «Guardar» en Mis clases.");
          continue;
        }
        // Lo que ve el bot de cada clase vigilada, en Actividad cada vez que cambia
        const visto = `${clase.ocupadas}/${clase.plazas} · ${clase.estado || "sin estado"}${clase.enEspera ? " · en lista de espera" : ""}${clase.listaEspera ? ` · ${clase.listaEspera} esperando` : ""}`;
        const mismas = dia.clases.filter((x) => hhmm(x.hora) === hhmm(o.hora));
        if (!o.clase.tipo && mismas.length > 1 && !this.tieneMarca(`ambigua:${o.clave}`)) {
          this.marca(`ambigua:${o.clave}`);
          await this.notificar("error", `Hay varias clases a las ${hhmm(o.hora)}`,
            `El ${fechaCorta(o.fecha)} a las ${hhmm(o.hora)} hay ${mismas.map((x) => x.nombre).join(" y ")}. Estoy usando ${clase.nombre}. Si querías otra, edita la clase en «Mis clases» y escribe su tipo (por ejemplo «${mismas.find((x) => x !== clase)?.nombre ?? ""}»).`);
        }
        if (this.tieneMarca(`seg:${o.clave}`) !== visto) {
          this.marca(`seg:${o.clave}`, visto);
          this.log("info", `Vigilando ${clase.nombre} ${fechaCorta(o.fecha)} ${hhmm(o.hora)}: ${visto}${clase.llena ? " (llena)" : " → intento reservar"}`);
        }
        if (clase.llena) { await this.apuntarListaEspera(cfg, wb, o, dia); continue; }
        let r: ResultadoReserva;
        try {
          r = await this.intentaReservar(cfg, wb, o, dia, "vigilancia");
        } catch (e) {
          // Hay plaza: un rechazo suelto de WodBuster no puede costar la plaza. Reintento al segundo.
          if (!(e instanceof Bloqueo)) throw e;
          this.log("aviso", `WodBuster rechazó un intento (403); reintento al momento`);
          await new Promise((res) => setTimeout(res, 1000));
          const d2 = await wb.dia(fecha);
          r = await this.intentaReservar(cfg, wb, o, d2, "vigilancia");
        }
        if (r === "error" && !this.tieneMarca(`error-vig:${o.clave}`)) {
          this.marca(`error-vig:${o.clave}`);
          await this.notificar("error", `No pude reservar ${describe(o)}`, `Había plaza, pero WodBuster respondió: ${this.ultimoError || "sin mensaje"}`);
        }
      }
    }
    return hayAlgo;
  }

  // ------------------------------------------------------------------ cancelaciones
  async gestionarCancelaciones(cfg: Config, wb: WodBuster) {
    const ahora = Date.now();
    const hoy = local(ahora, cfg.zona).fecha;
    const hasta = sumaDias(hoy, cfg.diasVista);
    const fechas = new Set(cfg.ausencias.map((a) => a.fecha).filter((f) => f >= hoy && f <= hasta));
    const recordar: Objetivo[] = [];
    if (cfg.recordatorioH > 0) {
      for (const o of objetivos(cfg, hoy, hasta)) {
        const lim = limiteCancelacion(cfg, o.fecha, o.hora);
        if (lim - cfg.recordatorioH * 3600_000 <= ahora && ahora < lim && !this.tieneMarca(`recordatorio:${o.clave}`)
          && !ausente(cfg, o.fecha, o.hora) && this.tieneMarca(`reservada:${o.clave}`)) {
          recordar.push(o);
          fechas.add(o.fecha);
        }
      }
    }
    for (const fecha of [...fechas].sort()) {
      const dia = await wb.dia(fecha);
      for (const clase of dia.clases) {
        if (!clase.reservada || !ausente(cfg, fecha, clase.hora)) continue;
        if (inicio(cfg, fecha, clase.hora) <= ahora) continue;
        const clave = claveDe(fecha, clase.hora);
        if (this.tieneMarca(`cancelada:${clave}`)) continue;
        const que = `${clase.nombre} ${fechaCorta(fecha)} ${hhmm(clase.hora)}`;
        const lim = limiteCancelacion(cfg, fecha, clase.hora);
        if (ahora >= lim) {
          if (!this.tieneMarca(`tarde:${clave}`)) {
            this.marca(`tarde:${clave}`);
            const l = local(lim, cfg.zona);
            await this.notificar("cancelacion", `Ya es tarde para cancelar ${que}`,
              `Marcaste ausencia, pero el plazo terminó el ${fechaCorta(l.fecha)} a las ${hhmm(l.hora)}. Cancélala a mano si tu box lo permite.`);
          }
          continue;
        }
        const r = await wb.cancelar(clase);
        if (r.ok) {
          this.marca(`cancelada:${clave}`);
          await this.notificar("cancelacion", `Cancelada: ${que}`, `He cancelado ${que} porque la marcaste como ausencia.`);
        } else if (!this.tieneMarca(`error-cancel:${clave}`)) {
          this.marca(`error-cancel:${clave}`);
          await this.notificar("error", `No pude cancelar ${que}`, `WodBuster respondió: ${r.mensaje || "sin mensaje"}. Cancélala a mano.`);
        }
      }
      for (const o of recordar.filter((x) => x.fecha === fecha)) {
        const clase = buscaClase(dia, o);
        if (clase?.reservada) {
          this.marca(`recordatorio:${o.clave}`);
          const l = local(limiteCancelacion(cfg, o.fecha, o.hora), cfg.zona);
          await this.notificar("recordatorio", `Recordatorio: ${clase.nombre} ${fechaCorta(fecha)} ${hhmm(o.hora)}`,
            `Tienes reservada ${clase.nombre} el ${fechaCorta(fecha)} a las ${hhmm(o.hora)}. Si no vas a ir, cancela antes de las ${hhmm(l.hora)} del ${fechaCorta(l.fecha)} (o márcalo como ausencia en la app).`);
        }
      }
    }
    this.sql.exec("DELETE FROM marcas WHERE ts < ?", ahora - 45 * 86400_000);
  }

  // ------------------------------------------------------------------ API de la app
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const ruta = url.pathname.replace(/^\/api/, "");
    try {
      if (ruta === "/interno/sondeo") {
        // Llamada del propio bot a sí mismo (prueba): se autentica con una firma derivada de APP_PASSWORD
        if (request.headers.get("X-Interno") !== (await this.firmaInterna())) return json({ error: "No" }, {}, 403);
        const cfg = await this.config();
        const wb = await this.cliente(cfg);
        const r = await wb.sondeo(local(Date.now(), cfg.zona).fecha);
        await this.guardaCookies(wb);
        return json({ r });
      }
      if (ruta === "/sondeo-publico") {
        // Prueba sin datos personales: ¿deja pasar WodBuster una consulta pedida desde fuera (no desde un navegador)?
        const ultima = (await this.ctx.storage.get<number>("sondeoPublico")) ?? 0;
        if (Date.now() - ultima < 30_000) return json({ error: "Espera 30 s" }, {}, 429);
        await this.ctx.storage.put("sondeoPublico", Date.now());
        const cfg = await this.config();
        if (!cfg.boxUrl) return json({ r: "sin configurar" });
        const wb = await this.cliente(cfg);
        let r: string;
        try { await wb.asegurarSesion(); r = await wb.sondeo(local(Date.now(), cfg.zona).fecha); } catch (e: any) { r = `error: ${e instanceof WodBusterError ? e.message : "interno"}`; }
        await this.guardaCookies(wb);
        this.log("info", `Prueba · llamada externa: ${r}`);
        return json({ r: r.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "…") });
      }
      if (ruta === "/externo") {
        // Llamada de un servicio externo (p. ej. un cron gratuito): vigila durante unos segundos y termina
        if (!url.searchParams.get("clave") || url.searchParams.get("clave") !== (await this.claveExterna())) return json({ error: "No" }, {}, 403);
        const fin = Date.now() + Math.min(25, Math.max(1, +(url.searchParams.get("s") ?? 25))) * 1000;
        let vueltas = 0;
        while (vueltas++ < 12) {
          await this.ctx.storage.put("latido", Date.now());
          await this.ctx.storage.put("latidoExterno", Date.now());
          await this.tick("navegador");
          const prox = await this.proximoTrabajo();
          if (prox >= fin) break;
          await new Promise((res) => setTimeout(res, Math.max(0, prox - Date.now())));
        }
        await this.programar();
        return json({ ok: true, vueltas });
      }
      if (ruta === "/sesion") return json({ autenticado: await this.autenticado(request), configurado: !!this.env.APP_PASSWORD });
      if (ruta === "/login" && request.method === "POST") return this.login(request);
      if (ruta === "/logout") return json({ ok: true }, { "Set-Cookie": cookieSesion("", 0) });
      if (!(await this.autenticado(request))) return json({ error: "No has iniciado sesión" }, {}, 401);
      if (request.method !== "GET" && request.headers.get("X-WodBot") !== "1") return json({ error: "Petición no válida" }, {}, 400);
      if ((await this.ctx.storage.get<string>("origen")) !== url.origin) await this.ctx.storage.put("origen", url.origin);

      switch (`${request.method} ${ruta}`) {
        case "GET /estado": return json(await this.estado());
        case "PUT /config": return json(await this.guardaConfig(await request.json()));
        case "POST /probar": return json(await this.probar());
        case "GET /enlace-externo":
          return json({ url: `${url.origin}/api/externo?clave=${await this.claveExterna()}` });
        case "POST /tick": {
          // Latido de un dispositivo con la app abierta: el bot trabaja dentro de esta petición
          if (!(await this.hayVigilante())) {
            await this.ctx.storage.put("proxVigilancia", Date.now());
            await this.ctx.storage.delete(["freno", "frenoHasta"]);
          }
          await this.ctx.storage.put("latido", Date.now());
          await this.tick("navegador");
          await this.programar();
          return json({ ok: true, proximo: await this.proximoTrabajo(), ahora: Date.now() });
        }
        case "POST /prueba-vigilancia": {
          const cfg = await this.config();
          const wb = await this.cliente(cfg);
          await wb.asegurarSesion();
          const r = await wb.sondeo(local(Date.now(), cfg.zona).fecha);
          await this.guardaCookies(wb);
          this.log("info", `Prueba · desde la app: ${r}`);
          await this.ctx.storage.put("pruebaAlarma", 1);
          await this.ctx.storage.setAlarm(Date.now() + 2000);
          return json({ ok: true, app: r });
        }
        case "POST /probar-email": return json(await this.probarEmail());
        case "GET /horario": return json(await this.horario(url.searchParams.get("fecha") ?? ""));
        case "POST /accion": return json(await this.accionManual(await request.json()));
        case "GET /detectar": return json(await this.detectar());
        case "GET /diagnostico": return json(await this.diagnostico(url.searchParams.get("fecha") ?? ""));
        case "GET /diagnostico-reservas": {
          const cfg = await this.config();
          const wb = await this.cliente(cfg);
          const f = url.searchParams.get("fecha") ?? "";
          const d = await wb.diagnosticoReservas(/^\d{4}-\d{2}-\d{2}$/.test(f) ? f : local(Date.now(), cfg.zona).fecha);
          await this.guardaCookies(wb);
          return json(d);
        }
        case "GET /diagnostico-login": return json(await (await this.cliente(await this.config())).diagnosticoLogin());
        case "POST /reiniciar-marcas": this.sql.exec("DELETE FROM marcas"); return json({ ok: true });
      }
      return json({ error: "No existe" }, {}, 404);
    } catch (e: any) {
      const status = e instanceof WodBusterError ? 502 : 400;
      return json({ error: e?.message ?? String(e) }, {}, status);
    }
  }

  private async claveExterna(): Promise<string> {
    const f = await crypto.subtle.sign("HMAC", await this.clave(), new TextEncoder().encode("wodbot-externo"));
    return [...new Uint8Array(f)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  private async firmaInterna(): Promise<string> {
    const f = await crypto.subtle.sign("HMAC", await this.clave(), new TextEncoder().encode("wodbot-interno"));
    return [...new Uint8Array(f)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  private async clave(): Promise<CryptoKey> {
    return crypto.subtle.importKey("raw", new TextEncoder().encode(this.env.APP_PASSWORD ?? ""),
      { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  }

  private async autenticado(req: Request): Promise<boolean> {
    if (!this.env.APP_PASSWORD) return false;
    const c = /(?:^|;\s*)wodbot_s=([^;]+)/.exec(req.headers.get("Cookie") ?? "")?.[1];
    if (!c) return false;
    const [exp, firma] = c.split(".");
    if (!exp || !firma || +exp < Date.now()) return false;
    const version = (await this.ctx.storage.get<number>("versionSesion")) ?? 0;
    const sig = Uint8Array.from(atob(firma.replace(/-/g, "+").replace(/_/g, "/")), (x) => x.charCodeAt(0));
    return crypto.subtle.verify("HMAC", await this.clave(), sig, new TextEncoder().encode(`${exp}:${version}`));
  }

  private async login(req: Request): Promise<Response> {
    if (!this.env.APP_PASSWORD) return json({ error: "Falta APP_PASSWORD en Cloudflare (mira la guía de instalación)" }, {}, 500);
    const bloqueo = (await this.ctx.storage.get<{ fallos: number; hasta: number }>("bloqueo")) ?? { fallos: 0, hasta: 0 };
    if (bloqueo.hasta > Date.now()) return json({ error: "Demasiados intentos. Espera unos minutos." }, {}, 429);
    const { password } = await req.json<{ password: string }>();
    const hash = async (x: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x)));
    const igual = crypto.subtle.timingSafeEqual(await hash(String(password ?? "")), await hash(this.env.APP_PASSWORD));
    if (!igual) {
      bloqueo.fallos++;
      if (bloqueo.fallos >= 5) { bloqueo.hasta = Date.now() + 15 * 60_000; bloqueo.fallos = 0; }
      await this.ctx.storage.put("bloqueo", bloqueo);
      return json({ error: "Contraseña incorrecta" }, {}, 401);
    }
    await this.ctx.storage.delete("bloqueo");
    const exp = Date.now() + SESION_DIAS * 86400_000;
    const version = (await this.ctx.storage.get<number>("versionSesion")) ?? 0;
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await this.clave(), new TextEncoder().encode(`${exp}:${version}`)));
    const firma = btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return json({ ok: true }, { "Set-Cookie": cookieSesion(`${exp}.${firma}`, SESION_DIAS * 86400) });
  }

  private async estado() {
    const cfg = await this.config();
    const s = await this.secretos();
    const ahora = Date.now();
    const hoy = local(ahora, cfg.zona).fecha;
    const proximas = objetivos(cfg, hoy, sumaDias(hoy, 14))
      .filter((o) => inicio(cfg, o.fecha, o.hora) > ahora)
      .slice(0, 20)
      .map((o) => {
        const ap = aperturaDe(cfg, o);
        let estado = "pendiente";
        if (ausente(cfg, o.fecha, o.hora)) estado = "ausencia";
        else if (this.tieneMarca(`cancelada:${o.clave}`)) estado = "cancelada";
        else if (this.tieneMarca(`reservada:${o.clave}`)) estado = "reservada";
        else if (this.tieneMarca(`espera:${o.clave}`)) estado = "espera";
        else if (ap <= ahora) estado = o.clase.vigilar ? "vigilando" : "abierta";
        const resultado = this.tieneMarca(`apertura:${o.clave}`);
        return { clave: o.clave, fecha: o.fecha, hora: hhmm(o.hora), tipo: o.clase.tipo ?? "", apertura: ap, estado, resultado };
      });
    const actividad = this.sql.exec<{ ts: number; tipo: string; texto: string }>(
      "SELECT ts, tipo, texto FROM log ORDER BY id DESC LIMIT 60").toArray();
    return {
      config: cfg,
      secretos: {
        wbUsuario: s.wbUsuario ?? "", tieneWbPassword: !!s.wbPassword,
        gmailUsuario: s.gmailUsuario ?? "", tieneGmailPassword: !!s.gmailPassword,
      },
      proximas, actividad,
      alarma: await this.ctx.storage.getAlarm(),
      latido: (await this.ctx.storage.get<number>("latido")) ?? null,
      latidoExterno: (await this.ctx.storage.get<number>("latidoExterno")) ?? null,
      ahora,
    };
  }

  private async guardaConfig(body: { config?: Partial<Config>; secretos?: Secretos }) {
    const actual = await this.config();
    const c = { ...actual, ...(body.config ?? {}) } as Config;
    // Validación básica
    c.boxUrl = String(c.boxUrl ?? "").trim().replace(/\/+$/, "");
    if (c.boxUrl && !/^https:\/\/[a-z0-9-]+\.wodbuster\.com$/i.test(c.boxUrl) && !(this.env.PERMITIR_HTTP && /^http:\/\//.test(c.boxUrl))) {
      throw new Error("La dirección del box debe ser como https://tubox.wodbuster.com");
    }
    c.clases = (c.clases ?? []).map((x) => ({
      id: x.id || crypto.randomUUID(),
      dias: (x.dias ?? []).map(Number).filter((d) => d >= 0 && d <= 6),
      fecha: x.fecha || undefined,
      hora: normalizaHora(x.hora),
      tipo: (x.tipo ?? "").trim() || undefined,
      reservar: x.reservar !== false,
      vigilar: x.vigilar !== false,
    }));
    for (const x of c.clases) if (!x.fecha && !x.dias.length) throw new Error("Cada clase necesita al menos un día o una fecha");
    c.ausencias = (c.ausencias ?? []).map((a) => ({ fecha: a.fecha, hora: a.hora ? normalizaHora(a.hora) : null }))
      .filter((a) => /^\d{4}-\d{2}-\d{2}$/.test(a.fecha));
    const ap = c.apertura;
    if (ap.modo === "diaria") c.apertura = { modo: "diaria", hora: normalizaHora(ap.hora) };
    else if (ap.modo === "semanal") c.apertura = { modo: "semanal", dia: Math.min(6, Math.max(0, +ap.dia)), hora: normalizaHora(ap.hora) };
    else c.apertura = { modo: "antelacion", dias: Math.min(30, Math.max(0, +ap.dias)), hora: ap.hora ? normalizaHora(ap.hora) : null };
    c.intervaloVigilanciaS = Math.min(600, Math.max(2, +c.intervaloVigilanciaS || 3));
    c.ventanaReintentoS = Math.min(600, Math.max(10, +c.ventanaReintentoS || 120));
    c.adelantoMs = Math.min(2000, Math.max(0, +c.adelantoMs || 0));
    c.limiteCancelacionH = Math.max(0, +c.limiteCancelacionH || 0);
    c.recordatorioH = Math.max(0, +c.recordatorioH || 0);
    c.diasVista = Math.min(14, Math.max(1, +c.diasVista || 7));
    await this.ctx.storage.put("config", c);

    if (body.secretos) {
      const s = await this.secretos();
      for (const k of ["wbUsuario", "wbPassword", "gmailUsuario", "gmailPassword"] as const) {
        const v = body.secretos[k];
        if (typeof v === "string" && v !== "") s[k] = v.trim();
        if (v === null) delete s[k];
      }
      if (body.secretos.wbUsuario || body.secretos.wbPassword) await this.ctx.storage.delete(["cookies", "idAtleta"]);
      await this.ctx.storage.put("secretos", s);
    }
    if (c.activo && !actual.activo) this.log("info", "Bot activado");
    if (!c.activo && actual.activo) this.log("info", "Bot en pausa");
    // Guardar de nuevo vuelve a vigilar las clases que cancelaste (o que se dieron por perdidas)
    this.sql.exec("DELETE FROM marcas WHERE k LIKE 'cancelada:%' OR k LIKE 'vista:%' OR k LIKE 'error-vig:%' OR k LIKE 'espera-%' OR k LIKE 'seg:%'");
    await this.ctx.storage.put("proxVigilancia", Date.now());
    await this.ctx.storage.put("proxCancelaciones", Date.now());
    await this.programar();
    return this.estado();
  }

  private async probar() {
    const cfg = await this.config();
    const wb = await this.cliente(cfg);
    await wb.login();
    await this.guardaCookies(wb);
    if (!cfg.boxUrl && wb.boxUrl) {
      cfg.boxUrl = wb.boxUrl;
      await this.ctx.storage.put("config", cfg);
    }
    const dia = await wb.dia(local(Date.now(), cfg.zona).fecha);
    this.log("info", "Conexión con WodBuster correcta");
    return { ok: true, boxUrl: wb.boxUrl, idAtleta: !!wb.idAtleta, clasesHoy: dia.clases.length };
  }

  private async probarEmail() {
    const s = await this.secretos();
    if (!s.gmailUsuario || !s.gmailPassword) throw new Error("Rellena tu Gmail y la contraseña de aplicación");
    const cfg = await this.config();
    await enviarEmail({
      usuario: s.gmailUsuario, password: s.gmailPassword, host: this.env.SMTP_HOST,
      port: this.env.SMTP_PORT ? +this.env.SMTP_PORT : undefined, tls: this.env.SMTP_TLS !== "off",
    }, cfg.emailDestino || s.gmailUsuario, "WodBot · Prueba de email", "Si lees esto, los avisos por email funcionan.\n\n— WodBot");
    return { ok: true, destino: cfg.emailDestino || s.gmailUsuario };
  }

  private async horario(fecha: string) {
    const cfg = await this.config();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) fecha = local(Date.now(), cfg.zona).fecha;
    const wb = await this.cliente(cfg);
    await wb.asegurarSesion();
    const dia = await wb.dia(fecha);
    await this.guardaCookies(wb);
    return { ...dia, raw: undefined };
  }

  private async accionManual(b: { accion: string; fecha: string; id: number }) {
    const cfg = await this.config();
    const wb = await this.cliente(cfg);
    await wb.asegurarSesion();
    const dia = await wb.dia(b.fecha);
    const clase = dia.clases.find((c) => c.id === b.id);
    if (!clase) throw new Error("No encuentro esa clase");
    const que = `${clase.nombre} ${fechaCorta(b.fecha)} ${hhmm(clase.hora)}`;
    const clave = claveDe(b.fecha, clase.hora);
    let r;
    if (b.accion === "reservar") {
      r = await wb.reservar(clase, clase.estado === ESTADO_CAMBIABLE);
      if (r.ok) { this.marca(`reservada:${clave}`); this.log("reserva", `Reservada a mano: ${que}`); }
    } else if (b.accion === "cancelar") {
      r = await wb.cancelar(clase);
      if (r.ok) { this.marca(`cancelada:${clave}`); this.log("cancelacion", `Cancelada a mano: ${que}`); }
    } else if (b.accion === "espera") {
      r = await wb.listaEspera(clase);
      if (r.ok) { this.marca(`espera:${clave}`); this.log("lista_espera", `Lista de espera: ${que}`); }
    } else if (b.accion === "noespera") {
      r = await wb.salirListaEspera(clase);
      if (r.ok) { this.sql.exec("DELETE FROM marcas WHERE k = ?", `espera:${clave}`); this.log("lista_espera", `Fuera de la lista de espera: ${que}`); }
    } else throw new Error("Acción no válida");
    await this.guardaCookies(wb);
    if (!r.ok) throw new WodBusterError(r.mensaje || "WodBuster no lo permitió");
    return { ok: true };
  }

  /** Pregunta a WodBuster cuándo abre cada uno de los próximos días. */
  private async detectar() {
    const cfg = await this.config();
    const wb = await this.cliente(cfg);
    await wb.asegurarSesion();
    const hoy = local(Date.now(), cfg.zona).fecha;
    const dias = [];
    for (let i = 0; i <= 9; i++) {
      const fecha = sumaDias(hoy, i);
      const d = await wb.dia(fecha);
      dias.push({
        fecha, publicado: d.publicado, clases: d.clases.length,
        abre: d.primeraHoraPublicacion ?? null,
        abreEnSegundos: d.segundosHastaPublicacion ?? null,
      });
    }
    await this.guardaCookies(wb);
    return { dias };
  }

  private async diagnostico(fecha: string) {
    const cfg = await this.config();
    const wb = await this.cliente(cfg);
    await wb.asegurarSesion();
    const raw = await wb.diaRaw(/^\d{4}-\d{2}-\d{2}$/.test(fecha) ? fecha : local(Date.now(), cfg.zona).fecha);
    await this.guardaCookies(wb);
    return raw;
  }
}

function cookieSesion(valor: string, maxAge: number) {
  return `wodbot_s=${valor}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

function json(data: unknown, headers: Record<string, string> = {}, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

export type { Clase };
