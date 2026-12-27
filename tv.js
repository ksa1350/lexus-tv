(function () {
  'use strict';

  var ROOM_KEY = 'lexus_tv_room_v1';
  var QUEUE_KEY = 'lexus_tv_queue_v1';
  var QUALITY_KEY = 'lexus_tv_quality_v1';

  var initialParams = new URLSearchParams(window.location.search);
  var remoteParam = initialParams.get('remote');
  if (remoteParam) {
    window.location.replace('./remote.html?room=' + encodeURIComponent(LexusSync.normalizeRoomCode(remoteParam)));
    return;
  }

  var stage = document.getElementById('tv-stage');
  var clickLayer = document.getElementById('tv-click-layer');
  var qrOverlay = document.getElementById('tv-qr-overlay');
  var qrContainer = document.getElementById('qr-container');
  var roomCodeEl = document.getElementById('tv-room-code');
  var pairStatusEl = document.getElementById('tv-pair-status');
  var hudTop = document.getElementById('tv-hud-top');
  var hudBottom = document.getElementById('tv-hud-bottom');
  var hudConn = document.getElementById('tv-hud-conn');
  var nowTitleEl = document.getElementById('tv-now-title');
  var progressFill = document.getElementById('tv-progress-fill');
  var timeReadout = document.getElementById('tv-time-readout');
  var unmuteOverlay = document.getElementById('tv-unmute-overlay');
  var toastEl = document.getElementById('tv-toast');

  var btnShowQr = document.getElementById('btn-show-qr');
  var btnCloseQr = document.getElementById('btn-close-qr');
  var btnNewCode = document.getElementById('btn-new-code');
  var btnCinemaMode = document.getElementById('btn-cinema-mode');
  var labelCinemaMode = document.getElementById('label-cinema-mode');
  var btnPlayPause = document.getElementById('btn-play-pause');
  var iconPlay = document.getElementById('icon-play');
  var iconPause = document.getElementById('icon-pause');
  var labelPlayPause = document.getElementById('label-play-pause');
  var btnBack10 = document.getElementById('btn-back-10');
  var btnFwd10 = document.getElementById('btn-fwd-10');
  var btnPrev = document.getElementById('btn-prev');
  var btnNext = document.getElementById('btn-next');
  var btnMute = document.getElementById('btn-mute');
  var btnVolDown = document.getElementById('btn-vol-down');
  var btnVolUp = document.getElementById('btn-vol-up');
  var btnUnlockAudio = document.getElementById('btn-unlock-audio');
  var linkOpenRemote = document.getElementById('link-open-remote');

  var roomCode = getOrCreateRoom();
  var sync = null;
  var ytApiReady = !!(window.YT && window.YT.Player);
  var player = null;
  var playerReady = false;
  var pendingLoad = null;
  var remoteConnected = false;
  var userInteracted = false;
  var hudTimer = null;
  var toastTimer = null;
  var autoplayCheckTimer = null;

  var state = {
    current: null,
    queue: loadSavedQueue(),
    history: [],
    playing: false,
    buffering: false,
    currentTime: 0,
    duration: 0,
    volume: 100,
    muted: false,
    rate: 1,
    quality: loadSavedQuality(),
    availableQualities: [],
    captions: false,
    cinema: false,
    qrVisible: true
  };

  function getOrCreateRoom() {
    var fromUrl = LexusSync.normalizeRoomCode(initialParams.get('room'));
    if (fromUrl && fromUrl.length >= 4) {
      try { localStorage.setItem(ROOM_KEY, fromUrl); } catch (e) {}
      return fromUrl;
    }
    try {
      var saved = LexusSync.normalizeRoomCode(localStorage.getItem(ROOM_KEY));
      if (saved && saved.length >= 4) return saved;
    } catch (e) {}
    var fresh = LexusSync.generateRoomCode();
    try { localStorage.setItem(ROOM_KEY, fresh); } catch (e) {}
    return fresh;
  }

  function loadSavedQueue() {
    try {
      var raw = localStorage.getItem(QUEUE_KEY);
      var parsed = JSON.parse(raw || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.map(LexusSync.compactItem).filter(Boolean).slice(0, 40);
    } catch (e) {
      return [];
    }
  }

  function persistQueue() {
    try {
      localStorage.setItem(QUEUE_KEY, JSON.stringify(state.queue.slice(0, 40)));
    } catch (e) {}
  }

  function loadSavedQuality() {
    try {
      return localStorage.getItem(QUALITY_KEY) || 'auto';
    } catch (e) {
      return 'auto';
    }
  }

  function buildRemoteUrl(code) {
    var base = new URL('./remote.html', window.location.href);
    base.searchParams.set('room', code);
    return base.toString();
  }

  function renderQR() {
    var remoteUrl = buildRemoteUrl(roomCode);
    roomCodeEl.textContent = LexusSync.formatRoomCode(roomCode);
    linkOpenRemote.href = './remote.html?room=' + encodeURIComponent(roomCode);

    if (typeof window.qrcode === 'function') {
      var qr = window.qrcode(0, 'M');
      qr.addData(remoteUrl);
      qr.make();
      qrContainer.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    } else {
      qrContainer.textContent = remoteUrl;
    }
  }

  function showToast(text) {
    if (state.cinema) return;
    toastEl.textContent = text;
    toastEl.classList.remove('is-hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.add('is-hidden');
    }, 1800);
  }

  function setStatusText(text, st) {
    pairStatusEl.textContent = text;
    pairStatusEl.dataset.state = st || '';
    hudConn.textContent = text;
    hudConn.dataset.state = st || '';
  }

  // Pure Edge-to-Edge Full-Viewport Cinema Mode (NEVER calls broken WebView requestFullscreen!)
  function setCinemaMode(enabled) {
    state.cinema = !!enabled;
    if (state.cinema) {
      setQrVisible(false);
      stage.classList.add('is-cinema');
      stage.classList.add('is-hud-hidden');
      toastEl.classList.add('is-hidden');
      clearTimeout(hudTimer);
      if (labelCinemaMode) labelCinemaMode.textContent = 'إظهار الأزرار';
    } else {
      stage.classList.remove('is-cinema');
      if (labelCinemaMode) labelCinemaMode.textContent = 'ملء الشاشة';
      revealHud();
    }
    broadcastState();
  }

  function setQrVisible(visible) {
    state.qrVisible = !!visible;
    if (state.qrVisible) {
      state.cinema = false;
      stage.classList.remove('is-cinema');
      qrOverlay.classList.remove('is-hidden');
      if (state.current) {
        qrOverlay.classList.remove('tv-overlay--solid');
        btnCloseQr.classList.remove('is-hidden');
      } else {
        qrOverlay.classList.add('tv-overlay--solid');
        btnCloseQr.classList.add('is-hidden');
      }
    } else {
      qrOverlay.classList.add('is-hidden');
    }
  }

  function revealHud() {
    if (state.cinema) return;
    stage.classList.remove('is-hud-hidden');
    clearTimeout(hudTimer);
    if (state.playing && !state.qrVisible) {
      hudTimer = setTimeout(function () {
        stage.classList.add('is-hud-hidden');
      }, 3800);
    }
  }

  function updateHudUI() {
    if (state.current) {
      hudTop.classList.remove('is-hidden');
      hudBottom.classList.remove('is-hidden');
      clickLayer.classList.remove('is-hidden');
      nowTitleEl.textContent = state.current.title || 'فيديو يوتيوب';
    }
    if (state.playing) {
      iconPlay.classList.add('is-hidden');
      iconPause.classList.remove('is-hidden');
      labelPlayPause.textContent = 'إيقاف';
    } else {
      iconPlay.classList.remove('is-hidden');
      iconPause.classList.add('is-hidden');
      labelPlayPause.textContent = 'تشغيل';
    }
    btnMute.textContent = state.muted ? 'فك الكتم' : 'كتم (' + state.volume + '%)';
    var dur = state.duration || 0;
    var cur = state.currentTime || 0;
    timeReadout.textContent = LexusSync.formatTime(cur) + ' / ' + LexusSync.formatTime(dur);
    var ratio = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    progressFill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
  }

  function broadcastState() {
    if (!sync) return;
    sync.send('tv_state', {
      current: state.current ? LexusSync.compactItem(state.current) : null,
      queue: state.queue.slice(0, 30).map(LexusSync.compactItem).filter(Boolean),
      playing: state.playing,
      buffering: state.buffering,
      currentTime: Math.floor(state.currentTime),
      duration: Math.floor(state.duration),
      volume: state.volume,
      muted: state.muted,
      rate: state.rate,
      quality: state.quality,
      availableQualities: state.availableQualities,
      captions: state.captions,
      cinema: state.cinema,
      qrVisible: state.qrVisible
    });
  }

  function applyQuality(q, forceReload) {
    var chosen = q || 'auto';
    state.quality = chosen;
    try { localStorage.setItem(QUALITY_KEY, chosen); } catch (e) {}
    if (!player || !playerReady) {
      broadcastState();
      return;
    }
    try {
      if (chosen === 'auto') {
        if (typeof player.setPlaybackQualityRange === 'function') {
          player.setPlaybackQualityRange('tiny', 'highres');
        }
        if (typeof player.setPlaybackQuality === 'function') {
          player.setPlaybackQuality('default');
        }
      } else {
        if (typeof player.setPlaybackQualityRange === 'function') {
          player.setPlaybackQualityRange(chosen, chosen);
        }
        if (typeof player.setPlaybackQuality === 'function') {
          player.setPlaybackQuality(chosen);
        }
        // Force immediate quality switch at current timestamp when requested by user
        if (forceReload && state.current && state.current.videoId) {
          var t = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : state.currentTime;
          player.loadVideoById({
            videoId: state.current.videoId,
            startSeconds: Math.max(0, Math.floor(t)),
            suggestedQuality: chosen
          });
        }
      }
    } catch (e) {}
    broadcastState();
  }

  function applyCaptions(enabled) {
    state.captions = !!enabled;
    if (!player || !playerReady) {
      broadcastState();
      return;
    }
    try {
      if (state.captions) {
        if (typeof player.loadModule === 'function') player.loadModule('captions');
        if (typeof player.loadModule === 'function') player.loadModule('cc');
        var tracks = [];
        if (typeof player.getOption === 'function') {
          tracks = player.getOption('captions', 'tracklist') || player.getOption('cc', 'tracklist') || [];
        }
        var chosenTrack = { languageCode: 'ar' };
        if (Array.isArray(tracks) && tracks.length > 0) {
          var arTrack = null;
          var enTrack = null;
          for (var i = 0; i < tracks.length; i++) {
            var lc = String(tracks[i].languageCode || '').toLowerCase();
            if (!arTrack && lc.indexOf('ar') === 0) arTrack = tracks[i];
            if (!enTrack && lc.indexOf('en') === 0) enTrack = tracks[i];
          }
          chosenTrack = arTrack || enTrack || tracks[0];
        }
        if (typeof player.setOption === 'function') {
          player.setOption('captions', 'track', chosenTrack);
          player.setOption('cc', 'track', chosenTrack);
        }
      } else {
        if (typeof player.setOption === 'function') {
          player.setOption('captions', 'track', {});
          player.setOption('cc', 'track', {});
        }
        if (typeof player.unloadModule === 'function') {
          player.unloadModule('captions');
          player.unloadModule('cc');
        }
      }
    } catch (e) {}
    broadcastState();
  }

  function checkAutoplayAudioBlock() {
    clearTimeout(autoplayCheckTimer);
    autoplayCheckTimer = setTimeout(function () {
      if (!player || !playerReady || !state.current) return;
      var st = typeof player.getPlayerState === 'function' ? player.getPlayerState() : -1;
      if (st === -1 || st === 2 || st === 5) {
        try {
          player.mute();
          player.playVideo();
          state.muted = true;
          unmuteOverlay.classList.remove('is-hidden');
          updateHudUI();
          broadcastState();
        } catch (e) {}
      }
    }, 1400);
  }

  function createYouTubePlayer(initialVideoId, initialListId) {
    if (!ytApiReady || !window.YT || !window.YT.Player) return;

    var playerVars = {
      autoplay: 1,
      controls: 0,
      rel: 0,
      modestbranding: 1,
      playsinline: 1,
      iv_load_policy: 3,
      cc_load_policy: state.captions ? 1 : 0,
      fs: 0,
      enablejsapi: 1
    };

    if (window.location.origin && window.location.origin.indexOf('http') === 0) {
      playerVars.origin = window.location.origin;
    }
    if (initialListId && !initialVideoId) {
      playerVars.listType = 'playlist';
      playerVars.list = initialListId;
    }

    var config = {
      width: '100%',
      height: '100%',
      playerVars: playerVars,
      events: {
        onReady: function (ev) {
          playerReady = true;
          try {
            ev.target.setVolume(state.volume);
            if (pendingLoad && pendingLoad.videoId && pendingLoad.videoId !== initialVideoId) {
              var toPlay = pendingLoad;
              pendingLoad = null;
              var opts = { videoId: toPlay.videoId, startSeconds: 0 };
              if (state.quality && state.quality !== 'auto') opts.suggestedQuality = state.quality;
              ev.target.loadVideoById(opts);
            } else {
              pendingLoad = null;
              ev.target.playVideo();
            }
          } catch (e) {}
          if (!userInteracted) {
            checkAutoplayAudioBlock();
          }
        },
        onStateChange: function (e) {
          var YTState = window.YT.PlayerState;
          if (e.data === YTState.PLAYING) {
            clearTimeout(autoplayCheckTimer);
            state.playing = true;
            state.buffering = false;
            try {
              var vdata = player.getVideoData();
              if (vdata && vdata.title && state.current) {
                state.current.title = vdata.title;
                if (vdata.author) state.current.channel = vdata.author;
              }
              state.duration = player.getDuration() || state.duration;
              state.muted = player.isMuted();
              state.volume = player.getVolume();
              if (typeof player.getAvailableQualityLevels === 'function') {
                state.availableQualities = player.getAvailableQualityLevels() || [];
              }
              if (state.quality && state.quality !== 'auto') {
                applyQuality(state.quality, false);
              }
              applyCaptions(state.captions);
            } catch (err) {}
            revealHud();
          } else if (e.data === YTState.PAUSED) {
            state.playing = false;
            state.buffering = false;
            revealHud();
          } else if (e.data === YTState.BUFFERING) {
            state.buffering = true;
          } else if (e.data === YTState.ENDED) {
            state.playing = false;
            state.buffering = false;
            if (state.queue.length > 0) {
              playNext();
              return;
            } else {
              revealHud();
            }
          }
          updateHudUI();
          broadcastState();
        },
        onError: function () {
          showToast('هذا الفيديو يمنع التشغيل المضمّن، جرّب فيديو آخر');
          if (state.queue.length > 0) {
            setTimeout(playNext, 1400);
          }
        }
      }
    };

    if (initialVideoId) {
      config.videoId = initialVideoId;
    }

    player = new window.YT.Player('yt-player', config);
  }

  function playItem(item, pushHistory) {
    if (!item || (!item.videoId && !item.listId)) return;

    if (pushHistory !== false && state.current && item.videoId && state.current.videoId !== item.videoId) {
      state.history.push(state.current);
      if (state.history.length > 30) state.history.shift();
    }

    state.current = {
      videoId: item.videoId || '',
      listId: item.listId || null,
      title: item.title || 'جاري التحميل…',
      channel: item.channel || 'YouTube',
      duration: Number(item.duration) || 0
    };
    state.currentTime = 0;
    state.duration = Number(item.duration) || 0;

    setQrVisible(false);
    updateHudUI();
    revealHud();

    if (item.videoId && (!item.title || item.title === 'فيديو يوتيوب' || item.title === 'جاري التحميل…')) {
      LexusSync.fetchVideoMeta(item.videoId).then(function (meta) {
        if (state.current && state.current.videoId === item.videoId) {
          state.current.title = meta.title;
          state.current.channel = meta.channel;
          updateHudUI();
          broadcastState();
        }
      });
    }

    if (!player) {
      if (ytApiReady) {
        createYouTubePlayer(item.videoId, item.listId);
      } else {
        pendingLoad = state.current;
      }
      broadcastState();
      return;
    }

    if (!playerReady) {
      pendingLoad = state.current;
      broadcastState();
      return;
    }

    try {
      if (item.videoId) {
        var opts = { videoId: item.videoId, startSeconds: 0 };
        if (state.quality && state.quality !== 'auto') opts.suggestedQuality = state.quality;
        player.loadVideoById(opts);
      } else if (item.listId) {
        player.loadPlaylist({ list: item.listId, listType: 'playlist' });
      }
      if (!userInteracted) {
        checkAutoplayAudioBlock();
      }
    } catch (e) {
      showToast('تعذر تشغيل الفيديو');
    }
    broadcastState();
  }

  function setVolumeSafe(nextVol) {
    var vol = Math.max(0, Math.min(100, Math.round(nextVol)));
    state.volume = vol;
    if (player && playerReady) {
      try {
        player.setVolume(vol);
        if (vol > 0 && state.muted) {
          player.unMute();
          state.muted = false;
          unmuteOverlay.classList.add('is-hidden');
        } else if (vol === 0 && !state.muted) {
          player.mute();
          state.muted = true;
        }
      } catch (e) {}
    }
    updateHudUI();
    broadcastState();
  }

  function unlockAudio() {
    userInteracted = true;
    unmuteOverlay.classList.add('is-hidden');
    if (player && playerReady) {
      try {
        player.unMute();
        player.setVolume(state.volume || 100);
        player.playVideo();
        state.muted = false;
        updateHudUI();
        broadcastState();
      } catch (e) {}
    }
  }

  function playNext() {
    if (state.queue.length > 0) {
      var nextItem = state.queue.shift();
      persistQueue();
      playItem(nextItem, true);
      showToast('التالي: ' + (nextItem.title || 'فيديو'));
    } else {
      showToast('انتهت قائمة التشغيل');
    }
  }

  function playPrev() {
    if (state.currentTime > 5 && player && playerReady) {
      player.seekTo(0, true);
      state.currentTime = 0;
      updateHudUI();
      broadcastState();
      return;
    }
    if (state.history.length > 0) {
      var prev = state.history.pop();
      playItem(prev, false);
      showToast('السابق: ' + (prev.title || 'فيديو'));
    }
  }

  function handleRemoteMessage(msg) {
    if (msg.role === 'remote') {
      if (!remoteConnected) {
        remoteConnected = true;
        setStatusText('الجوال متصل بنجاح', 'connected');
        showToast('تم ربط الجوال بشاشة السيارة');
      }
    }

    var d = msg.data || {};
    switch (msg.type) {
      case 'remote_hello':
      case 'request_state':
        broadcastState();
        break;
      case 'play_video':
        if (d.videoId || d.listId) {
          playItem(d, true);
        }
        break;
      case 'queue_add':
        if (d.videoId) {
          var cleanItem = LexusSync.compactItem(d);
          if (!state.current) {
            playItem(cleanItem, true);
          } else {
            state.queue.push(cleanItem);
            persistQueue();
            showToast('أُضيف للقائمة (' + state.queue.length + ')');
            broadcastState();
          }
        }
        break;
      case 'queue_play_index':
        if (typeof d.index === 'number' && state.queue[d.index]) {
          var chosen = state.queue.splice(d.index, 1)[0];
          persistQueue();
          playItem(chosen, true);
        }
        break;
      case 'queue_remove':
        if (typeof d.index === 'number' && state.queue[d.index]) {
          state.queue.splice(d.index, 1);
          persistQueue();
          broadcastState();
        }
        break;
      case 'queue_clear':
        state.queue = [];
        persistQueue();
        broadcastState();
        break;
      case 'toggle_play':
        if (player && playerReady) {
          if (state.playing) {
            player.pauseVideo();
            state.playing = false;
          } else {
            player.playVideo();
            state.playing = true;
          }
          updateHudUI();
          broadcastState();
        }
        break;
      case 'play':
        if (player && playerReady) {
          player.playVideo();
          state.playing = true;
          updateHudUI();
          broadcastState();
        }
        break;
      case 'pause':
        if (player && playerReady) {
          player.pauseVideo();
          state.playing = false;
          updateHudUI();
          broadcastState();
        }
        break;
      case 'seek_to':
        if (player && playerReady && typeof d.seconds === 'number') {
          var sec = Math.max(0, d.seconds);
          player.seekTo(sec, true);
          state.currentTime = sec;
          updateHudUI();
          broadcastState();
        }
        break;
      case 'seek_by':
        if (player && playerReady && typeof d.delta === 'number') {
          var now = typeof player.getCurrentTime === 'function' ? player.getCurrentTime() : state.currentTime;
          var target = Math.max(0, now + d.delta);
          player.seekTo(target, true);
          state.currentTime = target;
          updateHudUI();
          broadcastState();
        }
        break;
      case 'set_volume':
        if (typeof d.volume === 'number') {
          setVolumeSafe(d.volume);
        }
        break;
      case 'volume_step':
        if (typeof d.delta === 'number') {
          setVolumeSafe(state.volume + d.delta);
          showToast('الصوت ' + state.volume + '%');
        }
        break;
      case 'toggle_mute':
        if (player && playerReady) {
          if (state.muted) {
            player.unMute();
            state.muted = false;
            unmuteOverlay.classList.add('is-hidden');
          } else {
            player.mute();
            state.muted = true;
          }
          updateHudUI();
          broadcastState();
        }
        break;
      case 'set_rate':
        if (player && playerReady && typeof d.rate === 'number') {
          player.setPlaybackRate(d.rate);
          state.rate = d.rate;
          showToast('السرعة ' + d.rate + 'x');
          broadcastState();
        }
        break;
      case 'set_quality':
        if (typeof d.quality === 'string') {
          applyQuality(d.quality, true);
          showToast('الجودة: ' + (d.label || d.quality));
        }
        break;
      case 'toggle_captions':
        applyCaptions(typeof d.enabled === 'boolean' ? d.enabled : !state.captions);
        showToast(state.captions ? 'الترجمة: تشغيل' : 'الترجمة: إيقاف');
        break;
      case 'toggle_cinema':
        setCinemaMode(typeof d.enabled === 'boolean' ? d.enabled : !state.cinema);
        break;
      case 'next':
        playNext();
        break;
      case 'prev':
        playPrev();
        break;
      case 'toggle_qr':
        setQrVisible(typeof d.visible === 'boolean' ? d.visible : !state.qrVisible);
        broadcastState();
        break;
    }
  }

  function initSync() {
    if (sync) sync.destroy();
    remoteConnected = false;
    setStatusText('جاري تجهيز الاتصال…', 'connecting');

    sync = LexusSync.createSyncChannel({
      room: roomCode,
      role: 'tv',
      onStatus: function (st) {
        if (st === 'open') {
          if (remoteConnected) {
            setStatusText('الجوال متصل بنجاح', 'connected');
          } else {
            setStatusText('جاهز، امسح الباركود من جوالك', '');
          }
          broadcastState();
        } else if (st === 'reconnecting') {
          setStatusText('إعادة الاتصال بالشبكة…', 'error');
        }
      },
      onMessage: handleRemoteMessage
    });
  }

  window.onYouTubeIframeAPIReady = function () {
    ytApiReady = true;
    if (pendingLoad && !player) {
      createYouTubePlayer(pendingLoad.videoId, pendingLoad.listId);
    }
  };

  setInterval(function () {
    if (!player || !playerReady || !state.current) return;
    try {
      var t = player.getCurrentTime();
      var d = player.getDuration();
      if (Number.isFinite(t)) state.currentTime = t;
      if (Number.isFinite(d) && d > 0) state.duration = d;
      updateHudUI();
    } catch (e) {}
  }, 500);

  setInterval(function () {
    if (!sync || !sync.isOpen()) return;
    if (!remoteConnected) {
      // Continuously announce availability until Phone pairs
      broadcastState();
    } else if (state.current && state.playing) {
      broadcastState();
    }
  }, 2000);

  // Tap/Click on Video toggles pure Edge-to-Edge Fullscreen (NEVER turns screen black!)
  clickLayer.addEventListener('click', function () {
    userInteracted = true;
    if (!unmuteOverlay.classList.contains('is-hidden')) {
      unlockAudio();
      return;
    }
    if (player && playerReady && state.current && !state.playing) {
      try {
        player.unMute();
        player.playVideo();
        state.muted = false;
      } catch (e) {}
    }
    setCinemaMode(!state.cinema);
  });

  btnUnlockAudio.addEventListener('click', unlockAudio);
  unmuteOverlay.addEventListener('click', unlockAudio);

  btnShowQr.addEventListener('click', function () {
    userInteracted = true;
    setQrVisible(true);
    broadcastState();
  });

  btnCloseQr.addEventListener('click', function () {
    userInteracted = true;
    setQrVisible(false);
    broadcastState();
  });

  btnNewCode.addEventListener('click', function () {
    userInteracted = true;
    roomCode = LexusSync.generateRoomCode();
    try { localStorage.setItem(ROOM_KEY, roomCode); } catch (e) {}
    renderQR();
    initSync();
    showToast('تم إنشاء رمز ربط جديد');
  });

  btnCinemaMode.addEventListener('click', function () {
    userInteracted = true;
    setCinemaMode(!state.cinema);
  });

  btnPlayPause.addEventListener('click', function () {
    userInteracted = true;
    if (!player || !playerReady) return;
    if (state.playing) player.pauseVideo();
    else player.playVideo();
  });

  btnBack10.addEventListener('click', function () {
    userInteracted = true;
    if (player && playerReady) {
      player.seekTo(Math.max(0, state.currentTime - 10), true);
    }
  });

  btnFwd10.addEventListener('click', function () {
    userInteracted = true;
    if (player && playerReady) {
      player.seekTo(state.currentTime + 10, true);
    }
  });

  btnPrev.addEventListener('click', function () {
    userInteracted = true;
    playPrev();
  });

  btnNext.addEventListener('click', function () {
    userInteracted = true;
    playNext();
  });

  btnMute.addEventListener('click', function () {
    userInteracted = true;
    if (!player || !playerReady) return;
    if (state.muted) {
      player.unMute();
      state.muted = false;
      unmuteOverlay.classList.add('is-hidden');
    } else {
      player.mute();
      state.muted = true;
    }
    updateHudUI();
    broadcastState();
  });

  btnVolDown.addEventListener('click', function () {
    userInteracted = true;
    setVolumeSafe(state.volume - 10);
  });

  btnVolUp.addEventListener('click', function () {
    userInteracted = true;
    setVolumeSafe(state.volume + 10);
  });

  stage.addEventListener('mousemove', revealHud);
  stage.addEventListener('pointerdown', function () {
    userInteracted = true;
  });

  document.addEventListener('keydown', function (e) {
    userInteracted = true;
    if (!unmuteOverlay.classList.contains('is-hidden') && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      unlockAudio();
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      setCinemaMode(!state.cinema);
      return;
    }
    if (e.key === ' ' && document.activeElement === document.body) {
      e.preventDefault();
      if (player && playerReady) {
        if (state.playing) player.pauseVideo();
        else player.playVideo();
      }
    } else if (e.key === 'ArrowRight' && document.activeElement === document.body) {
      if (player && playerReady) player.seekTo(state.currentTime + 10, true);
    } else if (e.key === 'ArrowLeft' && document.activeElement === document.body) {
      if (player && playerReady) player.seekTo(Math.max(0, state.currentTime - 10), true);
    } else if (e.key === 'ArrowUp' && document.activeElement === document.body) {
      setVolumeSafe(state.volume + 10);
    } else if (e.key === 'ArrowDown' && document.activeElement === document.body) {
      setVolumeSafe(state.volume - 10);
    }
  });

  renderQR();
  initSync();
})();
