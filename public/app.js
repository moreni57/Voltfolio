/* ============ Carnet de recharge — logique (aucune dépendance externe) ============ */
"use strict";

const TYPES = {
  domicile:    { label: "Domicile",       emoji: "🏠", couleur: "#34d399" },
  public_ac:   { label: "Publique AC",    emoji: "🔌", couleur: "#38bdf8" },
  rapide:      { label: "Rapide DC",      emoji: "⚡", couleur: "#fbbf24" },
  ultrarapide: { label: "Ultra-rapide DC",emoji: "🚀", couleur: "#f87171" },
};

let donnees = { reglages: {}, sessions: [] };

/* ---------- utilitaires ---------- */
const $ = (sel) => document.querySelector(sel);

function nombre(valeur, defaut = 0) {
  const n = parseFloat(valeur);
  return Number.isFinite(n) ? n : defaut;
}

function fmt(n, decimales = 0) {
  return n.toLocaleString("fr-FR", {
    minimumFractionDigits: decimales,
    maximumFractionDigits: decimales,
  });
}

/* Une recharge ne porte plus qu'une date (pas d'heure, pas de fin).
   Les anciennes lignes conservent leur heure : on l'ignore à l'affichage. */
function fmtJour(iso) {
  if (!iso) return "–";
  const d = new Date(String(iso).length === 10 ? iso + "T12:00" : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function toast(message, erreur = false) {
  const t = $("#toast");
  t.textContent = message;
  t.className = "toast" + (erreur ? " erreur" : "");
  t.hidden = false;
  clearTimeout(t._min);
  t._min = setTimeout(() => { t.hidden = true; }, 3500);
}

/* ---------- chargement des données ---------- */
async function api(chemin, options = {}) {
  const entetes = { "Content-Type": "application/json" };
  const jet = jeton();
  if (jet) entetes["Authorization"] = "Bearer " + jet;
  const rep = await fetch(chemin, { headers: entetes, ...options });
  if (rep.status === 401 && !chemin.startsWith("/api/auth/")) {
    deconnexion(false);
    throw new Error("Session expiree : reconnecte-toi.");
  }
  if (rep.status === 204) return null;
  const corps = await rep.json().catch(() => ({}));
  if (!rep.ok) throw new Error(corps.erreur || `Erreur HTTP ${rep.status}`);
  return corps;
}

async function charger() {
  try {
    donnees = await api("/api/data");
    toutRendre();
  } catch (e) {
    toast("Impossible de charger les données : " + e.message, true);
  }
}

/* ---------- indicateurs (KPI) ---------- */
function calculerKpis(sessions) {
  let kwh = 0, cout = 0;
  for (const s of sessions) {
    kwh += nombre(s.energie_kwh);
    cout += nombre(s.cout);
  }
  return { kwh, cout, moyenne: kwh > 0 ? cout / kwh : 0, sessions: sessions.length };
}

function rendreKpis(sessions) {
  const reglages = donnees.reglages || {};
  const devise = reglages.devise || "€";
  const conso = nombre(reglages.conso_wh_km, 0);
  const k = calculerKpis(sessions);

  $("#kpi-kwh").textContent = fmt(k.kwh, 1);
  $("#kpi-cout").textContent = fmt(k.cout, 2) + " " + devise;
  $("#kpi-moyen").textContent = k.kwh > 0 ? fmt(k.moyenne, 2) + " " + devise + "/kWh" : "–";
  $("#kpi-sessions").textContent = k.sessions;

  // Distance RÉELLE = compteur de la dernière recharge renseignée (sinon 0)
  const dist = distanceReelle();
  $("#kpi-distance").textContent = fmt(dist.km, 0) + " km";
  $("#kpi-distance").title = dist.trouve
    ? "Valeur du compteur relevée à la dernière recharge" + (dist.date ? " (" + dist.date + ")" : "")
    : "Aucun compteur saisi : renseigne le kilométrage dans tes sessions de recharge";

  $("#kpi-devise").textContent = devise;
  $("#modele-voiture").textContent = reglages.modele || "Ma voiture électrique";
}

/* ---------- graphiques (canvas pur) ---------- */
function preparerCanvas(canvas) {
  const ratio = window.devicePixelRatio || 1;
  const largeur = canvas.clientWidth || 600;
  const hauteur = canvas.clientHeight || 220;
  canvas.width = largeur * ratio;
  canvas.height = hauteur * ratio;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, largeur, hauteur);
  return { ctx, largeur, hauteur };
}

const MOIS_FR = ["janv.", "févr.", "mars", "avr.", "mai", "juin",
                 "juil.", "août", "sept.", "oct.", "nov.", "déc."];

function rendreGrapheMois(sessions) {
  const canvas = $("#graphe-mois");
  // 12 derniers mois, du plus ancien au plus récent
  const maintenant = new Date();
  const clefs = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(maintenant.getFullYear(), maintenant.getMonth() - i, 1);
    clefs.push({ cle: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
                 label: MOIS_FR[d.getMonth()] + " " + String(d.getFullYear()).slice(2) });
  }
  const parMois = Object.fromEntries(clefs.map(c => [c.cle, 0]));
  let total = 0;
  for (const s of sessions) {
    const d = new Date(s.date);
    if (Number.isNaN(d.getTime())) continue;
    const cle = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (cle in parMois) { parMois[cle] += nombre(s.energie_kwh); total += nombre(s.energie_kwh); }
  }
  $("#periode-mois").textContent = total > 0 ? `(12 derniers mois : ${fmt(total, 1)} kWh)` : "";

  const { ctx, largeur, hauteur } = preparerCanvas(canvas);
  $("#vide-mois").style.display = total > 0 ? "none" : "block";
  if (total <= 0) return;

  const padBas = 48, padHaut = 18, padGauche = 8;
  const maxValeur = Math.max(...Object.values(parMois));
  const n = clefs.length;
  const zoneGauche = padGauche, zoneLargeur = largeur - padGauche * 2;
  const epaisseur = Math.min(38, (zoneLargeur / n) * 0.62);

  // grille + valeurs max
  ctx.strokeStyle = "#334155";
  ctx.fillStyle = "#94a3b8";
  ctx.font = "11px system-ui";
  ctx.textAlign = "left";
  ctx.beginPath();
  ctx.moveTo(zoneGauche, hauteur - padBas);
  ctx.lineTo(largeur - padGauche, hauteur - padBas);
  ctx.stroke();
  ctx.fillText(fmt(maxValeur, 0) + " kWh", zoneGauche, 12);

  clefs.forEach((c, i) => {
    const v = parMois[c.cle];
    const x = zoneGauche + (i + 0.5) * (zoneLargeur / n);
    const h = maxValeur > 0 ? (v / maxValeur) * (hauteur - padBas - padHaut) : 0;
    const y = hauteur - padBas - h;
    const gradient = ctx.createLinearGradient(0, y, 0, hauteur - padBas);
    gradient.addColorStop(0, "#34d399");
    gradient.addColorStop(1, "#05966955");
    ctx.fillStyle = v > 0 ? gradient : "#1e293b";
    ctx.beginPath();
    ctx.roundRect(x - epaisseur / 2, v > 0 ? y : hauteur - padBas - 2, epaisseur, v > 0 ? h : 2, 4);
    ctx.fill();

    ctx.fillStyle = "#94a3b8";
    ctx.textAlign = "center";
    if (v > 0) { ctx.fillStyle = "#e2e8f0"; ctx.fillText(fmt(v, 0), x, y - 5); }
    ctx.fillStyle = "#94a3b8";
    ctx.save();
    ctx.translate(x + 4, hauteur - padBas + 14);
    ctx.rotate(-Math.PI / 4);
    ctx.textAlign = "right";
    ctx.fillText(c.label.split(" ")[0], 0, 0);
    ctx.restore();
  });
}

/* Total dépensé par mois — courbe en aire (12 derniers mois) */
function rendreGrapheMoisCout(sessions) {
  const canvas = $("#graphe-mois-cout");
  const devise = donnees.reglages?.devise || "€";
  const maintenant = new Date();
  const clefs = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(maintenant.getFullYear(), maintenant.getMonth() - i, 1);
    clefs.push({ cle: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
                 label: MOIS_FR[d.getMonth()] });
  }
  const parMois = Object.fromEntries(clefs.map(c => [c.cle, 0]));
  let total = 0;
  for (const s of sessions) {
    const d = new Date(s.date);
    if (Number.isNaN(d.getTime())) continue;
    const cle = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (cle in parMois) { parMois[cle] += nombre(s.cout); total += nombre(s.cout); }
  }
  $("#periode-mois-cout").textContent = total > 0 ? `(12 derniers mois : ${fmt(total, 2)} ${devise})` : "";

  const { ctx, largeur, hauteur } = preparerCanvas(canvas);
  $("#vide-mois-cout").style.display = total > 0 ? "none" : "block";
  if (total <= 0) return;

  const padBas = 48, padHaut = 22, padGauche = 8;
  const valeurs = clefs.map(c => parMois[c.cle]);
  const maxValeur = Math.max(...valeurs);
  const decimales = maxValeur >= 10 ? 0 : maxValeur >= 1 ? 1 : 2;
  const n = clefs.length;
  const zoneGauche = padGauche, zoneLargeur = largeur - padGauche * 2;
  const pasX = zoneLargeur / (n - 1);
  const base = hauteur - padBas;
  const yDe = v => base - (maxValeur > 0 ? (v / maxValeur) * (hauteur - padBas - padHaut) : 0);
  const xDe = i => zoneGauche + i * pasX;

  // grille : ligne de base + 2 pointillés de repère
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(zoneGauche, base);
  ctx.lineTo(largeur - padGauche, base);
  ctx.stroke();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "#1e293b";
  [0.5, 1].forEach(f => {
    const y = base - f * (base - padHaut);
    ctx.beginPath();
    ctx.moveTo(zoneGauche, y);
    ctx.lineTo(largeur - padGauche, y);
    ctx.stroke();
  });
  ctx.setLineDash([]);
  ctx.fillStyle = "#94a3b8";
  ctx.font = "11px system-ui";
  ctx.textAlign = "left";
  ctx.fillText(fmt(maxValeur, decimales) + " " + devise, zoneGauche, 12);

  const points = valeurs.map((v, i) => [xDe(i), yDe(v)]);

  // aire sous la courbe (dégradé violet)
  const aire = ctx.createLinearGradient(0, padHaut, 0, base);
  aire.addColorStop(0, "rgba(167,139,250,0.35)");
  aire.addColorStop(1, "rgba(167,139,250,0.02)");
  ctx.beginPath();
  ctx.moveTo(points[0][0], base);
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.lineTo(points[n - 1][0], base);
  ctx.closePath();
  ctx.fillStyle = aire;
  ctx.fill();

  // courbe lissée (Catmull-Rom -> Bézier)
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(n - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, p2[0], p2[1]);
  }
  ctx.strokeStyle = "#a78bfa";
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.stroke();

  // points + étiquettes de valeur
  valeurs.forEach((v, i) => {
    const [x, y] = points[i];
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = v > 0 ? "#c4b5fd" : "#475569";
    ctx.fill();
    if (v > 0) {
      ctx.fillStyle = "#e2e8f0";
      ctx.textAlign = "center";
      ctx.fillText(fmt(v, decimales), x, y - 8);
    }
  });

  // étiquettes des mois inclinées à -45° : plus de chevauchement, chaque mois aligné sur sa colonne
  ctx.fillStyle = "#94a3b8";
  clefs.forEach((c, i) => {
    const x = Math.min(Math.max(xDe(i), zoneGauche + 6), largeur - padGauche - 6);
    ctx.save();
    ctx.translate(x + 4, base + 14);
    ctx.rotate(-Math.PI / 4);
    ctx.textAlign = "right";
    ctx.fillText(c.label, 0, 0);
    ctx.restore();
  });
}

function rendreGrapheTypes(sessions) {
  const canvas = $("#graphe-types");
  const parType = {};
  let total = 0;
  for (const s of sessions) {
    const t = TYPES[s.type] ? s.type : "domicile";
    parType[t] = (parType[t] || 0) + nombre(s.energie_kwh);
    total += nombre(s.energie_kwh);
  }
  const { ctx, largeur, hauteur } = preparerCanvas(canvas);
  $("#vide-types").style.display = total > 0 ? "none" : "block";
  if (total <= 0) return;

  const entrees = Object.entries(TYPES)
    .map(([cle, info]) => ({ info, valeur: parType[cle] || 0 }))
    .filter(e => e.valeur > 0)
    .sort((a, b) => b.valeur - a.valeur);

  const ligneH = 34;
  const hauteurUtile = entrees.length * ligneH;
  const yDepart = Math.max(10, (hauteur - hauteurUtile) / 2);

  // marge droite dimensionnée selon la largeur réelle du texte « 575,9 kWh · 55 % »
  ctx.font = "12px system-ui";
  const libelleValeur = e => `${fmt(e.valeur, 1)} kWh · ${((e.valeur / total) * 100).toFixed(0)} %`;
  const largeurTexte = Math.max(...entrees.map(e => ctx.measureText(libelleValeur(e)).width));
  const padGauche = 130;
  const padDroite = Math.min(Math.round(largeurTexte) + 14, Math.max(60, largeur - padGauche - 50));
  const largeurBarreMax = largeur - padGauche - padDroite;

  entrees.forEach((e, i) => {
    const y = yDepart + i * ligneH;
    const largeurBarre = Math.max(4, (e.valeur / total) * largeurBarreMax);

    ctx.fillStyle = "#e2e8f0";
    ctx.font = "12px system-ui";
    ctx.textAlign = "right";
    ctx.fillText(`${e.info.emoji} ${e.info.label}`, padGauche - 10, y + 14);

    ctx.fillStyle = "#263449";
    ctx.beginPath();
    ctx.roundRect(padGauche, y, largeurBarreMax, 18, 9);
    ctx.fill();

    ctx.fillStyle = e.info.couleur;
    ctx.beginPath();
    ctx.roundRect(padGauche, y, largeurBarre, 18, 9);
    ctx.fill();

    ctx.fillStyle = "#94a3b8";
    ctx.textAlign = "left";
    ctx.fillText(libelleValeur(e), padGauche + largeurBarreMax + 8, y + 14);
  });
}

/* ---------- borne & ville ---------- */
const SEPARATEUR_LIEU = /\s[\u2014\u2013]\s|\s-\s|\s\/\s/;

/* « Electra — Freyming-Merlebach » -> { borne: "Electra", ville: "Freyming-Merlebach" } */
function decouperLieu(lieu) {
  const t = String(lieu || "").trim();
  const m = t.match(SEPARATEUR_LIEU);
  if (!m) return { borne: t, ville: "" };
  return { borne: t.slice(0, m.index).trim(), ville: t.slice(m.index + m[0].length).trim() };
}

function libelleLieu(borne, ville) {
  return [borne, ville].map(v => String(v || "").trim()).filter(Boolean).join(" — ");
}

/* Priorité aux colonnes borne/ville ; sinon on décape l'ancienne colonne « lieu ». */
function infoBorne(s) {
  const b = String(s?.borne || "").trim();
  const v = String(s?.ville || "").trim();
  if (b || v) return { borne: b, ville: v };
  return decouperLieu(s?.lieu);
}

/* Propose les bornes et villes déjà enregistrées dans le formulaire. */
function remplirDatalistes(sessions) {
  const bornes = new Set(), villes = new Set();
  for (const s of sessions || []) {
    const { borne, ville } = infoBorne(s);
    if (borne) bornes.add(borne);
    if (ville) villes.add(ville);
  }
  const maj = (selecteur, ensemble) => {
    const el = $(selecteur);
    if (!el) return;
    el.innerHTML = [...ensemble]
      .sort((a, b) => a.localeCompare(b, "fr", { sensitivity: "base" }))
      .map(v => `<option value="${escapeHtml(v)}"></option>`).join("");
  };
  maj("#liste-borne", bornes);
  maj("#liste-ville", villes);
}

/* ============================================================
   COMPARATIF DES PRIX — page dédiée (#/comparatif)
   ============================================================ */
const etatComparatif = { tri: "kwh", groupe: "lesdeux", texte: "", masquerZero: true, barres: true };

/* Nombre au format français (virgule décimale) */
function nbf(x, d = 3) {
  return (x === null || x === undefined || Number.isNaN(x)) ? "—" : Number(x).toFixed(d).replace(".", ",");
}
function classePrix(v) {
  return v === null || v === undefined ? "" : v < 0.35 ? "bon" : v < 0.50 ? "moyen" : "cher";
}

/* Clé de regroupement tolérante : minuscules, sans accents, tirets/espaces équivalents.
   Ainsi « Saint-Avold » et « Saint Avold », ou « Freyming-Merlebach » et « Freyming Merlebach », ne font qu'une ligne. */
function cleTexte(t) {
  return String(t || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/* Regroupe les sessions par borne (+ ville). Retourne un tableau triable. */
function calculerStations(sessions) {
  const parBorne = etatComparatif.groupe === "borne";
  const map = new Map();
  for (const s of sessions || []) {
    const { borne, ville } = infoBorne(s);
    if (!borne && !ville) continue;
    const nom = parBorne ? (borne || ville) : (borne || "–");
    const cb = cleTexte(borne), cv = cleTexte(ville);
    const cle = parBorne
      ? `${cb || cv}`
      : `${cb}\u0000${cv}`;
    let g = map.get(cle);
    if (!g) {
      g = { borne: nom, ville: ville || "", formesBorne: new Map(), formesVille: new Map(), villes: new Map(), n: 0, kwh: 0, cout: 0 };
      map.set(cle, g);
    }
    if (borne) g.formesBorne.set(borne, (g.formesBorne.get(borne) || 0) + 1);
    if (ville) { g.formesVille.set(ville, (g.formesVille.get(ville) || 0) + 1); g.villes.set(ville, (g.villes.get(ville) || 0) + 1); }
    g.n++; g.kwh += s.energie_kwh || 0; g.cout += s.cout || 0;
  }
  /* Affiche la graphie la plus fréquente (en cas de doublon d'orthographe). */
  const plusCourante = m => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || "";
  return [...map.values()].map(g => {
    const borne = plusCourante(g.formesBorne) || g.borne;
    const ville = plusCourante(g.formesVille);
    const villes = [...g.villes.keys()];
    const villeAffichee = parBorne
      ? (villes.length === 0 ? "–" : villes.length === 1 ? villes[0] : `${villes.length} villes`)
      : (ville || "–");
    return {
      ...g, borne, ville, villes,
      villeAffichee,
      pkwh: g.kwh > 0 ? g.cout / g.kwh : null,
    };
  });
}

const TRIS = {
  kwh:        (a, b) => b.kwh - a.kwh,
  cout:       (a, b) => b.cout - a.cout,
  sessions:   (a, b) => b.n - a.n,
  prix_asc:   (a, b) => (a.pkwh ?? 9e9) - (b.pkwh ?? 9e9),
  prix_desc:  (a, b) => (b.pkwh ?? -1) - (a.pkwh ?? -1),
  nom: (a, b) => a.borne.localeCompare(b.borne, "fr", { sensitivity: "base" })
                  || a.ville.localeCompare(b.ville, "fr", { sensitivity: "base" }),
};

function lignesComparatif() {
  let lignes = calculerStations(donnees.sessions);
  if (etatComparatif.masquerZero) lignes = lignes.filter(g => g.pkwh !== null);
  const q = cleTexte(etatComparatif.texte);
  if (q) lignes = lignes.filter(g => cleTexte(`${g.borne} ${g.villeAffichee} ${g.villes.join(" ")}`).includes(q));
  lignes.sort(TRIS[etatComparatif.tri] || TRIS.kwh);
  return lignes;
}

function rendreComparatif() {
  const tbody = $("#corps-stations");
  if (!tbody) return;
  const vide = $("#vide-stations");
  const table = $("#table-stations");
  const devise = donnees.reglages?.devise || "€";
  const lignes = lignesComparatif();
  const total = lignes.length;

  $("#compteur-stations").textContent = total;
  $("#periode-stations").textContent = total ? `(${total} lieu${total > 1 ? "x" : ""})` : "";
  if (table) table.style.display = total ? "" : "none";
  if (vide) vide.style.display = total ? "none" : "block";

  /* --- indicateurs du comparatif --- */
  const kwhT = lignes.reduce((s, g) => s + g.kwh, 0);
  const coutT = lignes.reduce((s, g) => s + g.cout, 0);
  const avecPrix = lignes.filter(g => g.pkwh !== null);
  const meilleur = avecPrix.length ? Math.min(...avecPrix.map(g => g.pkwh)) : null;
  const pire = avecPrix.length ? Math.max(...avecPrix.map(g => g.pkwh)) : null;
  const moyen = kwhT > 0 ? coutT / kwhT : null;
  const economie = (meilleur !== null && kwhT > 0) ? Math.max(0, (moyen - meilleur) * kwhT) : null;

  const set = (id, val) => { const el = $(id); if (el) el.textContent = val; };
  set("#cmp-volume", kwhT ? `${nbf(kwhT, 1)} kWh` : "–");
  set("#cmp-meilleur", meilleur !== null ? `${nbf(meilleur)} ${devise}` : "–");
  set("#cmp-pire", pire !== null ? `${nbf(pire)} ${devise}` : "–");
  set("#cmp-moyen", moyen !== null ? `${nbf(moyen)} ${devise}` : "–");
  set("#cmp-economie", economie !== null ? `${nbf(economie, 2)} ${devise}` : "–");

  /* --- tableau --- */
  const echelle = pire && pire > 0 ? pire : 1;
  tbody.innerHTML = lignes.map((g, i) => {
    const cls = classePrix(g.pkwh);
    const w = g.pkwh === null ? 0 : Math.max(2, (g.pkwh / echelle) * 100);
    const barre = etatComparatif.barres && g.pkwh !== null
      ? `<span class="barre-prix ${cls}"><i style="width:${w.toFixed(1)}%"></i></span>`
      : "";
    return `<tr>
      <td class="num rang">${i + 1}</td>
      <td><strong>${escapeHtml(g.borne)}</strong></td>
      <td class="ville">${escapeHtml(g.villeAffichee)}</td>
      <td class="num">${g.n}</td>
      <td class="num">${nbf(g.kwh, 1)}</td>
      <td class="num">${nbf(g.cout, 2)} ${devise}</td>
      <td class="col-prix">
        <span class="badge-prix ${cls}">${g.pkwh === null ? "—" : nbf(g.pkwh)} ${devise}</span>${barre}
      </td>
    </tr>`;
  }).join("");

  /* --- classement visuel --- */
  const podium = $("#podium-stations");
  if (podium) {
    const parPrix = [...avecPrix].sort((a, b) => a.pkwh - b.pkwh).slice(0, 12);
    podium.innerHTML = parPrix.length
      ? parPrix.map((g, i) => {
          const cls = classePrix(g.pkwh);
          const w = Math.max(3, (g.pkwh / echelle) * 100);
          return `<div class="podium-item">
            <span class="podium-rang">${i + 1}</span>
            <span class="podium-nom">${escapeHtml(g.borne)} <em>· ${escapeHtml(g.villeAffichee)}</em></span>
            <span class="podium-barre"><i class="${cls}" style="width:${w.toFixed(1)}%"></i></span>
            <span class="podium-val">${nbf(g.pkwh)} ${devise}</span>
          </div>`;
        }).join("")
      : `<p class="vide-message">Pas encore de prix comparable.</p>`;
  }
}

/* Export CSV du comparatif affiché */
function exporterComparatifCSV() {
  const devise = donnees.reglages?.devise || "€";
  const entetes = ["Borne", "Ville", "Sessions", "kWh", `Cout (${devise})`, `Prix moyen (${devise}/kWh)`];
  const lignes = lignesComparatif().map(g => [
    g.borne, g.villeAffichee, g.n, nbf(g.kwh, 1), nbf(g.cout, 2), g.pkwh === null ? "" : nbf(g.pkwh),
  ]);
  const echapper = v => `"${String(v).replace(/"/g, '""')}"`;
  const csv = [entetes, ...lignes].map(ligne => ligne.map(echapper).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "comparatif-prix-stations.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ============================================================
   NAVIGATION ENTRE LES PAGES (tableau de bord / comparatif)
   ============================================================ */
const VUES = ["principal", "comparatif", "thermique", "depenses", "profil"];

function vueDemandee() {
  const h = (location.hash || "").replace(/^#\/?/, "").split(/[?]/)[0];
  return VUES.includes(h) ? h : "principal";
}

function afficherVue(nom) {
  for (const v of VUES) {
    const el = document.getElementById("vue-" + v);
    if (el) el.hidden = (v !== nom);
  }
  document.querySelectorAll(".onglet").forEach(a => a.classList.toggle("actif", a.dataset.vue === nom));
  const titre = nom === "comparatif" ? "💶 Comparatif des prix"
    : nom === "thermique" ? "⛽ Électrique vs Thermique"
    : nom === "depenses" ? "💰 Total des dépenses"
    : nom === "profil" ? "👤 Mon profil" : "🔋 Carnet de recharge";
  document.title = `${titre} — Carnet de recharge`;
  if (nom === "comparatif") rendreComparatif();
  if (nom === "thermique") rendreThermique();
  if (nom === "depenses") rendreDepenses();
  if (nom === "profil") preparerProfil();
  if (nom === "profil") fermerMenuCompte();
  window.dispatchEvent(new Event("resize"));
  window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
}

window.addEventListener("hashchange", () => afficherVue(vueDemandee()));

/* --- filtres du comparatif --- */
(function brancherComparatif() {
  const maj = (sel, cle) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener("change", e => { etatComparatif[cle] = e.target.value; rendreComparatif(); });
  };
  maj("#tri-stations", "tri");
  maj("#groupe-stations", "groupe");
  const recherche = $("#filtre-station-texte");
  if (recherche) recherche.addEventListener("input", e => {
    etatComparatif.texte = e.target.value.trim().toLowerCase();
    rendreComparatif();
  });
  const zero = $("#masquer-zero");
  if (zero) zero.addEventListener("change", e => { etatComparatif.masquerZero = e.target.checked; rendreComparatif(); });
  const barres = $("#barres-prix");
  if (barres) barres.addEventListener("change", e => { etatComparatif.barres = e.target.checked; rendreComparatif(); });
  const exportBtn = $("#btn-export-stations");
  if (exportBtn) exportBtn.addEventListener("click", exporterComparatifCSV);
})();

function filtresActifs() {
  return {
    type: $("#filtre-type").value,
    periode: $("#filtre-periode").value,
    texte: $("#filtre-texte").value.trim().toLowerCase(),
  };
}

function dansPeriode(iso, periode) {
  if (!periode || !iso) return true;
  // sélection d'un mois précis (« 2026-12 ») depuis le menu dynamique
  if (/^\d{4}-\d{2}$/.test(periode)) return String(iso).slice(0, 7) === periode;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return true;
  const maintenant = new Date();
  if (periode === "30j") return d >= new Date(maintenant - 30 * 864e5);
  if (periode === "mois") return d.getFullYear() === maintenant.getFullYear() && d.getMonth() === maintenant.getMonth();
  if (periode === "annee") return d.getFullYear() === maintenant.getFullYear();
  return true;
}

/* Ajoute au menu « Tout » les mois réellement présents dans l'historique. */
function majFiltreMois(sessions) {
  const sel = $("#filtre-periode");
  if (!sel) return;
  const actuel = sel.value;
  sel.querySelectorAll("option[data-dynamique]").forEach(o => o.remove());

  const clefs = [...new Set(
    sessions.map(s => String(s.date || "").slice(0, 7))
           .filter(v => /^\d{4}-(0[1-9]|1[0-2])$/.test(v))
  )].sort().reverse(); // du plus récent au plus ancien

  const formateur = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" });
  for (const clef of clefs) {
    const opt = document.createElement("option");
    opt.value = clef;
    opt.dataset.dynamique = "1";
    opt.textContent = formateur.format(new Date(`${clef}-01T12:00`));
    sel.appendChild(opt);
  }

  // la suppression/recréation des options a effacé la sélection : on la remet ;
  // si le mois choisi vient de disparaître des données, on repart sur « Tout »
  sel.value = [...sel.options].some(o => o.value === actuel) ? actuel : "";
}

function rendreTableau(sessions) {
  majFiltreMois(sessions);
  const f = filtresActifs();
  const lignes = sessions.filter(s => {
    if (f.type && s.type !== f.type) return false;
    if (!dansPeriode(s.date, f.periode)) return false;
    if (f.texte) {
      const lb = infoBorne(s);
      const tout = `${lb.borne} ${lb.ville} ${s.lieu || ""} ${s.type || ""}`.toLowerCase();
      if (!tout.includes(f.texte)) return false;
    }
    return true;
  });

  const corps = $("#corps-tableau");
  corps.innerHTML = "";
  $("#vide-tableau").style.display = lignes.length ? "none" : "block";
  $("#vide-tableau").textContent = sessions.length
    ? "Aucune session ne correspond aux filtres."
    : "Aucune session — ajoutez la première ! ⚡";

  const devise = donnees.reglages?.devise || "€";
  for (const s of lignes) {
    const info = TYPES[s.type] || TYPES.domicile;
    const lb = infoBorne(s);
    const tr = document.createElement("tr");

    const soc = (s.soc_depart != null && s.soc_arrivee != null)
      ? `${s.soc_depart}→${s.soc_arrivee} %` : "–";
    const cppkwh = nombre(s.energie_kwh) > 0 && nombre(s.cout) > 0
      ? `${fmt(nombre(s.cout) / nombre(s.energie_kwh), 2)} ${devise}/kWh` : "–";
    const compteur = (s) => (s.km != null && s.km !== "" && nombre(s.km) > 0)
      ? `${nombre(s.km).toLocaleString("fr-FR")} km` : "–";

    tr.innerHTML = `
      <td>${fmtJour(s.date)}</td>
      <td><span class="pill" style="background:${info.couleur}22;color:${info.couleur};border:1px solid ${info.couleur}55">${info.emoji} ${info.label}</span></td>
      <td>${escapeHtml(lb.borne) || "–"}</td>
      <td>${escapeHtml(lb.ville) || "–"}</td>
      <td class="num">${soc}</td>
      <td class="num"><strong>${fmt(nombre(s.energie_kwh), 2)}</strong></td>
      <td class="num" title="${cppkwh}">${fmt(nombre(s.cout), 2)} ${devise}</td>
      <td class="num">${compteur(s)}</td>
      <td class="num">
        <button class="btn-icone" title="Modifier" data-action="modifier" data-id="${s.id}">✏️</button>
        <button class="btn-icone" title="Supprimer" data-action="supprimer" data-id="${s.id}">🗑️</button>
      </td>`;
    corps.appendChild(tr);
  }
}

function escapeHtml(txt) {
  return String(txt).replace(/[&<>"']/g,
    c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- formulaire ---------- */
function remplirFormulaire(s) {
  $("#f-id").value = s ? s.id : "";
  $("#f-date").value = s ? String(s.date || "").slice(0, 10) : parDefaut();
  $("#f-type").value = s?.type || "domicile";
  const lb = s ? infoBorne(s) : { borne: "", ville: "" };
  $("#f-borne").value = lb.borne;
  $("#f-ville").value = lb.ville;
  $("#f-soc-depart").value = s?.soc_depart ?? "";
  $("#f-soc-arrivee").value = s?.soc_arrivee ?? "";
  $("#f-energie").value = s?.energie_kwh ?? "";
  $("#f-cout").value = s?.cout ?? "";
  $("#f-km").value = s?.km ?? "";

  $("#titre-formulaire").textContent = s ? "✏️ Modifier la session" : "➕ Nouvelle session";
  $("#btn-enregistrer").textContent = s ? "💾 Enregistrer les modifications" : "Enregistrer";
  $("#btn-annuler").hidden = !s;
}

function parDefaut() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

function energieAuto() {
  const dep = parseFloat($("#f-soc-depart").value);
  const arr = parseFloat($("#f-soc-arrivee").value);
  const cap = nombre(donnees.reglages?.capacite_batterie_kwh, 0);
  if (Number.isFinite(dep) && Number.isFinite(arr) && cap > 0) {
    return Math.max(arr - dep, 0) / 100 * cap;
  }
  return null;
}

$("#form-session").addEventListener("input", (e) => {
  // Si l'utilisateur n'a pas saisi l'énergie manuellement, on la propose auto
  const champEnergie = $("#f-energie");
  if (!champEnergie.value || champEnergie.dataset.auto === "1") {
    const auto = energieAuto();
    if (auto !== null) {
      champEnergie.value = auto.toFixed(2);
      champEnergie.dataset.auto = "1";
    }
  }
});
$("#f-energie").addEventListener("input", () => {
  if ($("#f-energie").value) $("#f-energie").dataset.auto = "";
});

$("#form-session").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = $("#f-id").value;
  const session = {
    date: $("#f-date").value,
    type: $("#f-type").value,
    borne: $("#f-borne").value.trim(),
    ville: $("#f-ville").value.trim(),
    lieu: libelleLieu($("#f-borne").value, $("#f-ville").value),
    puissance_kw: null,
    soc_depart: $("#f-soc-depart").value || null,
    soc_arrivee: $("#f-soc-arrivee").value || null,
    energie_kwh: $("#f-energie").value || null,
    cout: $("#f-cout").value || null,
    km: $("#f-km").value || null,
  };
  try {
    if (id) {
      await api(`/api/sessions/${id}`, { method: "PUT", body: JSON.stringify(session) });
      toast("Session modifiée ✅");
    } else {
      await api("/api/sessions", { method: "POST", body: JSON.stringify(session) });
      toast("Session enregistrée ⚡");
    }
    remplirFormulaire(null);
    $("#f-energie").dataset.auto = "";
    await charger();
  } catch (err) {
    toast(err.message, true);
  }
});

$("#btn-annuler").addEventListener("click", () => {
  remplirFormulaire(null);
  $("#f-energie").dataset.auto = "";
});

/* actions du tableau (modifier / supprimer) */
$("#corps-tableau").addEventListener("click", async (e) => {
  const bouton = e.target.closest("button[data-action]");
  if (!bouton) return;
  const id = Number(bouton.dataset.id);
  const session = donnees.sessions.find(s => s.id === id);
  if (!session) return;

  if (bouton.dataset.action === "supprimer") {
    if (!confirm(`Supprimer la session du ${fmtJour(session.date)} ?`)) return;
    try {
      await api(`/api/sessions/${id}`, { method: "DELETE" });
      toast("Session supprimée");
      await charger();
    } catch (err) { toast(err.message, true); }
  } else if (bouton.dataset.action === "modifier") {
    remplirFormulaire(session);
    $("#f-energie").dataset.auto = "";
    $("#carte-formulaire").scrollIntoView({ behavior: "smooth" });
  }
});

/* filtres */
for (const sel of ["#filtre-type", "#filtre-periode"]) {
  $(sel).addEventListener("change", () => rendreTableau(donnees.sessions));
}
let minuterieFiltre;
$("#filtre-texte").addEventListener("input", () => {
  clearTimeout(minuterieFiltre);
  minuterieFiltre = setTimeout(() => rendreTableau(donnees.sessions), 200);
});

/* ---------- réglages ---------- */
$("#form-reglages").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/api/reglages", {
      method: "POST",
      body: JSON.stringify({
        modele: $("#r-modele").value.trim(),
        capacite_batterie_kwh: $("#r-capacite").value,
        conso_wh_km: $("#r-conso").value,
        devise: $("#r-devise").value.trim() || "€",
      }),
    });
    toast("Réglages enregistrés 🚗");
    await charger();
  } catch (err) { toast(err.message, true); }
});

/* ---------- rendu global ---------- */
function toutRendre() {
  const reglages = donnees.reglages || {};
  $("#r-modele").value = reglages.modele || "";
  $("#r-capacite").value = reglages.capacite_batterie_kwh || "";
  $("#r-conso").value = reglages.conso_wh_km || "";
  $("#r-devise").value = reglages.devise || "€";

  rendreKpis(donnees.sessions);
  rendreGrapheMois(donnees.sessions);
  rendreGrapheMoisCout(donnees.sessions);
  rendreGrapheTypes(donnees.sessions);
  rendreTableau(donnees.sessions);
  rendreComparatif();
  remplirDatalistes(donnees.sessions);
  majFiltresDepenses();
  if (estVueVisible("depenses")) rendreDepenses();
}

window.addEventListener("resize", () => {
  if (donnees.sessions) {
    rendreGrapheMois(donnees.sessions);
    rendreGrapheMoisCout(donnees.sessions);
    rendreGrapheTypes(donnees.sessions);
    if (estVueVisible("depenses")) rendreDepenses();
  }
});

remplirFormulaire(null);

/* ================== ÉDITION DEPUIS L'HISTORIQUE ================== */
/* 1. Chaque tableau défile dans son propre conteneur (jamais la page).   */
document.querySelectorAll("table").forEach((table) => {
  const parent = table.parentElement;
  if (parent && getComputedStyle(parent).overflowX === "visible") {
    parent.style.overflowX = "auto";
    parent.style.maxWidth = "100%";
  }
  // Le tableau Historique n'a plus de largeur minimale codée en dur :
  // les min-width par colonne du CSS (bloc « tableau resserre ») suffisent,
  // sinon la colonne Actions est coupée à droite quand la carte est étroite.
  const estHistorique = table.querySelector("#corps-tableau");
  if (!estHistorique) table.style.minWidth = "660px";
});

/* 2. Un simple clic sur la ligne ouvre la session dans le formulaire.    */
const corpsTableau = document.getElementById("corps-tableau");
if (corpsTableau) {
  corpsTableau.addEventListener("click", (ev) => {
    const bouton = ev.target.closest("button");
    if (bouton) return; // la suppression se gère déjà toute seule
    const ligne = ev.target.closest("tr");
    if (!ligne) return;
    const modifier = ligne.querySelector('button[data-action="modifier"]');
    if (modifier) modifier.click();
  });
}

/* 3. Repère visuel sur la ligne en cours de modification. */
(function ligneEnEdition() {
  let dernier = null;
  function synchroniser() {
    const champ = document.getElementById("f-id");
    const id = champ ? champ.value : "";
    if (id === dernier) return;
    dernier = id;
    document.querySelectorAll("#corps-tableau tr.en-cours-dedition")
      .forEach((t) => t.classList.remove("en-cours-dedition"));
    if (id) {
      document.querySelector(`#corps-tableau button[data-id="${id}"]`)
        ?.closest("tr")?.classList.add("en-cours-dedition");
    }
  }
  synchroniser();
  setInterval(synchroniser, 400);
})();

/* vue affichee par defaut, puis initialisee au chargement */
/* ---------- ⛽ électrique vs thermique ---------- */
const CARBURANTS = {
  e10:    { nom: "E10",    icone: "🟢" },
  sp95:   { nom: "SP95",   icone: "🟡" },
  sp98:   { nom: "SP98",   icone: "🟠" },
  gazole: { nom: "Gazole", icone: "🔵" },
};
let prixCarburants = null;
let prixCarburantsEnCours = false;

function reglageThermique(id, valeurParDefaut) {
  const el = document.getElementById(id);
  if (!el) return valeurParDefaut;
  const saved = localStorage.getItem("thermique_" + id);
  if (saved !== null && saved !== "") el.value = saved;
  else el.value = valeurParDefaut;
  return el.value;
}

function memoriserReglageThermique(id) {
  const el = document.getElementById(id);
  if (el) localStorage.setItem("thermique_" + id, el.value);
}

/* Distance RÉELLE = valeur du compteur relevée à la DERNIÈRE recharge renseignée.
   Si la dernière recharge n'a pas de valeur, on cherche la dernière qui en a une ;
   s'il n'y a aucune entrée → 0. Jamais d'estimation. */
function distanceReelle() {
  const avecKm = ((donnees && donnees.sessions) || [])
    .filter(s => s.km != null && s.km !== "" && nombre(s.km) > 0)
    .slice()
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
  if (!avecKm.length) return { km: 0, date: null, trouve: false };
  const derniere = avecKm[avecKm.length - 1];
  return { km: nombre(derniere.km), date: derniere.date || null, trouve: true };
}

function coutElectriqueReel() {
  const sessions = (donnees && donnees.sessions) || [];
  let kwh = 0, cout = 0;
  for (const s of sessions) {
    kwh += nombre(s.energie_kwh);
    cout += nombre(s.cout);
  }
  const consoWhKm = nombre((donnees.reglages || {}).conso_wh_km) || 170;
  /* Distance = compteur de la dernière recharge renseignée (repli sur la dernière
     saisie disponible ; 0 si aucune entrée). Plus aucune estimation. */
  const dist = distanceReelle();
  return { kwh, cout, parKwh: kwh > 0 ? cout / kwh : null, consoWhKm,
           kmReel: dist.km, kmSource: dist.trouve ? "réel" : "aucun",
           compteurDate: dist.date };
}

function afficherPrixCarburants() {
  const grille = document.getElementById("grille-carburants");
  const maj = document.getElementById("maj-carburants");
  const etat = document.getElementById("etat-carburants");
  const d = prixCarburants;
  if (!d || !grille) return;
  if (d.maj) {
    const date = new Date(d.maj);
    maj.textContent = "· relevés du " + date.toLocaleDateString("fr-FR") + " à " + date.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  }
  etat.hidden = true;
  grille.innerHTML = Object.entries(CARBURANTS).map(([cle, c]) => {
    const p = d.national[cle];
    return `<div class="carburant-carte${cle === (document.getElementById("carburant-choisi") || {}).value ? " active" : ""}">` +
      `<span class="carburant-icone">${c.icone}</span><strong>${c.nom}</strong>` +
      `<span class="carburant-prix">${p != null ? nombre(p).toFixed(3).replace(".", ",") + " €/L" : "n/d"}</span></div>`;
  }).join("");
  if (d.depassé) toast("Prix non actualisés : l'API officielle est injoignable, données du cache.", true);
}

let tentativesCarburants = 0;
async function chargerPrixCarburants(force = false) {
  if (prixCarburantsEnCours) return;
  /* pas de jeton = pas connecté : on n'essaie pas, la connexion auto
     se refera depuis ouvrirApplication() une fois l'app déverrouillée */
  if (!force && typeof jeton === "function" && !jeton()) return;
  prixCarburantsEnCours = true;
  const etat = document.getElementById("etat-carburants");
  if (etat) { etat.hidden = false; etat.textContent = "Chargement des prix depuis l'API officielle…"; }
  try {
    prixCarburants = await api("/api/carburants" + (force ? "?force=1" : ""));
    tentativesCarburants = 0;
    afficherPrixCarburants();
  } catch (e) {
    if (etat) etat.textContent = "⚠️ " + e.message + " — nouvelle tentative automatique dans 10 s…";
    tentativesCarburants++;
    if (tentativesCarburants <= 5) {
      setTimeout(() => chargerPrixCarburants(false), 10000);
    } else if (etat) {
      etat.textContent = "⚠️ " + e.message + " — vérifie ta connexion, puis clique sur 🔄 Rafraîchir.";
    }
  } finally {
    prixCarburantsEnCours = false;
  }
  majComparatif();
}

/* connexion automatique : au démarrage de l'app et à chaque retour en ligne */
chargerPrixCarburants(false);
window.addEventListener("online", () => { tentativesCarburants = 0; chargerPrixCarburants(false); });

function rendreThermique() {
  const elec = coutElectriqueReel();
  const resume = document.getElementById("resume-electrique");
  if (resume) {
    const n = (donnees.sessions || []).length;
    if (elec.parKwh == null) {
      resume.innerHTML = "<p class='aide'>Aucune session enregistrée pour le moment : le coût électrique ne peut pas être calculé.</p>";
    } else {
      resume.innerHTML =
        `<p>Tu paies en moyenne <strong>${nombre(elec.parKwh).toFixed(3).replace(".", ",")} € / kWh</strong> ` +
        `(${nombre(elec.kwh).toFixed(0)} kWh rechargeés pour ${nombre(elec.cout).toFixed(2).replace(".", ",")} € au total, ` +
        `sur ${n} session${n > 1 ? "s" : ""})<br>` +
        `<p class='aide'>Distance réelle : <strong>${Math.round(elec.kmReel).toLocaleString("fr-FR")} km</strong> ` +
        (elec.kmSource === "réel"
          ? `(compteur relevé à la dernière recharge${elec.compteurDate ? " le " + elec.compteurDate : ""}).</p>`
          : `— aucun compteur saisi (0 km) : renseigne le kilométrage dans tes sessions de recharge.</p>`);
    }
  }
  majComparatif();
  if (!prixCarburants) chargerPrixCarburants(false);
}

function majComparatif() {
  const box = document.getElementById("resultat-comparatif");
  if (!box) return;
  if (!prixCarburants) { box.innerHTML = "<p class='aide'>Chargement des prix carburants…</p>"; return; }
  const conso = nombre(document.getElementById("conso-thermique").value);
  const cle = document.getElementById("carburant-choisi").value;
  const elec = coutElectriqueReel();

  /* référence : prix moyen national (France entière) */
  const prix = prixCarburants.national[cle];
  const zone = "France entière";

  if (prix == null || elec.parKwh == null || !(conso > 0)) {
    box.innerHTML = "<p class='aide'>Il manque une donnée : prix du carburant, sessions de recharge ou consommation thermique.</p>";
    return;
  }
  const consoWhKm = elec.consoWhKm;
  const elecParKm = elec.parKwh * consoWhKm / 1000;
  const thermParKm = prix * conso / 100;
  const kmReel = elec.kmReel;
  const coutThermEq = thermParKm * kmReel;          // ce que le thermique aurait coûté sur la même distance
  const ecoRealisee = coutThermEq - elec.cout;       // économie réelle (€) sur cette distance
  const pct = thermParKm > 0 ? Math.round((1 - elecParKm / thermParKm) * 100) : 0;
  const fmt = v => nombre(v).toFixed(2).replace(".", ",") + " €";
  const barre = (libelle, val, classe, unite) => {
    const maxBarre = Math.max(elecParKm, thermParKm, elec.cout, coutThermEq) || 1;
    return `<div class="bar-compar"><span class="bar-compar-libelle">${libelle}</span>` +
      `<div class="bar-compar-suite"><i class="${classe}" style="width:${Math.max(2, Math.round(val / maxBarre * 100))}%"></i>` +
      `<b>${fmt(val)}<small> ${unite}</small></b></div></div>`;
  };

  box.innerHTML =
    `<p class="aide">Tes sessions ont rechargeé <strong>${nombre(elec.kwh).toFixed(0)} kWh</strong> ` +
    `pour <strong>${fmt(elec.cout)}</strong> — soit une distance parcourue de ` +
    `<strong>${Math.round(kmReel).toLocaleString("fr-FR")} km</strong> ` +
    (elec.kmSource === "réel"
      ? `(compteur relevé à la dernière recharge : ${Math.round(kmReel).toLocaleString("fr-FR")} km${elec.compteurDate ? ", le " + elec.compteurDate : ""}).`
      : `— aucun compteur saisi (0 km) : renseigne le kilométrage dans tes sessions de recharge.`) +
    `<h3 class="sous-titre-compar">💶 Dépense réelle vs même distance en thermique</h3>` +
    barre("⚡ Recharge (réel)", elec.cout, "bar-elec", "réel") +
    barre(`⛽ Thermique ${CARBURANTS[cle].nom} — ${zone}`, coutThermEq, "bar-therm", "simulé") +
    `<h3 class="sous-titre-compar">📏 Coût au kilomètre</h3>` +
    barre("⚡ Électrique (" + nombre(consoWhKm) + " Wh/km)", elecParKm, "bar-elec", "/km") +
    barre(`⛽ Thermique ${CARBURANTS[cle].nom}`, thermParKm, "bar-therm", "/km") +
    (kmReel > 0
      ? `<div class="verdict-compar">Sur les <strong>${Math.round(kmReel).toLocaleString("fr-FR")} km</strong> parcourus avec ` +
        `ton énergie réelle, ton thermique t'aurait coûté <strong>${fmt(coutThermEq)}</strong> au lieu de ` +
        `<strong>${fmt(elec.cout)}</strong> : ` +
        (ecoRealisee >= 0
          ? `tu as économisé <strong>${fmt(ecoRealisee)}</strong> 🎉`
          : `la thermique t'aurait coûté <strong>${fmt(-ecoRealisee)}</strong> de moins`) +
        ` (${pct}% ${pct >= 0 ? "d'économie" : "d'écart"} au kilomètre).</div>`
      : `<div class="verdict-compar">⚠️ Aucun compteur renseigné : la distance réelle vaut <strong>0 km</strong>. ` +
        `Renseigne le kilométrage dans tes sessions de recharge pour activer la comparaison complète.</div>`);
}

(function brancherThermique() {
  /* ancien réglage département : oublié (la référence est la France entière) */
  localStorage.removeItem("thermique_dep-carburant");
  for (const id of ["conso-thermique"]) {
    const defaut = "6.5";
    reglageThermique(id, defaut);
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener("input", () => { memoriserReglageThermique(id); majComparatif(); });
    el.addEventListener("change", () => { memoriserReglageThermique(id); majComparatif(); });
  }
  const carb = document.getElementById("carburant-choisi");
  if (carb) {
    const saved = localStorage.getItem("thermique_carburant-choisi");
    if (saved) carb.value = saved;
    carb.addEventListener("change", () => {
      memoriserReglageThermique("carburant-choisi");
      afficherPrixCarburants();
      majComparatif();
    });
  }
  const btn = document.getElementById("btn-rafraichir-carburants");
  if (btn) btn.addEventListener("click", () => chargerPrixCarburants(true));
})();

afficherVue(vueDemandee());


/* ==================================================================
   COMPTE ET CONNEXION
   Le jeton d'accès est gardé en mémoire par le navigateur ; il est
   demandé au serveur à chaque appel à /api/*. Tant qu'il n'y a pas de
   jeton valide, l'application entière reste masquée derrière l'écran
   de connexion.
   ================================================================== */
const CLE_JETON = "carnet.recharge.jeton";

function jeton() {
  try {
    return localStorage.getItem(CLE_JETON) || sessionStorage.getItem(CLE_JETON) || "";
  } catch (e) { return ""; }
}

function garderJeton(jeton, enMemoire) {
  try {
    localStorage.removeItem(CLE_JETON);
    sessionStorage.removeItem(CLE_JETON);
    if (jeton) (enMemoire ? localStorage : sessionStorage).setItem(CLE_JETON, jeton);
  } catch (e) { /* stockage indisponible : on reste sans session */ }
}

function afficherConnexion(message) {
  document.body.classList.add("pas-connecte");
  const ecran = document.getElementById("ecran-connexion");
  if (ecran) {
    ecran.hidden = false;
    const err = document.getElementById("c-erreur");
    if (err) { err.textContent = message || ""; err.hidden = !message; }
    const champ = document.getElementById("c-utilisateur");
    if (champ) setTimeout(() => champ.focus(), 60);
  }
}

function deconnexion(informer = true) {
  garderJeton("", false);
  afficherConnexion(informer ? "Tu es déconnecté. Remets le mot de passe pour continuer." : "");
  if (informer) toast("Déconnecté.");
}

function ouvrirApplication(compte) {
  document.body.classList.remove("pas-connecte");
  const ecran = document.getElementById("ecran-connexion");
  if (ecran) ecran.hidden = true;
  afficherCompte(compte);
  charger();
  /* connexion automatique des prix carburants dès que l'app est ouverte,
     sans avoir besoin d'ouvrir l'onglet ni de cliquer sur quoi que ce soit */
  tentativesCarburants = 0;
  if (!prixCarburants && !prixCarburantsEnCours) chargerPrixCarburants(false);
}

/* ---- démarrage : le jeton enregistré est-il encore bon ? ---- */
async function demarrer() {
  const jet = jeton();
  if (!jet) return afficherConnexion();
  try {
    const rep = await fetch("/api/auth/moi", { headers: { Authorization: "Bearer " + jet } });
    if (!rep.ok) { garderJeton("", false); return afficherConnexion(); }
    const corps = await rep.json();
    ouvrirApplication(corps.compte || { nom: "" });
  } catch (e) {
    afficherConnexion("Serveur injoignable : relance serveur.py.");
  }
}

/* ---- envoi du formulaire de connexion ---- */
const formConnexion = document.getElementById("form-connexion");
if (formConnexion) {
  formConnexion.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const bouton = document.getElementById("c-valider");
    const err = document.getElementById("c-erreur");
    err.hidden = true;
    bouton.disabled = true;
    bouton.textContent = "Connexion…";
    try {
      const rep = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nom: document.getElementById("c-utilisateur").value.trim(),
          mot_de_passe: document.getElementById("c-motdepasse").value,
        }),
      });
      const corps = await rep.json().catch(() => ({}));
      if (!rep.ok || !corps.jeton) throw new Error(corps.erreur || "Connexion impossible.");
      garderJeton(corps.jeton, document.getElementById("c-rester").checked);
      document.getElementById("c-motdepasse").value = "";
      ouvrirApplication(corps.compte || {});
      toast("Bienvenue " + (corps.compte.nom || "") + " ⚡");
    } catch (e) {
      err.textContent = e.message;
      err.hidden = false;
    } finally {
      bouton.disabled = false;
      bouton.textContent = "Se connecter";
    }
  });
}

/* ---- menu du compte (barre du haut) ---- */
let compteCourant = { nom: "" };

function afficherCompte(compte) {
  compteCourant = compte && compte.nom ? { nom: String(compte.nom) } : { nom: "" };
  const libelle = compteCourant.nom || "Mon compte";
  const bouton = document.getElementById("bouton-compte-nom");
  const bulle = document.getElementById("bulle-compte");
  if (bouton) bouton.textContent = libelle;
  if (bulle) bulle.textContent = (compteCourant.nom || "?").trim().charAt(0).toUpperCase();
  const affiche = document.getElementById("profil-nom-affiche");
  if (affiche) affiche.textContent = libelle;
  const champNom = document.getElementById("p-nom");
  if (champNom) champNom.placeholder = libelle;
}

function menuCompteOuvert() {
  const liste = document.getElementById("menu-compte-liste");
  return liste && !liste.hidden;
}

function fermerMenuCompte() {
  const liste = document.getElementById("menu-compte-liste");
  const bouton = document.getElementById("bouton-compte");
  if (liste) liste.hidden = true;
  if (bouton) bouton.setAttribute("aria-expanded", "false");
}

(function menuCompte() {
  const bouton = document.getElementById("bouton-compte");
  const liste = document.getElementById("menu-compte-liste");
  if (!bouton || !liste) return;
  bouton.addEventListener("click", (e) => {
    e.stopPropagation();
    const ouvrir = liste.hidden;
    liste.hidden = !ouvrir;
    bouton.setAttribute("aria-expanded", ouvrir ? "true" : "false");
  });
  liste.addEventListener("click", (e) => {
    if (e.target.closest(".menu-compte-item")) fermerMenuCompte();
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#menu-compte")) fermerMenuCompte();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") fermerMenuCompte();
  });
  const sortie = document.getElementById("bouton-menu-deconnexion");
  if (sortie) sortie.addEventListener("click", () => deconnexion());
})();

/* ---- page « Mon profil » ---- */
function preparerProfil() {
  afficherCompte(compteCourant);
  const champNom = document.getElementById("p-nom");
  if (champNom && !champNom.value) champNom.value = compteCourant.nom || "";
}

function montrerInfo(id, texte, grave) {
  const info = document.getElementById(id);
  if (!info) return;
  info.textContent = texte;
  info.hidden = false;
  info.className = "compte-info" + (grave ? " grave" : " bien");
}

async function envoyerNouveauNom(ev) {
  ev.preventDefault();
  const nom = (document.getElementById("p-nom").value || "").trim();
  const motDePasse = document.getElementById("p-mdp").value;
  if (nom.length < 2) return montrerInfo("nom-info", "Le nom d'utilisateur doit contenir au moins 2 caractères.", true);
  if (!motDePasse) return montrerInfo("nom-info", "Indique ton mot de passe actuel pour confirmer.", true);
  const bouton = ev.target.querySelector("button[type=submit]");
  bouton.disabled = true;
  try {
    const rep = await api("/api/auth/nom", {
      method: "POST",
      body: JSON.stringify({ nom, mot_de_passe: motDePasse }),
    });
    toast("Nom d'utilisateur modifié ✅");
    // le serveur a fermé les sessions ouvertes : on revient à l'écran de connexion
    setTimeout(() => deconnexion(false), 900);
    afficherConnexion("Nom d'utilisateur changé : reconnecte-toi avec « " + nom + " ».");
  } catch (e) {
    montrerInfo("nom-info", e.message, true);
  } finally {
    bouton.disabled = false;
  }
}

const formNom = document.getElementById("form-nom");
if (formNom) formNom.addEventListener("submit", envoyerNouveauNom);

const formMdpProfil = document.getElementById("form-mdp-profil");
if (formMdpProfil) formMdpProfil.addEventListener("submit", envoyerNouveauMdp);

const boutonDeconnexionProfil = document.getElementById("bouton-profil-deconnexion");
if (boutonDeconnexionProfil) boutonDeconnexionProfil.addEventListener("click", () => deconnexion());

async function envoyerNouveauMdp(ev) {
  ev.preventDefault();
  const actuel = document.getElementById("mdp-actuel").value;
  const nouveau = document.getElementById("mdp-nouveau").value;
  const verif = document.getElementById("mdp-verif").value;
  const info = document.getElementById("mdp-info");
  const montrer = (texte, grave) => {
    info.textContent = texte;
    info.hidden = false;
    info.className = "compte-info" + (grave ? " grave" : " bien");
  };
  info.hidden = true;
  if (nouveau.length < 6) return montrer("Le nouveau mot de passe doit contenir au moins 6 caractères.", true);
  if (nouveau !== verif) return montrer("Les deux nouveaux mots de passe ne sont pas identiques.", true);
  try {
    const rep = await api("/api/auth/mot-de-passe", {
      method: "POST",
      body: JSON.stringify({ actuel, nouveau, confirmation: verif }),
    });
    ev.target.reset();
    montrer(rep.message || "Mot de passe modifié.", false);
    toast("Mot de passe modifié 🔐");
    // toutes les sessions sont fermées côté serveur : retour à la connexion
    setTimeout(() => deconnexion(false), 900);
    afficherConnexion("Mot de passe changé : reconnecte-toi avec le nouveau.");
  } catch (e) {
    montrer(e.message, true);
  }
}

/* ================== DEMARRAGE ==================
   Appelé TOUT EN BAS du fichier, après l'initialisation de toutes les
   constantes (CLE_JETON notamment) : appel plus haut, jeton() levait une
   ReferenceError avalée par son try/catch, et « rester connecté » ne
   survivait pas à un F5. */
demarrer();

/* ================== PAGE : TOTAL DES DÉPENSES (#/depenses) ================== */
const etatDepenses = { annee: "", mois: "" };

const estVueVisible = (nom) => {
  const el = document.getElementById("vue-" + nom);
  return !!el && !el.hidden;
};

function sessionsDeAnnee(annee) {
  return (donnees.sessions || []).filter(s => String(s.date || "").startsWith(annee + "-"));
}

function nomMoisLong(annee, numMois) {
  const iso = `${annee}-${String(numMois).padStart(2, "0")}-01T12:00:00`;
  const nom = new Intl.DateTimeFormat("fr-FR", { month: "long" }).format(new Date(iso));
  return nom.charAt(0).toUpperCase() + nom.slice(1);
}

/* Remplit les deux menus « année » et « mois » selon les données présentes.
   Par défaut : année en cours, toute l'année. */
function majFiltresDepenses() {
  const selA = $("#filtre-depense-annee");
  const selM = $("#filtre-depense-mois");
  if (!selA || !selM) return;

  const sessions = donnees.sessions || [];
  const anneeCourante = String(new Date().getFullYear());

  const annees = [...new Set(
    sessions.map(s => String(s.date || "").slice(0, 4)).filter(a => /^\d{4}$/.test(a))
  )];
  if (!annees.includes(anneeCourante)) annees.push(anneeCourante);
  annees.sort((a, b) => b.localeCompare(a));

  if (!annees.includes(etatDepenses.annee)) etatDepenses.annee = anneeCourante;
  selA.innerHTML = annees.map(a =>
    `<option value="${a}">${a}${a === anneeCourante ? " (en cours)" : ""}</option>`
  ).join("");
  selA.value = etatDepenses.annee;

  const moisDisponibles = [...new Set(
    sessions.map(s => String(s.date || "").slice(0, 7))
      .filter(c => c.startsWith(etatDepenses.annee + "-"))
      .map(c => c.slice(5, 7))
  )].sort((a, b) => b.localeCompare(a));
  if (etatDepenses.mois && !moisDisponibles.includes(etatDepenses.mois)) etatDepenses.mois = "";

  selM.innerHTML = `<option value="">Toute l'année</option>` + moisDisponibles.map(m =>
    `<option value="${m}">${nomMoisLong(etatDepenses.annee, m)} ${etatDepenses.annee}</option>`
  ).join("");
  selM.value = etatDepenses.mois;
}

function rendreDepenses() {
  const devise = donnees.reglages?.devise || "€";
  const annee = etatDepenses.annee || String(new Date().getFullYear());
  const mois = etatDepenses.mois;

  const sessionsAnnee = sessionsDeAnnee(annee);
  const sessions = mois
    ? sessionsAnnee.filter(s => String(s.date || "").slice(5, 7) === mois)
    : sessionsAnnee;

  $("#depenses-sous-titre").textContent = `(${mois ? nomMoisLong(annee, mois) : "Année " + annee})`;

  /* --- indicateurs --- */
  const k = calculerKpis(sessions);
  $("#dep-kpi-cout").textContent = `${fmt(k.cout, 2)} ${devise}`;
  $("#dep-kpi-kwh").textContent = `${fmt(k.kwh, 1)} kWh`;
  $("#dep-kpi-moyen").textContent = k.kwh > 0 ? `${fmt(k.moyenne, 2)} ${devise}/kWh` : "–";
  $("#dep-kpi-sessions").textContent = k.sessions;

  const parMois = Array(12).fill(0);
  for (const s of sessionsAnnee) {
    const m = String(s.date || "").slice(5, 7);
    if (/^\d{2}$/.test(m)) parMois[Number(m) - 1] += nombre(s.cout);
  }
  const maxMois = Math.max(...parMois);
  $("#dep-kpi-plus-cher").textContent = maxMois > 0 ? `${fmt(maxMois, 2)} ${devise}` : "–";
  $("#dep-kpi-plus-cher-label").textContent = maxMois > 0
    ? `mois le plus dépensé (${nomMoisLong(annee, parMois.indexOf(maxMois) + 1)})`
    : "mois le plus dépensé";

  /* --- graphiques --- */
  rendreGrapheDepensesMois(sessionsAnnee, annee, devise);
  rendreGrapheDepensesCumul(sessionsAnnee, annee, devise);
  rendreRepartitionCoutParType(sessions, devise);
  rendreTopStationsCout(sessions, devise);
}

function rendreGrapheDepensesMois(sessionsAnnee, annee, devise) {
  const parMois = Array(12).fill(0);
  let total = 0;
  for (const s of sessionsAnnee) {
    const m = String(s.date || "").slice(5, 7);
    if (/^\d{2}$/.test(m)) { parMois[Number(m) - 1] += nombre(s.cout); total += nombre(s.cout); }
  }
  $("#dep-periode-mois").textContent = total > 0 ? `(${annee} : ${fmt(total, 2)} ${devise})` : "";

  const { ctx, largeur, hauteur } = preparerCanvas($("#dep-graphe-mois"));
  $("#dep-vide-mois").style.display = total > 0 ? "none" : "block";
  if (total <= 0) return;

  const padBas = 48, padHaut = 20;
  const maxValeur = Math.max(...parMois);
  const n = 12;
  const zoneGauche = 8, zoneLargeur = largeur - 16;
  const pas = zoneLargeur / n;
  const epaisseur = Math.min(40, pas * 0.62);

  ctx.strokeStyle = "#334155";
  ctx.beginPath(); ctx.moveTo(zoneGauche, hauteur - padBas); ctx.lineTo(largeur - 8, hauteur - padBas); ctx.stroke();
  ctx.fillStyle = "#94a3b8"; ctx.font = "11px system-ui"; ctx.textAlign = "left";
  ctx.fillText(`${fmt(maxValeur, 0)} ${devise}`, zoneGauche, 12);

  parMois.forEach((v, i) => {
    const x = zoneGauche + (i + 0.5) * pas;
    const h = v > 0 ? (v / maxValeur) * (hauteur - padBas - padHaut) : 0;
    const y = hauteur - padBas - h;
    if (v > 0) {
      const gradient = ctx.createLinearGradient(0, y, 0, hauteur - padBas);
      gradient.addColorStop(0, "#34d399");
      gradient.addColorStop(1, "rgba(5,150,105,0.35)");
      ctx.fillStyle = gradient;
      ctx.beginPath(); ctx.roundRect(x - epaisseur / 2, y, epaisseur, h, 5); ctx.fill();
      ctx.fillStyle = "#e2e8f0"; ctx.textAlign = "center";
      ctx.fillText(fmt(v, 0), x, y - 6);
    } else {
      ctx.fillStyle = "#1e293b";
      ctx.beginPath(); ctx.roundRect(x - epaisseur / 2, hauteur - padBas - 2, epaisseur, 2, 1); ctx.fill();
    }
    ctx.fillStyle = "#94a3b8";
    ctx.save();
    ctx.translate(x + 4, hauteur - padBas + 14);
    ctx.rotate(-Math.PI / 4);
    ctx.textAlign = "right";
    ctx.fillText(MOIS_FR[i], 0, 0);
    ctx.restore();
  });
}

function rendreGrapheDepensesCumul(sessionsAnnee, annee, devise) {
  const parMois = Array(12).fill(0);
  let total = 0;
  for (const s of sessionsAnnee) {
    const m = String(s.date || "").slice(5, 7);
    if (/^\d{2}$/.test(m)) { parMois[Number(m) - 1] += nombre(s.cout); total += nombre(s.cout); }
  }
  $("#dep-periode-cumul").textContent = total > 0 ? `(${annee} : ${fmt(total, 2)} ${devise} au total)` : "";

  const { ctx, largeur, hauteur } = preparerCanvas($("#dep-graphe-cumul"));
  $("#dep-vide-cumul").style.display = total > 0 ? "none" : "block";
  if (total <= 0) return;

  const valeurs = [];
  let cumul = 0;
  for (const v of parMois) { cumul += v; valeurs.push(cumul); }
  const maxValeur = valeurs[11];
  const decimales = maxValeur >= 100 ? 0 : maxValeur >= 10 ? 1 : 2;

  const padBas = 48, padHaut = 24;
  const n = 12;
  const zoneGauche = 10, zoneLargeur = largeur - 20;
  const pasX = zoneLargeur / (n - 1);
  const base = hauteur - padBas;
  const yDe = v => base - (maxValeur > 0 ? (v / maxValeur) * (base - padHaut) : 0);
  const xDe = i => zoneGauche + i * pasX;

  /* grille de fond */
  ctx.strokeStyle = "#334155";
  ctx.beginPath(); ctx.moveTo(zoneGauche, base); ctx.lineTo(largeur - 8, base); ctx.stroke();
  ctx.setLineDash([4, 4]); ctx.strokeStyle = "#1e293b";
  [0.5, 1].forEach(f => {
    const y = base - f * (base - padHaut);
    ctx.beginPath(); ctx.moveTo(zoneGauche, y); ctx.lineTo(largeur - 8, y); ctx.stroke();
  });
  ctx.setLineDash([]);
  ctx.fillStyle = "#94a3b8"; ctx.font = "11px system-ui"; ctx.textAlign = "left";
  ctx.fillText(`${fmt(maxValeur, decimales)} ${devise}`, zoneGauche, 14);

  const points = valeurs.map((v, i) => [xDe(i), yDe(v)]);

  /* aire sous la courbe */
  const aire = ctx.createLinearGradient(0, padHaut, 0, base);
  aire.addColorStop(0, "rgba(52,211,153,0.35)");
  aire.addColorStop(1, "rgba(52,211,153,0.03)");
  ctx.beginPath();
  ctx.moveTo(points[0][0], base);
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.lineTo(points[n - 1][0], base);
  ctx.closePath();
  ctx.fillStyle = aire; ctx.fill();

  /* courbe lissée (spline de Catmull-Rom) */
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[Math.max(0, i - 1)], p1 = points[i];
    const p2 = points[i + 1], p3 = points[Math.min(n - 1, i + 2)];
    ctx.bezierCurveTo(
      p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6,
      p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6,
      p2[0], p2[1]
    );
  }
  ctx.strokeStyle = "#34d399"; ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.stroke();

  /* points : gris si mois sans dépense */
  valeurs.forEach((v, i) => {
    const [x, y] = points[i];
    ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = parMois[i] > 0 ? "#6ee7b7" : "#475569";
    ctx.fill();
    if (parMois[i] > 0) {
      ctx.fillStyle = "#e2e8f0"; ctx.textAlign = "center";
      ctx.fillText(fmt(v, decimales), x, y - 9);
    }
  });

  /* étiquettes des mois inclinées à -45° : alignées sur chaque colonne */
  ctx.fillStyle = "#94a3b8";
  for (let i = 0; i < n; i++) {
    const x = Math.min(Math.max(xDe(i), zoneGauche + 6), largeur - 16);
    ctx.save();
    ctx.translate(x + 4, base + 14);
    ctx.rotate(-Math.PI / 4);
    ctx.textAlign = "right";
    ctx.fillText(MOIS_FR[i], 0, 0);
    ctx.restore();
  }
}

/* Barres horizontales réutilisables (répartition, top stations). */
function dessinerBarresHorizontales(selCanvas, selVide, entrees, formaterValeur) {
  const { ctx, largeur, hauteur } = preparerCanvas($(selCanvas));
  $(selVide).style.display = entrees.length ? "none" : "block";
  if (!entrees.length) return;

  ctx.font = "12px system-ui";
  const ligneH = 32;
  const hauteurUtile = entrees.length * ligneH;
  const yDepart = Math.max(10, (hauteur - hauteurUtile) / 2);

  const largeurLabel = Math.max(...entrees.map(e => ctx.measureText(e.label).width));
  const largeurValeur = Math.max(...entrees.map(e => ctx.measureText(formaterValeur(e)).width));
  const padGauche = Math.min(Math.round(largeurLabel) + 14, Math.max(80, Math.round(largeur * 0.42)));
  const padDroite = Math.min(Math.round(largeurValeur) + 16, Math.max(70, largeur - padGauche - 50));
  const largeurBarreMax = Math.max(20, largeur - padGauche - padDroite);
  const max = Math.max(...entrees.map(e => e.valeur)) || 1;

  entrees.forEach((e, i) => {
    const y = yDepart + i * ligneH;
    const largeurBarre = Math.max(4, (e.valeur / max) * largeurBarreMax);

    ctx.fillStyle = "#e2e8f0"; ctx.textAlign = "right";
    ctx.fillText(e.label, padGauche - 10, y + 13);

    ctx.fillStyle = "#263449";
    ctx.beginPath(); ctx.roundRect(padGauche, y, largeurBarreMax, 18, 9); ctx.fill();
    ctx.fillStyle = e.couleur;
    ctx.beginPath(); ctx.roundRect(padGauche, y, largeurBarre, 18, 9); ctx.fill();

    ctx.fillStyle = "#94a3b8"; ctx.textAlign = "left";
    ctx.fillText(formaterValeur(e), padGauche + largeurBarreMax + 8, y + 13);
  });
}

function rendreRepartitionCoutParType(sessions, devise) {
  const parType = {};
  const total = sessions.reduce((acc, s) => acc + nombre(s.cout), 0);
  for (const s of sessions) parType[s.type] = (parType[s.type] || 0) + nombre(s.cout);

  $("#dep-periode-types").textContent = total > 0 ? `(${fmt(total, 2)} ${devise})` : "";

  const entrees = Object.entries(TYPES)
    .map(([cle, info]) => ({
      label: `${info.emoji} ${info.label}`,
      couleur: info.couleur,
      valeur: parType[cle] || 0,
    }))
    .filter(e => e.valeur > 0)
    .sort((a, b) => b.valeur - a.valeur);

  dessinerBarresHorizontales("#dep-graphe-types", "#dep-vide-types", entrees,
    e => `${fmt(e.valeur, 2)} ${devise} · ${((e.valeur / total) * 100).toFixed(0)} %`);
}

function rendreTopStationsCout(sessions, devise) {
  const parBorne = new Map();
  for (const s of sessions) {
    const { borne, ville } = infoBorne(s);
    const nom = [borne, ville].filter(Boolean).join(" · ") || "Inconnu";
    let g = parBorne.get(nom);
    if (!g) { g = { valeur: 0 }; parBorne.set(nom, g); }
    g.valeur += nombre(s.cout);
  }
  const total = sessions.reduce((acc, s) => acc + nombre(s.cout), 0);
  $("#dep-periode-stations").textContent = total > 0 ? `(${fmt(total, 2)} ${devise})` : "";

  const top = [...parBorne.entries()]
    .sort((a, b) => b[1].valeur - a[1].valeur)
    .slice(0, 10)
    .map(([nom, g]) => ({ label: nom, valeur: g.valeur, couleur: "#38bdf8" }));

  dessinerBarresHorizontales("#dep-graphe-stations", "#dep-vide-stations", top,
    e => `${fmt(e.valeur, 2)} ${devise}`);
}

/* --- filtres année / mois --- */
(function brancherFiltresDepenses() {
  const selA = $("#filtre-depense-annee");
  const selM = $("#filtre-depense-mois");
  if (!selA || !selM) return;
  selA.addEventListener("change", () => {
    etatDepenses.annee = selA.value;
    etatDepenses.mois = "";
    majFiltresDepenses();
    rendreDepenses();
  });
  selM.addEventListener("change", () => {
    etatDepenses.mois = selM.value;
    rendreDepenses();
  });
})();
