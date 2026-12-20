/* Duel Python — tow.js (animasi tarik tambang; lapisan visual saja).
   Membaca skor yang TAMPIL di #pSkorBiru / #pSkorOranye (sumber tunggal:
   app.js renderPanels untuk duel lokal, online.js renderOnlineRound /
   handleReveal untuk duel online). TIDAK mengubah logika game, skor,
   aturan rebut, atau bank soal. */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var arena = $('#towArena');
  var ropeGroup = $('#towRopeGroup');
  var jerk = $('#towJerk');
  var marker = $('#towMarker');
  if (!arena || !ropeGroup || !marker) return; // arena tidak ada: diam

  var MAX_SHIFT = 120; // geser maksimum tali duel, satuan unit SVG (viewBox 900).
  // Dipilih 120 (bukan 55) supaya tarikan terlihat jelas: selisih 747 poin
  // menggeser ~86 unit, pita jauh di kiri garis tengah. Karakter Biru
  // (di x~200) tetap di layar pada geseran maksimum ini.
  var K = 300;        // konstanta normalisasi selisih skor
  var prevDiff = 0;
  var pullTimer = null;

  // Posisi tali digerakkan HANYA lewat atribut transform SVG + tween
  // requestAnimationFrame (mekanisme SVG-native). Versi sebelumnya memakai
  // style.transform + transisi CSS di <g> SVG — di browser nyata tali
  // tidak bergerak sama sekali meski nilainya benar (penanda meter yang
  // berbasis HTML bergerak normal). Jadi style.transform tidak dipakai
  // lagi untuk tali.
  var raf = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame : null;
  var cancelRaf = (typeof cancelAnimationFrame === 'function') ? cancelAnimationFrame : null;
  var ropeAnim = null; // handle tween tali duel
  function setRopeAttr(el, px) {
    if (el) el.setAttribute('transform', 'translate(' + px.toFixed(1) + ', 0)');
  }
  function readRopePx(el) {
    if (!el) return 0;
    var m = /translate\(\s*(-?[\d.]+)/.exec(el.getAttribute('transform') || '');
    return m ? parseFloat(m[1]) : 0;
  }
  // Tween atribut transform dari fromPx ke toPx selama dur ms.
  // Mengembalikan handle animasi (untuk dibatalkan) atau null.
  function tweenRope(el, fromPx, toPx, dur, onDone) {
    if (!el) { if (onDone) onDone(); return null; }
    if (toPx === fromPx || !raf) {
      setRopeAttr(el, toPx);
      if (onDone) onDone();
      return null;
    }
    var start = null;
    var handle = { id: null };
    function step(ts) {
      if (start === null) start = ts;
      var t = Math.min((ts - start) / dur, 1);
      var e = 1 - Math.pow(1 - t, 3); // easeOutCubic
      setRopeAttr(el, fromPx + (toPx - fromPx) * e);
      if (t < 1) { handle.id = raf(step); }
      else if (onDone) { onDone(); }
    }
    handle.id = raf(step);
    return handle;
  }
  function cancelTween(handle) {
    if (handle && handle.id !== null && cancelRaf) cancelRaf(handle.id);
  }

  function readScores() {
    var b = parseInt(((($('#pSkorBiru') || {}).textContent || '0')), 10);
    var o = parseInt(((($('#pSkorOranye') || {}).textContent || '0')), 10);
    return [isNaN(b) ? 0 : b, isNaN(o) ? 0 : o];
  }
  // Normalisasi jenuh: selisih kecil sudah terlihat, selisih besar
  // mendekati batas tanpa pernah mentok (pos selalu di (-1, 1)).
  function posOf(diff) { return diff / (Math.abs(diff) + K); }

  function setRope(diff, instant) {
    var pos = posOf(diff);
    // Biru unggul (diff > 0) -> tali bergeser ke KIRI (ke arah Biru).
    var px = -pos * MAX_SHIFT;
    // Penanda meter: 50% = imbang; geser ke B bila Biru unggul, ke O bila Oranye unggul.
    marker.style.left = (50 - pos * 40).toFixed(1) + '%';
    cancelTween(ropeAnim);
    if (instant) {
      ropeAnim = null;
      setRopeAttr(ropeGroup, px);
    } else {
      ropeAnim = tweenRope(ropeGroup, readRopePx(ropeGroup), px, 550);
    }
  }
  function clearPull() {
    arena.classList.remove('pull-blue', 'pull-orange');
    if (jerk) jerk.classList.remove('pull-blue', 'pull-orange');
  }
  function pull(side) {
    clearPull();
    void arena.offsetWidth; // paksa reflow supaya animasi bisa diulang
    arena.classList.add(side === 0 ? 'pull-blue' : 'pull-orange');
    if (jerk) jerk.classList.add(side === 0 ? 'pull-blue' : 'pull-orange');
    clearTimeout(pullTimer);
    pullTimer = setTimeout(clearPull, 600);
  }
  function towUpdate(animate) {
    var s = readScores();
    var diff = s[0] - s[1];
    if (s[0] === 0 && s[1] === 0) {
      // Awal duel baru: tali kembali ke tengah tanpa animasi tarikan.
      clearPull();
      setRope(0, true);
      prevDiff = 0;
      return;
    }
    setRope(diff);
    // Jawaban salah = 0 poin -> skor tidak berubah -> tali diam.
    // Skor berubah -> tim yang skornya naik menarik tali ke arahnya.
    if (animate !== false && diff !== prevDiff) {
      pull(diff > prevDiff ? 0 : 1);
    }
    prevDiff = diff;
  }

  // 1) Skor berubah -> gerakkan tali (duel lokal & online).
  //    MutationObserver membaca nilai akhir (app.js / online.js menulis
  //    kedua skor dalam satu blok sinkron, jadi tidak ada keadaan antara).
  var mo = new MutationObserver(function () { towUpdate(true); });
  ['#pSkorBiru', '#pSkorOranye'].forEach(function (sel) {
    var el = $(sel);
    if (el) mo.observe(el, { childList: true, characterData: true, subtree: true });
  });

  // 2) Layar duel tampil -> sinkronkan posisi tali tanpa animasi tarikan
  //    (menangani duel baru dan pergantian ronde).
  var duelScreen = $('#screen-duel');
  if (duelScreen) {
    new MutationObserver(function () {
      if (!duelScreen.classList.contains('hidden')) towUpdate(false);
    }).observe(duelScreen, { attributes: true, attributeFilter: ['class'] });
  }

  // 3) Arena final di layar pemenang: kloning adegan duel, lalu animasikan
  //    tarikan final (tali ke arah pemenang, yang kalah terseret melewati
  //    garis tengah lalu terjatuh, pemenang merayakan dengan trofi).
  var finalBox = $('#towFinal');
  var finalScene = $('#towFinalScene');
  var finalMarker = $('#towFinalMarker');
  var finalNarasi = $('#towFinalNarasi');
  var finalMargin = $('#towFinalMargin');
  var finalRope = null;
  var finalAnim = null; // handle tween tali final
  var FINAL_SHIFT = 150; // geser tali saat tarikan final (satuan unit SVG)
  var finalTimer = null;
  var finalPullTimer = null;

  // Kloning SVG arena duel ke layar pemenang (sekali saat init) supaya
  // adegan final selalu sama dengan arena duel. ID di klon diganti agar
  // tidak bentrok dengan arena duel.
  (function buildFinalArena() {
    if (!finalScene || !arena) return;
    var src = arena.querySelector('svg');
    if (!src) return;
    var clone = src.cloneNode(true);
    clone.setAttribute('aria-label', 'Arena final tarik tambang');
    var rg = clone.querySelector('#towRopeGroup');
    if (rg) rg.id = 'towFinalRopeGroup';
    var jk = clone.querySelector('#towJerk');
    if (jk) jk.id = 'towFinalJerk';
    var cb = clone.querySelector('.tow-char-blue');
    if (cb) cb.classList.add('tow-final-char-blue');
    var co = clone.querySelector('.tow-char-orange');
    if (co) co.classList.add('tow-final-char-orange');
    // Trofi di atas masing-masing karakter (disembunyikan dulu via CSS).
    var NS = 'http://www.w3.org/2000/svg';
    function trophy(x, cls) {
      var t = document.createElementNS(NS, 'text');
      t.setAttribute('x', x);
      t.setAttribute('y', '66');
      t.setAttribute('text-anchor', 'middle');
      t.setAttribute('font-size', '42');
      t.setAttribute('class', 'tow-final-trophy ' + cls);
      t.textContent = '🏆';
      return t;
    }
    clone.appendChild(trophy(260, 'tow-final-trophy-blue'));
    clone.appendChild(trophy(640, 'tow-final-trophy-orange'));
    finalScene.appendChild(clone);
    finalRope = clone.querySelector('#towFinalRopeGroup');
  })();

  var FINAL_CLASSES = ['final-pull-blue', 'final-pull-orange', 'final-fall-blue', 'final-fall-orange',
    'final-trophy-blue', 'final-trophy-orange', 'final-celebrate-blue', 'final-celebrate-orange', 'final-draw'];
  function finalReset() {
    if (!finalBox) return;
    clearTimeout(finalTimer);
    clearTimeout(finalPullTimer);
    finalTimer = null;
    finalPullTimer = null;
    FINAL_CLASSES.forEach(function (c) { finalBox.classList.remove(c); });
    cancelTween(finalAnim);
    finalAnim = null;
    if (finalRope) setRopeAttr(finalRope, 0);
    if (finalMarker) finalMarker.style.left = '50%';
  }
  function readFinal() {
    var fb = parseInt(((($('#fSkorBiru') || {}).textContent || '0')), 10) || 0;
    var fo = parseInt(((($('#fSkorOranye') || {}).textContent || '0')), 10) || 0;
    var nb = ((($('#fNamaBiru') || {}).textContent || '').trim()) || 'Tim Biru';
    var no = ((($('#fNamaOranye') || {}).textContent || '').trim()) || 'Tim Oranye';
    return { fb: fb, fo: fo, nb: nb, no: no };
  }
  function finalTow() {
    if (!finalBox || !finalRope) return; // arena final tidak ada: diam
    var f = readFinal();
    var diff = f.fb - f.fo;
    var pos = posOf(diff);
    finalReset();
    // Posisi awal = posisi akhir arena duel (kontinuitas), lalu tarikan final.
    var startPx = -pos * MAX_SHIFT;
    setRopeAttr(finalRope, startPx);
    // Meter akhir: posisi tali sesuai selisih skor akhir (rumus yang sama).
    if (finalMarker) finalMarker.style.left = (50 - pos * 40).toFixed(1) + '%';
    if (diff === 0) {
      if (finalNarasi) finalNarasi.textContent = 'Tali tak bergeser — hasil imbang!';
      if (finalMargin) finalMargin.textContent = 'Skor sama ' + f.fb + ' – ' + f.fo + '.';
      finalBox.classList.add('final-draw');
      return;
    }
    var winBlue = diff > 0;
    var winName = winBlue ? f.nb : f.no;
    if (finalNarasi) finalNarasi.textContent = winName + ' menarik tali melewati batas!';
    if (finalMargin) finalMargin.textContent = 'Menang dengan selisih ' + Math.abs(diff) + ' poin.';
    var pullCls = winBlue ? 'final-pull-blue' : 'final-pull-orange';
    var fallCls = winBlue ? 'final-fall-orange' : 'final-fall-blue';
    var trophyCls = winBlue ? 'final-trophy-blue' : 'final-trophy-orange';
    var celebCls = winBlue ? 'final-celebrate-blue' : 'final-celebrate-orange';
    var endPx = winBlue ? -FINAL_SHIFT : FINAL_SHIFT;
    // Tarikan final: tali bergerak ~1,6 dtk ke arah pemenang.
    finalPullTimer = setTimeout(function () {
      finalBox.classList.add(pullCls);
      finalAnim = tweenRope(finalRope, startPx, endPx, 1600);
    }, 60);
    // Setelah tali sampai: yang kalah terjatuh, pemenang merayakan.
    finalTimer = setTimeout(function () {
      finalBox.classList.add(fallCls, trophyCls, celebCls);
    }, 1750);
  }
  var winScreen = $('#screen-winner');
  if (winScreen) {
    new MutationObserver(function () {
      if (winScreen.classList.contains('hidden')) finalReset();
      else finalTow();
    }).observe(winScreen, { attributes: true, attributeFilter: ['class'] });
  }

  towUpdate(false);
})();
