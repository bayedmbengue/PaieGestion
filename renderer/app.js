'use strict';
/* PaieGestion — interface. Aucune donnée n'est lue directement : tout passe par window.paie (pont sécurisé). */

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null || n === '' ? '' : new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(Number(n))));
const fmtDate = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const MOIS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
const PERMS = {
  ADMIN: ['read', 'write', 'paie', 'export', 'admin', 'valider'], GESTIONNAIRE: ['read', 'write', 'paie', 'export'],
  VALIDATEUR: ['read', 'export', 'valider'], COMPTABLE: ['read', 'export'], LECTEUR: ['read'],
};
const ROLE_LABEL = { ADMIN: 'Administrateur', GESTIONNAIRE: 'Gestionnaire de paie', VALIDATEUR: 'Validateur de la paie', COMPTABLE: 'Comptable', LECTEUR: 'Lecture seule' };
const today = () => new Date().toISOString().slice(0, 10);

const state = {
  user: null, info: null, page: 'accueil', annee: new Date().getFullYear(), mois: new Date().getMonth() + 1, periode: null,
  paramTab: 'param', congeTab: 'demandes', congeAnnee: new Date().getFullYear(), congeStatut: '', comptaTab: 'ecritures',
  rubTab: 'catalogue', rubType: '', rubQ: '', rubEmp: '', rubRub: '', rubActifOnly: true,
  declTab: 'decl_ir', declAnnee: new Date().getFullYear(), declDebut: new Date().getMonth() + 1, declFin: new Date().getMonth() + 1,
  rapTab: 'journal', rapPretVue: 'situation', rapPretEtat: 'TOUS', rapAnnee: new Date().getFullYear(), rapMois: new Date().getMonth() + 1,
  rapPerDebut: new Date().getMonth() + 1, rapPerFin: new Date().getMonth() + 1,
  rapAnnDebut: 1, rapAnnFin: 12,
  rapDateDebut: `${new Date().getFullYear()}-01-01`, rapDateFin: `${new Date().getFullYear()}-12-31`,
  rapEmp: '', rapCat: '', rapAnnuelVue: 'mois', rapOrg: 'TOUS', rapActif: '1', rapCongeStatut: '', rapCongeVue: 'demandes',
};
const can = (p) => !!state.user && (PERMS[state.user.role] || []).includes(p);

async function api(channel, ...args) {
  const r = await window.paie.call(channel, ...args);
  if (!r.ok) {
    if (/Session expirée/.test(r.error)) { state.user = null; closeModal(); showLogin(false, r.error); }
    else if (/Changement de mot de passe obligatoire/.test(r.error)) { closeModal(); showForcedChange(); }
    throw new Error(r.error);
  }
  return r.data;
}

function toast(msg, type = 'ok') {
  const d = document.createElement('div');
  d.className = type; d.textContent = msg;
  $('#toast').appendChild(d);
  setTimeout(() => d.remove(), type === 'err' ? 7000 : 3500);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, 'err'); } };

// ───────────── Fenêtres modales ─────────────
function closeModal() { $('#modal').innerHTML = ''; }
function openModal({ title, body, wide, buttons = [], onOpen }) {
  const m = $('#modal');
  m.innerHTML = `<div class="overlay"><div class="dlg ${wide ? 'wide' : ''}" role="dialog" aria-modal="true"><div class="dh"><h3>${esc(title)}</h3><button class="x" data-x aria-label="Fermer">✕</button></div><div class="db">${body}</div><div class="df"></div></div></div>`;
  $('[data-x]', m).onclick = closeModal;
  const df = $('.df', m);
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.textContent = b.label; btn.className = b.cls || '';
    btn.onclick = async () => {
      btn.disabled = true;
      try { const r = await b.onClick(); if (r !== false) closeModal(); } catch (e) { toast(e.message, 'err'); } finally { btn.disabled = false; }
    };
    df.appendChild(btn);
  }
  if (onOpen) onOpen($('.db', m));
}
const cancelBtn = { label: 'Fermer', onClick: () => true };
/** Demande de confirmation ; `html` : message déjà composé en HTML sûr (pas de donnée saisie non échappée). */
function confirmBox(message, label = 'Confirmer', cls = 'p', html = false) {
  return new Promise((resolve) => {
    openModal({
      title: 'Confirmation', body: `<p style="line-height:1.5">${html ? message : esc(message)}</p>`,
      buttons: [{ label: 'Annuler', onClick: () => { resolve(false); return true; } }, { label, cls, onClick: () => { resolve(true); return true; } }],
    });
    $('[data-x]').onclick = () => { closeModal(); resolve(false); };
  });
}

// ───────────── Aides de formulaire ─────────────
const inp = (label, name, v = '', type = 'text', extra = '', cls = '') =>
  `<label class="f ${cls}"><span>${esc(label)}</span><input name="${name}" type="${type}" value="${esc(v)}" ${extra}></label>`;
const sel = (label, name, opts, v, cls = '') =>
  `<label class="f ${cls}"><span>${esc(label)}</span><select name="${name}">${opts.map(([val, txt]) => `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(txt)}</option>`).join('')}</select></label>`;
const chk = (label, name, v) => `<label class="f chk"><input type="checkbox" name="${name}" ${v ? 'checked' : ''}> <span>${esc(label)}</span></label>`;
function formData(form) {
  const d = {};
  new FormData(form).forEach((v, k) => { d[k] = v; });
  form.querySelectorAll('input[type=checkbox]').forEach((c) => { d[c.name] = c.checked; });
  return d;
}

// ───────────── Connexion ─────────────
function showLogin(needsAdmin, msg) {
  const pw = (label, name, extra = '') => `<label class="f"><span>${esc(label)}</span><span class="pw"><input name="${name}" type="password" ${extra}><button type="button" class="eye" data-eye title="Afficher / masquer le mot de passe" aria-label="Afficher le mot de passe">${icon('eye', 16)}</button></span></label>`;
  $('#root').innerHTML = `<div class="login">
    <div class="lbrand">
      <div class="logo"><span class="mark">${icon('wallet', 22)}</span><span>PaieGestion<small>Gestion de la paie · Sénégal</small></span></div>
      <div class="lpitch"><h2>La paie de vos équipes, calculée au franc près.</h2>
        <ul><li>${icon('users', 16)} Dossiers employés, contrats et rubriques</li>
          <li>${icon('wallet', 16)} IPRES, CSS, IPM, IR et TRIMF calculés automatiquement</li>
          <li>${icon('file', 16)} Bulletins PDF, écritures comptables et déclarations</li></ul></div>
      <p class="lfoot">${icon('lock', 14)} Données conservées sur votre serveur SQL, sans connexion internet.</p>
    </div>
    <div class="lside"><form id="lf" class="card" autocomplete="off">
      <h1>${needsAdmin ? 'Bienvenue' : 'Connexion'}</h1>
      <p>${needsAdmin ? 'Première utilisation : créez le compte administrateur.' : 'Connectez-vous pour accéder à votre espace de paie.'}</p>
      ${needsAdmin ? inp('Nom complet', 'nom', '', 'text', 'required') : ''}
      ${inp('Identifiant', 'login', '', 'text', 'required autofocus')}
      ${pw('Mot de passe', 'password', 'required')}
      ${needsAdmin ? pw('Confirmer le mot de passe', 'password2', 'required') + '<p class="hint">8 caractères minimum.</p>' : ''}
      <div id="lmsg">${msg ? `<div class="msg">${esc(msg)}</div>` : ''}</div>
      <div class="row"><button class="p" type="submit">${needsAdmin ? 'Créer le compte et entrer' : 'Se connecter'}</button></div>
      ${state.info ? `<p class="dbinfo">${icon('db', 13)} ${esc(state.info.database)} sur ${esc(state.info.server)}${state.info.version ? ` · v${esc(state.info.version)}` : ''}</p>` : ''}
    </form></div></div>`;
  document.querySelectorAll('[data-eye]').forEach((b) => {
    b.onclick = () => {
      const i = b.previousElementSibling; const show = i.type === 'password';
      i.type = show ? 'text' : 'password'; b.classList.toggle('on', show);
      b.setAttribute('aria-label', show ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
    };
  });
  $('#lf').onsubmit = async (ev) => {
    ev.preventDefault();
    const d = formData(ev.target);
    const err = (t) => { $('#lmsg').innerHTML = `<div class="msg">${esc(t)}</div>`; };
    const btn = $('button[type=submit]', ev.target); btn.disabled = true;
    try {
      if (needsAdmin) {
        if (d.password !== d.password2) throw new Error('Les deux mots de passe ne correspondent pas.');
        await api('auth:createAdmin', { Login: d.login, NomComplet: d.nom, Password: d.password });
      }
      const r = await api('auth:login', { login: d.login, password: d.password });
      if (r && r.deuxFacteurs) { showCode2fa(r.login); return; }
      state.user = r;
      suiteConnexion(d.password);
    } catch (e) { err(e.message); btn.disabled = false; }
  };
}

/** Après le mot de passe : changement imposé, puis activation imposée de la double authentification, puis l'application. */
function suiteConnexion(ancienMdp) {
  if (state.user.mustChange) showForcedChange(ancienMdp);
  else if (state.user.must2fa) showActivation2fa();
  else showApp();
}

/** Deuxième étape de la connexion : code de l'application d'authentification (ou code de secours). */
function showCode2fa(login) {
  $('#root').innerHTML = `<div class="login solo"><form id="tf" class="card" autocomplete="off">
    <h1>Code de vérification</h1>
    <p>Ouvrez l'application d'authentification de votre téléphone et saisissez le code à 6 chiffres affiché pour PaieGestion (${esc(login)}).</p>
    ${inp('Code', 'code', '', 'text', 'required autofocus inputmode="numeric" autocomplete="one-time-code" maxlength="9" style="font-size:22px;letter-spacing:4px;text-align:center"')}
    <p class="hint">Téléphone perdu ? Saisissez un de vos codes de secours (format XXXX-XXXX).</p>
    <div id="tmsg"></div>
    <div class="row"><button class="p" type="submit">Valider</button></div>
    <p class="dbinfo"><a href="#" id="tf-out">Revenir à l'identifiant</a></p>
  </form></div>`;
  $('#tf-out').onclick = guard(async (ev) => { ev.preventDefault(); await api('auth:logout'); showLogin(false); });
  $('#tf').onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = $('button[type=submit]', ev.target); btn.disabled = true;
    try {
      state.user = await api('auth:verify2fa', { code: formData(ev.target).code });
      suiteConnexion();
    } catch (e) {
      $('#tmsg').innerHTML = `<div class="msg">${esc(e.message)}</div>`; btn.disabled = false;
      if (/reconnectez-vous|Délai dépassé/.test(e.message)) setTimeout(() => showLogin(false, e.message), 1500);
    }
  };
}

/** QR code (SVG) d'une adresse otpauth://, dessiné localement (aucun service extérieur). */
function qrSvg(texte) {
  if (typeof qrcode !== 'function') return '';
  const q = qrcode(0, 'M'); q.addData(texte); q.make();
  return q.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
}
const secretLisible = (s) => String(s).replace(/(.{4})/g, '$1 ').trim();

/** Écran d'activation (obligatoire pour un administrateur à sa connexion). */
async function showActivation2fa(depuisCompte = false) {
  const st = await api('auth:totpStart');
  const corps = `
    <ol class="etapes" style="padding-left:18px;line-height:1.6;margin:8px 0 12px">
      <li>Installez sur votre téléphone une application d'authentification : <b>Google Authenticator</b> ou <b>Microsoft Authenticator</b> (gratuites).</li>
      <li>Dans l'application, choisissez « Ajouter un compte » puis <b>scannez ce QR code</b>.</li>
      <li>Saisissez ci-dessous le code à 6 chiffres que l'application affiche.</li></ol>
    <div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap">
      <div style="width:190px;height:190px;background:#fff;border:1px solid #DCE5E1;border-radius:8px">${qrSvg(st.uri)}</div>
      <div style="flex:1;min-width:200px"><p class="muted" style="margin:0 0 4px">Impossible de scanner ? Saisissez cette clé dans l'application (type « basé sur l'heure ») :</p>
        <code style="font-size:15px;letter-spacing:1px;word-break:break-all">${esc(secretLisible(st.secret))}</code></div></div>
    <form id="af" autocomplete="off" style="margin-top:12px">${inp('Code affiché dans l\'application', 'code', '', 'text', 'required inputmode="numeric" autocomplete="one-time-code" maxlength="7" style="font-size:20px;letter-spacing:4px;text-align:center;max-width:220px"')}<div id="amsg"></div></form>`;
  const confirmer = async () => {
    const r = await api('auth:totpConfirm', { code: $('#af').code.value });
    state.user = r.user;
    montrerCodesSecours(r.codes, () => (depuisCompte ? true : (showApp(), true)));
  };
  if (depuisCompte) {
    openModal({ title: 'Activer la double authentification', wide: true, body: corps,
      buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Activer', cls: 'p', onClick: async () => { await confirmer(); return false; } }] });
    return;
  }
  $('#root').innerHTML = `<div class="login solo"><div class="card" style="max-width:620px">
    <h1>Double authentification</h1>
    <p>Pour protéger les données de paie, les administrateurs se connectent avec leur mot de passe <b>et</b> un code à usage unique affiché sur leur téléphone. Activez-la pour continuer (une seule fois).</p>
    ${corps}
    <div class="row"><button class="p" id="aok">Activer et continuer</button></div>
    <p class="dbinfo"><a href="#" id="af-out">Se déconnecter</a></p></div></div>`;
  $('#af').onsubmit = (ev) => { ev.preventDefault(); $('#aok').click(); };
  $('#aok').onclick = async () => {
    $('#aok').disabled = true;
    try { await confirmer(); } catch (e) { $('#amsg').innerHTML = `<div class="msg">${esc(e.message)}</div>`; $('#aok').disabled = false; }
  };
  $('#af-out').onclick = guard(async (ev) => { ev.preventDefault(); await api('auth:logout'); state.user = null; showLogin(false); });
}

/** Codes de secours : montrés une seule fois, à imprimer ou recopier. */
function montrerCodesSecours(codes, ensuite) {
  openModal({ title: 'Vos codes de secours', wide: true,
    body: `<p style="margin-top:0">Conservez ces <b>8 codes</b> en lieu sûr (imprimés, dans un coffre). Chacun permet <b>une</b> connexion si vous perdez votre téléphone. Ils ne seront plus affichés.</p>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;font:600 16px/1.2 monospace;margin:10px 0">${codes.map((c) => `<div style="padding:8px;border:1px solid #DCE5E1;border-radius:6px;text-align:center">${esc(c)}</div>`).join('')}</div>
      <label class="f chk"><input type="checkbox" id="cs_ok"> <span>J'ai conservé ces codes</span></label>`,
    buttons: [
      { label: 'Imprimer', onClick: () => { const w = window.open('', '_blank'); if (w) { w.document.write(`<pre style="font:16px monospace">PaieGestion — codes de secours (${esc(state.user.login)})\n\n${codes.join('\n')}</pre>`); w.document.close(); w.print(); } return false; } },
      { label: 'Copier', onClick: async () => { try { await navigator.clipboard.writeText(codes.join('\n')); toast('Codes copiés.'); } catch (e) { toast('Copie impossible : recopiez-les.', 'warn'); } return false; } },
      { label: 'Continuer', cls: 'p', onClick: () => { if (!$('#cs_ok').checked) { toast('Cochez « J\'ai conservé ces codes ».', 'warn'); return false; } return ensuite(); } },
    ] });
}

/** « Double authentification » de son compte (menu de l'utilisateur). */
async function openMa2fa() {
  const st = await api('auth:totpStatus');
  openModal({ title: 'Double authentification', wide: true,
    body: st.actif
      ? `<p style="margin-top:0"><span class="badge ok">Activée</span> La connexion demande votre mot de passe et le code de votre application d'authentification.</p>
         <p>Codes de secours restants : <b>${st.secoursRestants}</b>${st.secoursRestants <= 2 ? ' <span class="badge warn">à renouveler</span>' : ''}.</p>
         <form id="tsf" autocomplete="off">${inp('Code actuel de l\'application (pour confirmer)', 'code', '', 'text', 'inputmode="numeric" autocomplete="one-time-code" maxlength="6" style="max-width:220px"')}</form>
         ${st.obligatoire ? '<p class="muted">Obligatoire pour les administrateurs : elle ne peut pas être désactivée. Nouveau téléphone : demandez à un autre administrateur de la réinitialiser, puis activez-la de nouveau.</p>' : ''}`
      : `<p style="margin-top:0"><span class="badge">Non activée</span> Ajoutez un code à usage unique, affiché sur votre téléphone, à votre mot de passe : votre compte reste protégé même si votre mot de passe est découvert.</p>`,
    buttons: st.actif
      ? [{ label: 'Nouveaux codes de secours', onClick: async () => { const r = await api('auth:totpNewCodes', { code: $('#tsf').code.value }); montrerCodesSecours(r.codes, () => true); return false; } }]
        .concat(st.obligatoire ? [] : [{ label: 'Désactiver', cls: 'd', onClick: async () => { await api('auth:totpDisable', { code: $('#tsf').code.value }); toast('Double authentification désactivée.'); return true; } }])
        .concat([{ label: 'Fermer', cls: 'p', onClick: () => true }])
      : [{ label: 'Fermer', onClick: () => true }, { label: 'Activer', cls: 'p', onClick: () => { showActivation2fa(true); return false; } }] });
}

const REGLE_MDP = '8 caractères au moins, avec au moins une lettre et un chiffre, sans votre identifiant.';
const champMdp = (label, name, extra = '') => `<label class="f"><span>${esc(label)}</span><span class="pw"><input name="${name}" type="password" ${extra}><button type="button" class="eye" data-eye title="Afficher / masquer le mot de passe" aria-label="Afficher le mot de passe">${icon('eye', 16)}</button></span></label>`;
function brancherYeux(root = document) {
  root.querySelectorAll('[data-eye]').forEach((b) => {
    b.onclick = () => {
      const i = b.previousElementSibling; const show = i.type === 'password';
      i.type = show ? 'text' : 'password'; b.classList.toggle('on', show);
      b.setAttribute('aria-label', show ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
    };
  });
}
/** Vérifications faites avant l'envoi (le serveur refait les mêmes contrôles). */
function verifierNouveauMdp(nouveau, confirmation) {
  if (nouveau !== confirmation) throw new Error('Les deux nouveaux mots de passe ne correspondent pas.');
  if (nouveau.length < 8 || !/[A-Za-zÀ-ÿ]/.test(nouveau) || !/[0-9]/.test(nouveau)) throw new Error(`Mot de passe trop faible : ${REGLE_MDP}`);
}

/** Écran affiché quand un administrateur a créé le compte ou réinitialisé le mot de passe : le titulaire choisit le sien. */
function showForcedChange(ancienConnu) {
  $('#root').innerHTML = `<div class="login solo"><form id="cf" class="card" autocomplete="off">
    <h1>Nouveau mot de passe</h1>
    <p>Votre mot de passe a été fixé par un administrateur. Choisissez le vôtre pour continuer. ${esc(REGLE_MDP)}</p>
    ${ancienConnu ? '' : champMdp('Mot de passe actuel (provisoire)', 'ancien', 'required autofocus')}
    ${champMdp('Nouveau mot de passe', 'nouveau', `required ${ancienConnu ? 'autofocus' : ''}`)}
    ${champMdp('Confirmer le nouveau mot de passe', 'confirmation', 'required')}
    <div id="cmsg"></div>
    <div class="row"><button class="p" type="submit">Enregistrer et continuer</button></div>
    <p class="dbinfo"><a href="#" id="cf-out">Se déconnecter</a></p>
  </form></div>`;
  brancherYeux($('#cf'));
  $('#cf-out').onclick = guard(async (ev) => { ev.preventDefault(); await api('auth:logout'); state.user = null; showLogin(false); });
  $('#cf').onsubmit = async (ev) => {
    ev.preventDefault();
    const d = formData(ev.target);
    const btn = $('button[type=submit]', ev.target); btn.disabled = true;
    try {
      verifierNouveauMdp(d.nouveau, d.confirmation);
      state.user = await api('auth:changePassword', { ancien: ancienConnu || d.ancien, nouveau: d.nouveau });
      toast('Mot de passe enregistré.');
      if (state.user.must2fa) showActivation2fa(); else showApp();
    } catch (e) { $('#cmsg').innerHTML = `<div class="msg">${esc(e.message)}</div>`; btn.disabled = false; }
  };
}

/** « Mon mot de passe » : ouvert depuis le nom de l'utilisateur, en haut à droite. */
function openMonMotDePasse() {
  openModal({ title: 'Changer mon mot de passe', body: `<form id="mf" autocomplete="off">
    <p class="muted" style="margin-top:0">${esc(REGLE_MDP)}</p>
    ${champMdp('Mot de passe actuel', 'ancien', 'required autofocus')}${champMdp('Nouveau mot de passe', 'nouveau', 'required')}${champMdp('Confirmer le nouveau mot de passe', 'confirmation', 'required')}</form>`,
  onOpen: (root) => brancherYeux(root),
  buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => {
    const f = $('#mf'); if (!f.reportValidity()) return false;
    const d = formData(f); verifierNouveauMdp(d.nouveau, d.confirmation);
    await api('auth:changePassword', { ancien: d.ancien, nouveau: d.nouveau });
    toast('Mot de passe modifié.'); return true;
  } }] });
}

// ───────────── Icônes (SVG en ligne, aucun fichier externe) ─────────────
const ICON_PATHS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8"/><path d="M18.5 14.8c1.7.7 2.8 2.4 3 5.2"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="m9 15 2 2 4-4"/>',
  wallet: '<rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18"/><path d="M16 15h2"/><path d="M6 6V5a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  book: '<path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H20v15H5.5A1.5 1.5 0 0 0 4 19.5z"/><path d="M4 19.5A1.5 1.5 0 0 0 5.5 21H20v-3"/><path d="M8 7h8M8 11h6"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/><path d="M8 13h8M8 17h5"/>',
  chart: '<path d="M4 20V4"/><path d="M4 20h16"/><rect x="7" y="11" width="3" height="6" rx=".5"/><rect x="12" y="7" width="3" height="10" rx=".5"/><rect x="17" y="13" width="3" height="4" rx=".5"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  printer: '<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M6 14h12v7H6z"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14"/><path d="M12 17h.01"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  db: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
};
const icon = (name, size = 18) => `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;

// ───────────── Structure principale ─────────────
/* Menu : [identifiant, libellé, icône, droit nécessaire pour voir l'entrée].
   Le serveur contrôle toujours les droits ; masquer une entrée sert seulement à alléger le menu. */
const NAV = [
  { section: null, items: [['accueil', 'Accueil', 'home', 'read']] },
  { section: 'Personnel', items: [['employes', 'Employés', 'users', 'read'], ['conges', 'Congés & absences', 'calendar', 'read']] },
  { section: 'Paie', items: [['paie', 'Paie mensuelle', 'wallet', 'read'], ['rubriques', 'Rubriques de paie', 'list', 'write'], ['finannee', "Fin d'année", 'flag', 'paie']] },
  { section: 'Comptabilité & déclarations', items: [['compta', 'Comptabilité', 'book', 'export'], ['declarations', 'Déclarations', 'file', 'export'], ['rapports', 'Rapports', 'chart', 'read']] },
  { section: 'Administration', items: [['params', 'Paramètres', 'settings', 'admin'], ['aide', 'Aide', 'help', 'read']] },
];
const PAGES = NAV.flatMap((g) => g.items.map(([id, t, ic, perm]) => ({ id, t, ic, perm, section: g.section })));
const visiblePages = () => PAGES.filter((p) => can(p.perm));
const initials = (nom) => String(nom || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

function showApp() {
  const nav = NAV.map((g) => {
    const items = g.items.filter(([, , , perm]) => can(perm));
    if (!items.length) return '';
    return `${g.section ? `<div class="navsec">${esc(g.section)}</div>` : ''}${items.map(([id, t, ic]) => `<button class="nav" data-page="${id}">${icon(ic)}<span>${esc(t)}</span></button>`).join('')}`;
  }).join('');
  $('#root').innerHTML = `<div class="shell">
    <aside><div class="logo"><span class="mark">${icon('wallet', 20)}</span><span>PaieGestion<small>Gestion de la paie · Sénégal</small></span></div>
      <nav class="navlist" aria-label="Menu principal">${nav}</nav>
      <div class="foot">${icon('db', 14)}<span>${esc(state.info.database)} · ${esc(state.info.server)}<br>Version ${esc(state.info.version)} · <a href="#" id="nouv">Nouveautés</a></span></div></aside>
    <div class="content"><header class="top"><div class="crumb" id="crumb"></div><span class="sp"></span>
      <button class="who" id="moi" title="Changer mon mot de passe"><span class="avatar">${esc(initials(state.user.nom))}</span><span><b>${esc(state.user.nom)}</b><small>${esc(ROLE_LABEL[state.user.role] || state.user.role)}</small></span></button>
      <button id="aidectx" class="s ghost" title="Aide sur cette page" aria-label="Aide sur cette page">${icon('help', 16)}</button>
      <button id="logout" class="s ghost" title="Se déconnecter">${icon('logout', 16)} Déconnexion</button></header>
      <main id="page"></main></div></div>`;
  document.querySelectorAll('[data-page]').forEach((b) => { b.onclick = () => go(b.dataset.page); });
  $('#moi').onclick = openMonMotDePasse;
  $('#nouv').onclick = (ev) => { ev.preventDefault(); openNouveautes(); };
  $('#aidectx').onclick = () => { const f = (typeof AIDE !== 'undefined' ? AIDE : []).find((x) => x.pages.includes(state.page)); state.aideFiche = f ? f.id : null; go('aide'); };
  $('#logout').onclick = guard(async () => { await api('auth:logout'); state.user = null; state.page = 'accueil'; showLogin(false); });
  surveillerSousMenu();
  go(state.page);
}
function go(page) {
  if (!visiblePages().some((p) => p.id === page)) page = 'accueil';
  state.page = page;
  const p = PAGES.find((x) => x.id === page);
  document.querySelectorAll('[data-page]').forEach((b) => {
    const on = b.dataset.page === page;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  $('#crumb').innerHTML = `${p.section ? `<span class="muted">${esc(p.section)}</span><span class="muted">›</span>` : ''}<b>${esc(p.t)}</b>`;
  $('#page').innerHTML = '<p class="muted">Chargement…</p>';
  syncSousMenu();
  const fn = { accueil: pageAccueil, employes: pageEmployes, rubriques: pageRubriques, paie: pagePaie, conges: pageConges, compta: pageCompta, declarations: pageDeclarations, rapports: pageRapports, params: pageParams, finannee: pageFinAnnee, aide: pageAide }[page];
  guard(fn)();
}

/**
 * Sous-menu : les onglets d'une page (barre « .tabs » en tête de page) sont affichés dans le menu de gauche,
 * sous la rubrique ouverte ; la barre horizontale est masquée. Un clic dans le menu actionne l'onglet d'origine.
 */
function syncSousMenu() {
  document.querySelectorAll('aside .subnav').forEach((x) => x.remove());
  const page = $('#page'); if (!page) return;
  const bar = [...page.children].find((x) => x.classList && x.classList.contains('tabs'));
  const actif = document.querySelector('aside button.nav.on');
  const p = PAGES.find((x) => x.id === state.page);
  if (!bar || !actif) { if (p && $('#crumb')) $('#crumb').querySelectorAll('.sub').forEach((x) => x.remove()); return; }
  bar.classList.add('vers-menu');
  const btns = [...bar.querySelectorAll('button')];
  const sub = document.createElement('div');
  sub.className = 'subnav';
  btns.forEach((b) => {
    const x = document.createElement('button');
    x.type = 'button';
    x.className = `subitem${b.classList.contains('on') ? ' on' : ''}`;
    x.textContent = b.textContent.trim();
    if (b.classList.contains('on')) x.setAttribute('aria-current', 'page');
    x.onclick = () => b.click();
    sub.appendChild(x);
  });
  actif.after(sub);
  const on = btns.find((b) => b.classList.contains('on'));
  const crumb = $('#crumb');
  if (crumb && p) {
    crumb.querySelectorAll('.sub').forEach((x) => x.remove());
    if (on) crumb.insertAdjacentHTML('beforeend', `<span class="muted sub">›</span><span class="sub">${esc(on.textContent.trim())}</span>`);
  }
}
let obsSousMenu = null;
function surveillerSousMenu() {
  if (obsSousMenu) obsSousMenu.disconnect();
  const page = $('#page'); if (!page) return;
  // les pages remplacent leur contenu (et leur barre d'onglets) à chaque changement d'onglet
  obsSousMenu = new MutationObserver(() => syncSousMenu());
  obsSousMenu.observe(page, { childList: true });
}

// ───────────── Accueil (tableau de bord) ─────────────
async function pageAccueil() {
  const now = new Date();
  const todayIso = today();
  // Chaque bloc est chargé indépendamment : une erreur sur l'un n'empêche pas d'afficher les autres.
  const settle = (p) => p.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }));
  const [empR, travailR, entR, attenteR, approuvesR, paramsR, saveR] = await Promise.all([
    settle(api('emp:list')), settle(api('per:ouverte')), settle(api('ent:get')),
    settle(api('conge:list', { statut: 'DEMANDE' })), settle(api('conge:list', { annee: now.getFullYear(), statut: 'APPROUVE' })),
    settle(api('params:list')), settle(api('backup:reminder')),
  ]);
  const emps = empR.ok ? empR.v : [];
  const travail = travailR.ok ? travailR.v : null;
  // Période de référence : la période ouverte, sinon le mois en cours.
  const refA = travail ? travail.Annee : now.getFullYear();
  const refM = travail ? travail.Mois : now.getMonth() + 1;
  const perR = travail ? { ok: true, v: travail } : await settle(api('per:get', refA, refM));
  const per = perR.ok ? perR.v : null;
  const jr = per ? await settle(api('paie:journal', per.Id)) : { ok: true, v: [] };
  const rows = jr.ok ? jr.v : [];
  const sum = (k) => rows.reduce((s, r) => s + Number(r[k] || 0), 0);
  const nomPer = `${MOIS[refM - 1]} ${refA}`;

  const attente = attenteR.ok ? attenteR.v : [];
  const absents = (approuvesR.ok ? approuvesR.v : []).filter((c) => String(c.DateDebut).slice(0, 10) <= todayIso && String(c.DateFin).slice(0, 10) >= todayIso);
  const nonVerif = paramsR.ok ? ['param', 'ir', 'trimf'].reduce((n, k) => n + (paramsR.v[k] || []).filter((r) => !r.Verifie && !r.DateFin).length, 0) : 0;
  const cadres = emps.filter((e) => e.EstCadre).length;

  const dateLongue = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now);
  const entreprise = entR.ok && entR.v ? entR.v.Nom : '';
  const fcfa = (k) => (rows.length ? fmt(sum(k)) : '—');

  // État de la période de paie et action proposée
  let perStatut, perTexte, perAction;
  if (travail) {
    perStatut = '<span class="badge warn">Ouverte</span>';
    perTexte = rows.length ? `${rows.length} bulletin(s) calculé(s) sur ${emps.length} employé(s) actif(s)` : 'Aucun bulletin calculé pour le moment';
    perAction = can('paie') ? (rows.length ? 'Vérifier et clôturer' : 'Calculer la paie') : 'Consulter la paie';
  } else if (per && per.Cloturee) {
    perStatut = '<span class="badge ok">Clôturée</span>';
    perTexte = `${rows.length} bulletin(s) · aucune période n'est ouverte`;
    perAction = 'Consulter la paie';
  } else {
    perStatut = '<span class="badge">Non ouverte</span>';
    perTexte = "Aucune période de paie n'est ouverte";
    perAction = can('paie') ? 'Préparer la paie' : 'Consulter la paie';
  }
  const etapes = [['Ouverture', !!per], ['Calcul', rows.length > 0], ['Clôture', !!(per && per.Cloturee)]];

  const pastille = (bg, fg, ic, label, value, unit, sub) => `<div class="acc-k"><div class="acc-ic" style="background:${bg};color:${fg}">${icon(ic, 26)}</div><div><div class="l">${label}</div><div class="v">${value}${unit && value !== '—' ? `<small>${unit}</small>` : ''}</div><div class="s">${sub}</div></div></div>`;
  const synth = [
    ['Salaire brut', 'Brut'], ['Cotisations salariales', 'TotalCotisSalariales', true], ['Impôt sur le revenu (IR)', 'ImpotRevenu', true],
    ['TRIMF', 'TRIMF', true], ['Autres retenues', 'AutresRetenues', true],
  ];
  // Liste « À traiter » : sauvegarde, paramètres, congés à valider, absents du jour
  const save = saveR.ok ? saveR.v : null;
  const aTraiter = [];
  if (save && save.aFaire && can('admin')) aTraiter.push(['#FDEFD9', '#D9822B', 'db', `<b>Sauvegarde</b> : ${save.derniere ? `la dernière date de ${save.jours} jour(s)` : 'aucune sauvegarde de la base'}`, 'Sauvegarder', 'backup']);
  if (save && save.auto && save.auto.actif && save.auto.etat && !save.auto.etat.ok && can('admin')) aTraiter.push(['#FDE7E7', '#C0392B', 'db', `<b>Sauvegarde automatique en échec</b> le ${esc(fmtDate(save.auto.etat.date))}`, 'Voir', 'backup']);
  if (nonVerif) aTraiter.push(['#FDE7E7', '#C0392B', 'alert', `<b>${nonVerif} paramètre(s) légal(aux)</b> non vérifié(s) : bulletins indicatifs`, can('admin') ? 'Contrôler' : '', 'params']);
  if (attente.length) aTraiter.push(['#E3F4EC', '#087F5B', 'calendar', `<b>${attente.length} congé(s)</b> en attente de validation`, 'Traiter', 'conges']);
  if (absents.length) aTraiter.push(['#E3EEFB', '#2F6FB5', 'users', `<b>${absents.length} absent(s)</b> aujourd'hui : ${absents.slice(0, 2).map((c) => `${esc(c.Nom)} ${esc(c.Prenom)} (${esc(c.Type).toLowerCase()})`).join(', ')}${absents.length > 2 ? '…' : ''}`, 'Voir', 'conges']);
  if (per && rows.length && (can('valider') || can('paie'))) {
    const va = await api('paie:validation', per.Id).catch(() => null);
    const moiCalc = va && va.calculeePar && Number(va.calculeePar) === Number(state.user.id);
    if (va && va.obligatoire && va.statut === 'A_VALIDER' && !va.cloturee) {
      if (can('valider') && !moiCalc) aTraiter.unshift(['#FDEFD9', '#D9822B', 'check', `<b>Paie de ${esc(nomPer.toLowerCase())} à valider</b>${va.calculeeParNom ? ` (calculée par ${esc(va.calculeeParNom)})` : ''}`, 'Valider', 'paie']);
      else if (va.rejet && can('paie')) aTraiter.unshift(['#FDE7E7', '#C0392B', 'alert', `<b>Paie rejetée</b> par ${esc(va.rejet.par || '—')} : ${esc(va.rejet.motif)}`, 'Corriger', 'paie']);
    }
  }
  const ech = can('read') ? await api('emp:echeances').catch(() => []) : [];
  for (const x of ech) {
    if (x.FinEssai && String(x.FinEssai).slice(0, 10) >= today()) aTraiter.push(['#E3EEFB', '#2F6FB5', 'users', `<b>Fin d'essai</b> de ${esc(x.Nom)} ${esc(x.Prenom)} le ${fmtDate(x.FinEssai)} : confirmer ou rompre`, 'Voir', 'employes']);
    else if (x.EcheanceContrat) aTraiter.push(['#FDEFD9', '#D9822B', 'calendar', `<b>CDD</b> de ${esc(x.Nom)} ${esc(x.Prenom)} à échéance le ${fmtDate(x.EcheanceContrat)} : renouveler ou préparer la sortie`, 'Voir', 'employes']);
  }
  const heure = now.getHours();
  const prenom = String(state.user.nom || '').trim().split(/\s+/)[0] || '';
  const dateCourte = new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(now);
  const derniere = save && save.derniere && save.derniere.date ? new Date(save.derniere.date) : null;
  const derniereTxt = derniere && !Number.isNaN(derniere.getTime())
    ? `${derniere.toLocaleDateString('fr-FR')} à ${derniere.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}` : null;

  $('#page').innerHTML = `<div class="acc">
    <div class="acc-head"><div class="acc-title">${icon('chart', 24)}<h1>Tableau de bord</h1></div><span class="sp"></span>
      <span class="acc-chip" title="${esc(dateLongue)}${entreprise ? ' · ' + esc(entreprise) : ''}">${icon('calendar', 15)} ${esc(dateCourte)}</span>
      ${can('admin') ? `<button class="acc-btn" data-backup>${icon('db', 15)} Sauvegarder</button>` : ''}
      ${can('write') ? `<button class="acc-btn p" data-q="emp-new">${icon('plus', 15)} Nouvel employé</button>` : ''}</div>
    <div class="acc-kpis">
      ${pastille('#E3F4EC', '#087F5B', 'users', 'Effectif actif', fmt(emps.length), '', `${cadres} cadre(s) · ${emps.length - cadres} non-cadre(s)`)}
      ${pastille('#FDEFD9', '#D9822B', 'wallet', 'Masse salariale brute', fcfa('Brut'), 'FCFA', rows.length ? `Paie de ${esc(nomPer.toLowerCase())}` : 'Paie non calculée')}
      ${pastille('#E3EEFB', '#2F6FB5', 'file', 'Net à payer', fcfa('Net'), 'FCFA', rows.length ? `${rows.length} bulletin(s)` : 'Paie non calculée')}
      ${pastille('#F1E6F8', '#8A3FB5', 'chart', 'Coût employeur', fcfa('CoutEmployeur'), 'FCFA', rows.length ? `Charges patronales : ${fmt(sum('TotalCotisPatronales'))}` : 'Paie non calculée')}
    </div>
    <section class="acc-hero"><div class="txt">
      <h2>${heure < 18 ? 'Bonjour' : 'Bonsoir'}${prenom ? ', ' + esc(prenom) : ''} !</h2>
      <p>Bienvenue dans votre espace de gestion de la paie.</p><div class="bar"></div>
      <div class="per"><div><div class="acc-pt">Paie de <b>${esc(nomPer.toLowerCase())}</b> ${perStatut} · ${perTexte}</div>
        <div class="acc-steps">${etapes.map(([t, ok], i) => `<span class="${ok ? 'ok' : ''}">${ok ? '✓' : i + 1} ${t}</span>`).join('<i></i>')}</div></div>
        <button class="acc-btn p" data-go="paie">${esc(perAction)}</button></div>
    </div>${ACCUEIL_ILLUSTRATION}</section>
    <div class="acc-grid">
      <section class="acc-card"><h3>Synthèse de la paie — ${esc(nomPer.toLowerCase())}<a href="#" data-go="paie">Journal de paie →</a></h3>
        ${rows.length ? `<table><tbody>
          ${synth.map(([l, k, moins]) => `<tr><td>${l}</td><td class="n">${moins ? '− ' : ''}${fmt(sum(k))}</td></tr>`).join('')}
          <tr class="t"><td>Net à payer</td><td class="n">${fmt(sum('Net'))}</td></tr>
          <tr><td>Charges patronales</td><td class="n">${fmt(sum('TotalCotisPatronales'))}</td></tr>
          <tr class="t"><td>Coût total employeur</td><td class="n">${fmt(sum('CoutEmployeur'))}</td></tr>
        </tbody></table><p class="acc-note">Montants en FCFA · ${rows.length} bulletin(s)</p>`
          : `<p class="acc-empty">${jr.ok ? `Aucun bulletin pour ${esc(nomPer.toLowerCase())}.` : 'Impossible de charger la paie.'}</p>`}</section>
      <section class="acc-card"><h3>À traiter <span class="acc-cnt">${aTraiter.length}</span></h3>
        ${aTraiter.length ? `<div class="acc-list">${aTraiter.map(([bg, fg, ic, txt, lien, cible]) => `<div class="acc-item"><span class="dot" style="background:${bg};color:${fg}">${icon(ic, 15)}</span><span>${txt}</span>${lien ? (cible === 'backup' ? `<a href="#" data-backup>${lien}</a>` : `<a href="#" data-go="${cible}">${lien}</a>`) : ''}</div>`).join('')}</div>`
          : '<p class="acc-empty">Rien à traiter pour le moment.</p>'}</section>
    </div>
    <div class="acc-foot"><span class="i">i</span>${derniereTxt ? `Dernière sauvegarde : ${esc(derniereTxt)}` : (can('admin') ? 'Aucune sauvegarde enregistrée' : esc(entreprise || ''))}<em>PaieGestion, la paie en toute sérénité.</em></div>
  </div>`;

  document.querySelectorAll('#page [data-go]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); if (a.dataset.go === 'paie') { state.annee = refA; state.mois = refM; } go(a.dataset.go); }; });
  const q = { 'emp-new': () => { go('employes'); guard(openEmploye)(null); } };
  document.querySelectorAll('#page [data-backup]').forEach((x) => { x.onclick = (ev) => { ev.preventDefault(); state.paramTab = 'backup'; go('params'); }; });
  document.querySelectorAll('#page [data-q]').forEach((x) => { x.onclick = () => q[x.dataset.q](); });
}

/** Illustration de la page d'accueil (dessin vectoriel : immeuble de bureaux, arbres, bulletin de paie). */
const ACCUEIL_ILLUSTRATION = (() => {
  const g = [];
  for (let r = 0; r < 6; r += 1) for (let c = 0; c < 4; c += 1) g.push(`<rect x="${445 + c * 38}" y="${138 + r * 40}" width="26" height="26" rx="2" fill="#B9DDCD"/>`);
  for (let r = 0; r < 9; r += 1) g.push(`<line x1="590" x2="730" y1="${70 + (r + 1) * 33}" y2="${70 + (r + 1) * 33}" stroke="#E9F6F0" stroke-width="2.5"/>`);
  for (let c = 0; c < 3; c += 1) g.push(`<line x1="${625 + c * 35}" x2="${625 + c * 35}" y1="70" y2="400" stroke="#E9F6F0" stroke-width="2.5"/>`);
  for (let r = 0; r < 8; r += 1) g.push(`<rect x="748" y="${82 + r * 38}" width="44" height="24" rx="2" fill="#9ACDB8"/>`);
  const arbres = [[470, 330, 60], [520, 345, 48], [835, 330, 62], [880, 350, 50], [700, 365, 40]].map(([x, y, r]) => `<g><rect x="${x - 4}" y="${y}" width="8" height="${420 - y}" fill="#6B4E2E"/><circle cx="${x}" cy="${y - r * 0.4}" r="${r}" fill="#2E8B57"/><circle cx="${x - r * 0.45}" cy="${y - r * 0.1}" r="${r * 0.7}" fill="#3DA56A"/><circle cx="${x + r * 0.4}" cy="${y - r * 0.65}" r="${r * 0.6}" fill="#5CBF7E"/></g>`).join('');
  const lignes = [110, 95, 120, 85, 100].map((w, i) => `<rect x="18" y="${72 + i * 24}" width="${w}" height="8" rx="4" fill="#E1EAE6"/><rect x="160" y="${72 + i * 24}" width="32" height="8" rx="4" fill="#C9D8D2"/>`).join('');
  return `<svg class="art" viewBox="0 0 900 400" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
    <defs><linearGradient id="acc-sky" x1="0" x2="1"><stop offset="0" stop-color="#fff"/><stop offset=".35" stop-color="#E9F5F0"/><stop offset="1" stop-color="#CFEADF"/></linearGradient>
      <linearGradient id="acc-glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5FB89A"/><stop offset="1" stop-color="#0B6B4D"/></linearGradient>
      <linearGradient id="acc-fade" x1="0" x2="1"><stop offset="0" stop-color="#fff"/><stop offset=".28" stop-color="#fff" stop-opacity="0"/></linearGradient>
      <filter id="acc-sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#0B3D2C" flood-opacity=".18"/></filter></defs>
    <rect width="900" height="400" fill="url(#acc-sky)"/><circle cx="760" cy="80" r="46" fill="#F7D774" opacity=".55"/>
    <rect x="430" y="120" width="170" height="280" fill="#DDEFE7"/>
    <rect x="560" y="40" width="250" height="360" fill="#F6FBF9"/><rect x="560" y="40" width="250" height="14" fill="#E3F0EA"/>
    <rect x="590" y="70" width="140" height="330" fill="url(#acc-glass)"/>${g.join('')}${arbres}
    <g filter="url(#acc-sh)" transform="translate(300 92) rotate(-6)"><rect width="210" height="250" rx="14" fill="#fff"/>
      <rect x="18" y="20" width="90" height="12" rx="6" fill="#087F5B"/><rect x="18" y="40" width="130" height="8" rx="4" fill="#C9D8D2"/>${lignes}
      <rect x="18" y="200" width="174" height="32" rx="8" fill="#E6F4EE"/><rect x="30" y="212" width="60" height="8" rx="4" fill="#087F5B"/><rect x="132" y="210" width="48" height="12" rx="6" fill="#07543F"/></g>
    <g filter="url(#acc-sh)" transform="translate(470 262)"><circle r="30" fill="#F2C46D"/><circle r="22" fill="#F7D774"/><circle r="10" fill="none" stroke="#C9952B" stroke-width="3"/></g>
    <rect width="900" height="400" fill="url(#acc-fade)"/></svg>`;
})();

// ───────────── Employés ─────────────
async function pageEmployes() {
  const rows = await api('emp:list');
  $('#page').innerHTML = `<div class="bar"><h2>Employés <span class="muted">(${rows.length})</span></h2>
    <input id="q" type="search" placeholder="Rechercher un nom, un matricule…"><span class="sp"></span>
    <button id="netbrut">Du net au brut</button>${can('write') ? '<button id="imp">Importer</button><button class="p" id="add">+ Nouvel employé</button>' : ''}</div>
    <div class="tw"><table><thead><tr><th>Matricule</th><th>Nom</th><th>Prénom</th><th>Poste</th><th>Catégorie</th><th>Statut</th><th class="n">Parts</th><th>Embauche</th><th class="n">Salaire de base</th>${can('paie') ? '<th></th>' : ''}</tr></thead><tbody id="tb"></tbody></table></div>`;
  const draw = () => {
    const q = $('#q').value.toLowerCase();
    const list = rows.filter((r) => `${r.Matricule} ${r.Nom} ${r.Prenom} ${r.Poste || ''}`.toLowerCase().includes(q));
    $('#tb').innerHTML = list.map((r) => `<tr class="click" data-id="${r.Id}"><td>${esc(r.Matricule)}</td><td><b>${esc(r.Nom)}</b></td><td>${esc(r.Prenom)}</td>
      <td>${esc(r.Poste || '')}</td><td>${esc(r.Categorie || '')}${r.Echelon ? ' / ' + esc(r.Echelon) : ''}</td><td>${r.EstCadre ? 'Cadre' : 'Non-cadre'}</td><td class="n">${esc(String(r.NombreParts).replace('.', ','))}</td>
      <td>${fmtDate(r.DateEmbauche)}</td><td class="n">${fmt(r.SalaireBase)}</td>${can('paie') ? `<td class="n acts"><button class="s" data-emod="${r.Id}">Modifier</button><button class="s" data-eay="${r.Id}">Ayants droit…</button><button class="s" data-edep="${r.Id}">Départ / solde de tout compte…</button></td>` : ''}</tr>`).join('') || '<tr><td colspan="10" class="empty">Aucun employé. Cliquez sur « Nouvel employé » pour commencer.</td></tr>';
    document.querySelectorAll('#tb tr[data-id]').forEach((tr) => { tr.onclick = () => guard(openEmploye)(Number(tr.dataset.id)); });
    document.querySelectorAll('#tb [data-emod]').forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); guard(openEmploye)(Number(b.dataset.emod)); }; });
    document.querySelectorAll('#tb [data-edep]').forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); guard(openDepart)(rows.find((x) => Number(x.Id) === Number(b.dataset.edep))); }; });
    document.querySelectorAll('#tb [data-eay]').forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); guard(openAyantsDroit)(rows.find((x) => Number(x.Id) === Number(b.dataset.eay))); }; });
    regrouperActions('#tb td.acts');
  };
  $('#q').oninput = draw; draw();
  if ($('#add')) $('#add').onclick = () => guard(openEmploye)(null);
  if ($('#imp')) $('#imp').onclick = () => openImport('employes', pageEmployes);
  $('#netbrut').onclick = openNetBrut;
}

async function openEmploye(id) {
  const [rubs, emp, cats] = await Promise.all([api('rub:list'), id ? api('emp:get', id) : null, api('cat:list')]);
  const e = emp || { Matricule: '', Nom: '', Prenom: '', Sexe: '', SituationFamiliale: 'C', NombreEnfants: 0, NombreParts: 1, EstCadre: false, ModePaiement: 'VIREMENT', TypeContrat: 'CDI', SalaireBase: '', DateEmbauche: today(), primes: [] };
  const ro = !can('write');
  // Prime d'ancienneté calculée par la convention : pas de saisie, un aperçu du calcul à la place
  const pa = e.primeAnciennete || null;
  const ancAuto = !!pa || (!rubs.some((r) => r.Code === 'PRIME_ANC') && !(e.primes || []).some((p) => p.Code === 'PRIME_ANC'));
  const blocAnc = !ancAuto ? '' : `<div class="banner" style="background:#DDF5EA;color:#07543F;margin:0 0 8px">
    <b>Prime d'ancienneté : calculée automatiquement</b>${pa ? ` (${esc(pa.convention)})` : ''}, aucun montant à saisir.<br>
    ${!pa ? "Elle sera calculée à chaque paie selon la catégorie du contrat et la date d'ancienneté (ou d'embauche)."
      : pa.taux <= 0 ? `${pa.annees} an(s) d'ancienneté au ${fmtDate(today())} : pas encore de prime (elle commence après 2 ans).`
      : !(pa.base > 0) && !pa.baseSalaire ? `<span style="color:#9A3412">${pa.annees} ans d'ancienneté (${String(pa.taux).replace('.', ',')} %), mais ${pa.categorie ? `la catégorie « ${esc(pa.categorie)} » n'est pas dans la grille` : "aucune catégorie n'est indiquée"} : la prime ne sera pas calculée. Choisissez une catégorie de la grille ci-dessus.</span>`
      : `${pa.annees} ans d'ancienneté au ${fmtDate(today())} → ${String(pa.taux).replace('.', ',')} % × ${fmt(pa.base)} (${pa.baseSalaire ? 'salaire de base' : `salaire de la grille, catégorie ${esc(pa.categorie)}`}) = <b>${fmt(pa.montant)} FCFA par mois</b>.`}
  </div>`;
  let primes = (e.primes || []).map((p) => ({
    Id: p.Id || null, RubriqueId: p.RubriqueId, Code: p.Code || '', Libelle: p.Libelle, Type: p.Type || 'GAIN', ModeCalcul: p.ModeCalcul || 'FIXE',
    Montant: p.Montant != null ? Number(p.Montant) : null, Taux: p.Taux != null ? Number(p.Taux) : null,
    DateDebut: p.DateDebut || e.DateEmbauche || today(), DateFin: p.DateFin || '',
  }));
  const body = `<form id="ef"><fieldset ${ro ? 'disabled' : ''}>
    <div class="grid">
      ${inp('Matricule *', 'Matricule', e.Matricule, 'text', 'required maxlength="20"')}
      ${inp('Nom *', 'Nom', e.Nom, 'text', 'required')}${inp('Prénom *', 'Prenom', e.Prenom, 'text', 'required')}
      ${sel('Sexe', 'Sexe', [['', '—'], ['M', 'Masculin'], ['F', 'Féminin']], e.Sexe || '')}
      ${inp('Date de naissance', 'DateNaissance', e.DateNaissance || '', 'date')}${inp('Nationalité', 'Nationalite', e.Nationalite == null ? 'Sénégalaise' : e.Nationalite, 'text', 'maxlength="50" list="dl_nat"')}
      <datalist id="dl_nat"><option value="Sénégalaise"><option value="Malienne"><option value="Guinéenne"><option value="Gambienne"><option value="Mauritanienne"><option value="Ivoirienne"><option value="Française"></datalist>
      ${sel("Type de pièce d'identité", 'TypePiece', [['', '—'], ["CARTE NATIONALE D'IDENTITE", "Carte nationale d'identité"], ['PASSEPORT', 'Passeport'], ['CARTE CONSULAIRE', 'Carte consulaire'], ['CARTE DE SEJOUR', 'Carte de séjour'], ['AUTRE', 'Autre']], e.TypePiece || (id ? '' : "CARTE NATIONALE D'IDENTITE"))}
      ${inp('N° de la pièce', 'NumeroCNI', e.NumeroCNI || '', 'text', 'maxlength="30"')}
      ${inp('Téléphone', 'Telephone', e.Telephone || '')}${inp('Adresse', 'Adresse', e.Adresse || '', 'text', '', 'span2')}
      ${sel('Situation familiale', 'SituationFamiliale', [['C', 'Célibataire'], ['M', 'Marié(e)'], ['D', 'Divorcé(e)'], ['V', 'Veuf/Veuve']], e.SituationFamiliale)}
      ${inp("Nombre d'enfants", 'NombreEnfants', e.NombreEnfants, 'number', 'min="0" max="20"')}
      ${inp("Nombre d'épouses (état 1024)", 'NombreEpouses', e.NombreEpouses == null ? '' : e.NombreEpouses, 'number', 'min="0" max="4"')}
      ${inp('Nombre de parts (IR) — calculé, modifiable', 'NombreParts', e.NombreParts, 'number', 'min="1" max="5" step="0.5"')}
      ${chk('Conjoint(e) qui travaille', 'ConjointTravaille', e.ConjointTravaille)}
      ${chk('Cadre (IPRES complémentaire)', 'EstCadre', e.EstCadre)}${inp('N° IPRES', 'NumeroIPRES', e.NumeroIPRES || '')}${inp('N° CSS', 'NumeroCSS', e.NumeroCSS || '')}
      ${inp('Service / Département', 'Departement', e.Departement || '')}${inp('Poste', 'Poste', e.Poste || '')}
      ${inp("Date d'embauche *", 'DateEmbauche', e.DateEmbauche || '', 'date', 'required')}
      ${inp("Date d'ancienneté (si reprise d'une ancienneté antérieure)", 'DateAnciennete', e.DateAnciennete || '', 'date')}
      ${inp('Date de sortie', 'DateSortie', e.DateSortie || '', 'date')}
      ${sel('Catégorie professionnelle', 'Categorie', [['', '—']].concat(cats.categories.filter((c) => c.Actif || c.Code === e.Categorie).map((c) => [c.Code, `${c.Code} — ${c.Libelle}`])), e.Categorie || '')}
      ${sel('Classe professionnelle', 'Echelon', [['', '—']].concat(cats.classes.filter((c) => c.Actif || c.Code === e.Echelon).map((c) => [c.Code, `${c.Code} — ${c.Libelle}`])), e.Echelon || '')}
      ${sel('Type de contrat', 'TypeContrat', [['CDI', 'CDI'], ['CDD', 'CDD'], ['STAGE', 'Stage'], ['JOURNALIER', 'Journalier'], ['CONSULTANT', 'Consultant']], e.TypeContrat)}
      ${inp('Terme du CDD (échéance)', 'EcheanceContrat', e.EcheanceContrat ? String(e.EcheanceContrat).slice(0, 10) : '', 'date')}
      ${inp("Fin de la période d'essai", 'FinEssai', e.FinEssai ? String(e.FinEssai).slice(0, 10) : '', 'date')}
      ${inp('Salaire de base (FCFA) *', 'SalaireBase', e.SalaireBase, 'number', 'required min="1" step="1"')}
      ${sel('Mode de paiement', 'ModePaiement', [['VIREMENT', 'Virement'], ['ESPECES', 'Espèces'], ['CHEQUE', 'Chèque'], ['MOBILE', 'Mobile money']], e.ModePaiement)}
      ${inp('Banque', 'Banque', e.Banque || '')}${inp('N° de compte', 'NumeroCompte', e.NumeroCompte || '')}
    </div>
    ${id ? `<div id="avenant" class="avenant" hidden>
      <b>Le contrat change (type, salaire, catégorie ou classe).</b> Ce changement est :
      <label class="radio"><input type="radio" name="ChgType" value="avenant" checked> un <b>avenant</b> : nouveau contrat à partir d'une date, l'ancien salaire reste dans l'historique</label>
      <div class="grid two" id="av_champs">${inp("Date d'effet *", 'DateEffet', `${new Date().toISOString().slice(0, 7)}-01`, 'date')}${inp('Motif (augmentation, promotion, passage en CDI…)', 'MotifAvenant', '', 'text', 'maxlength="200"')}</div>
      <label class="radio"><input type="radio" name="ChgType" value="correction"> la <b>correction</b> d'une erreur de saisie : le contrat en cours est modifié sur place</label>
    </div>` : ''}
    ${id && e.contrats && e.contrats.length ? `<h4>Historique du contrat</h4>
      <table class="mini"><thead><tr><th>Période</th><th>Contrat</th><th class="n">Salaire de base</th><th>Catégorie / classe</th><th>Motif</th></tr></thead><tbody>
      ${e.contrats.map((c) => `<tr><td>${fmtDate(c.DateDebut)} → ${c.DateFin ? fmtDate(c.DateFin) : (String(c.DateDebut).slice(0, 10) > today() ? '<span class="badge warn">à venir</span>' : 'en cours')}</td><td>${esc(c.TypeContrat)}</td><td class="n">${fmt(c.SalaireBase)}</td><td>${esc(c.Categorie || '—')}${c.Echelon ? ' / ' + esc(c.Echelon) : ''}</td><td class="muted">${esc(c.Motif || '')}${c.SaisiPar ? ` · ${esc(c.SaisiPar)}` : ''}</td></tr>`).join('')}
      </tbody></table>${e.contrats.length > 1 ? '<p style="margin:6px 0 0"><button type="button" class="s" id="rappel">Calculer le rappel de salaire du dernier avenant</button></p>' : ''}` : ''}
    <h4>Rubriques affectées (catalogue)</h4>
    <p class="muted" style="margin:0 0 8px;font-size:12px">Sélectionnez les rubriques du catalogue actives pour cet employé. L'historique et la gestion complète se trouvent dans « Rubriques de paie » (les prêts échelonnés s'y saisissent : montant + durée).</p>
    ${blocAnc}<div id="primes"></div>
    ${ro ? '' : `<div class="inline" style="margin-top:8px">
      ${sel('Rubrique du catalogue', 'pr_rub', rubs.filter((r) => !r.Echelonne).map((r) => [r.Id, `${r.Libelle} (${r.ModeCalcul === 'POURCENTAGE' ? '% base' : r.Type === 'RETENUE' ? 'retenue' : 'fixe'})`]), '')}
      ${inp('Montant (FCFA)', 'pr_mt', '', 'number', 'min="0.01" step="any"')}
      ${inp('Début', 'pr_deb', e.DateEmbauche || today(), 'date')}
      ${inp('Fin (facultatif)', 'pr_fin', '', 'date')}
      <button type="button" id="pr_add">Ajouter</button></div>`}
  </fieldset></form>`;

  const drawPrimes = (root) => {
    $('#primes', root).innerHTML = primes.length
      ? `<table class="mini"><thead><tr><th>Rubrique</th><th class="n">Valeur</th><th>Période</th><th></th></tr></thead><tbody>${primes.map((p, i) => `<tr>
          <td>${esc(p.Libelle)} ${p.Type === 'RETENUE' ? '<span class="badge warn">Retenue</span>' : ''}${ancAuto && p.Code === 'PRIME_ANC' ? ' <span class="badge warn">Ignorée : calcul automatique, à retirer</span>' : ''}</td>
          <td class="n">${p.ModeCalcul === 'POURCENTAGE' ? esc(String(p.Taux).replace('.', ',')) + ' %' : fmt(p.Montant) + ' FCFA'}</td>
          <td class="muted">${fmtDate(p.DateDebut)}${p.DateFin ? ' → ' + fmtDate(p.DateFin) : ' → en cours'}</td>
          <td class="n">${ro ? '' : `<button type="button" class="s d" data-rm="${i}">Retirer</button>`}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted" style="margin:0">Aucune rubrique affectée.</p>';
    root.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { primes.splice(Number(b.dataset.rm), 1); drawPrimes(root); }; });
  };
  const buttons = [cancelBtn];
  if (id && !ro) buttons.unshift({ label: "Désactiver l'employé", cls: 'd', onClick: async () => {
    if (!(await confirmBox(`Désactiver ${e.Nom} ${e.Prenom} ? Il n'apparaîtra plus dans les prochains calculs de paie.`, 'Désactiver', 'd'))) return false;
    await api('emp:deactivate', id); toast('Employé désactivé.'); pageEmployes(); return true;
  } });
  if (!ro) buttons.push({ label: 'Enregistrer', cls: 'p', onClick: async () => {
    const form = $('#ef');
    if (!form.reportValidity()) return false;
    const d = formData(form);
    d.Id = id; d.primes = primes;
    const av = $('#avenant');
    if (av && av.hidden) { delete d.DateEffet; delete d.MotifAvenant; } else if (av) d.Correction = d.ChgType === 'correction';
    const r = await api('emp:save', d); toast('Employé enregistré.'); if (r && r.avertissement) toast(r.avertissement, 'warn');
    pageEmployes();
    if (r && r.avenant && r.avenant.retroactif && can('paie')) {
      setTimeout(guard(async () => {
        if (await confirmBox(`L'avenant prend effet le ${fmtDate(r.avenant.effet)} : des mois déjà clôturés ont été payés avec l'ancien salaire. Calculer le rappel de salaire ?`, 'Calculer le rappel')) await openRappel(id);
      }), 50);
    }
    return true;
  } });
  openModal({ title: id ? `${e.Nom} ${e.Prenom}` : 'Nouvel employé', body, wide: true, buttons, onOpen: (root) => {
    drawPrimes(root);
    const form = $('#ef', root);
    const recalcParts = guard(async () => {
      const d = formData(form);
      form.NombreParts.value = await api('emp:parts', { situation: d.SituationFamiliale, enfants: Number(d.NombreEnfants), conjointTravaille: d.ConjointTravaille });
    });
    ['SituationFamiliale', 'NombreEnfants', 'ConjointTravaille'].forEach((n) => form[n].addEventListener('change', recalcParts));
    // Changement de contrat : demander s'il s'agit d'un avenant (avec date d'effet) ou d'une correction
    const av = $('#avenant', root);
    if (av) {
      const initial = { SalaireBase: Number(e.SalaireBase), TypeContrat: e.TypeContrat, Categorie: e.Categorie || '', Echelon: e.Echelon || '' };
      const sync = () => {
        const chg = Number(form.SalaireBase.value) !== initial.SalaireBase || form.TypeContrat.value !== initial.TypeContrat
          || form.Categorie.value !== initial.Categorie || form.Echelon.value !== initial.Echelon;
        av.hidden = !chg;
        const corr = form.querySelector('input[name=ChgType]:checked').value === 'correction';
        $('#av_champs', root).style.display = corr ? 'none' : '';
        form.DateEffet.required = chg && !corr;
      };
      ['SalaireBase', 'TypeContrat', 'Categorie', 'Echelon'].forEach((n) => { form[n].addEventListener('input', sync); form[n].addEventListener('change', sync); });
      form.querySelectorAll('input[name=ChgType]').forEach((x) => x.addEventListener('change', sync));
    }
    if ($('#rappel', root)) $('#rappel', root).onclick = guard(() => openRappel(id));
    const rubSel = $('[name=pr_rub]', root);
    const mtLbl = $('[name=pr_mt]', root) && $('[name=pr_mt]', root).previousElementSibling;
    const syncRubLabel = () => {
      if (!rubSel || !mtLbl) return;
      const r = rubs.find((x) => String(x.Id) === rubSel.value);
      mtLbl.textContent = r && r.ModeCalcul === 'POURCENTAGE' ? 'Taux (% du salaire de base)' : 'Montant (FCFA)';
      const mt = $('[name=pr_mt]', root);
      if (mt && r && r.ModeCalcul === 'POURCENTAGE' && Number(r.TauxDefaut) > 0) mt.value = Number(r.TauxDefaut);   // taux de la rubrique, modifiable
    };
    if (rubSel) { rubSel.addEventListener('change', syncRubLabel); syncRubLabel(); }
    if ($('#pr_add', root)) $('#pr_add', root).onclick = () => {
      const rid = Number($('[name=pr_rub]', root).value); const val = Number($('[name=pr_mt]', root).value);
      const deb = $('[name=pr_deb]', root).value || form.DateEmbauche.value || today();
      const fin = $('[name=pr_fin]', root).value || '';
      const r = rubs.find((x) => x.Id === rid);
      if (!r || !(val > 0)) return toast('Choisissez une rubrique et une valeur positive.', 'warn');
      if (r.ModeCalcul === 'POURCENTAGE' && val > 100) return toast('Le taux doit être compris entre 0 et 100 %.', 'warn');
      if (fin && fin < deb) return toast('La date de fin doit être postérieure ou égale au début.', 'warn');
      primes = primes.filter((p) => p.RubriqueId !== rid).concat([{
        Id: null, RubriqueId: rid, Libelle: r.Libelle, Type: r.Type, ModeCalcul: r.ModeCalcul,
        Montant: r.ModeCalcul === 'POURCENTAGE' ? null : val, Taux: r.ModeCalcul === 'POURCENTAGE' ? val : null,
        DateDebut: deb, DateFin: fin,
      }]);
      $('[name=pr_mt]', root).value = ''; $('[name=pr_fin]', root).value = ''; drawPrimes(root);
    };
  } });
}

// ───────────── Nouveautés ─────────────
const NOUVEAUTES = [
  ['1.8.0', 'Décembre 2026', [
    "Comptabilité : écritures regroupées par compte (débit et crédit compensés), pour le mois ou en cumul depuis janvier ; l'export CSV suit le choix.",
    "Déclarations > État 1024 au format DGID : effectifs et salaires par nationalité, versements mensuels (dates et quittances saisies, ajustement), une ligne par salarié.",
    "Fiche employé : nationalité, type de pièce d'identité, nombre d'épouses.",
    "Rubriques en pourcentage : taux défini sur la rubrique, proposé à chaque affectation.",
    "Connexion par mot de passe seul (double authentification retirée) ; menu avec des titres de groupe plus visibles.",
  ]],
  ['1.7.0', 'Décembre 2026', [
    "Mode réseau HTTPS : « node server.js --reseau » sert PaieGestion à plusieurs postes, chacun avec sa session (certificat de l'organisation ou auto-signé).",
    "Rapports > « Comparaison M-1 » : agents dont le net varie (5 % par défaut), nouveaux, sans bulletin, rubriques qui changent ; rappel avant la clôture.",
    "Rapports > « Par rubrique » : totaux des gains, retenues et parts patronales par rubrique, avec le compte comptable.",
    "Bulletin : cumuls de l'année (brut, imposable, cotisations, IR, TRIMF, net), reprise des cumuls comprise.",
    "Prêts : échéancier (retenues passées et à venir, reste dû), remboursement anticipé (durée raccourcie ou mensualité réduite), solde du prêt ; un mois sans retenue est rattrapé.",
  ]],
  ['1.6.0', 'Décembre 2026', [
    "Paie mensuelle > « Exclus du mois… » (ou « Exclure » sur la ligne d'un agent) : un employé exclu ne perçoit pas de salaire ce mois-là, aucun bulletin n'est calculé ; motif obligatoire, réintégration possible.",
    "Import du tableau des montants : plus d'erreur « affectation active existe déjà » ; chaque changement enregistré d'un seul tenant.",
  ]],
  ['1.5.0', 'Décembre 2026', [
    "Rubriques de paie > « Montants par agent » : tableau agents × rubriques, modifiable directement (case vidée = rubrique retirée), avec date d'effet ; les mois antérieurs gardent les anciens montants.",
    "« Exporter vers Excel » : le tableau pré-rempli avec les montants actuels ; modifiez-le dans Excel puis « Importer » : seuls les montants qui changent sont appliqués.",
    "Mode navigateur : plus d'arrêt du serveur quand la fenêtre est en arrière-plan (« Failed to fetch »).",
  ]],
  ['1.4.0', 'Décembre 2026', [
    "Import des rubriques affectées sur une période, pour plusieurs agents (Rubriques de paie > Affectations > Importer) : montant mensuel, taux ou prêt, date de début et de fin.",
    "Maquettes d'import (employés, variables du mois, rubriques affectées) : bouton « Télécharger la maquette » et liste des colonnes dans chaque fenêtre d'import.",
    "Import des employés : colonne « Date d'ancienneté ». Variables du mois : colonne « Période (MM/AAAA) » facultative, contrôlée.",
  ]],
  ['1.3.0', 'Décembre 2026', [
    "13ème mois (Paramètres > 13ème mois) : versé avec la paie du mois choisi (décembre par défaut), ajouté au brut imposable et aux cotisations.",
    "Montant : somme des rubriques cochées affectées à l'agent (salaire de base, prime d'ancienneté, indemnités…) ou forfait identique pour tous ; option au prorata de présence dans l'année.",
    "Forfait individuel : affecter la rubrique « 13ème mois » à l'agent ; elle n'est jamais payée hors du mois de versement.",
  ]],
  ['1.2.1', 'Décembre 2026', [
    "Prime d'ancienneté : base de calcul choisie une fois pour toutes les périodes (salaire de base de l'employé ou salaire de la grille). Réglée sur le salaire de base pour la convention SFD.",
    "Paie : « Calculer pour… » et « Recalculer » sur chaque ligne, pour ne recalculer que les employés choisis.",
    "Convention : date d'effet préremplie au début de la période ouverte ; suppression d'une grille ou d'une version de règle saisie par erreur.",
  ]],
  ['1.2.0', 'Décembre 2026', [
    "Conventions collectives : choix de la convention du secteur d'activité (Paramètres > Convention collective). Livrées : CCNI 2019 et convention des Systèmes Financiers Décentralisés (microfinance).",
    "Grille des salaires par catégorie, datée : la grille SFD 2010 et le barème de janvier 2020 sont chargés ; une nouvelle grille s'ajoute sans modifier les mois passés.",
    "Prime d'ancienneté calculée automatiquement sur chaque bulletin : salaire de la grille de la catégorie × taux de la convention (SFD depuis 2023 : 2 % à 2 ans, 7 % à 7 ans, 13 % à 10 ans, 24 % à 15 ans…).",
    "Fiche employé : date d'ancienneté, pour reprendre une ancienneté acquise avant l'embauche.",
    "Règles de la convention (congés, licenciement, retraite, préavis, décès) enregistrées et datées, à faire vérifier ; elles serviront au prochain lot (allocation de congé, solde de tout compte).",
    'Diagnostic : convention choisie, employés sans catégorie de la grille, prime saisie à la main alors que le calcul est automatique.',
  ]],
  ['1.1.0', 'Décembre 2026', [
    'Historique des contrats : un changement de salaire, de type de contrat, de catégorie ou de classe devient un avenant daté ; chaque mois est payé avec le contrat alors en vigueur.',
    'Rappel de salaire : après une augmentation rétroactive, calcul mois par mois et ajout aux variables du mois.',
    'Heures supplémentaires saisies en heures (rubriques +15 %, +40 %, +60 %, +100 %), valorisées au taux horaire du contrat.',
    'Acomptes : saisie en cours de mois, reçu à faire signer, retenue automatique sur le bulletin.',
    'Calcul du brut à partir du net (page Employés).',
    'Import Excel ou CSV des employés et des variables du mois, avec contrôle ligne par ligne avant enregistrement.',
  ]],
  ['1.0.0', 'Décembre 2026', [
    'Tableau de bord, menu par sections, couleurs d\u2019ImmoGestion.',
    'Bulletins figés à la clôture, sauvegarde de la base, journal d\u2019audit, diagnostic, sécurité des connexions.',
  ]],
];
function openNouveautes() {
  openModal({ title: 'Nouveautés de PaieGestion', body: NOUVEAUTES.map(([v, d, l]) => `<h4 style="margin:0 0 6px">Version ${v} <span class="muted" style="font-weight:400">· ${d}</span></h4><ul class="plain" style="margin-bottom:14px">${l.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`).join(''), buttons: [cancelBtn] });
}

// ───────────── Rappel de salaire ─────────────
async function openRappel(employeId) {
  const r = await api('contrat:rappel', employeId);
  if (!r.contrat) return toast(r.motif, 'warn');
  const nomPer = (p) => `${MOIS[p.Mois - 1]} ${p.Annee}`;
  const peut = can('paie') && r.periode && r.total > 0 && !r.deja;
  openModal({ title: 'Rappel de salaire', wide: true, body: `
    <p style="margin-top:0">Avenant du <b>${fmtDate(r.contrat.effet)}</b> : salaire de base de <b>${fmt(r.contrat.ancien)}</b> à <b>${fmt(r.contrat.nouveau)} FCFA</b>.
    Pour chaque mois déjà clôturé payé avec l'ancien salaire, le rappel = salaire de base payé ce mois-là (absences et jours travaillés compris) × (nouveau ÷ ancien − 1).</p>
    ${r.lignes.length ? `<table class="mini"><thead><tr><th>Mois</th><th class="n">Salaire payé</th><th class="n">Base payée</th><th class="n">Rappel</th></tr></thead><tbody>
      ${r.lignes.map((l) => `<tr><td>${nomPer(l)}</td><td class="n">${fmt(l.ancien)}</td><td class="n">${fmt(l.basePayee)}</td><td class="n">${fmt(l.rappel)}</td></tr>`).join('')}
      <tr class="tot"><td colspan="3">Total du rappel</td><td class="n">${fmt(r.total)} FCFA</td></tr></tbody></table>` : '<p class="muted">Aucun mois clôturé n\u2019a été payé avec l\u2019ancien salaire : pas de rappel.</p>'}
    <p class="muted">Le rappel est versé et imposé avec la paie du mois en cours${r.periode ? ` (${nomPer(r.periode)})` : ''}. Les primes calculées en % du salaire de base ne sont pas reprises : ajoutez leur écart en variable si besoin.</p>
    ${r.deja ? '<div class="banner">Un rappel de salaire figure déjà dans les variables du mois pour cet employé.</div>' : ''}
    ${!r.periode && r.total > 0 ? '<div class="banner">Ouvrez la période de paie du mois pour pouvoir verser ce rappel.</div>' : ''}`,
  buttons: [cancelBtn].concat(peut ? [{ label: `Ajouter à la paie de ${nomPer(r.periode)}`, cls: 'p', onClick: async () => {
    const x = await api('contrat:rappelAppliquer', employeId);
    toast(`Rappel de ${fmt(x.total)} FCFA ajouté aux variables de ${nomPer(x.periode)} : relancez « Calculer la paie ».`); return true;
  } }] : []) });
}

// ───────────── Acomptes ─────────────
const MODE_PAIE = { ESPECES: 'Espèces', VIREMENT: 'Virement', CHEQUE: 'Chèque', MOBILE: 'Mobile money' };
async function openAcomptes() {
  const per = state.periode;
  if (!per) return toast("Ouvrez ou calculez d'abord la période du mois.", 'warn');
  const travail = await api('per:ouverte');
  const editable = can('paie') && !per.Cloturee && travail && travail.Id === per.Id;
  const emps = editable ? await api('emp:list') : [];
  const draw = async (root) => {
    const list = await api('acompte:list', per.Id);
    const tot = list.reduce((t, a) => t + Number(a.Montant), 0);
    $('#al', root).innerHTML = list.length
      ? `<table class="mini"><thead><tr><th>Employé</th><th>Versé le</th><th>Mode</th><th class="n">Montant</th><th>Commentaire</th><th></th></tr></thead><tbody>
        ${list.map((a) => `<tr><td>${esc(a.Nom)} ${esc(a.Prenom)}</td><td>${fmtDate(a.DateVersement)}</td><td>${esc(MODE_PAIE[a.ModePaiement] || a.ModePaiement)}</td><td class="n">${fmt(a.Montant)}</td><td>${esc(a.Commentaire || '')}</td>
          <td class="n">${can('export') ? `<button class="s" data-recu="${a.Id}">Reçu</button>` : ''} ${editable ? `<button class="s d" data-dela="${a.Id}">Supprimer</button>` : ''}</td></tr>`).join('')}
        <tr class="tot"><td colspan="3">Total (${list.length})</td><td class="n">${fmt(tot)}</td><td colspan="2"></td></tr></tbody></table>`
      : '<p class="muted">Aucun acompte pour ce mois.</p>';
    root.querySelectorAll('[data-dela]').forEach((b) => { b.onclick = guard(async () => { await api('acompte:delete', Number(b.dataset.dela)); await draw(root); }); });
    root.querySelectorAll('[data-recu]').forEach((b) => { b.onclick = guard(async () => { const x = await api('acompte:recu', Number(b.dataset.recu)); if (x.saved) toast('Reçu enregistré.'); }); });
  };
  openModal({ title: `Acomptes — ${MOIS[per.Mois - 1]} ${per.Annee}`, wide: true, body: `
    <p class="muted" style="margin-top:0">Avances versées aux salariés en cours de mois. Chaque acompte est retenu automatiquement sur le bulletin de ce mois (ligne « Acompte versé le… »). Imprimez le reçu pour le faire signer.</p>
    <div id="al"></div>
    ${editable ? `<h4>Nouvel acompte</h4><div class="inline">${sel('Employé', 'a_emp', emps.map((x) => [x.Id, `${x.Nom} ${x.Prenom}`]), '')}${inp('Versé le', 'a_date', today(), 'date')}${inp('Montant (FCFA)', 'a_mt', '', 'number', 'min="1" step="1"')}
      ${sel('Mode', 'a_mode', Object.entries(MODE_PAIE), 'ESPECES')}${inp('Commentaire', 'a_com', '')}<button type="button" class="p" id="a_add">Enregistrer</button></div>` : (per.Cloturee ? '<p class="muted">Période clôturée : lecture seule.</p>' : '')}`,
  buttons: [cancelBtn], onOpen: (root) => {
    guard(draw)(root);
    if ($('#a_add', root)) $('#a_add', root).onclick = guard(async () => {
      const r = await api('acompte:save', { PeriodeId: per.Id, EmployeId: Number($('[name=a_emp]', root).value), DateVersement: $('[name=a_date]', root).value,
        Montant: Number($('[name=a_mt]', root).value), ModePaiement: $('[name=a_mode]', root).value, Commentaire: $('[name=a_com]', root).value });
      toast('Acompte enregistré : relancez « Calculer la paie ».'); if (r && r.avertissement) toast(r.avertissement, 'warn');
      $('[name=a_mt]', root).value = ''; $('[name=a_com]', root).value = ''; await draw(root);
    });
  } });
}

// ───────────── Importation Excel / CSV ─────────────
const IMPORT_TYPES = {
  employes: { titre: 'Importer des employés', aide: "Une ligne par employé. Colonnes obligatoires : Matricule, Nom, Prénom, Date d'embauche, Salaire de base. Les matricules déjà présents dans PaieGestion sont refusés." },
  variables: { titre: 'Importer les variables du mois', aide: "Éléments du mois en cours (période ouverte), pour plusieurs agents : une ligne par élément, Matricule + Rubrique (code ou libellé du catalogue) avec Heures (heures supplémentaires) ou Montant. Pour des jours travaillés, laissez la rubrique vide et remplissez « Jours travaillés ». La colonne « Période » (MM/AAAA) est facultative : si elle est remplie, elle doit être celle de la période ouverte." },
  tableau: { titre: 'Importer les montants des rubriques par agent', aide: "Tableau : une ligne par agent, une colonne par rubrique. Le plus simple : « Exporter vers Excel » (tableau pré-rempli avec les montants actuels), modifiez les montants, puis importez ce fichier. Case vide = inchangé ; 0 = retirer la rubrique. Les modifications prennent effet au 1er jour de la période ouverte ; seuls les agents dont un montant change sont listés." },
  affectations: { titre: 'Importer des rubriques affectées sur une période', aide: "Rubriques versées ou retenues chaque mois entre deux dates (indemnités, primes fixes, cotisations, prêts…), pour plusieurs agents : une ligne par agent et par rubrique. Montant mensuel (ou Taux % pour une rubrique en pourcentage ; Montant du prêt + Durée pour un prêt). Date de fin vide = sans limite." },
};
function lireFichier(f) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => { const b = new Uint8Array(r.result); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); resolve(btoa(s)); };
    r.onerror = () => reject(new Error('Lecture du fichier impossible.'));
    r.readAsArrayBuffer(f);
  });
}
function openImport(type, apres) {
  const t = IMPORT_TYPES[type];
  let fichier = null; let analyse = null;
  openModal({ title: t.titre, wide: true, body: `
    <p style="margin-top:0">${esc(t.aide)}</p>
    <div class="banner" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><span style="flex:1;min-width:260px"><b>1. Téléchargez la maquette</b>, remplissez-la dans Excel (une ligne par élément, sans modifier la première ligne), puis enregistrez-la en CSV ou en Excel (.xlsx).</span><button type="button" id="im_mod">Télécharger la maquette</button></div>
    <details style="margin:8px 0"><summary class="muted" style="cursor:pointer">Colonnes de la maquette</summary><div id="im_cols" class="muted" style="margin-top:6px">…</div></details>
    <p style="margin:10px 0 6px"><b>2. Choisissez le fichier rempli</b> puis analysez-le : rien n'est enregistré avant de cliquer sur « Importer ».</p>
    <div class="inline"><input type="file" id="im_f" accept=".xlsx,.csv,.txt"><button type="button" class="p" id="im_an">Analyser le fichier</button></div>
    <div id="im_res"></div>`,
  buttons: [cancelBtn, { label: 'Importer', cls: 'p', onClick: async () => {
    if (!analyse || !analyse.valides) { toast("Analysez d'abord un fichier contenant des lignes valides.", 'warn'); return false; }
    const r = await api('import:executer', type, fichier.name, fichier.b64);
    toast(`${r.importees} ligne(s) importée(s).`);
    if (r.echecs.length) toast(`${r.echecs.length} ligne(s) refusée(s) à l'enregistrement : ${r.echecs.slice(0, 3).map((x) => `ligne ${x.ligne} (${x.erreur})`).join(' ; ')}`, 'warn');
    if (apres) apres();
    return true;
  } }],
  onOpen: (root) => {
    const btnImp = [...root.closest('.dlg').querySelectorAll('.df button')].pop();
    btnImp.disabled = true;
    $('#im_mod', root).onclick = guard(async (ev) => { ev.preventDefault(); const r = await api('import:modele', type); if (r.saved) toast('Maquette enregistrée.'); });
    api('import:colonnes', type).then((cols) => { $('#im_cols', root).innerHTML = cols.map((c) => `${esc(c.entete)}${c.obligatoire ? ' <b>(obligatoire)</b>' : ''}`).join(' · '); }).catch(() => {});
    $('#im_an', root).onclick = guard(async () => {
      const f = $('#im_f', root).files[0];
      if (!f) return toast('Choisissez un fichier.', 'warn');
      fichier = { name: f.name, b64: await lireFichier(f) };
      analyse = await api('import:analyser', type, fichier.name, fichier.b64);
      const err = analyse.lignes.filter((l) => l.erreurs.length);
      $('#im_res', root).innerHTML = `<div class="banner ${err.length ? '' : 'okb'}"><b>${analyse.valides} ligne(s) prête(s) à importer</b> sur ${analyse.total}${err.length ? ` · ${err.length} ligne(s) avec erreur, qui ne seront pas importées` : ''}${analyse.dateEffet ? ` · effet au ${fmtDate(analyse.dateEffet)}` : analyse.periode ? ` · période ${MOIS[analyse.periode.Mois - 1]} ${analyse.periode.Annee}` : ''}${analyse.type === 'tableau' && !analyse.total ? ' · aucun montant ne change par rapport à PaieGestion' : ''}.${analyse.type !== type ? '<br>Fichier reconnu comme un tableau « montants par agent » (une colonne par rubrique) : il sera importé comme tel.' : ''}</div>
        <div class="tw" style="max-height:320px;overflow:auto"><table class="mini"><thead><tr><th>Ligne</th><th>Contenu</th><th>Résultat</th></tr></thead><tbody>
        ${analyse.lignes.slice(0, 500).map((l) => `<tr><td>${l.ligne}</td><td>${esc(l.libelle)}</td><td>${l.erreurs.length ? `<span class="badge err">Refusée</span> ${esc(l.erreurs.join(' ; '))}` : '<span class="badge ok">Prête</span>'}</td></tr>`).join('')}
        </tbody></table></div>`;
      btnImp.disabled = !analyse.valides;
      btnImp.textContent = analyse.valides ? `Importer ${analyse.valides} ligne(s)` : 'Importer';
    });
  } });
}

// ───────────── Du net au brut ─────────────
function openNetBrut() {
  openModal({ title: 'Calculer le brut à partir du net', wide: true, body: `<form id="nb">
    <p class="muted" style="margin-top:0">Pour une embauche négociée en net : PaieGestion cherche le salaire de base qui donne ce net, avec les taux et barèmes en vigueur (premier mois, sans cumul antérieur dans l'année).</p>
    <div class="grid two">${inp('Net à payer souhaité (FCFA) *', 'net', '', 'number', 'required min="1" step="1"')}${inp('Indemnités non imposables (transport…, FCFA)', 'nonImposable', '0', 'number', 'min="0" step="1"')}
    ${sel('Situation familiale', 'situation', [['C', 'Célibataire'], ['M', 'Marié(e)'], ['D', 'Divorcé(e)'], ['V', 'Veuf/Veuve']], 'C')}${inp("Nombre d'enfants", 'enfants', '0', 'number', 'min="0" max="20"')}
    ${chk('Conjoint(e) qui travaille', 'conjointTravaille', false)}${chk('Cadre (IPRES complémentaire)', 'estCadre', false)}
    ${inp('Nombre de parts (calculé)', 'parts', '1', 'number', 'min="1" max="5" step="0.5"')}</div></form><div id="nbres"></div>`,
  buttons: [cancelBtn, { label: 'Calculer', cls: 'p', onClick: async () => {
    const f = $('#nb'); if (!f.reportValidity()) return false;
    const d = formData(f);
    const r = await api('simu:netBrut', { net: Number(d.net), nonImposable: Number(d.nonImposable), situation: d.situation, conjointTravaille: d.conjointTravaille, estCadre: d.estCadre, parts: Number(d.parts) });
    const ligne = (l, v, cls = '') => `<tr class="${cls}"><td>${l}</td><td class="n">${v}</td></tr>`;
    $('#nbres').innerHTML = `<table class="dtab" style="margin-top:12px"><tbody>
      ${ligne('<b>Salaire de base à prévoir</b>', `<b>${fmt(r.salaireBase)} FCFA</b>`, 'dtot')}
      ${r.nonImposable ? ligne('Indemnités non imposables', fmt(r.nonImposable)) : ''}
      ${ligne('Salaire brut', fmt(r.brut))}${ligne('Cotisations salariales (IPRES, IPM)', '− ' + fmt(r.cotisationsSalariales))}
      ${ligne('Impôt sur le revenu', '− ' + fmt(r.ir))}${ligne('TRIMF', '− ' + fmt(r.trimf))}
      ${ligne('Net à payer obtenu', fmt(r.net), 'dtot')}${ligne('Charges patronales', fmt(r.chargesPatronales))}${ligne('Coût total employeur', fmt(r.coutEmployeur), 'dtot')}
    </tbody></table>${r.ecart ? `<p class="muted">Le net obtenu dépasse la cible de ${fmt(r.ecart)} FCFA (arrondis des cotisations et de l'impôt).</p>` : ''}`;
    return false;
  } }],
  onOpen: (root) => {
    const f = $('#nb', root);
    const parts = guard(async () => { const d = formData(f); f.parts.value = await api('emp:parts', { situation: d.situation, enfants: Number(d.enfants), conjointTravaille: d.conjointTravaille }); });
    ['situation', 'enfants', 'conjointTravaille'].forEach((n) => f[n].addEventListener('change', parts));
  } });
}

/** Allocation de congé d'un congé annuel : calcul et report du complément dans la paie. */
async function openAllocation(c) {
  const a = await api('conge:allocation', { employeId: c.EmployeId, jours: Number(c.NombreJours), date: String(c.DateDebut).slice(0, 10) });
  openModal({
    title: `Allocation de congé — ${c.Nom} ${c.Prenom}`,
    body: `<p class="muted" style="margin-top:0">${esc(String(c.NombreJours).replace('.', ','))} jour(s) de congé à partir du ${fmtDate(c.DateDebut)}.</p>
      <table class="mini"><tbody>
        <tr><td>Salaire moyen des ${a.salaireMoyen.mois} derniers mois</td><td class="n">${fmt(a.salaireMoyen.moyenne)}</td></tr>
        <tr><td>Allocation de congé (${a.jours} / ${a.joursAnnuels} d'un mois moyen)</td><td class="n"><b>${fmt(a.allocation)}</b></td></tr>
        <tr><td>Salaire habituel maintenu pendant le congé (${fmt(a.salaireHabituel)} par mois)</td><td class="n">− ${fmt(a.salaireMaintenu)}</td></tr>
        <tr class="tot"><td>Complément à verser</td><td class="n">${fmt(a.complement)}</td></tr></tbody></table>
      <p class="muted">${a.complement ? 'Le complément s\'ajoute au salaire du mois (rubrique « Complément d\'allocation de congé »). Recalculez ensuite cet employé.' : 'Aucun complément : le salaire habituel maintenu couvre l\'allocation.'}</p>`,
    buttons: [{ label: 'Fermer', onClick: () => true }].concat(a.complement && can('paie') ? [{ label: 'Ajouter à la paie du mois', cls: 'p', onClick: async () => {
      await api('conge:allocationReporter', { employeId: c.EmployeId, jours: Number(c.NombreJours), date: String(c.DateDebut).slice(0, 10) });
      toast('Complément ajouté aux variables du mois. Recalculez cet employé.'); return true;
    } }] : []),
  });
}

/** Ayants droit d'un salarié (conjoint, enfants). */
async function openAyantsDroit(emp, data) {
  const d = data || await api('ayant:list', emp.Id);
  const LIEN = { CONJOINT: 'Conjoint(e)', ENFANT: 'Enfant', AUTRE: 'Autre' };
  const age = (dn) => { if (!dn) return ''; const n = new Date(dn); const t = new Date(); let a = t.getFullYear() - n.getFullYear(); if (t < new Date(t.getFullYear(), n.getMonth(), n.getDate())) a -= 1; return `${a} an(s)`; };
  openModal({
    title: `Ayants droit — ${emp.Nom} ${emp.Prenom}`, wide: true,
    body: `${d.ecart ? `<div class="banner" style="margin:0 0 8px">${esc(d.ecart)}</div>` : ''}
      <table class="mini"><thead><tr><th>Lien</th><th>Nom et prénom</th><th>Naissance</th><th>Âge</th><th>À charge</th><th></th></tr></thead><tbody>
      ${d.ayants.map((a) => `<tr><td>${esc(LIEN[a.Lien] || a.Lien)}</td><td><b>${esc(a.Nom)}</b> ${esc(a.Prenom)}</td><td>${a.DateNaissance ? fmtDate(a.DateNaissance) : '—'}</td><td>${esc(age(a.DateNaissance))}</td><td>${a.ACharge ? 'Oui' : 'Non'}</td>
        <td class="n">${can('write') ? `<button class="s d" data-ayd="${a.Id}">Retirer</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Aucun ayant droit enregistré.</td></tr>'}
      </tbody></table>
      ${can('write') ? `<h4>Ajouter</h4><form id="ayf" class="grid two" novalidate>
        ${sel('Lien', 'Lien', [['ENFANT', 'Enfant'], ['CONJOINT', 'Conjoint(e)'], ['AUTRE', 'Autre']], 'ENFANT')}${sel('Sexe', 'Sexe', [['', '—'], ['F', 'Féminin'], ['M', 'Masculin']], '')}
        ${inp('Nom', 'Nom', emp.Nom || '')}${inp('Prénom', 'Prenom', '')}${inp('Date de naissance', 'DateNaissance', '', 'date')}
        <label class="f chk"><input type="checkbox" name="ACharge" checked> <span>À charge</span></label></form>` : ''}`,
    buttons: [{ label: 'Fermer', onClick: () => true }].concat(can('write') ? [{ label: 'Ajouter', cls: 'p', onClick: async () => {
      const f = $('#ayf');
      const r = await api('ayant:save', { EmployeId: emp.Id, Lien: f.Lien.value, Sexe: f.Sexe.value, Nom: f.Nom.value, Prenom: f.Prenom.value, DateNaissance: f.DateNaissance.value, ACharge: f.ACharge.checked });
      toast('Ayant droit ajouté.'); openAyantsDroit(emp, r); return false;
    } }] : []),
    onOpen: (root) => { root.querySelectorAll('[data-ayd]').forEach((b) => { b.onclick = guard(async () => { const r = await api('ayant:delete', Number(b.dataset.ayd)); toast('Retiré.'); openAyantsDroit(emp, r); }); }); },
  });
}

// ───────────── Départ : solde de tout compte et certificat de travail ─────────────
const MOTIFS_DEPART = [['LICENCIEMENT', 'Licenciement'], ['LICENCIEMENT_ECO', 'Licenciement pour motif économique'], ['FAUTE_LOURDE', 'Licenciement pour faute lourde'],
  ['DEMISSION', 'Démission'], ['FIN_CDD', 'Fin de CDD'], ['RETRAITE', 'Départ à la retraite'], ['DECES', 'Décès du travailleur'], ['RUPTURE_ESSAI', "Rupture pendant l'essai"]];
async function openDepart(emp) {
  if (!emp) return;
  const opts = () => { const f = $('#depf'); return { employeId: emp.Id, dateSortie: f.dateSortie.value, motif: f.motif.value, preavis: f.preavis.value, joursConges: f.joursConges.value }; };
  const rendre = async () => {
    const zone = $('#depres'); zone.innerHTML = '<p class="muted">Calcul…</p>';
    try {
      const s = await api('fin:calcul', opts());
      zone.innerHTML = `<p class="muted" style="margin:0 0 6px">Ancienneté : ${Math.floor(s.ancienneteMois / 12)} an(s) ${s.ancienneteMois % 12} mois · salaire moyen : <b>${fmt(s.salaireMoyen.moyenne)}</b> FCFA (${s.salaireMoyen.mois} mois) · congés restants : ${String(s.joursConges).replace('.', ',')} j · préavis : ${s.moisPreavis} mois${s.convention ? ` · ${esc(s.convention)}` : ''}</p>
        <table class="mini"><tbody>${s.lignes.map((l) => `<tr><td>${esc(l.libelle)}</td><td class="muted">${esc(l.calcul)}</td><td class="n"><b>${fmt(l.montant)}</b></td></tr>`).join('') || '<tr><td colspan="3" class="muted">Aucune indemnité due.</td></tr>'}
        <tr class="tot"><td colspan="2">Total des indemnités</td><td class="n">${fmt(s.total)}</td></tr></tbody></table>
        ${s.notes.length ? `<ul class="ctl muted">${s.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`;
    } catch (e) { zone.innerHTML = `<div class="banner err">${esc(e.message)}</div>`; }
  };
  openModal({
    title: `Départ — ${emp.Nom} ${emp.Prenom}`, wide: true,
    body: `<form id="depf" class="grid two" novalidate>
      ${inp('Date de sortie', 'dateSortie', today(), 'date')}${sel('Motif', 'motif', MOTIFS_DEPART, 'LICENCIEMENT')}
      ${sel('Préavis', 'preavis', [['DISPENSE_EMPLOYEUR', "Non effectué : dispense de l'employeur (indemnité due)"], ['EFFECTUE', 'Effectué (payé par les salaires)'], ['NON_EFFECTUE_SALARIE', "Non effectué à l'initiative du salarié"]], 'DISPENSE_EMPLOYEUR')}
      ${inp('Jours de congé restants (vide = solde calculé)', 'joursConges', '', 'number', 'min="0" step="0.5"')}</form>
      <div id="depres" style="margin-top:10px"></div>
      <p class="muted" style="margin:8px 0 0">Taux tirés de la convention collective (Paramètres > Convention collective) et des paramètres légaux. Les montants sont à contrôler avant remise au salarié.</p>`,
    buttons: [{ label: 'Fermer', onClick: () => true },
      { label: 'Certificat de travail (PDF)', onClick: async () => { const r = await api('fin:pdf', opts(), 'certificat'); if (r && r.saved !== false) toast('Certificat de travail généré.'); return false; } },
      { label: 'Reçu pour solde (PDF)', onClick: async () => { const r = await api('fin:pdf', opts(), 'solde'); if (r && r.saved !== false) toast('Reçu pour solde de tout compte généré.'); return false; } },
      { label: 'Reporter dans la paie du mois', cls: 'p', onClick: async () => {
        // confirmation en deux clics (une fenêtre de confirmation remplacerait celle-ci)
        const b = [...document.querySelectorAll('.dlg .df button')].pop();
        if (!b.dataset.ok) { b.dataset.ok = '1'; b.textContent = 'Confirmer : ajouter à la paie et enregistrer la sortie'; toast('Les indemnités seront ajoutées comme variables à la paie du mois de sortie, et la date de sortie enregistrée. Cliquez à nouveau pour confirmer.', 'warn'); return false; }
        const r = await api('fin:reporter', opts()); toast(`${r.lignes} indemnité(s) reportée(s) dans la paie. Recalculez cet employé.`); return true;
      } }],
    onOpen: (root) => { const f = $('#depf', root); ['dateSortie', 'motif', 'preavis', 'joursConges'].forEach((n) => f[n].addEventListener('change', guard(rendre))); rendre(); },
  });
}

// ───────────── Paie mensuelle ─────────────
async function pagePaie() {
  const yearOpts = [state.annee - 1, state.annee, state.annee + 1];
  $('#page').innerHTML = `<div class="bar"><h2>Paie mensuelle</h2>
    <select id="mois">${MOIS.map((m, i) => `<option value="${i + 1}" ${i + 1 === state.mois ? 'selected' : ''}>${m}</option>`).join('')}</select>
    <input id="annee" type="number" value="${state.annee}" min="2000" max="2100"><span id="statut"></span><span class="sp"></span>
    ${can('paie') ? '<button id="vars">Variables du mois</button><button id="cumuls">Reprise des cumuls</button><button class="p" id="calc">Calculer la paie</button><button id="calcsel">Calculer pour…</button><button id="exclus">Exclus du mois…</button><button id="ecarts">Écarts M-1</button><button id="close" class="d">Clôturer</button><button id="ouvrir" class="p" hidden>Ouvrir la période</button><button id="rouvrir" hidden>Rouvrir la période</button><button id="aller" hidden>Aller à la période ouverte</button>' : '<button id="vars">Variables du mois</button>'}
    <button id="acomptes">Acomptes</button>${can('export') ? '<button id="pdf">Bulletins PDF</button><button id="csv">Journal CSV</button>' : ''}</div>
    <div id="exclban"></div><div id="valban"></div><div id="ctlban"></div>
    <div class="tw"><table><thead><tr><th>Matricule</th><th>Nom</th><th>Prénom</th><th class="n">Brut</th><th class="n">Cotis. sal.</th><th class="n">IR</th><th class="n">TRIMF</th><th class="n">Autres ret.</th><th class="n">Net à payer</th><th class="n">Charges pat.</th><th class="n">Coût employeur</th><th></th></tr></thead><tbody id="tb"></tbody></table></div>`;
  void yearOpts;
  $('#mois').onchange = () => { state.mois = Number($('#mois').value); guard(loadPaie)(); };
  $('#annee').onchange = () => { state.annee = Number($('#annee').value) || state.annee; guard(loadPaie)(); };
  if ($('#calc')) $('#calc').onclick = guard(async () => {
    const btn = $('#calc'); btn.disabled = true; btn.textContent = 'Calcul…';
    try { await lancerCalcul(null); } finally { btn.disabled = false; btn.textContent = 'Calculer la paie'; }
  });
  if ($('#calcsel')) $('#calcsel').onclick = guard(openCalculChoix);
  if ($('#exclus')) $('#exclus').onclick = guard(() => openExclusions());
  if ($('#ecarts')) $('#ecarts').onclick = () => { state.rapTab = 'ecarts'; state.rapMois = state.mois; state.rapAnnee = state.annee; go('rapports'); };
  if ($('#close')) $('#close').onclick = guard(async () => {
    if (!state.periode) return toast("Rien à clôturer : calculez d'abord la paie.", 'warn');
    // Contrôle avant clôture : écarts avec le mois précédent
    const ec = await api('rapport:data', 'ecarts', { annee: state.annee, mois: state.mois, seuil: 5 }).catch(() => null);
    const nEc = ec ? Number((ec.kpis[0] || {}).value) || 0 : 0;
    let ctrl = nEc ? `<br><br><b>Contrôle : ${nEc} agent(s) avec un écart de net d'au moins 5 % par rapport au mois précédent.</b> Vérifiez-les avant de clôturer (bouton « Écarts M-1 »).` : '';
    if (state.validation && state.validation.obligatoire && state.validation.statut !== 'VALIDEE') return toast('Clôture impossible : la paie doit d\'abord être validée par un validateur.', 'err');
    const ct = await api('paie:controles', state.periode.Id).catch(() => null);
    if (ct && ct.bloquants) return toast(`Clôture impossible : ${ct.bloquants} bulletin(s) à net négatif. Voir le bandeau « Contrôles » au-dessus du journal.`, 'err');
    if (ct && ct.alertes) ctrl += `<br><br><b>${ct.alertes} alerte(s)</b> (net nul, salaire sous le SMIG) : voir le bandeau « Contrôles ».`;
    if (!(await confirmBox(`Clôturer ${MOIS[state.mois - 1]} ${state.annee} ? Les bulletins ne pourront plus être recalculés. Ils seront figés tels quels et la base sera sauvegardée.${ctrl}`, 'Clôturer', 'd', true))) return;
    const r = await api('per:close', state.periode.Id);
    toast(`Période clôturée : ${r.archive.count} bulletin(s) figé(s)${r.archive.version > 1 ? ` (version ${r.archive.version})` : ''}.`);
    if (r.sauvegarde && r.sauvegarde.ok) toast('Base sauvegardée.');
    else if (r.sauvegarde) toast(`Sauvegarde automatique non faite : ${r.sauvegarde.error}`, 'warn');
    await loadPaie();
  });
  if ($('#ouvrir')) $('#ouvrir').onclick = guard(async () => { await api('per:open', state.annee, state.mois); toast('Période ouverte.'); await loadPaie(); });
  if ($('#aller')) $('#aller').onclick = guard(async () => {
    if (!state.travail) return;
    state.annee = state.travail.Annee; state.mois = state.travail.Mois;
    $('#mois').value = state.mois; $('#annee').value = state.annee; await loadPaie();
  });
  if ($('#rouvrir')) $('#rouvrir').onclick = guard(async () => {
    if (!state.periode || !state.periode.Cloturee) return;
    const per = state.periode;
    openModal({ title: `Rouvrir ${MOIS[per.Mois - 1]} ${per.Annee}`, body: `<p>La période redevient la <b>période de travail</b> : elle pourra être modifiée et recalculée. Les mois suivants déjà clôturés ne sont <b>pas</b> recalculés automatiquement.</p>
      <label>Motif de la réouverture (obligatoire, conservé dans le journal d'audit)<textarea name="motif" rows="3" style="width:100%"></textarea></label>`,
      buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Rouvrir la période', cls: 'p', onClick: async () => {
        const motif = $('[name=motif]', $('#modal')).value;
        const r = await api('per:reopen', per.Id, motif);
        toast('Période rouverte.');
        if (r.suivantes && r.suivantes.length) toast(`Attention : ${r.suivantes.join(', ')} (clôturé${r.suivantes.length > 1 ? 's' : ''}) devr${r.suivantes.length > 1 ? 'ont' : 'a'} être recalculé${r.suivantes.length > 1 ? 's' : ''} après vos modifications.`, 'warn');
        await loadPaie();
      } }] });
  });
  $('#vars').onclick = guard(openVariables);
  $('#acomptes').onclick = guard(openAcomptes);
  if ($('#cumuls')) $('#cumuls').onclick = guard(openCumuls);
  if ($('#pdf')) $('#pdf').onclick = guard(async () => { if (!state.periode) return toast("Calculez d'abord la paie.", 'warn'); const r = await api('paie:pdf', state.periode.Id); if (r.saved) toast('PDF enregistré.'); });
  if ($('#csv')) $('#csv').onclick = guard(async () => { if (!state.periode) return toast("Calculez d'abord la paie.", 'warn'); const r = await api('paie:csv', state.periode.Id); if (r.saved) toast('Fichier CSV enregistré.'); });
  await loadPaie();
}

/** Lance le calcul (tous les employés si `ids` est vide) et affiche le résultat. */
async function lancerCalcul(ids) {
  const per = await api('per:open', state.annee, state.mois);
  const r = await api('paie:calculer', per.Id, ids && ids.length ? ids : null);
  toast(ids && ids.length ? `${r.count} bulletin(s) recalculé(s) ; les autres bulletins n'ont pas changé.` : `${r.count} bulletin(s) calculé(s).`);
  if (r.avertissements && r.avertissements.length) openModal({ title: 'Points à vérifier après le calcul', wide: true,
    body: `<ul class="plain">${r.avertissements.map((a) => `<li>${esc(a)}</li>`).join('')}</ul><p class="muted">Les autres bulletins sont calculés. Corrigez la fiche de l'employé concerné (catégorie du contrat) ou la grille, puis recalculez <b>seulement cet employé</b> : bouton « Recalculer » sur sa ligne, ou « Calculer pour… ».</p>`,
    buttons: [{ label: 'Fermer', cls: 'p', onClick: () => true }] });
  if (r.nonVerifies > 0) toast(`Attention : ${r.nonVerifies} paramètre(s) légal(aux) non vérifié(s). Contrôlez-les dans Paramètres avant d'utiliser ces bulletins.`, 'warn');
  await loadPaie();
}

/** Choix des employés à (re)calculer. */
async function openCalculChoix() {
  const emps = await api('emp:list');
  const faits = new Set(state.periode ? (await api('paie:journal', state.periode.Id)).map((b) => b.EmployeId) : []);
  openModal({ title: `Calculer ${MOIS[state.mois - 1]} ${state.annee} pour certains employés`, wide: true,
    body: `<p class="muted" style="margin-top:0">Seuls les employés cochés sont calculés ; les bulletins des autres ne changent pas.</p>
      <div class="inline" style="margin-bottom:8px"><input id="cs_q" placeholder="Rechercher (nom, matricule)…" style="flex:1">
        <button type="button" class="s" id="cs_none">Tout décocher</button></div>
      <div class="tw" style="max-height:50vh"><table><thead><tr><th style="width:34px"></th><th>Matricule</th><th>Nom</th><th>Prénom</th><th>Bulletin du mois</th></tr></thead><tbody>
      ${emps.map((e) => `<tr data-q="${esc(`${e.Matricule} ${e.Nom} ${e.Prenom}`.toLowerCase())}"><td><input type="checkbox" class="cs" value="${e.Id}"></td>
        <td>${esc(e.Matricule)}</td><td><b>${esc(e.Nom)}</b></td><td>${esc(e.Prenom)}</td><td>${faits.has(e.Id) ? '<span class="badge ok">Calculé</span>' : '<span class="badge">Pas encore</span>'}</td></tr>`).join('')}
      </tbody></table></div><p class="muted" id="cs_n" style="margin:8px 0 0">0 employé choisi.</p>`,
    buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Calculer les employés choisis', cls: 'p', onClick: async () => {
      const ids = [...document.querySelectorAll('.cs:checked')].map((c) => Number(c.value));
      if (!ids.length) { toast('Cochez au moins un employé.', 'warn'); return false; }
      await lancerCalcul(ids); return true; } }],
    onOpen: (root) => {
      const compte = () => { $('#cs_n', root).textContent = `${root.querySelectorAll('.cs:checked').length} employé(s) choisi(s).`; };
      root.querySelectorAll('.cs').forEach((c) => { c.onchange = compte; });
      $('#cs_q', root).oninput = (ev) => { const q = ev.target.value.trim().toLowerCase(); root.querySelectorAll('tr[data-q]').forEach((tr) => { tr.style.display = !q || tr.dataset.q.includes(q) ? '' : 'none'; }); };
      $('#cs_none', root).onclick = () => { root.querySelectorAll('.cs').forEach((c) => { c.checked = false; }); compte(); };
    } });
}

/** Employés exclus du mois ouvert : liste, réintégration, et exclusion (avec motif) d'un ou plusieurs agents. */
async function openExclusions(preselection = []) {
  const per = state.periode;
  if (!per) throw new Error('Ouvrez la période avant d\'exclure des employés.');
  const [emps, exclus, journal] = await Promise.all([api('emp:list'), api('excl:list', per.Id), api('paie:journal', per.Id)]);
  const ex = new Set(exclus.map((x) => x.EmployeId)); const faits = new Set(journal.map((b) => b.EmployeId));
  const candidats = emps.filter((e) => !ex.has(e.Id));
  openModal({ title: `Employés exclus de ${MOIS[per.Mois - 1]} ${per.Annee}`, wide: true,
    body: `<p class="muted" style="margin-top:0">Un employé exclu ne perçoit pas de salaire ce mois-ci : aucun bulletin n'est calculé pour lui (suspension du contrat, congé sans solde, mise à disposition…). Il reste actif et revient automatiquement le mois suivant.</p>
      <h4 style="margin:6px 0">Exclus ce mois (${exclus.length})</h4>
      ${exclus.length ? `<table class="mini"><tbody>${exclus.map((x) => `<tr><td><b>${esc(x.Nom)}</b> ${esc(x.Prenom)} <span class="muted">${esc(x.Matricule)}</span></td><td>${esc(x.Motif)}</td>
        <td class="muted">${x.Par ? `par ${esc(x.Par)}` : ''}</td><td class="n"><button type="button" class="s" data-rein="${x.EmployeId}">Réintégrer</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Aucun.</p>'}
      <h4 style="margin:14px 0 6px">Exclure des employés de ce mois</h4>
      <div class="inline" style="margin-bottom:8px"><input id="ex_q" placeholder="Rechercher (nom, matricule)…" style="flex:1"></div>
      <div class="tw" style="max-height:34vh"><table><tbody>
      ${candidats.map((e) => `<tr data-q="${esc(`${e.Matricule} ${e.Nom} ${e.Prenom}`.toLowerCase())}"><td style="width:34px"><input type="checkbox" class="exc" value="${e.Id}" ${preselection.includes(e.Id) ? 'checked' : ''}></td>
        <td>${esc(e.Matricule)}</td><td><b>${esc(e.Nom)}</b> ${esc(e.Prenom)}</td><td>${faits.has(e.Id) ? '<span class="muted">bulletin calculé : il sera supprimé</span>' : ''}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="grid two" style="margin-top:10px">${inp('Motif *', 'ex_motif', '', 'text', 'maxlength="200" placeholder="Ex. suspension du contrat, congé sans solde"')}</div>`,
    buttons: [{ label: 'Fermer', onClick: () => true }, { label: 'Exclure les employés cochés', cls: 'd', onClick: async () => {
      const ids = [...document.querySelectorAll('.exc:checked')].map((c) => Number(c.value));
      if (!ids.length) { toast('Cochez au moins un employé.', 'warn'); return false; }
      const motif = $('[name=ex_motif]').value.trim();
      if (!motif) { toast('Indiquez le motif.', 'warn'); return false; }
      const r = await api('excl:add', { periodeId: per.Id, employeIds: ids, motif });
      toast(`${r.exclus} employé(s) exclu(s) de ${MOIS[per.Mois - 1]} : aucun bulletin ne sera calculé pour eux ce mois-ci.`);
      await loadPaie(); return true; } }],
    onOpen: (root) => {
      $('#ex_q', root).oninput = (ev) => { const q = ev.target.value.trim().toLowerCase(); root.querySelectorAll('tr[data-q]').forEach((tr) => { tr.style.display = !q || tr.dataset.q.includes(q) ? '' : 'none'; }); };
      root.querySelectorAll('[data-rein]').forEach((b) => { b.onclick = guard(async () => {
        await api('excl:remove', { periodeId: per.Id, employeId: Number(b.dataset.rein) });
        toast("Employé réintégré : cliquez sur « Recalculer » ou « Calculer pour… » pour établir son bulletin.");
        closeModal(); await loadPaie(); await openExclusions();
      }); });
    } });
}

async function loadPaie() {
  state.periode = await api('per:get', state.annee, state.mois);
  state.travail = await api('per:ouverte');
  const rows = state.periode ? await api('paie:journal', state.periode.Id) : [];
  const nom = (p) => `${MOIS[p.Mois - 1]} ${p.Annee}`;
  const estTravail = !!(state.periode && !state.periode.Cloturee && state.travail && state.travail.Id === state.periode.Id);
  let badge;
  if (!state.periode) badge = state.travail ? `<span class="badge warn">Non ouverte — la période ${esc(nom(state.travail))} est ouverte</span>` : '<span class="badge">Période non ouverte</span>';
  else if (state.periode.Cloturee) {
    const arch = await api('per:archive', state.periode.Id).catch(() => null);
    badge = '<span class="badge ok">Clôturée — lecture seule</span>' + (arch
      ? ` <span class="muted" title="Les PDF de cette période sont produits à partir de la copie figée à la clôture">Bulletins figés le ${esc(fmtDate(arch.date))}${arch.version > 1 ? ` (version ${arch.version})` : ''}</span>`
      : ' <span class="muted">Clôturée avant l\u2019archivage : PDF recalculés</span>');
  }
  else if (estTravail) badge = `<span class="badge warn">Ouverte — ${rows.length} bulletin(s)</span>`;
  else badge = `<span class="badge">En attente — clôturez d'abord ${esc(state.travail ? nom(state.travail) : '')}</span>`;
  $('#statut').innerHTML = badge;
  const show = (id, v) => { const b = $(id); if (b) { b.hidden = !v; b.style.display = v ? '' : 'none'; } };
  show('#calc', estTravail); show('#calcsel', estTravail); show('#exclus', estTravail); show('#ecarts', !!state.periode); show('#close', estTravail); show('#cumuls', estTravail);
  show('#ouvrir', !state.periode && !state.travail);
  show('#aller', !!state.travail && !estTravail);
  show('#rouvrir', !!(state.periode && state.periode.Cloturee && !state.travail && can('admin')));
  // Employés exclus du mois : rappelés au-dessus du journal
  const exclus = state.periode ? await api('excl:list', state.periode.Id).catch(() => []) : [];
  $('#exclban').innerHTML = exclus.length ? `<div class="banner" style="margin:0 0 8px"><b>${exclus.length} employé(s) exclu(s) de ce mois</b> (pas de salaire, pas de bulletin) :
    ${exclus.map((x) => `${esc(x.Nom)} ${esc(x.Prenom)} <span class="muted">(${esc(x.Motif)})</span>`).join(' · ')}${estTravail && can('paie') ? ' — <a href="#" id="exclgo">gérer</a>' : ''}</div>` : '';
  if ($('#exclgo')) $('#exclgo').onclick = (ev) => { ev.preventDefault(); guard(openExclusions)(); };
  // Validation par une seconde personne (obligatoire dès qu'un utilisateur Validateur actif existe)
  const va = state.periode && rows.length ? await api('paie:validation', state.periode.Id).catch(() => null) : null;
  state.validation = va;
  const quandV = (d) => (d ? `${fmtDate(d)} à ${String(d).slice(11, 16)}` : '');
  let vh = '';
  if (va && va.obligatoire && !va.cloturee) {
    const moiCalc = va.calculeePar && state.user && Number(va.calculeePar) === Number(state.user.id);
    if (va.statut === 'VALIDEE') vh = `<div class="banner ok" style="margin:0 0 8px"><b>Paie validée</b> par ${esc(va.valideeParNom || '—')} le ${esc(quandV(va.valideeLe))}. Elle peut être clôturée et l'ordre de virement exporté.</div>`;
    else {
      vh = `<div class="banner" style="margin:0 0 8px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><span><b>Paie à valider</b>${va.calculeeParNom ? ` — calculée par ${esc(va.calculeeParNom)} le ${esc(quandV(va.calculeeLe))}` : ''}. La clôture et l'ordre de virement attendent la validation.${va.rejet ? `<br><b>Rejetée</b> par ${esc(va.rejet.par || '—')} : « ${esc(va.rejet.motif)} »` : ''}</span>
        ${can('valider') && !moiCalc ? '<span class="sp"></span><button id="valrej">Rejeter…</button><button class="p" id="valok">Valider la paie</button>' : can('valider') && moiCalc ? '<span class="sp"></span><span class="muted">Vous avez calculé cette paie : un autre validateur doit la valider.</span>' : ''}</div>`;
    }
  } else if (va && !va.obligatoire && can('admin') && !va.cloturee) {
    vh = '<p class="muted" style="margin:0 0 8px">Validation par une seconde personne non activée : elle le devient dès qu\'un utilisateur de rôle « Validateur de la paie » est créé (Paramètres &gt; Utilisateurs).</p>';
  }
  $('#valban').innerHTML = vh;
  if ($('#valok')) $('#valok').onclick = guard(async () => {
    if (!(await confirmBox(`Valider la paie de ${MOIS[state.mois - 1]} ${state.annee} (${va.nbBulletins} bulletins) ? Vous attestez l'avoir contrôlée.`, 'Valider', 'p'))) return;
    await api('paie:valider', state.periode.Id); toast('Paie validée.'); await loadPaie();
  });
  if ($('#valrej')) $('#valrej').onclick = guard(async () => {
    openModal({ title: 'Rejeter la paie', body: '<p>Indiquez ce qui doit être corrigé. Le motif sera affiché à la personne qui calcule la paie.</p><form id="rejf" class="grid" novalidate><label class="f"><span>Motif</span><textarea name="motif" rows="3" maxlength="500"></textarea></label></form>',
      buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Rejeter', cls: 'd', onClick: async () => { await api('paie:rejeter', state.periode.Id, $('#rejf').motif.value); toast('Paie rejetée : le motif est affiché sur l\'écran Paie.'); await loadPaie(); return true; } }] });
  });
  // Contrôles de cohérence : net négatif (bloque la clôture), net nul, salaire sous le SMIG
  const ct = state.periode && rows.length ? await api('paie:controles', state.periode.Id).catch(() => null) : null;
  $('#ctlban').innerHTML = ct && ct.liste.length ? `<div class="banner ${ct.bloquants ? 'err' : ''}" style="margin:0 0 8px"><b>Contrôles : ${ct.bloquants ? `${ct.bloquants} bloquant(s)` : ''}${ct.bloquants && ct.alertes ? ', ' : ''}${ct.alertes ? `${ct.alertes} alerte(s)` : ''}</b>${ct.bloquants ? ' — la clôture est impossible tant qu\'ils ne sont pas corrigés' : ''}
    <ul class="ctl">${ct.liste.slice(0, 8).map((x) => `<li><b>${esc(x.nom)}</b> <span class="muted">(${esc(x.matricule)})</span> : ${esc(x.message)}</li>`).join('')}${ct.liste.length > 8 ? `<li class="muted">… et ${ct.liste.length - 8} autre(s)</li>` : ''}</ul></div>` : '';
  const sum = (k) => rows.reduce((s, r) => s + Number(r[k]), 0);
  $('#tb').innerHTML = rows.length
    ? rows.map((r) => `<tr><td>${esc(r.Matricule)}</td><td><b>${esc(r.Nom)}</b></td><td>${esc(r.Prenom)}</td><td class="n">${fmt(r.Brut)}</td><td class="n">${fmt(r.TotalCotisSalariales)}</td>
        <td class="n">${fmt(r.ImpotRevenu)}</td><td class="n">${fmt(r.TRIMF)}</td><td class="n">${fmt(r.AutresRetenues)}</td><td class="n"><b>${fmt(r.Net)}</b></td>
        <td class="n">${fmt(r.TotalCotisPatronales)}</td><td class="n">${fmt(r.CoutEmployeur)}</td>
        <td class="n acts"><button class="s" data-det="${r.Id}">Détail</button> ${can('export') ? `<button class="s" data-pdf="${r.Id}">PDF</button>` : ''}${estTravail && can('paie') ? ` <button class="s" data-recalc="${r.EmployeId}" title="Recalculer seulement ce bulletin">Recalculer</button> <button class="s" data-excl="${r.EmployeId}" title="Pas de salaire ce mois-ci : le bulletin est supprimé">Exclure</button>` : ''}</td></tr>`).join('')
      + `<tr class="tot"><td colspan="3">Total (${rows.length})</td><td class="n">${fmt(sum('Brut'))}</td><td class="n">${fmt(sum('TotalCotisSalariales'))}</td><td class="n">${fmt(sum('ImpotRevenu'))}</td><td class="n">${fmt(sum('TRIMF'))}</td><td class="n">${fmt(sum('AutresRetenues'))}</td><td class="n">${fmt(sum('Net'))}</td><td class="n">${fmt(sum('TotalCotisPatronales'))}</td><td class="n">${fmt(sum('CoutEmployeur'))}</td><td></td></tr>`
    : `<tr><td colspan="12" class="empty">Aucun bulletin pour ${MOIS[state.mois - 1]} ${state.annee}.${can('paie') ? ' Cliquez sur « Calculer la paie ».' : ''}</td></tr>`;
  document.querySelectorAll('[data-det]').forEach((b) => { b.onclick = guard(() => openDetail(Number(b.dataset.det))); });
  document.querySelectorAll('[data-excl]').forEach((b) => { b.onclick = guard(() => openExclusions([Number(b.dataset.excl)])); });
  document.querySelectorAll('[data-recalc]').forEach((b) => { b.onclick = guard(async () => { b.disabled = true; b.textContent = 'Calcul…'; try { await lancerCalcul([Number(b.dataset.recalc)]); } finally { b.disabled = false; } }); });
  document.querySelectorAll('[data-pdf]').forEach((b) => { b.onclick = guard(async () => { const r = await api('paie:pdf', state.periode.Id, Number(b.dataset.pdf)); if (r.saved) toast('PDF enregistré.'); }); });
  regrouperActions('#tb td.acts');
}

/**
 * Bouton « Actions » : les boutons d'une cellule sont masqués et proposés dans une liste déroulante.
 * Chaque choix actionne le bouton d'origine (mêmes contrôles, mêmes droits).
 */
function regrouperActions(selecteur) {
  document.querySelectorAll(selecteur).forEach((td) => {
    const btns = [...td.querySelectorAll(':scope > button')];
    if (btns.length < 2) return;
    btns.forEach((b) => { b.hidden = true; });
    const t = document.createElement('button');
    t.type = 'button'; t.className = 's actions-btn'; t.innerHTML = 'Actions <span aria-hidden="true">▾</span>';
    t.setAttribute('aria-haspopup', 'menu'); t.setAttribute('aria-expanded', 'false');
    t.onclick = (ev) => { ev.stopPropagation(); ouvrirMenuActions(t, btns); };
    td.appendChild(t);
  });
}
function fermerMenuActions() {
  const m = document.getElementById('menu-actions');
  if (m) { if (m._source) m._source.setAttribute('aria-expanded', 'false'); m.remove(); }
  document.removeEventListener('click', fermerSiDehors, true);
}
function fermerSiDehors(ev) {
  const m = document.getElementById('menu-actions');
  if (m && (m.contains(ev.target) || (m._source && m._source.contains(ev.target)))) return;   // la liste et son bouton gèrent leurs clics
  fermerMenuActions();
}
function ouvrirMenuActions(source, btns) {
  const deja = document.getElementById('menu-actions');
  fermerMenuActions();
  if (deja && deja._source === source) return;            // second clic : fermeture
  const m = document.createElement('div');
  m.id = 'menu-actions'; m.className = 'menu-actions'; m.setAttribute('role', 'menu'); m._source = source; m._ouvert = Date.now();
  btns.forEach((b) => {
    const x = document.createElement('button');
    x.type = 'button'; x.setAttribute('role', 'menuitem'); x.textContent = b.textContent.trim();
    if (b.title) x.title = b.title;
    if (/exclure|supprimer|désactiver/i.test(x.textContent)) x.className = 'd';
    x.disabled = b.disabled;
    x.onclick = (ev) => { ev.stopPropagation(); fermerMenuActions(); b.click(); };
    m.appendChild(x);
  });
  document.body.appendChild(m);
  const r = source.getBoundingClientRect();
  const h = m.offsetHeight; const w = m.offsetWidth;
  const haut = r.bottom + h + 8 > window.innerHeight ? r.top - h - 4 : r.bottom + 4;   // au-dessus si pas de place en bas
  m.style.top = `${Math.max(8, haut)}px`;
  m.style.left = `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
  source.setAttribute('aria-expanded', 'true');
  m.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { fermerMenuActions(); source.focus(); } });
  const premier = m.querySelector('button:not([disabled])'); if (premier) premier.focus({ preventScroll: true });
  setTimeout(() => document.addEventListener('click', fermerSiDehors, true), 0);
}
// un défilement ferme la liste (elle ne suit pas la ligne), sauf celui qui accompagne l'ouverture
window.addEventListener('scroll', (ev) => { const m = document.getElementById('menu-actions'); if (m && !m.contains(ev.target) && Date.now() - m._ouvert > 250) fermerMenuActions(); }, true);
window.addEventListener('resize', fermerMenuActions);

async function openDetail(bulletinId) {
  const b = await api('paie:detail', state.periode.Id, bulletinId);
  if (!b) throw new Error('Bulletin introuvable.');
  const part = (title, key, cls) => {
    const ls = b.lignes.filter((l) => (key === 'MontantGain' ? Number(l[key]) !== 0 : Number(l[key]) > 0));
    return `<h4>${title}</h4><table class="mini"><tbody>${ls.map((l) => `<tr><td>${esc(l.Libelle)}</td><td class="n muted">${l.Base != null ? fmt(l.Base) : ''}</td><td class="n muted">${l.Taux != null ? esc(String(Number(l.Taux)).replace('.', ',')) + (l.TauxEnJours ? ' j' : ' %') : ''}</td><td class="n ${cls}">${fmt(l[key])}</td></tr>`).join('') || '<tr><td class="muted">—</td></tr>'}</tbody></table>`;
  };
  openModal({ title: `${b.Nom} ${b.Prenom} — ${MOIS[state.mois - 1]} ${state.annee}`, wide: true, buttons: [cancelBtn],
    body: `${part('Gains', 'MontantGain', '')}<p style="text-align:right;margin:4px 0"><b>Brut : ${fmt(b.Brut)} FCFA</b></p>${part('Retenues', 'MontantRetenue', '')}
      <p style="text-align:right;margin:4px 0">Total retenues : ${fmt(Number(b.TotalCotisSalariales) + Number(b.ImpotRevenu) + Number(b.TRIMF) + Number(b.AutresRetenues))} FCFA</p>
      <p style="text-align:right;font-size:17px;margin:10px 0"><b>Net à payer : ${fmt(b.Net)} FCFA</b></p>${part('Charges patronales', 'MontantPatronal', '')}
      <p style="text-align:right;margin:4px 0">Coût total employeur : <b>${fmt(b.CoutEmployeur)} FCFA</b></p>` });
}

// ───────────── Reprise des cumuls de l'année (paie versée avant l'utilisation de l'application) ─────────────
const nombreSaisi = (x) => { const t = String(x == null ? '' : x).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'); return t === '' ? '' : Number(t); };

/** Lignes collées depuis Excel : Matricule ; Mois payés ; Brut imposable ; [Assiette CFCE/TRIMF] ; IR retenu ; TRIMF retenue. */
function lireCumulsCollés(texte) {
  const lignes = [];
  for (const brut of String(texte || '').split(/\r?\n/)) {
    if (!brut.trim()) continue;
    const c = brut.split(/\t|;/).map((x) => x.trim());
    if (c.length < 5 || c.length > 6 || Number.isNaN(nombreSaisi(c[1])) || nombreSaisi(c[1]) === '') continue;   // en-tête ou ligne incomplète ignorée
    lignes.push(c.length === 6
      ? { Matricule: c[0], NbMois: nombreSaisi(c[1]), BrutImposable: nombreSaisi(c[2]), BrutCfceTrimf: nombreSaisi(c[3]), IrRetenu: nombreSaisi(c[4]), TrimfRetenu: nombreSaisi(c[5]) }
      : { Matricule: c[0], NbMois: nombreSaisi(c[1]), BrutImposable: nombreSaisi(c[2]), BrutCfceTrimf: '', IrRetenu: nombreSaisi(c[3]), TrimfRetenu: nombreSaisi(c[4]) });
  }
  return lignes;
}

async function openCumuls() {
  const annee = state.annee;
  const editable = can('paie');
  const emps = editable ? await api('emp:list') : [];
  const jDef = Math.min(11, Math.max(1, state.mois - 1));
  const moisOpts = MOIS.slice(0, 11).map((m, i) => `<option value="${i + 1}" ${i + 1 === jDef ? 'selected' : ''}>${m}</option>`).join('');
  const body = `<p class="muted" style="margin-top:0">Pour les employés payés <b>avant</b> l'utilisation de PaieGestion en ${annee} : indiquez ce qui a déjà été payé de janvier au mois choisi. L'IR et la TRIMF de décembre (ou du solde de tout compte) sont alors régularisés sur l'<b>année entière</b>. Ne pas saisir les mois déjà calculés dans l'application.</p>
    <div class="inline"><label class="muted">Cumuls arrêtés à fin de</label><select name="c_j" ${editable ? '' : 'disabled'}>${moisOpts}</select><span class="muted">${annee}</span></div>
    <h4>Cumuls enregistrés pour ${annee}</h4><div id="cl"></div>
    ${editable ? `<h4>Saisir un employé</h4><div class="inline">${sel('Employé', 'c_emp', emps.map((e) => [e.Id, `${e.Nom} ${e.Prenom} (${e.Matricule})`]), '')}${inp('Mois payés', 'c_n', '', 'number', 'min="1" max="11"')}${inp('Brut imposable cumulé', 'c_bi', '', 'number', 'min="0" step="1"')}${inp('Assiette CFCE/TRIMF cumulée (vide = identique)', 'c_bc', '', 'number', 'min="0" step="1"')}${inp('IR déjà retenu', 'c_ir', '', 'number', 'min="0" step="1"')}${inp('TRIMF déjà retenue', 'c_tr', '', 'number', 'min="0" step="1"')}<button type="button" class="p" id="c_add">Enregistrer</button></div>
    <h4>Importer plusieurs employés (copier-coller depuis Excel)</h4>
    <p class="muted" style="margin:0 0 6px">Une ligne par employé, colonnes séparées par une tabulation : <b>Matricule, Mois payés, Brut imposable cumulé, [Assiette CFCE/TRIMF cumulée], IR déjà retenu, TRIMF déjà retenue</b>. La colonne entre crochets est facultative.</p>
    <textarea id="c_txt" rows="5" style="width:100%" placeholder="0001	10	5000000	450000	12000"></textarea>
    <div class="inline" style="margin-top:6px"><button type="button" id="c_imp">Importer</button></div><div id="c_res"></div>` : ''}`;
  const draw = async (root) => {
    const list = await api('cumul:list', annee);
    $('#cl', root).innerHTML = list.length
      ? `<table class="mini"><thead><tr><th>Employé</th><th class="n">Jusqu'au mois</th><th class="n">Mois payés</th><th class="n">Brut imposable</th><th class="n">IR retenu</th><th class="n">TRIMF retenue</th><th></th></tr></thead><tbody>${list.map((x) => `<tr><td>${esc(x.Nom)} ${esc(x.Prenom)} <span class="muted">${esc(x.Matricule)}</span></td><td class="n">${esc(MOIS[x.JusquAuMois - 1])}</td><td class="n">${x.NbMois}</td><td class="n">${fmt(x.BrutImposable)}</td><td class="n">${fmt(x.IrRetenu)}</td><td class="n">${fmt(x.TrimfRetenu)}</td><td class="n">${editable ? `<button class="s d" data-delc="${x.EmployeId}">Supprimer</button>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">Aucun cumul repris pour cette année.</p>';
    root.querySelectorAll('[data-delc]').forEach((b) => { b.onclick = guard(async () => { await api('cumul:delete', Number(b.dataset.delc), annee); await draw(root); }); });
  };
  openModal({ title: `Reprise des cumuls ${annee}`, wide: true, body, buttons: [cancelBtn], onOpen: (root) => {
    guard(draw)(root);
    const mois = () => Number($('[name=c_j]', root).value);
    const add = $('#c_add', root);
    if (add) add.onclick = guard(async () => {
      await api('cumul:save', { EmployeId: Number($('[name=c_emp]', root).value), Annee: annee, JusquAuMois: mois(), NbMois: nombreSaisi($('[name=c_n]', root).value),
        BrutImposable: nombreSaisi($('[name=c_bi]', root).value), BrutCfceTrimf: nombreSaisi($('[name=c_bc]', root).value),
        IrRetenu: nombreSaisi($('[name=c_ir]', root).value), TrimfRetenu: nombreSaisi($('[name=c_tr]', root).value) });
      for (const n of ['c_n', 'c_bi', 'c_bc', 'c_ir', 'c_tr']) $(`[name=${n}]`, root).value = '';
      toast('Cumul enregistré.'); await draw(root);
    });
    const imp = $('#c_imp', root);
    if (imp) imp.onclick = guard(async () => {
      const lignes = lireCumulsCollés($('#c_txt', root).value);
      if (!lignes.length) return toast('Aucune ligne valide : vérifiez le format (colonnes séparées par une tabulation).', 'warn');
      const r = await api('cumul:import', { Annee: annee, JusquAuMois: mois(), lignes });
      $('#c_res', root).innerHTML = `<p><b>${r.importes}</b> employé(s) importé(s).</p>${r.erreurs.length ? `<p class="muted">Lignes refusées :</p><ul>${r.erreurs.map((e) => `<li>Ligne ${e.ligne}${e.matricule ? ` (${esc(e.matricule)})` : ''} : ${esc(e.message)}</li>`).join('')}</ul>` : ''}`;
      if (r.importes) { $('#c_txt', root).value = ''; await draw(root); }
    });
  } });
}

async function openVariables() {
  let per = state.periode;
  if (!per) { if (!can('paie')) return toast("Aucune période ouverte pour ce mois.", 'warn'); per = state.periode = await api('per:open', state.annee, state.mois); }
  const travail = await api('per:ouverte');
  const editable = can('paie') && !per.Cloturee && !!travail && travail.Id === per.Id;
  const [emps, rubs] = editable ? await Promise.all([api('emp:list'), api('rub:list')]) : [[], []];
  const body = `<p class="muted" style="margin-top:0">Éléments propres à ${MOIS[state.mois - 1]} ${state.annee} : heures supplémentaires, primes exceptionnelles (gains) ou absences, acomptes (retenues). Après toute modification, relancez « Calculer la paie ».</p>
    <h4>Jours travaillés</h4><p class="muted" style="margin-top:0">Pour un employé qui n'a pas travaillé tout le mois, indiquez ses jours travaillés : les rubriques proratisées sont multipliées par jours / 26. Sans saisie, le mois est complet.</p>
    <div id="pl"></div>
    ${editable ? `<div class="inline">${sel('Employé', 'p_emp', emps.map((e) => [e.Id, `${e.Nom} ${e.Prenom}`]), '')}${inp('Jours travaillés (0 à 31)', 'p_j', '', 'number', 'min="0" max="31" step="0.5"')}<button type="button" class="p" id="p_add">Enregistrer</button></div>` : ''}
    <div class="bar" style="margin:14px 0 6px"><h4 style="margin:0">Variables</h4><span class="sp"></span>${editable ? '<button type="button" class="s" id="v_imp">Importer depuis Excel</button>' : ''}</div>
    <div id="vl"></div>
    ${editable ? `<h4>Ajouter</h4><div class="inline">${sel('Employé', 'v_emp', emps.map((e) => [e.Id, `${e.Nom} ${e.Prenom}`]), '')}${sel('Rubrique', 'v_rub', rubs.map((r) => [r.Id, `${r.Libelle} (${r.ModeCalcul === 'HEURES' ? 'en heures' : r.Type === 'GAIN' ? 'gain' : 'retenue'})`]), '')}${inp('Montant (FCFA)', 'v_mt', '', 'number', 'min="0.25" step="any"')}${inp('Commentaire', 'v_com', '')}<button type="button" class="p" id="v_add">Ajouter</button></div>` : (per.Cloturee ? '<p class="muted">Période clôturée : lecture seule.</p>' : '')}`;
  const drawPres = async (root) => {
    const lp = await api('pres:list', per.Id);
    $('#pl', root).innerHTML = lp.length
      ? `<table class="mini"><thead><tr><th>Employé</th><th class="n">Jours travaillés</th><th></th></tr></thead><tbody>${lp.map((x) => `<tr><td>${esc(x.Nom)} ${esc(x.Prenom)}</td><td class="n">${fmt(x.JoursTravailles)}</td><td class="n">${editable ? `<button class="s d" data-delp="${x.EmployeId}">Supprimer</button>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">Aucune saisie : tous les employés sont comptés sur un mois complet.</p>';
    root.querySelectorAll('[data-delp]').forEach((b) => { b.onclick = guard(async () => { await api('pres:delete', Number(b.dataset.delp), per.Id); await drawPres(root); }); });
  };
  const draw = async (root) => {
    const list = await api('var:list', per.Id);
    $('#vl', root).innerHTML = list.length
      ? `<table class="mini"><thead><tr><th>Employé</th><th>Rubrique</th><th class="n">Montant / heures</th><th>Commentaire</th><th></th></tr></thead><tbody>${list.map((v) => `<tr><td>${esc(v.Nom)} ${esc(v.Prenom)}</td><td>${esc(v.Rubrique)}</td><td class="n">${v.ModeCalcul === 'HEURES' ? `${esc(String(Number(v.Quantite)).replace('.', ','))} h` : fmt(v.Montant)}</td><td>${esc(v.Commentaire || '')}</td><td class="n">${editable ? `<button class="s d" data-del="${v.Id}">Supprimer</button>` : ''}</td></tr>`).join('')}</tbody></table>`
      : '<p class="muted">Aucune variable saisie pour ce mois.</p>';
    root.querySelectorAll('[data-del]').forEach((b) => { b.onclick = guard(async () => { await api('var:delete', Number(b.dataset.del), per.Id); await draw(root); }); });
  };
  openModal({ title: 'Variables du mois', wide: true, body, buttons: [cancelBtn], onOpen: (root) => {
    guard(draw)(root); guard(drawPres)(root);
    const addP = $('#p_add', root);
    if (addP) addP.onclick = guard(async () => {
      await api('pres:save', { PeriodeId: per.Id, EmployeId: Number($('[name=p_emp]', root).value), JoursTravailles: Number($('[name=p_j]', root).value) });
      $('[name=p_j]', root).value = ''; await drawPres(root);
    });
    const rsel = $('[name=v_rub]', root);
    if (rsel) {
      const lbl = () => { const r = rubs.find((x) => x.Id === Number(rsel.value)); $('[name=v_mt]', root).previousElementSibling.textContent = r && r.ModeCalcul === 'HEURES' ? `Nombre d'heures (+${String(Number(r.Majoration) || 0).replace('.', ',')} %)` : 'Montant (FCFA)'; };
      rsel.addEventListener('change', lbl); lbl();
    }
    if ($('#v_imp', root)) $('#v_imp', root).onclick = () => openImport('variables', () => guard(openVariables)());
    const add = $('#v_add', root);
    if (add) add.onclick = guard(async () => {
      const val = Number($('[name=v_mt]', root).value);
      const rub = rubs.find((x) => x.Id === Number($('[name=v_rub]', root).value));
      const heures = rub && rub.ModeCalcul === 'HEURES';
      const rs = await api('var:save', { PeriodeId: per.Id, EmployeId: Number($('[name=v_emp]', root).value), RubriqueId: Number($('[name=v_rub]', root).value), Montant: heures ? null : val, Quantite: heures ? val : null, Commentaire: $('[name=v_com]', root).value });
      if (rs && rs.remplace) toast(`Cette rubrique est déjà affectée à l'employé (${rs.remplace.Montant != null ? fmt(rs.remplace.Montant) + ' FCFA' : rs.remplace.Taux + ' %'}${rs.remplace.Pret ? ', prêt échelonné' : ''}) : pour ce mois, la variable la remplace.`);
      $('[name=v_mt]', root).value = ''; $('[name=v_com]', root).value = ''; await draw(root);
    });
  } });
}

// ───────────── Paramètres ─────────────
const KINDS = {
  param: { title: 'Paramètres légaux', cols: [['Code', 'Code'], ['Libelle', 'Libellé'], ['Valeur', 'Valeur', 'n'], ['DateDebut', 'Début', 'd'], ['DateFin', 'Fin', 'd'], ['Source', 'Source'], ['Verifie', 'Vérifié', 'b']],
    fields: [['Code', 'Code', 'text'], ['Libelle', 'Libellé', 'text'], ['Valeur', 'Valeur', 'number'], ['DateDebut', 'Date de début', 'date'], ['DateFin', 'Date de fin (vide = en vigueur)', 'date'], ['Source', 'Source (texte, lien officiel…)', 'text'], ['Verifie', 'Valeur vérifiée auprès de la source officielle', 'check']] },
  ir: { title: "Barème de l'impôt sur le revenu (annuel)", cols: [['TrancheMin', 'De', 'n'], ['TrancheMax', 'À', 'n'], ['Taux', 'Taux %', 'n'], ['DateDebut', 'Début', 'd'], ['DateFin', 'Fin', 'd'], ['Verifie', 'Vérifié', 'b']],
    fields: [['TrancheMin', 'Tranche : de (FCFA / an)', 'number'], ['TrancheMax', 'Tranche : à (vide = sans limite)', 'number'], ['Taux', 'Taux (%)', 'number'], ['DateDebut', 'Date de début', 'date'], ['DateFin', 'Date de fin', 'date'], ['Verifie', 'Barème vérifié auprès de la source officielle', 'check']] },
  trimf: { title: 'Barème TRIMF (revenu annuel)', cols: [['SalaireMin', 'Revenu annuel de', 'n'], ['SalaireMax', 'à', 'n'], ['Montant', 'TRIMF annuelle', 'n'], ['DateDebut', 'Début', 'd'], ['DateFin', 'Fin', 'd'], ['Verifie', 'Vérifié', 'b']],
    fields: [['SalaireMin', 'Revenu annuel : de (FCFA)', 'number'], ['SalaireMax', 'Revenu annuel : à (vide = sans limite)', 'number'], ['Montant', 'TRIMF annuelle (FCFA, retenue par 12e chaque mois)', 'number'], ['DateDebut', 'Date de début', 'date'], ['DateFin', 'Date de fin', 'date'], ['Verifie', 'Barème vérifié auprès de la source officielle', 'check']] },
};
const TABS = [['param', 'Paramètres légaux'], ['ir', 'Barème IR'], ['trimf', 'Barème TRIMF'], ['cat', 'Catégories'], ['classe', 'Classes professionnelles'], ['conv', 'Convention collective'], ['treiz', '13ème mois'], ['ent', 'Entreprise'], ['users', 'Utilisateurs'], ['audit', "Journal d'audit"], ['backup', 'Sauvegarde'], ['diag', 'Diagnostic']];
const TABS_ADMIN = new Set(['users', 'audit', 'backup', 'diag']);

async function pageParams() {
  const tabs = TABS.filter(([id]) => !TABS_ADMIN.has(id) || can('admin'));
  if (!tabs.some(([id]) => id === state.paramTab)) state.paramTab = 'param';
  $('#page').innerHTML = `<div class="tabs">${tabs.map(([id, t]) => `<button data-tab="${id}" class="${state.paramTab === id ? 'on' : ''}">${t}</button>`).join('')}</div><div id="tabc"></div>`;
  document.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { state.paramTab = b.dataset.tab; pageParams(); }; });
  if (KINDS[state.paramTab]) await tabKind(state.paramTab);
  else if (state.paramTab === 'cat' || state.paramTab === 'classe') await tabCategories(state.paramTab);
  else if (state.paramTab === 'ent') await tabEntreprise();
  else if (state.paramTab === 'conv') await tabConvention();
  else if (state.paramTab === 'treiz') await tabTreizieme();
  else if (state.paramTab === 'audit') await tabAudit();
  else if (state.paramTab === 'backup') await tabSauvegarde();
  else if (state.paramTab === 'diag') await tabDiagnostic();
  else await tabUsers();
}

async function tabKind(kind) {
  const def = KINDS[kind];
  const all = await api('params:list');
  const rows = all[kind];
  const cellVal = (r, [k, , t]) => (t === 'n' ? fmt(r[k]) === '' ? '' : (kind !== 'param' || k !== 'Valeur' ? fmt(r[k]) : String(Number(r[k]))) : t === 'd' ? fmtDate(r[k]) : t === 'b' ? (r[k] ? '<span class="badge ok">Oui</span>' : '<span class="badge warn">Non</span>') : esc(r[k] == null ? '' : r[k]));
  const unverified = rows.filter((r) => !r.Verifie && !r.DateFin).length;
  $('#tabc').innerHTML = `${unverified ? `<div class="banner"><b>${unverified} valeur(s) en vigueur non vérifiée(s).</b> Ces valeurs ont été saisies à titre indicatif : contrôlez-les auprès de la DGID, de l'IPRES et de la CSS, puis cochez « vérifié ».</div>` : ''}
    <div class="bar"><h2>${def.title}</h2><span class="sp"></span>${can('export') ? '<button id="fichev" title="Liste des valeurs non vérifiées, avec une colonne pour le visa du comptable">Fiche à faire valider (PDF)</button>' : ''}${can('admin') ? '<button class="p" id="addk">+ Ajouter</button>' : ''}</div>
    <div class="tw"><table><thead><tr>${def.cols.map(([, t, ty]) => `<th class="${ty === 'n' ? 'n' : ''}">${t}</th>`).join('')}<th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr>${def.cols.map((c) => `<td class="${c[2] === 'n' ? 'n' : ''}">${cellVal(r, c)}</td>`).join('')}<td class="n">${can('admin') ? `<button class="s" data-ed="${r.Id}">Modifier</button> <button class="s d" data-rm="${r.Id}">Supprimer</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="${def.cols.length + 1}" class="empty">Aucune ligne.</td></tr>`}</tbody></table></div>`;
  const edit = (r) => {
    const v = r || {};
    openModal({ title: r ? 'Modifier' : 'Ajouter', body: `<form id="kf"><div class="grid two">${def.fields.map(([n, l, t]) => (t === 'check' ? chk(l, n, v[n]) : inp(l, n, v[n] == null ? '' : v[n], t, t === 'number' ? 'step="any"' : ''))).join('')}</div></form>`,
      buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => { const d = formData($('#kf')); d.Id = r ? r.Id : null; await api('params:save', kind, d); toast('Enregistré.'); pageParams(); return true; } }] });
  };
  if ($('#addk')) $('#addk').onclick = () => edit(null);
  if ($('#fichev')) $('#fichev').onclick = guard(async () => { const r = await api('params:aValider'); if (r.saved) toast('PDF enregistré.'); });
  document.querySelectorAll('[data-ed]').forEach((b) => { b.onclick = () => edit(rows.find((r) => r.Id === Number(b.dataset.ed))); });
  document.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = guard(async () => {
    if (!(await confirmBox('Supprimer cette ligne ?', 'Supprimer', 'd'))) return;
    await api('params:delete', kind, Number(b.dataset.rm)); pageParams();
  }); });
}

const TYPE_RUB = { GAIN: 'Gain', RETENUE: 'Retenue', COTIS_SAL: 'Cotisation salariale', COTIS_PAT: 'Cotisation patronale', IMPOT: 'Impôt' };
const MODE_RUB = { FIXE: 'Montant fixe', POURCENTAGE: '% salaire de base', VARIABLE: 'Variable mensuelle', AUTO: 'Automatique', HEURES: 'En heures' };

// ───────────── Rubriques de paie (module autonome) ─────────────
async function pageRubriques() {
  const tabs = [['catalogue', 'Catalogue des rubriques'], ['tableau', 'Montants par agent'], ['affectations', 'Affectations aux employés']];
  $('#page').innerHTML = `<div class="tabs">${tabs.map(([id, t]) => `<button data-rubtab="${id}" class="${state.rubTab === id ? 'on' : ''}">${t}</button>`).join('')}</div><div id="tabc"></div>`;
  document.querySelectorAll('[data-rubtab]').forEach((b) => { b.onclick = () => { state.rubTab = b.dataset.rubtab; guard(pageRubriques)(); }; });
  if (state.rubTab === 'affectations') await tabRubriquesAffectations();
  else if (state.rubTab === 'tableau') await tabRubriquesTableau();
  else await tabRubriquesCatalogue();
}

// ───────────── Montants des rubriques par agent (tableau modifiable, import/export Excel) ─────────────
async function tabRubriquesTableau() {
  const t = await api('emprub:tableau', state.tabDate || null);
  state.tabDate = t.date;
  const write = can('write') && can('paie');
  const utilisees = new Set(); for (const v of Object.values(t.valeurs)) for (const k of Object.keys(v)) utilisees.add(Number(k));
  state.tabCols = state.tabCols || [];
  const cols = t.rubriques.filter((r) => utilisees.has(r.Id) || state.tabCols.includes(r.Id));
  const autres = t.rubriques.filter((r) => !cols.includes(r));
  const modifs = new Map();   // « emp|rub » → valeur saisie
  const val = (e, r) => ((t.valeurs[e.Id] || {})[r.Id]);
  $('#tabc').innerHTML = `<div class="bar"><h2>Montants des rubriques par agent</h2>
      <input id="tb_q" type="search" placeholder="Rechercher un agent…" value="${esc(state.tabQ || '')}">
      <span class="sp"></span>
      <button id="tb_exp">Exporter vers Excel</button>${write ? ' <button id="tb_imp">Importer (Excel/CSV)…</button>' : ''}</div>
    <p class="muted" style="margin-top:0">Montant mensuel affecté à chaque agent (taux pour une rubrique en %). ${write ? "Modifiez les cases puis cliquez sur « Enregistrer » : une case vidée retire la rubrique à l'agent. Pour un grand nombre d'agents : « Exporter vers Excel », modifiez le fichier, puis « Importer »." : ''}</p>
    <div class="bar" style="gap:10px">
      ${inp("Valeurs en vigueur au / date d'effet des modifications", 'tb_date', t.date, 'date')}
      ${write && autres.length ? sel('Ajouter une colonne', 'tb_add', [['', '— rubrique —']].concat(autres.map((r) => [r.Id, `${r.Libelle} (${r.Code})`])), '') : ''}
      <span class="sp"></span>${write ? '<span class="muted" id="tb_etat">Aucune modification en cours</span> <button class="p" id="tb_save">Enregistrer</button>' : ''}</div>
    <div class="tw" style="max-height:62vh;overflow:auto"><table class="grid-saisie"><thead><tr><th style="position:sticky;left:0;background:#F5F8F7;z-index:2">Agent</th>
      ${cols.map((r) => `<th class="n" style="min-width:120px">${esc(r.Libelle)}${r.Pourcentage ? ' (%)' : ''}<br><span class="muted" style="font-weight:400">${esc(r.Code)}${r.Type === 'RETENUE' ? ' · retenue' : ''}</span></th>`).join('')}
      </tr></thead><tbody>
      ${t.employes.map((e) => `<tr data-q="${esc(`${e.Matricule} ${e.Nom} ${e.Prenom}`.toLowerCase())}"><td style="position:sticky;left:0;background:#fff;white-space:nowrap"><b>${esc(e.Nom)}</b> ${esc(e.Prenom)} <span class="muted">${esc(e.Matricule)}</span></td>
        ${cols.map((r) => { const v = val(e, r); return `<td class="n">${write ? `<input class="tb_c" data-e="${e.Id}" data-r="${r.Id}" data-p="${r.Pourcentage ? 1 : 0}" data-v="${v == null ? '' : v}" type="text" inputmode="decimal" value="${v == null ? '' : String(v).replace('.', ',')}" style="width:110px;text-align:right">` : (v == null ? '' : r.Pourcentage ? `${String(v).replace('.', ',')} %` : fmt(v))}</td>`; }).join('')}</tr>`).join('') || `<tr><td class="empty" colspan="${cols.length + 1}">Aucun agent actif.</td></tr>`}
      </tbody></table></div>`;
  const filtre = () => { const q = (state.tabQ || '').trim().toLowerCase(); document.querySelectorAll('tr[data-q]').forEach((tr) => { tr.style.display = !q || tr.dataset.q.includes(q) ? '' : 'none'; }); };
  $('#tb_q').oninput = (ev) => { state.tabQ = ev.target.value; filtre(); }; filtre();
  $('[name=tb_date]').onchange = (ev) => { if (modifs.size && !confirm('Les modifications non enregistrées seront perdues. Continuer ?')) { ev.target.value = t.date; return; } state.tabDate = ev.target.value; guard(tabRubriquesTableau)(); };
  if ($('[name=tb_add]')) $('[name=tb_add]').onchange = (ev) => { if (!ev.target.value) return; state.tabCols.push(Number(ev.target.value)); guard(tabRubriquesTableau)(); };
  $('#tb_exp').onclick = guard(async () => { const r = await api('import:modele', 'tableau'); if (r.saved) toast('Tableau exporté.'); });
  if ($('#tb_imp')) $('#tb_imp').onclick = () => openImport('tableau', () => guard(tabRubriquesTableau)());
  // Saisie libre « 120 000 », « 2,5 » : lue comme un nombre ; une saisie illisible est signalée, jamais prise pour un retrait
  const lireCase = (txt) => { const t = String(txt).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.'); if (t === '') return ''; const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : NaN; };
  const invalides = new Set();
  const etat = () => {
    if (!$('#tb_save')) return;
    $('#tb_save').textContent = modifs.size ? `Enregistrer (${modifs.size})` : 'Enregistrer';
    $('#tb_etat').textContent = invalides.size ? `${invalides.size} case(s) illisible(s), en rouge` : modifs.size ? `${modifs.size} modification(s) non enregistrée(s)` : 'Aucune modification en cours';
  };
  document.querySelectorAll('.tb_c').forEach((c) => {
    c.oninput = () => {
      const k = `${c.dataset.e}|${c.dataset.r}`;
      const v = lireCase(c.value);
      invalides.delete(k);
      if (Number.isNaN(v) || (c.dataset.p === '1' && v > 100)) { invalides.add(k); modifs.delete(k); c.style.background = '#FDE2E1'; }
      else if (String(v) === String(c.dataset.v)) { modifs.delete(k); c.style.background = ''; }
      else { modifs.set(k, v); c.style.background = '#FFF4D6'; }
      etat();
    };
  });
  if ($('#tb_save')) $('#tb_save').onclick = guard(async () => {
    if (invalides.size) { toast('Corrigez les cases en rouge (nombre positif ; taux de 0 à 100).', 'warn'); return; }
    if (!modifs.size) { toast("Aucune modification à enregistrer. Les montants importés sont déjà enregistrés : modifiez une case pour l'enregistrer."); return; }
    const dateEffet = $('[name=tb_date]').value;
    const changements = [...modifs].map(([k, v]) => { const [e, r] = k.split('|').map(Number); return { EmployeId: e, RubriqueId: r, valeur: v === '' ? null : Number(v) }; });
    if (!(await confirmBox(`Enregistrer ${changements.length} modification(s) avec effet au ${fmtDate(dateEffet)} ? Les mois antérieurs gardent les anciens montants.`, 'Enregistrer', 'p'))) return;
    const r = await api('emprub:tableauMaj', { dateEffet, changements });
    toast(`${r.crees} ajout(s), ${r.modifies} modification(s), ${r.retires} retrait(s). Recalculez la paie du mois pour l'appliquer.`);
    if (r.erreurs.length) {
      const nom = (id) => { const e = t.employes.find((x) => x.Id === id); return e ? `${e.Nom} ${e.Prenom}` : id; };
      openModal({ title: 'Modifications refusées', wide: true, body: `<ul class="plain">${r.erreurs.map((x) => `<li><b>${esc(nom(x.EmployeId))}</b> · ${esc(x.rubrique)} : ${esc(x.erreur)}</li>`).join('')}</ul>`, buttons: [{ label: 'Fermer', cls: 'p', onClick: () => true }] });
    }
    await tabRubriquesTableau();
  });
}

// ───────────── Prêts : échéancier, remboursement anticipé, solde ─────────────
async function openEcheancier(id, apres) {
  const d = await api('pret:detail', id);
  const p = d.pret; const ecrit = can('paie');
  const STY = { 'Retenue': 'ok', 'Ce mois': 'warn', 'À venir': '', 'Soldé': 'ok', 'Non retenue': 'warn' };
  openModal({ title: `Échéancier — ${p.Rubrique} · ${p.Nom} ${p.Prenom}`, wide: true,
    body: `<div class="kpis" style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:10px">
        <div><span class="muted">Prêt</span><br><b>${fmt(d.montant)} FCFA</b> sur ${d.duree} mois (dès ${fmtDate(p.DateDebut)})</div>
        <div><span class="muted">Retenu sur les bulletins</span><br><b>${fmt(d.retenu)}</b></div>
        <div><span class="muted">Remboursé directement</span><br><b>${fmt(d.rembourse)}</b></div>
        <div><span class="muted">Reste dû</span><br><b style="font-size:16px">${fmt(d.reste)} FCFA</b></div></div>
      <div class="tw" style="max-height:44vh"><table><thead><tr><th>N°</th><th>Mois</th><th class="n">Échéance</th><th>État</th><th class="n">Reste après</th></tr></thead><tbody>
      ${d.lignes.map((l) => `<tr><td>${l.n}/${d.duree}</td><td>${esc(l.mois)}</td><td class="n">${l.montant ? fmt(l.montant) : '—'}</td><td><span class="badge ${STY[l.statut] || ''}">${esc(l.statut)}</span></td><td class="n">${fmt(l.reste)}</td></tr>`).join('')}
      </tbody></table></div>
      ${d.remboursements.length ? `<h4 style="margin:12px 0 4px">Remboursements directs</h4><table class="mini"><tbody>${d.remboursements.map((x) => `<tr><td>${fmtDate(x.DateOperation)}</td><td>${x.Type === 'SOLDE' ? 'Solde du prêt' : `Remboursement anticipé (${x.Option_ === 'MENSUALITE' ? 'mensualité réduite' : 'durée raccourcie'})`}</td><td class="n">${fmt(x.Montant)}</td><td class="muted">${esc(x.Commentaire || '')}</td><td class="n">${ecrit ? `<button type="button" class="s" data-ranul="${x.Id}">Annuler</button>` : ''}</td></tr>`).join('')}</tbody></table>` : ''}
      <p class="muted" style="margin-bottom:0">Les échéances à venir sont une projection : elles suivent le reste dû. Un mois sans retenue (agent exclu, par exemple) est rattrapé sur la dernière échéance. Mois ouvert : ${esc(d.moisOuvert)}.</p>`,
    buttons: (ecrit && d.reste > 0 ? [
      { label: 'Remboursement anticipé…', onClick: () => { openRemboursement(d, 'ANTICIPE', apres); return false; } },
      { label: 'Solder le prêt…', cls: 'd', onClick: () => { openRemboursement(d, 'SOLDE', apres); return false; } },
    ] : []).concat([{ label: 'Fermer', cls: 'p', onClick: () => true }]),
    onOpen: (root) => {
      root.querySelectorAll('[data-ranul]').forEach((b) => { b.onclick = guard(async () => {
        if (!(await confirmBox('Annuler ce remboursement ? Le reste dû et les échéances seront recalculés.', 'Annuler le remboursement', 'd'))) return;
        await api('pret:annuler', Number(b.dataset.ranul)); toast('Remboursement annulé. Recalculez la paie du mois.'); closeModal(); if (apres) apres(); await openEcheancier(id, apres);
      }); });
    } });
}

function openRemboursement(d, type, apres) {
  const p = d.pret; const solde = type === 'SOLDE';
  openModal({ title: solde ? `Solder le prêt — ${p.Nom} ${p.Prenom}` : `Remboursement anticipé — ${p.Nom} ${p.Prenom}`,
    body: `<form id="rbf" class="grid two" novalidate>
      <p class="muted span2" style="margin:0">L'agent rembourse directement (espèces, virement), hors bulletin. Reste dû : <b>${fmt(d.reste)} FCFA</b>.</p>
      ${solde ? `<p class="span2" style="margin:0">Montant du solde : <b>${fmt(d.reste)} FCFA</b>. Plus aucune retenue ne sera faite sur les bulletins.</p>` : inp('Montant remboursé (FCFA) *', 'montant', '', 'number', 'min="1" step="1"')}
      ${inp("Date de l'opération *", 'date', today(), 'date')}
      ${solde ? '' : sel('Ensuite', 'option', [['DUREE', 'Garder la mensualité : le prêt se termine plus tôt'], ['MENSUALITE', 'Garder la date de fin : les mensualités baissent']], 'DUREE', 'span2')}
      ${inp('Commentaire (n° de reçu…)', 'commentaire', '', 'text', 'maxlength="200"')}
    </form>`,
    buttons: [{ label: 'Annuler', onClick: () => true }, { label: solde ? 'Solder le prêt' : 'Enregistrer le remboursement', cls: solde ? 'd' : 'p', onClick: async () => {
      const f = formData($('#rbf'));
      await api('pret:rembourser', { id: p.Id, type, ...f });
      toast(solde ? 'Prêt soldé. Recalculez la paie du mois.' : 'Remboursement enregistré. Recalculez la paie du mois pour appliquer la nouvelle échéance.');
      if (apres) apres(); await openEcheancier(p.Id, apres); return false; } }] });
}

async function tabRubriquesCatalogue() {
  const [rows, plan] = await Promise.all([api('rub:all'), api('compta:plan')]);
  const yes = (v) => (v ? '<span class="badge ok">Oui</span>' : '<span class="badge">Non</span>');
  const accounts = [['', '— par défaut —']].concat(plan.filter((c) => c.Actif).map((c) => [c.Compte, `${c.Compte} — ${c.Libelle}`]));

  $('#tabc').innerHTML = `<div class="banner" style="background:#DDF5EA;color:#07543F">Définissez ici le <b>catalogue des rubriques</b> (primes, indemnités, retenues) : mode de calcul, soumission indépendante à l'<b>IR</b>, aux <b>cotisations sociales</b> (IPRES/CSS/IPM) et à la <b>CFCE / TRIMF</b>, plafond d'exonération mensuel et compte comptable. Affectez-les ensuite aux employés dans l'onglet « Affectations aux employés » ou depuis leur fiche.</div>
    <div class="bar"><h2>Catalogue des rubriques</h2>
      <input id="rq" type="search" placeholder="Rechercher code ou libellé…" value="${esc(state.rubQ)}">
      <select id="rt"><option value="">Tous les types</option>${Object.entries(TYPE_RUB).map(([k, v]) => `<option value="${k}" ${state.rubType === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <span class="sp"></span>${can('admin') ? '<button class="p" id="addr">+ Nouvelle rubrique</button>' : ''}</div>
    <div class="tw"><table><thead><tr><th>Code</th><th>Libellé</th><th>Type</th><th>Mode</th><th>IR</th><th>Cotis.</th><th>CFCE/TRIMF</th><th class="n">Exo. max.</th><th>Compte</th><th class="n">Ordre</th><th>Statut</th><th></th></tr></thead><tbody id="rtb"></tbody></table></div>`;

  const draw = () => {
    const q = state.rubQ.toLowerCase();
    const list = rows.filter((r) => (!state.rubType || r.Type === state.rubType) && `${r.Code} ${r.Libelle} ${r.CompteComptable || ''}`.toLowerCase().includes(q));
    $('#rtb').innerHTML = list.map((r) => {
      const g = r.Type === 'GAIN';
      const isSys = !!r.EstSysteme;
      return `<tr><td><b>${esc(r.Code)}</b>${isSys ? ' <span class="badge">Système</span>' : ''}</td><td>${esc(r.Libelle)}</td><td>${esc(TYPE_RUB[r.Type] || r.Type)}</td>
        <td>${esc(MODE_RUB[r.ModeCalcul] || r.ModeCalcul || 'Montant fixe')}${r.ModeCalcul === 'POURCENTAGE' && Number(r.TauxDefaut) > 0 ? ` : <b>${esc(String(Number(r.TauxDefaut)).replace('.', ','))} %</b>` : ''}${r.Type === 'RETENUE' ? `<br><span class="muted">${r.BaseRetenue === 'BRUT_IMPOSABLE' ? 'sur brut imposable' : 'sur net après impôt'}${r.Echelonne ? ' · prêt échelonné' : ''}</span>` : (g && r.ProrataJours ? '<br><span class="muted">au prorata des jours travaillés</span>' : '')}</td>
        <td>${g ? yes(r.Imposable) : '—'}</td><td>${g ? yes(r.SoumisCotisation) : '—'}</td><td>${g ? yes(r.SoumisCfceTrimf) : '—'}</td>
        <td class="n">${g && Number(r.PlafondExoneration) > 0 ? fmt(r.PlafondExoneration) : ''}</td>
        <td>${esc(r.CompteComptable || '')}</td><td class="n">${r.Ordre}</td>
        <td>${isSys ? '<span class="badge ok">Actif</span>' : (r.Actif ? '<span class="badge ok">Actif</span>' : '<span class="badge err">Inactif</span>')}</td>
        <td class="n">${can('admin') ? `<button class="s" data-er="${r.Id}">Modifier</button>` : ''}</td></tr>`;
    }).join('') || '<tr><td colspan="12" class="empty">Aucune rubrique pour ces critères.</td></tr>';
    document.querySelectorAll('[data-er]').forEach((bt) => { bt.onclick = () => edit(rows.find((r) => r.Id === Number(bt.dataset.er))); });
  };

  const edit = (r) => {
    const v = r || { Type: 'GAIN', ModeCalcul: 'FIXE', BaseRetenue: 'NET_APRES_IMPOT', Echelonne: false, ProrataJours: true, Imposable: true, SoumisCotisation: true, SoumisCfceTrimf: true, Ordre: 100, CompteComptable: '', EstSysteme: false, Actif: true };
    const isSys = !!(r && v.EstSysteme);
    openModal({
      title: r ? `Rubrique ${v.Code}` : 'Nouvelle rubrique', wide: true,
      body: `<form id="rf"><div class="grid two">
        ${r ? `<label class="f"><span>Code</span><input value="${esc(v.Code)}" disabled></label>` : inp('Code * (ex. SURSALAIRE)', 'Code', '', 'text', 'required maxlength="30" style="text-transform:uppercase"')}
        ${inp('Libellé *', 'Libelle', v.Libelle || '', 'text', 'required maxlength="100"')}
        ${r ? `<label class="f"><span>Type</span><input value="${esc(TYPE_RUB[v.Type] || v.Type)}" disabled></label>` : sel('Type', 'Type', [['GAIN', 'Gain (prime, indemnité…)'], ['RETENUE', 'Retenue (acompte, prêt…)']], v.Type)}
        ${isSys ? `<label class="f"><span>Mode de calcul</span><input value="${esc(MODE_RUB[v.ModeCalcul] || v.ModeCalcul)}" disabled></label>` : sel('Mode de calcul', 'ModeCalcul', [['FIXE', 'Montant fixe mensuel'], ['POURCENTAGE', 'Pourcentage du salaire de base'], ['VARIABLE', 'Variable (saisie mensuelle)'], ['HEURES', 'En heures (heures supplémentaires)']], v.ModeCalcul || 'FIXE')}
        <div id="rtx" class="span2" style="${v.ModeCalcul === 'POURCENTAGE' && !isSys ? '' : 'display:none'}">${inp('Taux (% du salaire de base)', 'TauxDefaut', v.TauxDefaut == null ? '' : Number(v.TauxDefaut), 'number', 'min="0.01" max="100" step="any"')}
          <p class="muted" style="margin:4px 0 0">Montant = salaire de base × taux. Ce taux est repris à chaque affectation de la rubrique à un agent ; il reste modifiable agent par agent (Rubriques de paie &gt; Affectations, fiche de l'employé ou « Montants par agent »).</p></div>
        <div id="rmaj" class="span2" style="${v.ModeCalcul === 'HEURES' && !isSys ? '' : 'display:none'}">${inp('Majoration (%) : montant = heures × taux horaire × (1 + majoration)', 'Majoration', v.Majoration == null ? '' : v.Majoration, 'number', 'min="0" max="300" step="any"')}
          <p class="muted" style="margin:4px 0 0">Taux horaire = salaire de base ÷ heures mensuelles du contrat (173,33 h). Vérifiez les majorations avec votre convention collective.</p></div>
        ${sel('Compte comptable', 'CompteComptable', accounts, v.CompteComptable || '')}
        ${inp("Ordre d'affichage", 'Ordre', v.Ordre, 'number', 'min="0" max="9999"')}
        <div id="rgain" class="grid two span2" style="${v.Type === 'GAIN' && !isSys ? '' : 'display:none'}">
          ${chk("Soumise à l'IR (Imposable)", 'Imposable', v.Imposable)}
          ${chk('Soumise aux cotisations (IPRES / CSS / IPM)', 'SoumisCotisation', v.SoumisCotisation !== undefined ? v.SoumisCotisation : v.Imposable)}
          ${chk('Soumise à la CFCE et à la TRIMF', 'SoumisCfceTrimf', v.SoumisCfceTrimf !== undefined ? v.SoumisCfceTrimf : v.Imposable)}
          ${chk('Proratisée selon les jours travaillés (montant × jours travaillés / 26)', 'ProrataJours', v.ProrataJours)}
          ${inp("Plafond d'exonération mensuel (FCFA, vide = aucun)", 'PlafondExoneration', Number(v.PlafondExoneration) > 0 ? v.PlafondExoneration : '', 'number', 'min="0" step="1"')}
        </div>
        <div id="rret" class="grid two span2" style="${v.Type === 'RETENUE' && !isSys ? '' : 'display:none'}">
          ${sel('La retenue est appliquée sur…', 'BaseRetenue', [['NET_APRES_IMPOT', 'le net après impôt (déduite du net à payer)'], ['BRUT_IMPOSABLE', 'le brut imposable (réduit la base de calcul de l\'IR)']], v.BaseRetenue || 'NET_APRES_IMPOT')}
          ${chk('Remboursement échelonné (prêt) : montant total + durée en mois', 'Echelonne', v.Echelonne)}
        </div>
        ${!isSys && r ? chk('Rubrique active', 'Actif', v.Actif) : ''}
        ${isSys ? '<p class="muted span2">Rubrique système utilisée par le moteur de calcul : seuls le libellé, l\'ordre et le compte comptable sont modifiables.</p>' : ''}
      </div></form>`,
      buttons: [{ label: 'Annuler', onClick: () => true }, {
        label: 'Enregistrer', cls: 'p', onClick: async () => {
          const f = $('#rf'); if (!f.reportValidity()) return false;
          const d = formData(f); d.Id = r ? r.Id : null; if (!r) d.Actif = true;
          await api('rub:save', d); toast('Rubrique enregistrée.'); pageRubriques(); return true;
        },
      }],
      onOpen: (root) => {
        const typeSel = $('[name=Type]', root);
        if (typeSel) typeSel.addEventListener('change', () => { $('#rgain', root).style.display = typeSel.value === 'GAIN' ? '' : 'none'; $('#rret', root).style.display = typeSel.value === 'RETENUE' ? '' : 'none'; });
        const modeSel = $('[name=ModeCalcul]', root);
        // champ masqué = désactivé (sinon une valeur invalide cachée bloquerait l'enregistrement)
        const syncTx = () => { const on = !!modeSel && modeSel.value === 'POURCENTAGE'; $('#rtx', root).style.display = on ? '' : 'none'; $('[name=TauxDefaut]', root).disabled = !on; };
        syncTx();
        if (modeSel) modeSel.addEventListener('change', () => { $('#rmaj', root).style.display = modeSel.value === 'HEURES' ? '' : 'none'; syncTx(); });
      },
    });
  };

  $('#rq').oninput = () => { state.rubQ = $('#rq').value; draw(); };
  $('#rt').onchange = () => { state.rubType = $('#rt').value; draw(); };
  if ($('#addr')) $('#addr').onclick = () => edit(null);
  draw();
}

async function tabRubriquesAffectations() {
  const [emps, rubs, rows] = await Promise.all([
    api('emp:list'),
    api('rub:list'),
    api('emprub:list', { employeId: state.rubEmp || null, rubriqueId: state.rubRub || null, actifOnly: state.rubActifOnly }),
  ]);
  const write = can('write');
  const tday = today();

  $('#tabc').innerHTML = `<div class="bar"><h2>Affectations aux employés</h2>
      <select id="re_f"><option value="">Tous les employés</option>${emps.map((e) => `<option value="${e.Id}" ${String(state.rubEmp) === String(e.Id) ? 'selected' : ''}>${esc(e.Nom)} ${esc(e.Prenom)} (${esc(e.Matricule)})</option>`).join('')}</select>
      <select id="rr_f"><option value="">Toutes les rubriques</option>${rubs.map((r) => `<option value="${r.Id}" ${String(state.rubRub) === String(r.Id) ? 'selected' : ''}>${esc(r.Libelle)} (${esc(r.Code)})</option>`).join('')}</select>
      <select id="ra_f"><option value="1" ${state.rubActifOnly ? 'selected' : ''}>Actives uniquement</option><option value="0" ${!state.rubActifOnly ? 'selected' : ''}>Tout l'historique</option></select>
      <span class="sp"></span>${write && can('paie') ? '<button id="impaff">Importer (Excel/CSV)…</button> ' : ''}${write ? '<button class="p" id="addaff">+ Affecter une rubrique</button>' : ''}</div>
    <p class="muted" style="margin-top:0">Les affectations actives sur la période sont reprises automatiquement lors du calcul mensuel. Clôturez une affectation avec une date de fin pour conserver l'historique.</p>
    <div class="tw"><table><thead><tr><th>Employé</th><th>Rubrique</th><th>Mode</th><th class="n">Valeur</th><th>Du</th><th>Au</th><th>Commentaire</th><th></th></tr></thead><tbody>
      ${rows.map((r) => {
        const closed = r.DateFin && r.DateFin < tday;
        const ancAuto = r.RubriqueCode === 'PRIME_ANC' && !rubs.some((x) => x.Code === 'PRIME_ANC');
        const val = r.MontantPret > 0 ? `${fmt(r.MontantPret)} FCFA sur ${r.DureeMois} mois<br><span class="muted">${fmt(r.Montant)} FCFA / mois · reste ${fmt(Math.max(0, r.MontantPret - (r.Rembourse || 0)))}</span>` : (r.ModeCalcul === 'POURCENTAGE' ? `${esc(String(r.Taux).replace('.', ','))} %` : `${fmt(r.Montant)} FCFA`);
        return `<tr><td><b>${esc(r.Nom)}</b> ${esc(r.Prenom)} <span class="muted">${esc(r.Matricule)}</span></td>
          <td>${esc(r.Rubrique)} <span class="muted">${esc(r.RubriqueCode)}</span>${r.Type === 'RETENUE' ? ' <span class="badge warn">Retenue</span>' : ''}${ancAuto && !closed ? ' <span class="badge warn">Ignorée : calcul automatique</span>' : ''}</td>
          <td>${esc(MODE_RUB[r.ModeCalcul] || r.ModeCalcul)}</td>
          <td class="n"><b>${val}</b></td>
          <td>${fmtDate(r.DateDebut)}</td>
          <td>${r.DateFin ? `${fmtDate(r.DateFin)}${closed ? ' <span class="badge">Clôturée</span>' : ''}` : '<span class="badge ok">En cours</span>'}</td>
          <td class="muted">${esc(r.Commentaire || '')}</td>
          <td class="n">${r.MontantPret > 0 ? `<button class="s" data-ech="${r.Id}">Échéancier</button> ` : ''}${write ? `${ancAuto ? '' : `<button class="s" data-eaf="${r.Id}">Modifier</button> `}${!closed ? `<button class="s" data-caf="${r.Id}">Clôturer</button> ` : ''}<button class="s d" data-daf="${r.Id}">Supprimer</button>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="8" class="empty">Aucune affectation pour ces critères.</td></tr>'}</tbody></table></div>`;

  const openAff = (r) => {
    const v = r || { EmployeId: state.rubEmp || (emps[0] ? emps[0].Id : ''), RubriqueId: state.rubRub || (rubs[0] ? rubs[0].Id : ''), Montant: '', Taux: '', DateDebut: today(), DateFin: '', Commentaire: '' };
    openModal({
      title: r ? "Modifier l'affectation" : 'Affecter une rubrique à un employé', wide: true,
      body: `<form id="afff"><div class="grid two">
        ${sel('Employé *', 'EmployeId', emps.map((e) => [e.Id, `${e.Nom} ${e.Prenom} (${e.Matricule})`]), v.EmployeId)}
        ${sel('Rubrique *', 'RubriqueId', rubs.map((x) => [x.Id, `${x.Libelle} — ${MODE_RUB[x.ModeCalcul] || x.ModeCalcul}`]), v.RubriqueId)}
        <div id="aff_mt">${inp('Montant mensuel (FCFA) *', 'Montant', v.Montant != null ? v.Montant : '', 'number', 'min="1" step="1"')}</div>
        <div id="aff_pret" class="grid two span2" style="display:none">
          ${inp('Montant du prêt (FCFA) *', 'MontantPret', v.MontantPret != null ? v.MontantPret : '', 'number', 'min="1" step="1"')}
          ${inp('Durée de remboursement (mois) *', 'DureeMois', v.DureeMois != null ? v.DureeMois : '', 'number', 'min="1" max="120" step="1"')}
          <p class="muted span2" id="aff_pret_info" style="margin:0"></p>
        </div>
        <div id="aff_tx">${inp('Taux (% du salaire de base) *', 'Taux', v.Taux != null ? v.Taux : '', 'number', 'min="0.01" max="100" step="0.01"')}</div>
        ${inp('Date de début *', 'DateDebut', v.DateDebut, 'date', 'required')}
        ${inp('Date de fin (vide = en cours)', 'DateFin', v.DateFin || '', 'date')}
        ${inp('Commentaire', 'Commentaire', v.Commentaire || '', 'text', 'maxlength="200"', 'span2')}
      </div></form>`,
      buttons: [{ label: 'Annuler', onClick: () => true }, {
        label: 'Enregistrer', cls: 'p', onClick: async () => {
          const f = $('#afff'); if (!f.reportValidity()) return false;
          const d = formData(f); d.Id = r ? r.Id : null;
          await api('emprub:save', d); toast('Affectation enregistrée.'); tabRubriquesAffectations(); return true;
        },
      }],
      onOpen: (root) => {
        const sync = () => {
          const cur = rubs.find((x) => String(x.Id) === $('[name=RubriqueId]', root).value);
          const isPct = cur && cur.ModeCalcul === 'POURCENTAGE';
          const isPret = !!(cur && cur.Echelonne && cur.Type === 'RETENUE');
          $('#aff_mt', root).style.display = isPct || isPret ? 'none' : '';
          $('#aff_tx', root).style.display = isPct ? '' : 'none';
          $('#aff_pret', root).style.display = isPret ? '' : 'none';
          $('[name=Montant]', root).required = !isPct && !isPret;
          $('[name=Taux]', root).required = !!isPct;
          // nouvelle affectation : taux de la rubrique proposé (modifiable)
          if (isPct && !r && Number(cur.TauxDefaut) > 0) $('[name=Taux]', root).value = Number(cur.TauxDefaut);
          $('[name=MontantPret]', root).required = isPret;
          $('[name=DureeMois]', root).required = isPret;
          const info = () => {
            const mt = Number($('[name=MontantPret]', root).value); const du = Number($('[name=DureeMois]', root).value);
            $('#aff_pret_info', root).textContent = mt > 0 && du > 0 ? `Mensualité : ${fmt(Math.floor(mt / du))} FCFA pendant ${du} mois (dernier mois : ${fmt(mt - Math.floor(mt / du) * (du - 1))} FCFA). Déduite chaque mois à partir du mois de la date de début ; la date de fin est calculée automatiquement.` : '';
          };
          $('[name=MontantPret]', root).oninput = info; $('[name=DureeMois]', root).oninput = info; info();
        };
        $('[name=RubriqueId]', root).addEventListener('change', sync);
        sync();
      },
    });
  };

  $('#re_f').onchange = () => { state.rubEmp = $('#re_f').value; guard(tabRubriquesAffectations)(); };
  $('#rr_f').onchange = () => { state.rubRub = $('#rr_f').value; guard(tabRubriquesAffectations)(); };
  $('#ra_f').onchange = () => { state.rubActifOnly = $('#ra_f').value === '1'; guard(tabRubriquesAffectations)(); };
  if ($('#addaff')) $('#addaff').onclick = () => openAff(null);
  if ($('#impaff')) $('#impaff').onclick = () => openImport('affectations', () => guard(tabRubriquesAffectations)());
  document.querySelectorAll('[data-eaf]').forEach((b) => { b.onclick = () => openAff(rows.find((x) => x.Id === Number(b.dataset.eaf))); });
  document.querySelectorAll('[data-ech]').forEach((b) => { b.onclick = guard(() => openEcheancier(Number(b.dataset.ech), () => guard(tabRubriquesAffectations)())); });
  document.querySelectorAll('[data-caf]').forEach((b) => {
    b.onclick = () => {
      const r = rows.find((x) => x.Id === Number(b.dataset.caf));
      openModal({
        title: `Clôturer — ${r.Rubrique}`,
        body: `<form id="caf"><p class="muted" style="margin-top:0">Définissez la date de fin d'application pour <b>${esc(r.Nom)} ${esc(r.Prenom)}</b>. L'historique sera conservé.</p>${inp('Date de fin *', 'fin', today(), 'date', 'required')}</form>`,
        buttons: [{ label: 'Annuler', onClick: () => true }, {
          label: 'Clôturer', cls: 'p', onClick: async () => {
            const f = $('#caf'); if (!f.reportValidity()) return false;
            await api('emprub:close', r.Id, f.fin.value); toast('Affectation clôturée.'); tabRubriquesAffectations(); return true;
          },
        }],
      });
    };
  });
  document.querySelectorAll('[data-daf]').forEach((b) => {
    b.onclick = guard(async () => {
      if (!(await confirmBox('Supprimer définitivement cette affectation ?', 'Supprimer', 'd'))) return;
      await api('emprub:delete', Number(b.dataset.daf)); toast('Affectation supprimée.'); await tabRubriquesAffectations();
    });
  });
}

async function tabEntreprise() {
  const e = await api('ent:get'); const ro = !can('admin');
  $('#tabc').innerHTML = `<div class="panel"><h3 style="margin-top:0">Entreprise (en-tête des bulletins)</h3><form id="entf"><fieldset ${ro ? 'disabled' : ''}><div class="grid two">
    ${inp("Raison sociale *", 'Nom', e.Nom, 'text', 'required', 'span2')}${inp('Adresse', 'Adresse', e.Adresse || '', 'text', '', 'span2')}${inp('Ville', 'Ville', e.Ville || '')}${inp('Téléphone', 'Telephone', e.Telephone || '')}
    ${inp('NINEA', 'NINEA', e.NINEA || '')}${inp('N° employeur IPRES', 'NumeroIPRES', e.NumeroIPRES || '')}${inp('N° employeur CSS', 'NumeroCSS', e.NumeroCSS || '')}</div></fieldset>
    ${ro ? '' : '<p><button class="p" type="submit">Enregistrer</button></p>'}</form></div>`;
  $('#entf').onsubmit = guard(async (ev) => { ev.preventDefault(); await api('ent:save', formData(ev.target)); toast('Entreprise enregistrée.'); });
}

// ───────────── 13ème mois ─────────────
async function tabTreizieme() {
  const d = await api('treiz:detail'); const ro = !can('admin');
  const c = d.config || { actif: false, mois: 12, mode: 'RUBRIQUES', montant: null, rubriques: ['SALBASE', 'PRIME_ANC'], prorata: false };
  $('#tabc').innerHTML = `<div class="bar"><h2>13ème mois</h2></div>
    <p class="muted" style="margin:0 0 12px">Le 13ème mois est versé avec la paie du mois choisi. Il s'ajoute au brut et au brut imposable de ce mois (IR, TRIMF et cotisations calculés en conséquence).</p>
    <section class="dcard"><form id="trf" novalidate><fieldset ${ro ? 'disabled' : ''}>
      <div class="grid two">
        ${chk('Verser un 13ème mois', 'actif', c.actif)}
        ${sel('Mois de versement', 'mois', MOIS.map((m, i) => [i + 1, m]), c.mois)}
        ${sel('Montant', 'mode', [['RUBRIQUES', "Somme des rubriques affectées à l'agent (cochées ci-dessous)"], ['FORFAIT', 'Montant forfaitaire, le même pour tous']], c.mode, 'span2')}
      </div>
      <div id="tr_rub" style="margin-top:10px"><div class="muted" style="margin-bottom:6px">Rubriques qui composent le 13ème mois (montants du mois de versement, salaire de base du contrat sans retenue d'absence) :</div>
        <div class="grid two">${d.rubriques.map((r) => `<label class="f chk"><input type="checkbox" class="tr_r" value="${esc(r.Code)}" ${c.rubriques.includes(r.Code) ? 'checked' : ''}> <span>${esc(r.Libelle)} <span class="muted">(${esc(r.Code)})</span></span></label>`).join('')}</div></div>
      <div id="tr_mt" class="grid two" style="margin-top:10px">${inp('Montant forfaitaire (FCFA)', 'montant', c.montant != null ? c.montant : '', 'number', 'min="1" step="1"')}</div>
      <div style="margin-top:10px">${chk("Au prorata du temps de présence dans l'année (agents embauchés en cours d'année)", 'prorata', c.prorata)}</div>
      <p class="muted" style="margin:10px 0 0"><b>Forfait propre à un agent :</b> affectez-lui la rubrique « 13ème mois » avec le montant voulu (fiche employé, Rubriques de paie, ou Variables du mois de versement). Ce montant remplace le calcul ci-dessus pour cet agent. Hors du mois de versement, la rubrique n'est jamais payée.</p>
      ${ro ? '' : '<p style="margin:12px 0 0"><button class="p" type="submit">Enregistrer</button></p>'}
    </fieldset></form></section>`;
  const f = $('#trf');
  // Le champ masqué est désactivé : un contrôle invalide caché bloquait l'enregistrement sans aucun message
  const sync = () => { const forfait = f.mode.value === 'FORFAIT'; $('#tr_rub').style.display = forfait ? 'none' : ''; $('#tr_mt').style.display = forfait ? '' : 'none'; f.montant.disabled = !forfait; };
  f.mode.onchange = sync; sync();
  f.onsubmit = guard(async (ev) => {
    ev.preventDefault();
    const v = formData(f); v.rubriques = [...f.querySelectorAll('.tr_r:checked')].map((x) => x.value);
    await api('treiz:save', v);
    const lib = v.rubriques.map((c) => (d.rubriques.find((r) => r.Code === c) || {}).Libelle || c).join(' + ');
    toast(`13ème mois enregistré${v.mode === 'FORFAIT' ? ' (forfait)' : ` : ${lib}`}. Recalculez la paie du mois de versement.`); tabTreizieme();
  });
}

// ───────────── Convention collective ─────────────
async function tabConvention() {
  const [d, travail] = await Promise.all([api('conv:detail'), api('per:ouverte').catch(() => null)]); const ro = !can('admin');
  // Date d'effet proposée : 1er jour de la période de paie ouverte, pour que le changement s'applique à la paie en cours
  const effet = travail ? `${travail.Annee}-${String(travail.Mois).padStart(2, '0')}-01` : `${today().slice(0, 7)}-01`;
  const aideEffet = travail ? `Pour s'appliquer à la paie de ${MOIS[travail.Mois - 1]} ${travail.Annee} (période ouverte), la date d'effet doit être au plus tard le ${fmtDate(effet)}. Une date postérieure ne s'appliquera qu'aux mois suivants.` : '';
  const conv = d.conventions.find((c) => c.Code === d.conventionCode);
  const auj = today();
  const enCours = (r) => fmtIso(r.DateDebut) <= auj && (!r.DateFin || fmtIso(r.DateFin) >= auj);
  const regles = Object.keys(d.types).map((t) => ({ type: t, versions: d.regles.filter((r) => r.Type === t) }));
  const dates = [...new Set(d.grilles.map((g) => fmtIso(g.DateDebut)))].sort().reverse();
  const anc = (d.regles.find((r) => r.Type === 'ANCIENNETE' && enCours(r)) || {}).Valeur;
  const grilleCourante = d.grilles.filter(enCours);
  const ex = [2, 3, 5, 7, 8, 10, 15, 20, 25, 30];
  $('#tabc').innerHTML = `<div class="bar"><h2>Convention collective</h2></div>
    <p class="muted" style="margin:0 0 12px">La convention de votre secteur fixe la grille des salaires minimums par catégorie et plusieurs règles de calcul (prime d'ancienneté, congés, indemnités de fin de contrat). Chaque règle est datée : une révision ne modifie pas les mois déjà calculés.</p>
    <section class="dcard"><form id="convf"><fieldset ${ro ? 'disabled' : ''}><div class="grid two">
      ${sel("Secteur d'activité / convention appliquée", 'conventionCode', [['', '— Aucune (règles saisies à la main)']].concat(d.conventions.map((c) => [c.Code, `${c.Libelle}${c.Secteur ? ` — ${c.Secteur}` : ''}`])), d.conventionCode || '', 'span2')}
      ${chk("Calculer automatiquement la prime d'ancienneté selon la convention", 'primeAncienneteAuto', d.primeAncienneteAuto)}
      ${sel("Base de calcul de la prime d'ancienneté (toutes périodes)", 'primeAncienneteBase', [['SALAIRE_BASE', "Salaire de base de l'employé (contrat)"], ['GRILLE', 'Salaire de la grille de sa catégorie (minimum conventionnel)']], d.primeAncienneteBase || ((d.regles.find((r) => r.Type === 'ANCIENNETE') || {}).Valeur || {}).base || 'GRILLE')}
      </div>${conv && conv.Reference ? `<p class="muted" style="margin:6px 0 0">Référence : ${esc(conv.Reference)}</p>` : ''}
      <p class="muted" style="margin:6px 0 0">Calcul automatique : la prime (base choisie × taux de la convention selon l'ancienneté) est ajoutée à chaque bulletin, à partir de la date d'ancienneté de l'employé (ou de sa date d'embauche). Une prime d'ancienneté saisie à la main est alors ignorée. Après un changement, recalculez la paie du mois ouvert.</p>
      ${ro ? '' : '<p style="margin:10px 0 0"><button class="p" type="submit">Enregistrer</button></p>'}</fieldset></form></section>
    ${!conv ? '' : `
    <div class="bar" style="margin-top:16px"><h2 style="font-size:15px">Règles de la convention</h2></div>
    <div class="tw"><table><thead><tr><th style="width:170px">Règle</th><th>En vigueur</th><th>Depuis</th><th>Contrôle</th><th></th></tr></thead><tbody>
    ${regles.map(({ type, versions }) => { const r = versions.find(enCours) || versions[0];
      return `<tr><td><b>${esc(d.types[type])}</b></td><td class="wrap">${r ? `${esc(r.Resume)}${r.Source ? `<div class="muted" style="font-size:12px;margin-top:3px">Source : ${esc(r.Source)}</div>` : ''}` : '<span class="muted">Non définie</span>'}</td>
      <td style="white-space:nowrap">${r ? fmtDate(r.DateDebut) : ''}</td>
      <td style="white-space:nowrap">${r ? (r.Verifie ? '<span class="badge ok">Vérifiée</span>' : '<span class="badge warn">À vérifier</span>') : ''}</td>
      <td class="n"><div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">${ro ? '' : `${r ? `<button class="s" data-verif="${r.Id}" data-v="${r.Verifie ? 0 : 1}">${r.Verifie ? 'Annuler la vérif.' : 'Marquer vérifiée'}</button>` : ''}<button class="s" data-regle="${type}">Nouvelle version…</button>`}
      ${versions.length > 1 ? `<button class="s" data-hist="${type}">Historique (${versions.length})</button>` : ''}</div></td></tr>`; }).join('')}
    </tbody></table></div>
    ${anc ? `<div class="bar" style="margin-top:16px"><h2 style="font-size:15px">Taux de prime d'ancienneté en vigueur</h2></div>
    <div class="tw"><table><thead><tr><th>Ancienneté</th>${ex.map((a) => `<th class="n">${a} ans</th>`).join('')}</tr></thead><tbody>
      <tr><td>Taux</td>${ex.map((a) => `<td class="n">${String(tauxAnc(anc, a)).replace('.', ',')} %</td>`).join('')}</tr></tbody></table></div>` : ''}
    <div class="bar" style="margin-top:16px"><h2 style="font-size:15px">Grille des salaires</h2><span class="muted">${grilleCourante.length ? `en vigueur depuis le ${fmtDate(grilleCourante[0].DateDebut)}` : ''}</span><span class="sp"></span>
      ${dates.length > 1 ? sel('', 'gdate', dates.map((x, i) => [x, `Grille du ${fmtDate(x)}${i ? '' : ' (la plus récente)'}`]), dates[0]) : ''}
      ${ro || dates.length < 2 ? '' : '<button class="d" id="gdel">Supprimer cette grille</button>'}${ro ? '' : '<button class="p" id="gnew">Nouvelle grille…</button>'}</div>
    <div class="tw" id="gtab"></div>`}`;
  const tableGrille = (date) => {
    const lignes = d.grilles.filter((g) => fmtIso(g.DateDebut) === date);
    $('#gtab').innerHTML = `<table><thead><tr><th>Catégorie</th><th>Libellé</th><th class="n">Salaire minimum (FCFA)</th>${anc ? '<th class="n">Prime à 10 ans</th>' : ''}<th>Source</th></tr></thead><tbody>
      ${lignes.map((g) => `<tr><td>${esc(g.CategorieCode)}</td><td>${esc(g.Libelle || '')}</td><td class="n">${fmt2(g.Montant)}</td>${anc ? `<td class="n">${fmt(g.Montant * tauxAnc(anc, 10) / 100)}</td>` : ''}<td class="muted">${esc(g.Source || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Aucune grille saisie.</td></tr>'}</tbody></table>`;
  };
  if (conv) {
    tableGrille(dates[0] || '');
    if ($('[name=gdate]')) $('[name=gdate]').onchange = (ev) => { tableGrille(ev.target.value); if ($('#gdel')) $('#gdel').hidden = ev.target.value !== dates[0]; };
  }
  if ($('#gdel')) $('#gdel').onclick = guard(async () => {
    if (!(await confirmBox(`Supprimer la grille du ${fmtDate(dates[0])} ? La grille du ${fmtDate(dates[1])} redeviendra celle en vigueur. Recalculez ensuite les mois ouverts.`, 'Supprimer', 'd'))) return;
    await api('conv:grilleSuppr', { dateDebut: dates[0] }); toast('Grille supprimée.'); tabConvention();
  });
  $('#convf').onsubmit = guard(async (ev) => { ev.preventDefault(); await api('conv:choisir', formData(ev.target)); toast('Convention enregistrée.'); tabConvention(); });
  document.querySelectorAll('[data-verif]').forEach((b) => { b.onclick = guard(async () => { await api('conv:verifier', b.dataset.verif, b.dataset.v === '1'); tabConvention(); }); });
  document.querySelectorAll('[data-hist]').forEach((b) => { b.onclick = () => {
    const v = d.regles.filter((r) => r.Type === b.dataset.hist);
    openModal({ title: `Historique — ${d.types[b.dataset.hist]}`, wide: true, body: `<div class="tw"><table><thead><tr><th>Du</th><th>Au</th><th>Règle</th><th>Source</th></tr></thead><tbody>
      ${v.map((r) => `<tr><td style="white-space:nowrap">${fmtDate(r.DateDebut)}</td><td style="white-space:nowrap">${r.DateFin ? fmtDate(r.DateFin) : 'en cours'}</td><td class="wrap">${esc(r.Resume)}</td><td class="wrap muted">${esc(r.Source || '')}</td></tr>`).join('')}</tbody></table></div>`,
      buttons: (ro ? [] : [{ label: 'Supprimer la version la plus récente', cls: 'd', onClick: async () => {
        if (!(await confirmBox(`Supprimer la version du ${fmtDate(v[0].DateDebut)} ? La version précédente redeviendra celle en vigueur.`, 'Supprimer', 'd'))) return false;
        await api('conv:regleSuppr', v[0].Id); toast('Version supprimée.'); tabConvention(); return true; } }]).concat([{ label: 'Fermer', cls: 'p', onClick: () => true }]) });
  }; });
  document.querySelectorAll('[data-regle]').forEach((b) => { b.onclick = () => {
    const type = b.dataset.regle; const r = d.regles.find((x) => x.Type === type && enCours(x)) || d.regles.find((x) => x.Type === type);
    openModal({ title: `Nouvelle version — ${d.types[type]}`, wide: true,
      body: `<p class="muted">La version en vigueur s'arrêtera la veille de la date d'effet. Les mois déjà calculés ne sont pas modifiés. Format : JSON (reprenez la version actuelle et changez les valeurs).</p>
        <form id="rgf" class="grid two">${inp("Date d'effet *", 'dateDebut', effet, 'date', 'required')}${inp('Source (texte, avenant, article)', 'source', '')}
        ${aideEffet ? `<p class="muted span2" style="margin:-4px 0 0">${aideEffet}</p>` : ''}
        ${type === 'ANCIENNETE' ? `<p class="muted span2" style="margin:0">La base de calcul (salaire de base ou grille) se règle en haut de l'écran, pour toutes les périodes.</p>` : ''}
        <label class="f span2"><span>Règle</span><textarea name="valeur" rows="10" style="font-family:monospace;font-size:12px">${esc(JSON.stringify(r ? r.Valeur : {}, null, 2))}</textarea></label></form>`,
      buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => {
        const f = formData($('#rgf'));
        await api('conv:regle', { type, ...f }); toast('Règle enregistrée (à vérifier).'); tabConvention(); return true; } }] });
  }; });
  if ($('#gnew')) $('#gnew').onclick = () => {
    const cur = new Map(grilleCourante.map((g) => [g.CategorieCode, g]));
    const codes = [...new Set(d.grilles.map((g) => g.CategorieCode))].sort();
    openModal({ title: 'Nouvelle grille des salaires', wide: true,
      body: `<p class="muted">Saisissez les nouveaux salaires minimums. La grille actuelle reste appliquée aux mois antérieurs à la date d'effet : pour qu'une paie utilise la nouvelle grille, la date d'effet doit être au plus tard le dernier jour de ce mois (ex. 01/11/2026 pour la paie de novembre 2026), puis recalculez la paie.</p>
        <form id="gnf"><div class="grid two">${inp("Date d'effet *", 'dateDebut', effet, 'date', 'required')}${inp('Source (accord, avenant)', 'source', '')}
        ${aideEffet ? `<p class="muted span2" style="margin:-4px 0 0">${aideEffet}</p>` : ''}</div>
        <div class="tw" style="max-height:50vh"><table><thead><tr><th>Catégorie</th><th class="n">Actuel</th><th class="n">Nouveau montant</th></tr></thead><tbody>
        ${codes.map((c) => `<tr><td>${esc(c)} <span class="muted">${esc((cur.get(c) || {}).Libelle || '')}</span></td><td class="n">${cur.get(c) ? fmt2(cur.get(c).Montant) : ''}</td>
          <td class="n"><input name="m_${esc(c)}" type="number" step="0.01" min="0" value="${cur.get(c) ? cur.get(c).Montant : ''}" style="width:140px;text-align:right"></td></tr>`).join('')}
        </tbody></table></div></form>`,
      buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer la grille', cls: 'p', onClick: async () => {
        const f = formData($('#gnf')); const montants = {};
        for (const [k, v] of Object.entries(f)) if (k.startsWith('m_') && v !== '' && Number(v) !== Number((cur.get(k.slice(2)) || {}).Montant)) montants[k.slice(2)] = Number(v);
        await api('conv:grille', { dateDebut: f.dateDebut, source: f.source, montants }); toast('Nouvelle grille enregistrée.'); tabConvention(); return true; } }] });
  };
}
const fmtIso = (v) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : '');
const fmt2 = (n) => { const x = Number(n); const d = Number.isInteger(x) ? 0 : 2; return new Intl.NumberFormat('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d }).format(x); };
/** Même calcul que convention.tauxAnciennete (serveur), pour l'affichage du barème. */
function tauxAnc(r, annees) {
  const debut = Number(r.debutAnnees) || 0; let n = annees;
  if (n < debut) return 0;
  if (Number(r.plafondAnnees) > 0) n = Math.min(n, Number(r.plafondAnnees));
  const pal = (r.paliers || []).slice().sort((a, b) => a.deAnnee - b.deAnnee);
  const pts = (y) => { let p = 0; for (const x of pal) if (y >= x.deAnnee) p = Number(x.points); return p; };
  if (r.mode === 'TAUX_X_ANNEES') return Math.round(pts(n) * n * 100) / 100;
  let t = Number(r.tauxDebut) || 0; for (let y = debut + 1; y <= n; y++) t += pts(y);
  return Math.round(t * 100) / 100;
}

async function tabUsers() {
  const users = await api('users:list');
  $('#tabc').innerHTML = `<div class="bar"><h2>Utilisateurs</h2><span class="sp"></span><button class="p" id="addu">+ Nouvel utilisateur</button></div>
    <p class="muted" style="margin:0 0 10px">Le mot de passe donné à la création ou à la réinitialisation est provisoire : l'utilisateur choisit le sien à sa connexion suivante. Après ${5} essais incorrects, la connexion est bloquée 15 minutes ; « Débloquer » la rouvre aussitôt.</p>
    <div class="tw"><table><thead><tr><th>Identifiant</th><th>Nom</th><th>Rôle</th><th>Statut</th><th>Dernière connexion</th><th></th></tr></thead><tbody>
    ${users.map((u) => `<tr><td>${esc(u.Login)}</td><td>${esc(u.NomComplet)}</td><td>${esc(ROLE_LABEL[u.Role] || u.Role)}</td><td>${u.Actif ? '<span class="badge ok">Actif</span>' : '<span class="badge err">Désactivé</span>'}${u.DoitChangerMdp ? ' <span class="badge warn">Mot de passe provisoire</span>' : ''}</td>
      <td>${u.DernierLogin ? esc(String(u.DernierLogin).replace('T', ' ').slice(0, 16)) : '—'}</td>
      <td class="n"><button class="s" data-pw="${u.Id}">Réinitialiser</button> <button class="s" data-unlock="${u.Id}">Débloquer</button> <button class="s ${u.Actif ? 'd' : ''}" data-act="${u.Id}" data-v="${u.Actif ? 0 : 1}">${u.Actif ? 'Désactiver' : 'Activer'}</button></td></tr>`).join('')}</tbody></table></div>`;
  $('#addu').onclick = () => openModal({ title: 'Nouvel utilisateur', body: `<form id="uf" autocomplete="off"><div class="grid two">${inp('Identifiant *', 'Login', '', 'text', 'required')}${inp('Nom complet *', 'NomComplet', '', 'text', 'required')}
    ${sel('Rôle', 'Role', state.info.roles.map((r) => [r, ROLE_LABEL[r] || r]), 'GESTIONNAIRE')}${inp('Mot de passe provisoire *', 'Password', '', 'password', 'required')}</div><p class="muted">${esc(REGLE_MDP)}</p></form>`,
  buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Créer', cls: 'p', onClick: async () => { const f = $('#uf'); if (!f.reportValidity()) return false; await api('users:create', formData(f)); toast('Utilisateur créé : il choisira son mot de passe à sa première connexion.'); pageParams(); return true; } }] });
  document.querySelectorAll('[data-act]').forEach((b) => { b.onclick = guard(async () => { await api('users:setActive', Number(b.dataset.act), b.dataset.v === '1'); pageParams(); }); });
  document.querySelectorAll('[data-unlock]').forEach((b) => { b.onclick = guard(async () => { await api('users:unlock', Number(b.dataset.unlock)); toast('Connexion débloquée.'); }); });
  document.querySelectorAll('[data-r2fa]').forEach((b) => { b.onclick = guard(async () => {
    if (!(await confirmBox("Réinitialiser la double authentification de cet utilisateur ? Ses codes ne fonctionneront plus ; il l'activera de nouveau à sa prochaine connexion (obligatoire pour un administrateur).", 'Réinitialiser', 'd'))) return;
    await api('users:reset2fa', Number(b.dataset.r2fa)); toast('Double authentification réinitialisée.'); pageParams();
  }); });
  document.querySelectorAll('[data-pw]').forEach((b) => { b.onclick = () => openModal({ title: 'Réinitialiser le mot de passe', body: `<form id="pf" autocomplete="off">${inp('Mot de passe provisoire', 'pw', '', 'password', 'required')}<p class="muted">${esc(REGLE_MDP)} L'utilisateur devra le changer à sa prochaine connexion.</p></form>`,
    buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => { const f = $('#pf'); if (!f.reportValidity()) return false; await api('users:resetPassword', Number(b.dataset.pw), f.pw.value); toast('Mot de passe provisoire enregistré.'); pageParams(); return true; } }] }); });
}

// ───────────── Journal d'audit ─────────────
const ACTION_LABEL = {
  CONNEXION: 'Connexion', ECHEC_CONNEXION: 'Échec de connexion', CONNEXION_BLOQUEE: 'Connexion bloquée', DEBLOCAGE: 'Déblocage',
  CREATION: 'Création', MODIFICATION: 'Modification', SUPPRESSION: 'Suppression', DESACTIVATION: 'Désactivation',
  MODIFICATION_DETAIL: 'Modification (avant → après)', VALIDATION: 'Validation de la paie', REJET_PAIE: 'Rejet de la paie', ANNULATION_VALIDATION: 'Validation annulée',
  CLOTURE: 'Clôture', REOUVERTURE: 'Réouverture', ARCHIVAGE: 'Archivage', CALCUL: 'Calcul',
  REINIT_MDP: 'Réinitialisation du mot de passe', ACTIVATION_2FA: 'Activation de la double authentification', DESACTIVATION_2FA: 'Désactivation de la double authentification',
  REINITIALISATION_2FA: 'Réinitialisation de la double authentification', CODES_SECOURS_2FA: 'Nouveaux codes de secours', EXCLUSION: 'Exclusion du mois', REINTEGRATION: 'Réintégration',
  REMBOURSEMENT_PRET: 'Remboursement anticipé', SOLDE_PRET: 'Solde de prêt', CHANGEMENT_MDP: 'Changement de mot de passe', ECHEC_CHANGEMENT_MDP: 'Échec de changement de mot de passe',
  EXPORT_PDF: 'Export PDF', EXPORT_COMPTA: 'Export comptable', EXPORT_AUDIT: "Export du journal d'audit",
  SAUVEGARDE: 'Sauvegarde', ECHEC_SAUVEGARDE: 'Échec de sauvegarde',
};
/** Valeurs avant / après d'une modification détaillée : « Banque : CBAO → SGBS ». */
function diffAudit(avant, apres) {
  let a; let b;
  try { a = JSON.parse(avant); b = JSON.parse(apres); } catch { return esc(String(apres)); }
  const v = (x) => (x === null || x === undefined ? '<span class="muted">vide</span>' : esc(typeof x === 'number' ? fmt(x) : String(x)));
  return Object.keys(b).map((k) => `<div><b>${esc(k)}</b> : ${v(a[k])} → ${v(b[k])}</div>`).join('');
}

async function tabAudit() {
  const f = state.auditF || (state.auditF = { du: '', au: '', utilisateurId: '', action: '', texte: '', page: 1 });
  const [r, users] = await Promise.all([api('audit:list', f), api('users:list')]);
  const pages = Math.max(1, Math.ceil(r.total / r.parPage));
  const alerte = (a) => /^ECHEC|BLOQUEE|REOUVERTURE|SUPPRESSION/.test(a);
  $('#tabc').innerHTML = `<div class="bar"><h2>Journal d'audit</h2><span class="muted">${fmt(r.total)} action(s)</span><span class="sp"></span><button id="auditcsv">Exporter en CSV</button></div>
    <form id="af" class="filters">
      ${inp('Du', 'du', f.du, 'date')}${inp('Au', 'au', f.au, 'date')}
      ${sel('Utilisateur', 'utilisateurId', [['', 'Tous']].concat(users.map((u) => [String(u.Id), u.NomComplet])), String(f.utilisateurId || ''))}
      ${sel('Action', 'action', [['', 'Toutes']].concat(r.actions.map((a) => [a, ACTION_LABEL[a] || a])), f.action)}
      ${inp('Rechercher', 'texte', f.texte, 'search', 'placeholder="matricule, motif, fichier…"')}
      <button class="p" type="submit">Filtrer</button><button type="button" id="areset">Effacer</button>
    </form>
    <div class="tw"><table><thead><tr><th>Date</th><th>Utilisateur</th><th>Action</th><th>Objet</th><th>Détails</th></tr></thead><tbody>
    ${r.rows.map((x) => `<tr><td style="white-space:nowrap">${esc(fmtDate(x.DateAction))} ${esc(String(x.DateAction).slice(11, 19))}</td><td>${esc(x.Utilisateur || '—')}</td>
      <td>${alerte(x.Action) ? `<span class="badge warn">${esc(ACTION_LABEL[x.Action] || x.Action)}</span>` : esc(ACTION_LABEL[x.Action] || x.Action)}</td>
      <td>${esc(x.Entite)}${x.EntiteId != null ? ` <span class="muted">n° ${esc(x.EntiteId)}</span>` : ''}</td><td class="wrap">${x.Avant && x.Apres ? diffAudit(x.Avant, x.Apres) : esc(x.Details || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">Aucune action pour ces critères.</td></tr>'}
    </tbody></table></div>
    <div class="bar pager"><span class="sp"></span><button id="aprev" ${r.page <= 1 ? 'disabled' : ''}>‹ Précédent</button><span class="muted">Page ${r.page} / ${pages}</span><button id="anext" ${r.page >= pages ? 'disabled' : ''}>Suivant ›</button></div>`;
  $('#af').onsubmit = (ev) => { ev.preventDefault(); state.auditF = { ...formData(ev.target), page: 1 }; guard(tabAudit)(); };
  $('#areset').onclick = () => { state.auditF = null; guard(tabAudit)(); };
  $('#aprev').onclick = () => { f.page = Math.max(1, r.page - 1); guard(tabAudit)(); };
  $('#anext').onclick = () => { f.page = r.page + 1; guard(tabAudit)(); };
  $('#auditcsv').onclick = guard(async () => { const x = await api('audit:csv', f); if (x.saved) toast('Fichier CSV enregistré.'); });
}

// ───────────── Sauvegarde ─────────────
async function tabSauvegarde() {
  const e = await api('backup:state');
  const a = await api('backup:auto');
  const taille = (o) => (o == null ? '' : o > 1048576 ? `${(o / 1048576).toFixed(1).replace('.', ',')} Mo` : `${Math.round(o / 1024)} Ko`);
  const quand = (d) => `${fmtDate(d)} ${String(d).slice(11, 16)}`;
  $('#tabc').innerHTML = `<div class="bar"><h2>Sauvegarde de la base</h2><span class="sp"></span><button class="p" id="bkrun" ${e.dossier ? '' : 'disabled'}>Sauvegarder maintenant</button></div>
    ${e.droits.peutSauvegarder === false ? `<div class="banner"><b>Le compte SQL de l'application ne peut pas encore sauvegarder la base.</b> Dans SSMS, connecté en administrateur, exécutez une fois :<pre class="code">${esc(e.droits.script)}</pre></div>` : ''}
    <div class="dcols2">
      <section class="dcard"><div class="dch"><h3>Où sont enregistrées les sauvegardes</h3></div>
        <form id="bkf" class="grid"><label class="f"><span>Dossier sur l'ordinateur où tourne SQL Server</span><input name="dossier" value="${esc(e.dossier || '')}" placeholder="D:\Sauvegardes\PaieGestion"></label>
        <p class="muted" style="margin:0">${e.parDefaut && e.dossier ? 'Dossier par défaut de SQL Server. ' : ''}Le fichier est écrit par le service SQL Server : le dossier doit exister sur ce serveur et lui être accessible en écriture. Préférez un disque différent de celui de la base, ou copiez régulièrement les fichiers ailleurs (clé USB, cloud).</p>
        <div><button type="submit">Enregistrer le dossier</button></div></form></section>
      <section class="dcard"><div class="dch"><h3>Quand la base est sauvegardée</h3></div>
        <ul class="plain"><li>À chaque <b>clôture de période</b>, automatiquement.</li><li>À la demande, avec « Sauvegarder maintenant ».</li><li>Un rappel s'affiche sur l'accueil après ${7} jours sans sauvegarde.</li></ul>
        <p class="muted" style="margin:6px 0 0">Chaque fichier est vérifié par SQL Server juste après sa création.</p>
        ${e.derniere ? `<p style="margin:10px 0 0">Dernière sauvegarde : <b>${esc(quand(e.derniere.date))}</b> (${esc(e.derniere.motif)})</p>` : '<p style="margin:10px 0 0"><span class="badge warn">Aucune sauvegarde faite depuis PaieGestion</span></p>'}</section>
    </div>
    <section class="dcard" style="margin-top:14px"><div class="dch"><h3>Sauvegarde automatique et copie hors serveur</h3>
      ${a.etat ? `<span class="sp"></span><span class="badge ${a.etat.ok ? 'ok' : 'err'}">${a.etat.ok ? 'Dernière : réussie' : 'Dernière : en échec'} le ${esc(quand(a.etat.date))}</span>` : ''}</div>
      ${a.etat && !a.etat.ok ? `<div class="banner err" style="margin:6px 0">${esc(a.etat.message || '')}</div>` : ''}
      <form id="bkauto" class="grid two" novalidate>
        <label class="f chk span2"><input type="checkbox" name="auto" ${a.auto ? 'checked' : ''}> <span>Sauvegarder automatiquement chaque jour</span></label>
        ${inp('Heure de la sauvegarde', 'heure', a.heure, 'time')}
        ${inp('Conserver les copies (jours)', 'conservation', a.conservation, 'number', 'min="7" max="3650"')}
        <label class="f span2"><span>Dossier de copie (disque externe, partage d'un autre ordinateur…), vu depuis l'ordinateur où tourne PaieGestion</span><input name="copie" value="${esc(a.copie)}" placeholder="E:\\Copies PaieGestion  ou  \\\\autre-pc\\copies"></label>
        <p class="muted span2" style="margin:0">La sauvegarde a lieu à l'heure choisie si PaieGestion est ouvert, sinon dès son prochain démarrage. Les 3 copies les plus récentes sont toujours gardées.</p>
        <div class="span2" style="display:flex;gap:8px"><button type="submit" class="p">Enregistrer</button><button type="button" id="bkautorun" ${e.dossier ? '' : 'disabled'}>Sauvegarder et copier maintenant</button></div>
      </form>
      <div class="dch" style="margin-top:14px"><h3>Chiffrement des copies</h3><span class="sp"></span>${a.chiffrement ? `<span class="badge ok">Activé</span>` : '<span class="badge warn">Non activé</span>'}</div>
      ${a.chiffrement
        ? `<p style="margin:4px 0">Les copies sont chiffrées (.pgbk). Empreinte de la clé : <b>${esc(a.empreinteCle)}</b>. Pour restaurer une copie, il faut le fichier de clé et sa phrase secrète : <code>node scripts\\dechiffrer-sauvegarde.js "copie.pgbk" "clé.pem"</code>.</p>
           <div style="display:flex;gap:8px"><button id="bkcle">Remplacer la clé…</button><button id="bkclesup" class="d">Désactiver le chiffrement</button></div>`
        : `<p style="margin:4px 0">Sans chiffrement, quiconque récupère une copie peut lire les salaires, les comptes bancaires et les pièces d'identité. Créez une clé : le fichier de clé est téléchargé une seule fois ; gardez-le hors du serveur (clé USB au coffre) avec sa phrase secrète.</p>
           <div><button id="bkcle" class="p">Créer la clé de chiffrement…</button></div>`}
    </section>
    <div class="bar" style="margin-top:14px"><h2 style="font-size:15px">Sauvegardes récentes</h2></div>
    <div class="tw"><table><thead><tr><th>Date</th><th>Fichier</th><th class="n">Taille</th><th></th></tr></thead><tbody>
    ${e.historique.rows.map((h, i) => `<tr><td style="white-space:nowrap">${esc(quand(h.Date))}</td><td class="wrap">${esc(h.Fichier)}</td><td class="n">${esc(taille(h.Taille))}</td><td class="n"><button class="s" data-rest="${i}">Restaurer…</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty">Aucune sauvegarde trouvée.</td></tr>'}
    </tbody></table></div>`;
  $('#bkf').onsubmit = guard(async (ev) => { ev.preventDefault(); await api('backup:setFolder', ev.target.dossier.value); toast('Dossier enregistré.'); tabSauvegarde(); });
  $('#bkauto').onsubmit = guard(async (ev) => {
    ev.preventDefault(); const f = ev.target;
    await api('backup:autoSave', { auto: f.auto.checked, heure: f.heure.value, conservation: f.conservation.value, copie: f.copie.value });
    toast('Réglages enregistrés.'); tabSauvegarde();
  });
  $('#bkautorun').onclick = guard(async () => {
    const b = $('#bkautorun'); b.disabled = true; b.textContent = 'Sauvegarde et copie en cours…';
    try { const r = await api('backup:autoRun'); if (r.ok) toast(r.copie ? `Sauvegarde copiée${r.chiffree ? ' et chiffrée' : ''} : ${r.copie}` : 'Base sauvegardée (aucun dossier de copie indiqué).'); else toast(r.message, 'err'); } finally { b.disabled = false; }
    await tabSauvegarde();
  });
  $('#bkcle').onclick = guard(async () => {
    openModal({ title: a.chiffrement ? 'Remplacer la clé de chiffrement' : 'Créer la clé de chiffrement', body: `
      <p>Choisissez une <b>phrase secrète</b> d'au moins 12 caractères (par exemple quatre mots). Elle protège le fichier de clé qui va être téléchargé.</p>
      <p class="banner" style="margin:8px 0"><b>Important :</b> sans ce fichier ET sans la phrase, les copies chiffrées sont <b>définitivement illisibles</b>. Gardez le fichier hors du serveur (clé USB au coffre) et la phrase en lieu sûr.${a.chiffrement ? ' Les copies déjà faites restent lisibles avec l\'ancienne clé : conservez-la aussi.' : ''}</p>
      <form id="clef" class="grid" novalidate>${inp('Phrase secrète', 'p1', '', 'password', 'autocomplete="new-password"')}${inp('Répétez la phrase', 'p2', '', 'password', 'autocomplete="new-password"')}</form>`,
      buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Créer et télécharger la clé', cls: 'p', onClick: async () => {
        const f = $('#clef');
        if (f.p1.value.length < 12) { toast('La phrase doit faire au moins 12 caractères.', 'warn'); return false; }
        if (f.p1.value !== f.p2.value) { toast('Les deux saisies sont différentes.', 'warn'); return false; }
        const r = await api('backup:cleCreer', f.p1.value);
        toast(`Clé créée (empreinte ${r.empreinte}). Rangez le fichier téléchargé en lieu sûr.`); tabSauvegarde(); return true;
      } }] });
  });
  if ($('#bkclesup')) $('#bkclesup').onclick = guard(async () => {
    if (!(await confirmBox('Désactiver le chiffrement ? Les prochaines copies seront en clair. Les copies déjà chiffrées restent lisibles avec la clé actuelle.', 'Désactiver', 'd'))) return;
    await api('backup:cleSupprimer'); toast('Chiffrement désactivé.'); tabSauvegarde();
  });
  $('#bkrun').onclick = guard(async () => {
    const b = $('#bkrun'); b.disabled = true; b.textContent = 'Sauvegarde en cours…';
    try { const r = await api('backup:run'); toast(`Base sauvegardée : ${r.fichier}`); } finally { b.disabled = false; b.textContent = 'Sauvegarder maintenant'; }
    await tabSauvegarde();
  });
  document.querySelectorAll('[data-rest]').forEach((b) => { b.onclick = guard(async () => {
    const h = e.historique.rows[Number(b.dataset.rest)];
    const script = await api('backup:restoreScript', h.Fichier);
    openModal({ title: 'Restaurer cette sauvegarde', wide: true, body: `<p>La restauration <b>remplace toute la base</b> par son état du ${esc(quand(h.Date))}. Elle se fait dans SSMS, par un administrateur de SQL Server, PaieGestion fermé sur tous les postes. Copiez ce script, collez-le dans SSMS et exécutez-le.</p><pre class="code" id="rscript">${esc(script)}</pre>`,
      buttons: [{ label: 'Fermer', onClick: () => true }, { label: 'Copier le script', cls: 'p', onClick: async () => { await navigator.clipboard.writeText(script); toast('Script copié.'); return false; } }] });
  }); });
}

// ───────────── Diagnostic ─────────────
async function tabDiagnostic() {
  $('#tabc').innerHTML = `<div class="bar"><h2>Diagnostic de l'installation</h2><span class="sp"></span><button class="p" id="diagrun">Relancer</button></div><p class="muted">Contrôles en cours…</p>`;
  const r = await api('diag:run');
  const ETAT = { ok: ['ok', 'Conforme'], alerte: ['warn', 'À regarder'], erreur: ['err', 'À corriger'] };
  const groupes = [...new Set(r.checks.map((c) => c.groupe))];
  $('#tabc').innerHTML = `<div class="bar"><h2>Diagnostic de l'installation</h2><span class="muted">${r.resume.ok} conforme(s) · ${r.resume.alerte} à regarder · ${r.resume.erreur} à corriger</span><span class="sp"></span><button class="p" id="diagrun">Relancer</button></div>
    <p class="muted" style="margin:0 0 10px">Contrôles faits sur votre base SQL Server, en lecture seule. Lancez-les après chaque mise à jour de PaieGestion.</p>
    <div class="tw"><table><thead><tr><th>Domaine</th><th>Contrôle</th><th>Résultat</th><th>Détail</th></tr></thead><tbody>
    ${groupes.map((g) => r.checks.filter((c) => c.groupe === g).map((c, i) => `<tr><td>${i ? '' : `<b>${esc(g)}</b>`}</td><td>${esc(c.libelle)}</td><td><span class="badge ${ETAT[c.etat][0]}">${ETAT[c.etat][1]}</span></td><td class="wrap">${esc(c.detail)}</td></tr>`).join('')).join('')}
    </tbody></table></div>`;
  $('#diagrun').onclick = guard(tabDiagnostic);
}

// ───────────── Catégories et classes professionnelles ─────────────
async function tabCategories(kind) {
  const all = await api('cat:list');
  const isCat = kind === 'cat';
  const rows = isCat ? all.categories : all.classes;
  const k = isCat ? 'categorie' : 'classe';
  const yes = (v) => (v ? '<span class="badge ok">Oui</span>' : '<span class="badge">Non</span>');
  $('#tabc').innerHTML = `<div class="banner" style="background:#DDF5EA;color:#07543F">${isCat
    ? "Les catégories (1 à 8 et hors catégorie) viennent de la convention collective ; adaptez la liste à votre entreprise. Le <b>salaire minimum</b> est facultatif : s'il est renseigné, l'application avertit quand le salaire de base d'un employé lui est inférieur."
    : "Les classes professionnelles (ou échelons) s'ajoutent à la catégorie dans la fiche de l'employé et sur le bulletin. Créez celles de votre entreprise."}</div>
    <div class="bar"><h2>${isCat ? 'Catégories professionnelles' : 'Classes professionnelles'}</h2><span class="sp"></span>${can('admin') ? '<button class="p" id="addc">+ Ajouter</button>' : ''}</div>
    <div class="tw"><table><thead><tr><th>Code</th><th>Libellé</th>${isCat ? '<th class="n">Salaire minimum</th>' : ''}<th>Actif</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(r.Code)}</td><td>${esc(r.Libelle)}</td>${isCat ? `<td class="n">${r.SalaireMinimum != null ? fmt(r.SalaireMinimum) : ''}${r.EnGrille ? ' <span class="badge" title="Montant de la grille de la convention collective">grille</span>' : ''}</td>` : ''}<td>${yes(r.Actif)}</td>
      <td class="n">${can('admin') ? `<button class="s" data-ec="${r.Id}">Modifier</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="5" class="empty">Aucune ligne.</td></tr>`}</tbody></table></div>`;
  const edit = (r) => {
    const v = r || { Actif: true };
    openModal({ title: r ? `${isCat ? 'Catégorie' : 'Classe'} ${v.Code}` : `Nouvelle ${isCat ? 'catégorie' : 'classe'}`, body: `<form id="cf"><div class="grid two">
      ${r ? `<label class="f"><span>Code</span><input value="${esc(v.Code)}" disabled></label>` : inp('Code *', 'Code', '', 'text', 'required maxlength="20" style="text-transform:uppercase"')}
      ${inp('Libellé *', 'Libelle', v.Libelle || '', 'text', 'required maxlength="100"')}
      ${isCat ? (v.EnGrille ? `<input type="hidden" name="SalaireMinimum" value="${v.SalaireMinimum != null ? esc(v.SalaireMinimum) : ''}"><label class="f"><span>Salaire minimum (FCFA)</span><input value="${fmt(v.SalaireMinimum)}" disabled></label>
        <p class="muted span2" style="margin:0">Ce montant vient de la <b>grille de la convention collective</b> et sert au calcul de la prime d'ancienneté. Pour le changer : Paramètres &gt; Convention collective &gt; « Nouvelle grille », avec sa date d'effet.</p>`
        : inp('Salaire minimum (FCFA, facultatif)', 'SalaireMinimum', v.SalaireMinimum != null ? v.SalaireMinimum : '', 'number', 'min="0" step="1"')) : ''}
      ${r ? chk('Actif', 'Actif', v.Actif) : ''}</div></form>`,
    buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => { const f = $('#cf'); if (!f.reportValidity()) return false; const d = formData(f); d.Id = r ? r.Id : null; await api('cat:save', k, d); toast('Enregistré.'); pageParams(); return true; } }] });
  };
  if ($('#addc')) $('#addc').onclick = () => edit(null);
  document.querySelectorAll('[data-ec]').forEach((b) => { b.onclick = () => edit(rows.find((r) => r.Id === Number(b.dataset.ec))); });
}

// ───────────── Congés et absences ─────────────
const STATUT_LABEL = { DEMANDE: 'En attente', APPROUVE: 'Approuvé', REFUSE: 'Refusé', PRIS: 'Pris' };
const STATUT_CLS = { DEMANDE: 'warn', APPROUVE: 'ok', REFUSE: 'err', PRIS: 'ok' };

async function pageConges() {
  const tabs = [['demandes', 'Demandes et absences'], ['soldes', 'Soldes de congés'], ['types', 'Types de congé / absence']].filter(([id]) => id !== 'types' || can('admin'));
  $('#page').innerHTML = `<div class="tabs">${tabs.map(([id, t]) => `<button data-ctab="${id}" class="${state.congeTab === id ? 'on' : ''}">${t}</button>`).join('')}</div><div id="tabc"></div>`;
  document.querySelectorAll('[data-ctab]').forEach((b) => { b.onclick = () => { state.congeTab = b.dataset.ctab; pageConges(); }; });
  if (state.congeTab === 'soldes') await tabSoldes();
  else if (state.congeTab === 'types') await tabTypesConge();
  else await tabDemandes();
}

async function tabDemandes() {
  const rows = await api('conge:list', { annee: state.congeAnnee, statut: state.congeStatut || null });
  $('#tabc').innerHTML = `<div class="bar"><h2>Congés et absences</h2>
    <input id="cg_an" type="number" value="${state.congeAnnee}" min="2000" max="2100" title="Année">
    <select id="cg_st"><option value="">Tous les statuts</option>${Object.entries(STATUT_LABEL).map(([k, v]) => `<option value="${k}" ${state.congeStatut === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
    <span class="sp"></span>${can('write') ? '<button class="p" id="cg_add">+ Nouvelle demande / absence</button>' : ''}</div>
    <p class="muted" style="margin-top:0">Les absences <b>non rémunérées</b> approuvées sont retenues automatiquement sur la paie du mois (salaire de base ÷ diviseur × jours).</p>
    <div class="tw"><table><thead><tr><th>Employé</th><th>Type</th><th>Du</th><th>Au</th><th class="n">Jours</th><th>Statut</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td><b>${esc(r.Nom)}</b> ${esc(r.Prenom)} <span class="muted">${esc(r.Matricule)}</span></td><td>${esc(r.Type)}${r.Remunere ? '' : ' <span class="badge err">non payé</span>'}</td>
      <td>${fmtDate(r.DateDebut)}</td><td>${fmtDate(r.DateFin)}</td><td class="n">${esc(String(r.NombreJours).replace('.', ','))}</td>
      <td><span class="badge ${STATUT_CLS[r.Statut] || ''}">${esc(STATUT_LABEL[r.Statut] || r.Statut)}</span></td>
      <td class="n">${can('paie') && r.Statut === 'DEMANDE' ? `<button class="s p" data-ap="${r.Id}">Approuver</button> <button class="s d" data-rf="${r.Id}">Refuser</button> ` : ''}${can('paie') && r.Statut === 'APPROUVE' ? `<button class="s d" data-rf="${r.Id}">Annuler</button> ` : ''}${r.TypeCode === 'ANNUEL' && (r.Statut === 'APPROUVE' || r.Statut === 'PRIS') ? `<button class="s" data-alloc="${r.Id}">Allocation…</button> ` : ''}${can('write') && r.Statut === 'DEMANDE' ? `<button class="s" data-md="${r.Id}">Modifier</button> ` : ''}${can('write') && (r.Statut === 'DEMANDE' || r.Statut === 'REFUSE') ? `<button class="s d" data-sp="${r.Id}">Supprimer</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Aucune demande pour ces critères.</td></tr>'}</tbody></table></div>`;
  $('#cg_an').onchange = () => { state.congeAnnee = Number($('#cg_an').value) || state.congeAnnee; guard(tabDemandes)(); };
  $('#cg_st').onchange = () => { state.congeStatut = $('#cg_st').value; guard(tabDemandes)(); };
  if ($('#cg_add')) $('#cg_add').onclick = guard(() => openConge(null));
  const action = (attr, fn) => document.querySelectorAll(`[${attr}]`).forEach((b) => { b.onclick = guard(async () => { await fn(Number(b.getAttribute(attr))); await tabDemandes(); }); });
  action('data-ap', async (id) => { await api('conge:statut', id, 'APPROUVE'); toast('Demande approuvée.'); });
  action('data-rf', async (id) => { await api('conge:statut', id, 'REFUSE'); toast('Demande refusée / annulée.'); });
  action('data-sp', async (id) => { if (await confirmBox('Supprimer cette demande ?', 'Supprimer', 'd')) { await api('conge:delete', id); toast('Supprimée.'); } });
  document.querySelectorAll('[data-md]').forEach((b) => { b.onclick = guard(() => openConge(rows.find((r) => r.Id === Number(b.dataset.md)))); });
  document.querySelectorAll('[data-alloc]').forEach((b) => { b.onclick = guard(() => openAllocation(rows.find((r) => Number(r.Id) === Number(b.dataset.alloc)))); });
}

async function openConge(r) {
  const [emps, types] = await Promise.all([api('emp:list'), api('conge:types')]);
  const v = r || { DateDebut: today(), DateFin: today(), NombreJours: '' };
  openModal({ title: r ? 'Modifier la demande' : 'Nouvelle demande / absence', body: `<form id="cgf"><div class="grid two">
    ${sel('Employé *', 'EmployeId', emps.map((e) => [e.Id, `${e.Nom} ${e.Prenom} (${e.Matricule})`]), r ? r.EmployeId : '')}
    ${sel('Type *', 'TypeCongeId', types.map((t) => [t.Id, t.Libelle + (t.Remunere ? '' : ' — non payé')]), r ? (types.find((t) => t.Code === r.TypeCode) || {}).Id : '')}
    ${inp('Du *', 'DateDebut', v.DateDebut, 'date', 'required')}${inp('Au *', 'DateFin', v.DateFin, 'date', 'required')}
    ${inp('Nombre de jours (jours ouvrables, modifiable)', 'NombreJours', v.NombreJours, 'number', 'min="0.5" step="0.5"')}
    ${can('paie') ? chk('Approuver directement', 'Approuver', false) : ''}
    <p class="muted span2" id="cg_note" style="margin:0"></p></div></form>`,
  buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => {
    const f = $('#cgf'); if (!f.reportValidity()) return false;
    const d = formData(f); d.Id = r ? r.Id : null; d.Statut = d.Approuver ? 'APPROUVE' : 'DEMANDE';
    const res = await api('conge:save', d); toast('Enregistré.'); if (res && res.avertissement) toast(res.avertissement, 'warn');
    pageConges(); return true; } }],
  onOpen: (root) => {
    const f = $('#cgf', root);
    const maj = guard(async () => { if (f.DateDebut.value && f.DateFin.value && f.DateFin.value >= f.DateDebut.value) f.NombreJours.value = await api('conge:jours', f.DateDebut.value, f.DateFin.value); });
    const note = () => { const t = types.find((x) => String(x.Id) === f.TypeCongeId.value); $('#cg_note', root).textContent = t && !t.Remunere ? 'Type non rémunéré : une fois approuvé, une retenue sera appliquée sur la paie du mois concerné.' : ''; };
    f.DateDebut.addEventListener('change', maj); f.DateFin.addEventListener('change', maj); f.TypeCongeId.addEventListener('change', note);
    if (!r) maj(); note();
  } });
}

async function tabSoldes() {
  if (!state.soldeDate) state.soldeDate = today();
  const rows = await api('conge:soldes', state.soldeDate);
  $('#tabc').innerHTML = `<div class="bar"><h2>Soldes de congés payés</h2><label class="muted">au</label><input id="sd" type="date" value="${esc(state.soldeDate)}" style="max-width:160px"><span class="sp"></span></div>
    <p class="muted" style="margin-top:0">Jours acquis = reprise de solde + jours ouvrables acquis par mois de service (paramètre <code>CONGE_JOURS_PAR_MOIS</code>, à confirmer) ; jours pris = congés annuels approuvés. Pour un employé déjà en poste, saisissez sa <b>reprise de solde</b>.</p>
    <div class="tw"><table><thead><tr><th>Employé</th><th>Compté depuis</th><th class="n">Reprise</th><th class="n">Acquis</th><th class="n">Pris</th><th class="n">Solde</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td><b>${esc(r.Nom)}</b> ${esc(r.Prenom)} <span class="muted">${esc(r.Matricule)}</span></td><td>${fmtDate(r.Depuis)}</td><td class="n">${esc(String(r.Initial).replace('.', ','))}</td>
      <td class="n">${esc(String(r.acquis).replace('.', ','))}</td><td class="n">${esc(String(r.pris).replace('.', ','))}</td>
      <td class="n"><b style="color:${r.solde < 0 ? 'var(--err)' : 'inherit'}">${esc(String(r.solde).replace('.', ','))}</b></td>
      <td class="n">${can('write') ? `<button class="s" data-ri="${r.EmployeId}">Reprise de solde</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">Aucun employé.</td></tr>'}</tbody></table></div>`;
  $('#sd').onchange = () => { state.soldeDate = $('#sd').value || today(); guard(tabSoldes)(); };
  document.querySelectorAll('[data-ri]').forEach((b) => { b.onclick = () => {
    const r = rows.find((x) => x.EmployeId === Number(b.dataset.ri));
    openModal({ title: `Reprise de solde — ${r.Nom} ${r.Prenom}`, body: `<form id="rf2"><p class="muted" style="margin-top:0">Indiquez le solde de congés à une date donnée (par exemple au 1er janvier) : l'application compte les jours acquis et pris à partir de cette date.</p><div class="grid two">
      ${inp('Solde à la date (jours)', 'solde', r.Initial, 'number', 'step="0.5" required')}${inp('Date de reprise', 'date', r.Depuis, 'date', 'required')}</div></form>`,
    buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => { const f = $('#rf2'); if (!f.reportValidity()) return false; await api('conge:soldeInit', r.EmployeId, Number(f.solde.value), f.date.value); toast('Reprise enregistrée.'); tabSoldes(); return true; } }] });
  }; });
}

async function tabTypesConge() {
  const rows = await api('conge:types');
  $('#tabc').innerHTML = `<div class="bar"><h2>Types de congé et d'absence</h2><span class="sp"></span><button class="p" id="addt">+ Nouveau type</button></div>
    <p class="muted" style="margin-top:0">Un type <b>non rémunéré</b> déclenche une retenue sur la paie. Le type <code>ANNUEL</code> alimente le solde de congés payés.</p>
    <div class="tw"><table><thead><tr><th>Code</th><th>Libellé</th><th>Rémunéré</th><th></th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(r.Code)}</td><td>${esc(r.Libelle)}</td><td>${r.Remunere ? '<span class="badge ok">Oui</span>' : '<span class="badge err">Non</span>'}</td><td class="n"><button class="s" data-et="${r.Id}">Modifier</button></td></tr>`).join('')}</tbody></table></div>`;
  const edit = (r) => openModal({ title: r ? `Type ${r.Code}` : 'Nouveau type', body: `<form id="tf"><div class="grid two">
    ${r ? `<label class="f"><span>Code</span><input value="${esc(r.Code)}" disabled></label>` : inp('Code *', 'Code', '', 'text', 'required maxlength="20" style="text-transform:uppercase"')}
    ${inp('Libellé *', 'Libelle', r ? r.Libelle : '', 'text', 'required maxlength="100"')}${chk('Rémunéré', 'Remunere', r ? r.Remunere : true)}</div></form>`,
  buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => { const f = $('#tf'); if (!f.reportValidity()) return false; const d = formData(f); d.Id = r ? r.Id : null; await api('conge:typeSave', d); toast('Enregistré.'); tabTypesConge(); return true; } }] });
  $('#addt').onclick = () => edit(null);
  document.querySelectorAll('[data-et]').forEach((b) => { b.onclick = () => edit(rows.find((r) => r.Id === Number(b.dataset.et))); });
}

// ───────────── Comptabilité ─────────────
async function pageCompta() {
  const tabs = [['ecritures', 'Écritures de paie'], ['reverser', 'À reverser'], ['virements', 'Ordre de virement'], ['provision', 'Provision congés payés'], ['comptes', 'Comptes et paramètres']];
  $('#page').innerHTML = `<div class="tabs">${tabs.map(([id, t]) => `<button data-xtab="${id}" class="${state.comptaTab === id ? 'on' : ''}">${t}</button>`).join('')}</div><div id="tabc"></div>`;
  document.querySelectorAll('[data-xtab]').forEach((b) => { b.onclick = () => { state.comptaTab = b.dataset.xtab; pageCompta(); }; });
  if (state.comptaTab === 'comptes') return tabComptes();
  if (state.comptaTab === 'provision') return tabProvision();
  const periode = await comptaBarre();
  if (state.comptaTab === 'reverser') return tabReverser(periode);
  if (state.comptaTab === 'virements') return tabVirements(periode);
  return tabEcritures(periode);
}

/** Barre de choix du mois, commune aux onglets liés à une période. */
async function comptaBarre() {
  $('#tabc').innerHTML = `<div class="bar"><select id="cm">${MOIS.map((m, i) => `<option value="${i + 1}" ${i + 1 === state.mois ? 'selected' : ''}>${m}</option>`).join('')}</select>
    <input id="ca" type="number" value="${state.annee}" min="2000" max="2100"><span class="sp"></span><span id="cbtn"></span></div><div id="cbody"></div>`;
  $('#cm').onchange = () => { state.mois = Number($('#cm').value); guard(pageCompta)(); };
  $('#ca').onchange = () => { state.annee = Number($('#ca').value) || state.annee; guard(pageCompta)(); };
  return api('per:get', state.annee, state.mois);
}

async function tabEcritures(periode) {
  const body = $('#cbody');
  if (!periode) { body.innerHTML = '<p class="empty">Période non ouverte : calculez d\'abord la paie.</p>'; return; }
  const consolide = state.comptaRegroupe === 'consolide';
  const opts = { regroupe: state.comptaRegroupe === 'compte', consolide, cumul: state.comptaCumul === 'annee', analytique: !consolide && !!state.comptaAnalytique };
  const e = await api('compta:ecritures', periode.Id, opts);
  if (e.vide) { body.innerHTML = '<p class="empty">Aucun bulletin pour cette période : calculez d\'abord la paie.</p>'; return; }
  if (can('export')) $('#cbtn').innerHTML = `<button id="cpdf">${icon('printer', 15)} Imprimer</button><button id="cx" class="p">Exporter (CSV)</button>`;
  const moisTxt = e.cumul ? `Cumul de janvier à ${MOIS[periode.Mois - 1].toLowerCase()} ${periode.Annee} (${e.nbMois} mois)` : `${MOIS[periode.Mois - 1]} ${periode.Annee}`;
  body.innerHTML = `${e.sansCompte.length ? `<div class="banner"><b>${e.sansCompte.length} rubrique(s) sans compte attribué</b> (compte par défaut utilisé) : ${e.sansCompte.map(esc).join(' ; ')}. Attribuez-leur un compte dans « Comptes et paramètres ».</div>` : ''}
    <div class="bar">
      <label class="inl">Présentation <select id="cgrp"><option value="rubrique">Détail par rubrique</option><option value="compte" ${opts.regroupe ? 'selected' : ''}>Regroupé par compte</option><option value="consolide" ${consolide ? 'selected' : ''}>Consolidé par numéro de compte</option></select></label>
      <label class="inl">Période <select id="ccum"><option value="mois">Le mois</option><option value="annee" ${opts.cumul ? 'selected' : ''}>Cumul depuis janvier</option></select></label>
      <label class="inl" ${consolide ? 'title="La version consolidée regroupe toutes les sections : une ligne par numéro de compte."' : ''}><input type="checkbox" id="cana" ${opts.analytique ? 'checked' : ''} ${consolide ? 'disabled' : ''}> Ventiler les charges par service (analytique)</label>
      <span class="sp"></span>${e.equilibre ? '<span class="badge ok">Écriture équilibrée</span>' : '<span class="badge err">Écriture NON équilibrée</span>'}${e.cumul ? '' : periode.Cloturee ? ' <span class="badge ok">Période clôturée</span>' : ' <span class="badge warn">Période ouverte</span>'}</div>
    <p class="muted" style="margin:0 0 8px">${esc(moisTxt)} — Journal <b>${esc(e.journal)}</b> — Pièce <b>${esc(e.piece)}</b> — Date <b>${fmtDate(e.date)}</b>${e.regroupe ? ' — <b>une ligne par compte</b> (débit et crédit compensés)' : ''}${e.consolide ? ' — <b>une ligne par numéro de compte</b>, toutes rubriques confondues (total des mouvements et solde)' : ''}</p>
    ${e.consolide ? `<div class="tw"><table><thead><tr><th>Compte</th><th>Intitulé du compte</th><th class="n">Total débit</th><th class="n">Total crédit</th><th class="n">Solde débiteur</th><th class="n">Solde créditeur</th></tr></thead><tbody>
    ${e.lignes.map((l) => `<tr><td><b>${esc(l.compte)}</b></td><td title="${esc((l.libelles || []).join(', '))}">${esc(l.compteLibelle || l.libelle)}</td><td class="n">${l.debit ? fmt(l.debit) : ''}</td><td class="n">${l.credit ? fmt(l.credit) : ''}</td><td class="n"><b>${l.soldeDebit ? fmt(l.soldeDebit) : ''}</b></td><td class="n"><b>${l.soldeCredit ? fmt(l.soldeCredit) : ''}</b></td></tr>`).join('')}
    <tr class="tot"><td colspan="2">Total (${e.lignes.length} comptes)</td><td class="n">${fmt(e.totalDebit)}</td><td class="n">${fmt(e.totalCredit)}</td><td class="n">${fmt(e.totalSoldeDebit)}</td><td class="n">${fmt(e.totalSoldeCredit)}</td></tr></tbody></table></div>` : `<div class="tw"><table><thead><tr><th>Compte</th><th>Intitulé du compte</th>${e.analytique ? '<th>Section</th>' : ''}<th>${e.regroupe ? 'Rubriques regroupées' : 'Libellé'}</th><th class="n">Débit</th><th class="n">Crédit</th></tr></thead><tbody>
    ${e.lignes.map((l) => `<tr><td><b>${esc(l.compte)}</b></td><td class="muted">${esc(l.compteLibelle)}</td>${e.analytique ? `<td>${l.section ? `<span class="badge">${esc(l.section)}</span>` : (String(l.compte).startsWith('6') ? '<span class="muted">sans service</span>' : '')}</td>` : ''}<td>${e.regroupe ? `<span class="muted">${esc(l.libelles.join(' · '))}</span>` : esc(l.libelle)}</td><td class="n">${l.debit ? fmt(l.debit) : ''}</td><td class="n">${l.credit ? fmt(l.credit) : ''}</td></tr>`).join('')}
    <tr class="tot"><td colspan="${e.analytique ? 4 : 3}">Total</td><td class="n">${fmt(e.totalDebit)}</td><td class="n">${fmt(e.totalCredit)}</td></tr></tbody></table></div>`}
    <p class="muted">Écriture globale de la paie (OD). Les comptes sont des propositions SYSCOHADA à faire valider par votre comptable.</p>`;
  $('#cgrp').onchange = () => { state.comptaRegroupe = $('#cgrp').value; guard(tabEcritures)(periode); };
  $('#ccum').onchange = () => { state.comptaCumul = $('#ccum').value; guard(tabEcritures)(periode); };
  $('#cana').onchange = () => { state.comptaAnalytique = $('#cana').checked; guard(tabEcritures)(periode); };
  if ($('#cx')) $('#cx').onclick = guard(async () => { const r = await api('compta:csv', periode.Id, opts); if (r.saved) toast('Fichier CSV enregistré.'); });
  if ($('#cpdf')) $('#cpdf').onclick = guard(async () => { const r = await api('compta:pdf', periode.Id, opts); if (r && r.saved) toast('PDF enregistré.'); });
}

/** Provision pour congés payés à une date (fin d'exercice) et son écriture. */
async function tabProvision() {
  if (!state.provDate) state.provDate = `${new Date().getFullYear()}-12-31`;
  const p = await api('compta:provision', state.provDate);
  $('#tabc').innerHTML = `<div class="bar"><h2>Provision pour congés payés</h2>
      <label class="inl">au <input type="date" id="pvd" value="${esc(p.date)}"></label><span class="sp"></span>
      ${can('export') ? '<button id="pvcsv" class="p">Exporter (CSV)</button>' : ''}</div>
    <p class="muted" style="margin:0 0 8px">Pour chaque salarié : jours de congé restants × salaire moyen des 12 derniers mois / ${p.joursParMois * 12}. Charges patronales estimées au taux moyen de la paie des 12 derniers mois : <b>${String(p.tauxCharges).replace('.', ',')} %</b>.</p>
    <div class="dcols2">
      <section class="dcard"><div class="dch"><h3>Écriture proposée — pièce ${esc(p.ecriture.piece)}</h3></div>
        <table class="mini"><thead><tr><th>Compte</th><th>Libellé</th><th class="n">Débit</th><th class="n">Crédit</th></tr></thead><tbody>
        ${p.ecriture.lignes.map((l) => `<tr><td><b>${esc(l.compte)}</b></td><td>${esc(l.libelle)}</td><td class="n">${l.debit ? fmt(l.debit) : ''}</td><td class="n">${l.credit ? fmt(l.credit) : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Aucune provision.</td></tr>'}
        </tbody></table><p class="muted" style="margin:6px 0 0">Comptes modifiables dans « Comptes et paramètres ». À extourner à l'ouverture de l'exercice suivant.</p></section>
      <section class="dcard"><div class="dch"><h3>Synthèse</h3></div>
        <ul class="plain"><li>Salariés concernés : <b>${p.lignes.length}</b></li><li>Provision : <b>${fmt(p.total)}</b> FCFA</li><li>Charges patronales : <b>${fmt(p.charges)}</b> FCFA</li><li>Total : <b>${fmt(p.total + p.charges)}</b> FCFA</li></ul></section>
    </div>
    <div class="tw" style="margin-top:12px"><table><thead><tr><th>Matricule</th><th>Salarié</th><th class="n">Jours restants</th><th class="n">Salaire moyen</th><th class="n">Provision</th><th class="n">Charges</th></tr></thead><tbody>
    ${p.lignes.map((l) => `<tr><td>${esc(l.matricule)}</td><td><b>${esc(l.nom)}</b></td><td class="n">${esc(String(l.jours).replace('.', ','))}</td><td class="n">${fmt(l.salaireMoyen)}</td><td class="n">${fmt(l.provision)}</td><td class="n">${fmt(l.charges)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Aucun solde de congés à cette date.</td></tr>'}
    ${p.lignes.length ? `<tr class="tot"><td colspan="4">Total</td><td class="n">${fmt(p.total)}</td><td class="n">${fmt(p.charges)}</td></tr>` : ''}</tbody></table></div>`;
  $('#pvd').onchange = () => { state.provDate = $('#pvd').value; guard(tabProvision)(); };
  if ($('#pvcsv')) $('#pvcsv').onclick = guard(async () => { const r = await api('compta:provisionExport', p.date); if (r.saved) toast('Fichier CSV enregistré.'); });
}

async function tabReverser(periode) {
  const body = $('#cbody');
  if (!periode) { body.innerHTML = '<p class="empty">Période non ouverte : calculez d\'abord la paie.</p>'; return; }
  const rows = await api('compta:reverser', periode.Id);
  const t = (k) => rows.reduce((s, r) => s + r[k], 0);
  body.innerHTML = `<div class="tw"><table><thead><tr><th>Organisme</th><th class="n">Retenue salariale</th><th class="n">Part patronale</th><th class="n">Total à reverser</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(r.organisme)}</td><td class="n">${fmt(r.retenueSalariale)}</td><td class="n">${fmt(r.partPatronale)}</td><td class="n"><b>${fmt(r.total)}</b></td></tr>`).join('')}
    <tr class="tot"><td>Total</td><td class="n">${fmt(t('retenueSalariale'))}</td><td class="n">${fmt(t('partPatronale'))}</td><td class="n">${fmt(t('total'))}</td></tr></tbody></table></div>
    <p class="muted">Montants à payer aux organismes et à l'administration fiscale pour ${MOIS[state.mois - 1]} ${state.annee}, d'après les bulletins calculés.</p>`;
}

async function tabVirements(periode) {
  const body = $('#cbody');
  if (!periode) { body.innerHTML = '<p class="empty">Période non ouverte : calculez d\'abord la paie.</p>'; return; }
  const rows = await api('paie:journal', periode.Id);
  if (can('export')) $('#cbtn').innerHTML = '<button class="p" id="cv">Exporter l\'ordre de virement (CSV)</button>';
  body.innerHTML = `<div class="tw"><table><thead><tr><th>Matricule</th><th>Nom</th><th>Prénom</th><th class="n">Net à payer</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${esc(r.Matricule)}</td><td>${esc(r.Nom)}</td><td>${esc(r.Prenom)}</td><td class="n"><b>${fmt(r.Net)}</b></td></tr>`).join('') || '<tr><td colspan="4" class="empty">Aucun bulletin.</td></tr>'}
    ${rows.length ? `<tr class="tot"><td colspan="3">Total (${rows.length})</td><td class="n">${fmt(rows.reduce((s, r) => s + Number(r.Net), 0))}</td></tr>` : ''}</tbody></table></div>
    <p class="muted">Le fichier contient la banque et le numéro de compte de chaque employé (renseignés dans sa fiche).</p>`;
  if ($('#cv')) $('#cv').onclick = guard(async () => { const r = await api('compta:virements', periode.Id); if (r.saved) toast('Fichier CSV enregistré.'); });
}

async function tabComptes() {
  const [params, rubs, plan] = await Promise.all([api('compta:params'), api('compta:rubriques'), api('compta:plan')]);
  const admin = can('admin');
  const accounts = plan.filter((c) => c.Actif).map((c) => [c.Compte, `${c.Compte} — ${c.Libelle}`]);
  const LABEL = { COMPTE_REMUNERATION_DUE: 'Rémunérations dues (net à payer)', CODE_JOURNAL: 'Code du journal', COMPTE_GAIN_DEFAUT: 'Gains sans compte (débit)', COMPTE_RETENUE_DEFAUT: 'Retenues sans compte (crédit)',
    COMPTE_COTIS_SAL_DEFAUT: 'Cotisations salariales sans compte (crédit)', COMPTE_IMPOT_DEFAUT: 'Impôts sans compte (crédit)', COMPTE_CHARGE_PAT_DEFAUT: 'Charges patronales sans compte (débit)', COMPTE_ORGANISME_PAT_DEFAUT: 'Organismes sans compte (crédit)' };
  $('#tabc').innerHTML = `<div class="banner" style="background:#DDF5EA;color:#07543F">Comptes proposés d'après le SYSCOHADA : <b>à faire valider par votre comptable</b> avant d'importer les écritures dans votre logiciel comptable.</div>
    <div class="bar"><h2>Paramètres généraux</h2></div>
    <div class="tw" style="max-height:none"><table><thead><tr><th>Paramètre</th><th>Valeur</th><th></th></tr></thead><tbody>
    ${params.map((p) => `<tr><td>${esc(LABEL[p.Cle] || p.Cle)}</td><td><b>${esc(p.Valeur)}</b></td><td class="n">${admin ? `<button class="s" data-ep="${esc(p.Cle)}">Modifier</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <div class="bar" style="margin-top:22px"><h2>Compte de chaque rubrique</h2></div>
    <div class="tw" style="max-height:none"><table><thead><tr><th>Rubrique</th><th>Type</th><th>Compte débit</th><th>Compte crédit</th><th></th></tr></thead><tbody>
    ${rubs.map((r) => `<tr><td>${esc(r.Libelle)} <span class="muted">${esc(r.Code)}</span></td><td>${esc(TYPE_RUB[r.Type] || r.Type)}</td><td>${esc(r.CompteDebit || '')}</td><td>${esc(r.CompteCredit || '')}</td><td class="n">${admin ? `<button class="s" data-er2="${r.Id}">Modifier</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <div class="bar" style="margin-top:22px"><h2>Plan comptable</h2><span class="sp"></span>${admin ? '<button class="p" id="addpc">+ Ajouter un compte</button>' : ''}</div>
    <div class="tw" style="max-height:none"><table><thead><tr><th>Compte</th><th>Libellé</th><th>Actif</th><th></th></tr></thead><tbody>
    ${plan.map((c) => `<tr><td><b>${esc(c.Compte)}</b></td><td>${esc(c.Libelle)}</td><td>${c.Actif ? '<span class="badge ok">Oui</span>' : '<span class="badge">Non</span>'}</td><td class="n">${admin ? `<button class="s" data-epc="${esc(c.Compte)}">Modifier</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
  const done = (msg) => { toast(msg); tabComptes(); return true; };
  document.querySelectorAll('[data-ep]').forEach((b) => { b.onclick = () => {
    const p = params.find((x) => x.Cle === b.dataset.ep);
    const champ = p.Cle === 'CODE_JOURNAL' ? inp('Code du journal', 'v', p.Valeur, 'text', 'required maxlength="20"') : sel('Compte', 'v', accounts, p.Valeur);
    openModal({ title: LABEL[p.Cle] || p.Cle, body: `<form id="pf2">${champ}</form>`, buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => { await api('compta:paramSave', p.Cle, $('#pf2').v.value); return done('Enregistré.'); } }] });
  }; });
  document.querySelectorAll('[data-er2]').forEach((b) => { b.onclick = () => {
    const r = rubs.find((x) => x.Id === Number(b.dataset.er2));
    const aide = r.Type === 'GAIN' ? 'Un gain n\'utilise que le compte de débit (charge).' : r.Type === 'COTIS_PAT' ? 'Une charge patronale utilise le compte de débit (charge) et le compte de crédit (organisme).' : 'Cette rubrique n\'utilise que le compte de crédit.';
    openModal({ title: r.Libelle, body: `<form id="rf3"><p class="muted" style="margin-top:0">${aide} Laissez vide pour utiliser le compte par défaut.</p><div class="grid two">
      ${sel('Compte débit', 'CompteDebit', [['', '— par défaut —']].concat(accounts), r.CompteDebit || '')}${sel('Compte crédit', 'CompteCredit', [['', '— par défaut —']].concat(accounts), r.CompteCredit || '')}</div></form>`,
    buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => { const f = $('#rf3'); await api('compta:rubSave', { RubriqueId: r.Id, CompteDebit: f.CompteDebit.value, CompteCredit: f.CompteCredit.value }); return done('Enregistré.'); } }] });
  }; });
  const editCompte = (c) => openModal({ title: c ? `Compte ${c.Compte}` : 'Nouveau compte', body: `<form id="cpf"><div class="grid two">
    ${c ? `<label class="f"><span>Compte</span><input value="${esc(c.Compte)}" disabled></label>` : inp('Numéro de compte *', 'Compte', '', 'text', 'required pattern="[0-9]{1,20}" maxlength="20"')}
    ${inp('Libellé *', 'Libelle', c ? c.Libelle : '', 'text', 'required maxlength="150"')}${c ? chk('Actif', 'Actif', c.Actif) : ''}</div></form>`,
  buttons: [{ label: 'Annuler', onClick: () => true }, { label: 'Enregistrer', cls: 'p', onClick: async () => { const f = $('#cpf'); if (!f.reportValidity()) return false; const d = formData(f); if (c) d.Compte = c.Compte; else d.Nouveau = true; await api('compta:planSave', d); return done('Enregistré.'); } }] });
  if ($('#addpc')) $('#addpc').onclick = () => editCompte(null);
  document.querySelectorAll('[data-epc]').forEach((b) => { b.onclick = () => editCompte(plan.find((x) => x.Compte === b.dataset.epc)); });
}

// ───────────── Rapports ─────────────
const RAP_TABS = [
  ['journal', 'Journal de paie'],
  ['annuel', 'Récapitulatif annuel'],
  ['rubriques', 'Par rubrique'],
  ['ecarts', 'Comparaison M-1'],
  ['cotisations', 'IPRES / CSS / IPM'],
  ['impots', 'IR / TRIMF / CFCE'],
  ['historique', 'Historique employé'],
  ['employes', 'Liste des employés'],
  ['conges', 'Congés & absences'],
  ['prets', 'Prêts du personnel'],
];

function fmtRapCell(col, val) {
  if (val == null || val === '') return '';
  if (col.format === 'money') return fmt(val);
  if (col.format === 'num') return String(Number(val)).replace('.', ',');
  if (col.format === 'date') return fmtDate(val);
  if (col.format === 'bool') return val ? 'Oui' : 'Non';
  return String(val);
}

function renderRapTable(columns, rows, totals, emptyMsg, maxHeight = '') {
  const head = columns.map((c) => `<th class="${c.align === 'n' ? 'n' : ''}">${esc(c.label)}</th>`).join('');
  const body = rows.length
    ? rows.map((r) => `<tr>${columns.map((c) => {
      const txt = esc(fmtRapCell(c, r[c.key]));
      return `<td class="${c.align === 'n' ? 'n' : ''}">${c.bold ? `<b>${txt}</b>` : txt}</td>`;
    }).join('')}</tr>`).join('')
      + (totals ? `<tr class="tot">${columns.map((c) => `<td class="${c.align === 'n' ? 'n' : ''}">${totals[c.key] === undefined ? '' : esc(fmtRapCell(c, totals[c.key]))}</td>`).join('')}</tr>` : '')
    : `<tr><td colspan="${columns.length}" class="empty">${esc(emptyMsg || 'Aucune donnée.')}</td></tr>`;
  return `<div class="tw" ${maxHeight ? `style="max-height:${maxHeight}"` : ''}><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

// ───────────── Déclarations sur salaires ─────────────
const DECLS = [['decl_ir', 'Impôt sur le revenu'], ['decl_trimf', 'TRIMF'], ['decl_cfce', 'CFCE'], ['decl_ipres_css', 'IPRES & CSS'], ['decl_ipm', 'IPM'], ['decl_1024', 'État 1024 (annuel)']];
const DECL_AIDE = {
  decl_ir: 'IR retenu sur les salaires de la période, à reverser à la DGID.',
  decl_trimf: 'TRIMF retenue sur les salaires de la période, à reverser à la DGID.',
  decl_cfce: 'Contribution à la charge de l\'employeur, calculée sur la masse salariale soumise.',
  decl_ipres_css: 'Cotisations salariales et patronales IPRES (régime général et cadres) et cotisations patronales CSS (prestations familiales, accidents du travail).',
  decl_ipm: 'Cotisations salariales et patronales à l\'institut de prévoyance maladie.',
  decl_1024: 'État récapitulatif annuel (DGID) : choisissez l\'exercice. Les montants viennent des bulletins ; saisissez les dates de versement, les numéros de quittance et, s\'il y a lieu, l\'ajustement et les commissions avec « Versements et quittances ».',
};
const declPayload = (tab) => (tab === 'decl_1024' ? { annee: state.declAnnee, moisDebut: 1, moisFin: 12 } : { annee: state.declAnnee, moisDebut: state.declDebut, moisFin: state.declFin });

async function pageDeclarations() {
  const tab = state.declTab;
  const moisOpts = (sel) => MOIS.map((m, i) => `<option value="${i + 1}" ${i + 1 === sel ? 'selected' : ''}>${m}</option>`).join('');
  const annuel = tab === 'decl_1024';
  $('#page').innerHTML = `
    <div class="tabs">${DECLS.map(([id, t]) => `<button data-dtab="${id}" class="${tab === id ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div class="bar">
      <input id="da" type="number" value="${state.declAnnee}" min="2000" max="2100" title="Année">
      ${annuel ? '' : `<label class="muted">de</label><select id="dm1" title="Mois de début">${moisOpts(state.declDebut)}</select><label class="muted">à</label><select id="dm2" title="Mois de fin">${moisOpts(state.declFin)}</select>`}
      <span class="sp"></span>
      ${annuel && can('paie') ? '<button id="d_vers">Versements et quittances…</button>' : ''}
      ${can('export') ? '<button id="d_csv">Exporter CSV</button><button class="p" id="d_pdf">Exporter PDF</button>' : ''}
    </div>
    <p class="muted" style="margin:4px 0 8px">${esc(DECL_AIDE[tab])}</p>
    <div id="d_body"><p class="muted">Chargement…</p></div>`;
  document.querySelectorAll('[data-dtab]').forEach((b) => { b.onclick = () => { state.declTab = b.dataset.dtab; guard(pageDeclarations)(); }; });

  const refresh = guard(async () => {
    $('#d_body').innerHTML = '<p class="muted">Chargement…</p>';
    const rep = await api('rapport:data', tab, declPayload(tab));
    const kpis = rep.kpis && rep.kpis.length ? `<div class="kpis">${rep.kpis.map((k) => `<div class="kpi ${esc(k.tone || '')}"><div class="kl">${esc(k.label)}</div><div class="kv">${esc(k.value)}</div></div>`).join('')}</div>` : '';
    const sec = rep.secondaryTable && rep.secondaryTable.rows && rep.secondaryTable.rows.length
      ? `<h3 class="rap-sec">${esc(rep.secondaryTable.title)}</h3>${renderRapTable(rep.secondaryTable.columns, rep.secondaryTable.rows, rep.secondaryTable.totals, '', 'none')}` : '';
    const info = rep.infoBlock && rep.infoBlock.length ? `<div class="info1024">${rep.infoBlock.map((i) => `<div><span>${esc(i.label)}</span><b>${esc(i.value)}</b></div>`).join('')}</div>` : '';
    const first = rep.firstTable && rep.firstTable.rows && rep.firstTable.rows.length
      ? `<h3 class="rap-sec">${esc(rep.firstTable.title)}</h3>${renderRapTable(rep.firstTable.columns, rep.firstTable.rows, rep.firstTable.totals, '', 'none')}` : '';
    const ctl = rep.controle && (rep.controle.ir || rep.controle.trimf || rep.controle.cfce)
      ? `<div class="banner">Les totaux par salarié et les totaux mensuels diffèrent (IR ${fmt(rep.controle.ir)}, TRIMF ${fmt(rep.controle.trimf)}, CFCE ${fmt(rep.controle.cfce)}). Vérifiez les bulletins.</div>` : '';
    const main = rep.mainTitle && rep.rows.length ? `<h3 class="rap-sec">${esc(rep.mainTitle)}</h3>` : '';
    $('#d_body').innerHTML = `<div class="bar" style="margin-bottom:8px"><h2>${esc(rep.title)}</h2></div><p class="rap-sub">${esc(rep.subtitle)}</p>${ctl}${info || kpis}${first}${main}${renderRapTable(rep.columns, rep.rows, rep.totals, rep.emptyMessage)}${sec}`;
  });
  if ($('#d_vers')) $('#d_vers').onclick = guard(() => openVersements1024(state.declAnnee, refresh));
  $('#da').onchange = () => { state.declAnnee = Number($('#da').value) || state.declAnnee; refresh(); };
  if ($('#dm1')) $('#dm1').onchange = () => { state.declDebut = Number($('#dm1').value); if (state.declFin < state.declDebut) { state.declFin = state.declDebut; $('#dm2').value = state.declFin; } refresh(); };
  if ($('#dm2')) $('#dm2').onchange = () => { state.declFin = Number($('#dm2').value); if (state.declDebut > state.declFin) { state.declDebut = state.declFin; $('#dm1').value = state.declDebut; } refresh(); };
  const exp = (id, ch, msg) => { if ($(id)) $(id).onclick = guard(async () => { const btn = $(id); btn.disabled = true; try { const r = await api(ch, tab, declPayload(tab)); if (r.saved) toast(msg); } finally { btn.disabled = false; } }); };
  exp('#d_csv', 'rapport:csv', 'Fichier CSV enregistré.');
  exp('#d_pdf', 'rapport:pdf', 'PDF enregistré.');
  await refresh();
}

/** État 1024 : dates de versement, quittances, observations, ajustement et commissions de l'exercice. */
async function openVersements1024(annee, apres) {
  const d = await api('decl:1024', annee);
  const aj = (m) => m.Mois === 13;
  const ligne = (m) => `<tr data-m="${m.Mois}"><td><b>${esc(m.MoisLib)}</b></td>
    <td class="n">${aj(m) ? `<input class="v_ir" type="number" step="1" value="${m.IR || ''}" style="width:96px">` : fmt(m.IR)}</td>
    <td class="n">${aj(m) ? `<input class="v_tr" type="number" step="1" value="${m.TRIMF || ''}" style="width:76px">` : fmt(m.TRIMF)}</td>
    <td class="n">${aj(m) ? `<input class="v_cf" type="number" step="1" value="${m.CFCE || ''}" style="width:88px">` : fmt(m.CFCE)}</td>
    <td><input class="v_dt" type="date" style="width:140px" value="${esc(m.DateVersement || '')}"></td>
    <td><input class="v_q" type="text" maxlength="40" value="${esc(m.Quittance || '')}" style="width:96px"></td>
    <td><input class="v_o" type="text" maxlength="200" value="${esc(m.Observations || '')}" style="width:110px"></td></tr>`;
  openModal({
    title: `État 1024 — versements ${annee}`, wide: true,
    body: `<p class="muted" style="margin-top:0">IR, TRIMF et CFCE viennent des bulletins calculés. Saisissez la date de chaque versement et le numéro de la quittance de la DGID. La ligne « Ajustement » sert à déclarer une régularisation.</p>
      <div class="tw v1024" style="max-height:none"><table><thead><tr><th>Mois</th><th class="n">IR</th><th class="n">TRIMF</th><th class="n">CFCE</th><th>Date du versement</th><th>N° de quittance</th><th>Observations</th></tr></thead>
      <tbody>${d.mois.map(ligne).join('')}</tbody></table></div>
      <div class="grid two" style="margin-top:12px">${inp('Commissions, honoraires et redevances versés (art. 185 CGI), FCFA', 'v_comm', d.commissions || '', 'number', 'min="0" step="1"')}</div>`,
    buttons: [{ label: 'Annuler', onClick: () => true }, {
      label: 'Enregistrer', cls: 'p', onClick: async () => {
        const root = document.querySelector('.dlg');
        const mois = [...root.querySelectorAll('tr[data-m]')].map((tr) => ({
          Mois: Number(tr.dataset.m), DateVersement: tr.querySelector('.v_dt').value, Quittance: tr.querySelector('.v_q').value, Observations: tr.querySelector('.v_o').value,
          IR: tr.querySelector('.v_ir') ? tr.querySelector('.v_ir').value : null, TRIMF: tr.querySelector('.v_tr') ? tr.querySelector('.v_tr').value : null, CFCE: tr.querySelector('.v_cf') ? tr.querySelector('.v_cf').value : null,
        }));
        await api('decl:1024Save', annee, { mois, commissions: root.querySelector('[name=v_comm]').value });
        toast('Versements enregistrés.'); if (apres) apres(); return true;
      },
    }],
  });
}

function rapFiltersPayload(tab) {
  const base = { employeId: state.rapEmp || null, categorie: state.rapCat || null };
  if (tab === 'journal') return { ...base, annee: state.rapAnnee, mois: state.rapMois };
  if (tab === 'annuel') return { ...base, annee: state.rapAnnee, moisDebut: state.rapAnnDebut, moisFin: state.rapAnnFin, vue: state.rapAnnuelVue };
  if (tab === 'historique') return { ...base, annee: state.rapAnnee, moisDebut: state.rapAnnDebut, moisFin: state.rapAnnFin };
  if (tab === 'cotisations') return { ...base, annee: state.rapAnnee, moisDebut: state.rapPerDebut, moisFin: state.rapPerFin, organisme: state.rapOrg };
  if (tab === 'impots' || tab === 'rubriques') return { ...base, annee: state.rapAnnee, moisDebut: state.rapPerDebut, moisFin: state.rapPerFin };
  if (tab === 'ecarts') return { ...base, annee: state.rapAnnee, mois: state.rapMois, seuil: state.rapSeuil == null ? 5 : state.rapSeuil, vue: state.rapEcartVue || 'ecarts' };
  if (tab === 'employes') return { ...base, actif: state.rapActif };
  if (tab === 'conges') return { ...base, dateDebut: state.rapDateDebut, dateFin: state.rapDateFin, statut: state.rapCongeStatut || null, vue: state.rapCongeVue };
  if (tab === 'prets') return { ...base, vue: state.rapPretVue, etatPret: state.rapPretEtat };
  return base;
}

async function pageRapports() {
  const opts = await api('rapport:filters');
  const tab = state.rapTab;
  const moisOpts = (selected) => MOIS.map((m, i) => `<option value="${i + 1}" ${i + 1 === selected ? 'selected' : ''}>${m}</option>`).join('');
  const empOpts = `<option value="">Tous les employés</option>${opts.employes.map((e) => `<option value="${e.Id}" ${String(state.rapEmp) === String(e.Id) ? 'selected' : ''}>${esc(e.Nom)} ${esc(e.Prenom)} (${esc(e.Matricule)})${e.Actif ? '' : ' — inactif'}</option>`).join('')}`;
  const catOpts = `<option value="">Toutes catégories</option>${opts.categories.map((c) => `<option value="${esc(c.Code)}" ${state.rapCat === c.Code ? 'selected' : ''}>${esc(c.Code)} — ${esc(c.Libelle)}</option>`).join('')}`;
  const anneeInp = `<input id="ra" type="number" value="${state.rapAnnee}" min="2000" max="2100" title="Année">`;

  let spec = '';
  if (tab === 'journal') {
    spec = `<select id="rm" title="Mois">${moisOpts(state.rapMois)}</select>${anneeInp}`;
  } else if (tab === 'ecarts') {
    spec = `<select id="rm" title="Mois comparé au mois précédent">${moisOpts(state.rapMois)}</select>${anneeInp}`
      + `<label class="muted">écart à partir de</label><input id="rsl" type="number" min="0" step="1" value="${state.rapSeuil == null ? 5 : state.rapSeuil}" style="width:64px" title="Variation du net signalée (%)"><span class="muted">%</span>`
      + `<select id="rev" title="Agents affichés"><option value="ecarts" ${state.rapEcartVue !== 'tous' ? 'selected' : ''}>Agents à vérifier</option><option value="tous" ${state.rapEcartVue === 'tous' ? 'selected' : ''}>Tous les agents</option></select>`;
  } else if (tab === 'annuel' || tab === 'historique') {
    spec = `${anneeInp}<label class="muted">de</label><select id="rm1" title="Mois de début">${moisOpts(state.rapAnnDebut)}</select><label class="muted">à</label><select id="rm2" title="Mois de fin">${moisOpts(state.rapAnnFin)}</select>`;
    if (tab === 'annuel') {
      spec += `<select id="rv" title="Regroupement"><option value="mois" ${state.rapAnnuelVue === 'mois' ? 'selected' : ''}>Par mois</option><option value="employe" ${state.rapAnnuelVue === 'employe' ? 'selected' : ''}>Par employé</option></select>`;
    }
  } else if (tab === 'cotisations' || tab === 'impots' || tab === 'rubriques') {
    spec = `${anneeInp}<label class="muted">de</label><select id="rm1" title="Mois de début">${moisOpts(state.rapPerDebut)}</select><label class="muted">à</label><select id="rm2" title="Mois de fin">${moisOpts(state.rapPerFin)}</select>`;
    if (tab === 'cotisations') {
      spec += `<select id="ro" title="Organisme">${[['TOUS', 'Tous organismes'], ['IPRES', 'IPRES'], ['CSS', 'CSS'], ['IPM', 'IPM']].map(([v, l]) => `<option value="${v}" ${state.rapOrg === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    }
  } else if (tab === 'employes') {
    spec = `<select id="ract" title="État">${[['1', 'Actifs uniquement'], ['0', 'Inactifs uniquement'], ['ALL', 'Actifs et inactifs']].map(([v, l]) => `<option value="${v}" ${state.rapActif === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  } else if (tab === 'prets') {
    spec = `<select id="rpv" title="Vue"><option value="situation" ${state.rapPretVue !== 'echeances' ? 'selected' : ''}>Situation des prêts</option><option value="echeances" ${state.rapPretVue === 'echeances' ? 'selected' : ''}>Échéances payées</option></select>`
      + `<select id="rpe" title="État du prêt">${[['TOUS', 'Tous les prêts'], ['ENCOURS', 'En cours (reste à rembourser)'], ['SOLDE', 'Soldés']].map(([v, l]) => `<option value="${v}" ${state.rapPretEtat === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  } else if (tab === 'conges') {
    const soldes = state.rapCongeVue === 'soldes';
    spec = `<select id="rcv" title="Vue"><option value="demandes" ${!soldes ? 'selected' : ''}>Demandes et absences</option><option value="soldes" ${soldes ? 'selected' : ''}>Soldes de congés payés</option></select>`
      + (soldes
        ? `<label class="muted">au</label><input id="rd2" type="date" value="${esc(state.rapDateFin)}">`
        : `<label class="muted">du</label><input id="rd1" type="date" value="${esc(state.rapDateDebut)}"><label class="muted">au</label><input id="rd2" type="date" value="${esc(state.rapDateFin)}">`
          + `<select id="rst" title="Statut"><option value="">Tous les statuts</option>${Object.entries(STATUT_LABEL).map(([k, v]) => `<option value="${k}" ${state.rapCongeStatut === k ? 'selected' : ''}>${v}</option>`).join('')}</select>`);
  }

  $('#page').innerHTML = `
    <div class="tabs">${RAP_TABS.map(([id, t]) => `<button data-rtab="${id}" class="${tab === id ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div class="bar">${spec}
      <select id="re" title="Employé">${empOpts}</select>
      <select id="rc" title="Catégorie">${catOpts}</select>
      <span class="sp"></span>
      ${can('export') ? '<button id="rap_csv">Exporter CSV</button><button class="p" id="rap_pdf">Exporter PDF</button>' : ''}
    </div>
    <div id="rap_body"><p class="muted">Chargement…</p></div>`;

  document.querySelectorAll('[data-rtab]').forEach((b) => { b.onclick = () => { state.rapTab = b.dataset.rtab; guard(pageRapports)(); }; });

  const refresh = guard(async () => {
    $('#rap_body').innerHTML = '<p class="muted">Chargement…</p>';
    const rep = await api('rapport:data', tab, rapFiltersPayload(tab));
    const kpis = rep.kpis && rep.kpis.length
      ? `<div class="kpis">${rep.kpis.map((k) => `<div class="kpi ${esc(k.tone || '')}"><div class="kl">${esc(k.label)}</div><div class="kv">${esc(k.value)}</div></div>`).join('')}</div>`
      : '';
    const sec = rep.secondaryTable && rep.secondaryTable.rows && rep.secondaryTable.rows.length
      ? `<h3 class="rap-sec">${esc(rep.secondaryTable.title)}</h3>${renderRapTable(rep.secondaryTable.columns, rep.secondaryTable.rows, rep.secondaryTable.totals, '', 'none')}`
      : '';
    $('#rap_body').innerHTML = `<div class="bar" style="margin-bottom:8px"><h2>${esc(rep.title)}</h2></div>
      <p class="rap-sub">${esc(rep.subtitle)}</p>
      ${kpis}
      ${renderRapTable(rep.columns, rep.rows, rep.totals, rep.emptyMessage)}
      ${sec}`;
  });

  if ($('#rm')) $('#rm').onchange = () => { state.rapMois = Number($('#rm').value); refresh(); };
  if ($('#ra')) $('#ra').onchange = () => { state.rapAnnee = Number($('#ra').value) || state.rapAnnee; refresh(); };
  if ($('#rm1')) $('#rm1').onchange = () => {
    const v = Number($('#rm1').value);
    if (tab === 'annuel' || tab === 'historique') { state.rapAnnDebut = v; if (state.rapAnnFin < v) { state.rapAnnFin = v; $('#rm2').value = v; } }
    else { state.rapPerDebut = v; if (state.rapPerFin < v) { state.rapPerFin = v; $('#rm2').value = v; } }
    refresh();
  };
  if ($('#rm2')) $('#rm2').onchange = () => {
    const v = Number($('#rm2').value);
    if (tab === 'annuel' || tab === 'historique') { state.rapAnnFin = v; if (state.rapAnnDebut > v) { state.rapAnnDebut = v; $('#rm1').value = v; } }
    else { state.rapPerFin = v; if (state.rapPerDebut > v) { state.rapPerDebut = v; $('#rm1').value = v; } }
    refresh();
  };
  if ($('#rv')) $('#rv').onchange = () => { state.rapAnnuelVue = $('#rv').value; refresh(); };
  if ($('#rsl')) $('#rsl').onchange = () => { state.rapSeuil = Math.max(0, Number($('#rsl').value) || 0); refresh(); };
  if ($('#rev')) $('#rev').onchange = () => { state.rapEcartVue = $('#rev').value; refresh(); };
  if ($('#ro')) $('#ro').onchange = () => { state.rapOrg = $('#ro').value; refresh(); };
  if ($('#rpv')) $('#rpv').onchange = () => { state.rapPretVue = $('#rpv').value; refresh(); };
  if ($('#rpe')) $('#rpe').onchange = () => { state.rapPretEtat = $('#rpe').value; refresh(); };
  if ($('#ract')) $('#ract').onchange = () => { state.rapActif = $('#ract').value; refresh(); };
  if ($('#rcv')) $('#rcv').onchange = () => { state.rapCongeVue = $('#rcv').value; guard(pageRapports)(); };
  if ($('#rd1')) $('#rd1').onchange = () => { state.rapDateDebut = $('#rd1').value || state.rapDateDebut; refresh(); };
  if ($('#rd2')) $('#rd2').onchange = () => { state.rapDateFin = $('#rd2').value || state.rapDateFin; refresh(); };
  if ($('#rst')) $('#rst').onchange = () => { state.rapCongeStatut = $('#rst').value; refresh(); };
  $('#re').onchange = () => { state.rapEmp = $('#re').value; refresh(); };
  $('#rc').onchange = () => { state.rapCat = $('#rc').value; refresh(); };

  if ($('#rap_csv')) $('#rap_csv').onclick = guard(async () => {
    const btn = $('#rap_csv'); btn.disabled = true;
    try { const r = await api('rapport:csv', tab, rapFiltersPayload(tab)); if (r.saved) toast('Fichier CSV enregistré.'); }
    finally { btn.disabled = false; }
  });
  if ($('#rap_pdf')) $('#rap_pdf').onclick = guard(async () => {
    const btn = $('#rap_pdf'); btn.disabled = true;
    try { const r = await api('rapport:pdf', tab, rapFiltersPayload(tab)); if (r.saved) toast('PDF enregistré.'); }
    finally { btn.disabled = false; }
  });

  await refresh();
}

// ───────────── Démarrage ─────────────
(async () => {
  try {
    state.info = await api('app:info');
    const st = await api('auth:status');
    if (st.user) { state.user = st.user; suiteConnexion(); } else showLogin(st.needsAdmin);
  } catch (e) {
    $('#root').innerHTML = `<div class="login solo"><div class="card"><h1>PaieGestion</h1><p>Impossible de démarrer.</p><div class="msg">${esc(e.message)}</div><div class="row"><button id="cfg" class="p">Configuration SQL Server</button></div></div></div>`;
    $('#cfg').onclick = () => window.paie.call('app:openSetup');
  }
})();


// ───────────── Fin d'année : assistant (src/main/finAnnee.js) ─────────────
const FA_STATUT = { ok: ['Terminé', 'ok'], afaire: ['À faire', 'err'], attention: ['À vérifier', 'warn'], info: ['Conseil', 'info'] };
async function pageFinAnnee() {
  const now = new Date();
  if (!state.faAnnee) state.faAnnee = now.getMonth() <= 2 ? now.getFullYear() - 1 : now.getFullYear();
  const b = await api('annee:bilan', state.faAnnee);
  const annees = []; for (let a = now.getFullYear() + 1; a >= now.getFullYear() - 4; a--) annees.push(a);
  const pages = new Set(visiblePages().map((p) => p.id));
  $('#page').innerHTML = `<div class="bar"><h2>Fin d'année</h2>
      <span class="sp"></span><label class="inl">Exercice <select id="fa_a">${annees.map((a) => `<option ${a === b.annee ? 'selected' : ''}>${a}</option>`).join('')}</select></label></div>
    <p class="muted" style="margin-top:-6px">Ce qu'il reste à faire pour terminer l'exercice et ouvrir janvier. L'assistant ne modifie rien : chaque ligne mène à la page où l'on agit.</p>
    <div class="banner ${b.termine ? 'ok' : 'err'}">${b.termine ? `${icon('check', 16)} Exercice ${b.annee} terminé${b.attention ? ` — ${b.attention} point(s) à vérifier` : ''}.` : `${icon('alert', 16)} ${b.afaire} étape(s) à terminer avant d'ouvrir janvier ${b.annee + 1}${b.attention ? `, ${b.attention} point(s) à vérifier` : ''}.`}</div>
    <ol class="fa">${b.etapes.map((e) => `<li class="fa-${FA_STATUT[e.statut][1]}"><div class="fa-t"><b>${esc(e.titre)}</b><span class="badge ${FA_STATUT[e.statut][1]}">${FA_STATUT[e.statut][0]}</span><span class="sp"></span>
        ${e.page && pages.has(e.page) && e.statut !== 'ok' ? `<button class="s" data-fago="${e.page}">Ouvrir ${esc((PAGES.find((p) => p.id === e.page) || {}).t || '')} ${icon('arrow', 14)}</button>` : ''}</div>
      <p>${esc(e.message)}</p>${(e.details || []).length ? `<ul>${e.details.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ol>`;
  $('#fa_a').onchange = guard(async () => { state.faAnnee = Number($('#fa_a').value); await pageFinAnnee(); });
  document.querySelectorAll('[data-fago]').forEach((x) => { x.onclick = () => go(x.dataset.fago); });
}

// ───────────── Aide intégrée (renderer/aide.js) ─────────────
function pageAide() {
  const fiches = typeof AIDE !== 'undefined' ? AIDE : [];
  const cible = state.aideFiche; state.aideFiche = null;
  $('#page').innerHTML = `<div class="bar"><h2>Aide</h2><span class="sp"></span><input id="aide_q" type="search" placeholder="Rechercher (ex. : clôture, 1024, sauvegarde)" style="min-width:300px;max-width:none"></div>
    <p class="muted" style="margin-top:-6px">Fiches pratiques. Le bouton ${icon('help', 14)} en haut de chaque page ouvre directement la fiche de cette page.</p>
    <div class="aide"><nav class="aide-som">${fiches.map((f) => `<a href="#" data-af="${f.id}">${esc(f.titre)}</a>`).join('')}</nav>
      <div class="aide-fiches">${fiches.map((f) => `<section class="dcard aide-f" id="aide-${f.id}"><h2>${esc(f.titre)}</h2>${f.html}</section>`).join('')}
      <p class="empty" id="aide_vide" hidden>Aucune fiche ne contient ce mot.</p></div></div>`;
  const sans = (t) => String(t).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  $('#aide_q').oninput = () => {
    const q = sans($('#aide_q').value.trim()); let n = 0;
    fiches.forEach((f) => { const el = $(`#aide-${f.id}`); const vu = !q || sans(el.textContent).includes(q); el.hidden = !vu; if (vu) n++; });
    $('#aide_vide').hidden = n > 0;
  };
  document.querySelectorAll('[data-af]').forEach((a) => { a.onclick = (ev) => { ev.preventDefault(); const el = $(`#aide-${a.dataset.af}`); el.hidden = false; el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }; });
  if (cible && $(`#aide-${cible}`)) { const el = $(`#aide-${cible}`); el.classList.add('vise'); setTimeout(() => el.scrollIntoView({ block: 'start' }), 0); }
}
