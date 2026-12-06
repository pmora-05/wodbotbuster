// Fechas como texto 'AAAA-MM-DD' y horas 'HH:MM[:SS]' en la zona horaria del box.
// Cloudflare trabaja en UTC; aquí se hacen las conversiones.

export type Fecha = string; // AAAA-MM-DD
export type Hora = string; // HH:MM o HH:MM:SS

const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

function partes(ms: number, tz: string) {
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

function offsetMs(tz: string, ms: number): number {
  const p = partes(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** Instante (ms epoch) de una fecha y hora locales en `tz`. */
export function aUtc(fecha: Fecha, hora: Hora, tz: string): number {
  const [y, m, d] = fecha.split("-").map(Number);
  const [hh, mm, ss = 0] = hora.split(":").map(Number);
  const supuesto = Date.UTC(y, m - 1, d, hh, mm, ss);
  const off = offsetMs(tz, supuesto);
  let utc = supuesto - off;
  const off2 = offsetMs(tz, utc);
  if (off2 !== off) utc = supuesto - off2;
  return utc;
}

/** Fecha y hora locales de un instante. */
export function local(ms: number, tz: string): { fecha: Fecha; hora: Hora } {
  const p = partes(ms, tz);
  const dos = (n: number) => String(n).padStart(2, "0");
  return { fecha: `${p.y}-${dos(p.m)}-${dos(p.d)}`, hora: `${dos(p.h)}:${dos(p.mi)}:${dos(p.s)}` };
}

export function sumaDias(fecha: Fecha, n: number): Fecha {
  const [y, m, d] = fecha.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 0 = lunes ... 6 = domingo */
export function diaSemana(fecha: Fecha): number {
  const [y, m, d] = fecha.split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

/** WodBuster identifica cada día por el epoch (segundos) de su medianoche UTC. */
export function ticks(fecha: Fecha): number {
  const [y, m, d] = fecha.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 1000;
}

export function hhmm(hora: Hora): string {
  return hora.slice(0, 5);
}

export function normalizaHora(hora: string): Hora {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(hora.trim());
  if (!m) throw new Error(`Hora no válida: ${hora}`);
  const h = +m[1], mi = +m[2], s = +(m[3] ?? 0);
  if (h > 23 || mi > 59 || s > 59) throw new Error(`Hora no válida: ${hora}`);
  return `${String(h).padStart(2, "0")}:${m[2]}:${String(s).padStart(2, "0")}`;
}

export const DIAS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
export const DIAS_CORTOS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];

export function fechaCorta(fecha: Fecha): string {
  const [, m, d] = fecha.split("-");
  return `${DIAS_CORTOS[diaSemana(fecha)]} ${d}/${m}`;
}
