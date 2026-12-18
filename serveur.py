#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Carnet de recharge — Voiture électrique
=======================================
Page web récapitulative des sessions de recharge.
100 % HORS LIGNE : Python standard uniquement + base SQLite locale.

Lancement :
    python serveur.py   — ou — double-cliquez sur Voltfolio.exe (Windows)
Puis ouvrir dans le navigateur : http://localhost:8765 (s'ouvre tout seul)

La base `recharge.db` est créée automatiquement à côté de l'exe / du script.
"""
import csv
import hashlib
import io
import json
import os
import secrets
import sqlite3
import sys
import threading
import time
import webbrowser
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

# La console Windows (cp1252) ne sait pas afficher certains caracteres
# (flèches, €…) : on force UTF-8 pour que l'exe ne plante pas au démarrage.
for _flux in (sys.stdout, sys.stderr):
    try:
        _flux.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

PORT = 8765

if getattr(sys, "frozen", False):
    # Mode exe (PyInstaller) : l'interface web est embarquee dans le binaire
    # (_MEIPASS = dossier temporaire d'extraction), mais la base de donnees
    # est creee a cote de l'exe pour que vos donnees persistent.
    BASE_DIR = sys._MEIPASS
    DOSSIER_EXE = os.path.dirname(os.path.abspath(sys.executable))
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    DOSSIER_EXE = BASE_DIR

DB_PATH = os.path.join(DOSSIER_EXE, "recharge.db")
PUBLIC_DIR = os.path.join(BASE_DIR, "public")

DEFAUTS_REGLAGES = {
    "modele": "Ma voiture électrique",
    "capacite_batterie_kwh": "60",
    "conso_wh_km": "170",
    "devise": "€",
}

# Compte créé automatiquement au premier lancement.
# Le mot de passe se change ensuite depuis la page (bouton « 🔑 Compte »).
COMPTE_PAR_DEFAUT = "utilisateur"
# Mot de passe aléatoire généré au premier lancement (affiché une fois dans la console).
MOT_DE_PASSE_INITIAL = None

ALGORITHME = "pbkdf2_sha256"
ITERATIONS = 120_000
DUREE_JETON = 30 * 24 * 3600  # 30 jours


# ---------------------------------------------------------------- base de données

def connexion():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with connexion() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS sessions (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                date            TEXT NOT NULL,            -- début ISO 'YYYY-MM-DDTHH:MM'
                date_fin        TEXT,                     -- fin ISO
                type            TEXT NOT NULL DEFAULT 'domicile',
                lieu            TEXT,
                puissance_kw    REAL,
                soc_depart      REAL,
                soc_arrivee     REAL,
                energie_kwh     REAL NOT NULL DEFAULT 0,
                cout            REAL NOT NULL DEFAULT 0,
                notes           TEXT
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS reglages (
                cle    TEXT PRIMARY KEY,
                valeur TEXT
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS comptes (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                nom           TEXT NOT NULL UNIQUE COLLATE NOCASE,
                mot_de_passe  TEXT NOT NULL,
                maj_le        TEXT
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS jetons (
                jeton      TEXT PRIMARY KEY,
                compte_id  INTEGER NOT NULL REFERENCES comptes(id) ON DELETE CASCADE,
                expire     REAL NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS reglages_utilisateur (
                compte_id  INTEGER NOT NULL REFERENCES comptes(id) ON DELETE CASCADE,
                cle        TEXT NOT NULL,
                valeur     TEXT,
                PRIMARY KEY (compte_id, cle)
            )
        """)
        colonnes = [r["name"] for r in conn.execute("PRAGMA table_info(sessions)")]
        if "utilisateur_id" not in colonnes:
            conn.execute("ALTER TABLE sessions ADD COLUMN utilisateur_id INTEGER")

        # compte par défaut (créé seulement si la base est totalement vierge)
        if conn.execute("SELECT COUNT(*) AS n FROM comptes").fetchone()["n"] == 0:
            global MOT_DE_PASSE_INITIAL
            MOT_DE_PASSE_INITIAL = secrets.token_urlsafe(9)
            cur = conn.execute(
                "INSERT INTO comptes (nom, mot_de_passe, maj_le) VALUES (?, ?, ?)",
                (COMPTE_PAR_DEFAUT, hacher(MOT_DE_PASSE_INITIAL), maintenant()),
            )
            compte_id = cur.lastrowid
        else:
            compte_id = conn.execute("SELECT id FROM comptes ORDER BY id LIMIT 1").fetchone()["id"]

        # rattache les données déjà présentes à ce compte
        conn.execute("UPDATE sessions SET utilisateur_id = ? WHERE utilisateur_id IS NULL",
                     (compte_id,))
        for cle, valeur in DEFAUTS_REGLAGES.items():
            conn.execute("INSERT OR IGNORE INTO reglages_utilisateur (compte_id, cle, valeur) "
                         "VALUES (?, ?, ?)", (compte_id, cle, valeur))
        # Reprise unique des anciens réglages « globaux » (table reglages de
        # l'ancienne version), puis mise de côté de cette table.
        try:
            deja = conn.execute("SELECT COUNT(*) AS n FROM reglages_utilisateur "
                                "WHERE compte_id = ?", (compte_id,)).fetchone()["n"]
            if deja == 0:
                for r in conn.execute("SELECT cle, valeur FROM reglages").fetchall():
                    conn.execute(
                        "INSERT OR REPLACE INTO reglages_utilisateur "
                        "(compte_id, cle, valeur) VALUES (?, ?, ?)",
                        (compte_id, r["cle"], r["valeur"]))
            conn.execute("ALTER TABLE reglages RENAME TO reglages_archive")
        except sqlite3.OperationalError:
            pass
        migrer_borne_ville(conn)


SEPARATEURS_LIEU = (" \u2014 ", " \u2013 ", " - ", " / ")


def decouper_lieu(lieu):
    """« Electra — Freyming-Merlebach » -> ("Electra", "Freyming-Merlebach")."""
    t = (lieu or "").strip()
    for sep in SEPARATEURS_LIEU:
        if sep in t:
            b, _, v = t.partition(sep)
            return b.strip(), v.strip()
    return t, ""


def migrer_borne_ville(conn):
    """Ajoute les colonnes borne/ville et sépare l'ancien champ « lieu ».

    `lieu` est conservé (et remis à jour) pour rester compatible avec
    l'export CSV et d'anciennes données.
    """
    colonnes = {r["name"] for r in conn.execute("PRAGMA table_info(sessions)")}
    if "borne" not in colonnes:
        conn.execute("ALTER TABLE sessions ADD COLUMN borne TEXT")
    if "ville" not in colonnes:
        conn.execute("ALTER TABLE sessions ADD COLUMN ville TEXT")
    for r in conn.execute("SELECT id, lieu FROM sessions"):
        borne, ville = decouper_lieu(r["lieu"])
        if not (borne or ville):
            continue
        conn.execute(
            "UPDATE sessions SET borne = ?, ville = ? WHERE id = ? "
            "AND (borne IS NULL OR TRIM(borne) = '') "
            "AND (ville IS NULL OR TRIM(ville) = '')",
            (borne or None, ville or None, r["id"]),
        )


def maintenant():
    return datetime.now().isoformat(timespec="seconds")


def lire_reglages(conn, utilisateur_id=None):
    reglages = dict(DEFAUTS_REGLAGES)
    if utilisateur_id is not None:
        for r in conn.execute(
            "SELECT cle, valeur FROM reglages_utilisateur WHERE compte_id = ?",
            (utilisateur_id,),
        ).fetchall():
            reglages[r["cle"]] = r["valeur"]
    return reglages


def ecrire_reglage(conn, utilisateur_id, cle, valeur):
    conn.execute(
        "INSERT INTO reglages_utilisateur (compte_id, cle, valeur) VALUES (?, ?, ?) "
        "ON CONFLICT(compte_id, cle) DO UPDATE SET valeur = excluded.valeur",
        (utilisateur_id, cle, str(valeur)[:200]),
    )


def lire_sessions(conn, utilisateur_id=None):
    if utilisateur_id is None:
        requete = "SELECT * FROM sessions ORDER BY date DESC, id DESC"
    else:
        requete = ("SELECT * FROM sessions WHERE utilisateur_id = ? "
                   "ORDER BY date DESC, id DESC")
        return [dict(r) for r in conn.execute(requete, (utilisateur_id,)).fetchall()]
    return [dict(r) for r in conn.execute(requete).fetchall()]


def existe_session(conn, session_id, utilisateur_id):
    return conn.execute(
        "SELECT 1 FROM sessions WHERE id = ? AND utilisateur_id = ?",
        (session_id, utilisateur_id),
    ).fetchone() is not None


def capacite_depuis_reglages(conn, utilisateur_id=None):
    try:
        return float(lire_reglages(conn, utilisateur_id).get("capacite_batterie_kwh", "0") or 0)
    except ValueError:
        return 0.0


def normaliser_session(payload, conn, utilisateur_id=None):
    """Nettoie/valide les données envoyées par le formulaire."""
    def texte(cle, maxi=500):
        v = payload.get(cle)
        if v is None:
            return None
        v = str(v).strip()
        return v[:maxi] if v else None

    def nombre(cle, mini=None, maxi=None):
        v = payload.get(cle)
        if v is None or v == "":
            return None
        try:
            v = float(v)
        except (TypeError, ValueError):
            raise ValueError(f"Champ « {cle} » : valeur numérique attendue.")
        if mini is not None and v < mini:
            raise ValueError(f"Champ « {cle} » : valeur trop petite (min {mini}).")
        if maxi is not None and v > maxi:
            raise ValueError(f"Champ « {cle} » : valeur trop grande (max {maxi}).")
        return v

    borne = texte("borne", 120)
    ville = texte("ville", 120)
    lieu = texte("lieu", 500)
    # Cohérence borne/ville/lieu : on reconstruit la colonne manquante.
    if borne is None and ville is None:
        borne, ville = decouper_lieu(lieu)
    elif lieu is None:
        lieu = " \u2014 ".join(x for x in (borne, ville) if x) or None

    s = {
        "date": texte("date"),
        "date_fin": texte("date_fin"),
        "type": texte("type", 40) or "domicile",
        "lieu": lieu,
        "borne": borne,
        "ville": ville,
        "puissance_kw": nombre("puissance_kw", 0, 1000),
        "soc_depart": nombre("soc_depart", 0, 100),
        "soc_arrivee": nombre("soc_arrivee", 0, 100),
        "energie_kwh": nombre("energie_kwh", 0, 1000),
        "cout": nombre("cout", 0, 100000),
        "notes": texte("notes", 2000),
    }
    if not s["date"]:
        raise ValueError("La date est obligatoire.")

    # Énergie : sinon calculée à partir des % de batterie et de la capacité.
    if s["energie_kwh"] is None:
        if s["soc_depart"] is not None and s["soc_arrivee"] is not None:
            cap = capacite_depuis_reglages(conn, utilisateur_id)
            delta = s["soc_arrivee"] - s["soc_depart"]
            s["energie_kwh"] = round(max(delta, 0) / 100 * cap, 2) if cap > 0 else 0.0
        else:
            s["energie_kwh"] = 0.0
    s["cout"] = s["cout"] if s["cout"] is not None else 0.0
    return s


# ---------------------------------------------------------------- comptes & jetons

def hacher(mot_de_passe, sel=None, iterations=ITERATIONS):
    """Mot de passe -> « algorithme$iterations$salt$empreinte » (jamais en clair)."""
    sel = sel or secrets.token_hex(16)
    empreinte = hashlib.pbkdf2_hmac(
        "sha256", mot_de_passe.encode("utf-8"), bytes.fromhex(sel), iterations)
    return f"{ALGORITHME}${iterations}${sel}${empreinte.hex()}"


def verifier_mot_de_passe(mot_de_passe, enregistre):
    try:
        algo, iterations, sel, attendue = enregistre.split("$")
        if algo != ALGORITHME:
            return False
        empreinte = hashlib.pbkdf2_hmac(
            "sha256", mot_de_passe.encode("utf-8"), bytes.fromhex(sel), int(iterations))
        return secrets.compare_digest(empreinte.hex(), attendue)
    except (AttributeError, ValueError, TypeError):
        return False


def compte_par_nom(conn, nom):
    return conn.execute("SELECT * FROM comptes WHERE nom = ?", (str(nom).strip(),)).fetchone()


def nouveau_jeton(conn, compte_id):
    jeton = secrets.token_urlsafe(32)
    conn.execute("INSERT INTO jetons (jeton, compte_id, expire) VALUES (?, ?, ?)",
                 (jeton, compte_id, time.time() + DUREE_JETON))
    return jeton


def compte_du_jeton(conn, jeton):
    if not jeton:
        return None
    ligne = conn.execute(
        "SELECT c.*, j.expire FROM jetons j JOIN comptes c ON c.id = j.compte_id "
        "WHERE j.jeton = ?", (jeton,)).fetchone()
    if not ligne:
        return None
    if ligne["expire"] < time.time():
        conn.execute("DELETE FROM jetons WHERE jeton = ?", (jeton,))
        return None
    return ligne


# ---------------------------------------------------------------- API

class Gestionnaire(SimpleHTTPRequestHandler):
    """Sert le frontend (dossier public/) et l'API JSON."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PUBLIC_DIR, **kwargs)

    # ---- anti-cache : jamais de vieille page/JS en mémoire du navigateur
    def send_header(self, mot, valeur):
        if mot.lower() == "cache-control":
            self._cache_deja_envoye = True
        super().send_header(mot, valeur)

    def end_headers(self):
        if not getattr(self, "_cache_deja_envoye", False):
            super().send_header("Cache-Control", "no-store")
        super().end_headers()
        self._cache_deja_envoye = False

    # ---- utilitaires
    def _json(self, donnees, statut=200):
        corps = json.dumps(donnees, ensure_ascii=False).encode("utf-8")
        self.send_response(statut)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(corps)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(corps)

    def _erreur(self, message, statut=400):
        self._json({"erreur": message}, statut)

    def _corps_json(self):
        longueur = int(self.headers.get("Content-Length", 0) or 0)
        if longueur > 1_000_000:
            raise ValueError("Requête trop volumineuse.")
        brut = self.rfile.read(longueur) if longueur else b"{}"
        try:
            return json.loads(brut.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise ValueError("JSON invalide.")

    def log_message(self, format, *args):
        # Journal compact (évite le bruit des requêtes statiques)
        chemin = self.path.split("?")[0]
        if not chemin.startswith("/api/") or self.command != "GET":
            sys.stderr.write(f"[{datetime.now():%H:%M:%S}] {self.command} {self.path}\n")

    # ---- GET
    # ---- authentification (utilisée par toutes les routes /api/)
    def _jeton_entete(self):
        entete = self.headers.get("Authorization") or ""
        if entete.lower().startswith("bearer "):
            return entete[7:].strip()
        return self.headers.get("X-Token") or None

    def _compte(self):
        with connexion() as conn:
            return compte_du_jeton(conn, self._jeton_entete())

    def _utilisateur_exige(self):
        compte = self._compte()
        if compte is None:
            self._erreur("Authentification requise.", 401)
            return None
        return compte["id"]

    def do_GET(self):
        chemin = urlparse(self.path).path
        compte = None
        try:
            if chemin.startswith("/api/"):
                compte = self._compte()
                if chemin == "/api/auth/moi":
                    if compte is None:
                        return self._erreur("Non connecté.", 401)
                    return self._json({"ok": True,
                                       "compte": {"id": compte["id"], "nom": compte["nom"]}})
                if compte is None:
                    return self._erreur("Authentification requise.", 401)
            if chemin == "/api/data":
                with connexion() as conn:
                    self._json({"reglages": lire_reglages(conn, compte["id"]),
                                "sessions": lire_sessions(conn, compte["id"]),
                                "compte": {"id": compte["id"], "nom": compte["nom"]}})
            elif chemin == "/api/export.csv":
                with connexion() as conn:
                    self._exporter_csv(lire_sessions(conn, compte["id"]))
            else:
                super().do_GET()
        except Exception as exc:  # filet de sécurité
            self._erreur(f"Erreur serveur : {exc}", 500)

    def _connexion(self, donnees):
        if not isinstance(donnees, dict):
            return self._erreur("Requête invalide.")
        nom = str(donnees.get("nom") or "").strip()
        mot_de_passe = str(donnees.get("mot_de_passe") or "")
        if not nom or not mot_de_passe:
            return self._erreur("Nom d'utilisateur et mot de passe obligatoires.")
        with connexion() as conn:
            compte = compte_par_nom(conn, nom)
            # comparaison systématique (même si le compte est inconnu) pour ne
            # pas révéler par le temps de réponse l'existence d'un compte
            attendu = compte["mot_de_passe"] if compte else hacher(secrets.token_urlsafe(16))
            valide = verifier_mot_de_passe(mot_de_passe, attendu)
            if not compte or not valide:
                return self._erreur("Nom d'utilisateur ou mot de passe incorrect.", 401)
            jeton = nouveau_jeton(conn, compte["id"])
        self._json({"ok": True, "jeton": jeton,
                    "compte": {"id": compte["id"], "nom": compte["nom"]}})

    def _exporter_csv(self, sessions):
        buf = io.StringIO()
        entetes = ["id", "date", "date_fin", "type", "lieu", "borne", "ville", "puissance_kw",
                   "soc_depart", "soc_arrivee", "energie_kwh", "cout", "notes"]
        writer = csv.writer(buf, delimiter=";", lineterminator="\r\n")
        writer.writerow(entetes)
        for s in sessions:
            writer.writerow([s.get(c, "") for c in entetes])
        corps = ("\ufeff" + buf.getvalue()).encode("utf-8-sig")
        nom = f"recharges_{datetime.now():%Y%m%d_%H%M}.csv"
        self.send_response(200)
        self.send_header("Content-Type", "text/csv; charset=utf-8")
        self.send_header("Content-Disposition", f'attachment; filename="{nom}"')
        self.send_header("Content-Length", str(len(corps)))
        self.end_headers()
        self.wfile.write(corps)

    # ---- POST / PUT / DELETE
    def do_POST(self):
        chemin = urlparse(self.path).path
        try:
            donnees = self._corps_json()
        except ValueError as exc:
            return self._erreur(str(exc))
        if chemin == "/api/auth/login":
            return self._connexion(donnees)
        compte_id = self._utilisateur_exige()
        if compte_id is None:
            return
        if chemin == "/api/auth/mot-de-passe":
            return self._changer_mot_de_passe(donnees, compte_id)
        if chemin == "/api/auth/nom":
            return self._changer_nom(donnees, compte_id)
        try:
            if chemin == "/api/sessions":
                with connexion() as conn:
                    s = normaliser_session(donnees, conn, compte_id)
                    cur = conn.execute("""
                        INSERT INTO sessions (date, date_fin, type, lieu, borne, ville,
                                              puissance_kw, soc_depart, soc_arrivee,
                                              energie_kwh, cout, notes, utilisateur_id)
                        VALUES (:date, :date_fin, :type, :lieu, :borne, :ville, :puissance_kw,
                                :soc_depart, :soc_arrivee, :energie_kwh, :cout, :notes, :uid)
                    """, dict(s, uid=compte_id))
                    s["id"] = cur.lastrowid
                self._json(s, 201)
            elif chemin == "/api/reglages":
                if not isinstance(donnees, dict) or not donnees:
                    return self._erreur("Aucun réglage fourni.")
                with connexion() as conn:
                    for cle, valeur in donnees.items():
                        if not isinstance(cle, str) or not cle or len(cle) > 40:
                            continue
                        ecrire_reglage(conn, compte_id, cle, valeur)
                self._json({"ok": True})
            else:
                self._erreur("Route inconnue.", 404)
        except ValueError as exc:
            self._erreur(str(exc))
        except Exception as exc:
            self._erreur(f"Erreur serveur : {exc}", 500)

    def _changer_mot_de_passe(self, donnees, compte_id):
        if not isinstance(donnees, dict):
            return self._erreur("Requête invalide.")
        actuel = str(donnees.get("actuel") or "")
        nouveau = str(donnees.get("nouveau") or "")
        confirmation = str(donnees.get("confirmation") or "")
        if not actuel or not nouveau:
            return self._erreur("Mot de passe actuel et nouveau mot de passe obligatoires.")
        if nouveau != confirmation:
            return self._erreur("La confirmation ne correspond pas au nouveau mot de passe.")
        if len(nouveau) < 6:
            return self._erreur("Le nouveau mot de passe doit contenir au moins 6 caractères.")
        with connexion() as conn:
            compte = conn.execute("SELECT * FROM comptes WHERE id = ?", (compte_id,)).fetchone()
            if compte is None:
                return self._erreur("Compte introuvable.", 404)
            if not verifier_mot_de_passe(actuel, compte["mot_de_passe"]):
                return self._erreur("Mot de passe actuel incorrect.", 403)
            conn.execute("UPDATE comptes SET mot_de_passe = ?, maj_le = ? WHERE id = ?",
                         (hacher(nouveau), maintenant(), compte_id))
            # sécurité : on ferme toutes les sessions ouvertes, la nouvelle
            # connexion émettra un jeton frais
            conn.execute("DELETE FROM jetons WHERE compte_id = ?", (compte_id,))
        self._json({"ok": True,
                    "message": "Mot de passe modifié. Reconnecte-toi avec le nouveau."})

    def _changer_nom(self, donnees, compte_id):
        """Changement du nom d'utilisateur : confirmation par mot de passe
        obligatoire, puis toutes les sessions sont fermées."""
        if not isinstance(donnees, dict):
            return self._erreur("Requête invalide.")
        nom = str(donnees.get("nom") or "").strip()
        mot_de_passe = str(donnees.get("mot_de_passe") or "")
        if not nom:
            return self._erreur("Le nom d'utilisateur est obligatoire.")
        if len(nom) < 2 or len(nom) > 30:
            return self._erreur("Le nom d'utilisateur doit contenir entre 2 et 30 caractères.")
        if any(not (c.isalnum() or c in "._- ") for c in nom):
            return self._erreur("Caractères autorisés : lettres, chiffres, espace, . _ -")
        if "  " in nom or nom != " ".join(nom.split()):
            return self._erreur("Évite les espaces en double ou au début/à la fin.")
        if not mot_de_passe:
            return self._erreur("Confirme ton mot de passe pour changer ton nom d'utilisateur.")
        with connexion() as conn:
            compte = conn.execute("SELECT * FROM comptes WHERE id = ?", (compte_id,)).fetchone()
            if compte is None:
                return self._erreur("Compte introuvable.", 404)
            if not verifier_mot_de_passe(mot_de_passe, compte["mot_de_passe"]):
                return self._erreur("Mot de passe incorrect.", 403)
            if nom.lower() == str(compte["nom"]).strip().lower():
                return self._json({"ok": True, "nom": compte["nom"],
                                   "message": "C'est déjà ton nom d'utilisateur."})
            autre = compte_par_nom(conn, nom)
            if autre is not None and autre["id"] != compte_id:
                return self._erreur("Ce nom d'utilisateur est déjà pris.", 409)
            conn.execute("UPDATE comptes SET nom = ?, maj_le = ? WHERE id = ?",
                         (nom, maintenant(), compte_id))
            conn.execute("DELETE FROM jetons WHERE compte_id = ?", (compte_id,))
        self._json({"ok": True, "nom": nom,
                    "message": "Nom d'utilisateur modifié. Reconnecte-toi avec le nouveau."})

    # ---- écriture / suppression
    def do_PUT(self):
        chemin = urlparse(self.path).path
        if not chemin.startswith("/api/sessions/"):
            return self._erreur("Route inconnue.", 404)
        compte_id = self._utilisateur_exige()
        if compte_id is None:
            return
        try:
            session_id = int(chemin.rsplit("/", 1)[-1])
        except ValueError:
            return self._erreur("Identifiant invalide.")
        try:
            donnees = self._corps_json()
        except ValueError as exc:
            return self._erreur(str(exc))
        try:
            with connexion() as conn:
                if not existe_session(conn, session_id, compte_id):
                    return self._erreur("Session introuvable.", 404)
                s = normaliser_session(donnees, conn, compte_id)
                conn.execute("""
                    UPDATE sessions
                       SET date = :date, date_fin = :date_fin, type = :type,
                           lieu = :lieu, borne = :borne, ville = :ville,
                           puissance_kw = :puissance_kw, soc_depart = :soc_depart,
                           soc_arrivee = :soc_arrivee, energie_kwh = :energie_kwh,
                           cout = :cout, notes = :notes
                     WHERE id = :id AND utilisateur_id = :uid
                """, dict(s, id=session_id, uid=compte_id))
            self._json(s)
        except ValueError as exc:
            self._erreur(str(exc))
        except Exception as exc:
            self._erreur(f"Erreur serveur : {exc}", 500)

    def do_DELETE(self):
        chemin = urlparse(self.path).path
        if not chemin.startswith("/api/sessions/"):
            return self._erreur("Route inconnue.", 404)
        compte_id = self._utilisateur_exige()
        if compte_id is None:
            return
        try:
            session_id = int(chemin.rsplit("/", 1)[-1])
        except ValueError:
            return self._erreur("Identifiant invalide.")
        try:
            with connexion() as conn:
                cur = conn.execute(
                    "DELETE FROM sessions WHERE id = ? AND utilisateur_id = ?",
                    (session_id, compte_id))
            if cur.rowcount == 0:
                return self._erreur("Session introuvable.", 404)
            self._json({"ok": True})
        except Exception as exc:
            self._erreur(f"Erreur serveur : {exc}", 500)


# ---------------------------------------------------------------- démarrage

def main():
    init_db()
    serveur = ThreadingHTTPServer(("127.0.0.1", PORT), Gestionnaire)
    adresse = f"http://localhost:{PORT}"
    print(f"\nCarnet de recharge  →  {adresse}   (Ctrl+C pour arrêter)", flush=True)
    print(f"Base de donnees : {DB_PATH}", flush=True)
    if MOT_DE_PASSE_INITIAL:
        print(f"Premier lancement - compte cree : {COMPTE_PAR_DEFAUT}", flush=True)
        print(f"Mot de passe : {MOT_DE_PASSE_INITIAL}  (a changer depuis la page, bouton 'Compte')\n", flush=True)
    else:
        print("Connecte-toi avec ton compte et ton mot de passe.\n", flush=True)
    threading.Timer(1.2, lambda: webbrowser.open(adresse)).start()
    try:
        serveur.serve_forever()
    except KeyboardInterrupt:
        print("\nServeur arrêté.")
    finally:
        serveur.server_close()


if __name__ == "__main__":
    main()
