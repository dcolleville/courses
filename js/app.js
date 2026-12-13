// Listes partagées : application web installable (PWA) avec synchronisation Firebase.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInAnonymously, GoogleAuthProvider,
  linkWithPopup, signInWithPopup, signInWithCredential, signOut, connectAuthEmulator
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, getDoc, getDocs, addDoc, updateDoc, deleteDoc, onSnapshot,
  query, where, serverTimestamp, arrayUnion, arrayRemove, writeBatch, connectFirestoreEmulator
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { qrcode } from "./vendor/qrcode.mjs";

// ---------- Écran d'erreur au démarrage ----------
function showStartupError(title, message, retry = true) {
  const v = document.getElementById("view-loading");
  v.dataset.error = "1";
  const t = document.getElementById("loading-title");
  t.textContent = title;
  t.hidden = false;
  document.getElementById("loading-msg").textContent = message;
  document.getElementById("loading-retry").hidden = !retry;
  for (const view of document.querySelectorAll(".view")) view.hidden = view !== v;
}

// ---------- Initialisation ----------
if (Object.values(firebaseConfig).some((v) => String(v).includes("A_REMPLACER"))) {
  showStartupError(
    "Firebase n'est pas configuré",
    "Renseigne les identifiants du projet Firebase dans le fichier js/firebase-config.js (voir le README).",
    false
  );
  throw new Error("firebase-config.js non renseigné");
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
auth.languageCode = "fr";
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});

// Mode test en local uniquement : http://localhost:xxxx/?emulateurs utilise les émulateurs Firebase.
if (["localhost", "127.0.0.1"].includes(location.hostname) && new URLSearchParams(location.search).has("emulateurs")) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
}

const state = {
  user: null,
  lists: new Map(),          // listId -> données de la liste
  invitations: new Map(),    // listId -> données (listes où mon e-mail est invité)
  currentListId: null,
  items: [],
  editingItemId: null,
  pendingItemsRender: false,
  unsubLists: null,
  unsubInvites: null,
  unsubItems: null,
  started: false
};

// ---------- Utilitaires ----------
const $ = (sel) => document.querySelector(sel);

// Construit un élément DOM (le texte passe toujours par textContent : pas d'injection HTML possible).
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
}

function fail(err, msg = "Une erreur est survenue") {
  console.error(err);
  toast(err?.code === "unavailable" ? "Hors ligne : la modification sera envoyée plus tard" : msg);
}

function myName() {
  return localStorage.getItem("prenom") || state.user?.displayName || "Moi";
}

function myEmail() {
  const u = state.user;
  return u && !u.isAnonymous && u.email ? u.email.toLowerCase() : null;
}

function showView(id) {
  for (const v of document.querySelectorAll(".view")) v.hidden = v.id !== id;
}

// ---------- Boîtes de dialogue ----------
function promptDialog({ title, text = "", value = "", placeholder = "", okLabel = "OK", type = "text", maxlength = 100 }) {
  const dlg = $("#dlg-prompt");
  $("#prompt-title").textContent = title;
  $("#prompt-text").textContent = text;
  $("#prompt-text").hidden = !text;
  const input = $("#prompt-input");
  input.value = value;
  input.placeholder = placeholder;
  input.type = type;
  input.maxLength = maxlength;
  $("#prompt-ok").textContent = okLabel;
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => {
      resolve(dlg.returnValue === "ok" ? input.value.trim() : null);
    }, { once: true });
    dlg.returnValue = "";
    dlg.showModal();
    input.focus();
    input.select();
  });
}

function confirmDialog({ title, text, okLabel = "Confirmer" }) {
  const dlg = $("#dlg-confirm");
  $("#confirm-title").textContent = title;
  $("#confirm-text").textContent = text;
  $("#confirm-ok").textContent = okLabel;
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok"), { once: true });
    dlg.returnValue = "";
    dlg.showModal();
  });
}

function menuDialog(title, entries) {
  const dlg = $("#dlg-menu");
  $("#menu-title").textContent = title;
  const box = $("#menu-buttons");
  box.replaceChildren(...entries.map((e, i) =>
    h("button", { value: String(i), class: "btn" + (e.danger ? " danger" : "") }, e.label)));
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => {
      const i = Number.parseInt(dlg.returnValue, 10);
      if (Number.isInteger(i) && entries[i]) entries[i].run();
      resolve();
    }, { once: true });
    dlg.returnValue = "";
    dlg.showModal();
  });
}

// ---------- Authentification ----------
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    stopListeners();
    try {
      await signInAnonymously(auth);
    } catch (e) {
      console.error(e);
      const messages = {
        "auth/network-request-failed": "Le serveur est injoignable. Vérifie ta connexion Internet, puis réessaie.",
        "auth/admin-restricted-operation": "La connexion anonyme n'est pas activée dans Firebase (Authentication > Méthode de connexion > Anonyme).",
        "auth/operation-not-allowed": "La connexion anonyme n'est pas activée dans Firebase (Authentication > Méthode de connexion > Anonyme).",
        "auth/invalid-api-key": "La clé apiKey de js/firebase-config.js est invalide.",
        "auth/api-key-not-valid.-please-pass-a-valid-api-key.": "La clé apiKey de js/firebase-config.js est invalide.",
        "auth/unauthorized-domain": `Le domaine ${location.hostname} n'est pas autorisé dans Firebase (Authentication > Paramètres > Domaines autorisés).`
      };
      showStartupError("Connexion impossible", messages[e.code] || `Erreur : ${e.code || e.message}`);
    }
    return;
  }
  const changed = state.user?.uid !== user.uid;
  state.user = user;
  if (!user.isAnonymous && user.displayName && !localStorage.getItem("prenom")) {
    localStorage.setItem("prenom", user.displayName.split(" ")[0]);
  }
  if (!localStorage.getItem("prenom")) {
    showView("view-welcome");
    return;
  }
  if (changed || !state.started) startApp();
});

async function googleSignIn() {
  const provider = new GoogleAuthProvider();
  const current = auth.currentUser;
  try {
    if (current?.isAnonymous) {
      // On rattache le compte anonyme au compte Google : les listes sont conservées.
      await linkWithPopup(current, provider);
      await auth.currentUser.reload();
      state.user = auth.currentUser;
      if (!localStorage.getItem("prenom") && state.user.displayName) {
        localStorage.setItem("prenom", state.user.displayName.split(" ")[0]);
      }
      toast("Connecté avec Google");
      startApp();
    } else {
      await signInWithPopup(auth, provider);
    }
  } catch (e) {
    if (e.code === "auth/credential-already-in-use") {
      // Ce compte Google existe déjà : on s'y connecte et on y rapatrie les listes du compte anonyme.
      const credential = GoogleAuthProvider.credentialFromError(e);
      const oldListIds = [...state.lists.keys()];
      const result = await signInWithCredential(auth, credential);
      const name = localStorage.getItem("prenom") || result.user.displayName || "Moi";
      for (const listId of oldListIds) {
        try {
          await updateDoc(doc(db, "lists", listId), {
            members: arrayUnion(result.user.uid),
            [`memberNames.${result.user.uid}`]: name
          });
        } catch { /* déjà membre */ }
      }
      toast("Connecté avec Google");
    } else if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") {
      fail(e, "Connexion Google impossible");
    }
  }
}

// ---------- Démarrage et écoute temps réel ----------
function stopListeners() {
  state.unsubLists?.();
  state.unsubInvites?.();
  state.unsubItems?.();
  state.unsubLists = state.unsubInvites = state.unsubItems = null;
  state.lists.clear();
  state.invitations.clear();
  state.started = false;
}

function startApp() {
  stopListeners();
  state.started = true;
  const uid = state.user.uid;

  state.unsubLists = onSnapshot(
    query(collection(db, "lists"), where("members", "array-contains", uid)),
    (snap) => {
      state.lists.clear();
      snap.forEach((d) => state.lists.set(d.id, { id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
      renderHome();
      if (state.currentListId) {
        if (state.lists.has(state.currentListId)) renderListHeader();
        else if (!snap.metadata.fromCache) {
          toast("Tu n'as plus accès à cette liste");
          location.hash = "";
        }
      }
    },
    (e) => fail(e, "Impossible de charger les listes")
  );

  const email = myEmail();
  if (email) {
    state.unsubInvites = onSnapshot(
      query(collection(db, "lists"), where("invitedEmails", "array-contains", email)),
      (snap) => {
        state.invitations.clear();
        snap.forEach((d) => { if (!d.data().members.includes(uid)) state.invitations.set(d.id, { id: d.id, ...d.data() }); });
        renderInvitations();
      },
      (e) => console.warn("Invitations indisponibles", e)
    );
  } else {
    renderInvitations();
  }

  route();
}

// ---------- Navigation (hash) ----------
window.addEventListener("hashchange", () => { if (state.started) route(); });

async function route() {
  const hash = location.hash;
  const joinMatch = hash.match(/^#join=([A-Za-z0-9-]+)/);
  if (joinMatch) {
    history.replaceState(null, "", location.pathname);
    await joinWithCode(joinMatch[1]);
    return;
  }
  const listMatch = hash.match(/^#\/list\/([A-Za-z0-9]+)/);
  if (listMatch) openList(listMatch[1]);
  else closeList();
}

// ---------- Accueil ----------
function renderHome() {
  if (!state.currentListId) showView("view-home");
  const ul = $("#lists");
  const lists = [...state.lists.values()].sort((a, b) => (a.name || "").localeCompare(b.name || "", "fr"));
  ul.replaceChildren(...lists.map((l) => {
    const others = Object.entries(l.memberNames || {})
      .filter(([id]) => id !== state.user.uid && l.members.includes(id))
      .map(([, n]) => n);
    return h("li", { class: "card", onclick: () => { location.hash = `#/list/${l.id}`; } },
      h("div", { class: "title" }, l.name),
      h("div", { class: "sub" }, others.length ? `Partagée avec ${others.join(", ")}` : "Pas encore partagée"));
  }));
  $("#lists-empty").hidden = lists.length > 0;
}

function renderInvitations() {
  const box = $("#invitations");
  const invites = [...state.invitations.values()];
  box.hidden = invites.length === 0;
  $("#invitations-list").replaceChildren(...invites.map((l) => {
    const owner = l.memberNames?.[l.ownerId] || "Quelqu'un";
    return h("li", { class: "card" },
      h("div", { class: "title" }, l.name),
      h("div", { class: "sub" }, `${owner} t'invite à rejoindre cette liste`),
      h("div", { class: "row" },
        h("button", { class: "btn", onclick: () => declineInvite(l.id) }, "Refuser"),
        h("button", { class: "btn primary", onclick: () => acceptInvite(l.id) }, "Rejoindre")));
  }));
}

async function acceptInvite(listId) {
  try {
    await updateDoc(doc(db, "lists", listId), {
      members: arrayUnion(state.user.uid),
      [`memberNames.${state.user.uid}`]: myName(),
      invitedEmails: arrayRemove(myEmail())
    });
    location.hash = `#/list/${listId}`;
  } catch (e) { fail(e, "Impossible de rejoindre la liste"); }
}

async function declineInvite(listId) {
  try {
    await updateDoc(doc(db, "lists", listId), { invitedEmails: arrayRemove(myEmail()) });
  } catch (e) { fail(e); }
}

// ---------- Codes de partage ----------
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // sans 0/O, 1/I/L pour éviter les confusions

function randomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

function formatCode(code) {
  return code ? `${code.slice(0, 4)}-${code.slice(4)}` : "";
}

async function freshCode() {
  for (let i = 0; i < 5; i++) {
    const code = randomCode();
    const snap = await getDoc(doc(db, "shareCodes", code));
    if (!snap.exists()) return code;
  }
  throw new Error("Impossible de générer un code unique");
}

async function createList() {
  const name = await promptDialog({ title: "Nouvelle liste", placeholder: "Courses, cadeaux de Noël…", okLabel: "Créer" });
  if (!name) return;
  try {
    const uid = state.user.uid;
    const code = await freshCode();
    const listRef = doc(collection(db, "lists"));
    const batch = writeBatch(db);
    batch.set(listRef, {
      name,
      ownerId: uid,
      members: [uid],
      memberNames: { [uid]: myName() },
      invitedEmails: [],
      shareCode: code,
      createdAt: serverTimestamp()
    });
    batch.set(doc(db, "shareCodes", code), { listId: listRef.id, createdBy: uid });
    await batch.commit();
    location.hash = `#/list/${listRef.id}`;
  } catch (e) { fail(e, "Impossible de créer la liste"); }
}

async function joinWithCode(raw) {
  let input = raw;
  if (!input) {
    input = await promptDialog({ title: "Rejoindre une liste", text: "Saisis le code reçu (8 caractères).", placeholder: "ABCD-EFGH", okLabel: "Rejoindre", maxlength: 20 });
    if (!input) return;
  }
  const code = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== 8) { toast("Le code doit contenir 8 caractères"); return; }
  try {
    const snap = await getDoc(doc(db, "shareCodes", code));
    if (!snap.exists()) { toast("Code inconnu ou expiré"); return; }
    const listId = snap.data().listId;
    if (!state.lists.has(listId)) {
      await updateDoc(doc(db, "lists", listId), {
        members: arrayUnion(state.user.uid),
        [`memberNames.${state.user.uid}`]: myName()
      });
      toast("Liste rejointe");
    }
    location.hash = `#/list/${listId}`;
  } catch (e) { fail(e, "Impossible de rejoindre la liste"); }
}

// ---------- Une liste ----------
function openList(listId) {
  if (state.currentListId !== listId) {
    state.unsubItems?.();
    state.currentListId = listId;
    state.items = [];
    state.editingItemId = null;
    $("#items").replaceChildren();
    state.unsubItems = onSnapshot(
      collection(db, "lists", listId, "items"),
      (snap) => {
        state.items = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
        renderItems();
      },
      (e) => {
        if (e.code === "permission-denied") { toast("Liste introuvable"); location.hash = ""; }
        else fail(e, "Impossible de charger la liste");
      }
    );
  }
  renderListHeader();
  showView("view-list");
}

function closeList() {
  state.unsubItems?.();
  state.unsubItems = null;
  state.currentListId = null;
  state.items = [];
  showView("view-home");
  renderHome();
}

function currentList() {
  return state.lists.get(state.currentListId);
}

function renderListHeader() {
  const l = currentList();
  $("#list-title").textContent = l ? l.name : "";
  if ($("#dlg-share").open) renderShare();
}

const ts = (t) => (t && typeof t.toMillis === "function" ? t.toMillis() : 0);

function renderItems() {
  if (state.editingItemId) { state.pendingItemsRender = true; return; }
  state.pendingItemsRender = false;
  const todo = state.items.filter((i) => !i.done).sort((a, b) => ts(a.createdAt) - ts(b.createdAt));
  const done = state.items.filter((i) => i.done).sort((a, b) => ts(a.doneAt) - ts(b.doneAt));
  const nodes = todo.map(itemNode);
  if (done.length) {
    nodes.push(h("li", { class: "done-sep" }, `Acheté (${done.length})`));
    nodes.push(...done.map(itemNode));
  }
  $("#items").replaceChildren(...nodes);
  $("#items-empty").hidden = state.items.length > 0;
}

function itemNode(item) {
  return h("li", { class: "item" + (item.done ? " done" : ""), "data-id": item.id },
    h("button", { class: "check", "aria-label": item.done ? "Marquer comme non acheté" : "Marquer comme acheté", onclick: () => toggleItem(item) }),
    h("span", { class: "text", onclick: (ev) => editItem(item, ev.currentTarget) }, item.text),
    h("button", { class: "del", "aria-label": "Supprimer", onclick: () => deleteItem(item) }, "✕"));
}

function itemRef(id) {
  return doc(db, "lists", state.currentListId, "items", id);
}

// Les écritures sont appliquées localement tout de suite (cache Firestore) et envoyées au serveur
// dès que possible : on ne les attend pas, pour que l'appli reste réactive même hors ligne.
function addItem(text) {
  addDoc(collection(db, "lists", state.currentListId, "items"), {
    text,
    done: false,
    createdAt: serverTimestamp(),
    createdBy: state.user.uid
  }).catch((e) => fail(e, "Impossible d'ajouter l'article"));
}

function toggleItem(item) {
  updateDoc(itemRef(item.id), {
    done: !item.done,
    doneAt: item.done ? null : serverTimestamp(),
    updatedBy: state.user.uid
  }).catch((e) => fail(e));
}

function deleteItem(item) {
  deleteDoc(itemRef(item.id)).catch((e) => fail(e));
}

function editItem(item, span) {
  if (state.editingItemId) return;
  state.editingItemId = item.id;
  const input = h("input", { value: item.text, maxlength: "200", enterkeyhint: "done" });
  span.replaceChildren(input);
  input.focus();
  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const text = input.value.trim();
    state.editingItemId = null;
    if (save && text && text !== item.text) {
      updateDoc(itemRef(item.id), { text, updatedBy: state.user.uid }).catch((e) => fail(e));
    }
    renderItems();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); finish(true); }
    if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

$("#form-add").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#add-input");
  const text = input.value.trim();
  if (!text) return;
  addItem(text);
  input.value = "";
  input.focus();
});

// ---------- Menu d'une liste ----------
function listMenu() {
  const l = currentList();
  if (!l) return;
  const isOwner = l.ownerId === state.user.uid;
  const entries = [
    { label: "Renommer la liste", run: renameList },
    { label: "Supprimer les articles achetés", run: clearDone }
  ];
  if (isOwner) entries.push({ label: "Supprimer la liste", danger: true, run: deleteList });
  else entries.push({ label: "Quitter la liste", danger: true, run: leaveList });
  menuDialog(l.name, entries);
}

async function renameList() {
  const l = currentList();
  const name = await promptDialog({ title: "Renommer la liste", value: l.name, okLabel: "Renommer" });
  if (!name || name === l.name) return;
  updateDoc(doc(db, "lists", l.id), { name }).catch((e) => fail(e));
}

async function clearDone() {
  const done = state.items.filter((i) => i.done);
  if (!done.length) { toast("Aucun article acheté"); return; }
  const ok = await confirmDialog({ title: "Supprimer les articles achetés", text: `${done.length} article(s) seront supprimés pour tous les membres.`, okLabel: "Supprimer" });
  if (!ok) return;
  for (let i = 0; i < done.length; i += 400) {
    const batch = writeBatch(db);
    done.slice(i, i + 400).forEach((it) => batch.delete(itemRef(it.id)));
    batch.commit().catch((e) => fail(e));
  }
}

async function leaveList() {
  const l = currentList();
  const ok = await confirmDialog({ title: "Quitter la liste", text: `Tu ne verras plus « ${l.name} ». Pour revenir, il te faudra à nouveau le code.`, okLabel: "Quitter" });
  if (!ok) return;
  try {
    await updateDoc(doc(db, "lists", l.id), { members: arrayRemove(state.user.uid) });
    location.hash = "";
  } catch (e) { fail(e); }
}

async function deleteList() {
  const l = currentList();
  const ok = await confirmDialog({ title: "Supprimer la liste", text: `« ${l.name} » sera supprimée définitivement, pour tous les membres.`, okLabel: "Supprimer" });
  if (!ok) return;
  try {
    const items = await getDocs(collection(db, "lists", l.id, "items"));
    const refs = items.docs.map((d) => d.ref);
    for (let i = 0; i < refs.length; i += 400) {
      const batch = writeBatch(db);
      refs.slice(i, i + 400).forEach((r) => batch.delete(r));
      await batch.commit();
    }
    const batch = writeBatch(db);
    if (l.shareCode) batch.delete(doc(db, "shareCodes", l.shareCode));
    batch.delete(doc(db, "lists", l.id));
    await batch.commit();
    location.hash = "";
    toast("Liste supprimée");
  } catch (e) { fail(e, "Impossible de supprimer la liste"); }
}

// ---------- Partage ----------
function shareUrl(code) {
  return `${location.origin}${location.pathname}#join=${code}`;
}

function renderShare() {
  const l = currentList();
  if (!l) { $("#dlg-share").close(); return; }
  $("#share-code").textContent = formatCode(l.shareCode);
  const qr = qrcode(0, "M");
  qr.addData(shareUrl(l.shareCode));
  qr.make();
  $("#share-qr").src = qr.createDataURL(6, 2);

  $("#invited-list").replaceChildren(...(l.invitedEmails || []).map((email) =>
    h("li", {}, h("span", {}, `✉️ ${email} (en attente)`),
      h("button", { onclick: () => updateDoc(doc(db, "lists", l.id), { invitedEmails: arrayRemove(email) }).catch((e) => fail(e)) }, "Annuler"))));

  $("#members-list").replaceChildren(...l.members.map((id) =>
    h("li", {}, h("span", {},
      (l.memberNames?.[id] || "Sans nom") +
      (id === l.ownerId ? " (créateur)" : "") +
      (id === state.user.uid ? " (moi)" : "")))));
}

$("#share-link").addEventListener("click", async () => {
  const l = currentList();
  const url = shareUrl(l.shareCode);
  const text = `Rejoins ma liste « ${l.name} » : ouvre ce lien, ou saisis le code ${formatCode(l.shareCode)} dans l'appli.`;
  try {
    if (navigator.share) await navigator.share({ title: l.name, text, url });
    else { await navigator.clipboard.writeText(`${text}\n${url}`); toast("Lien copié"); }
  } catch (e) { if (e.name !== "AbortError") fail(e, "Partage impossible"); }
});

$("#share-renew").addEventListener("click", async () => {
  const l = currentList();
  const ok = await confirmDialog({ title: "Nouveau code", text: "L'ancien code ne fonctionnera plus. Les membres actuels gardent leur accès.", okLabel: "Changer le code" });
  if (!ok) return;
  try {
    const code = await freshCode();
    const batch = writeBatch(db);
    batch.set(doc(db, "shareCodes", code), { listId: l.id, createdBy: state.user.uid });
    batch.update(doc(db, "lists", l.id), { shareCode: code });
    if (l.shareCode) batch.delete(doc(db, "shareCodes", l.shareCode));
    await batch.commit();
  } catch (e) { fail(e, "Impossible de changer le code"); }
});

$("#form-invite").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#invite-email");
  const email = input.value.trim().toLowerCase();
  if (!email) return;
  updateDoc(doc(db, "lists", state.currentListId), { invitedEmails: arrayUnion(email) })
    .then(() => toast("Invitation enregistrée : la personne la verra en se connectant avec Google"))
    .catch((err) => fail(err, "Invitation impossible"));
  input.value = "";
});

$("#share-close").addEventListener("click", () => $("#dlg-share").close());

// ---------- Compte ----------
function openAccount() {
  const u = state.user;
  $("#account-status").textContent = u.isAnonymous
    ? `Prénom : ${myName()}. Tu n'es pas connecté avec Google : si tu effaces les données du navigateur ou changes de téléphone, tu perdras l'accès à tes listes.`
    : `Prénom : ${myName()}. Connecté avec Google (${u.email}).`;
  $("#account-google").hidden = !u.isAnonymous;
  $("#account-signout").hidden = u.isAnonymous;
  $("#dlg-account").showModal();
}

$("#account-close").addEventListener("click", () => $("#dlg-account").close());

$("#account-rename").addEventListener("click", async () => {
  $("#dlg-account").close();
  const name = await promptDialog({ title: "Ton prénom", value: myName(), okLabel: "Enregistrer", maxlength: 40 });
  if (!name) return;
  localStorage.setItem("prenom", name);
  for (const id of state.lists.keys()) {
    updateDoc(doc(db, "lists", id), { [`memberNames.${state.user.uid}`]: name }).catch((e) => fail(e));
  }
  toast("Prénom modifié");
});

$("#account-signout").addEventListener("click", async () => {
  $("#dlg-account").close();
  const ok = await confirmDialog({ title: "Se déconnecter", text: "Tes listes restent liées à ton compte Google. Reconnecte-toi pour les retrouver.", okLabel: "Se déconnecter" });
  if (!ok) return;
  localStorage.removeItem("prenom");
  location.hash = "";
  await signOut(auth);
});

// ---------- Boutons génériques ----------
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  switch (btn.dataset.action) {
    case "google": $("#dlg-account").close(); googleSignIn(); break;
    case "account": openAccount(); break;
    case "new-list": createList(); break;
    case "join": joinWithCode(); break;
    case "back": location.hash = ""; break;
    case "share": renderShare(); $("#dlg-share").showModal(); break;
    case "list-menu": listMenu(); break;
  }
});

$("#form-welcome").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("#welcome-name").value.trim();
  if (!name) return;
  localStorage.setItem("prenom", name);
  if (state.user) startApp();
});

// ---------- Installation sur l'écran d'accueil ----------
const isStandalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
const banner = $("#install-banner");

if (!isStandalone && isIos && !localStorage.getItem("hideInstall")) {
  banner.replaceChildren(
    h("span", {}, "Pour installer l'appli : touche le bouton Partager de Safari, puis « Sur l'écran d'accueil ». Ouvre ensuite l'appli depuis son icône."),
    h("button", { class: "icon-btn", "aria-label": "Masquer", onclick: () => { banner.hidden = true; localStorage.setItem("hideInstall", "1"); } }, "✕"));
  banner.hidden = false;
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  banner.replaceChildren(
    h("span", {}, "Installe l'appli sur ton téléphone pour l'ouvrir en un geste."),
    h("button", { class: "btn primary", onclick: async () => { banner.hidden = true; await e.prompt(); } }, "Installer"));
  banner.hidden = false;
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("Service worker non enregistré", e));
}
