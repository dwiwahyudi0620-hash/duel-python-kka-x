#!/usr/bin/env python3
"""Duel Python KKA X — server API + frontend statis (stdlib saja).

Menjalankan:  DUEL_PORT=8827 DUEL_DB=/home/asistenmuse/duel-python-data/duel.db \
               python3 server.py
  (nohup: setsid nohup python3 server.py > duel-8827.log 2>&1 < /dev/null &)

Arsitektur: SATU proses melayani frontend statis + /api/* di satu origin
(http://117.102.75.4:8827) sehingga tidak ada masalah CORS/mixed-content
untuk pemakaian utama. Salinan statis di t310 :8826 dan GitHub Pages memanggil
API ini cross-origin (CORS allowlist di bawah; Pages HTTPS akan memblokir
HTTP -> aplikasi jatuh ke mode lokal).

Fitur: registrasi/login (PBKDF2), profil & poin, papan peringkat,
tantangan async (set soal sama, diverifikasi server), duel online real-time
(SSE + fallback polling), duel lokal terverifikasi.
Skor TIDAK pernah dipercaya dari klien: server menghitung ulang dari jawaban
per ronde berdasarkan questions.json.
"""
import hashlib
import json
import os
import random
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("DUEL_PORT", "8827"))
DB_PATH = os.environ.get("DUEL_DB", "/home/asistenmuse/duel-python-data/duel.db")
STATIC_DIR = os.environ.get(
    "DUEL_STATIC",
    os.path.join(SCRIPT_DIR, "static") if os.path.isdir(os.path.join(SCRIPT_DIR, "static")) else SCRIPT_DIR,
)
QUESTIONS_PATH = os.path.join(STATIC_DIR, "questions.json")

SESSION_DAYS = 30
CHALLENGE_TTL_DAYS = 3
ROOM_WAIT_TTL = 300          # 5 menit menunggu lawan gabung
ROOM_DISCONNECT_GRACE = 30   # detik sebelum match dibatalkan bila pemain putus
REVEAL_SECONDS = 8
BODY_LIMIT = 65536

KELAS_OK = ["X-6", "X-7", "X-8", "X-9", "X-10", "X-11", "X-12", "Lainnya"]
USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,20}$")
CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ"  # tanpa I, L, O agar kode mudah dibaca

CORS_ORIGINS = [
    "http://100.104.134.77:8826", "http://100.104.134.77:8827",
    "http://100.119.41.63:8826", "http://100.119.41.63:8827",
    "http://117.102.75.4:8826", "http://117.102.75.4:8827",
    "https://dwiwahyudi0620-hash.github.io",
]

MIME = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml", ".png": "image/png",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
}


def log(*a):
    print(datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


def utcnow_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# ---------------------------------------------------------------- soal
QUESTIONS = []
Q_BY_ID = {}


def load_questions():
    global QUESTIONS, Q_BY_ID
    with open(QUESTIONS_PATH, encoding="utf-8") as f:
        QUESTIONS = json.load(f)
    Q_BY_ID = {q["id"]: q for q in QUESTIONS}
    log("soal dimuat:", len(QUESTIONS), "dari", QUESTIONS_PATH)


def correct_index(q):
    m = re.match(r"^[A-E]$", str(q.get("answer", "")).strip())
    if m:
        i = ord(m.group(0)) - 65
        if i < len(q["options"]):
            return i
    norm = lambda s: str(s or "").strip().lower()
    for i, o in enumerate(q["options"]):
        if norm(o) == norm(q.get("answer")):
            return i
    return 0


def topics_available():
    seen = []
    for q in QUESTIONS:
        if q["topik"] not in seen:
            seen.append(q["topik"])
    return seen


def sample_question_ids(topic, n):
    """Acak set soal (pad dari topik lain bila pool kurang), kembalikan daftar id."""
    pool = [q for q in QUESTIONS if topic in ("Campuran", None, "") or q["topik"] == topic]
    random.shuffle(pool)
    picked = pool[:n]
    if len(picked) < n:
        rest = [q for q in QUESTIONS if q not in picked]
        random.shuffle(rest)
        picked += rest[: n - len(picked)]
    return [q["id"] for q in picked]


def score_answer(correct, time_left_ms, time_per, streak_before):
    """Hitung poin satu jawaban benar: +100 + bonus cepat (maks +50) + streak +25."""
    if not correct:
        return 0, 0
    speed = max(0, min(50, round(50 * max(0, time_left_ms) / (time_per * 1000))))
    streak = streak_before + 1
    bonus = 25 if streak >= 3 else 0
    return 100 + speed + bonus, streak


# ---------------------------------------------------------------- db
def db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    c = db()
    c.executescript("""
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      kelas TEXT NOT NULL, sekolah TEXT NOT NULL, absen TEXT,
      pw_hash TEXT NOT NULL, salt TEXT NOT NULL,
      points INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0,
      matches INTEGER NOT NULL DEFAULT 0, challenges_won INTEGER NOT NULL DEFAULT 0,
      best_streak INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS matches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
      user1_id INTEGER, user2_id INTEGER, score1 INTEGER NOT NULL,
      score2 INTEGER NOT NULL, winner_id INTEGER, topic TEXT, rounds INTEGER,
      created_at TEXT NOT NULL, detail TEXT
    );
    CREATE TABLE IF NOT EXISTS challenges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      challenger_id INTEGER NOT NULL, opponent_id INTEGER NOT NULL,
      topic TEXT NOT NULL, n_questions INTEGER NOT NULL, time_per INTEGER NOT NULL,
      question_ids TEXT NOT NULL,
      challenger_answers TEXT, opponent_answers TEXT,
      challenger_score INTEGER, opponent_score INTEGER,
      status TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE,
      creator_id INTEGER NOT NULL, opponent_id INTEGER,
      topic TEXT NOT NULL, rounds INTEGER NOT NULL, time_per INTEGER NOT NULL,
      question_ids TEXT NOT NULL, state TEXT NOT NULL,
      created_at TEXT NOT NULL, expires_at TEXT NOT NULL
    );
    """)
    c.commit()
    c.close()
    log("database siap:", DB_PATH)


def user_public(row):
    return {
        "id": row["id"], "username": row["username"], "name": row["name"],
        "kelas": row["kelas"], "sekolah": row["sekolah"], "absen": row["absen"],
        "points": row["points"], "wins": row["wins"], "losses": row["losses"],
        "draws": row["draws"], "matches": row["matches"],
        "challenges_won": row["challenges_won"], "best_streak": row["best_streak"],
        "created_at": row["created_at"],
    }


def hash_pw(password, salt=None):
    salt = salt or secrets.token_hex(16)
    h = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), 200_000)
    return salt, h.hex()


def award_points(conn, user_id, game_score, outcome, max_streak):
    """outcome: 'win'|'draw'|'loss'. Poin = skor game + bonus hasil."""
    bonus = {"win": 100, "draw": 50, "loss": 25}.get(outcome, 0)
    conn.execute(
        "UPDATE users SET points = points + ?, wins = wins + ?, losses = losses + ?, "
        "draws = draws + ?, matches = matches + 1, "
        "best_streak = MAX(best_streak, ?) WHERE id = ?",
        (game_score + bonus,
         1 if outcome == "win" else 0, 1 if outcome == "loss" else 0,
         1 if outcome == "draw" else 0, max_streak, user_id),
    )


def verify_answers(question_ids, answers, time_per):
    """Hitung ulang skor dari jawaban per ronde. answers: [{qid, chosen, time_left_ms}].
    Mengembalikan (score, max_streak, per_round[{qid, correct, points}])."""
    if not isinstance(answers, list) or len(answers) != len(question_ids):
        raise ValueError("jumlah jawaban tidak sama dengan jumlah soal")
    score = 0
    streak = 0
    max_streak = 0
    per_round = []
    seen = set()
    for ans, qid in zip(answers, question_ids):
        if qid in seen:
            raise ValueError("soal ganda: " + str(qid))
        seen.add(qid)
        q = Q_BY_ID.get(qid)
        if q is None:
            raise ValueError("soal tidak dikenal: " + str(qid))
        chosen = ans.get("chosen")
        tleft = ans.get("time_left_ms", 0)
        try:
            tleft = int(tleft)
        except (TypeError, ValueError):
            tleft = 0
        tleft = max(0, min(time_per * 1000, tleft))
        ci = correct_index(q)
        correct = isinstance(chosen, int) and chosen == ci
        if correct:
            pts, streak = score_answer(True, tleft, time_per, streak)
            score += pts
            max_streak = max(max_streak, streak)
        else:
            pts, streak = 0, 0
        per_round.append({"qid": qid, "correct": correct, "points": pts})
    return score, max_streak, per_round


# ---------------------------------------------------------------- rate limit
RATE = {}
RATE_LOCK = threading.Lock()


def rate_ok(key, limit, window_s):
    now = time.time()
    with RATE_LOCK:
        lst = [t for t in RATE.get(key, []) if now - t < window_s]
        if len(lst) >= limit:
            RATE[key] = lst
            return False
        lst.append(now)
        RATE[key] = lst
        return True


# ---------------------------------------------------------------- rooms (real-time, di memori)
ROOMS = {}
ROOMS_LOCK = threading.Lock()


class Room:
    def __init__(self, row):
        self.id = row["id"]
        self.code = row["code"]
        self.creator_id = row["creator_id"]
        self.opponent_id = row["opponent_id"]
        self.topic = row["topic"]
        self.rounds = row["rounds"]
        self.time_per = row["time_per"]
        self.qids = json.loads(row["question_ids"])
        self.state = row["state"]  # waiting|lobby|countdown|round|reveal|finished|cancelled
        self.round_idx = 0
        self.scores = {}
        self.streaks = {}
        self.locked = set()
        self.phase = None
        self.turn = None
        self.round_deadline = 0.0
        self.reveal_until = 0.0
        self.countdown_until = 0.0
        self.next_votes = set()
        self.sd = False
        self.used_ids = set(self.qids)
        self.round_log = []
        self.disconnected = {}  # user_id -> timestamp
        self.created_at = time.time()
        self.expires_at = self.created_at + ROOM_WAIT_TTL
        self.subs = []  # list[queue.Queue]
        self.seq = 0
        self.last_event = None

    def players(self):
        ps = [self.creator_id]
        if self.opponent_id:
            ps.append(self.opponent_id)
        return ps

    def broadcast(self, event):
        self.seq += 1
        event = dict(event)
        event["seq"] = self.seq
        self.last_event = event
        for q in list(self.subs):
            try:
                q.put_nowait(event)
            except Exception:
                pass

    def snapshot(self, for_user=None):
        q = None
        if self.state in ("round", "reveal") and 0 <= self.round_idx < len(self.qids):
            qid = self.qids[self.round_idx]
            qq = Q_BY_ID.get(qid)
            if qq:
                q = {"id": qid, "stem": qq["stem"], "options": qq["options"],
                     "bentuk": qq["bentuk"], "topik": qq["topik"]}
        return {
            "id": self.id, "code": self.code, "creator_id": self.creator_id,
            "opponent_id": self.opponent_id, "topic": self.topic,
            "rounds": self.rounds, "time_per": self.time_per,
            "state": self.state, "phase": self.phase, "turn": self.turn,
            "round_idx": self.round_idx, "total_rounds": len(self.qids),
            "scores": self.scores, "streaks": self.streaks,
            "locked": sorted(self.locked), "sd": self.sd,
            "round_deadline": self.round_deadline, "reveal_until": self.reveal_until,
            "countdown_until": self.countdown_until,
            "question": q, "seq": self.seq,
        }


def get_room(room_id):
    with ROOMS_LOCK:
        return ROOMS.get(int(room_id)) if str(room_id).isdigit() else None


def room_finish(room, winner_id):
    """Catat match + beri poin, lalu umumkan selesai."""
    c = db()
    try:
        uids = room.players()
        s1 = room.scores.get(uids[0], 0)
        s2 = room.scores.get(uids[1], 0) if len(uids) > 1 else 0
        c.execute(
            "INSERT INTO matches (kind, user1_id, user2_id, score1, score2, winner_id, topic, rounds, created_at, detail) "
            "VALUES ('online', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (uids[0], uids[1] if len(uids) > 1 else None, s1, s2, winner_id,
             room.topic, room.rounds, utcnow_iso(),
             json.dumps({"log": room.round_log, "sd": room.sd}, ensure_ascii=False)),
        )
        for uid in uids:
            if uid is None:
                continue
            sc = room.scores.get(uid, 0)
            outcome = "draw" if winner_id is None else ("win" if winner_id == uid else "loss")
            ms = max([r["streak"] for r in room.round_log if r["player"] == uid] + [0])
            award_points(c, uid, sc, outcome, ms)
        c.commit()
    finally:
        c.close()
    room.state = "finished"
    room.broadcast({
        "type": "finished", "scores": room.scores,
        "winner_id": winner_id, "sd": room.sd,
    })
    log("room", room.id, "selesai, pemenang:", winner_id, "skor:", room.scores)


def room_start_round(room):
    if room.round_idx >= len(room.qids):
        # selesai: seri -> sudden death, kalau tidak tentukan pemenang
        uids = room.players()
        s1 = room.scores.get(uids[0], 0)
        s2 = room.scores.get(uids[1], 0) if len(uids) > 1 else 0
        if s1 == s2 and len(uids) > 1:
            rest = [q for q in QUESTIONS if q["id"] not in room.used_ids]
            if not rest:
                rest = list(QUESTIONS)
            random.shuffle(rest)
            q = rest[0]
            room.used_ids.add(q["id"])
            room.qids.append(q["id"])
            room.sd = True
            room.broadcast({"type": "sudden_death", "question_no": len(room.qids)})
        else:
            winner = None if s1 == s2 else (uids[0] if s1 > s2 else uids[1])
            room_finish(room, winner)
            return
    room.phase = "rebut"
    room.turn = None
    room.locked = set()
    room.next_votes = set()
    room.round_deadline = time.time() + room.time_per
    room.state = "round"
    qid = room.qids[room.round_idx]
    q = Q_BY_ID[qid]
    room.broadcast({
        "type": "round", "round_idx": room.round_idx, "total": len(room.qids),
        "sd": room.sd, "question": {"id": qid, "stem": q["stem"], "options": q["options"],
                                    "bentuk": q["bentuk"], "topik": q["topik"]},
        "time_per": room.time_per, "deadline": room.round_deadline,
        "scores": room.scores,
    })


def room_reveal(room, note):
    qid = room.qids[room.round_idx]
    q = Q_BY_ID[qid]
    room.phase = "reveal"
    room.state = "reveal"
    room.reveal_until = time.time() + REVEAL_SECONDS
    room.broadcast({
        "type": "reveal", "round_idx": room.round_idx,
        "correct_index": correct_index(q), "explanation": q.get("explanation", ""),
        "note": note, "scores": room.scores, "streaks": room.streaks,
    })


def room_advance(room):
    room.round_idx += 1
    room_start_round(room)


def room_cancel(room, reason):
    if room.state in ("finished", "cancelled"):
        return
    room.state = "cancelled"
    room.broadcast({"type": "cancelled", "reason": reason})
    c = db()
    try:
        c.execute("UPDATE rooms SET state='cancelled' WHERE id=?", (room.id,))
        c.commit()
    finally:
        c.close()
    log("room", room.id, "dibatalkan:", reason)


def room_sweeper():
    """Thread latar: deadline ronde, reveal, countdown, kedaluwarsa, putus koneksi."""
    import queue as _q
    while True:
        time.sleep(0.2)
        now = time.time()
        with ROOMS_LOCK:
            rooms = list(ROOMS.values())
        for room in rooms:
            try:
                if room.state in ("finished", "cancelled"):
                    continue
                if room.state == "waiting" and now > room.expires_at:
                    room_cancel(room, "waktu menunggu habis")
                    continue
                if room.state == "countdown" and now >= room.countdown_until:
                    room_start_round(room)
                    continue
                if room.state == "round" and room.phase in ("rebut", "answer", "steal"):
                    if now >= room.round_deadline:
                        room.round_log.append({
                            "round": room.round_idx, "player": None, "correct": False,
                            "points": 0, "streak": 0, "note": "timeout",
                        })
                        room_reveal(room, "Waktu habis — tidak ada jawaban benar di ronde ini.")
                    continue
                if room.state == "reveal":
                    if now >= room.reveal_until or len(room.next_votes) >= 2:
                        room_advance(room)
                    continue
                # pemain putus di tengah match aktif
                if room.state in ("round", "reveal", "countdown"):
                    for uid, ts in list(room.disconnected.items()):
                        if now - ts > ROOM_DISCONNECT_GRACE:
                            other = [p for p in room.players() if p != uid]
                            room_cancel(room, "opponent_left")
                            break
            except Exception as e:
                log("sweeper error room", room.id, ":", e)

# ---------------------------------------------------------------- HTTP
def clean_str(v, maxlen=80):
    if not isinstance(v, str):
        return ""
    return v.strip()[:maxlen]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    # -- util -------------------------------------------------------------
    def log_message(self, fmt, *args):
        log("%s %s" % (self.address_string(), fmt % args))

    def client_ip(self):
        return self.client_address[0]

    def send_json(self, status, obj, extra_headers=None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors_headers()
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _cors_headers(self):
        origin = self.headers.get("Origin", "")
        allowed = None
        if origin in CORS_ORIGINS:
            allowed = origin
        elif re.match(r"^http://(localhost|127\.0\.0\.1)(:\d+)?$", origin or ""):
            allowed = origin
        if allowed:
            self.send_header("Access-Control-Allow-Origin", allowed)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.send_header("Vary", "Origin")

    def read_json(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = 0
        if n <= 0 or n > BODY_LIMIT:
            return None
        raw = self.rfile.read(n)
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return None

    def auth_user(self):
        h = self.headers.get("Authorization", "")
        m = re.match(r"^Bearer\s+(\S+)$", h or "")
        if not m:
            return None
        token = m.group(1)
        c = db()
        try:
            row = c.execute(
                "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
                "WHERE s.token = ? AND s.expires_at > ?",
                (token, utcnow_iso()),
            ).fetchone()
            return user_public(row) if row else None
        finally:
            c.close()

    # -- routing ----------------------------------------------------------
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self._cors_headers()
        self.end_headers()

    def do_GET(self):
        u = urlparse(self.path)
        path = u.path
        qs = parse_qs(u.query)
        try:
            if path == "/api/health":
                return self.send_json(200, {"ok": True, "service": "duel-python-kka-x",
                                            "version": "2.0", "time": utcnow_iso()})
            if path.startswith("/api/room/") and path.endswith("/stream"):
                return self.handle_sse(u)
            if path.startswith("/api/room/by-code/"):
                return self.api_room_by_code(path[len("/api/room/by-code/"):])
            if path == "/api/me":
                return self.api_me()
            if path == "/api/leaderboard":
                return self.api_leaderboard(qs)
            if path == "/api/players":
                return self.api_players(qs)
            if path == "/api/challenges":
                return self.api_challenges()
            if path.startswith("/api/challenge/"):
                return self.api_challenge_get(path)
            if path.startswith("/api/room/") and path.endswith("/state"):
                return self.api_room_state(path)
            if path == "/api/history":
                return self.api_history(qs)
            if path == "/api/rooms/mine":
                return self.api_rooms_mine()
            if path.startswith("/api/"):
                return self.send_json(404, {"ok": False, "error": "endpoint tidak dikenal"})
            return self.serve_static(path)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            log("GET error", path, ":", repr(e))
            try:
                self.send_json(500, {"ok": False, "error": "kesalahan server"})
            except Exception:
                pass

    def do_POST(self):
        u = urlparse(self.path)
        path = u.path
        try:
            if path == "/api/register":
                return self.api_register()
            if path == "/api/login":
                return self.api_login()
            if path == "/api/match/local":
                return self.api_match_local()
            if path == "/api/challenge":
                return self.api_challenge_create()
            m = re.match(r"^/api/challenge/(\d+)/(decline|play)$", path)
            if m:
                return self.api_challenge_action(int(m.group(1)), m.group(2))
            m = re.match(r"^/api/room$", path)
            if m:
                return self.api_room_create()
            m = re.match(r"^/api/room/(\d+)/(join|ready|buzz|answer|next|leave)$", path)
            if m:
                return self.api_room_action(int(m.group(1)), m.group(2))
            if path.startswith("/api/"):
                return self.send_json(404, {"ok": False, "error": "endpoint tidak dikenal"})
            return self.send_json(404, {"ok": False, "error": "tidak ditemukan"})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            log("POST error", path, ":", repr(e))
            try:
                self.send_json(500, {"ok": False, "error": "kesalahan server"})
            except Exception:
                pass

    # -- static -----------------------------------------------------------
    def serve_static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        rel = path.lstrip("/").replace("\\", "/")
        if ".." in rel.split("/") or rel.startswith("/"):
            return self.send_json(403, {"ok": False, "error": "dilarang"})
        full = os.path.join(STATIC_DIR, rel)
        if not os.path.isfile(full):
            return self.send_json(404, {"ok": False, "error": "tidak ditemukan"})
        ext = os.path.splitext(full)[1].lower()
        with open(full, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control",
                         "no-store" if ext in (".js",) and rel == "sw.js" else "no-cache")
        self._cors_headers()
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    # -- auth -------------------------------------------------------------
    def api_register(self):
        if not rate_ok((self.client_ip(), "register"), 20, 3600):
            return self.send_json(429, {"ok": False, "error": "Terlalu banyak pendaftaran, coba lagi nanti."})
        b = self.read_json()
        if b is None:
            return self.send_json(400, {"ok": False, "error": "Data tidak valid (JSON)."})
        name = clean_str(b.get("name"), 50)
        username = clean_str(b.get("username"), 20)
        kelas = clean_str(b.get("kelas"), 10)
        sekolah = clean_str(b.get("sekolah"), 80) or "SMAN 2 Kota Mojokerto"
        absen = clean_str(b.get("absen"), 10)
        password = b.get("password") or ""
        if len(name) < 2:
            return self.send_json(400, {"ok": False, "error": "Nama lengkap minimal 2 huruf."})
        if not USERNAME_RE.match(username):
            return self.send_json(400, {"ok": False, "error": "Username 3–20 karakter: huruf, angka, underscore."})
        if kelas not in KELAS_OK:
            return self.send_json(400, {"ok": False, "error": "Kelas tidak dikenal."})
        if len(sekolah) < 2:
            return self.send_json(400, {"ok": False, "error": "Asal sekolah wajib diisi."})
        if absen and not re.match(r"^[A-Za-z0-9\-]{1,10}$", absen):
            return self.send_json(400, {"ok": False, "error": "Nomor absen maksimal 10 karakter (huruf/angka)."})
        if not isinstance(password, str) or not (4 <= len(password) <= 64):
            return self.send_json(400, {"ok": False, "error": "Kata sandi minimal 4 karakter."})
        salt, pw_hash = hash_pw(password)
        c = db()
        try:
            clash = c.execute("SELECT id FROM users WHERE LOWER(username) = LOWER(?)",
                              (username,)).fetchone()
            if clash:
                return self.send_json(409, {"ok": False, "error": "Username sudah dipakai, pilih yang lain."})
            cur = c.execute(
                "INSERT INTO users (username, name, kelas, sekolah, absen, pw_hash, salt, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (username, name, kelas, sekolah, absen or None, pw_hash, salt, utcnow_iso()))
            uid = cur.lastrowid
            token, exp = self._new_session(c, uid)
            c.commit()
            user = user_public(c.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone())
            log("register:", username, "kelas", kelas)
            return self.send_json(201, {"ok": True, "token": token, "expires_at": exp, "user": user})
        finally:
            c.close()

    def _new_session(self, conn, uid):
        token = secrets.token_urlsafe(32)
        exp = (datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)).isoformat(timespec="seconds")
        conn.execute("INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)",
                     (token, uid, exp))
        return token, exp

    def api_login(self):
        if not rate_ok((self.client_ip(), "login"), 5, 60):
            return self.send_json(429, {"ok": False, "error": "Terlalu banyak percobaan login, tunggu 1 menit."})
        b = self.read_json()
        if b is None:
            return self.send_json(400, {"ok": False, "error": "Data tidak valid (JSON)."})
        username = clean_str(b.get("username"), 20)
        password = b.get("password") or ""
        c = db()
        try:
            row = c.execute("SELECT * FROM users WHERE LOWER(username) = LOWER(?)",
                            (username,)).fetchone()
            if not row:
                return self.send_json(401, {"ok": False, "error": "Username atau kata sandi salah."})
            _, pw_hash = hash_pw(password, row["salt"])
            if pw_hash != row["pw_hash"]:
                return self.send_json(401, {"ok": False, "error": "Username atau kata sandi salah."})
            token, exp = self._new_session(c, row["id"])
            c.commit()
            return self.send_json(200, {"ok": True, "token": token, "expires_at": exp,
                                        "user": user_public(row)})
        finally:
            c.close()

    def api_me(self):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        c = db()
        try:
            rank = c.execute("SELECT COUNT(*) + 1 FROM users WHERE points > ?",
                             (me["points"],)).fetchone()[0]
            me = dict(me)
            me["rank"] = rank
            me["total_players"] = c.execute("SELECT COUNT(*) FROM users").fetchone()[0]
            return self.send_json(200, {"ok": True, "user": me})
        finally:
            c.close()

    def api_leaderboard(self, qs):
        kelas = (qs.get("kelas") or [""])[0]
        c = db()
        try:
            if kelas and kelas in KELAS_OK:
                rows = c.execute(
                    "SELECT username, name, kelas, sekolah, points, wins, losses, draws, matches "
                    "FROM users WHERE kelas = ? ORDER BY points DESC, wins DESC LIMIT 100",
                    (kelas,)).fetchall()
            else:
                rows = c.execute(
                    "SELECT username, name, kelas, sekolah, points, wins, losses, draws, matches "
                    "FROM users ORDER BY points DESC, wins DESC LIMIT 100").fetchall()
            out = []
            for i, r in enumerate(rows, 1):
                d = dict(r)
                d["rank"] = i
                out.append(d)
            return self.send_json(200, {"ok": True, "leaderboard": out})
        finally:
            c.close()

    def api_players(self, qs):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        q = clean_str((qs.get("q") or [""])[0], 30)
        c = db()
        try:
            if q:
                like = "%" + q + "%"
                rows = c.execute(
                    "SELECT id, username, name, kelas, sekolah, points FROM users "
                    "WHERE id != ? AND (username LIKE ? OR name LIKE ?) "
                    "ORDER BY points DESC LIMIT 30", (me["id"], like, like)).fetchall()
            else:
                rows = c.execute(
                    "SELECT id, username, name, kelas, sekolah, points FROM users "
                    "WHERE id != ? ORDER BY points DESC LIMIT 30", (me["id"],)).fetchall()
            return self.send_json(200, {"ok": True, "players": [dict(r) for r in rows]})
        finally:
            c.close()

    def api_room_by_code(self, code):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        code = (code or "").strip().upper()
        c = db()
        try:
            row = c.execute(
                "SELECT r.id, r.code, r.creator_id, r.opponent_id, r.topic, r.rounds, "
                "r.time_per, r.state, u1.name AS creator_name "
                "FROM rooms r JOIN users u1 ON u1.id = r.creator_id "
                "WHERE r.code = ? AND r.state IN ('waiting','lobby')", (code,)).fetchone()
            if not row:
                return self.send_json(404, {"ok": False, "error": "Ruang tidak ditemukan atau sudah penuh."})
            return self.send_json(200, {"ok": True, "room": dict(row)})
        finally:
            c.close()

    def api_rooms_mine(self):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        c = db()
        try:
            rows = c.execute(
                "SELECT r.id, r.code, r.creator_id, r.opponent_id, r.topic, r.rounds, "
                "r.time_per, r.state, r.created_at, u1.name AS creator_name, u2.name AS opponent_name "
                "FROM rooms r JOIN users u1 ON u1.id = r.creator_id "
                "LEFT JOIN users u2 ON u2.id = r.opponent_id "
                "WHERE (r.creator_id = ? OR r.opponent_id = ?) "
                "AND r.state IN ('waiting','lobby','countdown','round','reveal') "
                "ORDER BY r.id DESC LIMIT 20", (me["id"], me["id"])).fetchall()
            return self.send_json(200, {"ok": True, "rooms": [dict(r) for r in rows]})
        finally:
            c.close()

    def api_history(self, qs):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        try:
            limit = min(50, max(1, int((qs.get("limit") or ["20"])[0])))
        except ValueError:
            limit = 20
        c = db()
        try:
            rows = c.execute(
                "SELECT m.*, u1.name AS name1, u2.name AS name2, u1.username AS un1, u2.username AS un2 "
                "FROM matches m LEFT JOIN users u1 ON u1.id = m.user1_id "
                "LEFT JOIN users u2 ON u2.id = m.user2_id "
                "WHERE m.user1_id = ? OR m.user2_id = ? ORDER BY m.id DESC LIMIT ?",
                (me["id"], me["id"], limit)).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d.pop("detail", None)
                out.append(d)
            return self.send_json(200, {"ok": True, "history": out})
        finally:
            c.close()

    # -- duel lokal terverifikasi ------------------------------------------
    def api_match_local(self):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        b = self.read_json()
        if b is None:
            return self.send_json(400, {"ok": False, "error": "Data tidak valid (JSON)."})
        p1 = b.get("player1")
        p2 = b.get("player2")  # boleh null (vs Bot) atau {"id":..., "token": "..."}
        mode = clean_str(b.get("mode"), 20) or "duel2"
        topic = clean_str(b.get("topic"), 40) or "Campuran"
        try:
            rounds = int(b.get("rounds"))
            time_per = int(b.get("time_per"))
        except (TypeError, ValueError):
            return self.send_json(400, {"ok": False, "error": "Jumlah ronde/waktu tidak valid."})
        if rounds not in (5, 10, 15, 20) or time_per not in (10, 15, 20, 30):
            return self.send_json(400, {"ok": False, "error": "Jumlah ronde/waktu tidak valid."})
        if topic != "Campuran" and topic not in topics_available():
            return self.send_json(400, {"ok": False, "error": "Topik tidak dikenal."})
        # pemain 1 harus diri sendiri; pemain 2 (bila terdaftar) harus login juga
        u1 = me["id"]
        u2 = None
        if p2:
            tok2 = (p2 or {}).get("token")
            uid2 = (p2 or {}).get("id")
            if not tok2 or not isinstance(uid2, int):
                return self.send_json(400, {"ok": False, "error": "Pemain 2 belum masuk (login dulu)."})
            c = db()
            try:
                row = c.execute(
                    "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
                    "WHERE s.token = ? AND s.expires_at > ? AND u.id = ?",
                    (tok2, utcnow_iso(), uid2)).fetchone()
                if not row:
                    return self.send_json(401, {"ok": False, "error": "Sesi pemain 2 tidak valid."})
                u2 = row["id"]
            finally:
                c.close()
        rounds_data = b.get("events")
        qids = b.get("qids")
        if not isinstance(qids, list) or len(qids) != rounds:
            return self.send_json(400, {"ok": False, "error": "Daftar soal tidak lengkap."})
        if any(q not in Q_BY_ID for q in qids) or len(set(qids)) != len(qids):
            return self.send_json(400, {"ok": False, "error": "Soal tidak dikenal / berulang."})
        if not isinstance(rounds_data, list):
            return self.send_json(400, {"ok": False, "error": "Data ronde tidak lengkap."})
        # validasi event jawaban: satu event per (ronde, pemain), qid harus cocok
        seen = set()
        ev_by_round = {}
        for e in rounds_data:
            if not isinstance(e, dict):
                return self.send_json(400, {"ok": False, "error": "Event jawaban tidak valid."})
            r = e.get("round")
            actor = e.get("actor")
            if not isinstance(r, int) or not (0 <= r < rounds) or actor not in (0, 1):
                return self.send_json(400, {"ok": False, "error": "Event jawaban tidak valid."})
            if e.get("qid") != qids[r] or (r, actor) in seen:
                return self.send_json(400, {"ok": False, "error": "Event jawaban tidak valid."})
            seen.add((r, actor))
            chosen = e.get("chosen")
            if chosen is not None and (not isinstance(chosen, int)
                                       or not (0 <= chosen < len(Q_BY_ID[qids[r]]["options"]))):
                return self.send_json(400, {"ok": False, "error": "Jawaban tidak valid."})
            try:
                tleft = max(0, min(time_per * 1000, int(e.get("time_left_ms", 0))))
            except (TypeError, ValueError):
                tleft = 0
            ev_by_round.setdefault(r, []).append(
                {"actor": actor, "chosen": chosen, "time_left_ms": tleft})
        # hitung ulang skor dari jawaban (jangan percaya skor klien)
        scores = {0: 0, 1: 0}
        streaks = {0: 0, 1: 0}
        max_streak = {0: 0, 1: 0}
        log_rows = []
        for r in range(rounds):
            q = Q_BY_ID[qids[r]]
            ci = correct_index(q)
            round_scored = False
            for e in ev_by_round.get(r, []):
                actor = e["actor"]
                if round_scored:
                    break  # ronde berakhir begitu ada jawaban benar
                if actor == 1 and u2 is None:
                    continue  # jawaban Bot tidak dihitung ke akun
                chosen = e["chosen"]
                correct = isinstance(chosen, int) and chosen == ci
                if correct:
                    pts, streaks[actor] = score_answer(True, e["time_left_ms"], time_per, streaks[actor])
                    scores[actor] += pts
                    max_streak[actor] = max(max_streak[actor], streaks[actor])
                    round_scored = True
                else:
                    pts = 0
                    streaks[actor] = 0
                log_rows.append({"round": r, "qid": qids[r], "player": actor, "correct": correct,
                                 "points": pts, "streak": streaks[actor]})
        s1, s2 = scores[0], scores[1]
        winner = None
        if u2 is not None:
            winner = u1 if s1 > s2 else (u2 if s2 > s1 else None)
        c = db()
        try:
            c.execute(
                "INSERT INTO matches (kind, user1_id, user2_id, score1, score2, winner_id, topic, rounds, created_at, detail) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                ("solo" if u2 is None else "local", u1, u2, s1, s2, winner, topic, rounds,
                 utcnow_iso(), json.dumps({"log": log_rows}, ensure_ascii=False)))
            if u2 is None:
                gs = b.get("guest_score2")
                if isinstance(gs, int):
                    out1 = "win" if s1 > gs else ("draw" if s1 == gs else "loss")
                else:
                    out1 = "win" if s1 > 0 else "loss"
                award_points(c, u1, s1, out1, max_streak[0])
                earned1 = s1 + {"win": 100, "draw": 50, "loss": 25}[out1]
            else:
                for uid, sc, out in ((u1, s1, "draw" if winner is None else ("win" if winner == u1 else "loss")),
                                     (u2, s2, "draw" if winner is None else ("win" if winner == u2 else "loss"))):
                    award_points(c, uid, sc, out, max_streak[0 if uid == u1 else 1])
                earned1 = s1 + {"draw": 50, "win": 100, "loss": 25}[
                    "draw" if winner is None else ("win" if winner == u1 else "loss")]
            c.commit()
            log("match lokal:", u1, "vs", u2, "skor", s1, "-", s2)
            return self.send_json(200, {"ok": True, "score1": s1, "score2": s2,
                                        "winner_id": winner,
                                        "points_earned": {str(u1): earned1}})
        finally:
            c.close()

    # -- tantangan async ----------------------------------------------------
    def api_challenge_create(self):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        b = self.read_json()
        if b is None:
            return self.send_json(400, {"ok": False, "error": "Data tidak valid (JSON)."})
        try:
            opp_id = int(b.get("opponent_id"))
            nq = int(b.get("n_questions"))
            time_per = int(b.get("time_per", 20))
        except (TypeError, ValueError):
            return self.send_json(400, {"ok": False, "error": "Data tantangan tidak valid."})
        topic = clean_str(b.get("topic"), 40) or "Campuran"
        if nq not in (5, 10) or time_per not in (10, 15, 20, 30):
            return self.send_json(400, {"ok": False, "error": "Jumlah soal/waktu tidak valid."})
        if topic != "Campuran" and topic not in topics_available():
            return self.send_json(400, {"ok": False, "error": "Topik tidak dikenal."})
        if opp_id == me["id"]:
            return self.send_json(400, {"ok": False, "error": "Tidak bisa menantang diri sendiri."})
        c = db()
        try:
            if not c.execute("SELECT id FROM users WHERE id=?", (opp_id,)).fetchone():
                return self.send_json(404, {"ok": False, "error": "Lawan tidak ditemukan."})
            qids = sample_question_ids(topic, nq)
            exp = (datetime.now(timezone.utc) + timedelta(days=CHALLENGE_TTL_DAYS)).isoformat(timespec="seconds")
            cur = c.execute(
                "INSERT INTO challenges (challenger_id, opponent_id, topic, n_questions, time_per, "
                "question_ids, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 'awaiting_challenger', ?, ?)",
                (me["id"], opp_id, topic, nq, time_per, json.dumps(qids), utcnow_iso(), exp))
            c.commit()
            return self.send_json(201, {"ok": True, "challenge": {
                "id": cur.lastrowid, "opponent_id": opp_id, "topic": topic,
                "n_questions": nq, "time_per": time_per,
                "question_ids": qids, "status": "awaiting_challenger",
                "expires_at": exp}})
        finally:
            c.close()

    def api_challenges(self):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        c = db()
        try:
            c.execute("UPDATE challenges SET status='expired' WHERE status IN ('awaiting_challenger','waiting_opponent') AND expires_at < ?",
                      (utcnow_iso(),))
            c.commit()
            rows = c.execute(
                "SELECT ch.*, u1.name AS challenger_name, u1.username AS challenger_username, "
                "u2.name AS opponent_name, u2.username AS opponent_username "
                "FROM challenges ch JOIN users u1 ON u1.id = ch.challenger_id "
                "JOIN users u2 ON u2.id = ch.opponent_id "
                "WHERE ch.challenger_id = ? OR ch.opponent_id = ? ORDER BY ch.id DESC LIMIT 50",
                (me["id"], me["id"])).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d.pop("challenger_answers", None)
                d.pop("opponent_answers", None)
                out.append(d)
            return self.send_json(200, {"ok": True, "challenges": out})
        finally:
            c.close()

    def api_challenge_get(self, path):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        m = re.match(r"^/api/challenge/(\d+)$", path)
        if not m:
            return self.send_json(404, {"ok": False, "error": "tidak ditemukan"})
        cid = int(m.group(1))
        c = db()
        try:
            r = c.execute("SELECT * FROM challenges WHERE id=?", (cid,)).fetchone()
            if not r:
                return self.send_json(404, {"ok": False, "error": "Tantangan tidak ditemukan."})
            d = dict(r)
            if me["id"] not in (d["challenger_id"], d["opponent_id"]):
                return self.send_json(403, {"ok": False, "error": "Bukan tantanganmu."})
            # jawaban lawan disembunyikan sampai selesai
            if d["status"] != "done":
                if me["id"] == d["challenger_id"]:
                    d["opponent_answers"] = None
                else:
                    d["challenger_answers"] = None
            return self.send_json(200, {"ok": True, "challenge": d})
        finally:
            c.close()

    def api_challenge_action(self, cid, action):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        c = db()
        try:
            r = c.execute("SELECT * FROM challenges WHERE id=?", (cid,)).fetchone()
            if not r:
                return self.send_json(404, {"ok": False, "error": "Tantangan tidak ditemukan."})
            d = dict(r)
            if action == "decline":
                if me["id"] != d["opponent_id"] or d["status"] not in ("awaiting_challenger", "waiting_opponent"):
                    return self.send_json(400, {"ok": False, "error": "Tantangan ini tidak bisa ditolak."})
                c.execute("UPDATE challenges SET status='declined' WHERE id=?", (cid,))
                c.commit()
                return self.send_json(200, {"ok": True, "status": "declined"})
            # play
            is_ch = me["id"] == d["challenger_id"]
            is_op = me["id"] == d["opponent_id"]
            if not (is_ch or is_op):
                return self.send_json(403, {"ok": False, "error": "Bukan tantanganmu."})
            if is_ch and d["status"] != "awaiting_challenger":
                return self.send_json(400, {"ok": False, "error": "Giliranmu sudah selesai / tantangan berakhir."})
            if is_op and d["status"] != "waiting_opponent":
                return self.send_json(400, {"ok": False, "error": "Belum giliranmu — penantang belum bermain."})
            b = self.read_json()
            if b is None or not isinstance(b.get("answers"), list):
                return self.send_json(400, {"ok": False, "error": "Jawaban tidak valid."})
            qids = json.loads(d["question_ids"])
            try:
                score, max_streak, per_round = verify_answers(qids, b["answers"], d["time_per"])
            except ValueError as e:
                return self.send_json(400, {"ok": False, "error": str(e)})
            col = "challenger_answers" if is_ch else "opponent_answers"
            scol = "challenger_score" if is_ch else "opponent_score"
            c.execute(f"UPDATE challenges SET {col}=?, {scol}=? WHERE id=?",
                      (json.dumps(b["answers"], ensure_ascii=False), score, cid))
            if is_ch:
                c.execute("UPDATE challenges SET status='waiting_opponent' WHERE id=?", (cid,))
                c.commit()
                return self.send_json(200, {"ok": True, "score": score, "status": "waiting_opponent",
                                            "per_round": per_round})
            # lawan selesai -> tentukan pemenang + beri poin
            d = dict(c.execute("SELECT * FROM challenges WHERE id=?", (cid,)).fetchone())
            s_ch, s_op = d["challenger_score"], d["opponent_score"]
            winner = None
            if s_ch > s_op:
                winner = d["challenger_id"]
            elif s_op > s_ch:
                winner = d["opponent_id"]
            c.execute("UPDATE challenges SET status='done' WHERE id=?", (cid,))
            c.execute(
                "INSERT INTO matches (kind, user1_id, user2_id, score1, score2, winner_id, topic, rounds, created_at, detail) "
                "VALUES ('challenge', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (d["challenger_id"], d["opponent_id"], s_ch, s_op, winner, d["topic"],
                 d["n_questions"], utcnow_iso(),
                 json.dumps({"challenge_id": cid}, ensure_ascii=False)))
            for uid, sc in ((d["challenger_id"], s_ch), (d["opponent_id"], s_op)):
                out = "draw" if winner is None else ("win" if winner == uid else "loss")
                award_points(c, uid, sc, out, max_streak if uid == me["id"] else 0)
            if winner:
                c.execute("UPDATE users SET challenges_won = challenges_won + 1 WHERE id=?", (winner,))
            c.commit()
            log("tantangan selesai:", cid, "skor", s_ch, "-", s_op, "pemenang:", winner)
            return self.send_json(200, {"ok": True, "score": score, "status": "done",
                                        "challenger_score": s_ch, "opponent_score": s_op,
                                        "winner_id": winner, "per_round": per_round})
        finally:
            c.close()

    # -- duel online (real-time) ------------------------------------------------
    def api_room_create(self):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        b = self.read_json()
        if b is None:
            return self.send_json(400, {"ok": False, "error": "Data tidak valid (JSON)."})
        topic = clean_str(b.get("topic"), 40) or "Campuran"
        try:
            rounds = int(b.get("rounds", 10))
            time_per = int(b.get("time_per", 20))
            opp_id = int(b["opponent_id"]) if b.get("opponent_id") else None
        except (TypeError, ValueError):
            return self.send_json(400, {"ok": False, "error": "Data ruang tidak valid."})
        if rounds not in (5, 10, 15, 20) or time_per not in (10, 15, 20, 30):
            return self.send_json(400, {"ok": False, "error": "Jumlah ronde/waktu tidak valid."})
        if topic != "Campuran" and topic not in topics_available():
            return self.send_json(400, {"ok": False, "error": "Topik tidak dikenal."})
        c = db()
        try:
            if opp_id:
                if opp_id == me["id"]:
                    return self.send_json(400, {"ok": False, "error": "Tidak bisa mengundang diri sendiri."})
                if not c.execute("SELECT id FROM users WHERE id=?", (opp_id,)).fetchone():
                    return self.send_json(404, {"ok": False, "error": "Lawan tidak ditemukan."})
            for _ in range(20):
                code = "".join(random.choice(CODE_LETTERS) for _ in range(4))
                if not c.execute("SELECT id FROM rooms WHERE code=?", (code,)).fetchone():
                    break
            else:
                return self.send_json(500, {"ok": False, "error": "Gagal membuat kode ruang."})
            qids = sample_question_ids(topic, rounds)
            exp = (datetime.now(timezone.utc) + timedelta(seconds=ROOM_WAIT_TTL)).isoformat(timespec="seconds")
            cur = c.execute(
                "INSERT INTO rooms (code, creator_id, opponent_id, topic, rounds, time_per, question_ids, state, created_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)",
                (code, me["id"], opp_id, topic, rounds, time_per, json.dumps(qids), utcnow_iso(), exp))
            rid = cur.lastrowid
            c.commit()
            row = c.execute("SELECT * FROM rooms WHERE id=?", (rid,)).fetchone()
            room = Room(row)
            with ROOMS_LOCK:
                ROOMS[rid] = room
            log("room dibuat:", rid, "kode", code, "oleh", me["username"])
            return self.send_json(201, {"ok": True, "room": room.snapshot()})
        finally:
            c.close()

    def _room_or_404(self, rid):
        room = get_room(rid)
        if not room:
            c = db()
            try:
                row = c.execute("SELECT * FROM rooms WHERE id=?", (rid,)).fetchone()
            finally:
                c.close()
            if not row:
                return None, self.send_json(404, {"ok": False, "error": "Ruang tidak ditemukan."})
            if row["state"] in ("finished", "cancelled"):
                return None, self.send_json(410, {"ok": False, "error": "Ruang sudah selesai/dibatalkan."})
            room = Room(row)
            with ROOMS_LOCK:
                ROOMS[rid] = room
        return room, None

    def api_room_state(self, path):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        m = re.match(r"^/api/room/(\d+)/state$", path)
        room, err = self._room_or_404(int(m.group(1)))
        if err is not None:
            return err
        if me["id"] not in room.players():
            return self.send_json(403, {"ok": False, "error": "Kamu bukan pemain di ruang ini."})
        return self.send_json(200, {"ok": True, "room": room.snapshot(),
                                    "last_event": room.last_event})

    def api_room_action(self, rid, action):
        me = self.auth_user()
        if not me:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        room, err = self._room_or_404(rid)
        if err is not None:
            return err
        with ROOMS_LOCK:
            if action == "join":
                return self._room_join(room, me)
            if me["id"] not in room.players():
                return self.send_json(403, {"ok": False, "error": "Kamu bukan pemain di ruang ini."})
            return self._room_action_locked(room, me, action)

    def _room_join(self, room, me):
        b = self.read_json() or {}
        if room.state not in ("waiting", "lobby"):
            return self.send_json(400, {"ok": False, "error": "Ruang sudah mulai / selesai."})
        if me["id"] == room.creator_id:
            return self.send_json(200, {"ok": True, "room": room.snapshot()})
        if room.opponent_id and room.opponent_id != me["id"]:
            return self.send_json(403, {"ok": False, "error": "Ruang ini sudah ada lawannya."})
        code = clean_str(b.get("code"), 10)
        if room.opponent_id is None and room.code != code.upper():
            return self.send_json(400, {"ok": False, "error": "Kode ruang salah."})
        room.opponent_id = me["id"]
        room.state = "lobby"
        room.expires_at = time.time() + ROOM_WAIT_TTL
        room.scores = {room.creator_id: 0, me["id"]: 0}
        room.streaks = {room.creator_id: 0, me["id"]: 0}
        c = db()
        try:
            c.execute("UPDATE rooms SET opponent_id=?, state='lobby' WHERE id=?", (me["id"], room.id))
            c.commit()
        finally:
            c.close()
        room.broadcast({"type": "joined", "opponent_id": me["id"], "room": room.snapshot()})
        return self.send_json(200, {"ok": True, "room": room.snapshot()})

    def _room_action_locked(self, room, me, action):
        uid = me["id"]
        if action == "ready":
            if room.state not in ("lobby",):
                return self.send_json(400, {"ok": False, "error": "Ruang belum siap (tunggu lawan gabung)."})
            room.next_votes.add(uid)
            room.broadcast({"type": "ready", "player": uid, "ready": sorted(room.next_votes)})
            if len(room.next_votes) >= 2 and len(room.players()) == 2:
                room.state = "countdown"
                room.countdown_until = time.time() + 3.2
                room.next_votes = set()
                room.scores = {p: 0 for p in room.players()}
                room.streaks = {p: 0 for p in room.players()}
                room.broadcast({"type": "countdown", "seconds": 3})
            return self.send_json(200, {"ok": True, "room": room.snapshot()})
        if action == "buzz":
            if room.state != "round" or room.phase != "rebut":
                return self.send_json(400, {"ok": False, "error": "Bukan fase rebut."})
            if uid in room.locked:
                return self.send_json(400, {"ok": False, "error": "Kamu terkunci di ronde ini."})
            room.phase = "answer"
            room.turn = uid
            room.broadcast({"type": "turn", "player": uid,
                            "deadline": room.round_deadline, "steal": False})
            return self.send_json(200, {"ok": True})
        if action == "answer":
            if room.state != "round" or room.phase not in ("answer", "steal") or room.turn != uid:
                return self.send_json(400, {"ok": False, "error": "Bukan giliranmu."})
            b = self.read_json()
            if b is None or not isinstance(b.get("chosen"), int):
                return self.send_json(400, {"ok": False, "error": "Jawaban tidak valid."})
            qid = room.qids[room.round_idx]
            q = Q_BY_ID[qid]
            ci = correct_index(q)
            chosen = b["chosen"]
            if not (0 <= chosen < len(q["options"])):
                return self.send_json(400, {"ok": False, "error": "Jawaban tidak valid."})
            tleft = max(0, int((room.round_deadline - time.time()) * 1000))
            if chosen == ci:
                pts, st = score_answer(True, tleft, room.time_per, room.streaks.get(uid, 0))
                room.streaks[uid] = st
                room.scores[uid] = room.scores.get(uid, 0) + pts
                room.round_log.append({"round": room.round_idx, "player": uid, "correct": True,
                                       "points": pts, "streak": st})
                note = ("Jawaban benar! +" + str(pts) + " poin.")
                if room.sd:
                    room_finish(room, uid)
                    return self.send_json(200, {"ok": True, "correct": True, "points": pts})
                room_reveal(room, note)
                return self.send_json(200, {"ok": True, "correct": True, "points": pts})
            room.streaks[uid] = 0
            room.locked.add(uid)
            room.round_log.append({"round": room.round_idx, "player": uid, "correct": False,
                                   "points": 0, "streak": 0})
            if room.phase == "answer":
                other = [p for p in room.players() if p != uid]
                if other and other[0] not in room.locked:
                    room.phase = "steal"
                    room.turn = other[0]
                    room.broadcast({"type": "turn", "player": other[0],
                                    "deadline": room.round_deadline, "steal": True})
                    return self.send_json(200, {"ok": True, "correct": False, "steal": True})
            room_reveal(room, "Jawaban salah — tidak ada poin di ronde ini.")
            return self.send_json(200, {"ok": True, "correct": False})
        if action == "next":
            if room.state == "reveal":
                room.next_votes.add(uid)
                if len(room.next_votes) >= 2:
                    room_advance(room)
            return self.send_json(200, {"ok": True})
        if action == "leave":
            if room.state in ("round", "reveal", "countdown"):
                room_cancel(room, "player_left")
            elif room.state in ("waiting", "lobby"):
                if uid == room.creator_id:
                    room_cancel(room, "creator_left")
                else:
                    room.opponent_id = None
                    room.state = "waiting"
                    room.expires_at = time.time() + ROOM_WAIT_TTL
                    room.broadcast({"type": "left", "player": uid})
            return self.send_json(200, {"ok": True})
        return self.send_json(400, {"ok": False, "error": "aksi tidak dikenal"})

    def handle_sse(self, u):
        qs = parse_qs(u.query)
        token = (qs.get("token") or [""])[0]
        m = re.match(r"^/api/room/(\d+)/stream$", u.path)
        room, err = self._room_or_404(int(m.group(1)))
        if err is not None:
            return err
        c = db()
        try:
            row = c.execute(
                "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id "
                "WHERE s.token = ? AND s.expires_at > ?",
                (token, utcnow_iso())).fetchone()
        finally:
            c.close()
        if not row:
            return self.send_json(401, {"ok": False, "error": "Belum login."})
        uid = row["id"]
        if uid not in room.players():
            return self.send_json(403, {"ok": False, "error": "Kamu bukan pemain di ruang ini."})
        import queue as _queue
        q = _queue.Queue()
        with ROOMS_LOCK:
            room.subs.append(q)
            room.disconnected.pop(uid, None)
            snap = room.snapshot()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self._cors_headers()
        self.end_headers()
        try:
            self.wfile.write(("event: state\ndata: " + json.dumps(snap, ensure_ascii=False) + "\n\n").encode("utf-8"))
            self.wfile.flush()
            while True:
                try:
                    ev = q.get(timeout=15)
                    payload = "data: " + json.dumps(ev, ensure_ascii=False) + "\n\n"
                    if ev.get("type"):
                        payload = "event: " + ev["type"] + "\n" + payload
                    self.wfile.write(payload.encode("utf-8"))
                    self.wfile.flush()
                except _queue.Empty:
                    self.wfile.write(b": heartbeat\n\n")
                    self.wfile.flush()
                if room.state in ("finished", "cancelled"):
                    time.sleep(0.5)
                    break
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with ROOMS_LOCK:
                if q in room.subs:
                    room.subs.remove(q)
                if room.state not in ("finished", "cancelled") and uid in room.players():
                    room.disconnected[uid] = time.time()
        return None


def main():
    load_questions()
    init_db()
    threading.Thread(target=room_sweeper, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    log("Duel Python server jalan di 0.0.0.0:%d | db=%s | static=%s" % (PORT, DB_PATH, STATIC_DIR))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
