"""Avisos por email (Gmail con contraseña de aplicación)."""
from __future__ import annotations

import logging
import smtplib
import ssl
from email.message import EmailMessage

log = logging.getLogger(__name__)


class Notificador:
    def __init__(self, usuario: str | None, password: str | None, destino: str | None,
                 eventos: set[str] | None = None):
        self.usuario = usuario
        self.password = password
        self.destino = destino or usuario
        self.eventos = eventos

    @property
    def activo(self) -> bool:
        return bool(self.usuario and self.password and self.destino)

    def enviar(self, evento: str, asunto: str, cuerpo: str) -> bool:
        log.info("[%s] %s", evento, asunto)
        if self.eventos is not None and evento not in self.eventos:
            return False
        if not self.activo:
            log.debug("Email desactivado (faltan GMAIL_USUARIO / GMAIL_APP_PASSWORD)")
            return False
        msg = EmailMessage()
        msg["Subject"] = f"WodBot · {asunto}"
        msg["From"] = self.usuario
        msg["To"] = self.destino
        msg.set_content(cuerpo + "\n\n— WodBot")
        try:
            with smtplib.SMTP_SSL("smtp.gmail.com", 465, context=ssl.create_default_context(), timeout=20) as s:
                s.login(self.usuario, self.password)
                s.send_message(msg)
            return True
        except (smtplib.SMTPException, OSError) as e:
            log.error("No pude enviar el email: %s", e)
            return False
