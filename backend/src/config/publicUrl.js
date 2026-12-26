/*
  Render publica la dirección del servicio en RENDER_EXTERNAL_URL. Sirve como
  CLIENT_URL mientras no haya un dominio propio configurado.

  Debe importarse antes que app.js, que lee CLIENT_URL al cargar.
*/
if (!process.env.CLIENT_URL && process.env.RENDER_EXTERNAL_URL) {
  process.env.CLIENT_URL = process.env.RENDER_EXTERNAL_URL
}
