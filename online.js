/* Duel Python — online.js (registrasi, tantangan async, duel online real-time).
   Lapisan di atas app.js (mode lokal). Tanpa build step.
   Bila API tidak terjangkau -> mode lokal tetap jalan, poin online tidak tersimpan. */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var toast = function (m) { if (window.DUEL && window.DUEL.toast) window.DUEL.toast(m); };
  var showScreen = function (id) {
    if (window.DUEL && window.DUEL.showScreen) window.DUEL.showScreen(id);
    else {
      $$('.screen').forEach(function (s) { s.classList.add('hidden'); });
      var el = $(id); if (el) el.classList.remove('hidden');
      window.scrollTo({ top: 0 });
    }
  };
  var norm = function (s) { return String(s == null ? '' : s).trim().toLowerCase(); };

  /* ---------- API ---------- */
  // Urutan basis API: (1) same-origin dulu — otomatis benar di host/port mana
  // pun server API berjalan; (2) URL kanonik publik; (3) tailnet t310.
  // PATH_PREFIX: bila aplikasi disajikan di bawah subpath (mis. /duel/ lewat
  // reverse proxy nginx), panggilan API same-origin memakai awalan yang sama.
  var PATH_PREFIX = (function () {
    var p = window.location.pathname || '/';
    var dir = p.slice(0, p.lastIndexOf('/'));
    return (dir === '/' ? '' : dir);
  })();
  var API_PUBLIC = 'http://askala44.sman2mojokerto.sch.id:8826';
  var API_BASES = [PATH_PREFIX, API_PUBLIC, 'http://100.104.134.77:8826'];
  var API_BASE = ''; // basis aktif; diisi api() setelah ada basis yang berhasil
  var ONLINE = false, ME = null, TOKEN = null, P2AUTH = null;
  try {
    var _a = JSON.parse(localStorage.getItem('duel-python:auth'));
    if (_a && _a.token) TOKEN = _a.token;
  } catch (e) {}
  var GUEST = false;
  try { GUEST = localStorage.getItem('duel-python:guest') === '1'; } catch (e) {}

  function api(method, path, body, timeoutMs) {
    // Coba basis berurutan; basis aktif yang sudah berhasil didahulukan.
    // Hanya kegagalan jaringan / respons bukan-JSON yang lanjut ke basis
    // berikut — error HTTP asli (validasi, 401, dst.) langsung dilempar.
    var bases = API_BASE
      ? [API_BASE].concat(API_BASES.filter(function (b) { return b !== API_BASE; }))
      : API_BASES.slice();
    var attempt = 0;
    function tryNext() {
      if (attempt >= bases.length) return Promise.reject(new Error('Server tidak terjangkau'));
      var base = bases[attempt++];
      var url = base + path;
      var opts = { method: method, headers: { 'Content-Type': 'application/json' } };
      if (TOKEN) opts.headers['Authorization'] = 'Bearer ' + TOKEN;
      if (body !== undefined && body !== null) opts.body = JSON.stringify(body);
      var ctrl = null, timer = null;
      if (window.AbortController) {
        ctrl = new AbortController();
        opts.signal = ctrl.signal;
        timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 12000);
      }
      return fetch(url, opts).then(function (r) {
        if (timer) clearTimeout(timer);
        return r.json().then(function (j) {
          if (!r.ok) {
            var err = new Error(j.error || ('HTTP ' + r.status));
            err.status = r.status; err.data = j;
            throw err;
          }
          API_BASE = base; // ingat basis yang berhasil (dipakai SSE juga)
          return j;
        }, function () {
          return tryNext(); // respons bukan JSON (mis. halaman 404) -> basis berikut
        });
      }).catch(function (e) {
        if (timer) clearTimeout(timer);
        if (e && e.status) throw e; // error HTTP asli
        return tryNext(); // gagal jaringan / timeout -> basis berikut
      });
    }
    return tryNext();
  }
  function saveAuth() {
    try {
      if (TOKEN) localStorage.setItem('duel-python:auth', JSON.stringify({ token: TOKEN }));
      else localStorage.removeItem('duel-python:auth');
    } catch (e) {}
  }
  function refreshMe() {
    return api('GET', '/api/me').then(function (r) {
      ME = r.user;
      renderAuthBar(); renderPlayerSelectors();
      return ME;
    });
  }

  /* ---------- banner & bar ---------- */
  function renderBanner() {
    var b = $('#onlineBanner');
    if (!b) return;
    if (ONLINE) { b.classList.add('hidden'); return; }
    b.classList.remove('hidden');
    b.innerHTML = 'Mode lokal — pendaftaran, tantangan, duel online, dan poin tersimpan butuh ' +
      'koneksi ke server. Buka versi lengkap: <a href="' + API_PUBLIC + '">' + API_PUBLIC + '</a>';
  }
  function renderAuthBar() {
    var bar = $('#authBar');
    if (!bar) return;
    if (ME) {
      bar.innerHTML = '<span class="chip">👤 ' + esc(ME.name) + ' • <b>' + ME.points + ' poin</b> • #' + ME.rank + '</span> ' +
        '<button class="toolbtn" id="btnKeluar">Keluar</button>';
      var k = $('#btnKeluar');
      if (k) k.addEventListener('click', logout);
    } else if (ONLINE) {
      bar.innerHTML = '<button class="toolbtn" id="btnMasuk">🔑 Masuk / Daftar</button>';
      var m = $('#btnMasuk');
      if (m) m.addEventListener('click', function () { showScreen('#screen-auth'); });
    } else {
      bar.innerHTML = '<span class="chip">Mode lokal</span>';
    }
  }
  function logout() {
    TOKEN = null; ME = null; P2AUTH = null;
    saveAuth();
    try { localStorage.removeItem('duel-python:guest'); } catch (e) {}
    GUEST = false;
    renderAuthBar(); renderPlayerSelectors();
    toast('Kamu sudah keluar.');
    showScreen('#screen-auth');
  }

  /* ---------- layar auth ---------- */
  function bindAuth() {
    var tabL = $('#tabLogin'), tabR = $('#tabRegister');
    if (tabL) tabL.addEventListener('click', function () {
      tabL.classList.add('active'); tabR.classList.remove('active');
      $('#formLogin').classList.remove('hidden'); $('#formRegister').classList.add('hidden');
    });
    if (tabR) tabR.addEventListener('click', function () {
      tabR.classList.add('active'); tabL.classList.remove('active');
      $('#formRegister').classList.remove('hidden'); $('#formLogin').classList.add('hidden');
    });
    var fl = $('#formLogin');
    if (fl) fl.addEventListener('submit', function (e) {
      e.preventDefault();
      var u = $('#loginUser').value.trim(), p = $('#loginPass').value;
      api('POST', '/api/login', { username: u, password: p }).then(function (r) {
        TOKEN = r.token; ME = r.user; saveAuth();
        renderAuthBar(); renderPlayerSelectors();
        toast('Selamat datang, ' + ME.name + '!');
        showScreen('#screen-home');
      }).catch(function (err) { toast(err.message || 'Gagal masuk.'); });
    });
    var fr = $('#formRegister');
    if (fr) fr.addEventListener('submit', function (e) {
      e.preventDefault();
      var p1 = $('#regPass').value, p2 = $('#regPass2').value;
      if (p1 !== p2) { toast('Konfirmasi kata sandi tidak sama.'); return; }
      api('POST', '/api/register', {
        name: $('#regName').value.trim(),
        username: $('#regUser').value.trim(),
        kelas: $('#regKelas').value,
        sekolah: $('#regSekolah').value.trim() || 'SMAN 2 Kota Mojokerto',
        absen: $('#regAbsen').value.trim(),
        password: p1
      }).then(function (r) {
        TOKEN = r.token; ME = r.user; saveAuth();
        renderAuthBar(); renderPlayerSelectors();
        toast('Akun dibuat! Selamat datang, ' + ME.name + '!');
        showScreen('#screen-home');
      }).catch(function (err) { toast(err.message || 'Gagal mendaftar.'); });
    });
    var g = $('#btnGuest');
    if (g) g.addEventListener('click', function () {
      try { localStorage.setItem('duel-python:guest', '1'); } catch (e) {}
      GUEST = true;
      toast('Mode lokal — tanpa akun, poin tidak tersimpan.');
      showScreen('#screen-home');
    });
  }

  /* ---------- integrasi duel lokal ---------- */
  function renderPlayerSelectors() {
    var p1 = $('#p1who');
    if (p1) p1.textContent = ME ? ('Masuk sebagai ' + ME.username + ' (' + ME.name + ') — poin masuk ke akunmu.') : 'Tamu — masuk dulu supaya poin tersimpan.';
    var sel = $('#p2mode');
    if (sel) {
      sel.disabled = !ONLINE;
      if (!ONLINE) sel.value = 'tamu';
    }
    toggleP2Login();
  }
  function toggleP2Login() {
    var box = $('#p2login');
    if (!box) return;
    var sel = $('#p2mode');
    box.classList.toggle('hidden', !sel || sel.value !== 'daftar');
    if (sel && sel.value !== 'daftar') { P2AUTH = null; var st = $('#p2status'); if (st) st.textContent = ''; }
  }
  function bindHomeOnline() {
    var sel = $('#p2mode');
    if (sel) sel.addEventListener('change', toggleP2Login);
    var vb = $('#btnP2Verify');
    if (vb) vb.addEventListener('click', function () {
      var u = $('#p2user').value.trim(), p = $('#p2pass').value;
      if (!u || !p) { toast('Isi username dan kata sandi pemain Oranye.'); return; }
      api('POST', '/api/login', { username: u, password: p }).then(function (r) {
        P2AUTH = { id: r.user.id, token: r.token };
        var st = $('#p2status');
        if (st) st.textContent = '✔ Terverifikasi: ' + r.user.name + ' (' + r.user.username + ')';
        toast('Pemain Oranye terverifikasi.');
      }).catch(function (err) {
        P2AUTH = null;
        var st = $('#p2status');
        if (st) st.textContent = '✖ ' + (err.message || 'Gagal masuk.');
      });
    });
    var go = function (id, fn) {
      var b = $(id);
      if (b) b.addEventListener('click', function () {
        if (!ONLINE) { toast('Fitur ini butuh koneksi server. Buka ' + API_PUBLIC); return; }
        if (!ME) { toast('Masuk dulu supaya poinmu tersimpan.'); showScreen('#screen-auth'); return; }
        fn();
      });
    };
    go('#btnGoChallenges', openChallenges);
    go('#btnGoOnline', openOnline);
    go('#btnGoLeaderboard', openLeaderboard);
    go('#btnGoProfile', openProfile);
  }

  window.DUEL_ONLINE = {
    active: false,
    onQuestionsLoaded: function () {
      var qs = (window.DUEL && window.DUEL.QUESTIONS) || [];
      var topics = [];
      qs.forEach(function (q) { if (topics.indexOf(q.topik) === -1) topics.push(q.topik); });
      var html = '<option value="Campuran">Campuran (semua topik)</option>' +
        topics.map(function (t) { return '<option value="' + esc(t) + '">' + esc((window.DUEL.TOPIC_LABEL || {})[t] || t) + '</option>'; }).join('');
      var a = $('#chTopic'), b = $('#onTopic');
      if (a) a.innerHTML = html;
      if (b) b.innerHTML = html;
    },
    beforeStart: function (g) {
      g.p1 = ME ? { id: ME.id, token: TOKEN } : null;
      g.p2 = P2AUTH;
    },
    onLocalMatchEnd: function (g, rec) {
      if (!ONLINE || !ME) return; // mode lokal: poin tidak dikirim
      var body = {
        player1: { id: ME.id },
        player2: g.p2 || null,
        guest_score2: g.p2 ? undefined : g.scores[1],
        mode: g.mode, topic: g.topic,
        rounds: g.questions.length, time_per: g.timePer,
        qids: g.questions.map(function (q) { return q.id; }),
        events: g.log || []
      };
      api('POST', '/api/match/local', body).then(function (r) {
        toast('Poin tersimpan: +' + r.points_earned[String(ME.id)] + ' poin.');
        refreshMe().catch(function () {});
      }).catch(function (err) {
        toast('Poin gagal tersimpan: ' + (err.message || 'server tidak merespons.'));
      });
    }
  };

  /* ---------- Tantangan Async ---------- */
  var CH_OPP = null, PLAY = null;
  function openChallenges() {
    showScreen('#screen-challenges');
    loadChallenges();
  }
  function loadChallenges() {
    api('GET', '/api/challenges').then(function (r) {
      renderChList($('#chIncoming'), r.incoming, 'in');
      renderChList($('#chOutgoing'), r.outgoing, 'out');
    }).catch(function (err) { toast(err.message || 'Gagal memuat tantangan.'); });
  }
  function chStatus(s) {
    return { waiting_opponent: 'Menunggu lawan main', waiting_challenger: 'Menunggu kamu main',
             done: 'Selesai', declined: 'Ditolak', expired: 'Kedaluwarsa' }[s] || s;
  }
  function renderChList(box, list, kind) {
    if (!box) return;
    if (!list || list.length === 0) {
      box.innerHTML = '<p class="muted">Belum ada tantangan.</p>';
      return;
    }
    box.innerHTML = list.map(function (ch) {
      var other = kind === 'in' ? (ch.challenger_name || 'Pemain') : (ch.opponent_name || 'Pemain');
      var btns = '';
      if (kind === 'in' && ch.status === 'waiting_opponent') {
        btns = '<button class="btn primary" data-play="' + ch.id + '">▶ Mainkan</button> ' +
               '<button class="btn" data-decline="' + ch.id + '">Tolak</button>';
      }
      var result = '';
      if (ch.status === 'done' && ch.score1 != null) {
        result = ' Skor ' + ch.score1 + ' – ' + (ch.score2 == null ? '?' : ch.score2) +
          (ch.winner_id ? (ch.winner_id === ME.id ? ' — kamu menang! 🏆' : ' — lawan menang') : ' — seri');
      }
      return '<div class="card row">' +
        '<div><b>' + esc(other) + '</b> • ' + ch.n_questions + ' soal • ' +
        esc(ch.topic || 'campuran') + '<br><span class="muted">' + chStatus(ch.status) + result + '</span></div>' +
        '<div>' + btns + '</div></div>';
    }).join('');
    box.querySelectorAll('[data-play]').forEach(function (b) {
      b.addEventListener('click', function () { playChallenge(+b.getAttribute('data-play')); });
    });
    box.querySelectorAll('[data-decline]').forEach(function (b) {
      b.addEventListener('click', function () {
        api('POST', '/api/challenge/' + b.getAttribute('data-decline') + '/decline').then(function () {
          toast('Tantangan ditolak.');
          loadChallenges();
        }).catch(function (err) { toast(err.message || 'Gagal menolak.'); });
      });
    });
  }
  function bindChallengeCreate() {
    var inp = $('#chSearch');
    if (inp) inp.addEventListener('input', function () {
      var q = norm(inp.value);
      var box = $('#chResults');
      if (q.length < 2) { box.innerHTML = ''; CH_OPP = null; renderChOpp(); return; }
      api('GET', '/api/players?q=' + encodeURIComponent(q)).then(function (r) {
        box.innerHTML = r.players.map(function (p) {
          return '<button class="btn listrow" data-id="' + p.id + '" data-name="' + esc(p.name) + '">' +
            esc(p.name) + ' <span class="muted">@' + esc(p.username) + ' • ' + esc(p.kelas) + ' • ' + p.points + ' poin</span></button>';
        }).join('') || '<p class="muted">Tidak ditemukan.</p>';
        box.querySelectorAll('[data-id]').forEach(function (b) {
          b.addEventListener('click', function () {
            CH_OPP = { id: +b.getAttribute('data-id'), name: b.getAttribute('data-name') };
            renderChOpp();
            box.innerHTML = '';
          });
        });
      }).catch(function () {});
    });
    var cb = $('#btnChCreate');
    if (cb) cb.addEventListener('click', function () {
      if (!CH_OPP) { toast('Pilih lawan dulu.'); return; }
      api('POST', '/api/challenge', {
        opponent_id: CH_OPP.id,
        n_questions: +$('#chN').value,
        topic: $('#chTopic').value,
        time_per: +$('#chTime').value
      }).then(function (r) {
        toast('Tantangan dikirim ke ' + CH_OPP.name + '. Sekarang giliranmu main!');
        startPlay({ challengeId: r.challenge.id, qids: r.challenge.question_ids, timePer: r.challenge.time_per, role: 'challenger' });
      }).catch(function (err) { toast(err.message || 'Gagal membuat tantangan.'); });
    });
  }
  function renderChOpp() {
    var el = $('#chOppPicked');
    if (el) el.textContent = CH_OPP ? ('Lawan: ' + CH_OPP.name) : 'Belum ada lawan dipilih.';
  }
  function playChallenge(id) {
    api('GET', '/api/challenge/' + id).then(function (r) {
      var ch = r.challenge;
      startPlay({ challengeId: ch.id, qids: ch.question_ids, timePer: ch.time_per, role: 'opponent' });
    }).catch(function (err) { toast(err.message || 'Gagal membuka tantangan.'); });
  }

  /* ---------- Pemutar soal async ---------- */
  function qById(id) {
    var qs = (window.DUEL && window.DUEL.QUESTIONS) || [];
    for (var i = 0; i < qs.length; i++) if (qs[i].id === id) return qs[i];
    return null;
  }
  function startPlay(cfg) {
    var qs = cfg.qids.map(qById).filter(Boolean);
    if (qs.length !== cfg.qids.length) { toast('Soal tidak ditemukan di perangkat ini.'); return; }
    PLAY = { challengeId: cfg.challengeId, questions: qs, timePer: cfg.timePer, idx: 0, answers: [], timerH: null };
    showScreen('#screen-play');
    renderPlayQuestion();
  }
  function clearPlayTimer() { if (PLAY && PLAY.timerH) { clearInterval(PLAY.timerH); PLAY.timerH = null; } }
  function renderPlayQuestion() {
    clearPlayTimer();
    var p = PLAY;
    var q = p.questions[p.idx];
    $('#playProg').textContent = 'Soal ' + (p.idx + 1) + ' / ' + p.questions.length;
    $('#playStem').innerHTML = window.DUEL.renderStem(q.stem);
    $('#playBentuk').textContent = (window.DUEL.BENTUK_LABEL || {})[q.bentuk] || q.bentuk;
    $('#playTopik').textContent = (window.DUEL.TOPIC_LABEL || {})[q.topik] || q.topik;
    var box = $('#playOpts');
    box.innerHTML = '';
    var L = window.DUEL.LETTERS;
    q.options.forEach(function (opt, i) {
      var b = document.createElement('button');
      b.className = 'opt';
      b.innerHTML = '<span class="key">' + L[i] + '</span> <span>' + esc(opt) + '</span>';
      b.addEventListener('click', function () { answerPlay(i, true); });
      box.appendChild(b);
    });
    $('#playReveal').classList.add('hidden');
    var left = p.timePer, total = p.timePer;
    p.timeLeft = p.timePer;
    var bar = $('#playTimerFill'), txt = $('#playTimerText');
    var draw = function () {
      bar.style.width = Math.max(0, left / total * 100) + '%';
      txt.textContent = left + ' detik';
    };
    draw();
    p.timerH = setInterval(function () {
      left -= 1;
      p.timeLeft = Math.max(0, left);
      if (left <= 0) { clearPlayTimer(); answerPlay(null, false); return; }
      draw();
    }, 1000);
  }
  function answerPlay(chosen, manual) {
    var p = PLAY;
    if (!p || $('#playReveal').classList.contains('hidden') === false && manual) return;
    clearPlayTimer();
    var q = p.questions[p.idx];
    var ci = window.DUEL.correctIndex(q);
    var correct = chosen !== null && chosen === ci;
    var timeLeftMs = (p.timeLeft || 0) * 1000;
    p.answers.push({ qid: q.id, chosen: chosen, time_left_ms: timeLeftMs });
    // tandai opsi
    var btns = $$('#playOpts .opt');
    btns.forEach(function (b, i) {
      b.disabled = true;
      if (i === ci) b.classList.add('right');
      else if (i === chosen) b.classList.add('wrong');
    });
    var rev = $('#playReveal');
    $('#playRevJudul').textContent = correct ? '✅ Benar!' : (chosen === null ? '⏱ Waktu habis!' : '❌ Kurang tepat');
    $('#playRevKunci').textContent = 'Kunci: ' + window.DUEL.LETTERS[ci];
    $('#playRevExp').textContent = q.explanation || '';
    rev.classList.remove('hidden');
    $('#btnPlayNext').textContent = p.idx === p.questions.length - 1 ? 'Kirim Jawaban ✓' : 'Soal Berikutnya →';
  }
  function bindPlay() {
    var nx = $('#btnPlayNext');
    if (nx) nx.addEventListener('click', function () {
      if (!PLAY) return;
      if (PLAY.idx < PLAY.questions.length - 1) {
        PLAY.idx += 1;
        renderPlayQuestion();
      } else {
        submitPlay();
      }
    });
    var q = $('#btnPlayQuit');
    if (q) q.addEventListener('click', function () {
      clearPlayTimer(); PLAY = null;
      openChallenges();
    });
  }
  function submitPlay() {
    var p = PLAY;
    var body = { answers: p.answers.map(function (a) { return { qid: a.qid, chosen: a.chosen, time_left_ms: a.time_left_ms }; }) };
    api('POST', '/api/challenge/' + p.challengeId + '/play', body).then(function (r) {
      clearPlayTimer();
      var ch = r.challenge;
      var html = '<h2>' + (r.status === 'done' ? 'Tantangan selesai!' : 'Skor kamu tersimpan') + '</h2>' +
        '<p class="score-big">Skor kamu: <b>' + r.score + '</b></p>';
      if (r.status === 'done') {
        var mine = r.winner_id === ME.id;
        var myScore = ch.challenger_id === ME.id ? ch.score1 : ch.score2;
        var opScore = ch.challenger_id === ME.id ? ch.score2 : ch.score1;
        html += '<p>' + (ch.score1 === ch.score2 ? 'Seri!' : (mine ? '🏆 Kamu menang!' : 'Lawan menang.')) +
          ' (Kamu ' + myScore + ' – Lawan ' + opScore + ')</p>' +
          '<p class="muted">Poin masuk sesuai aturan: menang +100, seri +50, kalah +25, ditambah total skor game.</p>';
      } else {
        html += '<p class="muted">Menunggu lawan memainkan set soal yang sama. Poin masuk setelah lawan selesai.</p>';
      }
      html += '<button class="btn primary big" id="btnPlayDone">Kembali ke Tantangan</button>';
      $('#playResult').innerHTML = html;
      $('#playResult').classList.remove('hidden');
      $('#playGame').classList.add('hidden');
      $('#btnPlayDone').addEventListener('click', function () {
        PLAY = null;
        $('#playResult').classList.add('hidden');
        $('#playGame').classList.remove('hidden');
        openChallenges();
      });
      refreshMe().catch(function () {});
    }).catch(function (err) { toast(err.message || 'Gagal mengirim jawaban.'); });
  }

  /* ---------- Duel Online (real-time) ---------- */
  var OD = null; // {room, es, pollH, timerH, mySide, lastSeq, curQ, deadline}
  function openOnline() {
    showScreen('#screen-online');
    loadInvites();
  }
  function loadInvites() {
    api('GET', '/api/rooms/mine').then(function (r) {
      var box = $('#onInvites');
      var mine = r.rooms.filter(function (rm) { return rm.opponent_id === ME.id && rm.state !== 'finished' && rm.state !== 'cancelled'; });
      if (!mine.length) { box.innerHTML = '<p class="muted">Tidak ada undangan masuk.</p>'; return; }
      box.innerHTML = mine.map(function (rm) {
        return '<div class="card row"><div><b>' + esc(rm.creator_name || 'Pemain') + '</b> mengundangmu duel • ' +
          rm.rounds + ' ronde • ' + esc(rm.topic || 'campuran') + ' • kode <b>' + esc(rm.code) + '</b></div>' +
          '<button class="btn primary" data-join="' + rm.id + '" data-code="' + esc(rm.code) + '">Gabung</button></div>';
      }).join('');
      box.querySelectorAll('[data-join]').forEach(function (b) {
        b.addEventListener('click', function () {
          joinRoom(+b.getAttribute('data-join'), b.getAttribute('data-code') || '');
        });
      });
    }).catch(function () {});
  }
  function bindOnlineCreate() {
    var cb = $('#btnRoomCreate');
    if (cb) cb.addEventListener('click', function () {
      var body = { topic: $('#onTopic').value, rounds: +$('#onRounds').value, time_per: +$('#onTime').value };
      if (OD_INVITE) body.opponent_id = OD_INVITE.id;
      api('POST', '/api/room', body).then(function (r) {
        OD_INVITE = null; renderInvitePicked();
        enterRoom(r.room);
        toast('Ruang dibuat. Kode: ' + r.room.code);
      }).catch(function (err) { toast(err.message || 'Gagal membuat ruang.'); });
    });
    var jb = $('#btnRoomJoin');
    if (jb) jb.addEventListener('click', function () {
      var code = $('#onCode').value.trim().toUpperCase();
      if (code.length !== 4) { toast('Kode ruang 4 huruf.'); return; }
      api('GET', '/api/room/by-code/' + encodeURIComponent(code)).then(function (r) {
        joinRoom(r.room.id, code);
      }).catch(function (err) { toast(err.message || 'Ruang tidak ditemukan / sudah penuh.'); });
    });
    var inp = $('#onInviteSearch');
    if (inp) inp.addEventListener('input', function () {
      var q = norm(inp.value);
      var box = $('#onInviteResults');
      if (q.length < 2) { box.innerHTML = ''; return; }
      api('GET', '/api/players?q=' + encodeURIComponent(q)).then(function (r) {
        box.innerHTML = r.players.map(function (p) {
          return '<button class="btn listrow" data-id="' + p.id + '" data-name="' + esc(p.name) + '">' +
            esc(p.name) + ' <span class="muted">@' + esc(p.username) + ' • ' + esc(p.kelas) + '</span></button>';
        }).join('') || '<p class="muted">Tidak ditemukan.</p>';
        box.querySelectorAll('[data-id]').forEach(function (b) {
          b.addEventListener('click', function () {
            OD_INVITE = { id: +b.getAttribute('data-id'), name: b.getAttribute('data-name') };
            renderInvitePicked();
            box.innerHTML = '';
          });
        });
      }).catch(function () {});
    });
    var rb = $('#btnRoomReady');
    if (rb) rb.addEventListener('click', function () {
      if (!OD) return;
      api('POST', '/api/room/' + OD.room.id + '/ready').catch(function (err) { toast(err.message || 'Gagal siap.'); });
    });
    var lb = $('#btnRoomLeave');
    if (lb) lb.addEventListener('click', function () { leaveRoom(); });
  }
  var OD_INVITE = null;
  function renderInvitePicked() {
    var el = $('#onInvitePicked');
    if (el) el.textContent = OD_INVITE ? ('Diundang: ' + OD_INVITE.name) : 'Tidak ada yang diundang (siapa pun bisa gabung pakai kode).';
  }
  function enterRoom(room) {
    OD = { room: room, es: null, pollH: null, timerH: null, mySide: (ME && room.creator_id === ME.id) ? 0 : 1, lastSeq: 0, curQ: null, deadline: 0 };
    window.DUEL_ONLINE.active = true;
    showScreen('#screen-online-lobby');
    $('#onLobbyCode').textContent = room.code;
    $('#onLobbyTopic').textContent = (window.DUEL.TOPIC_LABEL || {})[room.topic] || room.topic;
    $('#onLobbyRounds').textContent = room.rounds + ' ronde • ' + room.time_per + ' detik/soal';
    renderLobby(room);
    connectSSE();
  }
  function renderLobby(room) {
    var box = $('#onLobbyPlayers');
    if (!box) return;
    var names = [room.creator_name || 'Pemain 1', room.opponent_name || '— menunggu lawan —'];
    var ready = room.ready || {};
    box.innerHTML = names.map(function (n, i) {
      return '<div class="card row"><div><b>' + esc(n) + '</b> ' + (i === 0 ? '(Biru • pembuat)' : '(Oranye)') + '</div>' +
        '<span class="chip">' + (ready[String(room.creator_id)] && i === 0 ? 'Siap ✔' : (ready[String(room.opponent_id)] && i === 1 ? 'Siap ✔' : 'Belum siap')) + '</span></div>';
    }).join('');
  }
  function joinRoom(id, code) {
    api('POST', '/api/room/' + id + '/join', { code: code || '' }).then(function (r) {
      enterRoom(r.room);
    }).catch(function (err) { toast(err.message || 'Gagal gabung ruang.'); });
  }
  function leaveRoom() {
    if (OD) {
      var id = OD.room.id;
      api('POST', '/api/room/' + id + '/leave').catch(function () {});
    }
    stopOnline();
    openOnline();
  }
  function stopOnline() {
    if (OD) {
      if (OD.es) { try { OD.es.close(); } catch (e) {} }
      if (OD.pollH) clearInterval(OD.pollH);
      if (OD.timerH) clearInterval(OD.timerH);
    }
    OD = null;
    window.DUEL_ONLINE.active = false;
  }
  function connectSSE() {
    if (!OD) return;
    var url = API_BASE + '/api/room/' + OD.room.id + '/stream?token=' + encodeURIComponent(TOKEN || '');
    var es = new EventSource(url);
    OD.es = es;
    es.onmessage = function (ev) {
      try { applyRoomEvent(JSON.parse(ev.data)); } catch (e) {}
    };
    es.onerror = function () {
      try { es.close(); } catch (e) {}
      OD.es = null;
      startPolling();
    };
  }
  function startPolling() {
    if (!OD || OD.pollH) return;
    OD.pollH = setInterval(function () {
      if (!OD) return;
      api('GET', '/api/room/' + OD.room.id + '/state').then(function (r) {
        var ev = r.last_event;
        if (ev && ev.seq > OD.lastSeq) applyRoomEvent(ev);
      }).catch(function () {});
    }, 1500);
  }
  function applyRoomEvent(ev) {
    if (!OD || !ev || typeof ev.seq !== 'number') return;
    if (ev.seq <= OD.lastSeq && ev.type !== 'state') return;
    OD.lastSeq = ev.seq;
    var room = ev.room || OD.room;
    if (ev.type === 'state') {
      // snapshot: render ulang sesuai state
      if (room.state === 'round' || room.state === 'reveal') {
        if (room.round && room.round.question) renderOnlineRound(room);
        else if (room.state === 'reveal' && room.round) handleReveal(room.round);
      } else if (room.state === 'finished' && room.result) handleFinished(room.result, room);
      else renderLobby(room);
      return;
    }
    if (ev.type === 'joined' || ev.type === 'ready' || ev.type === 'player_left') {
      renderLobby(room);
      if (ev.type === 'joined') toast((room.opponent_name || 'Lawan') + ' bergabung!');
      return;
    }
    if (ev.type === 'countdown') {
      OD.room = room;
      showCountdown(3);
      return;
    }
    if (ev.type === 'round') {
      OD.room = room;
      renderOnlineRound(room);
      return;
    }
    if (ev.type === 'turn') {
      handleTurn(ev.player, room);
      return;
    }
    if (ev.type === 'reveal') {
      handleReveal(ev.round, room);
      return;
    }
    if (ev.type === 'finished') {
      handleFinished(ev.result, room);
      return;
    }
    if (ev.type === 'cancelled') {
      toast('Duel dibatalkan: ' + (ev.reason || 'lawan keluar.'));
      stopOnline();
      openOnline();
      return;
    }
    if (ev.type === 'sudden_death') {
      toast('Seri! Ronde penentuan (sudden death).');
      return;
    }
  }
  function showCountdown(n) {
    showScreen('#screen-countdown');
    var el = $('#countdownNum');
    var step = function () {
      if (!OD) return;
      if (n <= 0) return;
      el.textContent = n;
      n -= 1;
      setTimeout(step, 700);
    };
    step();
  }
  function setDuelTimer(deadline) {
    if (OD.timerH) clearInterval(OD.timerH);
    OD.deadline = deadline || 0;
    var bar = $('#timerFill'), txt = $('#timerText');
    var draw = function () {
      var left = OD.deadline ? Math.max(0, OD.deadline - Date.now() / 1000) : 0;
      var total = OD.room ? OD.room.time_per : 20;
      bar.style.width = Math.max(0, left / total * 100) + '%';
      txt.textContent = Math.ceil(left) + ' detik';
    };
    draw();
    OD.timerH = setInterval(draw, 200);
  }
  function renderOnlineRound(room) {
    var rd = room.round;
    if (!rd || !rd.question) return;
    OD.room = room;
    OD.curQ = rd.question;
    showScreen('#screen-duel');
    $('#duelRonde').textContent = rd.sudden_death ? 'Ronde Penentuan' : ('Ronde ' + rd.round + ' / ' + room.rounds);
    $('#duelBentuk').textContent = (window.DUEL.BENTUK_LABEL || {})[rd.question.bentuk] || rd.question.bentuk;
    $('#duelTopik').textContent = (window.DUEL.TOPIC_LABEL || {})[rd.question.topik] || rd.question.topik;
    $('#duelStem').innerHTML = window.DUEL.renderStem(rd.question.stem);
    $('#pSkorBiru').textContent = rd.scores ? rd.scores[0] : 0;
    $('#pSkorOranye').textContent = rd.scores ? rd.scores[1] : 0;
    $('#pNamaBiru').textContent = room.creator_name || 'Biru';
    $('#pNamaOranye').textContent = room.opponent_name || 'Oranye';
    $('#revealBox').classList.add('hidden');
    // panel lawan: kosongkan opsi, panel saya: tunggu giliran
    $('#optsBiru').innerHTML = '<p class="muted">—</p>';
    $('#optsOranye').innerHTML = '<p class="muted">—</p>';
    setRebutEnabled(true);
    setDuelTimer(rd.deadline);
  }
  function setRebutEnabled(on) {
    var myBtn = OD.mySide === 0 ? $('#btnRebutBiru') : $('#btnRebutOranye');
    var opBtn = OD.mySide === 0 ? $('#btnRebutOranye') : $('#btnRebutBiru');
    if (myBtn) myBtn.disabled = !on;
    if (opBtn) opBtn.disabled = true;
    if (myBtn) myBtn.classList.toggle('on', !!on);
  }
  function handleTurn(playerId, room) {
    if (!OD) return;
    setRebutEnabled(false);
    if (OD.timerH) { clearInterval(OD.timerH); OD.timerH = null; }
    var mine = playerId === ME.id;
    var box = mine ? (OD.mySide === 0 ? $('#optsBiru') : $('#optsOranye'))
                   : (OD.mySide === 0 ? $('#optsOranye') : $('#optsBiru'));
    if (mine && OD.curQ) {
      var L = window.DUEL.LETTERS;
      box.innerHTML = '';
      OD.curQ.options.forEach(function (opt, i) {
        var b = document.createElement('button');
        b.className = 'opt';
        b.innerHTML = '<span class="key">' + L[i] + '</span> <span>' + esc(opt) + '</span>';
        b.addEventListener('click', function () {
          box.querySelectorAll('.opt').forEach(function (x) { x.disabled = true; });
          api('POST', '/api/room/' + OD.room.id + '/answer', { choice: i }).catch(function (err) { toast(err.message || 'Gagal menjawab.'); });
        });
        box.appendChild(b);
      });
    } else {
      box.innerHTML = '<p class="muted">Lawan sedang menjawab…</p>';
    }
  }
  function handleReveal(rd, room) {
    if (!OD) return;
    if (OD.timerH) { clearInterval(OD.timerH); OD.timerH = null; }
    setRebutEnabled(false);
    if (room) OD.room = room;
    if (rd && rd.scores) {
      $('#pSkorBiru').textContent = rd.scores[0];
      $('#pSkorOranye').textContent = rd.scores[1];
    }
    var q = OD.curQ;
    if (!q) return;
    var ci = window.DUEL.correctIndex(q);
    var myBox = OD.mySide === 0 ? $('#optsBiru') : $('#optsOranye');
    myBox.querySelectorAll('.opt').forEach(function (b, i) {
      b.disabled = true;
      if (i === ci) b.classList.add('right');
      if (rd && rd.answered_by === ME.id && rd.answer === i && i !== ci) b.classList.add('wrong');
    });
    $('#revealJudul').textContent = rd && rd.correct ? '✅ Benar!' : '❌ Salah / waktu habis';
    $('#revealKunci').textContent = 'Kunci: ' + window.DUEL.LETTERS[ci];
    $('#revealPoin').textContent = (rd && rd.correct && rd.answered_by === ME.id) ? ('+' + (rd.points || 0) + ' poin') : '';
    $('#revealExp').textContent = q.explanation || '';
    $('#revealBox').classList.remove('hidden');
    var nb = $('#btnNextRonde');
    if (nb) nb.textContent = 'Lanjut →';
  }
  function handleFinished(result, room) {
    if (OD && OD.timerH) { clearInterval(OD.timerH); OD.timerH = null; }
    var names = [room ? (room.creator_name || 'Biru') : 'Biru', room ? (room.opponent_name || 'Oranye') : 'Oranye'];
    var scores = result.scores || [0, 0];
    $('#fNamaBiru').textContent = names[0];
    $('#fNamaOranye').textContent = names[1];
    $('#fSkorBiru').textContent = scores[0];
    $('#fSkorOranye').textContent = scores[1];
    var win = result.winner_id;
    $('#winnerTitle').textContent = win == null ? '🤝 Seri!' : (win === ME.id ? '🏆 Kamu Menang!' : '🏆 ' + (win === (room && room.creator_id) ? names[0] : names[1]) + ' Menang!');
    $('#winnerDetail').textContent = 'Poin masuk: menang +100, seri +50, kalah +25, ditambah total skor game.';
    var ml = $('#btnMainLagi'), sd = $('#btnSuddenDeath'), gm = $('#btnGantiMode');
    if (ml) ml.classList.add('hidden');
    if (sd) sd.classList.add('hidden');
    if (gm) gm.classList.add('hidden');
    var od = $('#btnOnlineDone');
    if (od) od.classList.remove('hidden');
    showScreen('#screen-winner');
    stopOnline();
    refreshMe().catch(function () {});
  }
  function bindOnlineDuel() {
    var rb = $('#btnRebutBiru'), ro = $('#btnRebutOranye');
    var buzz = function () {
      if (!OD || !window.DUEL_ONLINE.active) return;
      api('POST', '/api/room/' + OD.room.id + '/buzz').catch(function (err) { toast(err.message || 'Kalah cepat!'); });
    };
    if (rb) rb.addEventListener('click', buzz);
    if (ro) ro.addEventListener('click', buzz);
    var nx = $('#btnNextRonde');
    if (nx) nx.addEventListener('click', function () {
      if (!OD || !window.DUEL_ONLINE.active) return;
      api('POST', '/api/room/' + OD.room.id + '/next').catch(function (err) { toast(err.message || 'Gagal lanjut.'); });
    });
    var bd = $('#btnBatalDuel');
    if (bd) bd.addEventListener('click', function () {
      if (!OD || !window.DUEL_ONLINE.active) return;
      leaveRoom();
    });
    var od = $('#btnOnlineDone');
    if (od) od.addEventListener('click', function () {
      var ml = $('#btnMainLagi'), sd = $('#btnSuddenDeath'), gm = $('#btnGantiMode');
      if (ml) ml.classList.remove('hidden');
      if (sd) sd.classList.remove('hidden');
      if (gm) gm.classList.remove('hidden');
      od.classList.add('hidden');
      openOnline();
    });
  }

  /* ---------- Peringkat & profil ---------- */
  function openLeaderboard() {
    showScreen('#screen-leaderboard');
    loadLeaderboard();
  }
  function loadLeaderboard() {
    var kelas = $('#lbKelas') ? $('#lbKelas').value : '';
    api('GET', '/api/leaderboard' + (kelas ? ('?kelas=' + encodeURIComponent(kelas)) : '')).then(function (r) {
      var tb = $('#lbTable');
      if (!tb) return;
      if (!r.leaderboard.length) { tb.innerHTML = '<p class="muted">Belum ada pemain.</p>'; return; }
      tb.innerHTML = '<table class="tbl"><thead><tr><th>#</th><th>Nama</th><th>Kelas</th><th>Poin</th><th>M</th><th>S</th><th>K</th></tr></thead><tbody>' +
        r.leaderboard.map(function (p, i) {
          var me = ME && p.id === ME.id ? ' class="me"' : '';
          return '<tr' + me + '><td>' + (i + 1) + '</td><td><b>' + esc(p.name) + '</b><br><span class="muted">@' + esc(p.username) + '</span></td>' +
            '<td>' + esc(p.kelas) + '</td><td><b>' + p.points + '</b></td>' +
            '<td>' + p.wins + '</td><td>' + p.draws + '</td><td>' + p.losses + '</td></tr>';
        }).join('') + '</tbody></table>';
    }).catch(function (err) { toast(err.message || 'Gagal memuat peringkat.'); });
  }
  function openProfile() {
    showScreen('#screen-profile');
    api('GET', '/api/me').then(function (r) {
      var u = r.user;
      $('#pfStats').innerHTML =
        '<div class="stat"><span class="num">' + u.points + '</span><span class="lbl">Poin</span></div>' +
        '<div class="stat"><span class="num">' + u.wins + ' / ' + u.draws + ' / ' + u.losses + '</span><span class="lbl">Menang / Seri / Kalah</span></div>' +
        '<div class="stat"><span class="num">' + u.matches + '</span><span class="lbl">Pertandingan</span></div>' +
        '<div class="stat"><span class="num">' + u.best_streak + '</span><span class="lbl">Streak Terbaik</span></div>' +
        '<div class="stat"><span class="num">' + u.challenges_won + '</span><span class="lbl">Tantangan Dimenangkan</span></div>' +
        '<p class="muted">Nama: ' + esc(u.name) + ' • @' + esc(u.username) + ' • ' + esc(u.kelas) + ' • ' + esc(u.sekolah) +
        (u.absen ? ' • Absen ' + esc(u.absen) : '') + '</p>' +
        '<p class="muted">Aturan poin: poin = total skor game + bonus hasil (menang +100, seri +50, kalah +25).</p>';
    }).catch(function (err) { toast(err.message || 'Gagal memuat profil.'); });
    api('GET', '/api/history').then(function (r) {
      var box = $('#pfHistory');
      if (!r.history.length) { box.innerHTML = '<p class="muted">Belum ada riwayat pertandingan.</p>'; return; }
      box.innerHTML = r.history.map(function (m) {
        var d = new Date(m.created_at + 'Z');
        var vs = m.opponent_name ? (' vs ' + esc(m.opponent_name)) : '';
        var hasil = m.winner_id == null ? 'Seri' : (m.winner_id === ME.id ? 'Menang' : 'Kalah');
        return '<div class="card row"><div><b>' + esc(m.kind) + '</b>' + vs + ' • ' + m.score1 + ' – ' + m.score2 + ' • ' + hasil +
          '</div><span class="muted">' + d.toLocaleString('id-ID') + '</span></div>';
      }).join('');
    }).catch(function () {});
  }
  function bindMisc() {
    var lb = $('#lbKelas');
    if (lb) lb.addEventListener('change', loadLeaderboard);
    var back = function (id, target) {
      var b = $(id);
      if (b) b.addEventListener('click', function () { showScreen(target); });
    };
    back('#btnChBack', '#screen-home');
    back('#btnPlayBack', '#screen-challenges');
    back('#btnOnBack', '#screen-home');
    back('#btnLobbyBack', '#screen-home');
    back('#btnLbBack', '#screen-home');
    back('#btnPfBack', '#screen-home');
    back('#btnAuthBack', '#screen-home');
    var lo = $('#btnLogout2');
    if (lo) lo.addEventListener('click', logout);
  }

  /* ---------- init ---------- */
  function init() {
    renderBanner();
    bindAuth(); bindHomeOnline(); bindChallengeCreate(); bindPlay();
    bindOnlineCreate(); bindOnlineDuel(); bindMisc();
    renderAuthBar(); renderPlayerSelectors(); renderChOpp(); renderInvitePicked();
    api('GET', '/api/health', null, 3500).then(function () {
      ONLINE = true;
      renderBanner();
      if (TOKEN) {
        return refreshMe().catch(function () {
          TOKEN = null; saveAuth(); renderAuthBar();
        });
      }
    }).catch(function () {
      ONLINE = false;
      renderBanner();
    }).then(function () {
      if (ONLINE && !ME && !GUEST) showScreen('#screen-auth');
      else showScreen('#screen-home');
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
