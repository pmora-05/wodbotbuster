"""Carga y validación de la configuración (config.yaml + variables de entorno)."""
from __future__ import annotations

import datetime as dt
import os
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional
from zoneinfo import ZoneInfo

import yaml

DIAS = {
    "lunes": 0, "martes": 1, "miercoles": 2, "jueves": 3,
    "viernes": 4, "sabado": 5, "domingo": 6,
}


class ConfigError(Exception):
    pass


def _normaliza(texto: str) -> str:
    texto = unicodedata.normalize("NFKD", str(texto)).encode("ascii", "ignore").decode()
    return texto.strip().lower()


def _parse_hora(valor, campo: str) -> dt.time:
    texto = str(valor).strip()
    for formato in ("%H:%M:%S", "%H:%M"):
        try:
            return dt.datetime.strptime(texto, formato).time()
        except ValueError:
            pass
    raise ConfigError(f"Hora no válida en '{campo}': {valor!r} (usa HH:MM o HH:MM:SS)")


@dataclass
class ClaseObjetivo:
    hora: dt.time
    dia_semana: Optional[int] = None      # 0 = lunes; None si es de fecha concreta
    fecha: Optional[dt.date] = None        # clase puntual
    tipo: Optional[str] = None             # texto que debe aparecer en el nombre
    reservar: bool = True                  # intentar reservar al abrir
    vigilar: bool = True                   # vigilar si está llena

    def aplica_a(self, fecha: dt.date) -> bool:
        if self.fecha is not None:
            return self.fecha == fecha
        return self.dia_semana == fecha.weekday()

    def describe(self) -> str:
        cuando = self.fecha.isoformat() if self.fecha else [k for k, v in DIAS.items() if v == self.dia_semana][0]
        extra = f" ({self.tipo})" if self.tipo else ""
        return f"{cuando} {self.hora.strftime('%H:%M')}{extra}"


@dataclass
class Ausencia:
    fecha: dt.date
    hora: Optional[dt.time] = None  # None = todo el día

    def cubre(self, fecha: dt.date, hora: dt.time) -> bool:
        if fecha != self.fecha:
            return False
        return self.hora is None or (self.hora.hour, self.hora.minute) == (hora.hour, hora.minute)


@dataclass
class Config:
    box_url: str
    tz: ZoneInfo
    clases: list[ClaseObjetivo]
    ausencias: list[Ausencia] = field(default_factory=list)
    # Reservas
    dias_antelacion: int = 7
    hora_apertura: Optional[dt.time] = None   # None = misma hora que la clase
    ventana_reintento_s: int = 120
    adelanto_ms: int = 300
    permitir_cambio: bool = False
    # Cancelación
    limite_cancelacion_h: float = 2
    recordatorio_h: float = 0
    # Vigilancia
    intervalo_vigilancia_s: float = 12
    dias_vista: int = 7
    lista_espera: bool = True
    # Avisos
    email_destino: Optional[str] = None
    eventos_email: set[str] = field(default_factory=lambda: {
        "reserva", "plaza", "lleno", "lista_espera", "cancelacion", "recordatorio", "error"})
    # Credenciales (del entorno)
    usuario: str = ""
    password: str = ""
    gmail_usuario: Optional[str] = None
    gmail_password: Optional[str] = None
    # Rutas
    directorio_datos: Path = Path("datos")
    ruta: Optional[Path] = None

    def esta_ausente(self, fecha: dt.date, hora: dt.time) -> bool:
        return any(a.cubre(fecha, hora) for a in self.ausencias)


def _parse_ausencia(valor) -> Ausencia:
    texto = str(valor).strip()
    partes = texto.split()
    try:
        fecha = dt.date.fromisoformat(partes[0])
    except ValueError as e:
        raise ConfigError(f"Fecha de ausencia no válida: {valor!r} (usa AAAA-MM-DD o 'AAAA-MM-DD HH:MM')") from e
    hora = _parse_hora(partes[1], "ausencias") if len(partes) > 1 else None
    return Ausencia(fecha, hora)


def _parse_clase(item: dict, i: int) -> ClaseObjetivo:
    if not isinstance(item, dict) or "hora" not in item:
        raise ConfigError(f"La clase nº {i + 1} necesita al menos 'hora' y 'dia' (o 'fecha')")
    hora = _parse_hora(item["hora"], f"clases[{i}].hora")
    dia_semana = fecha = None
    if "fecha" in item:
        fecha = dt.date.fromisoformat(str(item["fecha"]))
    elif "dia" in item:
        dia = _normaliza(item["dia"])
        if dia not in DIAS:
            raise ConfigError(f"Día no válido en la clase nº {i + 1}: {item['dia']!r}")
        dia_semana = DIAS[dia]
    else:
        raise ConfigError(f"La clase nº {i + 1} necesita 'dia' o 'fecha'")
    return ClaseObjetivo(
        hora=hora, dia_semana=dia_semana, fecha=fecha,
        tipo=item.get("tipo") or None,
        reservar=bool(item.get("reservar", True)),
        vigilar=bool(item.get("vigilar", True)),
    )


def carga_config(ruta: str | os.PathLike | None = None, requiere_credenciales: bool = True) -> Config:
    ruta = Path(ruta or os.environ.get("WODBOT_CONFIG", "config.yaml"))
    if not ruta.exists():
        raise ConfigError(f"No encuentro {ruta}. Copia config.example.yaml a config.yaml y rellénalo.")
    with open(ruta, encoding="utf-8") as f:
        datos = yaml.safe_load(f) or {}

    box_url = str(datos.get("box_url", "")).strip().rstrip("/")
    if not box_url.startswith("https://") or "wodbuster.com" not in box_url:
        raise ConfigError("'box_url' debe ser algo como https://tubox.wodbuster.com")

    reservas = datos.get("reservas") or {}
    cancel = datos.get("cancelacion") or {}
    vig = datos.get("vigilancia") or {}
    avisos = datos.get("avisos") or {}

    apertura = reservas.get("hora_apertura", "clase")
    hora_apertura = None if _normaliza(apertura) in ("clase", "misma_hora_clase") else _parse_hora(apertura, "reservas.hora_apertura")

    clases = [_parse_clase(c, i) for i, c in enumerate(datos.get("clases") or [])]
    if not clases:
        raise ConfigError("Añade al menos una clase en 'clases'")

    cfg = Config(
        box_url=box_url,
        tz=ZoneInfo(datos.get("zona_horaria", "Europe/Madrid")),
        clases=clases,
        ausencias=[_parse_ausencia(a) for a in (datos.get("ausencias") or [])],
        dias_antelacion=int(reservas.get("dias_antelacion", 7)),
        hora_apertura=hora_apertura,
        ventana_reintento_s=int(reservas.get("reintentar_durante_segundos", 120)),
        adelanto_ms=int(reservas.get("adelanto_ms", 300)),
        permitir_cambio=bool(reservas.get("permitir_cambio", False)),
        limite_cancelacion_h=float(cancel.get("horas_antes_limite", 2)),
        recordatorio_h=float(cancel.get("recordatorio_horas_antes", 0) or 0),
        intervalo_vigilancia_s=max(5.0, float(vig.get("intervalo_segundos", 12))),
        dias_vista=int(vig.get("dias_vista", 7)),
        lista_espera=bool(vig.get("lista_espera", True)),
        email_destino=os.environ.get("AVISO_EMAIL") or avisos.get("email_destino") or None,
        usuario=os.environ.get("WODBUSTER_USUARIO", ""),
        password=os.environ.get("WODBUSTER_PASSWORD", ""),
        gmail_usuario=os.environ.get("GMAIL_USUARIO") or None,
        gmail_password=os.environ.get("GMAIL_APP_PASSWORD") or None,
        directorio_datos=Path(os.environ.get("WODBOT_DATOS", datos.get("directorio_datos", "datos"))),
        ruta=ruta,
    )
    if avisos.get("eventos"):
        cfg.eventos_email = {str(e) for e in avisos["eventos"]}
    if requiere_credenciales and not (cfg.usuario and cfg.password):
        raise ConfigError("Faltan WODBUSTER_USUARIO y WODBUSTER_PASSWORD en las variables de entorno (o en .env)")
    return cfg


def carga_env(ruta: str | os.PathLike = ".env") -> None:
    """Carga un archivo .env sencillo (CLAVE=valor) sin pisar variables ya definidas."""
    ruta = Path(ruta)
    if not ruta.exists():
        return
    for linea in ruta.read_text(encoding="utf-8").splitlines():
        linea = linea.strip()
        if not linea or linea.startswith("#") or "=" not in linea:
            continue
        clave, valor = linea.split("=", 1)
        os.environ.setdefault(clave.strip(), valor.strip().strip('"').strip("'"))
