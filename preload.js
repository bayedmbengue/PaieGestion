'use strict';
// Pont sécurisé : l'interface n'a PAS accès à Node. Seuls ces canaux (liste blanche) sont appelables.
const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = new Set([
  'auth:status', 'auth:createAdmin', 'auth:login', 'auth:logout', 'auth:changePassword',
  'paie:controles', 'annee:bilan', 'ayant:list', 'ayant:save', 'ayant:delete', 'emp:echeances', 'compta:provision', 'compta:provisionExport', 'fin:calcul', 'fin:reporter', 'fin:pdf', 'conge:allocation', 'conge:allocationReporter', 'paie:validation', 'paie:valider', 'paie:rejeter', 'backup:auto', 'backup:autoSave', 'backup:autoRun', 'backup:cleCreer', 'backup:cleSupprimer', 'decl:1024', 'decl:1024Save', 'auth:verify2fa', 'auth:totpStart', 'auth:totpConfirm', 'auth:totpStatus', 'auth:totpNewCodes', 'auth:totpDisable', 'users:reset2fa',
  'emp:list', 'emp:get', 'emp:save', 'emp:deactivate', 'emp:parts',
  'rub:list', 'rub:all', 'rub:save', 'emprub:list', 'emprub:save', 'emprub:close', 'emprub:delete',
  'per:get', 'per:open', 'per:close', 'per:archive', 'per:ouverte', 'per:reopen', 'var:list', 'var:save', 'var:delete', 'pres:list', 'pres:save', 'pres:delete', 'cumul:list', 'cumul:save', 'cumul:delete', 'cumul:import',
  'paie:calculer', 'paie:journal', 'paie:detail', 'paie:pdf', 'paie:csv',
  'params:list', 'params:save', 'params:delete', 'ent:get', 'ent:save',
  'users:list', 'users:create', 'users:setActive', 'users:resetPassword', 'users:unlock',
  'audit:list', 'audit:csv', 'backup:state', 'backup:setFolder', 'backup:run', 'backup:restoreScript', 'backup:reminder', 'diag:run', 'params:aValider',
  'pret:detail', 'pret:rembourser', 'pret:annuler', 'excl:list', 'excl:add', 'excl:remove', 'emprub:tableau', 'emprub:tableauMaj', 'treiz:detail', 'treiz:save', 'conv:detail', 'conv:choisir', 'conv:regle', 'conv:verifier', 'conv:grille', 'conv:grilleSuppr', 'conv:regleSuppr',
  'contrat:rappel', 'contrat:rappelAppliquer', 'acompte:list', 'acompte:save', 'acompte:delete', 'acompte:recu', 'simu:netBrut', 'import:modele', 'import:colonnes', 'import:analyser', 'import:executer',
  'cat:list', 'cat:save',
  'conge:types', 'conge:typeSave', 'conge:list', 'conge:jours', 'conge:save', 'conge:statut', 'conge:delete', 'conge:soldes', 'conge:soldeInit',
  'compta:ecritures', 'compta:reverser', 'compta:plan', 'compta:planSave', 'compta:rubriques', 'compta:rubSave', 'compta:params', 'compta:paramSave',
  'compta:csv', 'compta:pdf', 'compta:virements',
  'rapport:filters', 'rapport:data', 'rapport:csv', 'rapport:pdf',
  'app:info', 'app:openSetup',
]);

contextBridge.exposeInMainWorld('paie', {
  call: (channel, ...args) => {
    if (!CHANNELS.has(channel)) return Promise.resolve({ ok: false, error: 'Canal non autorisé : ' + channel });
    return ipcRenderer.invoke(channel, ...args);
  },
  setup: {
    state: () => ipcRenderer.invoke('setup:state'),
    test: (cfg) => ipcRenderer.invoke('setup:test', cfg),
    save: (cfg) => ipcRenderer.invoke('setup:save', cfg),
  },
});
