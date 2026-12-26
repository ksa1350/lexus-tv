(function () {
  'use strict';

  var ROOM_KEY = 'lexus_tv_room_v1';

  // If someone opened index.html?remote=123456 on their phone, redirect to remote.html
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
  var btnPairFullscreen = document.getElementById('btn-pair-fullscreen');
  var btnFullscreen = document.getElementById('btn-fullscreen');
  var btnPlayPause = document.getElementById('btn-play-pause');
  var iconPlay = document.getElementById('icon-play');
  var iconPause = document.getElementById('icon-pause');
  var labelPlayPause = document.getElementById('label-play-pause');
  var btnBack10 = document.getElementById('btn-back-10');
  var btnFwd10 = document.getElementById('btn-fwd-10');
  var btnPrev = document.getElementById('btn-prev');
  var btnNext = document.getElementById('btn-next');
  var btnMute = document.getElementById('btn-mute');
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
  var clickTimer = null;

  var state = {
    current: null,
    queue: [],
    history: [],
    playing: false,
    buffering: false,
    currentTime: 0,
    duration: 0,
    volume: 100,
    muted: false,
    rate: 1,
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
      var svgStr = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
      qrContainer.innerHTML = svgStr;
    } else {
      qrContainer.textContent = remoteUrl;
    }
  }

  function showToast(text) {
    toastEl.textContent = text;
    toastEl.classList.remove('is-hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.add('is-hidden');
    }, 2400);
  }

  function setStatusText(text, st) {
    pairStatusEl.textContent = text;
    pairStatusEl.dataset.state = st || '';
    hudConn.textContent = text;
    hudConn.dataset.state = st || '';
  }

  function isFullscreenActive() {
    return !!(
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.mozFullScreenElement ||
      document.msFullscreenElement
    );
  }

  function enterFullscreen() {
    var el = stage || document.documentElement;
    var fn = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
    if (fn) {
      try {
        var res = fn.call(el);
        if (res && typeof res.catch === 'function') {
          res.catch(function () {});
        }
      } catch (e) {}
    }
  }

  function exitFullscreen() {
    var fn = document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen || document.msExitFullscreen;
    if (fn) {
      try {
        var res = fn.call(document);
        if (res && typeof res.catch === 'function') {
          res.catch(function () {});
        }
      } catch (e) {}
    }
  }

  function toggleFullscreen() {
    if (isFullscreenActive()) {
      exitFullscreen();
    } else {
      enterFullscreen();
    }
  }

  function updateFullscreenLabel() {
    var fs = isFullscreenActive();
    var text = fs ? 'تصغير الشاشة' : 'ملء الشاشة';
    var span = btnFullscreen.querySelector('span');
    if (span) span.textContent = text;
    if (btnPairFullscreen) btnPairFullscreen.textContent = text;
  }

  function setQrVisible(visible) {
    state.qrVisible = !!visible;
    if (state.qrVisible) {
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
    stage.classList.remove('is-hud-hidden');
    clearTimeout(hudTimer);
    if (state.playing && !state.qrVisible) {
      hudTimer = setTimeout(function () {
        stage.classList.add('is-hud-hidden');
      }, 4000);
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
    btnMute.textContent = state.muted ? 'تشغيل الصوت' : 'كتم';
    var dur = state.duration || 0;
    var cur = state.currentTime || 0;
    timeReadout.textContent = LexusSync.formatTime(cur) + ' / ' + LexusSync.formatTime(dur);
    var ratio = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    progressFill.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
  }

  function broadcastState() {
    if (!sync) return;
    sync.send('tv_state', {
      current: state.current,
      queue: state.queue,
      playing: state.playing,
      buffering: state.buffering,
      currentTime: state.currentTime,
      duration: state.duration,
      volume: state.volume,
      muted: state.muted,
      rate: state.rate,
      qrVisible: state.qrVisible
    });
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
    }, 1500);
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
            if (pendingLoad && pendingLoad.videoId && pendingLoad.videoId !== initialVideoId) {
              var toPlay = pendingLoad;
              pendingLoad = null;
              ev.target.loadVideoById({ videoId: toPlay.videoId, startSeconds: 0 });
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
            } else {
              revealHud();
            }
          }
          updateHudUI();
          broadcastState();
        },
        onError: function () {
          showToast('هذا الفيديو يمنع التشغيل المضمّن — جرّب فيديو آخر');
          if (state.queue.length > 0) {
            setTimeout(playNext, 1600);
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
      duration: item.duration || 0,
      thumbnail: item.videoId ? (item.thumbnail || LexusSync.videoThumbnail(item.videoId)) : ''
    };
    state.currentTime = 0;
    state.duration = item.duration || 0;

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
        player.loadVideoById({ videoId: item.videoId, startSeconds: 0 });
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
      playItem(nextItem, true);
      showToast('التالي: ' + (nextItem.title || 'فيديو'));
    } else {
      showToast('انتهت قائمة التشغيل');
    }
  }

  function playPrev() {
    if (state.currentTime > 5 && player && playerReady) {
      player.seekTo(0, true);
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
          if (!state.current) {
            playItem(d, true);
          } else {
            state.queue.push(d);
            showToast('أُضيف للقائمة (' + state.queue.length + ')');
            broadcastState();
          }
        }
        break;
      case 'queue_play_index':
        if (typeof d.index === 'number' && state.queue[d.index]) {
          var chosen = state.queue.splice(d.index, 1)[0];
          playItem(chosen, true);
        }
        break;
      case 'queue_remove':
        if (typeof d.index === 'number' && state.queue[d.index]) {
          state.queue.splice(d.index, 1);
          broadcastState();
        }
        break;
      case 'queue_clear':
        state.queue = [];
        broadcastState();
        break;
      case 'toggle_play':
        if (player && playerReady) {
          if (state.playing) player.pauseVideo();
          else player.playVideo();
        }
        break;
      case 'play':
        if (player && playerReady) player.playVideo();
        break;
      case 'pause':
        if (player && playerReady) player.pauseVideo();
        break;
      case 'seek_to':
        if (player && playerReady && typeof d.seconds === 'number') {
          player.seekTo(Math.max(0, d.seconds), true);
          state.currentTime = Math.max(0, d.seconds);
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
        if (player && playerReady && typeof d.volume === 'number') {
          var vol = Math.max(0, Math.min(100, Math.round(d.volume)));
          player.setVolume(vol);
          if (vol > 0 && state.muted) {
            player.unMute();
            state.muted = false;
            unmuteOverlay.classList.add('is-hidden');
          }
          state.volume = vol;
          updateHudUI();
          broadcastState();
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

  // YouTube IFrame API Ready Callback
  window.onYouTubeIframeAPIReady = function () {
    ytApiReady = true;
    if (pendingLoad && !player) {
      createYouTubePlayer(pendingLoad.videoId, pendingLoad.listId);
    }
  };

  // Periodic time update & remote sync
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
    if (remoteConnected && state.current && state.playing) {
      broadcastState();
    }
  }, 2000);

  // Single-click / Double-click Fullscreen on the video area
  clickLayer.addEventListener('click', function () {
    userInteracted = true;
    if (!unmuteOverlay.classList.contains('is-hidden')) {
      unlockAudio();
    } else if (player && playerReady && state.current && !state.playing) {
      try {
        player.unMute();
        player.playVideo();
        state.muted = false;
      } catch (e) {}
    }
    if (!isFullscreenActive()) {
      enterFullscreen();
      revealHud();
      showToast('تم تفعيل ملء الشاشة');
      return;
    }
    // Already in fullscreen: wait briefly to distinguish single vs double click
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
      exitFullscreen();
    } else {
      clickTimer = setTimeout(function () {
        clickTimer = null;
        if (stage.classList.contains('is-hud-hidden')) {
          revealHud();
        } else {
          stage.classList.add('is-hud-hidden');
        }
      }, 260);
    }
  });

  clickLayer.addEventListener('dblclick', function (e) {
    e.preventDefault();
    userInteracted = true;
    if (clickTimer) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
    toggleFullscreen();
  });

  // Double-click on QR screen also enters/exits fullscreen
  qrOverlay.addEventListener('dblclick', function (e) {
    if (e.target.closest('button, a')) return;
    userInteracted = true;
    toggleFullscreen();
  });

  // Unlock Audio & Fullscreen on button click
  btnUnlockAudio.addEventListener('click', function () {
    unlockAudio();
    if (!isFullscreenActive()) enterFullscreen();
  });
  unmuteOverlay.addEventListener('click', function () {
    unlockAudio();
    if (!isFullscreenActive()) enterFullscreen();
  });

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

  if (btnPairFullscreen) {
    btnPairFullscreen.addEventListener('click', function () {
      userInteracted = true;
      toggleFullscreen();
    });
  }

  btnFullscreen.addEventListener('click', function () {
    userInteracted = true;
    toggleFullscreen();
  });

  document.addEventListener('fullscreenchange', function () {
    updateFullscreenLabel();
    if (player && playerReady && state.current && state.playing) {
      try { player.playVideo(); } catch (e) {}
    }
  });
  document.addEventListener('webkitfullscreenchange', function () {
    updateFullscreenLabel();
    if (player && playerReady && state.current && state.playing) {
      try { player.playVideo(); } catch (e) {}
    }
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

  stage.addEventListener('mousemove', revealHud);
  stage.addEventListener('pointerdown', function () {
    userInteracted = true;
    revealHud();
  });

  document.addEventListener('keydown', function (e) {
    userInteracted = true;
    revealHud();
    if (!unmuteOverlay.classList.contains('is-hidden') && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      unlockAudio();
      return;
    }
    if (e.key === 'f' || e.key === 'F') {
      toggleFullscreen();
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
    }
  });

  renderQR();
  updateFullscreenLabel();
  initSync();
})();
