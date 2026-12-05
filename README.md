# HAROWEY

Chat anónimo para adultos (18+). Sin cuentas ni registro. Este es el código completo de www.harowey.com, para que cualquiera pueda ver cómo funciona.

## Qué hace el servidor
- Lleva la lista de conectados (nombre, bandera, idioma, clave pública) solo en memoria.
- Pasa mensajes y señales de conexión entre dos personas.
- No hay base de datos. Al cerrar la sesión se borra todo.

## Qué protege tu material
- El texto va cifrado de punta a punta en el navegador (ECDH P-256 + HKDF-SHA256 + AES-GCM). La clave privada nunca sale de tu aparato.
- Fotos, audio, video, archivos y transmisión en vivo van directo entre los dos navegadores (WebRTC). Si no hay camino directo pasan por un retransmisor TURN, y siguen cifrados por WebRTC.
- Las notificaciones no llevan contenido: solo dicen "Tenés un mensaje nuevo".

## Límites, con honestidad
- Las claves no se verifican entre personas: un servidor malicioso podría, en teoría, cambiarlas. No hay verificación de seguridad todavía.
- El servidor puede ver datos de conexión: nombres elegidos, IP, horarios y quién habla con quién.
- Los mensajes para alguien ausente quedan en la memoria del servidor (hasta 100, cifrados) y se pierden si el servidor se reinicia.
- Si el aparato de alguien está comprometido, el cifrado no ayuda.
- No es para menores. Cada persona es responsable de lo que comparte.

## Archivos
- Página: `index.html`, `sw.js`, `manifest.webmanifest`.
- Servidor (Node.js + ws): `server.js` y `push.js` (avisos).

## Licencia
MIT.
