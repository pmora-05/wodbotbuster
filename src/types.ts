import type { Fecha, Hora } from "./time";

export interface ClaseObjetivo {
  id: string;
  /** Días de la semana (0 = lunes). Vacío si es una clase de fecha concreta. */
  dias: number[];
  fecha?: Fecha;
  hora: Hora;
  /** Texto que debe aparecer en el nombre de la clase (si hay varias a la misma hora). */
  tipo?: string;
  reservar: boolean;
  vigilar: boolean;
}

/**
 * Cuándo abre WodBuster las reservas de una clase:
 * - diaria: cada día a `hora` se abren las clases del día siguiente.
 * - semanal: el `dia` de la semana a `hora` se abren todas las clases de la semana siguiente (lunes a domingo).
 * - antelacion: `dias` días antes, a `hora` fija o (si no hay hora) a la misma hora que la clase.
 */
export type ReglaApertura =
  | { modo: "diaria"; hora: Hora }
  | { modo: "semanal"; dia: number; hora: Hora }
  | { modo: "antelacion"; dias: number; hora?: Hora | null };

export interface Ausencia {
  fecha: Fecha;
  hora?: Hora | null;
}

export type Evento = "reserva" | "plaza" | "lleno" | "lista_espera" | "cancelacion" | "recordatorio" | "error";

export interface Config {
  activo: boolean;
  boxUrl: string;
  zona: string;
  clases: ClaseObjetivo[];
  ausencias: Ausencia[];
  apertura: ReglaApertura;
  ventanaReintentoS: number;
  adelantoMs: number;
  permitirCambio: boolean;
  limiteCancelacionH: number;
  recordatorioH: number;
  intervaloVigilanciaS: number;
  diasVista: number;
  listaEspera: boolean;
  emailDestino: string;
  eventos: Evento[];
}

export interface Secretos {
  wbUsuario?: string;
  wbPassword?: string;
  gmailUsuario?: string;
  gmailPassword?: string;
}

export const CONFIG_INICIAL: Config = {
  activo: false,
  boxUrl: "",
  zona: "Europe/Madrid",
  clases: [],
  ausencias: [],
  apertura: { modo: "antelacion", dias: 7, hora: null },
  ventanaReintentoS: 120,
  adelantoMs: 300,
  permitirCambio: false,
  limiteCancelacionH: 2,
  recordatorioH: 0,
  intervaloVigilanciaS: 15,
  diasVista: 7,
  listaEspera: true,
  emailDestino: "",
  eventos: ["reserva", "plaza", "lleno", "lista_espera", "cancelacion", "recordatorio", "error"],
};

export interface Env {
  BOT: DurableObjectNamespace;
  ASSETS: Fetcher;
  APP_PASSWORD?: string;
  WODBUSTER_ORIGIN?: string;
  /** Solo para pruebas locales */
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_TLS?: string;
  PERMITIR_HTTP?: string;
}
