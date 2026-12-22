// Web Push: encrypts a message for one phone (RFC 8291) and signs the request (RFC 8292).
const te = new TextEncoder(), P256 = { name: "ECDSA", namedCurve: "P-256" }, DH = { name: "ECDH", namedCurve: "P-256" };
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const un64 = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const join = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

export async function makeKeys() {
  const k = await crypto.subtle.generateKey(P256, true, ["sign", "verify"]);
  return { publicKey: b64(await crypto.subtle.exportKey("raw", k.publicKey)), privateKey: (await crypto.subtle.exportKey("jwk", k.privateKey)).d };
}

export async function signature(endpoint, subject, publicKey, privateKey) {
  const pub = un64(publicKey);
  const key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: b64(pub.slice(1, 33)), y: b64(pub.slice(33)), d: privateKey }, P256, false, ["sign"]);
  const part = o => b64(te.encode(JSON.stringify(o)));
  const head = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject });
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(head));
  return `vapid t=${head}.${b64(sig)}, k=${publicKey}`;
}

async function hkdf(salt, secret, info, length) {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

export async function encrypt(message, p256dh, auth) {
  const phone = un64(p256dh), mine = await crypto.subtle.generateKey(DH, true, ["deriveBits"]);
  const me = new Uint8Array(await crypto.subtle.exportKey("raw", mine.publicKey)), salt = crypto.getRandomValues(new Uint8Array(16));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", phone, DH, false, []) }, mine.privateKey, 256));
  const ikm = await hkdf(un64(auth), shared, join(te.encode("WebPush: info\0"), phone, me), 32);
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(te.encode(message), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, me.length]), me, sealed);
}
