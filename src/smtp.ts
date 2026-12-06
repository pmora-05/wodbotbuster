// Envío de emails por Gmail (SMTP sobre TLS, puerto 465) con una contraseña de aplicación.
import { connect } from "cloudflare:sockets";

export interface OpcionesSmtp {
  usuario: string;
  password: string;
  host?: string;
  port?: number;
  tls?: boolean;
}

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

function cabeceraUtf8(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`;
}

export async function enviarEmail(o: OpcionesSmtp, para: string, asunto: string, texto: string): Promise<void> {
  const socket = connect(
    { hostname: o.host ?? "smtp.gmail.com", port: o.port ?? 465 },
    { secureTransport: o.tls === false ? "off" : "on", allowHalfOpen: false },
  );
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const dec = new TextDecoder();
  let buffer = "";

  async function respuesta(): Promise<{ code: number; texto: string }> {
    // Respuesta SMTP: líneas "250-..." seguidas de una final "250 ..."
    const lineas: string[] = [];
    for (;;) {
      let i: number;
      while ((i = buffer.indexOf("\r\n")) >= 0) {
        const linea = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        lineas.push(linea);
        if (/^\d{3} /.test(linea) || /^\d{3}$/.test(linea)) {
          return { code: parseInt(linea.slice(0, 3), 10), texto: lineas.join("\n") };
        }
      }
      const { value, done } = await reader.read();
      if (done) throw new Error("El servidor de correo cerró la conexión");
      buffer += dec.decode(value, { stream: true });
    }
  }

  async function orden(cmd: string | null, esperado: number[]): Promise<void> {
    if (cmd !== null) await writer.write(new TextEncoder().encode(cmd + "\r\n"));
    const r = await respuesta();
    if (!esperado.includes(r.code)) {
      const visible = cmd?.startsWith("AUTH") ? "AUTH" : cmd;
      throw new Error(`SMTP ${visible ?? "saludo"}: ${r.texto}`);
    }
  }

  try {
    await orden(null, [220]);
    await orden("EHLO wodbot", [250]);
    await orden("AUTH PLAIN " + b64(`\0${o.usuario}\0${o.password}`), [235]);
    await orden(`MAIL FROM:<${o.usuario}>`, [250]);
    for (const d of para.split(/[,;\s]+/).filter(Boolean)) await orden(`RCPT TO:<${d}>`, [250, 251]);
    await orden("DATA", [354]);
    const cuerpo = b64(texto).replace(/.{1,76}/g, "$&\r\n");
    const msg = [
      `From: WodBot <${o.usuario}>`,
      `To: ${para}`,
      `Subject: ${cabeceraUtf8(asunto)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@wodbot>`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      cuerpo,
      ".",
    ].join("\r\n");
    await orden(msg, [250]);
    await orden("QUIT", [221]).catch(() => {});
  } finally {
    try { reader.releaseLock(); writer.releaseLock(); await socket.close(); } catch { /* ya cerrado */ }
  }
}
