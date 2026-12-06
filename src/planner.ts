import { aUtc, diaSemana, Fecha, fechaCorta, Hora, hhmm, sumaDias } from "./time";
import type { Clase, Dia } from "./wodbuster";
import type { ClaseObjetivo, Config, ReglaApertura } from "./types";

/** Una clase concreta (fecha + hora) que queremos. */
export interface Objetivo {
  fecha: Fecha;
  hora: Hora;
  clase: ClaseObjetivo;
  clave: string; // "AAAA-MM-DD HH:MM"
}

export function claveDe(fecha: Fecha, hora: Hora): string {
  return `${fecha} ${hhmm(hora)}`;
}

export function describe(o: Objetivo): string {
  return `${fechaCorta(o.fecha)} ${hhmm(o.hora)}${o.clase.tipo ? " " + o.clase.tipo : ""}`;
}

export function inicio(cfg: Config, fecha: Fecha, hora: Hora): number {
  return aUtc(fecha, hora, cfg.zona);
}

/** Instante en que abre la reserva de una clase según la regla del box. */
export function apertura(regla: ReglaApertura, fecha: Fecha, horaClase: Hora, zona: string): number {
  switch (regla.modo) {
    case "diaria":
      return aUtc(sumaDias(fecha, -1), regla.hora, zona);
    case "semanal": {
      // Último `dia` de la semana anterior a la semana (lunes-domingo) de la clase.
      const lunes = sumaDias(fecha, -diaSemana(fecha));
      let d = sumaDias(lunes, -1);
      while (diaSemana(d) !== regla.dia) d = sumaDias(d, -1);
      return aUtc(d, regla.hora, zona);
    }
    case "antelacion":
      return aUtc(sumaDias(fecha, -regla.dias), regla.hora || horaClase, zona);
  }
}

export function aperturaDe(cfg: Config, o: Objetivo): number {
  return apertura(cfg.apertura, o.fecha, o.hora, cfg.zona);
}

export function aplica(c: ClaseObjetivo, fecha: Fecha): boolean {
  return c.fecha ? c.fecha === fecha : c.dias.includes(diaSemana(fecha));
}

export function objetivos(cfg: Config, desde: Fecha, hasta: Fecha): Objetivo[] {
  const res: Objetivo[] = [];
  for (let f = desde; f <= hasta; f = sumaDias(f, 1)) {
    for (const c of cfg.clases) {
      if (aplica(c, f)) res.push({ fecha: f, hora: c.hora, clase: c, clave: claveDe(f, c.hora) });
    }
  }
  return res.sort((a, b) => (a.clave < b.clave ? -1 : a.clave > b.clave ? 1 : 0));
}

export function ausente(cfg: Config, fecha: Fecha, hora: Hora): boolean {
  return cfg.ausencias.some((a) => a.fecha === fecha && (!a.hora || hhmm(a.hora) === hhmm(hora)));
}

export function limiteCancelacion(cfg: Config, fecha: Fecha, hora: Hora): number {
  return inicio(cfg, fecha, hora) - cfg.limiteCancelacionH * 3600_000;
}

const norm = (s: string) => s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function buscaClase(dia: Dia, o: { hora: Hora; clase: { tipo?: string } }): Clase | undefined {
  let c = dia.clases.filter((x) => hhmm(x.hora) === hhmm(o.hora));
  if (o.clase.tipo) c = c.filter((x) => norm(x.nombre).includes(norm(o.clase.tipo!)));
  return c.find((x) => x.reservada) ?? c[0];
}

/** Errores típicos al pedir un pelín antes de que abra la reserva: merece la pena reintentar. */
export function esReintentable(msg: string): boolean {
  const m = norm(msg);
  return ["todavia", "aun no", "no esta disponible", "abre", "publicad", "espere", "intentelo"].some((p) => m.includes(p));
}

export function esLlena(msg: string): boolean {
  const m = norm(msg);
  return ["complet", "llen", "no quedan plazas", "sin plazas"].some((p) => m.includes(p));
}
