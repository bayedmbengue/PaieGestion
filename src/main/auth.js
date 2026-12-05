'use strict';
const crypto = require('crypto');

const ITERATIONS = 210000;   // PBKDF2-HMAC-SHA512 (recommandation OWASP)
const KEYLEN = 64;

function hashPassword(password, salt = crypto.randomBytes(16), iterations = ITERATIONS) {
  const hash = crypto.pbkdf2Sync(String(password), salt, iterations, KEYLEN, 'sha512');
  return { hash, salt };
}

function verifyPassword(password, hash, salt, iterations = ITERATIONS) {
  if (!hash || !salt) return false;
  const h = crypto.pbkdf2Sync(String(password), salt, iterations, KEYLEN, 'sha512');
  return h.length === hash.length && crypto.timingSafeEqual(h, hash);
}

/** Blocage 30 s après 5 échecs consécutifs sur un même identifiant. */
class Throttle {
  constructor(maxFails = 5, lockMs = 30000, now = () => Date.now()) {
    this.maxFails = maxFails; this.lockMs = lockMs; this.now = now; this.map = new Map();
  }
  check(key) {
    const e = this.map.get(key);
    if (e && e.until > this.now()) {
      throw new Error(`Trop d'échecs de connexion. Réessayez dans ${Math.ceil((e.until - this.now()) / 1000)} s.`);
    }
  }
  fail(key) {
    const e = this.map.get(key) || { n: 0, until: 0 };
    e.n += 1;
    if (e.n >= this.maxFails) { e.until = this.now() + this.lockMs; e.n = 0; }
    this.map.set(key, e);
  }
  ok(key) { this.map.delete(key); }
}

/** Règles de mot de passe : 8 caractères au moins, au moins une lettre et un chiffre, sans l'identifiant. */
const REGLE_MDP = '8 caractères au moins, dont au moins une lettre et un chiffre, sans reprendre l\'identifiant';
function validatePassword(password, login) {
  const p = String(password || '');
  if (p.length < 8) throw new Error('Le mot de passe doit contenir au moins 8 caractères.');
  if (p.length > 128) throw new Error('Le mot de passe ne doit pas dépasser 128 caractères.');
  if (!/[A-Za-zÀ-ÿ]/.test(p) || !/[0-9]/.test(p)) throw new Error('Le mot de passe doit contenir au moins une lettre et un chiffre.');
  const l = String(login || '').trim().toLowerCase();
  if (l.length >= 3 && p.toLowerCase().includes(l)) throw new Error("Le mot de passe ne doit pas contenir l'identifiant.");
}

/** Blocage durable : 5 échecs en 15 minutes sur un identifiant bloquent la connexion 15 minutes (compté dans le journal d'audit). */
const BLOCAGE = { echecs: 5, minutes: 15 };
/** Session fermée après 30 minutes sans aucune action. */
const INACTIVITE_MS = 30 * 60 * 1000;

module.exports = { hashPassword, verifyPassword, Throttle, ITERATIONS, validatePassword, REGLE_MDP, BLOCAGE, INACTIVITE_MS };
