"""Línea de comandos: python -m wodbot <comando>."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import logging
import logging.handlers
import sys

from .bot import Bot, Objetivo, apertura, busca_clase, fecha_corta, objetivos
from .client import WodBusterClient, WodBusterError
from .config import ClaseObjetivo, Config, ConfigError, carga_config, carga_env, _parse_hora
from .notifier import Notificador
from .state import Estado

log = logging.getLogger("wodbot")


def _logging(cfg: Config | None, verbose: bool) -> None:
    handlers: list[logging.Handler] = [logging.StreamHandler(sys.stdout)]
    if cfg:
        cfg.directorio_datos.mkdir(parents=True, exist_ok=True)
        handlers.append(logging.handlers.RotatingFileHandler(
            cfg.directorio_datos / "wodbot.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8"))
    logging.basicConfig(level=logging.DEBUG if verbose else logging.INFO, handlers=handlers, force=True,
                        format="%(asctime)s.%(msecs)03d %(levelname)-7s %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
    logging.getLogger("urllib3").setLevel(logging.WARNING)


def _construye(cfg: Config) -> Bot:
    client = WodBusterClient(cfg.box_url, cfg.usuario, cfg.password,
                             ruta_cookies=cfg.directorio_datos / "cookies.json")
    notif = Notificador(cfg.gmail_usuario, cfg.gmail_password, cfg.email_destino, cfg.eventos_email)
    return Bot(cfg, client, notif, Estado(cfg.directorio_datos / "estado.json"))


def _fecha(texto: str, cfg: Config) -> dt.date:
    hoy = dt.datetime.now(cfg.tz).date()
    t = texto.lower()
    if t in ("hoy",):
        return hoy
    if t in ("manana", "mañana"):
        return hoy + dt.timedelta(days=1)
    return dt.date.fromisoformat(texto)


def cmd_probar(cfg: Config, args) -> int:
    bot = _construye(cfg)
    bot.client.login()
    print(f"✔ Sesión iniciada en {cfg.box_url} (id atleta: {bot.client.id_atleta or 'no detectado'})")
    hoy = dt.datetime.now(cfg.tz).date()
    dia = bot.client.dia(hoy)
    print(f"✔ Horario de hoy leído: {len(dia.clases)} clases")
    if bot.notif.activo:
        ok = bot.notif.enviar("prueba", "Prueba de email", "Si lees esto, los avisos por email funcionan.")
        print("✔ Email de prueba enviado a " + str(bot.notif.destino) if ok else "✘ No se pudo enviar el email")
    else:
        print("· Email no configurado (GMAIL_USUARIO / GMAIL_APP_PASSWORD)")
    return 0


def cmd_horario(cfg: Config, args) -> int:
    bot = _construye(cfg)
    bot.client.asegura_sesion()
    fecha = _fecha(args.fecha, cfg)
    dia = bot.client.dia(fecha)
    print(f"Horario del {fecha_corta(fecha)}/{fecha.year}:")
    if not dia.publicado:
        extra = f" (abre: {dia.primera_hora_publicacion})" if dia.primera_hora_publicacion else ""
        print(f"  Aún no publicado{extra}")
    for c in dia.clases:
        marca = "✔ RESERVADA" if c.reservada else ("LLENA" if c.llena else f"{c.libres} libres")
        print(f"  {c.hora.strftime('%H:%M')}  {c.nombre:<25} {c.ocupadas:>2}/{c.plazas:<2}  {marca:<12} [{c.estado}] id={c.id}")
    return 0


def cmd_plan(cfg: Config, args) -> int:
    ahora = dt.datetime.now(cfg.tz)
    print(f"Clases objetivo (próximos {args.dias} días):")
    for obj in objetivos(cfg, ahora.date(), ahora.date() + dt.timedelta(days=args.dias)):
        ap = apertura(cfg, obj)
        ausente = "  (AUSENCIA: no se reserva)" if cfg.esta_ausente(obj.fecha, obj.hora) else ""
        estado = "abierta" if ap <= ahora else f"abre {fecha_corta(ap.date())} {ap.strftime('%H:%M:%S')}"
        flags = ("R" if obj.clase.reservar else "-") + ("V" if obj.clase.vigilar else "-")
        print(f"  {obj.describe():<22} {estado:<26} [{flags}]{ausente}")
    print("\n[R] = reserva al abrir, [V] = vigila si está llena")
    return 0


def _objetivo_manual(cfg: Config, args) -> Objetivo:
    fecha = _fecha(args.fecha, cfg)
    return Objetivo(fecha, ClaseObjetivo(hora=_parse_hora(args.hora, "hora"), fecha=fecha, tipo=args.tipo), cfg.tz)


def cmd_reservar(cfg: Config, args) -> int:
    bot = _construye(cfg)
    bot.client.asegura_sesion()
    obj = _objetivo_manual(cfg, args)
    if args.esperar:
        ap = apertura(cfg, obj)
        print(f"Esperando a la apertura: {ap.strftime('%d/%m %H:%M:%S')}")
        r = bot.reservar_en_apertura(ap, [obj])
        print(r)
        return 0 if r.get(obj.clave) in ("ok", "ya") else 1
    dia = bot.client.dia(obj.fecha)
    r = bot.intenta_reservar(obj, dia, "manual")
    print({"ok": "✔ Reservada", "ya": "✔ Ya estabas apuntado", "lleno": "✘ Está llena",
           "no_existe": "✘ No encuentro esa clase"}.get(r, f"✘ {r}"))
    if r == "lleno" and args.espera:
        bot._apuntar_lista_espera(obj, dia)
    return 0 if r in ("ok", "ya") else 1


def cmd_cancelar(cfg: Config, args) -> int:
    bot = _construye(cfg)
    bot.client.asegura_sesion()
    obj = _objetivo_manual(cfg, args)
    clase = busca_clase(bot.client.dia(obj.fecha), obj)
    if not clase or not clase.reservada:
        print("✘ No tienes reservada esa clase")
        return 1
    res = bot.client.cancelar(clase)
    print("✔ Cancelada" if res.ok else f"✘ {res.mensaje}")
    if res.ok:
        bot.estado.marca(f"cancelada:{obj.clave}")
    return 0 if res.ok else 1


def cmd_diagnostico(cfg: Config, args) -> int:
    bot = _construye(cfg)
    bot.client.asegura_sesion()
    fecha = _fecha(args.fecha, cfg)
    datos = bot.client.dia_raw(fecha)
    ruta = cfg.directorio_datos / f"diagnostico-{fecha.isoformat()}.json"
    ruta.write_text(json.dumps(datos, indent=2, ensure_ascii=False))
    estados = sorted({v.get("TipoEstado") for f in datos.get("Data") or [] for v in f.get("Valores") or []} - {None})
    print(f"Guardado en {ruta}. Claves: {sorted(datos)}. Estados vistos: {estados}")
    return 0


def cmd_ejecutar(cfg: Config, args) -> int:
    bot = _construye(cfg)
    ruta = cfg.ruta
    mtime = [ruta.stat().st_mtime if ruta else 0]

    def recargar():
        try:
            m = ruta.stat().st_mtime
            if m != mtime[0]:
                mtime[0] = m
                return carga_config(ruta)
        except (OSError, ConfigError) as e:
            log.error("No recargo config.yaml: %s", e)
        return None

    bot.ejecutar(max_minutos=args.max_minutos, recargar=recargar if ruta else None)
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="wodbot", description="Reserva automática de clases en WodBuster")
    p.add_argument("-c", "--config", help="ruta de config.yaml (por defecto ./config.yaml)")
    p.add_argument("-v", "--verbose", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("ejecutar", help="modo 24/7: reserva al abrir, vigila, cancela y avisa")
    s.add_argument("--max-minutos", type=float, help="salir tras N minutos (para GitHub Actions)")
    s.set_defaults(f=cmd_ejecutar)

    sub.add_parser("probar", help="comprueba login, horario y email").set_defaults(f=cmd_probar)
    s = sub.add_parser("plan", help="muestra tus clases objetivo y cuándo abren")
    s.add_argument("--dias", type=int, default=14)
    s.set_defaults(f=cmd_plan, sin_credenciales=True)
    s = sub.add_parser("horario", help="muestra el horario de un día")
    s.add_argument("fecha", nargs="?", default="hoy", help="AAAA-MM-DD, hoy o mañana")
    s.set_defaults(f=cmd_horario)
    for nombre, f, ayuda in (("reservar", cmd_reservar, "reserva una clase ahora"),
                             ("cancelar", cmd_cancelar, "cancela una clase")):
        s = sub.add_parser(nombre, help=ayuda)
        s.add_argument("fecha", help="AAAA-MM-DD, hoy o mañana")
        s.add_argument("hora", help="HH:MM")
        s.add_argument("--tipo", help="texto del nombre de la clase (si hay varias a esa hora)")
        if nombre == "reservar":
            s.add_argument("--esperar", action="store_true", help="espera a la apertura y reserva al segundo")
            s.add_argument("--espera", action="store_true", help="si está llena, apúntate a la lista de espera")
        s.set_defaults(f=f)
    s = sub.add_parser("diagnostico", help="guarda la respuesta cruda de WodBuster de un día")
    s.add_argument("fecha", nargs="?", default="hoy")
    s.set_defaults(f=cmd_diagnostico)

    args = p.parse_args(argv)
    carga_env()
    try:
        cfg = carga_config(args.config, requiere_credenciales=not getattr(args, "sin_credenciales", False))
    except ConfigError as e:
        print(f"Error de configuración: {e}", file=sys.stderr)
        return 2
    _logging(cfg, args.verbose)
    try:
        return args.f(cfg, args)
    except WodBusterError as e:
        log.error("%s", e)
        return 1
    except KeyboardInterrupt:
        return 130
