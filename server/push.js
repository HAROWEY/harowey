'use strict';
/* HAROWEY - avisos al celular (Web Push), sin librerías.
   El aviso va SIN contenido: el celular solo muestra "Tenés un mensaje nuevo".
   Se guarda solo la dirección del aviso de cada sesión, en memoria. */
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');

const b64u = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Solo se avisa a los servicios de avisos conocidos (evita que alguien nos haga llamar a cualquier dirección)
const ALLOWED = /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\/[\x21-\x7e]{1,500}$/;

function loadKeys(file) {
  let priv;
  try { priv = crypto.createPrivateKey(fs.readFileSync(file)); }
  catch (e) {
    priv = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    try { fs.writeFileSync(file, priv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 }); } catch (err) {}
  }
  const der = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' });
  return { priv, pub: b64u(der.slice(-65)) };   // punto sin comprimir de 65 bytes
}

function auth(keys, endpoint, subject) {
  const h = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const p = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(h + '.' + p), { key: keys.priv, dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + h + '.' + p + '.' + b64u(sig) + ', k=' + keys.pub;
}

// Avisa (sin contenido). Devuelve una promesa con el código de respuesta.
function notify(keys, endpoint, subject) {
  return new Promise(resolve => {
    if (!ALLOWED.test(endpoint)) { resolve(0); return; }
    const u = new URL(endpoint);
    const req = https.request({
      hostname: u.hostname, port: u.port || 443, path: u.pathname + u.search, method: 'POST',
      headers: { TTL: '86400', Urgency: 'normal', Authorization: auth(keys, endpoint, subject), 'Content-Length': '0' }
    }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve(0));
    req.setTimeout(8000, () => { req.destroy(); resolve(0); });
    req.end();
  });
}

module.exports = { loadKeys, auth, notify, ALLOWED, b64u };
