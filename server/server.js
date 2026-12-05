'use strict';
/* HAROWEY - servidor del chat (version 1).
   Lleva la lista de conectados y pasa los mensajes. NO guarda los chats.
   Solo escribe en reports.log cuando alguien usa Danger. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const pushLib = require('./push');

const PORT = +process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const REPORTS = process.env.REPORTS || path.join(__dirname, 'reports.log');
const ALLOWED = (process.env.ORIGINS || 'https://www.harowey.com,https://harowey.com').split(',');
const MAX_ENC = 12000;          // largo máximo del mensaje ya cifrado
const MAX_CLIENTS = 2000;
const AWAY_MS = 20 * 24 * 3600 * 1000;   // una sesión cortada se mantiene 20 días (o hasta que la persona la cierre)
const B64U = /^[A-Za-z0-9_-]+$/;
const validKey = k => (typeof k === 'string' && k.length >= 80 && k.length <= 100 && B64U.test(k)) ? k : '';
const VAPID = pushLib.loadKeys(process.env.VAPID_FILE || '/opt/harowey/vapid.pem');
function pushTo(c) {   // aviso sin contenido a quien está ausente (máximo uno por minuto)
  const now = Date.now();
  if (!c.push || now - (c.lastPush || 0) < 60000) return;
  c.lastPush = now;
  pushLib.notify(VAPID, c.push, 'https://www.harowey.com').then(code => { if (code === 404 || code === 410) c.push = ''; });
}

const clients = new Map();   // id -> client
let nextId = 1;
let reportN = 0;
try {
  const last = fs.readFileSync(REPORTS, 'utf8').trim().split('\n').pop();
  if (last) reportN = JSON.parse(last).n || 0;
} catch (e) {}

// Retransmisor TURN (coturn en este mismo servidor): claves que vencen en 24 horas
let TURN_SECRET = '';
try { TURN_SECRET = fs.readFileSync(process.env.TURN_SECRET_FILE || '/opt/harowey/turn.secret', 'utf8').trim(); } catch (e) {}
const TURN_HOST = process.env.TURN_HOST || 'harowey.com';
function turnCreds() {
  if (!TURN_SECRET) return undefined;
  const username = String(Math.floor(Date.now() / 1000) + 86400) + ':harowey';
  const credential = require('crypto').createHmac('sha1', TURN_SECRET).update(username).digest('base64');
  return { urls: ['turn:' + TURN_HOST + ':3478?transport=udp', 'turn:' + TURN_HOST + ':3478?transport=tcp'], username, credential };
}

const norm = s => String(s).trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const pub = c => ({ id: c.id, name: c.name, flag: c.flag, lang: c.lang, country: c.country, k: c.k || '' });
const joined = () => Array.from(clients.values()).filter(c => c.joined);
const QT = new Set(['msg', 'blocked', 'unblocked', 'hide', 'report']);
const send = (c, o) => {
  if (c.away) { if (QT.has(o.t) && c.q.length < 100) { c.q.push(o); if (o.t === 'msg') pushTo(c); } return; }   // ausente: los mensajes (ya cifrados) esperan solo en memoria
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify(o));
};
const broadcast = (o, except) => joined().forEach(c => { if (c !== except) send(c, o); });
const count = () => joined().length;
const hiddenBetween = (a, b) => a.hidden.has(b.id) || b.hidden.has(a.id);

const server = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (process.env.STATIC && req.url.split('?')[0] === '/chat/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(process.env.STATIC, 'index.html')));
    return;
  }
  res.writeHead(404); res.end();
});
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

wss.on('connection', (ws, req) => {
  const origin = req.headers.origin;
  if (origin && !ALLOWED.includes(origin) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) { ws.close(1008, 'origin'); return; }
  if (clients.size >= MAX_CLIENTS) { ws.close(1013, 'full'); return; }
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const ua = String(req.headers['user-agent'] || '').slice(0, 200);
  const c = { id: nextId++, ws, ip, ua, joined: false, name: '', flag: '', lang: 'es', country: 0, blocks: new Set(), hidden: new Set(), bucket: 20, last: Date.now() };
  clients.set(c.id, c);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  send(c, { t: 'hello', count: count(), ice: turnCreds(), vapid: VAPID.pub });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    const now = Date.now();
    c.bucket = Math.min(20, c.bucket + (now - c.last) / 500);
    c.last = now;
    c.sb = Math.min(80, (c.sb === undefined ? 80 : c.sb) + (now - (c.sl || now)) / 50);
    c.sl = now;
    if (m.t === 'sig') { if (c.sb < 1) return; c.sb -= 1; }
    else if (m.t !== 'ping') { if (c.bucket < 1) return; c.bucket -= 1; }

    if (m.t === 'ping') { send(c, { t: 'pong' }); return; }

    if (m.t === 'join' || m.t === 'profile') {
      const name = String(m.name || '').trim().slice(0, 20);
      const country = Math.max(0, Math.min(99, +m.country || 0));
      if (name.length < 2) { send(c, { t: 'bad', why: 'name' }); return; }
      const k = norm(name);
      for (const o of Array.from(clients.values())) {   // quien se cortó y vuelve a entrar con su nombre desde la misma conexión
        if (o !== c && o.away && o.ip === c.ip && norm(o.name) === k) { clearTimeout(o.timer); o.away = false; leave(o); clients.delete(o.id); }
      }
      if (joined().some(o => o !== c && norm(o.name) === k)) { send(c, { t: 'taken' }); return; }
      c.name = name;
      c.country = country;
      c.flag = String(m.flag || '').slice(0, 8);
      c.lang = String(m.lang || 'es').slice(0, 5);
      c.k = validKey(m.k) || c.k || '';
      const first = !c.joined;
      c.joined = true;
      if (first) {
        clients.delete(c.id); c.id = nextId++; clients.set(c.id, c);   // id nuevo en cada entrada
        c.blocks.clear(); c.hidden.clear();
        c.token = require('crypto').randomBytes(16).toString('hex');
        send(c, { t: 'joined', token: c.token, id: c.id, users: joined().filter(o => o !== c).map(pub), count: count() });
        broadcast({ t: 'user', user: pub(c) }, c);
        broadcast({ t: 'count', n: count() }, c);
      } else {
        send(c, { t: 'profile-ok' });
        broadcast({ t: 'user', user: pub(c) }, c);
      }
      return;
    }

    if (m.t === 'release') {   // el mismo aparato volvió a abrir la página: se borra su sesión anterior
      const tok = String(m.token || '');
      const o = tok && !c.joined && Array.from(clients.values()).find(x => x !== c && x.joined && x.token === tok);
      if (o) { clearTimeout(o.timer); o.replaced = true; o.away = false; try { if (o.ws !== ws) o.ws.terminate(); } catch (e) {} leave(o); clients.delete(o.id); }
      return;
    }

    if (m.t === 'resume') {   // volver a la sesión después de un corte (hasta 3 minutos)
      const tok = String(m.token || '');
      const a = tok && !c.joined && Array.from(clients.values()).find(o => o !== c && o.joined && o.token === tok);
      if (!a) { send(c, { t: 'resume-fail' }); return; }
      clearTimeout(a.timer); a.replaced = true;
      try { if (a.ws !== ws) { if (a.ws.readyState === 1) a.ws.send(JSON.stringify({ t: 'replaced' })); a.ws.terminate(); } } catch (e) {}
      clients.delete(c.id); clients.delete(a.id);
      c.id = a.id; c.name = a.name; c.flag = a.flag; c.lang = a.lang; c.country = a.country; c.k = a.k; c.push = a.push;
      c.blocks = a.blocks; c.hidden = a.hidden; c.token = a.token; c.joined = true; c.away = false;
      clients.set(c.id, c);
      send(c, { t: 'resumed', id: c.id, me: pub(c), users: joined().filter(o => o !== c).map(pub), count: count() });
      (a.q || []).forEach(o => send(c, o));
      return;
    }

    if (!c.joined) return;
    if (c.replaced) return;

    if (m.t === 'leave') { c.token = null; leave(c); return; }

    const to = clients.get(+m.to);
    if (m.t === 'sig') {
      if (!to || !to.joined || to === c) return;
      if (hiddenBetween(c, to) || to.blocks.has(c.id)) return;
      if (JSON.stringify(m.d || {}).length > 8000) return;
      send(to, { t: 'sig', from: c.id, d: m.d });
      return;
    }
    if (m.t === 'push') {   // dirección para avisarle a esta sesión cuando está ausente
      const ep = String(m.endpoint || '');
      c.push = pushLib.ALLOWED.test(ep) ? ep : '';
      return;
    }
    if (m.t === 'msg') {   // el mensaje llega cifrado de punta a punta: el servidor no puede leerlo
      const e = m.enc;
      if (!e || typeof e.i !== 'string' || typeof e.c !== 'string' || e.i.length > 24 || e.c.length > MAX_ENC || !B64U.test(e.i) || !B64U.test(e.c)) return;
      if (!to || !to.joined || to === c) return;
      if (hiddenBetween(c, to) || to.blocks.has(c.id)) return;   // bloqueado o Danger: no llega
      send(to, { t: 'msg', from: c.id, enc: { i: e.i, c: e.c }, ts: Date.now() });
      return;
    }
    if (m.t === 'block' && to && to !== c) {
      c.blocks.add(to.id);
      if (to.joined) send(to, { t: 'blocked', by: c.id });
      return;
    }
    if (m.t === 'unblock' && to && to !== c) {
      c.blocks.delete(to.id);
      if (to.joined) send(to, { t: 'unblocked', by: c.id });
      return;
    }
    if (m.t === 'danger' && to && to !== c) {
      reportN += 1;
      const rec = { n: reportN, at: new Date().toISOString(), from: c.name, fromIp: c.ip, to: to.name, toIp: to.ip };
      try { fs.appendFileSync(REPORTS, JSON.stringify(rec) + '\n'); } catch (e) {}
      c.hidden.add(to.id); to.hidden.add(c.id);
      send(c, { t: 'report', n: reportN, id: to.id });
      if (to.joined) send(to, { t: 'hide', id: c.id });
      return;
    }
  });

  ws.on('close', () => {
    if (c.replaced) return;
    if (c.joined && c.token) {   // se cortó (celular dormido, señal): se lo mantiene 3 minutos para que vuelva sin que lo vean salir
      c.away = true; c.q = [];
      c.timer = setTimeout(() => { c.away = false; leave(c); clients.delete(c.id); }, AWAY_MS);
      return;
    }
    leave(c); clients.delete(c.id);
  });
  ws.on('error', () => {});
});

function leave(c) {
  if (!c.joined) return;
  c.joined = false;
  broadcast({ t: 'left', id: c.id });
  broadcast({ t: 'count', n: count() });
}

setInterval(() => {
  wss.clients.forEach(ws => { if (!ws.isAlive) { ws.terminate(); return; } ws.isAlive = false; ws.ping(); });
}, 30000);

server.listen(PORT, HOST, () => console.log('HAROWEY chat en ' + HOST + ':' + PORT));
