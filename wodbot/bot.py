"""Lógica del bot: reserva al abrir, vigilancia de clases llenas, lista de espera,
cancelaciones y recordatorios."""
from __future__ import annotations

import datetime as dt
import logging
import random
import time
import unicodedata
from dataclasses import dataclass
from typing import Callable, Optional

import requests

from .client import Clase, Dia, WodBusterClient, WodBusterError, LoginError, ESTADO_CAMBIABLE
from .config import ClaseObjetivo, Config
from .notifier import Notificador
from .state import Estado

log = logging.getLogger(__name__)

# No intentamos reservar clases que empiezan en menos de esto
MINUTOS_MINIMOS_ANTES_DE_CLASE = 10
# Antes de cada apertura, el bot se prepara (sesión, conexión) con este margen
PREPARACION_S = 90


DIAS_CORTOS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"]


def fecha_corta(fecha: dt.date) -> str:
    return f"{DIAS_CORTOS[fecha.weekday()]} {fecha.strftime('%d/%m')}"


def _norm(texto: str) -> str:
    return unicodedata.normalize("NFKD", texto).encode("ascii", "ignore").decode().lower()


def espera_hasta(ts: float, reloj: Callable[[], float] = time.time) -> None:
    """Duerme hasta el instante `ts` (epoch) con precisión de milisegundos."""
    while True:
        queda = ts - reloj()
        if queda <= 0:
            return
        if queda > 1.0:
            time.sleep(min(queda - 0.5, 30))
        else:
            time.sleep(max(queda / 2, 0.002))


@dataclass(frozen=True)
class Objetivo:
    """Una clase concreta (fecha + hora) que queremos."""
    fecha: dt.date
    clase: ClaseObjetivo
    tz: dt.tzinfo

    @property
    def hora(self) -> dt.time:
        return self.clase.hora

    @property
    def inicio(self) -> dt.datetime:
        return dt.datetime.combine(self.fecha, self.hora, tzinfo=self.tz)

    @property
    def clave(self) -> str:
        return f"{self.fecha.isoformat()} {self.hora.strftime('%H:%M')}"

    def describe(self) -> str:
        tipo = f" {self.clase.tipo}" if self.clase.tipo else ""
        return f"{fecha_corta(self.fecha)} {self.hora.strftime('%H:%M')}{tipo}"


def apertura(cfg: Config, obj: Objetivo) -> dt.datetime:
    hora = cfg.hora_apertura or obj.hora
    dia = obj.fecha - dt.timedelta(days=cfg.dias_antelacion)
    return dt.datetime.combine(dia, hora, tzinfo=cfg.tz)


def limite_cancelacion(cfg: Config, obj_inicio: dt.datetime) -> dt.datetime:
    return obj_inicio - dt.timedelta(hours=cfg.limite_cancelacion_h)


def objetivos(cfg: Config, desde: dt.date, hasta: dt.date) -> list[Objetivo]:
    res = []
    fecha = desde
    while fecha <= hasta:
        for c in cfg.clases:
            if c.aplica_a(fecha):
                res.append(Objetivo(fecha, c, cfg.tz))
        fecha += dt.timedelta(days=1)
    return sorted(res, key=lambda o: o.inicio)


def busca_clase(dia: Dia, obj: Objetivo) -> Optional[Clase]:
    candidatas = [c for c in dia.clases if (c.hora.hour, c.hora.minute) == (obj.hora.hour, obj.hora.minute)]
    if obj.clase.tipo:
        candidatas = [c for c in candidatas if _norm(obj.clase.tipo) in _norm(c.nombre)]
    if not candidatas:
        return None
    # Si ya estoy apuntado a una, esa es la buena
    for c in candidatas:
        if c.reservada:
            return c
    return candidatas[0]


def _mensaje_es_reintentable(msg: str) -> bool:
    """Errores típicos cuando se pide un pelín antes de que abra la reserva."""
    m = _norm(msg)
    return any(p in m for p in ("todavia", "aun no", "no esta disponible", "no se puede reservar todavia",
                                 "abre", "publicad", "espere", "intentelo"))


class Bot:
    def __init__(self, cfg: Config, client: WodBusterClient, notif: Notificador, estado: Estado,
                 reloj: Callable[[], float] = time.time):
        self.cfg = cfg
        self.client = client
        self.notif = notif
        self.estado = estado
        self.reloj = reloj

    # ------------------------------------------------------------- utilidades
    def ahora(self) -> dt.datetime:
        return dt.datetime.fromtimestamp(self.reloj(), tz=self.cfg.tz)

    def _avisa_una_vez(self, clave: str, evento: str, asunto: str, cuerpo: str) -> None:
        if self.estado.hecho(clave):
            return
        self.notif.enviar(evento, asunto, cuerpo)
        self.estado.marca(clave)

    def _marca_reservada(self, obj: Objetivo) -> None:
        if not self.estado.hecho(f"reservada:{obj.clave}"):
            self.estado.marca(f"reservada:{obj.clave}")

    # ----------------------------------------------------------- reservar una
    def intenta_reservar(self, obj: Objetivo, dia: Dia, origen: str) -> str:
        """Devuelve: 'ok', 'ya', 'lleno', 'reintentar', 'no_existe', 'cambio', 'error'."""
        clase = busca_clase(dia, obj)
        if clase is None:
            return "no_existe"
        if clase.reservada:
            self._marca_reservada(obj)
            return "ya"
        if clase.llena:
            return "lleno"
        mover = clase.estado == ESTADO_CAMBIABLE
        if mover and not self.cfg.permitir_cambio:
            self._avisa_una_vez(
                f"aviso-cambio:{obj.clave}", "error", f"No reservo {obj.describe()}: ya tienes otra clase ese día",
                f"La clase {clase.describe()} tiene plaza, pero WodBuster solo permite *cambiar* tu otra "
                "reserva de ese día a esta. Si quieres que lo haga, pon 'permitir_cambio: true' en 'reservas'.")
            return "cambio"
        t0 = time.perf_counter()
        res = self.client.reservar(clase, mover=mover)
        ms = (time.perf_counter() - t0) * 1000
        if res.ok:
            self._marca_reservada(obj)
            log.info("RESERVADA %s (%s, %.0f ms)", clase.describe(), origen, ms)
            evento = "plaza" if origen == "vigilancia" else "reserva"
            asunto = ("¡Plaza conseguida! " if evento == "plaza" else "Reserva hecha: ") + clase.describe()
            limite = limite_cancelacion(self.cfg, obj.inicio)
            self.notif.enviar(evento, asunto,
                              f"He reservado {clase.describe()} ({'movida desde tu otra clase' if mover else 'nueva'}).\n"
                              f"Si no vas a ir, cancela antes del {limite.strftime('%d/%m %H:%M')} "
                              "o añade la fecha a 'ausencias' y la cancelo yo.")
            return "ok"
        log.warning("Reserva rechazada %s: %s", clase.describe(), res.mensaje)
        if _mensaje_es_reintentable(res.mensaje):
            return "reintentar"
        m = _norm(res.mensaje)
        if "complet" in m or "llen" in m or "plazas" in m:
            return "lleno"
        self._ultimo_error = res.mensaje
        return "error"

    def _apuntar_lista_espera(self, obj: Objetivo, dia: Dia) -> None:
        if not self.cfg.lista_espera or not obj.clase.vigilar:
            return
        clave = f"espera:{obj.clave}"
        if self.estado.hecho(clave):
            return
        clase = busca_clase(dia, obj)
        if clase is None or clase.reservada:
            return
        try:
            res = self.client.lista_espera(clase)
        except WodBusterError as e:
            res = None
            log.warning("Lista de espera no disponible para %s: %s", clase.describe(), e)
        self.estado.marca(clave)
        if res and res.ok:
            self.notif.enviar("lista_espera", f"En lista de espera: {clase.describe()}",
                              f"La clase {clase.describe()} está llena ({clase.ocupadas}/{clase.plazas}). "
                              "Te he apuntado a la lista de espera / aviso de WodBuster y además la vigilo "
                              f"cada ~{self.cfg.intervalo_vigilancia_s:.0f} s para reservar en cuanto haya hueco.")
        else:
            motivo = (res.mensaje if res else "") or "WodBuster no lo permite para esta clase"
            self.notif.enviar("lleno", f"Clase llena: {clase.describe()}",
                              f"La clase {clase.describe()} está llena ({clase.ocupadas}/{clase.plazas}). "
                              f"No pude apuntarte a la lista de espera ({motivo}), pero la vigilo cada "
                              f"~{self.cfg.intervalo_vigilancia_s:.0f} s y la reservo si alguien cancela.")

    # --------------------------------------------------- reserva al abrir
    def proximas_aperturas(self, desde: dt.datetime, horas: float = 48) -> list[tuple[dt.datetime, list[Objetivo]]]:
        """Aperturas pendientes desde `desde` (incluye las abiertas hace poco que siguen en ventana)."""
        inicio_busqueda = desde.date()
        fin_busqueda = (desde + dt.timedelta(hours=horas)).date() + dt.timedelta(days=self.cfg.dias_antelacion)
        grupos: dict[dt.datetime, list[Objetivo]] = {}
        for obj in objetivos(self.cfg, inicio_busqueda, fin_busqueda):
            if not obj.clase.reservar or self.cfg.esta_ausente(obj.fecha, obj.hora):
                continue
            ap = apertura(self.cfg, obj)
            if ap + dt.timedelta(seconds=self.cfg.ventana_reintento_s) < desde:
                continue
            if ap > desde + dt.timedelta(hours=horas):
                continue
            if self.estado.hecho(f"apertura:{obj.clave}"):
                continue
            grupos.setdefault(ap, []).append(obj)
        return sorted(grupos.items())

    def reservar_en_apertura(self, momento: dt.datetime, objs: list[Objetivo]) -> dict[str, str]:
        """Espera al segundo exacto de apertura y reserva lo antes posible."""
        resultados: dict[str, str] = {}
        log.info("Preparando apertura de %s: %s", momento.strftime("%d/%m %H:%M:%S"),
                 ", ".join(o.describe() for o in objs))
        self.client.asegura_sesion()
        fechas = sorted({o.fecha for o in objs})
        pendientes = list(objs)

        # Calentamos la conexión y, si WodBuster nos dice cuánto falta, usamos su reloj.
        objetivo_ts = momento.timestamp()
        for fecha in fechas:
            dia = self.client.dia(fecha)
            if dia.publicado:
                continue
            s = dia.segundos_hasta_publicacion
            if isinstance(s, (int, float)) and 0 < s < PREPARACION_S * 3:
                ts_servidor = self.reloj() + float(s)
                if abs(ts_servidor - objetivo_ts) > 0.5:
                    log.info("El servidor dice que abre en %.1f s (desfase con tu config: %+.1f s)",
                             s, ts_servidor - objetivo_ts)
                objetivo_ts = min(objetivo_ts, ts_servidor)

        if self.reloj() < objetivo_ts - 20:
            espera_hasta(objetivo_ts - 15, self.reloj)
            self.client.dia(fechas[0])  # mantiene viva la conexión TLS
        espera_hasta(objetivo_ts - self.cfg.adelanto_ms / 1000, self.reloj)
        log.info("¡Abre! Lanzando peticiones")

        fin = objetivo_ts + self.cfg.ventana_reintento_s
        intentos = 0
        while pendientes and self.reloj() < fin:
            intentos += 1
            for fecha in sorted({o.fecha for o in pendientes}):
                try:
                    dia = self.client.dia(fecha)
                except (WodBusterError, requests.RequestException) as e:
                    log.warning("Error leyendo el horario: %s", e)
                    continue
                if not dia.publicado:
                    continue
                for obj in [o for o in pendientes if o.fecha == fecha]:
                    try:
                        r = self.intenta_reservar(obj, dia, "apertura")
                    except (WodBusterError, requests.RequestException) as e:
                        log.warning("Error reservando %s: %s", obj.describe(), e)
                        continue
                    if r == "reintentar":
                        continue
                    if r == "no_existe" and self.reloj() < objetivo_ts + 10:
                        continue  # a veces el horario se publica por partes
                    resultados[obj.clave] = r
                    pendientes.remove(obj)
                    if r == "lleno":
                        self._apuntar_lista_espera(obj, dia)
                    elif r == "no_existe":
                        self.notif.enviar("error", f"No encuentro la clase {obj.describe()}",
                                          f"El horario del {obj.fecha.strftime('%d/%m')} está publicado pero no hay "
                                          f"ninguna clase a las {obj.hora.strftime('%H:%M')}"
                                          + (f" que contenga '{obj.clase.tipo}'" if obj.clase.tipo else "") + ".")
                    elif r == "error":
                        self.notif.enviar("error", f"No pude reservar {obj.describe()}",
                                          f"WodBuster respondió: {getattr(self, '_ultimo_error', '')}")
            if pendientes:
                time.sleep(0.12 if self.reloj() < objetivo_ts + 15 else 1.0)

        for obj in pendientes:
            resultados[obj.clave] = "tiempo_agotado"
            self.notif.enviar("error", f"No pude reservar {obj.describe()}",
                              f"Pasaron {self.cfg.ventana_reintento_s} s desde la apertura y la reserva seguía sin "
                              "estar disponible. Revisa 'dias_antelacion' y 'hora_apertura' en config.yaml. "
                              "Seguiré vigilándola por si hay plaza.")
        for obj in objs:
            self.estado.marca(f"apertura:{obj.clave}")
        log.info("Apertura terminada tras %d rondas: %s", intentos, resultados)
        return resultados

    # ------------------------------------------------------------- vigilancia
    def vigilar(self) -> None:
        ahora = self.ahora()
        por_fecha: dict[dt.date, list[Objetivo]] = {}
        for obj in objetivos(self.cfg, ahora.date(), ahora.date() + dt.timedelta(days=self.cfg.dias_vista)):
            if not obj.clase.vigilar or self.cfg.esta_ausente(obj.fecha, obj.hora):
                continue
            if obj.inicio < ahora + dt.timedelta(minutes=MINUTOS_MINIMOS_ANTES_DE_CLASE):
                continue
            if apertura(self.cfg, obj) > ahora:
                continue  # aún no abre: de eso se encarga la reserva programada
            if self.estado.hecho(f"cancelada:{obj.clave}"):
                continue
            por_fecha.setdefault(obj.fecha, []).append(obj)

        for fecha, objs in por_fecha.items():
            dia = self.client.dia(fecha)
            if not dia.publicado:
                continue
            for obj in objs:
                clase = busca_clase(dia, obj)
                if clase is None:
                    continue
                if clase.reservada:
                    self._marca_reservada(obj)
                    if not self.estado.hecho(f"vista:{obj.clave}"):
                        self.estado.marca(f"vista:{obj.clave}")
                    continue
                if self.estado.hecho(f"reservada:{obj.clave}") and not self.estado.hecho(f"vista:{obj.clave}"):
                    continue  # recién reservada: esperamos a que WodBuster la muestre
                if self.estado.hecho(f"vista:{obj.clave}"):
                    # La vimos reservada y ya no lo está: la has cancelado tú. No la volvemos a coger.
                    self.estado.marca(f"cancelada:{obj.clave}")
                    self.notif.enviar("cancelacion", f"Ya no estás en {clase.describe()}",
                                      "Parece que cancelaste esta clase desde WodBuster. No la vuelvo a reservar.")
                    continue
                if clase.llena:
                    self._apuntar_lista_espera(obj, dia)
                    continue
                r = self.intenta_reservar(obj, dia, "vigilancia")
                if r == "error":
                    self._avisa_una_vez(f"error-vig:{obj.clave}", "error", f"No pude reservar {obj.describe()}",
                                        f"Había plaza, pero WodBuster respondió: {getattr(self, '_ultimo_error', '')}")

    # ------------------------------------------- cancelaciones y recordatorios
    def gestionar_cancelaciones(self) -> None:
        ahora = self.ahora()
        hasta = ahora.date() + dt.timedelta(days=self.cfg.dias_vista)
        fechas = {a.fecha for a in self.cfg.ausencias if ahora.date() <= a.fecha <= hasta}
        recordar = []
        if self.cfg.recordatorio_h > 0:
            for obj in objetivos(self.cfg, ahora.date(), hasta):
                lim = limite_cancelacion(self.cfg, obj.inicio)
                if lim - dt.timedelta(hours=self.cfg.recordatorio_h) <= ahora < lim \
                        and not self.estado.hecho(f"recordatorio:{obj.clave}") \
                        and not self.cfg.esta_ausente(obj.fecha, obj.hora):
                    recordar.append(obj)
                    fechas.add(obj.fecha)

        for fecha in sorted(fechas):
            dia = self.client.dia(fecha)
            for clase in dia.clases:
                if not clase.reservada or not self.cfg.esta_ausente(fecha, clase.hora):
                    continue
                inicio = dt.datetime.combine(fecha, clase.hora, tzinfo=self.cfg.tz)
                if inicio <= ahora:
                    continue
                clave = f"{fecha.isoformat()} {clase.hora.strftime('%H:%M')}"
                if self.estado.hecho(f"cancelada:{clave}"):
                    continue  # ya la cancelamos (o la volviste a reservar tú a mano)
                lim = limite_cancelacion(self.cfg, inicio)
                if ahora >= lim:
                    self._avisa_una_vez(f"tarde:{clave}", "cancelacion", f"Ya es tarde para cancelar {clase.describe()}",
                                        f"Marcaste ausencia, pero el plazo de cancelación terminó el "
                                        f"{lim.strftime('%d/%m %H:%M')}. Cancélala a mano si tu box lo permite.")
                    continue
                res = self.client.cancelar(clase)
                if res.ok:
                    self.estado.marca(f"cancelada:{clave}")
                    self.notif.enviar("cancelacion", f"Cancelada: {clase.describe()}",
                                      f"He cancelado {clase.describe()} porque la marcaste como ausencia.")
                else:
                    self._avisa_una_vez(f"error-cancel:{clave}", "error", f"No pude cancelar {clase.describe()}",
                                        f"WodBuster respondió: {res.mensaje or 'sin mensaje'}. "
                                        f"Cancélala a mano antes del {lim.strftime('%d/%m %H:%M')}.")
            for obj in [o for o in recordar if o.fecha == fecha]:
                clase = busca_clase(dia, obj)
                if clase and clase.reservada:
                    lim = limite_cancelacion(self.cfg, obj.inicio)
                    self._avisa_una_vez(f"recordatorio:{obj.clave}", "recordatorio",
                                        f"Recordatorio: {clase.describe()}",
                                        f"Tienes reservada {clase.describe()}. Si no vas a ir, cancela antes del "
                                        f"{lim.strftime('%d/%m a las %H:%M')} (o añade la fecha a 'ausencias').")

    # ------------------------------------------------------------- bucle 24/7
    def ejecutar(self, max_minutos: Optional[float] = None, recargar: Optional[Callable[[], Optional[Config]]] = None) -> None:
        fin = self.reloj() + max_minutos * 60 if max_minutos else None
        prox_vigilancia = 0.0
        prox_cancel = 0.0
        errores_seguidos = 0
        log.info("WodBot en marcha%s", f" durante {max_minutos:.0f} min" if max_minutos else "")
        self.client.asegura_sesion()
        while fin is None or self.reloj() < fin:
            try:
                if recargar:
                    nuevo = recargar()
                    if nuevo:
                        self.cfg = nuevo
                        log.info("Configuración recargada")
                ahora = self.ahora()
                aperturas = self.proximas_aperturas(ahora, horas=1)
                if aperturas and aperturas[0][0].timestamp() - self.reloj() <= PREPARACION_S:
                    self.reservar_en_apertura(*aperturas[0])
                    continue
                if self.reloj() >= prox_cancel:
                    self.gestionar_cancelaciones()
                    prox_cancel = self.reloj() + 60
                if self.reloj() >= prox_vigilancia:
                    self.vigilar()
                    jitter = random.uniform(-0.2, 0.2) * self.cfg.intervalo_vigilancia_s
                    prox_vigilancia = self.reloj() + self.cfg.intervalo_vigilancia_s + jitter
                errores_seguidos = 0
            except LoginError as e:
                self.notif.enviar("error", "No puedo iniciar sesión en WodBuster", str(e))
                log.error("%s. Reintento en 10 minutos.", e)
                time.sleep(600)
                continue
            except (WodBusterError, requests.RequestException) as e:
                errores_seguidos += 1
                espera = min(300, 5 * 2 ** min(errores_seguidos, 6))
                log.warning("Error (%d seguidos): %s. Reintento en %d s", errores_seguidos, e, espera)
                if errores_seguidos == 10:
                    self.notif.enviar("error", "WodBot tiene problemas para conectar",
                                      f"Llevo 10 errores seguidos. Último: {e}")
                time.sleep(espera)
                continue
            # Dormir hasta lo siguiente que toque (máx. 1 s para no perder una apertura)
            siguiente = min(prox_vigilancia, prox_cancel)
            time.sleep(max(0.2, min(1.0, siguiente - self.reloj())))
        log.info("Tiempo máximo alcanzado; salgo.")
