// Alertas de Captación al grupo de Telegram «Tech LyN». Sin teléfonos ni datos personales: solo nombres de ciclos,
// horas y enlaces de ClickUp. Con TECH_LYN_BOT_TOKEN y TECH_LYN_CHAT_ID se manda por la API de bots de Telegram; si
// no, al webhook de alertas de Netelip (NETELIP_ALERT_WEBHOOK_URL); si tampoco, queda solo en el log. Nunca lanza:
// una alerta que no sale no debe tumbar el ciclo que la manda.

export type Alertar = (texto: string) => Promise<void>;

const CORREO = /[^\s@;,]+@[^\s@;,]+\.[a-z]{2,}/gi;
const TELEFONO = /\+?\d[\d\s().-]{6,}\d/g;

/** Quita correos y cualquier secuencia que parezca un teléfono (8 cifras o más) del texto de un error. */
export function sinDatosPersonales(texto: string): string {
  return texto.replace(CORREO, '[correo]').replace(TELEFONO, '[número]');
}

export function crearAlertaTech(env: NodeJS.ProcessEnv = process.env, f: typeof fetch = fetch): Alertar {
  const token = env.TECH_LYN_BOT_TOKEN?.trim();
  const chat = env.TECH_LYN_CHAT_ID?.trim();
  const webhook = env.NETELIP_ALERT_WEBHOOK_URL?.trim();
  const destino = token && chat
    ? { url: `https://api.telegram.org/bot${token}/sendMessage`, cuerpo: (text: string) => ({ chat_id: chat, text, disable_web_page_preview: true }) }
    : webhook ? { url: webhook, cuerpo: (text: string) => ({ text }) } : null;
  return async (texto) => {
    console.error(`[captacion-alerta] ${texto}`);
    if (!destino) return;
    try {
      const r = await f(destino.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(destino.cuerpo(texto)), signal: AbortSignal.timeout(10_000) });
      if (!r.ok) console.error(`[captacion-alerta] No se pudo enviar la alerta (HTTP ${r.status})`);
    } catch (error) {
      console.error('[captacion-alerta] No se pudo enviar la alerta:', (error as Error).name);   // el mensaje podría llevar la URL con el token
    }
  };
}
