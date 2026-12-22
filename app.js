/* Duel Python — app.js (mekanik REBUT, tanpa build step) */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var shuffle = function (a) {
    var x = a.slice();
    for (var i = x.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = x[i]; x[i] = x[j]; x[j] = t;
    }
    return x;
  };
  var norm = function (s) { return String(s == null ? '' : s).trim().toLowerCase(); };
  var LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  var BENTUK_LABEL = { PG: 'Pilihan Ganda', TEBAK_OUTPUT: 'Tebak Output', BS: 'Benar-Salah Kilat' };
  var TOPIC_LABEL = { 'Python Dasar': 'Python Dasar', 'Selection (Percabangan)': 'Percabangan', 'Looping (Perulangan)': 'Perulangan', 'Array (List)': 'List', 'Fungsi': 'Fungsi', 'PID Merah Putih': 'PID Merah Putih' };

  /* ---------- penyimpanan ---------- */
  function loadJSON(key, fb) { try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? fb : v; } catch (e) { return fb; } }
  function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} }
  var settings = loadJSON('duel-python-kka-x:settings', { sound: true, team1: 'Tim Biru', team2: 'Tim Oranye' });
  var history = loadJSON('duel-python-kka-x:history', []);
  function toast(msg) {
    var t = $('#toast'); t.textContent = msg; t.style.display = 'block';
    clearTimeout(t._h); t._h = setTimeout(function () { t.style.display = 'none'; }, 2600);
  }

  /* ---------- suara (WebAudio) ---------- */
  var AC = null;
  function beep(freq, dur, type, delay) {
    if (!settings.sound) return;
    try {
      if (!AC) AC = new (window.AudioContext || window.webkitAudioContext)();
      if (AC.state === 'suspended') AC.resume();
      var t0 = AC.currentTime + (delay || 0);
      var o = AC.createOscillator(), g = AC.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(AC.destination);
      o.start(t0); o.stop(t0 + dur + 0.05);
    } catch (e) {}
  }
  function snd(name) {
    if (name === 'benar') { beep(660, 0.12); beep(880, 0.18, 'sine', 0.12); }
    else if (name === 'salah') { beep(220, 0.15, 'sawtooth'); beep(160, 0.22, 'sawtooth', 0.13); }
    else if (name === 'rebut') { beep(520, 0.07, 'square'); }
    else if (name === 'count') { beep(440, 0.09); }
    else if (name === 'go') { beep(880, 0.2); }
    else if (name === 'menang') { [523, 659, 784, 1046].forEach(function (f, i) { beep(f, 0.18, 'sine', i * 0.15); }); }
  }
  function applySoundBtn() {
    var b = $('#btnSuara');
    b.setAttribute('aria-pressed', settings.sound ? 'true' : 'false');
    b.textContent = settings.sound ? '🔊 Suara' : '🔇 Suara';
  }
  $('#btnSuara').addEventListener('click', function () {
    settings.sound = !settings.sound; saveJSON('duel-python-kka-x:settings', settings);
    applySoundBtn();
    if (settings.sound) snd('benar');
  });
  $('#btnFullscreen').addEventListener('click', function () {
    if (document.fullscreenElement) { document.exitFullscreen().catch(function () {}); }
    else { document.documentElement.requestFullscreen().catch(function () { toast('Fullscreen tidak didukung browser ini.'); }); }
  });

  /* ---------- modal ---------- */
  function openModal(id) { $(id).classList.remove('hidden'); }
  function closeModals() { $$('.modal').forEach(function (m) { m.classList.add('hidden'); }); }
  $$('[data-close]').forEach(function (b) { b.addEventListener('click', closeModals); });
  $$('.modal').forEach(function (m) { m.addEventListener('click', function (e) { if (e.target === m) closeModals(); }); });
  $('#btnPanduan').addEventListener('click', function () { openModal('#modalPanduan'); });
  $('#btnRiwayat').addEventListener('click', function () { renderHistory(); openModal('#modalRiwayat'); });
  $('#btnHapusRiwayat').addEventListener('click', function () {
    if (!confirm('Hapus semua riwayat pertandingan?')) return;
    history = []; saveJSON('duel-python-kka-x:history', history); renderHistory();
  });
  function renderHistory() {
    var el = $('#riwayatList');
    if (!history.length) { el.innerHTML = '<p class="muted">Belum ada pertandingan.</p>'; return; }
    el.innerHTML = history.map(function (h) {
      var d = new Date(h.date);
      return '<div class="rev"><b>' + esc(h.winner) + ' menang</b> — ' + esc(h.team1) + ' ' + h.score1 + ' : ' + h.score2 + ' ' + esc(h.team2) +
        '<br><span class="muted small">' + esc(h.modeLabel) + ' • ' + esc(h.topik) + ' • ' + h.ronde + ' ronde • ' +
        d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' +
        d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + '</span></div>';
    }).join('');
  }

  /* ---------- data soal ---------- */
  var QUESTIONS = [];
  function correctIndex(q) {
    var m = /^[A-E]$/.exec(String(q.answer).trim());
    if (m) { var i = m[0].charCodeAt(0) - 65; if (i < q.options.length) return i; }
    var idx = q.options.findIndex(function (o) { return norm(o) === norm(q.answer); });
    return idx === -1 ? 0 : idx;
  }
  function isCodeLine(l) {
    return /^\s*(print\s*\(|def\s|if\s|elif\s|else\s*:|else\b|for\s|while\s|return\s|break\b|continue\b|#|[A-Za-z_][\w]*(\.[A-Za-z_]\w*)?\s*\(|[A-Za-z_][\w]*(\[[^\]]*\])?\s*(\+|-|\*|%|\/)?=)/.test(l) && l.trim() !== '';
  }
  function renderStem(stem) {
    var lines = String(stem).split('\n');
    var html = '', buf = [];
    var flush = function () {
      if (buf.length) { html += '<pre><code>' + esc(buf.join('\n')) + '</code></pre>'; buf = []; }
    };
    lines.forEach(function (l) {
      if (l.trim() === '') { flush(); return; }
      if (isCodeLine(l)) buf.push(l);
      else { flush(); html += '<div class="stem-text">' + esc(l) + '</div>'; }
    });
    flush();
    return html;
  }

  /* ---------- state permainan ---------- */
  var G = null;
  function newGame() {
    return {
      mode: 'duel2', modeLabel: 'Duel 2 Orang', topic: 'Campuran',
      rounds: 10, timePer: 20, team1: 'Tim Biru', team2: 'Tim Oranye',
      questions: [], round: 0, scores: [0, 0], streaks: [0, 0],
      phase: 'idle', turn: null, locked: [false, false],
      roundEndsAt: 0, timerH: null, botRebutH: null, botAnswerH: null,
      mainLeftMs: 0, answerMs: 0, answerEndsAt: 0, answerTimerH: null,
      suddenDeath: false, sdWinner: null, usedIds: {}, roundPoints: [0, 0], roundNote: '',
      log: [] // jejak jawaban per ronde (untuk verifikasi server mode online)
    };
  }
  function showScreen(id) {
    $$('.screen').forEach(function (s) { s.classList.add('hidden'); });
    $(id).classList.remove('hidden');
    window.scrollTo({ top: 0 });
  }

  /* ---------- beranda ---------- */
  var mode = 'duel2';
  $$('#screen-home .modebtn').forEach(function (b) {
    b.addEventListener('click', function () {
      $$('.modebtn').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      mode = b.getAttribute('data-mode');
      var solo = mode === 'solo';
      $('#namaOranye').disabled = solo;
      if (solo) $('#namaOranye').value = 'Bot';
      else if ($('#namaOranye').value === 'Bot') $('#namaOranye').value = settings.team2 || 'Tim Oranye';
    });
  });
  function populateTopics() {
    var topics = [];
    QUESTIONS.forEach(function (q) { if (topics.indexOf(q.topik) === -1) topics.push(q.topik); });
    $('#pilihTopik').innerHTML = '<option value="Campuran">Campuran (semua topik)</option>' +
      topics.map(function (t) { return '<option value="' + esc(t) + '">' + esc(TOPIC_LABEL[t] || t) + '</option>'; }).join('');
  }
  $('#namaBiru').value = settings.team1;
  $('#namaOranye').value = settings.team2;
  $('#namaBiru').addEventListener('change', function () { settings.team1 = this.value || 'Tim Biru'; saveJSON('duel-python-kka-x:settings', settings); });
  $('#namaOranye').addEventListener('change', function () { settings.team2 = this.value || 'Tim Oranye'; saveJSON('duel-python-kka-x:settings', settings); });

  $('#btnMulai').addEventListener('click', function () {
    var g = newGame();
    g.mode = mode;
    g.modeLabel = mode === 'duel2' ? 'Duel 2 Orang' : mode === 'kelompok' ? 'Duel 2 Kelompok' : 'Solo vs Bot';
    g.team1 = ($('#namaBiru').value || 'Tim Biru').trim();
    g.team2 = mode === 'solo' ? 'Bot' : (($('#namaOranye').value || 'Tim Oranye').trim());
    g.topic = $('#pilihTopik').value;
    g.rounds = +$('#pilihRonde').value;
    g.timePer = +$('#pilihWaktu').value;
    g.questions = sampleQuestions(g.topic, g.rounds);
    g.questions.forEach(function (q) { g.usedIds[q.id] = true; });
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.beforeStart) window.DUEL_ONLINE.beforeStart(g);
    G = g;
    startCountdown();
  });
  function sampleQuestions(topic, n) {
    var pool = shuffle(QUESTIONS.filter(function (q) { return topic === 'Campuran' || q.topik === topic; }));
    var picked = pool.slice(0, n);
    if (picked.length < n) {
      var rest = shuffle(QUESTIONS.filter(function (q) { return picked.indexOf(q) === -1; }));
      picked = picked.concat(rest.slice(0, n - picked.length));
    }
    return picked;
  }

  /* ---------- hitung mundur ---------- */
  function startCountdown() {
    showScreen('#screen-countdown');
    var n = 3;
    var el = $('#countdownNum');
    el.textContent = n; snd('count');
    var h = setInterval(function () {
      n--;
      if (n <= 0) {
        clearInterval(h);
        el.textContent = 'MULAI!'; snd('go');
        setTimeout(function () { startRound(0); }, 500);
      } else { el.textContent = n; snd('count'); }
    }, 800);
  }

  /* ---------- ronde ---------- */
  function curQ() { return G.questions[G.round]; }
  function teamName(i) { return i === 0 ? G.team1 : G.team2; }
  function startRound(i) {
    G.round = i;
    G.phase = 'rebut';
    G.turn = null;
    G.locked = [false, false];
    G.roundPoints = [0, 0];
    G.roundNote = '';
    G.sdWinner = null;
    G.mainLeftMs = G.timePer * 1000;
    G.answerEndsAt = 0;
    hideAnswerCountdown();
    G.picked0 = undefined;
    G.picked1 = undefined;
    var q = curQ();
    $('#duelRonde').textContent = (G.suddenDeath ? '⚡ Ronde Penentuan' : 'Ronde ' + (i + 1) + '/' + G.questions.length);
    $('#duelBentuk').textContent = BENTUK_LABEL[q.bentuk] || q.bentuk;
    $('#duelTopik').textContent = TOPIC_LABEL[q.topik] || q.topik;
    $('#duelStem').innerHTML = renderStem(q.stem);
    $('#revealBox').classList.add('hidden');
    $('#pNamaBiru').textContent = G.team1;
    $('#pNamaOranye').textContent = G.team2;
    renderPanels();
    showScreen('#screen-duel');
    G.roundEndsAt = Date.now() + G.timePer * 1000;
    startTimer();
    if (G.mode === 'solo') scheduleBotRebut();
  }
  function renderPanels() {
    var q = curQ();
    var ci = correctIndex(q);
    [0, 1].forEach(function (side) {
      var skorEl = side === 0 ? '#pSkorBiru' : '#pSkorOranye';
      var panel = side === 0 ? '#panelBiru' : '#panelOranye';
      $(skorEl).textContent = G.scores[side];
      var stEl = side === 0 ? '#pStreakBiru' : '#pStreakOranye';
      $(stEl).textContent = G.streaks[side] >= 2 ? '🔥 Streak ' + G.streaks[side] + 'x' : '';
      var statusEl = side === 0 ? '#pStatusBiru' : '#pStatusOranye';
      var rebutBtn = side === 0 ? '#btnRebutBiru' : '#btnRebutOranye';
      var optsEl = side === 0 ? '#optsBiru' : '#optsOranye';
      var status = '';
      var rebutDisabled = true, optsDisabled = true;
      if (G.phase === 'rebut') {
        status = G.locked[side] ? '🔒 Terkunci — tidak boleh REBUT soal ini' : 'Siap merebut… (jawab maks 5 detik!)';
        rebutDisabled = G.locked[side] || (G.mode === 'solo' && side === 1);
      } else if (G.phase === 'answer' || G.phase === 'steal') {
        if (G.turn === side) { status = '✏️ Giliran menjawab!'; optsDisabled = false; }
        else if (G.locked[side]) { status = '🔒 Terkunci (jawaban salah)'; }
        else { status = 'Menunggu lawan menjawab (maks 5 detik)…'; }
      } else if (G.phase === 'reveal') {
        status = G.locked[side] ? '🔒 Terkunci' : '';
      }
      $(statusEl).textContent = status;
      $(rebutBtn).disabled = rebutDisabled;
      $(rebutBtn).classList.toggle('armed', G.phase === 'rebut' && !rebutDisabled);
      $(panel).classList.toggle('locked', G.locked[side]);
      var isBS = q.bentuk === 'BS';
      $(optsEl).innerHTML = q.options.map(function (o, idx) {
        var cls = 'opt' + (isBS ? ' bs' : '');
        if (G.phase === 'reveal') {
          if (idx === ci) cls += ' right';
          else if (G['picked' + side] === idx) cls += ' wrong';
        }
        return '<button class="' + cls + '" data-side="' + side + '" data-i="' + idx + '" ' + (optsDisabled ? 'disabled' : '') + '>' +
          (isBS ? '<span>' + esc(o) + '</span>' : '<span class="key">' + LETTERS[idx] + '</span><span>' + esc(o) + '</span>') + '</button>';
      }).join('');
    });
    $$('#screen-duel .opt').forEach(function (b) {
      b.addEventListener('click', function () {
        onAnswer(+b.getAttribute('data-side'), +b.getAttribute('data-i'));
      });
    });
  }
  function startTimer() {
    clearInterval(G.timerH);
    var tick = function () {
      var left = G.roundEndsAt - Date.now();
      var total = G.timePer * 1000;
      var pct = Math.max(0, left / total * 100);
      $('#timerFill').style.width = pct + '%';
      $('#timerFill').parentElement.classList.toggle('low', left < 5000);
      $('#timerText').textContent = Math.max(0, Math.ceil(left / 1000)) + ' dtk';
      if (left <= 0) {
        clearInterval(G.timerH);
        onTimeout();
      }
    };
    tick();
    G.timerH = setInterval(tick, 100);
  }
  var ANSWER_MS = 5000;
  /* Tampilkan sisa tanpa pembulatan naik: di bawah 1 detik tampil 0,9 dst. */
  function fmtDetik(ms) {
    if (ms >= 1000) return String(Math.ceil(ms / 1000));
    return (Math.max(0, ms) / 1000).toFixed(1).replace('.', ',');
  }
  function hideAnswerCountdown() {
    var el = $('#answerCountdown');
    if (el) el.classList.add('hidden');
  }
  function startAnswerTimer() {
    clearInterval(G.answerTimerH);
    var el = $('#answerCountdown');
    var tick = function () {
      var left = G.answerEndsAt - Date.now();
      var sec = fmtDetik(left);
      if (el) {
        el.classList.remove('hidden');
        el.textContent = '⏱ JAWAB! ' + sec;
        el.classList.toggle('low', left < 2000);
      }
      $('#timerFill').style.width = Math.max(0, left / (G.answerMs || ANSWER_MS) * 100) + '%';
      $('#timerFill').parentElement.classList.toggle('low', left < 2000);
      $('#timerText').textContent = 'Waktu menjawab: ' + sec + ' dtk (timer utama berhenti di ' +
        fmtDetik(G.mainLeftMs) + ' dtk)';
      if (left <= 0) {
        clearInterval(G.answerTimerH);
        onAnswerTimeout();
      }
    };
    tick();
    G.answerTimerH = setInterval(tick, 100);
  }
  function resumeMainTimer() {
    hideAnswerCountdown();
    G.roundEndsAt = Date.now() + G.mainLeftMs;
    startTimer();
  }
  function stopTimers() {
    clearInterval(G.timerH);
    clearInterval(G.answerTimerH);
    clearTimeout(G.botRebutH);
    clearTimeout(G.botAnswerH);
  }
  function clearBotTimers() { clearTimeout(G.botRebutH); clearTimeout(G.botAnswerH); }

  /* ---------- rebut & jawab ---------- */
  $('#btnRebutBiru').addEventListener('click', function () { onRebut(0); });
  $('#btnRebutOranye').addEventListener('click', function () { onRebut(1); });
  function onRebut(side) {
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.active) return; // duel online dikendalikan online.js
    if (!G || G.phase !== 'rebut') return;
    if (G.locked[side]) return;
    if (G.mode === 'solo' && side === 1 && G.locked[1]) return;
    clearBotTimers();
    G.mainLeftMs = Math.max(0, G.roundEndsAt - Date.now());
    if (G.mainLeftMs <= 0) { onTimeout(); return; }
    clearInterval(G.timerH);
    G.phase = 'answer';
    G.turn = side;
    /* Waktu menjawab = yang lebih kecil: maks 5 detik, atau sisa timer
       utama bila sisa itu kurang dari 5 detik (tanpa pembulatan naik). */
    G.answerMs = Math.min(ANSWER_MS, G.mainLeftMs);
    G.answerEndsAt = Date.now() + G.answerMs;
    snd('rebut');
    renderPanels();
    startAnswerTimer();
    if (G.mode === 'solo' && side === 1) scheduleBotAnswer(Math.min(900 + Math.random() * 800, Math.max(150, G.answerMs * 0.7)));
  }
  function onAnswer(side, idx) {
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.active) return; // duel online dikendalikan online.js
    if (!G) return;
    if (G.phase !== 'answer' && G.phase !== 'steal') return;
    if (G.turn !== side) return;
    var q = curQ();
    var ci = correctIndex(q);
    G['picked' + side] = idx;
    if (!G.log) G.log = [];
    G.log.push({ round: G.round, qid: q.id, actor: side, chosen: idx, time_left_ms: G.mainLeftMs });
    if (idx === ci) {
      var speed = Math.round(50 * G.mainLeftMs / (G.timePer * 1000));
      G.streaks[side]++;
      var streakBonus = G.streaks[side] >= 3 ? 25 : 0;
      var pts = 100 + speed + streakBonus;
      G.scores[side] += pts;
      G.roundPoints[side] = pts;
      G.roundNote = teamName(side) + ': Benar +100, bonus cepat +' + speed + (streakBonus ? ', bonus streak +25' : '') + ' → ' + pts + ' poin.';
      if (G.suddenDeath) G.sdWinner = side;
      snd('benar');
      showReveal();
    } else {
      G.streaks[side] = 0;
      G.locked[side] = true;
      G.roundPoints[side] = 0;
      snd('salah');
      failTurn(side, 'salah');
    }
  }
  function failTurn(side, sebab) {
    clearInterval(G.answerTimerH);
    var other = 1 - side;
    if (!G.locked[other]) {
      G.phase = 'rebut';
      G.turn = null;
      G.roundNote = teamName(side) + ' ' + sebab + ' dan terkunci untuk soal ini. ' +
        teamName(other) + ' boleh REBUT — timer utama lanjut dari ' +
        fmtDetik(G.mainLeftMs) + ' detik.';
      toast(G.roundNote);
      renderPanels();
      resumeMainTimer();
      if (G.mode === 'solo' && other === 1) scheduleBotRebut();
    } else {
      G.roundNote = 'Keduanya gagal — tidak ada poin di ronde ini.';
      showReveal();
    }
  }
  function onAnswerTimeout() {
    if (!G || G.phase !== 'answer') return;
    var side = G.turn;
    if (!G.log) G.log = [];
    G.log.push({ round: G.round, qid: curQ().id, actor: side, chosen: null, time_left_ms: G.mainLeftMs });
    G.streaks[side] = 0;
    G.locked[side] = true;
    snd('salah');
    failTurn(side, 'kehabisan waktu menjawab');
  }
  function onTimeout() {
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.active) return;
    if (!G || G.phase === 'reveal') return;
    stopTimers();
    if (G.phase !== 'rebut') return;
    G.roundNote = 'Waktu habis — tidak ada jawaban benar. Tidak ada poin.';
    showReveal();
  }
  function showReveal() {
    stopTimers();
    hideAnswerCountdown();
    G.phase = 'reveal';
    var q = curQ();
    var ci = correctIndex(q);
    renderPanels();
    $('#revealJudul').textContent = G.suddenDeath ? '⚡ Ronde Penentuan — Pembahasan' : 'Pembahasan Ronde ' + (G.round + 1);
    $('#revealKunci').innerHTML = 'Kunci: <b>' + (q.bentuk === 'BS' ? esc(q.options[ci]) : esc(LETTERS[ci] + '. ' + q.options[ci])) + '</b>';
    $('#revealPoin').textContent = G.roundNote + '  Skor: ' + G.team1 + ' ' + G.scores[0] + ' — ' + G.scores[1] + ' ' + G.team2 + '.';
    $('#revealExp').textContent = q.explanation || '';
    $('#btnNextRonde').textContent = (G.round + 1 >= G.questions.length && !G.suddenDeath) ? 'Lihat Pemenang →' : 'Ronde Berikutnya →';
    $('#revealBox').classList.remove('hidden');
    $('#revealBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  $('#btnNextRonde').addEventListener('click', function () {
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.active) return; // online.js menangani lanjut
    if (!G) return;
    if (G.suddenDeath) {
      if (G.sdWinner !== null && G.sdWinner !== undefined) { finishMatch(G.sdWinner); return; }
      startSuddenDeathRound();
      return;
    }
    if (G.round + 1 >= G.questions.length) { endMatch(); return; }
    startRound(G.round + 1);
  });
  $('#btnBatalDuel').addEventListener('click', function () {
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.active) return; // online.js menangani batal
    if (!G) return;
    if (!confirm('Batalkan duel ini? Skor tidak disimpan.')) return;
    stopTimers();
    G = null;
    showScreen('#screen-home');
  });

  /* ---------- bot ---------- */
  function botPick(q) {
    var ci = correctIndex(q);
    if (Math.random() < 0.65) return ci;
    var wrong = q.options.map(function (_, i) { return i; }).filter(function (i) { return i !== ci; });
    return wrong[Math.floor(Math.random() * wrong.length)];
  }
  function scheduleBotRebut() {
    clearBotTimers();
    G.botRebutH = setTimeout(function () {
      if (G && G.phase === 'rebut' && !G.locked[1]) onRebut(1);
    }, 2000 + Math.random() * 4000);
  }
  function scheduleBotAnswer(delay) {
    clearTimeout(G.botAnswerH);
    G.botAnswerH = setTimeout(function () {
      if (G && (G.phase === 'answer' || G.phase === 'steal') && G.turn === 1) {
        onAnswer(1, botPick(curQ()));
      }
    }, delay);
  }

  /* ---------- akhir pertandingan ---------- */
  function endMatch() {
    stopTimers();
    if (G.scores[0] === G.scores[1]) {
      showWinner(null);
      $('#btnSuddenDeath').classList.remove('hidden');
      return;
    }
    finishMatch(G.scores[0] > G.scores[1] ? 0 : 1);
  }
  function startSuddenDeathRound() {
    var rest = shuffle(QUESTIONS.filter(function (q) { return !G.usedIds[q.id]; }));
    var q = rest[0] || shuffle(QUESTIONS)[0];
    G.usedIds[q.id] = true;
    G.suddenDeath = true;
    G.questions = [q];
    startRound(0);
  }
  $('#btnSuddenDeath').addEventListener('click', function () {
    startSuddenDeathRound();
  });
  function finishMatch(winner) {
    stopTimers();
    var rec = {
      date: new Date().toISOString(), mode: G.mode, modeLabel: G.modeLabel,
      team1: G.team1, team2: G.team2, score1: G.scores[0], score2: G.scores[1],
      winner: winner === null ? 'Seri' : teamName(winner), topik: G.topic, ronde: G.rounds
    };
    history.unshift(rec);
    history = history.slice(0, 30);
    saveJSON('duel-python-kka-x:history', history);
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.onLocalMatchEnd) {
      try { window.DUEL_ONLINE.onLocalMatchEnd(G, rec); } catch (e) { console.warn(e); }
    }
    showWinner(winner);
  }
  function showWinner(winner) {
    $('#fNamaBiru').textContent = G.team1;
    $('#fNamaOranye').textContent = G.team2;
    $('#fSkorBiru').textContent = G.scores[0];
    $('#fSkorOranye').textContent = G.scores[1];
    var title = $('#winnerTitle');
    if (winner === null) {
      title.textContent = '🤝 SERI! ' + G.scores[0] + ' – ' + G.scores[1];
      $('#winnerDetail').textContent = 'Skor sama! Tekan "Ronde Penentuan" untuk 1 soal tambahan — siapa benar (lebih dulu merebut) menang.';
      $('#btnSuddenDeath').classList.remove('hidden');
    } else {
      title.textContent = '🏆 ' + teamName(winner).toUpperCase() + ' MENANG!';
      $('#winnerDetail').textContent = G.modeLabel + ' • ' + (TOPIC_LABEL[G.topic] || G.topic) + ' • ' + G.questions.length + ' ronde • Skor akhir ' + G.scores[0] + ' – ' + G.scores[1];
      $('#btnSuddenDeath').classList.add('hidden');
      confetti();
      snd('menang');
    }
    showScreen('#screen-winner');
  }
  function confetti() {
    var box = $('#confetti');
    box.innerHTML = '';
    var colors = ['#2563eb', '#ea580c', '#16a34a', '#eab308', '#db2777', '#7c3aed'];
    for (var i = 0; i < 28; i++) {
      var s = document.createElement('i');
      s.style.left = Math.floor(Math.random() * 100) + '%';
      s.style.background = colors[i % colors.length];
      s.style.animationDelay = (Math.random() * 0.7) + 's';
      box.appendChild(s);
    }
  }
  $('#btnMainLagi').addEventListener('click', function () {
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.active) return; // duel online: tombol disembunyikan
    if (!G) return;
    var g = newGame();
    g.mode = G.mode; g.modeLabel = G.modeLabel; g.team1 = G.team1; g.team2 = G.team2;
    g.topic = G.topic; g.rounds = G.rounds; g.timePer = G.timePer;
    g.questions = sampleQuestions(g.topic, g.rounds);
    g.questions.forEach(function (q) { g.usedIds[q.id] = true; });
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.beforeStart) window.DUEL_ONLINE.beforeStart(g);
    G = g;
    startCountdown();
  });
  $('#btnGantiMode').addEventListener('click', function () {
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.active) return;
    stopTimers();
    G = null;
    showScreen('#screen-home');
  });

  /* ---------- PWA ---------- */
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('./sw.js').catch(function (e) {
        console.warn('Service worker tidak terdaftar (perlu HTTPS):', e);
      });
    });
  }

  /* ---------- API publik untuk online.js ---------- */
  window.DUEL = {
    get QUESTIONS() { return QUESTIONS; },
    correctIndex: correctIndex, renderStem: renderStem,
    sampleQuestions: sampleQuestions, showScreen: showScreen, toast: toast,
    TOPIC_LABEL: TOPIC_LABEL, BENTUK_LABEL: BENTUK_LABEL, LETTERS: LETTERS
  };

  /* ---------- init ---------- */
  applySoundBtn();
  fetch('./questions.json').then(function (r) {
    if (!r.ok) throw new Error('questions.json HTTP ' + r.status);
    return r.json();
  }).then(function (data) {
    QUESTIONS = data;
    populateTopics();
    if (window.DUEL_ONLINE && window.DUEL_ONLINE.onQuestionsLoaded) window.DUEL_ONLINE.onQuestionsLoaded();
  }).catch(function (e) {
    console.error(e);
    document.body.innerHTML = '<div class="wrap"><div class="card"><h2>Gagal memuat soal duel</h2><p>Periksa koneksi, lalu muat ulang halaman. (' + esc(e.message) + ')</p></div></div>';
  });
})();
