(function () {
  'use strict';

  var ROOM_KEY = 'lexus_remote_room_v1';
  var HISTORY_KEY = 'lexus_remote_history_v1';
  var RATES = [1, 1.25, 1.5, 2, 0.75];
  var QUALITY_LABELS = {
    auto: 'تلقائي',
    hd1080: '1080p',
    hd720: '720p',
    large: '480p',
    medium: '360p',
    small: '240p'
  };

  var statusEl = document.getElementById('remote-status');
  var headerRoomCode = document.getElementById('header-room-code');
  var btnChangeRoom = document.getElementById('btn-change-room');
  var joinPanel = document.getElementById('join-panel');
  var joinForm = document.getElementById('join-form');
  var joinCodeInput = document.getElementById('join-code-input');
  var roomHintBanner = document.getElementById('room-hint-banner');
  var hintRoomCode = document.getElementById('hint-room-code');
  var btnHintChange = document.getElementById('btn-hint-change');
  var remoteMain = document.getElementById('remote-main');

  var searchForm = document.getElementById('search-form');
  var searchInput = document.getElementById('search-input');
  var btnPastePlay = document.getElementById('btn-paste-play');

  var deckThumb = document.getElementById('deck-thumb');
  var deckThumbEmpty = document.getElementById('deck-thumb-empty');
  var deckTitle = document.getElementById('deck-title');
  var deckChannel = document.getElementById('deck-channel');
  var seekSlider = document.getElementById('seek-slider');
  var timeCurrent = document.getElementById('time-current');
  var timeTotal = document.getElementById('time-total');

  var rPrev = document.getElementById('r-prev');
  var rBack10 = document.getElementById('r-back10');
  var rPlayPause = document.getElementById('r-playpause');
  var rIconPlay = document.getElementById('r-icon-play');
  var rIconPause = document.getElementById('r-icon-pause');
  var rFwd10 = document.getElementById('r-fwd10');
  var rNext = document.getElementById('r-next');

  var rVolDown = document.getElementById('r-vol-down');
  var rVolUp = document.getElementById('r-vol-up');
  var rMute = document.getElementById('r-mute');
  var volumeSlider = document.getElementById('volume-slider');
  var rVolPct = document.getElementById('r-vol-pct');

  var rCinema = document.getElementById('r-cinema');
  var rCaptions = document.getElementById('r-captions');
  var rQuality = document.getElementById('r-quality');
  var rRate = document.getElementById('r-rate');
  var rToggleQr = document.getElementById('r-toggle-qr');

  var tabButtons = document.querySelectorAll('.tab-btn');
  var queueCountEl = document.getElementById('queue-count');
  var historyCountEl = document.getElementById('history-count');

  var panelSearch = document.getElementById('panel-search');
  var searchEmpty = document.getElementById('search-empty');
  var searchLoading = document.getElementById('search-loading');
  var searchError = document.getElementById('search-error');
  var searchResults = document.getElementById('search-results');

  var panelQueue = document.getElementById('panel-queue');
  var queueToolbar = document.getElementById('queue-toolbar');
  var queueEmpty = document.getElementById('queue-empty');
  var queueList = document.getElementById('queue-list');
  var btnClearQueue = document.getElementById('btn-clear-queue');

  var panelHistory = document.getElementById('panel-history');
  var historyToolbar = document.getElementById('history-toolbar');
  var historyEmpty = document.getElementById('history-empty');
  var historyList = document.getElementById('history-list');
  var btnClearHistory = document.getElementById('btn-clear-history');

  var toastEl = document.getElementById('remote-toast');

  var sync = null;
  var roomCode = '';
  var tvAlive = false;
  var helloTimer = null;
  var hintTimer = null;
  var isDraggingSeek = false;
  var volDebounce = null;
  var toastTimer = null;

  var tvState = {
    current: null,
    queue: [],
    playing: false,
    currentTime: 0,
    duration: 0,
    volume: 100,
    muted: false,
    rate: 1,
    quality: 'auto',
    captions: false,
    cinema: false
  };

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('is-hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.add('is-hidden');
    }, 1800);
  }

  function setStatus(text, st) {
    statusEl.textContent = text;
    statusEl.dataset.state = st || '';
  }

  function loadHistory() {
    try {
      var raw = localStorage.getItem(HISTORY_KEY);
      var arr = JSON.parse(raw || '[]');
      return Array.isArray(arr) ? arr.map(LexusSync.compactItem).filter(Boolean) : [];
    } catch (e) {
      return [];
    }
  }

  function saveHistoryItem(item) {
    var clean = LexusSync.compactItem(item);
    if (!clean) return;
    var existing = loadHistory();
    var prevEntry = null;
    var list = [];
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].videoId === clean.videoId) {
        prevEntry = existing[i];
      } else {
        list.push(existing[i]);
      }
    }
    // Keep real title if new one is generic placeholder
    if (prevEntry && (clean.title === 'فيديو يوتيوب' || clean.title === 'جاري التحميل…') && prevEntry.title !== 'فيديو يوتيوب') {
      clean.title = prevEntry.title;
      clean.channel = prevEntry.channel;
    }
    if (prevEntry && !clean.duration && prevEntry.duration) {
      clean.duration = prevEntry.duration;
    }
    list.unshift(clean);
    if (list.length > 35) list = list.slice(0, 35);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list)); } catch (e) {}
    renderHistory();
  }

  function sendPlay(item) {
    if (!sync) {
      showToast('اربط برمز شاشة السيارة أولاً');
      return;
    }
    var clean = LexusSync.compactItem(item);
    if (!clean) return;
    // Optimistic UI update (0ms latency)
    tvState.current = clean;
    tvState.playing = true;
    tvState.currentTime = 0;
    renderDeck();
    saveHistoryItem(clean);
    sync.send('play_video', clean);
    showToast('جاري التشغيل على الشاشة');
  }

  function sendQueueAdd(item) {
    if (!sync) {
      showToast('اربط برمز شاشة السيارة أولاً');
      return;
    }
    var clean = LexusSync.compactItem(item);
    if (!clean) return;
    if (!tvState.current) {
      sendPlay(clean);
      return;
    }
    // Optimistic local queue update so القائمة updates immediately!
    tvState.queue.push(clean);
    renderQueue();
    sync.send('queue_add', clean);
    showToast('أُضيف للقائمة (' + tvState.queue.length + ')');
  }

  function renderDeck() {
    if (tvState.current && tvState.current.videoId) {
      deckThumb.src = LexusSync.videoThumbnail(tvState.current.videoId);
      deckThumb.classList.remove('is-hidden');
      deckThumbEmpty.classList.add('is-hidden');
      deckTitle.textContent = tvState.current.title || 'فيديو يوتيوب';
      deckChannel.textContent = tvState.current.channel || 'YouTube';
    } else {
      deckThumb.classList.add('is-hidden');
      deckThumbEmpty.classList.remove('is-hidden');
      deckTitle.textContent = 'لا يوجد فيديو يعمل حالياً';
      deckChannel.textContent = 'ابحث أو الصق رابط عشان يشتغل على شاشة السيارة';
    }

    if (tvState.playing) {
      rIconPlay.classList.add('is-hidden');
      rIconPause.classList.remove('is-hidden');
    } else {
      rIconPlay.classList.remove('is-hidden');
      rIconPause.classList.add('is-hidden');
    }

    rMute.textContent = tvState.muted ? 'فك الكتم' : 'كتم';
    volumeSlider.value = String(tvState.volume);
    rVolPct.textContent = (tvState.muted ? 0 : tvState.volume) + '%';

    rCinema.textContent = tvState.cinema ? 'إظهار الأزرار (خروج فل)' : 'فل كامل للشاشة';
    rCinema.classList.toggle('btn--active', !!tvState.cinema);

    rCaptions.textContent = tvState.captions ? 'الترجمة: تشغيل' : 'الترجمة: إيقاف';
    rCaptions.classList.toggle('btn--active', !!tvState.captions);

    if (QUALITY_LABELS[tvState.quality]) {
      rQuality.value = tvState.quality;
    }

    rRate.textContent = 'السرعة: ' + (tvState.rate || 1) + 'x';

    var dur = tvState.duration || 0;
    var cur = tvState.currentTime || 0;
    seekSlider.disabled = !tvState.current || dur <= 0;
    if (!isDraggingSeek) {
      seekSlider.max = String(Math.max(1, Math.floor(dur)));
      seekSlider.value = String(Math.floor(cur));
      timeCurrent.textContent = LexusSync.formatTime(cur);
    }
    timeTotal.textContent = LexusSync.formatTime(dur);
  }

  function createVideoListItem(item, actions, primaryClick) {
    var li = document.createElement('li');
    li.className = 'video-item';

    var thumbWrap = document.createElement('button');
    thumbWrap.type = 'button';
    thumbWrap.className = 'video-thumb-wrap video-thumb-btn';
    thumbWrap.setAttribute('aria-label', 'تشغيل ' + (item.title || 'فيديو'));
    if (primaryClick) thumbWrap.addEventListener('click', primaryClick);

    var img = document.createElement('img');
    img.src = LexusSync.videoThumbnail(item.videoId);
    img.alt = '';
    img.loading = 'lazy';
    thumbWrap.appendChild(img);

    if (item.duration && item.duration > 0) {
      var durSpan = document.createElement('span');
      durSpan.className = 'video-dur';
      durSpan.textContent = LexusSync.formatTime(item.duration);
      thumbWrap.appendChild(durSpan);
    }

    var meta = document.createElement('div');
    meta.className = 'video-meta';

    var title = document.createElement('p');
    title.className = 'video-title';
    title.textContent = item.title || 'فيديو يوتيوب';

    var ch = document.createElement('p');
    ch.className = 'video-channel';
    ch.textContent = item.channel || 'YouTube';

    var actRow = document.createElement('div');
    actRow.className = 'video-actions';

    for (var i = 0; i < actions.length; i++) {
      var act = actions[i];
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn--sm ' + (act.cls || '');
      btn.textContent = act.label;
      btn.addEventListener('click', act.onClick);
      actRow.appendChild(btn);
    }

    meta.appendChild(title);
    meta.appendChild(ch);
    meta.appendChild(actRow);

    li.appendChild(thumbWrap);
    li.appendChild(meta);
    return li;
  }

  function renderQueue() {
    var q = tvState.queue || [];
    queueCountEl.textContent = String(q.length);
    queueList.innerHTML = '';

    if (q.length === 0) {
      queueToolbar.classList.add('is-hidden');
      queueEmpty.classList.remove('is-hidden');
      return;
    }

    queueToolbar.classList.remove('is-hidden');
    queueEmpty.classList.add('is-hidden');

    q.forEach(function (item, idx) {
      var playQueued = function () {
        var picked = tvState.queue.splice(idx, 1)[0];
        if (picked) {
          tvState.current = picked;
          tvState.playing = true;
          saveHistoryItem(picked);
        }
        renderQueue();
        renderDeck();
        if (sync) sync.send('queue_play_index', { index: idx });
      };
      var li = createVideoListItem(item, [
        {
          label: 'تشغيل الآن',
          cls: 'btn--primary',
          onClick: playQueued
        },
        {
          label: 'حذف',
          cls: 'btn--ghost',
          onClick: function () {
            tvState.queue.splice(idx, 1);
            renderQueue();
            if (sync) sync.send('queue_remove', { index: idx });
          }
        }
      ], playQueued);
      queueList.appendChild(li);
    });
  }

  function renderHistory() {
    var list = loadHistory();
    historyCountEl.textContent = String(list.length);
    historyList.innerHTML = '';
    if (list.length === 0) {
      historyToolbar.classList.add('is-hidden');
      historyEmpty.classList.remove('is-hidden');
      return;
    }
    historyToolbar.classList.remove('is-hidden');
    historyEmpty.classList.add('is-hidden');

    list.forEach(function (item) {
      var li = createVideoListItem(item, [
        {
          label: 'تشغيل الآن',
          cls: 'btn--primary',
          onClick: function () { sendPlay(item); }
        },
        {
          label: '+ قائمة',
          cls: 'btn--ghost',
          onClick: function () { sendQueueAdd(item); }
        }
      ], function () { sendPlay(item); });
      historyList.appendChild(li);
    });
  }

  function switchTab(name) {
    tabButtons.forEach(function (btn) {
      btn.setAttribute('aria-selected', btn.dataset.tab === name ? 'true' : 'false');
    });
    panelSearch.classList.toggle('is-hidden', name !== 'search');
    panelQueue.classList.toggle('is-hidden', name !== 'queue');
    panelHistory.classList.toggle('is-hidden', name !== 'history');
    if (name === 'queue') renderQueue();
    if (name === 'history') renderHistory();
  }

  async function handleSearchOrUrl(rawValue) {
    var val = String(rawValue || '').trim();
    if (!val) return;
    switchTab('search');

    var parsed = LexusSync.parseYouTubeInput(val);
    if (parsed) {
      searchEmpty.classList.add('is-hidden');
      searchError.classList.add('is-hidden');
      searchLoading.classList.add('is-hidden');
      searchResults.innerHTML = '';
      searchInput.value = '';

      if (parsed.videoId) {
        // Play IMMEDIATELY (0ms!) — fetch title in background
        var quickItem = {
          videoId: parsed.videoId,
          title: 'فيديو يوتيوب',
          channel: 'YouTube',
          duration: 0
        };
        sendPlay(quickItem);

        var meta = await LexusSync.fetchVideoMeta(parsed.videoId);
        saveHistoryItem(meta);
        if (tvState.current && tvState.current.videoId === meta.videoId && tvState.current.title === 'فيديو يوتيوب') {
          tvState.current.title = meta.title;
          tvState.current.channel = meta.channel;
          renderDeck();
        }
        var li = createVideoListItem(meta, [
          { label: 'تشغيل مرة ثانية', cls: 'btn--primary', onClick: function () { sendPlay(meta); } },
          { label: '+ قائمة', cls: 'btn--ghost', onClick: function () { sendQueueAdd(meta); } }
        ], function () { sendPlay(meta); });
        searchResults.appendChild(li);
      } else if (parsed.listId) {
        if (sync) sync.send('play_video', { listId: parsed.listId });
        showToast('تم إرسال قائمة التشغيل للسيارة');
      }
      return;
    }

    // Parallel Text Search via Piped API
    searchEmpty.classList.add('is-hidden');
    searchError.classList.add('is-hidden');
    searchResults.innerHTML = '';
    searchLoading.classList.remove('is-hidden');

    try {
      var items = await LexusSync.searchYouTube(val);
      searchLoading.classList.add('is-hidden');
      if (!items.length) {
        searchEmpty.classList.remove('is-hidden');
        searchEmpty.querySelector('p').textContent = 'ما لقينا نتائج لهذا البحث. جرّب كلمات ثانية أو الصق رابط الفيديو.';
        return;
      }
      items.slice(0, 15).forEach(function (item) {
        var li = createVideoListItem(item, [
          {
            label: 'تشغيل الآن',
            cls: 'btn--primary',
            onClick: function () { sendPlay(item); }
          },
          {
            label: '+ قائمة',
            cls: 'btn--ghost',
            onClick: function () { sendQueueAdd(item); }
          }
        ], function () { sendPlay(item); });
        searchResults.appendChild(li);
      });
    } catch (err) {
      searchLoading.classList.add('is-hidden');
      searchError.classList.remove('is-hidden');
    }
  }

  function connectRoom(code) {
    var clean = LexusSync.normalizeRoomCode(code);
    if (!clean || clean.length < 4) return;
    roomCode = clean;
    try { localStorage.setItem(ROOM_KEY, roomCode); } catch (e) {}

    var url = new URL(window.location.href);
    url.searchParams.set('room', roomCode);
    window.history.replaceState({}, '', url.toString());

    headerRoomCode.textContent = LexusSync.formatRoomCode(roomCode);
    if (hintRoomCode) hintRoomCode.textContent = LexusSync.formatRoomCode(roomCode);
    if (roomHintBanner) roomHintBanner.classList.add('is-hidden');
    joinPanel.classList.add('is-hidden');
    remoteMain.classList.remove('is-hidden');

    if (sync) sync.destroy();
    if (helloTimer) { clearInterval(helloTimer); helloTimer = null; }
    if (hintTimer) { clearTimeout(hintTimer); hintTimer = null; }
    tvAlive = false;
    setStatus('جاري الاتصال بشاشة السيارة…', 'connecting');

    hintTimer = setTimeout(function () {
      if (!tvAlive && roomHintBanner) {
        roomHintBanner.classList.remove('is-hidden');
      }
    }, 4500);

    sync = LexusSync.createSyncChannel({
      room: roomCode,
      role: 'remote',
      onStatus: function (st) {
        if (st === 'open') {
          sync.send('remote_hello', {});
          if (!tvAlive) {
            setStatus('بانتظار فتح شاشة السيارة…', '');
          }
          if (!helloTimer) {
            helloTimer = setInterval(function () {
              if (!tvAlive && sync && sync.isOpen()) {
                sync.send('remote_hello', {});
              } else if (tvAlive && helloTimer) {
                clearInterval(helloTimer);
                helloTimer = null;
              }
            }, 2000);
          }
        } else if (st === 'reconnecting' || st === 'error') {
          setStatus('انقطع الاتصال، جاري المحاولة…', 'error');
        }
      },
      onMessage: function (msg) {
        if (msg.role === 'tv' && msg.type === 'tv_state') {
          tvAlive = true;
          if (roomHintBanner) roomHintBanner.classList.add('is-hidden');
          if (hintTimer) { clearTimeout(hintTimer); hintTimer = null; }
          if (helloTimer) { clearInterval(helloTimer); helloTimer = null; }
          setStatus('متصل بشاشة السيارة', 'connected');
          var d = msg.data || {};
          tvState.current = d.current || null;
          tvState.queue = Array.isArray(d.queue) ? d.queue.map(LexusSync.compactItem).filter(Boolean) : [];
          tvState.playing = !!d.playing;
          tvState.currentTime = Number(d.currentTime) || 0;
          tvState.duration = Number(d.duration) || 0;
          tvState.volume = typeof d.volume === 'number' ? d.volume : 100;
          tvState.muted = !!d.muted;
          tvState.rate = Number(d.rate) || 1;
          tvState.quality = d.quality || tvState.quality || 'auto';
          tvState.captions = !!d.captions;
          tvState.cinema = !!d.cinema;

          if (tvState.current && tvState.current.videoId) {
            saveHistoryItem(tvState.current);
          }
          renderDeck();
          renderQueue();
        }
      }
    });
  }

  setInterval(function () {
    if (tvState.playing && tvState.duration > 0 && !isDraggingSeek) {
      tvState.currentTime = Math.min(tvState.duration, tvState.currentTime + (tvState.rate || 1));
      renderDeck();
    }
  }, 1000);

  // Event Bindings (all optimistic for 0ms feel!)
  btnChangeRoom.addEventListener('click', function () {
    var hidden = joinPanel.classList.contains('is-hidden');
    joinPanel.classList.toggle('is-hidden', !hidden);
    if (hidden) {
      joinCodeInput.value = roomCode;
      joinCodeInput.focus();
    }
  });

  if (btnHintChange) {
    btnHintChange.addEventListener('click', function () {
      joinPanel.classList.remove('is-hidden');
      joinCodeInput.value = roomCode;
      joinCodeInput.focus();
      joinCodeInput.select();
    });
  }

  joinForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var clean = LexusSync.normalizeRoomCode(joinCodeInput.value);
    if (clean.length < 4) {
      showToast('اكتب الرمز الصحيح من شاشة السيارة');
      return;
    }
    connectRoom(clean);
  });

  searchForm.addEventListener('submit', function (e) {
    e.preventDefault();
    handleSearchOrUrl(searchInput.value);
  });

  btnPastePlay.addEventListener('click', async function () {
    if (navigator.clipboard && navigator.clipboard.readText) {
      try {
        var text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          searchInput.value = text.trim();
          handleSearchOrUrl(text.trim());
          return;
        }
      } catch (e) {}
    }
    searchInput.focus();
    showToast('الصق الرابط في خانة البحث واضغط بحث');
  });

  rPlayPause.addEventListener('click', function () {
    tvState.playing = !tvState.playing;
    renderDeck();
    if (sync) sync.send('toggle_play', {});
  });

  rBack10.addEventListener('click', function () {
    tvState.currentTime = Math.max(0, tvState.currentTime - 10);
    renderDeck();
    if (sync) sync.send('seek_by', { delta: -10 });
  });

  rFwd10.addEventListener('click', function () {
    tvState.currentTime = Math.min(tvState.duration || tvState.currentTime + 10, tvState.currentTime + 10);
    renderDeck();
    if (sync) sync.send('seek_by', { delta: 10 });
  });

  rPrev.addEventListener('click', function () {
    if (sync) sync.send('prev', {});
  });

  rNext.addEventListener('click', function () {
    if (sync) sync.send('next', {});
  });

  rVolDown.addEventListener('click', function () {
    tvState.volume = Math.max(0, tvState.volume - 10);
    tvState.muted = tvState.volume === 0;
    renderDeck();
    if (sync) sync.send('set_volume', { volume: tvState.volume });
  });

  rVolUp.addEventListener('click', function () {
    tvState.volume = Math.min(100, tvState.volume + 10);
    tvState.muted = false;
    renderDeck();
    if (sync) sync.send('set_volume', { volume: tvState.volume });
  });

  rMute.addEventListener('click', function () {
    tvState.muted = !tvState.muted;
    renderDeck();
    if (sync) sync.send('toggle_mute', {});
  });

  rCinema.addEventListener('click', function () {
    tvState.cinema = !tvState.cinema;
    renderDeck();
    if (sync) sync.send('toggle_cinema', { enabled: tvState.cinema });
    showToast(tvState.cinema ? 'تم تفعيل فل الشاشة على السيارة' : 'تم إظهار الأزرار');
  });

  rCaptions.addEventListener('click', function () {
    tvState.captions = !tvState.captions;
    renderDeck();
    if (sync) sync.send('toggle_captions', { enabled: tvState.captions });
    showToast(tvState.captions ? 'الترجمة: تشغيل' : 'الترجمة: إيقاف');
  });

  rQuality.addEventListener('change', function () {
    var q = rQuality.value;
    tvState.quality = q;
    if (sync) sync.send('set_quality', { quality: q, label: QUALITY_LABELS[q] || q });
    showToast('تم ضبط الجودة على ' + (QUALITY_LABELS[q] || q));
  });

  rToggleQr.addEventListener('click', function () {
    if (sync) sync.send('toggle_qr', {});
  });

  rRate.addEventListener('click', function () {
    var idx = RATES.indexOf(tvState.rate);
    var nextRate = RATES[(idx + 1) % RATES.length];
    tvState.rate = nextRate;
    renderDeck();
    if (sync) sync.send('set_rate', { rate: nextRate });
  });

  seekSlider.addEventListener('input', function () {
    isDraggingSeek = true;
    timeCurrent.textContent = LexusSync.formatTime(Number(seekSlider.value));
  });

  seekSlider.addEventListener('change', function () {
    var target = Number(seekSlider.value);
    isDraggingSeek = false;
    tvState.currentTime = target;
    renderDeck();
    if (sync) sync.send('seek_to', { seconds: target });
  });

  volumeSlider.addEventListener('input', function () {
    var vol = Number(volumeSlider.value);
    tvState.volume = vol;
    tvState.muted = vol === 0;
    rVolPct.textContent = vol + '%';
    rMute.textContent = tvState.muted ? 'فك الكتم' : 'كتم';
    clearTimeout(volDebounce);
    volDebounce = setTimeout(function () {
      if (sync) sync.send('set_volume', { volume: vol });
    }, 50);
  });

  tabButtons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      switchTab(btn.dataset.tab);
    });
  });

  btnClearQueue.addEventListener('click', function () {
    tvState.queue = [];
    renderQueue();
    if (sync) sync.send('queue_clear', {});
  });

  btnClearHistory.addEventListener('click', function () {
    try { localStorage.removeItem(HISTORY_KEY); } catch (e) {}
    renderHistory();
  });

  // Initialize
  renderHistory();
  renderQueue();
  renderDeck();

  var params = new URLSearchParams(window.location.search);
  var urlRoom = LexusSync.normalizeRoomCode(params.get('room'));
  var savedRoom = '';
  try { savedRoom = LexusSync.normalizeRoomCode(localStorage.getItem(ROOM_KEY)); } catch (e) {}

  if (urlRoom && urlRoom.length >= 4) {
    connectRoom(urlRoom);
  } else if (savedRoom && savedRoom.length >= 4) {
    connectRoom(savedRoom);
  } else {
    setStatus('ادخل رمز شاشة السيارة للربط', '');
    joinPanel.classList.remove('is-hidden');
    remoteMain.classList.add('is-hidden');
  }
})();
