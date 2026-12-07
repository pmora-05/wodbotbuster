import { describe, expect, it } from "vitest";
import { apertura, ausente, buscaClase, objetivos } from "../src/planner";
import { aUtc, diaSemana, local, ticks } from "../src/time";
import { CONFIG_INICIAL, Config } from "../src/types";
import { Cookies, parseDia } from "../src/wodbuster";

const Z = "Europe/Madrid";
const iso = (ms: number) => new Date(ms).toISOString();

describe("fechas", () => {
  it("convierte hora de Madrid a UTC, también con horario de verano", () => {
    expect(iso(aUtc("2026-12-07", "12:00:00", Z))).toBe("2026-12-07T11:00:00.000Z");
    expect(iso(aUtc("2026-07-07", "12:00:00", Z))).toBe("2026-07-07T10:00:00.000Z");
    expect(iso(aUtc("2026-03-29", "03:30:00", Z))).toBe("2026-03-29T01:30:00.000Z"); // día del cambio
    expect(local(Date.parse("2026-12-07T23:30:00Z"), Z)).toEqual({ fecha: "2026-12-08", hora: "00:30:00" });
  });
  it("días de la semana y ticks", () => {
    expect(diaSemana("2026-12-07")).toBe(0); // lunes
    expect(diaSemana("2026-12-13")).toBe(6); // domingo
    expect(ticks("2026-01-01")).toBe(1767225600);
  });
});

describe("reglas de apertura", () => {
  it("diaria: cada día a las 20:00 se abre el día siguiente", () => {
    expect(iso(apertura({ modo: "diaria", hora: "20:00:00" }, "2026-12-10", "07:00:00", Z)))
      .toBe(iso(aUtc("2026-12-09", "20:00:00", Z)));
  });
  it("semanal: el domingo a las 12:00 se abre toda la semana siguiente", () => {
    const r = { modo: "semanal" as const, dia: 6, hora: "12:00:00" };
    const domingo = aUtc("2026-12-06", "12:00:00", Z);
    for (const f of ["2026-12-07", "2026-12-09", "2026-12-13"]) {
      expect(apertura(r, f, "19:00:00", Z)).toBe(domingo);
    }
    expect(apertura(r, "2026-12-14", "19:00:00", Z)).toBe(aUtc("2026-12-13", "12:00:00", Z));
  });
  it("semanal: el sábado abre la semana siguiente", () => {
    expect(apertura({ modo: "semanal", dia: 5, hora: "10:00:00" }, "2026-12-09", "19:00:00", Z))
      .toBe(aUtc("2026-12-05", "10:00:00", Z));
  });
  it("antelación: N días antes a hora fija o a la hora de la clase", () => {
    expect(apertura({ modo: "antelacion", dias: 7, hora: "12:00:00" }, "2026-12-14", "19:00:00", Z))
      .toBe(aUtc("2026-12-07", "12:00:00", Z));
    expect(apertura({ modo: "antelacion", dias: 2, hora: null }, "2026-12-14", "19:00:00", Z))
      .toBe(aUtc("2026-12-12", "19:00:00", Z));
  });
});

describe("clases objetivo", () => {
  const cfg: Config = {
    ...CONFIG_INICIAL,
    clases: [
      { id: "a", dias: [0, 2], hora: "19:00:00", tipo: "wod", reservar: true, vigilar: true },
      { id: "b", dias: [], fecha: "2026-12-12", hora: "10:00:00", reservar: true, vigilar: false },
    ],
    ausencias: [{ fecha: "2026-12-09", hora: null }, { fecha: "2026-12-14", hora: "19:00:00" }],
  };
  it("genera las clases de cada día y respeta ausencias", () => {
    expect(objetivos(cfg, "2026-12-07", "2026-12-14").map((o) => o.clave))
      .toEqual(["2026-12-07 19:00", "2026-12-09 19:00", "2026-12-12 10:00", "2026-12-14 19:00"]);
    expect(ausente(cfg, "2026-12-09", "07:00:00")).toBe(true);
    expect(ausente(cfg, "2026-12-14", "19:00:00")).toBe(true);
    expect(ausente(cfg, "2026-12-14", "20:00:00")).toBe(false);
  });
  it("elige la clase por hora y tipo (sin tildes ni mayúsculas)", () => {
    const dia = parseDia("2026-12-07", {
      Data: [{ Hora: "19:00:00", Valores: [
        { TipoEstado: "Inscribible", Valor: { Id: 1, Nombre: "Halterofilia", Plazas: 10, AtletasEntrenando: [] } },
        { TipoEstado: "Inscribible", Valor: { Id: 2, Nombre: "WOD Avanzado", Plazas: 2, AtletasEntrenando: [{}, {}] } },
      ] }],
    });
    const c = buscaClase(dia, { hora: "19:00", clase: { tipo: "wod" } })!;
    expect(c.id).toBe(2);
    expect(c.llena).toBe(true);
    expect(buscaClase(dia, { hora: "19:00:00", clase: {} })!.id).toBe(1);
  });
});

describe("cookies", () => {
  it("comparte las cookies de dominio entre wodbuster.com y el box", () => {
    const j = new Cookies();
    j.guarda(new URL("https://wodbuster.com/account/login.aspx"), ["auth=1; domain=.wodbuster.com; path=/", "solo=2; path=/"]);
    expect(j.cabecera(new URL("https://mibox.wodbuster.com/user/"))).toBe("auth=1");
    expect(j.cabecera(new URL("https://wodbuster.com/x"))).toBe("auth=1; solo=2");
    j.guarda(new URL("https://wodbuster.com/"), ["auth=; domain=.wodbuster.com; path=/; max-age=0"]);
    expect(j.cabecera(new URL("https://mibox.wodbuster.com/"))).toBe("");
  });
});

describe("estados reales de WodBuster (diciembre 2026)", () => {
  const item = (estado: string, id: number, nombre: string, plazas: number, ocupadas: number, extra: Record<string, unknown> = {}) => ({
    TipoEstado: estado, BorrableAviso: false, ...extra,
    Valor: { Id: id, Nombre: nombre, Plazas: plazas, AtletasEntrenando: Array(ocupadas).fill({}), AtletasEnListaDeEspera: 0 },
  });
  const dia = parseDia("2026-12-09", { Data: [{ Hora: "19:30:00", Valores: [
    item("Avisable", 19137, "CROSS TRAINING", 16, 16),
    item("", 19138, "OPEN BOX", 3, 3, { BorrableAviso: true }),
  ] }, { Hora: "20:30:00", Valores: [item("Inscribible", 19139, "CROSS TRAINING", 16, 14)] }] });

  it("Avisable = llena y se puede pedir aviso", () => {
    const c = dia.clases.find((x) => x.id === 19137)!;
    expect(c.llena && c.avisable && !c.enEspera).toBe(true);
  });
  it("estado vacío con BorrableAviso = ya estás en la lista de espera", () => {
    const c = buscaClase(dia, { hora: "19:30", clase: { tipo: "open box" } })!;
    expect(c.id).toBe(19138);
    expect(c.enEspera && c.llena && !c.avisable).toBe(true);
  });
  it("si se libera una plaza estando en espera, deja de estar llena", () => {
    const d = parseDia("2026-12-09", { Data: [{ Hora: "19:30:00", Valores: [item("", 19138, "OPEN BOX", 3, 2, { BorrableAviso: true })] }] });
    expect(d.clases[0].llena).toBe(false);
    expect(d.clases[0].enEspera).toBe(true);
  });
  it("Inscribible con plazas = libre", () => {
    expect(dia.clases.find((x) => x.id === 19139)!.llena).toBe(false);
  });
});
