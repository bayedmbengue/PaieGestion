'use strict';
/**
 * Double authentification par code à usage unique (TOTP, RFC 6238) : Google Authenticator, Microsoft Authenticator…
 * Code à 6 chiffres renouvelé toutes les 30 secondes ; un écart d'une période (±30 s) est toléré pour
 * l'horloge du téléphone ; un code déjà accepté ne sert pas deux fois. Codes de secours : 8 codes à usage unique,
 * stockés sous forme d'empreinte (SHA-256), pour le cas où le téléphone est perdu.
 */
const crypto = require('crypto');

const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PAS = 30;

function base32Encode(buf) {
  let bits = 0; let val = 0; let out = '';
  for (const b of buf) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHA[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHA[(val << (5 - bits)) & 31];
  return out;
}

function base32Decode(txt) {
  const s = String(txt || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let val = 0; const out = [];
  for (const c of s) {
    const i = ALPHA.indexOf(c);
    if (i < 0) throw new Error('Secret invalide.');
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

const genererSecret = () => base32Encode(crypto.randomBytes(20));

/** Code à 6 chiffres pour le pas de temps donné (HOTP, RFC 4226). */
function code(secret, pas) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(pas));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}

const pasCourant = (ms = Date.now()) => Math.floor(ms / 1000 / PAS);

/**
 * Vérifie un code : renvoie le pas accepté, ou null. dernierPas : dernier pas déjà accepté (rejeu refusé).
 * Comparaison en temps constant.
 */
function verifier(secret, saisi, { dernierPas = null, ms = Date.now(), fenetre = 1 } = {}) {
  const c = String(saisi || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const p0 = pasCourant(ms);
  for (let d = -fenetre; d <= fenetre; d++) {
    const p = p0 + d;
    if (dernierPas != null && p <= Number(dernierPas)) continue;
    if (crypto.timingSafeEqual(Buffer.from(code(secret, p)), Buffer.from(c))) return p;
  }
  return null;
}

/** Adresse otpauth:// à mettre dans le QR code (lue par l'application d'authentification). */
function uri(secret, compte, emetteur = 'PaieGestion') {
  const e = encodeURIComponent(emetteur);
  return `otpauth://totp/${e}:${encodeURIComponent(compte)}?secret=${secret}&issuer=${e}&algorithm=SHA1&digits=6&period=${PAS}`;
}

// ───────────── Codes de secours ─────────────
const empreinte = (c) => crypto.createHash('sha256').update(String(c).toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

/** 8 codes « XXXX-XXXX » (sans caractères ambigus) et leurs empreintes à enregistrer. */
function codesSecours(n = 8) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const codes = [];
  for (let i = 0; i < n; i++) {
    const b = crypto.randomBytes(8);
    const s = [...b].map((x) => A[x % A.length]).join('');
    codes.push(`${s.slice(0, 4)}-${s.slice(4)}`);
  }
  return { codes, stockage: codes.map(empreinte).join(';') };
}

/** Utilise un code de secours : renvoie la nouvelle liste d'empreintes (sans ce code), ou null s'il est inconnu. */
function utiliserSecours(stockage, saisi) {
  const liste = String(stockage || '').split(';').filter(Boolean);
  const e = empreinte(saisi);
  const i = liste.findIndex((x) => crypto.timingSafeEqual(Buffer.from(x), Buffer.from(e)));
  if (i < 0) return null;
  liste.splice(i, 1);
  return liste.join(';');
}

module.exports = { base32Encode, base32Decode, genererSecret, code, pasCourant, verifier, uri, codesSecours, utiliserSecours, PAS };
